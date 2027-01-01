"""Release, interrupted startup and settings regressions. No live cache or config."""
from contextlib import contextmanager
import json
import sqlite3
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import test_auto_slide as seeds
import test_http_stability as http
from ready_store import ReadyStore


class PublicationTests(unittest.TestCase):
    setUp = seeds.AtomicFullBufferSwapTests.setUp
    seed = seeds.AtomicFullBufferSwapTests.seed

    def test_restart_during_initial_load_keeps_initial_window_open(self):
        self.seed('initial', 1000, 1017)
        with self.store.connect() as c:
            c.execute("DELETE FROM status WHERE key='new_buffer_cutoff'")
        reopened = ReadyStore(self.tmp.name)
        with reopened.connect() as c:
            self.assertIsNone(reopened._buffer_cutoff(c))
        self.seed('initial', 1017, 1500)
        reopened = ReadyStore(self.tmp.name)
        with reopened.connect() as c:
            self.assertEqual(reopened._buffer_cutoff(c),1499)
        self.assertEqual(reopened.new_buffer_status()['new_buffer'],0)

    def test_release_clock_starts_after_writer_lock(self):
        self.seed('new',1500,1502)
        self.seed('reserve',2000,2010,hidden=True)
        real = self.store.connect
        clock = [1800000000.]
        @contextmanager
        def delayed():
            with real() as conn:
                def trace(statement):
                    if statement.startswith('BEGIN IMMEDIATE'):
                        clock[0] += 6
                conn.set_trace_callback(trace)
                yield conn
        # The pump and competing requests now share a monotonic commit gate.
        with (patch('ready_store.time.time',side_effect=lambda: clock[0]),
              patch('ready_store.time.monotonic',side_effect=lambda: clock[0]-1800000000.)):
            with patch.object(self.store,'connect',delayed):
                self.assertEqual(self.store.release_waiting()['released_count'],2)
            self.assertEqual(self.store.release_waiting()['released_count'],0)
            clock[0] += 4.999
            self.assertEqual(self.store.release_waiting()['released_count'],0)
            clock[0] += .002
            self.assertEqual(self.store.release_waiting()['released_count'],2)

    def test_clock_reset_cannot_stall_new_publication(self):
        self.seed('new',1500,1502)
        self.seed('reserve',2000,2010,hidden=True)
        self.store.set_status('standby_last_release_ms',(time.time()+7200)*1000)
        self.assertEqual(self.store.release_waiting()['released_count'],2)
        self.assertEqual(self.store.release_waiting()['released_count'],0)

    def test_clock_reset_or_corrupt_marker_does_not_drain_reserve(self):
        self.seed('new',1500,2000)
        self.seed('standby',2000,2360,hidden=True)
        self.store.set_status('rotation_reserve_ms','invalid')
        self.assertFalse(self.store.new_buffer_status()['auto_slide_eligible'])
        self.store.set_status('auto_slide_last_ms',int((time.time()+7200)*1000))
        self.seed('current',2400,2402,hidden=True)
        with self.store.connect() as c:
            c.execute("UPDATE articles SET ready_time=2400000 WHERE url LIKE '%/current/%'")
        self.assertEqual(self.store.release_waiting()['slid_count'],0)
        self.assertEqual(self.store.release_waiting()['slid_count'],0)
        self.assertEqual(self.store.new_buffer_status()['standby_ready'],362)

    def test_new_and_committed_tie_order_matches_manifest(self):
        self.seed('new',1500,1502)
        with self.store.connect() as c:
            for row in c.execute('SELECT url,body_file FROM articles'):
                (self.store.bodies/row['body_file']).write_text('{}')
                c.execute('UPDATE articles SET release_time=1500,item=? WHERE url=?',
                          (json.dumps({'link':row['url']}),row['url']))
        self.assertEqual([r['link'] for r in self.store.list_ready()],
                         [r['url'] for r in self.store.app_manifest('all')])


