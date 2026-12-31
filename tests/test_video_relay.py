"""Byte-exact and lifecycle checks for the Pi relay. No outside connections."""
import io
from pathlib import Path
import sys
import threading
import time
import unittest
import urllib.error
import urllib.parse
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import video_stream as stream

QUERY=urllib.parse.urlsplit('/api/video-stream?article=a&key=m')
FIRST='https://example.invalid/one.mp4'
NEXT='https://example.invalid/two.mp4'
KEY=('a','m')


class Remote(io.BytesIO):
    def __init__(self,data,status=200,mime='video/mp4',length='auto',part=None):
        super().__init__(data)
        self.status=status
        self.headers={'Content-Type':mime}
        if part is not None:self.headers['Content-Range']=part
        if length is not None:self.headers['Content-Length']=str(len(data) if length=='auto' else length)


class Receiver:
    def __init__(self,header='',method='GET',links=(FIRST,)):
        self.command=method
        self.headers={'Range':header}
        self.close_connection=False
        self.wfile=io.BytesIO()
        self.out={}
        self.replies=[]
        self.links=links
    def article(self,url):
        return {'videos':[{'key':'m','urls':list(self.links)}]}
    def send_response(self,code):self.replies.append(code)
    def send_header(self,k,v):self.out[k]=v
    def end_headers(self):pass
    def _json(self,obj,code=200):
        self.replies.append(code)
        return obj


