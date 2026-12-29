"""Loopback HTTP integration with a disposable cache, no external requests."""
import hashlib
import http.client
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch


class HTTPStabilityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp=tempfile.TemporaryDirectory()
        with patch.dict(os.environ,{'MATOME_CACHE_DIR':cls.temp.name}):
            spec=importlib.util.spec_from_file_location('matome_http_test',Path(__file__).resolve().parents[1]/'server.py')
            cls.module=importlib.util.module_from_spec(spec)
            spec.loader.exec_module(cls.module)
        class QuietHandler(cls.module.Handler):
            def log_message(self,*args):pass
        cls.http=cls.module.ThreadingHTTPServer(('127.0.0.1',0),QuietHandler)
        cls.thread=threading.Thread(target=cls.http.serve_forever,daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.http.shutdown();cls.http.server_close();cls.thread.join(timeout=3)
        cls.module.MAINTENANCE.shutdown(wait=True)
        cls.module.REFRESH.shutdown(wait=True)
        cls.temp.cleanup()

    def setUp(self):
        # Complete the previous case's async lease/GC run before resetting its
        # DB, just as tearDownClass does before disposing this loopback store.
        self.module.MAINTENANCE.submit(lambda: None).result(timeout=10)
        self.store=self.module.READY
        with self.store.connect() as c:
            c.execute('DELETE FROM articles')
            c.execute("INSERT OR REPLACE INTO status VALUES ('new_buffer_cutoff','1499')")
        self.url='https://example.test/http-article'
        filename=hashlib.sha256(self.url.encode()).hexdigest()+'.json'
        (self.store.bodies/filename).write_text(json.dumps({'url':self.url,'original_url':self.url,'html':'<p>body</p>','title':'test','assets':[],'ready_time':1500000}))
        with self.store.connect() as c:
            c.execute('''INSERT INTO articles(url,item,source_time,ready_time,state,body_file,schema_version,release_time)
              VALUES (?,?,?,?,?,?,?,?)''',(self.url,json.dumps({'link':self.url,'title':'test'}),1500,1500000,'ready',filename,33,1500))

    def request(self,path,method='GET',body=None,headers=None):
        conn=http.client.HTTPConnection('127.0.0.1',self.http.server_port,timeout=3)
        self.addCleanup(conn.close)
        conn.request(method,path,body=body,headers=headers or {})
        res=conn.getresponse();raw=res.read()
        return res.status,json.loads(raw)

    def test_http_reader_never_sees_a_half_published_revision(self):
        thumb=self.store.save_asset(b'http-fixture','image/png')['path']
        def write(html):
            with self.store.connect() as c:
                c.execute("UPDATE articles SET state='preparing' WHERE url=?",(self.url,))
            self.store.publish(self.url,dict(schema=33,title='test',complete=True,html=html,
                                             assets=[thumb],thumb=thumb))
        write('<p>old</p>')
        api='/api/app-article?url='+self.module.urllib.parse.quote(self.url,safe='')
        prior=self.store.app_cache_info(self.url)['revision']
        saved=self.store.atomic
        seen=[]
        def interleaved(path, data):
            saved(path, data)
            status, payload=self.request(api+'&rev='+prior)
            seen.append((status, payload.get('article',{}).get('html')))
        with patch.object(self.store,'atomic',side_effect=interleaved):
            write('<p>new</p>')
        self.assertEqual(seen,[(200,'<p>old</p>')])
        self.assertEqual(self.request(api+'&rev='+prior)[0],409)
        fresh=self.store.app_cache_info(self.url)['revision']
        self.assertNotEqual(fresh,prior)
        status, payload=self.request(api+'&rev='+fresh)
        self.assertEqual((status,payload['article']['html']),(200,'<p>new</p>'))
        self.assertEqual(payload['article']['revision'],payload['cache']['revision'])

    def test_passive_list_is_not_a_view(self):
        self.module.VIEWER_LAST_ACTIVITY=0
        status,listing=self.request('/api/ready-list',headers={'X-Matome-Purpose':'prefetch'})
        self.assertEqual(status,200)
        self.assertEqual(listing['items'][0]['link'],self.url)
        self.assertFalse(self.module.viewer_recently_active())
        self.assertEqual(self.request('/api/ready-list')[0],200)
        self.assertTrue(self.module.viewer_recently_active())

    def test_passive_body_preserves_previous_activity_time(self):
        self.module.VIEWER_LAST_ACTIVITY=1
        path='/api/ready-article?url='+self.module.urllib.parse.quote(self.url,safe='')
        status,body=self.request(path,headers={'x-matome-purpose':'prefetch'})
        self.assertEqual(status,200)
        self.assertEqual(body['article']['html'],'<p>body</p>')
        self.assertEqual(self.module.VIEWER_LAST_ACTIVITY,1)
        self.assertEqual(self.request(path)[0],200)
        self.assertTrue(self.module.viewer_recently_active())

    def test_passive_retention_renews_the_lease_only(self):
        self.module.VIEWER_LAST_ACTIVITY=0
        payload=json.dumps({'urls':[self.url]})
        path='/api/ready-lease-batch'
        status,body=self.request(path,'POST',payload,{'X-Matome-Purpose':'prefetch'})
        self.assertEqual(status,200)
        self.assertTrue(body['ok'])
        with self.store.connect() as c:
            self.assertTrue(c.execute('SELECT 1 FROM article_owners WHERE url=?',(self.url,)).fetchone())
        self.assertFalse(self.module.viewer_recently_active())
        self.assertEqual(self.request(path,'POST',payload)[0],200)
        self.assertTrue(self.module.viewer_recently_active())

    def test_article_list_and_small_state_agree(self):
        status,listing=self.request('/api/ready-list')
        self.assertEqual(status,200)
        self.assertEqual(len(listing['items']),1)
        status,state=self.request('/api/new-buffer-state')
        self.assertEqual(state['new_buffer'],1)
        status,body=self.request('/api/ready-article?url='+self.module.urllib.parse.quote(self.url,safe=''))
        self.assertEqual(status,200)
        self.assertEqual(body['article']['html'],'<p>body</p>')

    def test_worker_image_fallback_legacy_snapshot(self):
        file=self.store.bodies/(hashlib.sha256(self.url.encode()).hexdigest()+'.json')
        old=json.loads(file.read_text())
        proxy='http://127.0.0.1:38911/api/proxy?url='
        anchor='<a class="prepared-image-fallback" href="{}">open</a>'
        ordinary='<a href="'+proxy+'example">other</a>'
        src='https://img.example.test/a.gif?a=1&b=%20'
        old['html']=anchor.format(proxy+self.module.urllib.parse.quote(src,safe=''))+ordinary+anchor.format(proxy+'javascript%3Aalert(1)')
        file.write_text(json.dumps(old))
        status,body=self.request('/api/ready-article?url='+self.module.urllib.parse.quote(self.url,safe=''))
        self.assertEqual(status,200)
        self.assertEqual(body['article']['html'],anchor.format(src.replace('&','&amp;'))+ordinary+anchor.format('#'))
        self.assertEqual(json.loads(file.read_text()),old)

    def test_bad_json_and_non_objects_do_not_consume_buffer(self):
        for body in ['{broken','[]','null','42','"text"']:
            with self.subTest(body=body):
                status,result=self.request('/api/consume-new-buffer','POST',body)
                self.assertEqual(status,400)
                self.assertFalse(result['ok'])
                self.assertEqual(self.store.new_buffer_status()['new_buffer'],1)

    def test_invalid_ack_bound_does_not_consume_and_valid_retry_is_idempotent(self):
        for bound in ['bad',0,-1]:
            status,_=self.request('/api/consume-new-buffer','POST',json.dumps({'through':bound}))
            self.assertEqual(status,400)
        for expected in [1,0]:
            status,result=self.request('/api/consume-new-buffer','POST','{"through":1500}')
            self.assertEqual(status,200)
            self.assertEqual(result['consumed_count'],expected)
            self.assertEqual(result['new_buffer'],0)
            self.assertEqual(len(result['items']),1)

    def test_invalid_length_is_rejected_before_read(self):
        for length,expected in [('-1',400),('bad',400),('2000001',413)]:
            with self.subTest(length=length):
                status,result=self.request('/api/consume-new-buffer','POST',headers={'Content-Length':length})
                self.assertEqual(status,expected)
                self.assertFalse(result['ok'])

    def test_busy_acknowledgement_recovers_without_losing_batch(self):
        with self.store.connect() as writer:
            writer.execute('BEGIN IMMEDIATE')
            conn=http.client.HTTPConnection('127.0.0.1',self.http.server_port,timeout=6)
            self.addCleanup(conn.close)
            conn.request('POST','/api/consume-new-buffer',body='{"through":1500}')
            response=conn.getresponse()
            self.assertEqual(response.status,503)
            self.assertTrue(json.loads(response.read())['retryable'])
            self.assertEqual(self.store.new_buffer_status()['new_buffer'],1)
        status,result=self.request('/api/consume-new-buffer','POST','{"through":1500}')
        self.assertEqual(status,200)
        self.assertEqual(result['new_buffer'],0)
        self.assertEqual(result['items'][0]['link'],self.url)