class EndpointTests(unittest.TestCase):
    setUpClass = classmethod(http.HTTPStabilityTests.setUpClass.__func__)
    tearDownClass = classmethod(http.HTTPStabilityTests.tearDownClass.__func__)
    request = http.HTTPStabilityTests.request

    def setUp(self):
        http.HTTPStabilityTests.setUp(self)
        self.tempdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tempdir.cleanup)
        self.file = Path(self.tempdir.name)/'config.json'
        self.file.write_text('{"standby_articles": 1000, "keep": [1, 2]}')
        m = self.module
        self.enterContext(patch.object(m,'CONFIG_PATH',self.file))
        self.enterContext(patch.object(m,'CFG',dict(m.CFG)))
        self.store.set_status('standby_target',1000)
        m.VIEWER_LAST_ACTIVITY = 0

    def post(self,value):
        return self.request('/api/standby-settings','POST',json.dumps({'standby_articles':value}))

    def test_exchange_http_reject_repeat_and_bounded_refill(self):
        m=self.module
        self.enterContext(patch.object(m, 'REFILL_UNTIL', 0))
        def exchange(urls):
            return self.request('/api/exchange-new','POST',json.dumps({'urls':urls}))
        for invalid in [[], [self.url]*2, ['unpublished']]:
            self.assertEqual(exchange(invalid)[0],409)
        status,d=exchange([self.url])
        self.assertEqual((status,d['consumed_count'],d['new_buffer']),(200,1,0))
        self.assertEqual(exchange([self.url])[1]['consumed_count'],0)
        with patch.object(m.time,'monotonic',return_value=m.VIEWER_LAST_ACTIVITY+250):
            self.assertTrue(m.viewer_recently_active())
        with patch.object(m.time,'monotonic',return_value=m.VIEWER_LAST_ACTIVITY+1260):
            self.assertFalse(m.viewer_recently_active())

    def test_bad_or_partial_config_not_replaced(self):
        for raw in ('{', '[]', 'null'):
            self.file.write_text(raw)
            status,data=self.post(2500)
            self.assertEqual(status,503)
            self.assertFalse(data['ok'])
            self.assertEqual(self.file.read_text(),raw)
            self.assertEqual(self.store.standby_target(),1000)

    def test_bad_number_unchanged_and_valid_retry(self):
        before = self.file.read_bytes()
        for n in (1000.5,500.9,None,[],True,0,3500):
            self.assertEqual(self.post(n)[0],400)
        self.assertEqual(before,self.file.read_bytes())
        self.assertEqual(self.post(2000)[0],200)
        self.assertEqual(self.store.standby_target(),2000)
        self.assertEqual(json.loads(self.file.read_text()),{'standby_articles':2000,'keep':[1,2]})

    def test_db_busy_does_not_replace_target(self):
        with patch.object(self.store,'set_standby_target',side_effect=sqlite3.OperationalError('busy')):
            self.assertEqual(self.post(2000)[0],503)
        self.assertEqual(self.store.standby_target(),1000)
        self.assertEqual(json.loads(self.file.read_text())['standby_articles'],1000)

    def test_db_busy_returns_retryable_release(self):
        with patch.object(self.store,'release_waiting',side_effect=sqlite3.OperationalError('database is locked')):
            status, data = self.request('/api/release-standby','POST','{}')
            self.assertEqual((status,data['ok'],data['retryable']),(503,False,True))

    def test_not_eligible_during_cooldown_and_real_shortage(self):
        with self.store.connect() as c:
            c.execute("UPDATE articles SET release_time=0")
        self.store.set_status('standby_last_release_ms',time.time()*1000)
        status,d = self.request('/api/new-buffer-state')
        self.assertEqual(status,200)
        self.assertFalse(d['can_release_from_standby'])
        self.assertEqual(d['refill_state'],'interval')
        self.assertGreater(d['release_wait_seconds'],0)
        self.store.set_status('standby_last_release_ms',0)
        self.assertTrue(self.request('/api/new-buffer-state')[1]['can_release_from_standby'])
        d = self.request('/api/standby-settings')[1]
        self.assertEqual((d['auto_release_batch'],d['auto_release_seconds']),(2,5))
        self.assertEqual((d['full_buffer_swap_batch'],d['full_buffer_swap_seconds']),(0,0))
        self.assertEqual(d['standby_shortage'],999)