class VideoRelay(unittest.TestCase):
    def setUp(self):
        for d in (stream._URLS,stream._WARM_FAIL,stream._WARMING):
            p=patch.dict(d,clear=True)
            p.start()
            self.addCleanup(p.stop)

    def request(self,header,*sources,method='GET'):
        h=Receiver(header,method,(FIRST,NEXT)[:len(sources)])
        with patch.object(stream,'request_remote',side_effect=sources) as origin:
            stream.relay(h,h,QUERY,'test')
        self.assertEqual(len(h.replies),1)
        self.assertTrue(all(x.closed for x in sources[:origin.call_count]))
        return h,origin

    def test_exact_range_derived_without_length(self):
        h,_=self.request('bytes=2-4',Remote(b'cde',206,length=None,part='bytes 2-4/10'))
        self.assertEqual((h.replies,h.wfile.getvalue(),h.out.get('Content-Length')),([206],b'cde','3'))

    def test_ignored_range_known_length_and_suffix(self):
        for spec,start,body in [('2-4',2,b'cde'),('7-',7,b'hij'),('-2',8,b'ij'),('8-30',8,b'ij'),('-20',0,b'abcdefghij')]:
            h,_=self.request('bytes='+spec,Remote(b'abcdefghij'))
            self.assertEqual((h.replies,h.wfile.getvalue()),([206],body))
            self.assertEqual(h.out['Content-Range'],f'bytes {start}-{start+len(body)-1}/10')
            self.assertEqual(int(h.out['Content-Length']),len(body))

    def test_refuse_invalid_without_origin(self):
        for bad in ['bytes=1-0','bytes=-0','bytes=1-9,20-30','bytes=-','bytes='+'7'*1024+'-']:
            with self.subTest(spec=bad[:12]):
                h,origin=self.request(bad,Remote(b'abcdef'))
                self.assertEqual((h.replies,origin.call_count),([416],0))

    def test_head_uses_one_byte_but_returns_total(self):
        h,origin=self.request('',Remote(b'a',206,part='bytes 0-0/10'),method='HEAD')
        self.assertEqual(origin.call_args.args[2:4],('bytes=0-0','GET'))
        self.assertEqual((h.replies,h.out['Content-Length'],h.wfile.getvalue()),([200],'10',b''))
        self.assertNotIn('Content-Range',h.out)

    def test_invalid_partial_falls_back_before_headers(self):
        for part in (None,'bytes 0-2/10','bytes 2-4/3','bytes 2-5/10','bytes 2-9/10','bytes 7-2/10','items 2-4/10'):
            with self.subTest(part=part):
                stream._URLS.clear()
                h,o=self.request('bytes=2-4',Remote(b'bad',206,part=part),Remote(b'0123456789'))
                self.assertEqual((h.replies,h.wfile.getvalue(),o.call_count),([206],b'234',2))
                self.assertEqual(stream._URLS[KEY][0],NEXT)

    def test_non_media_and_missing_data_not_cached(self):
        for src in [Remote(b'',length=8),Remote(b'not video',mime='image/webp'),
                    Remote(b'err',503),Remote(b'<!doctype html><html>',mime='application/octet-stream'),
                    Remote(b'{"error":true}',mime='application/problem+json'),Remote(b'')]:
            with self.subTest(kind=src.headers.get('Content-Type')):
                stream._URLS.clear()
                h,o=self.request('',src,Remote(b'good'))
                self.assertEqual((o.call_count,h.replies,h.wfile.getvalue()),(2,[200],b'good'))
                self.assertEqual(stream._URLS[KEY][0],NEXT)

    def test_head_rejects_bogus_range(self):
        h,o=self.request('',Remote(b'a',206,part='bytes 9-9/10'),Remote(b'data'),method='HEAD')
        self.assertEqual((h.replies,h.out['Content-Length'],o.call_count),([200],'4',2))

    def test_unknown_length_cannot_fulfill_suffix_or_seek(self):
        for req in ('bytes=-3','bytes=3-'):
            h,_=self.request(req,Remote(b'whole',length=None),Remote(b'abcdefghij'))
            self.assertEqual(h.wfile.getvalue(),b'hij' if req.endswith('3') else b'defghij')
        h,_=self.request('bytes=0-',Remote(b'data',length=None))
        self.assertEqual((h.replies,h.wfile.getvalue(),h.close_connection),([200],b'data',True))

    def test_unsatisfied_range_does_not_poison_entry(self):
        h,_=self.request('bytes=6-',Remote(b'123'))
        self.assertEqual((h.replies,h.out['Content-Range'],h.out['Content-Length']),([416],'bytes */3','0'))
        self.assertNotIn(KEY,stream._URLS)

    def test_mismatched_suffix_and_illegal_encoding_fall_back(self):
        for first in (Remote(b'no',206,part='bytes 0-1/4'),Remote(b'bad!')):
            if first.status==200:first.headers['Content-Encoding']='gzip'
            h,_=self.request('bytes=-2',first,Remote(b'data'))
            self.assertEqual(h.wfile.getvalue(),b'ta')
            stream._URLS.clear()

    def test_truncated_after_first_block_closes_and_forgets(self):
        h,_=self.request('',Remote(b'x'*140000,length=160000))
        self.assertEqual(h.replies,[200])
        self.assertTrue(h.close_connection)
        self.assertNotIn(KEY,stream._URLS)

    def test_early_truncation_uses_next_source(self):
        h,_=self.request('bytes=0-4',Remote(b'x',206,length=5,part='bytes 0-4/10'),Remote(b'123456'))
        self.assertEqual((h.replies,h.wfile.getvalue()),([206],b'12345'))

    def test_http_errors_closed_and_416_survives_fallback(self):
        def error():
            return urllib.error.HTTPError(FIRST,416,'Range',{'Content-Range':'bytes */4'},io.BytesIO(b''))
        a,b=error(),error()
        h,_=self.request('bytes=20-',a,b)
        self.assertEqual((h.replies,h.out.get('Content-Range')),([416],'bytes */4'))

    def test_probe_must_prove_data_and_usable_range(self):
        for r in (Remote(b''),Remote(b'pic',mime='image/gif'),Remote(b'x',206,part='bytes 1-1/20')):
            with patch.object(stream,'request_remote',return_value=r):
                self.assertFalse(stream._probe(FIRST,{},'test'))
            self.assertTrue(r.closed)

    def test_no_socket_io_while_holding_shared_lock(self):
        h=Receiver()
        stream._URLS[KEY]=(FIRST,time.time()+30)
        h._json=lambda obj:self.assertFalse(stream._LOCK._is_owned())
        stream.warm(h,h,QUERY,'test')

    def test_warm_contention_never_blocks_or_launches_more_upstreams(self):
        h=Receiver()
        with patch.object(stream,'_WARM_GATE',threading.BoundedSemaphore(0)),patch.object(stream,'request_remote') as upstream:
            t=threading.Thread(target=stream.warm,args=(h,h,QUERY,'test'),daemon=True)
            t.start()
            t.join(.3)
            self.assertFalse(t.is_alive())
            self.assertEqual((h.replies,upstream.call_count,len(stream._WARMING)),([200],0,0))

    def test_failure_cooldown_has_hard_bound(self):
        stream._WARM_FAIL.update({('url',str(i)):time.time()+30 for i in range(2000)})
        stream._prune_meta_cache()
        self.assertLessEqual(len(stream._WARM_FAIL),1000)

    def test_disconnected_player_never_gets_second_response(self):
        h=Receiver()
        src=Remote(b'a'*32)
        h.wfile.write=lambda _:(_ for _ in ()).throw(BrokenPipeError())
        with patch.object(stream,'request_remote',return_value=src):
            stream.relay(h,h,QUERY,'test')
        self.assertTrue(src.closed and h.close_connection)
        self.assertEqual(h.replies,[200])


    def test_metadata_limit_applies_after_last_insert(self):
        for d in (stream._WARM_FAIL,stream._URLS):
            d.update({('other',str(i)):time.time()+30 if d is stream._WARM_FAIL
                      else (FIRST,time.time()+30) for i in range(1000)})
        h=Receiver()
        with patch.object(stream,'_probe',return_value=False):stream.warm(h,h,QUERY,'test')
        self.assertLessEqual(len(stream._WARM_FAIL),1000)
        self.request('',Remote(b'new video'))
        self.assertLessEqual(len(stream._URLS),1000)
        self.assertEqual(stream._URLS[KEY][0],FIRST)

    def test_stale_cached_403_is_evicted_before_next_request(self):
        stream._URLS[KEY]=(FIRST,time.time()+30)
        h=Receiver(links=())
        with patch.object(stream,'request_remote',side_effect=urllib.error.HTTPError(FIRST,403,'expired',{},io.BytesIO())):
            stream.relay(h,h,QUERY,'test')
        self.assertEqual(h.replies,[502])
        self.assertNotIn(KEY,stream._URLS)

    def test_background_probes_do_not_multiply_full_timeouts(self):
        h=Receiver(links=[FIRST,NEXT])
        started=[];clock=[100.]
        def probe(*args,**kw):
            started.append(clock[0]);clock[0]+=10
            return False
        with patch.object(stream.time,'monotonic',side_effect=lambda:clock[0]),patch.object(stream,'_probe',side_effect=probe):
            stream.warm(h,h,QUERY,'test')
        self.assertEqual(started,[100.])
        self.assertEqual(len(stream._WARMING),0)


if __name__=='__main__':unittest.main()
