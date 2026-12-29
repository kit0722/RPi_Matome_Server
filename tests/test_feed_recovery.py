"""Exercise the actual preparation proxy; never connect to a feed provider."""
from contextlib import closing
import http.client
import importlib.util
import os
from pathlib import Path
import re
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
import urllib.parse

ROOT=Path(__file__).resolve().parents[1]
FEED='https://feed.example.test/articles/index.rdf'
XML='application/rss+xml; charset=utf-8'
OLD=b'<?xml version="1.0"?><rss><channel><item><title>published story</title><link>https://example.test/1</link></item></channel></rss>'
NEW=OLD.replace(b'published story',b'new edition')
BAD=(b'',b' \n\t',b'<html><body>Unavailable</body></html>',NEW[:-5],
     b'<rss><item/></rss>',b'<rss><item><title>empty</title></item><item><link>/empty</link></item></rss>',
     b'<html><item><title>false</title><link>/fake</link></item></html>',
     b'junk'+NEW,b'<rss><channel></channel></rss>',b'<rss><item></title></item></rss>')


def module(name):
    spec=importlib.util.spec_from_file_location('isolated_'+name,ROOT/(name+'.py'))
    m=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


class FeedRecovery(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp=tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.temp.cleanup)
        with patch.dict(os.environ,{'MATOME_CACHE_DIR':cls.temp.name}):
            cls.server=module('server')
            with patch.dict(sys.modules,{'server':cls.server}):
                cls.worker=module('prepare_worker')
        for pool in (cls.server.MAINTENANCE,cls.server.REFRESH):
            cls.addClassCleanup(pool.shutdown,wait=True)
        cls.http=cls.server.ThreadingHTTPServer(('127.0.0.1',0),cls.worker.PreparationHandler)
        cls.addClassCleanup(cls.http.server_close)
        thread=threading.Thread(target=cls.http.serve_forever,daemon=True)
        thread.start()
        cls.addClassCleanup(thread.join,3)
        cls.addClassCleanup(cls.http.shutdown)

    def fetch(self,url,reply,mime=XML):
        def request(*args,**kwargs):
            if isinstance(reply,Exception):raise reply
            return reply,mime,url
        with patch.object(self.server,'upstream',side_effect=request) as upstream:
            with closing(http.client.HTTPConnection('127.0.0.1',self.http.server_port,timeout=4)) as c:
                c.request('GET','/api/proxy?'+urllib.parse.urlencode({'url':url}))
                r=c.getresponse()
                data=(r.status,r.getheader('X-RPi-Cache'),r.read())
            upstream.assert_called_once()
        return data

    def test_bad_success_preserves_previous_file_and_date(self):
        for i,bad in enumerate(BAD):
            with self.subTest(case=i):
                url=FEED+'?previous='+str(i)
                self.assertEqual(self.fetch(url,OLD),(200,'MISS',OLD))
                before=self.server.get_meta(url)
                self.assertEqual(self.fetch(url,bad),(200,'STALE',OLD))
                current=self.server.get_meta(url)
                self.assertEqual(before['fetched_at'],current['fetched_at'])
                self.assertEqual(self.server.cache_entry_path(current).read_bytes(),OLD)
                self.assertEqual(self.fetch(url,NEW),(200,'MISS',NEW))

    def test_no_cached_response_on_initial_failure(self):
        for i,bad in enumerate(BAD):
            with self.subTest(case=i):
                url=FEED+'?initial='+str(i)
                self.assertEqual(self.fetch(url,bad)[0],502)
                self.assertIsNone(self.server.get_meta(url))

    def test_timeout_recovery_is_not_counted_as_a_fresh_fetch(self):
        url='https://feed.example.test/feed/'
        self.assertEqual(self.fetch(url,OLD),(200,'MISS',OLD))
        self.assertEqual(self.fetch(url,TimeoutError()),(200,'STALE',OLD))
        self.assertEqual(self.fetch(url,NEW),(200,'MISS',NEW))

    def test_article_media_discovery_keeps_euc_jp_around_a_vendor_glyph(self):
        doc='<title>元記事の情報を文字化けさせない</title><img alt="日本語の表紙">'
        # EUC-JP NEC extension in a comment. The strict Python codec rejects
        # this pair even though browsers display the surrounding words.
        data=b'<!--\xad\xd1-->'+doc.encode('euc-jp')
        self.assertIn(doc,self.server.decode_html(data,'text/html; charset=euc-jp'))
        self.assertIn(doc,self.server.decode_html(doc.encode('utf-8'),'text/html; charset=euc-jp'))

    def test_handles_feed_types_and_encoding(self):
        atom=b'<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>atom news</title><link href="https://example.test/atom"/></entry></feed>'
        rdf=b'<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><item><title>topic</title><link>https://example.test/story</link></item></rdf:RDF>'
        for i,(body,mime) in enumerate([(b'\xef\xbb\xbf\n  '+NEW,XML),(b'\n'+NEW,'text/xml'),(rdf,'application/rdf+xml'),
                    (atom,'application/atom+xml'),(OLD.replace(b'published story','日本語の見出し'.encode('cp932')),
                                             'text/xml; charset=Shift_JIS')]):
            with self.subTest(case=i):
                self.assertEqual(self.fetch(FEED+'?valid='+str(i),body,mime),(200,'MISS',body))

    def test_aggregator_pages_and_articles_can_still_be_html(self):
        html=b'<html><body>list of articles</body></html>'
        for url in ('https://owata-net.com/','https://example.test/story'):
            self.assertFalse(self.server.direct_feed(url))
            self.assertEqual(self.fetch(url,html,'text/html'),(200,'MISS',html))

    def test_all_enabled_feeds_and_aggregators_refresh(self):
        page=(ROOT/'web/index.js').read_text()
        source=page.split('const EXTRA_FEEDS = [')[1].split('];')[0]
        fields=re.findall(r'{\s*name:\s*"([^"]+)",\s*url:\s*"([^"]+)"',source)
        enabled=set(re.findall(r'"([^"]+)"',page.split('const HIGH_UPDATE_NAMES = new Set([')[1].split(']);')[0]))
        feeds=[url for name,url in fields if name in enabled]
        core=re.findall(r'const (?:OWATA|HUB_2CH|NEW_SOKU|MATOMEANT) = "(.*?)";',page)
        self.assertEqual(len(core),4)
        self.assertEqual(len(enabled),67)
        self.assertEqual(enabled,{name for name,_ in fields})
        self.assertEqual(len(feeds),len(set(feeds)))
        self.assertEqual(len(feeds),len(enabled))
        for url in feeds+core:
            self.assertEqual(self.server.direct_feed(url),url in feeds)
            self.assertTrue(self.server.FEED_HINT_RE.search(url))

    def test_bad_previous_feed_is_not_a_fallback(self):
        url='https://example.test/?xml'
        self.server.save_cache(url,b'<body>error</body>','text/html',url,'feed')
        self.assertEqual(self.fetch(url,TimeoutError())[0],502)
        self.assertEqual(self.fetch(url,NEW),(200,'MISS',NEW))

    def test_bad_previous_hit_refetches_and_valid_hit_skips_network(self):
        url=FEED+'?hit'
        self.server.save_cache(url,b'<body>error</body>','text/html',url,'feed')
        with patch.object(self.server,'upstream',return_value=(NEW,XML,url)) as network:
            for state in ('MISS','HIT'):
                body,meta,actual=self.server.get_cached_or_fetch(url)
                self.assertEqual((body,actual),(NEW,state))
            network.assert_called_once()

    def test_trailing_error_after_chunk_boundary_and_padded_header(self):
        large=NEW.replace(b'new edition',b'x'*66000+'日本'.encode('utf-8'))
        url=FEED+'?chunked'
        self.assertEqual(self.fetch(url,large),(200,'MISS',large))
        self.assertEqual(self.fetch(url,large+b'<bad>'),(200,'STALE',large))
        padded=b' '*65537+NEW
        self.assertEqual(self.fetch(url,padded),(200,'MISS',padded))

    def test_reject_entity_declarations_without_expanding_them(self):
        xml=b'<!DOCTYPE rss [<!ENTITY note "sample">]>'+NEW.split(b'?>',1)[1]
        self.assertEqual(self.fetch(FEED+'?entity',xml)[0],502)
