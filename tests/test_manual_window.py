"""Use the real SQLite store and saved files, with no external requests."""
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
import test_new_buffer_flow as fixtures
from ready_store import ReadyStore


class ManualWindow(unittest.TestCase):
    setUp = fixtures.NewBufferFlowTests.setUp
    seed = fixtures.NewBufferFlowTests.seed

    def prepare(self):
        self.seed('base', 1000, 1500)
        self.seed('new', 1500, 2000)
        self.seed('stock', 3000, 5000, hidden=True)
        self.old = self.urls('committed')
        self.fresh = self.urls('new')
        self.assertEqual((len(self.old),len(self.fresh)), (500,500))

    def urls(self, tier):
        return [r['link'] for r in self.store.list_ready() if r['window_tier']==tier]

    def test_select_unread_repeat_restart_refill_and_gc(self):
        self.prepare()
        chosen=self.fresh[1:101]
        for _ in range(3):
            self.assertEqual(self.store.release_waiting()['released_count'],0)
        self.assertEqual(self.urls('committed'),self.old)
        result=self.store.exchange_new(chosen)
        self.assertEqual((result['committed'],result['new_buffer']),(500,400))
        self.assertEqual(self.store.exchange_new(chosen)['consumed_count'],0)
        self.store.maintain()
        self.store=ReadyStore(self.temp.name)
        self.assertEqual(self.urls('committed'),chosen+self.old[:400])
        self.assertEqual(self.urls('new'),self.fresh[:1]+self.fresh[101:])
        with self.store.connect() as c:
            start=self.store._last_release_ms(c,False)/1000
        for step in range(50):
            with patch('ready_store.time.time',return_value=start+5*(step+1)+.01), patch(
                    'ready_store.time.monotonic',return_value=10000+step*5):
                self.assertEqual(self.store.release_waiting()['released_count'],2)
                self.assertEqual(self.store.release_waiting()['released_count'],0)
        self.assertEqual(self.urls('committed'),chosen+self.old[:400])
        self.assertEqual(len(self.urls('new')),500)
        self.assertEqual(self.store.standby_count(),1900)
        def retired():
            with self.store.connect() as c:
                return [r[0] for r in c.execute("SELECT url FROM articles WHERE state='retired' AND body_file IS NOT NULL ORDER BY source_time DESC")]
        self.store.maintain()
        self.assertEqual(retired(),self.old[400:])
        self.seed('stock',5000,5001,hidden=True)
        self.store.maintain()
        self.assertEqual(retired(),self.old[400:])  # active read leases
        with self.store.connect() as c:
            c.execute("UPDATE articles SET view_until=0 WHERE state='retired'")
        self.store.maintain()
        self.assertEqual(retired(),self.old[400:-1])
        self.seed('stock',5001,5100,hidden=True)
        self.store.maintain()
        self.assertEqual(retired(),[])
        self.assertEqual(self.store.standby_count(),2000)
        self.assertEqual(self.urls('committed'),chosen+self.old[:400])

    def test_invalid_or_simultaneous_selection(self):
        self.prepare()
        for invalid in ([], self.fresh[:101], self.fresh[:1]*2, ['unknown']):
            with self.assertRaises(ValueError):
                self.store.exchange_new(invalid)
        self.assertEqual(self.urls('committed'),self.old)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results=list(pool.map(self.store.exchange_new,[self.fresh[:100]]*2))
        self.assertEqual(sorted(x['consumed_count'] for x in results),[0,100])
        self.assertEqual(self.urls('committed'),self.fresh[:100]+self.old[:400])
