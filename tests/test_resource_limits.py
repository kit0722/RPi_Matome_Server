"""Bounded state and client disconnect tests, all on temporary data."""
import gc
import importlib.util
import json
import os
from pathlib import Path
import socket
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
import ready_store as ready


class ResourceLimits(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        spec=importlib.util.spec_from_file_location('test_limits',ROOT/'server.py')
        self.mod=importlib.util.module_from_spec(spec)
        with patch.dict(os.environ,MATOME_CACHE_DIR=tmp.name):
            spec.loader.exec_module(self.mod)
        self.addCleanup(self.mod.REFRESH.shutdown)
        self.addCleanup(self.mod.MAINTENANCE.shutdown)
        self.store=self.mod.READY

    def test_cancel_without_followup_is_bounded(self):
        for n in range(8000):
            self.assertTrue(self.mod.cancel_request('cancelled-'+str(n)))
        self.assertLessEqual(len(self.mod.CANCEL_EARLY),2048)
        self.assertTrue(self.mod.register_cancel_event('cancelled-7999').is_set())
        self.assertFalse(self.mod.register_cancel_event('cancelled-1').is_set())

    def test_cancelled_ids_expire_without_another_registration(self):
        with patch.object(self.mod.time,'monotonic',return_value=10):
            self.mod.cancel_request('previous')
            self.mod.cancel_request('longer-id')
        with patch.object(self.mod.time,'monotonic',return_value=29):
            self.mod.cancel_request('previous')
        with patch.object(self.mod.time,'monotonic',return_value=41):
            self.mod.cancel_request('current-key')
            self.assertNotIn('longer-id',self.mod.CANCEL_EARLY)
            self.assertTrue(self.mod.register_cancel_event('previous').is_set())
        self.assertFalse(self.mod.cancel_request('short'))

    def test_late_completion_does_not_disarm_a_reused_request_id(self):
        a=self.mod.register_cancel_event('one-shared-id')
        b=self.mod.register_cancel_event('one-shared-id')
        self.mod.unregister_cancel_event('one-shared-id',a)
        self.mod.cancel_request('one-shared-id')
        self.assertTrue(b.is_set())
        self.mod.unregister_cancel_event('one-shared-id',b)
        self.assertFalse(self.mod.CANCEL_EVENTS)

    def test_partial_and_silent_viewer_connections_released(self):
        class Short(self.mod.ViewerHandler):
            client_inactivity=.12
            def log_message(self,*a):pass
        with self.mod.ThreadingHTTPServer(('127.0.0.1',0),Short) as server:
            t=threading.Thread(target=server.serve_forever,args=(.03,),daemon=True)
            t.start()
            try:
                for fragment in (b'',b'GET /',b'GET /api/health HTTP/1.1\r\nHost: local'):
                    with self.subTest(fragment=fragment),socket.create_connection(server.server_address,timeout=.9) as c:
                        if fragment:c.sendall(fragment)
                        self.assertEqual(c.recv(1),b'')
                with socket.create_connection(server.server_address,timeout=2) as c:
                    c.sendall(b'GET /api/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n')
                    self.assertIn(b'200 OK',c.recv(1024))
            finally:
                server.shutdown()
                t.join(2)
                self.assertFalse(t.is_alive())

    def seed(self,amount,size):
        urls=[]
        with self.store.connect() as c:
            for i in range(amount):
                url=f'https://example.test/archives/{i+10000}.html'
                urls.append(url)
                name=str(i)+'.json'
                raw=json.dumps(dict(url=url,title=str(i),revision='1',html='<p>'+'x'*size+'</p>'))
                (self.store.bodies/name).write_text(raw)
                c.execute("""INSERT INTO articles(url,title,item,source_time,ready_time,state,body_file,schema_version,revision,release_time)
                    VALUES(?,?,?,?,?,'ready',?,?,?,?)""",(url,str(i),'{}',1000+i,2000+i,name,ready.SCHEMA,'1',1000+i))
        return urls

    def test_large_reads_evict_by_bytes_without_losing_the_article(self):
        urls=self.seed(34,240000)
        for url in urls:self.assertEqual(self.store.article(url)['url'],url)
        cache=self.store._article_cache
        self.assertLessEqual(sum(k[2] for k in cache),4*1024*1024)
        self.assertLess(len(cache),32)
        self.assertIs(self.store.article(urls[-1]),self.store.article(urls[-1]))
        self.assertEqual(self.store.article(urls[0])['url'],urls[0])
        self.assertLessEqual(sum(k[2] for k in cache),4*1024*1024)

    def test_oversize_read_does_not_displace_smaller_frequent_entries(self):
        a,b=self.seed(2,20)
        first=self.store.article(a)
        name=self.store.bodies/'1.json'
        obj=json.loads(name.read_text())
        obj['html']='本'*(1500000)
        name.write_text(json.dumps(obj,ensure_ascii=False))
        self.assertEqual(len(self.store.article(b)['html']),1500000)
        self.assertEqual(len(self.store._article_cache),1)
        self.assertIs(first,self.store.article(a))

    def test_small_cache_count_and_stale_generations(self):
        urls=self.seed(39,60)
        for url in urls:self.assertIsNotNone(self.store.article(url))
        self.assertEqual(len(self.store._article_cache),32)
        name=self.store.bodies/'38.json'
        payload=json.loads(name.read_text())
        payload['html']='<p>updated</p>'
        name.write_text(json.dumps(payload))
        self.assertEqual(self.store.article(urls[-1])['html'],payload['html'])
        self.assertEqual(sum(k[0]==name.name for k in self.store._article_cache),1)

    def test_publication_reuses_parser_type_without_retaining_per_story_closures(self):
        original=gc.isenabled()
        gc.collect()
        gc.disable()
        try:
            before=len(ready._StoryText.__subclasses__())
            asset='/prepared/assets/'+'7'*64+'.jpg'
            for i in range(120):
                snapshot=dict(complete=True,schema=ready.SCHEMA,assets=[asset],thumb=asset,title='確認',
                              html='<div data-reader-head="1">1. 見出し</div><script>不正な要素</script>')
                with self.assertRaisesRegex(ValueError,'active/unprepared element'):
                    self.store.publish('https://example.test/archives/12345.html',snapshot)
            self.assertEqual(len(ready._StoryText.__subclasses__()),before)
        finally:
            if original:gc.enable()
            gc.collect()


    def test_reading_same_fresh_page_avoids_pending_writes(self):
        import io,time,urllib.parse
        url='https://example.test/archive/100'
        self.mod.save_cache(url,b'content','text/html',url,'text')
        with patch.object(self.mod.REFRESH,'submit') as submit:
            from unittest.mock import Mock
            for _ in range(20):
                target=Mock(wfile=io.BytesIO())
                self.mod.Handler.api_article_cache(target,urllib.parse.urlsplit('/api/article-cache?url='+url))
                self.assertEqual(target.wfile.getvalue(),b'content')
                target.send_response.assert_called_once_with(200)
            self.assertEqual(submit.call_count,0)

    def test_touch_queue_is_bounded_and_pending_work_coalesced(self):
        from concurrent.futures import Future
        calls=[]
        def hold(fn,*args):
            calls.append((fn,args,Future()))
            return calls[-1][-1]
        with patch.object(self.mod.REFRESH,'submit',side_effect=hold):
            for _ in range(8000):self.mod.schedule_touch('one',dict(last_access=0))
            self.assertEqual(len(calls),1)
            for n in range(4096):self.mod.schedule_touch('unique'+str(n),dict(last_access=0))
            self.assertLessEqual(len(calls),128)
            for _,_,f in calls:f.cancel()
            self.assertFalse(self.mod.TOUCH_PENDING)
            self.mod.schedule_touch('one',dict(last_access=0))
            self.assertGreater(len(calls),1)
            calls[-1][-1].set_exception(OSError('disk busy'))
            self.assertFalse(self.mod.TOUCH_PENDING)
        with patch.object(self.mod.REFRESH,'submit',side_effect=RuntimeError('shutdown')):
            self.mod.schedule_touch('one',dict(last_access=0))
            self.assertFalse(self.mod.TOUCH_PENDING)

    def test_bad_size_does_not_return_partial_article(self):
        import io,urllib.parse
        from unittest.mock import Mock
        url='https://example.test/archives/200'
        meta=self.mod.save_cache(url,b'complete','text/html',url,'text')
        (self.mod.DATA/meta['file_name']).write_bytes(b'part')
        target=Mock(wfile=io.BytesIO())
        self.mod.Handler.api_article_cache(target,urllib.parse.urlsplit('/api/article-cache?url='+url))
        target.send_response.assert_called_once_with(404)
        self.assertFalse(target.wfile.getvalue())

    def test_http_error_classification_and_worker_response_cleanup(self):
        import io,runpy,urllib.error,urllib.parse
        from unittest.mock import Mock
        with patch.dict(sys.modules,server=self.mod):
            worker=runpy.run_path(str(ROOT/'prepare_worker.py'))
        for number in (401,403,404,410,429,503):
            with self.subTest(code=number):
                body=io.BytesIO(b'not sent to the browser')
                url='https://example.test/index.rdf'
                problem=urllib.error.HTTPError(url,number,'status',{},body)
                req=urllib.parse.urlsplit('/api/proxy?url='+url+'&rid=one-recovery-id')
                handler=Mock()
                with patch('urllib.request.urlopen',side_effect=problem),patch('subprocess.run')as curl:
                    worker['PreparationHandler'].api_proxy(handler,req)
                    handler._json.assert_called_once_with({'ok':False,'error':'upstream HTTP '+str(number)},502)
                    self.assertTrue(body.closed)
                    self.assertNotIn('one-recovery-id',self.mod.CANCEL_EVENTS)
                    curl.assert_not_called()


    def test_preparation_reuses_only_one_wal_reader_and_never_pins_a_transaction(self):
        import sqlite3
        batch=self.store.preparation_batch()
        self.addCleanup(batch.close)
        with patch.object(self.store,'open_viewer_reader',wraps=self.store.open_viewer_reader) as op:
            for n in range(200):
                batch.begin()
                self.store.set_status_many({'activity':'記事準備','current_url':'link-'+str(n)})
            self.assertEqual(op.call_count,1)
        anchor=batch.reader
        self.assertFalse(anchor.in_transaction)
        with self.store.connect() as c:
            self.assertEqual(c.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()[0],0)
        self.assertEqual(anchor.execute("SELECT value FROM status WHERE key='current_url'").fetchone()[0],'"link-199"')
        batch.close()
        batch.close()
        self.assertIsNone(batch.reader)
        with self.assertRaises(sqlite3.ProgrammingError):anchor.execute('SELECT 1')
        batch.begin()
        self.assertIsNot(batch.reader,anchor)

    def test_preparation_reader_failure_does_not_delay_publication(self):
        import sqlite3
        batch=self.store.preparation_batch()
        self.addCleanup(batch.close)
        with patch.object(self.store,'open_viewer_reader',side_effect=sqlite3.OperationalError('busy')) as op:
            for _ in range(10):batch.begin()
            self.assertEqual(op.call_count,1)
            self.assertIsNone(batch.reader)
        self.store.set_status_many({'worker':{'state':'running'},'activity':'継続'})
        with self.store.connect() as c:
            self.assertEqual(c.execute("SELECT value FROM status WHERE key='activity'").fetchone()[0],'"継続"')

    def test_status_pair_is_atomic_and_idle_duplicates_do_not_dirty_pages(self):
        import sqlite3
        self.store.set_status_many({'activity':'既存','current_url':'before'})
        with self.store.connect() as c:
            c.execute('''CREATE TRIGGER denied BEFORE UPDATE ON status
                WHEN NEW.key='current_url' BEGIN SELECT RAISE(ABORT,'simulation'); END''')
        with self.store.connect() as monitor:
            ver=monitor.execute('PRAGMA data_version').fetchone()[0]
            for _ in range(32):self.store.set_status('activity','既存')
            self.assertEqual(monitor.execute('PRAGMA data_version').fetchone()[0],ver)
            with self.assertRaises(sqlite3.IntegrityError):
                self.store.set_status_many({'activity':'変更','current_url':'after'})
            self.assertEqual(monitor.execute("SELECT value FROM status WHERE key='activity'").fetchone()[0],'"既存"')

    def test_thumbnail_uses_checked_stream_and_does_not_serve_missing_bytes(self):
        import io,urllib.parse
        from unittest.mock import Mock
        url='https://example.test/archives/100'
        thumb='https://example.test/images/logo.png'
        q=urllib.parse.urlsplit('/api/thumb?article='+url)
        meta=self.mod.save_cache(thumb,b'photo','image/png',thumb,'image')
        path=self.mod.DATA/meta['file_name']
        with patch.object(self.mod,'load_thumb_map',return_value={url:thumb}),patch.object(self.mod,'touch')as touch:
            for case in ('normal','head','replaced','missing'):
                target=Mock(wfile=io.BytesIO(),command='HEAD' if case=='head' else 'GET')
                if case=='replaced':
                    temporary=path.with_suffix('.other')
                    temporary.write_bytes(b'photo')
                    path.unlink()
                    path.symlink_to(temporary)
                if case=='missing':path.unlink()
                self.mod.Handler.api_thumb(target,q)
                target.send_response.assert_called_once_with(200 if case in ('normal','head') else 404)
                self.assertEqual(target.wfile.getvalue(),b'photo' if case=='normal'else b'')
            touch.assert_not_called()


    def test_revision_repair_has_a_bounded_backlog_and_reopens_on_completion(self):
        from concurrent.futures import Future
        jobs=[]
        def hold(fn,*args):
            jobs.append((fn,args,Future()))
            return jobs[-1][2]
        with patch.object(self.mod.MAINTENANCE,'submit',side_effect=hold),patch.object(self.store,'reconcile_revision') as repair:
            for _ in range(1000):self.mod.schedule_revision('a','one')
            self.assertEqual(len(jobs),1)
            self.mod.schedule_revision('a','two')
            self.assertEqual(len(jobs),2)
            for n in range(5000):self.mod.schedule_revision(str(n),'v')
            self.assertLessEqual(len(jobs),128)
            fn,args,f=jobs[0]
            f.set_result(fn(*args))
            repair.assert_called_once_with('a','one')
            for _,_,f in jobs[1:]:f.cancel()
            self.assertFalse(self.mod.REVISION_PENDING)
            previous=len(jobs)
            self.mod.schedule_revision('a','one')
            self.assertEqual(len(jobs),previous+1)
            jobs[-1][2].set_exception(OSError('disk busy'))
            self.assertFalse(self.mod.REVISION_PENDING)

    def test_retention_keeps_one_forced_followup_during_a_running_scan(self):
        from concurrent.futures import Future
        jobs=[]
        def hold(fn,*args):
            jobs.append((fn,args,Future()))
            return jobs[-1][2]
        def run(i):
            fn,args,f=jobs[i]
            f.set_result(fn(*args))
        with patch.object(self.mod.MAINTENANCE,'submit',side_effect=hold),patch.object(self.store,'maintain_if_due') as sweep:
            for _ in range(1000):
                self.mod.schedule_retention()
                self.mod.schedule_retention(force=True)
            self.assertLessEqual(len(jobs),2)
            self.assertGreater(len(jobs),0)
            def changed(*args):
                for _ in range(300):self.mod.schedule_retention(force=True)
            sweep.side_effect=changed
            run(0)
            sweep.side_effect=None
            self.assertLessEqual(len(jobs),2)
            self.assertEqual(len(jobs),2)
            self.mod.schedule_retention(force=True)
            self.assertEqual(len(jobs),2)
            run(1)
            sweep.assert_called_with(0)
            self.assertEqual(sweep.call_count,2)
            self.mod.schedule_retention()
            jobs[2][2].cancel()
            self.mod.schedule_retention()
            self.assertEqual(len(jobs),4)
            run(3)
            sweep.assert_called_with()

    def test_maintenance_executor_shutdown_does_not_strand_new_requests(self):
        with patch.object(self.mod.MAINTENANCE,'submit',side_effect=RuntimeError('stopping')):
            self.mod.schedule_revision('url','rev')
            self.mod.schedule_retention(force=True)
        self.assertFalse(self.mod.REVISION_PENDING)
        with patch.object(self.store,'maintain_if_due') as sweep,patch.object(self.store,'reconcile_revision') as repair:
            self.mod.schedule_retention()
            self.mod.schedule_revision('url','rev')
            self.mod.MAINTENANCE.submit(lambda: None).result(timeout=3)
            sweep.assert_called_once_with()
            repair.assert_called_once_with('url','rev')

    def test_worker_releases_sqlite_and_server_on_idle_retry_recycle_and_stop(self):
        import runpy
        from unittest.mock import Mock
        with patch.dict(sys.modules,server=self.mod):
            worker=runpy.run_path(str(ROOT/'prepare_worker.py'))
        run=worker['run']
        job={'title':'title','link':'https://example.test/a'}
        for case in ('idle','fail','recycle','stop','close-error'):
            with self.subTest(case=case):
                store=Mock()
                batch=store.preparation_batch.return_value
                store.next_job.return_value=None if case=='idle' else job
                browser=Mock()
                browser.discover.return_value={'items':[job]}
                browser.should_recycle.return_value=case=='recycle'
                if case=='close-error':browser.close.side_effect=OSError('close error')
                server=Mock(server_port=1)
                def prepare(*args):
                    if case=='fail':raise ValueError('article failure')
                    if case in ('stop','close-error'):raise SystemExit()
                    return False
                def pause(*args):
                    self.assertTrue(batch.close.called)
                    raise SystemExit()
                overrides=dict(STORE=store,cleanup_stale_selenium_sessions=Mock(),configured_sources=Mock(return_value=set()),
                    ThreadingHTTPServer=Mock(return_value=server),Browser=Mock(return_value=browser),
                    maintain_completed=Mock(),_prepare_claimed_job=prepare,_log_failure_event=Mock(),_selenium_log=Mock())
                with patch.dict(run.__globals__,overrides),patch.object(self.mod,'load_snapshot',return_value=None), \
                        patch('threading.Thread'),patch('signal.signal'),patch('time.sleep',side_effect=pause):
                    with self.assertRaises((SystemExit,OSError) if case=='close-error' else SystemExit):run()
                self.assertTrue(batch.begin.called)
                self.assertTrue(batch.close.called)
                browser.close.assert_called_once_with()
                server.shutdown.assert_called_once_with()
                server.server_close.assert_called_once_with()
                self.assertEqual(store.fail.call_count,int(case=='fail'))
                if case!='idle':store.set_status_many.assert_called_once_with({'activity':'準備中: title','current_url':job['link']})


if __name__=='__main__':unittest.main()
