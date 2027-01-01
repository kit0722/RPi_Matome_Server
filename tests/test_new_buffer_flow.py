"""Regression tests for atomic new-buffer consumption and hidden Wi-Fi stock.

Run: python3 -m unittest discover -s tests -v
No user database, downloads, network calls, or systemd actions are involved.
"""
import concurrent.futures
import json
import tempfile
import unittest

from ready_store import MAX_BODY_CACHE, MAX_NEW_BUFFER, ReadyStore


class NewBufferFlowTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.store = ReadyStore(self.temp.name)
        with self.store.connect() as db:
            db.execute("INSERT OR REPLACE INTO status(key,value) VALUES (?,?)",
                       ("new_buffer_cutoff", json.dumps(1499.0)))

    def seed(self, label, start, stop, *, hidden=False, state="ready"):
        data = []
        for number in range(start, stop):
            url = f"https://example.test/{label}/{number}"
            name = f"{label}-{number}.json"
            body = {"url": url, "title": f"Article {number}",
                    "html": "<p>Prepared body</p>", "assets": []}
            (self.store.bodies / name).write_text(json.dumps(body), encoding="utf-8")
            data.append((url, json.dumps({"link": url, "source": "Example"}),
                         float(number), float(number), state, name, 33,
                         0.0 if hidden else float(number)))
        with self.store.connect() as db:
            db.executemany("""INSERT INTO articles
                (url,item,source_time,ready_time,state,body_file,schema_version,release_time)
                VALUES (?,?,?,?,?,?,?,?)""", data)

    def test_full_stock_after_one_missing_body_and_acknowledgment_during_rotation(self):
        self.store.set_standby_target(2000)
        self.seed('base',1000,1500)
        self.seed('fresh',1500,2000)
        self.seed('spare',3000,5000,hidden=True)
        def counts(base,fresh,spare):
            status=self.store.new_buffer_status()
            listing=self.store.list_ready()
            self.assertEqual(len({row['link'] for row in listing}),len(listing))
            self.assertEqual((len(listing)-status['new_buffer'],status['new_buffer'],status['standby_ready']),
                             (base,fresh,spare))
        counts(500,500,2000)
        (self.store.bodies/'base-1401.json').unlink()
        self.assertEqual(len(self.store.list_ready()),999)
        self.assertEqual(self.store.completed_count(),2999)
        self.store.maintain()
        counts(500,500,1999)
        bound=self.store.new_buffer_status()['latest_new_release_time']
        self.seed('spare',5000,5001,hidden=True)
        counts(500,500,2000)
        response=self.store.release_waiting()
        self.assertEqual((response['released_count'],response['slid_count']),(0,0))
        counts(500,500,2000)
        self.store.consume_new_buffer(through=bound)
        counts(500,0,2000)
        self.store.consume_new_buffer(through=bound)
        counts(500,0,2000)
        self.store.consume_new_buffer()
        counts(500,0,2000)

    def test_retired_body_and_inventory_share_the_same_read_lease(self):
        self.seed("lease", 1, 2)
        url = "https://example.test/lease/1"
        path = "/prepared/assets/" + "a"*64 + ".jpg"
        with self.store.connect() as db:
            db.execute("INSERT INTO asset_files VALUES (?,?)", (path, 123))
            db.execute("UPDATE articles SET assets=?, state='retired', view_until=? WHERE url=?",
                       (json.dumps([path]), 4102444800, url))
        self.assertIsNotNone(self.store.article(url))
        self.assertEqual(self.store.app_cache_info(url)["assets"], [{"path":path,"bytes":123}])
        with self.store.connect() as db:
            db.execute("UPDATE articles SET view_until=0 WHERE url=?", (url,))
        self.assertIsNone(self.store.article(url))
        self.assertIsNone(self.store.app_cache_info(url))

    def test_partial_ack_is_atomic_idempotent_and_monotonic(self):
        self.seed("base", 1000, 1500)
        self.seed("new", 1500, 1519)
        before = self.store.initial_progress()
        self.assertEqual(before["new_buffer"], 19)
        self.assertEqual(before["latest_new_release_time"], 1518.0)

        a = self.store.consume_new_buffer(through=1508)
        self.assertEqual(a["consumed_count"], 9)
        self.assertEqual(a["new_buffer"], 10)
        self.assertEqual(a["new_buffer_cutoff"], 1508.0)

        repeat = self.store.consume_new_buffer(through=1508)
        self.assertEqual(repeat["consumed_count"], 0)
        self.assertEqual(repeat["new_buffer"], 10)
        self.assertEqual(repeat["new_buffer_cutoff"], 1508.0)

        finish = self.store.consume_new_buffer(through=before["latest_new_release_time"])
        self.assertEqual(finish["consumed_count"], 10)
        self.assertEqual(finish["new_buffer"], 0)
        self.assertEqual(finish["new_buffer_cutoff"], 1518.0)
        self.assertEqual(self.store.initial_progress()["new_buffer"], 0)

    def test_lightweight_poll_matches_19_then_zero_then_two(self):
        self.seed("base", 1000, 1500)
        self.seed("new", 1500, 1519)
        self.seed("hidden", 3000, 3010, hidden=True)
        before = self.store.new_buffer_status()
        self.assertEqual(before["new_buffer"], 19)
        self.assertEqual(before["latest_new_release_time"], 1518.0)
        self.assertEqual(before["standby_ready"], 10)
        self.store.consume_new_buffer(through=before["latest_new_release_time"])
        self.assertEqual(self.store.new_buffer_status()["new_buffer"], 0)
        self.store.release_waiting()
        self.assertEqual(self.store.new_buffer_status()["new_buffer"], 2)

    def test_new_buffer_zero_before_initial_500_cutoff(self):
        # Before first 500 are committed, their count must never be
        # reported as 500 new articles by the lightweight endpoint.
        with self.store.connect() as db:
            db.execute("DELETE FROM status WHERE key='new_buffer_cutoff'")
        self.seed("initial", 1000, 1019)
        lite = self.store.new_buffer_status()
        self.assertEqual(lite["new_buffer"], 0)
        self.assertEqual(lite["latest_new_release_time"], 0.0)
        self.assertEqual(self.store.initial_progress()["new_buffer"], 0)

    def test_simultaneous_retries_do_not_ack_twice(self):
        self.seed("base", 1000, 1500)
        self.seed("new", 1500, 1519)
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
            results = list(executor.map(
                lambda _: self.store.consume_new_buffer(through=1518), range(3)))
        self.assertEqual(sum(row["consumed_count"] for row in results), 19)
        self.assertTrue(all(row["new_buffer"] == 0 for row in results))
        self.assertTrue(all(row["new_buffer_cutoff"] == 1518.0 for row in results))

    def test_standby_releases_two_distinct_articles_and_stays_hidden_before(self):
        self.seed("base", 1000, 1500)
        self.seed("new", 1500, 1519)
        self.seed("hidden", 3000, 3020, hidden=True)
        before = self.store.app_manifest(scope="all")
        self.assertEqual([x["tier"] for x in before].count("standby"), 20)
        self.assertEqual(self.store.consume_new_buffer(through=1518)["new_buffer"], 0)
        release = self.store.release_waiting()
        self.assertTrue(release["released"])
        self.assertEqual(release["released_count"], 2)
        self.assertEqual(release["new_buffer"], 2)
        # Two new URLs, not the same consumed 19.
        self.assertEqual(self.store.initial_progress()["new_buffer"], 2)
        self.assertEqual(self.store.release_waiting()["released_count"], 0)

    def test_retrying_standby_is_not_fake_available_stock(self):
        self.seed("base", 1000, 1500)
        self.seed("hidden", 3000, 3010, hidden=True, state="retry")
        self.assertEqual(self.store.initial_progress()["standby_ready"], 0)
        release = self.store.release_waiting()
        self.assertFalse(release["released"])
        self.assertEqual(release["standby"], 0)

    def test_all_manifest_includes_private_stock_without_releasing(self):
        self.seed("base", 1000, 1500)
        self.seed("new", 1500, 1519)
        self.seed("hidden", 3000, 3020, hidden=True)
        ordinary = self.store.app_manifest()
        full = self.store.app_manifest(scope="all")
        self.assertEqual(len(ordinary), 500)
        self.assertEqual(len(full), 539)
        self.assertEqual([x["tier"] for x in full].count("new"), 19)
        self.assertEqual([x["tier"] for x in full].count("committed"), MAX_BODY_CACHE)
        self.assertEqual([x["tier"] for x in full].count("standby"), 20)
        self.assertEqual(self.store.initial_progress()["new_buffer"], 19)
        self.assertEqual(self.store.standby_count(), 20)

    def test_1000_ready_standby_is_a_distinct_stock_target(self):
        self.seed("base", 1000, 1500)
        self.seed("hidden", 3000, 4000, hidden=True)
        self.assertEqual(self.store.standby_target(), 2000)
        self.store.set_standby_target(1000)
        self.assertEqual(self.store.standby_target(), 1000)
        self.assertEqual(self.store.initial_progress()["standby_ready"], 1000)
        self.assertEqual(self.store.new_buffer_status()["standby_ready"], 1000)
        self.assertEqual(self.store.new_buffer_status()["new_buffer"], 0)
        released=self.store.release_waiting()
        self.assertEqual(released["released_count"], 2)
        self.assertEqual(self.store.initial_progress()["standby_ready"], 998)
        self.assertEqual(self.store.release_waiting()["released_count"], 0)

    def test_only_server_controller_drains_stock(self):
        # The old prepare_worker auto-release loop drained the hidden stock
        # even when nobody was viewing. The server is now the sole release
        # owner and must gate its five-second timer on viewer activity.
        from pathlib import Path
        root=Path(__file__).resolve().parents[1]
        worker=(root/"prepare_worker.py").read_text(encoding="utf-8")
        server=(root/"server.py").read_text(encoding="utf-8")
        self.assertNotIn("def _auto_release_standby(",worker)
        self.assertNotIn("name='standby-auto-release'",worker)
        self.assertIn("def standby_release_pump(stop_event):",server)
        self.assertIn("if not viewer_recently_active():",server)
        self.assertIn("READY.release_waiting()",server)

    def test_full_500_remains_fixed(self):
        self.seed("base", 1000, 1500)
        self.seed("new", 1500, 2000)
        self.seed("hidden", 3000, 4000, hidden=True)
        before = self.store.new_buffer_status()
        self.assertEqual(before["new_buffer"], 500)
        self.assertEqual(before["standby_ready"], 1000)
        released = self.store.release_waiting()
        self.assertFalse(released["released"])
        self.assertEqual(released["slid_count"], 0)
        self.assertEqual(released["released_count"], 0)
        self.assertEqual(released["new_buffer"], 500)
        self.assertEqual(released["standby"], 1000)
        after = self.store.new_buffer_status()
        self.assertEqual(after["new_buffer"], 500)
        self.assertEqual(after["standby_ready"], 1000)
        self.assertEqual(after["new_buffer_cutoff"], 1499.0)
        manifest = self.store.app_manifest(scope="all")
        new_urls = [row["url"] for row in manifest if row["tier"] == "new"]
        self.assertEqual(len(new_urls), 500)
        self.assertEqual(sum("/hidden/" in url for url in new_urls), 0)
        self.assertIn("https://example.test/new/1500", new_urls)

    def test_less_than_20_ready_preserves_the_original_500(self):
        self.seed("new", 1500, 2000)
        self.seed("hidden", 3000, 3019, hidden=True)
        before = self.store.new_buffer_status()
        result = self.store.release_waiting()
        after = self.store.new_buffer_status()
        self.assertFalse(result["released"])
        self.assertEqual(result["slid_count"], 0)
        self.assertEqual(result["new_buffer"], 500)
        self.assertEqual(after["new_buffer_cutoff"], before["new_buffer_cutoff"])
        self.assertEqual(after["standby_ready"], 19)

    def test_full_batch_has_30_second_throttle_without_count_drop(self):
        self.seed("new", 1500, 2000)
        self.seed("hidden", 3000, 4020, hidden=True)
        first = self.store.release_waiting()
        second = self.store.release_waiting()
        self.assertEqual(first["slid_count"], 0)
        self.assertEqual(second["slid_count"], 0)
        self.assertEqual(second["new_buffer"], 500)
        with self.store.connect() as db:
            db.execute("INSERT OR REPLACE INTO status(key,value) VALUES (?,?)",
                       ("auto_slide_last_ms", json.dumps(0)))
        third = self.store.release_waiting()
        self.assertEqual(third["slid_count"], 0)
        self.assertEqual(third["new_buffer"], 500)
        self.assertEqual(self.store.new_buffer_status()["standby_ready"], 1020)

    def test_simultaneous_full_ticks_keep_all_rows(self):
        self.seed("new", 1500, 2000)
        self.seed("hidden", 3000, 4020, hidden=True)
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
            results = list(executor.map(lambda _: self.store.release_waiting(), range(3)))
        self.assertEqual(sum(row["slid_count"] for row in results), 0)
        self.assertTrue(all(row["new_buffer"] == 500 for row in results))
        self.assertEqual(self.store.new_buffer_status()["standby_ready"], 1020)

    def test_swap_is_invisible_to_concurrent_reader_until_commit(self):
        self.seed("new", 1500, 2000)
        self.seed("hidden", 3000, 4000, hidden=True)
        with self.store.connect() as reader:
            reader.execute("BEGIN")
            self.assertEqual(self.store._buffer_cutoff(reader),1499)
            result=self.store.exchange_new([f"https://example.test/new/{i}" for i in range(1999,1899,-1)])
            self.assertEqual(result["consumed_count"],100)
            self.assertEqual(self.store._buffer_cutoff(reader),1499)
            self.assertEqual(reader.execute("SELECT COUNT(*) FROM articles WHERE release_time>1499").fetchone()[0],500)
        after=self.store.new_buffer_status()
        self.assertEqual(after["new_buffer"],400)
        self.assertEqual(after["standby_ready"],1000)

    def test_full_buffer_slide_still_keeps_500_max(self):
        self.seed("base", 1000, 1500)
        self.seed("new", 1500, 2000)
        result = self.store.release_waiting()
        self.assertEqual(result["slid_count"], 0)
        self.assertEqual(result["new_buffer"], 500)
        self.assertLessEqual(result["new_buffer"], MAX_NEW_BUFFER)


if __name__ == "__main__":
    unittest.main()
