"""b300: preserve the reserve while serving new completions below target."""
import json
import test_auto_slide as fixtures
import unittest


class FreshRotation(unittest.TestCase):
    setUp = fixtures.AtomicFullBufferSwapTests.setUp
    seed = fixtures.AtomicFullBufferSwapTests.seed
    counts = fixtures.AtomicFullBufferSwapTests.counts

    def prepare(self, n, stock=1980):
        self.store.set_standby_target(2000)
        self.seed('base', 1000, 1500)
        self.seed('new', 1500, 2000)
        self.seed('reserve', 2000, 2000 + stock, hidden=True)
        self.seed('fresh', 5000, 5000 + n, hidden=True)
        with self.store.connect() as c:
            c.execute("UPDATE articles SET ready_time=2000001 WHERE url LIKE '%/fresh/%'")

    def tick(self):
        with self.store.connect() as c:
            c.execute("UPDATE status SET value='0' WHERE key='auto_slide_last_ms'")
        return self.store.release_waiting()['slid_count']

    def test_1996_real_completion_and_public_api(self):
        self.prepare(16)
        with self.store.connect() as c:
            for row in c.execute('SELECT url,body_file FROM articles'):
                (self.store.bodies / row['body_file']).write_text('{}')
                c.execute('UPDATE articles SET item=? WHERE url=?',
                          (json.dumps({'link': row['url']}), row['url']))
        state = self.store.new_buffer_status()
        self.assertFalse(state['auto_slide_eligible'])
        self.assertFalse(state['standby_full'])
        self.assertEqual(state['standby_ready'], 1996)
        self.assertEqual(self.tick(), 0)
        items = self.store.list_ready()
        self.assertEqual(len(items), 1000)
        self.assertEqual(len({r['link'] for r in items}), 1000)
        self.assertEqual([r['link'].split('/')[-1] for r in items[:16]],
                         list(map(str, range(1999, 1983, -1))))
        self.assertEqual(items[0]['ready_time'], items[0]['completed_at_ms']*1000)
        self.assertEqual(items[0]['completed_at_ms'], 1999)
        self.assertEqual(self.counts()[0], 500)
        self.assertEqual(len(self.counts()[1]), 500)
        self.assertEqual(self.tick(), 0)
        state = self.store.new_buffer_status()
        self.assertEqual((state['standby_ready'], state['standby_target']), (1996, 2000))
        self.assertFalse(state['auto_slide_eligible'])

    def test_single_completion_retry_and_tied_cutoff(self):
        self.prepare(1)
        with self.store.connect() as c:
            c.execute("UPDATE articles SET state='retry' WHERE url LIKE '%/fresh/%'")
        self.assertEqual(self.tick(), 0)
        with self.store.connect() as c:
            c.execute("UPDATE articles SET state='ready' WHERE state='retry'")
            c.execute("UPDATE articles SET release_time=1500 WHERE release_time=1501")
        self.assertEqual(self.tick(), 0)
        with self.store.connect() as c:
            c.execute("UPDATE articles SET release_time=1501 WHERE url LIKE '%/new/1501'")
        self.assertEqual(self.tick(), 0)
        self.assertEqual(self.counts()[0], 500)

    def test_burst_and_late_completion(self):
        self.prepare(21, 1900)
        self.assertEqual(self.tick(), 0)
        self.assertEqual(self.store.release_waiting()['slid_count'], 0)
        self.assertEqual(self.tick(), 0)
        self.assertEqual(self.tick(), 0)
        self.seed('late', 6000, 6001, hidden=True)
        with self.store.connect() as c:
            c.execute("UPDATE articles SET ready_time=2000002 WHERE url LIKE '%/late/%'")
        self.assertEqual(self.tick(), 0)
        self.assertEqual(self.counts()[0], 500)
        self.assertEqual(self.store.new_buffer_status()['standby_ready'], 1922)

    def test_body_revision_repair_no_republication(self):
        import hashlib
        from ready_store import SCHEMA
        self.prepare(1)
        url='https://example.org/fresh/5000'
        name=hashlib.sha256(url.encode()).hexdigest()+'.json'
        thumb='/prepared/assets/'+'1'*64+'.jpg'
        body=dict(url=url,title='saved',schema=SCHEMA,complete=True,html='<p>saved</p>',
                  assets=[thumb],thumb=thumb)
        body['revision']=self.store._snapshot_revision(body,{thumb})
        with self.store.connect() as c:
            c.execute("UPDATE articles SET title='saved',body_file=?,revision='old' WHERE url=?",(name,url))
        path=self.store.bodies/name
        path.write_text(json.dumps(body))
        self.assertFalse(self.store.reconcile_revision(url,'old'))
        self.store.asset_path(thumb).write_bytes(b'preview')
        path.write_text(json.dumps(dict(body,html='wrong')))
        self.assertFalse(self.store.reconcile_revision(url,'old'))
        path.write_text(json.dumps(body))
        self.assertTrue(self.store.reconcile_revision(url,'old'))
        self.assertFalse(self.store.reconcile_revision(url,'old'))
        with self.store.connect() as c:
            r=c.execute('SELECT revision,release_time,ready_time FROM articles WHERE url=?',(url,)).fetchone()
            self.assertEqual(tuple(r),(body['revision'],0,2000001))

    def test_restart_reload_existing_settings(self):
        import os, pathlib, shutil, subprocess, sys
        root=pathlib.Path(self.tmp.name)/'service'
        root.mkdir()
        for f in ('ready_store.py','server.py','video_stream.py'):
            shutil.copy(pathlib.Path(__file__).resolve().parents[1]/f,root/f)
        (root/'config.json').write_text('{"standby_articles":2000,"other":27}')
        program="""
import server as s,sys
assert s.CFG['other']==27 and s.READY.standby_target()==int(sys.argv[1])
assert s.MAX_NEW_BUFFER==500
n=int(sys.argv[2])
s.update_runtime_config({'standby_articles':n})
assert s.READY.set_standby_target(n)==n
"""
        for before,after in [(2000,2500),(2500,2000),(2000,2000)]:
            subprocess.run([sys.executable,'-B','-c',program,str(before),str(after)],
                           cwd=root,env=dict(os.environ,MATOME_CACHE_DIR=str(root/'cache')),
                           check=True,timeout=15)

    def test_full_refill_is_not_repeatedly_drained(self):
        self.prepare(40, 1960)
        for cycle in range(2):
            self.assertEqual(self.tick(), 0)
            self.assertEqual(self.tick(), 0)
            self.assertFalse(self.store.new_buffer_status()['auto_slide_eligible'])
            self.assertEqual(self.store.new_buffer_status()['standby_ready'], 2000+21*cycle)
            self.seed('late'+str(cycle), 6000, 6001, hidden=True)
            with self.store.connect() as c:
                c.execute("UPDATE articles SET ready_time=? WHERE url LIKE ?",
                          (2000002 + cycle*2, '%/late'+str(cycle)+'/%'))
            self.assertEqual(self.tick(), 0)
            self.assertEqual(self.tick(), 0)
            if cycle == 0:
                self.seed('refill', 7000, 7020, hidden=True)
                with self.store.connect() as c:
                    c.execute("UPDATE articles SET ready_time=2000003 WHERE url LIKE '%/refill/%'")

    def test_upgrade_ignores_stale_b301_boundary(self):
        self.prepare(1, 1255)
        with self.store.connect() as c:
            c.execute("INSERT INTO status VALUES ('rotation_since_ms','1000')")
        self.assertEqual(self.tick(), 0)
        self.assertEqual(self.tick(), 0)
        self.assertEqual(self.store.new_buffer_status()['standby_ready'], 1256)
