"""Use a private cache for every test. No live URLs, transfers or service operations."""
import fcntl
import hashlib
import importlib.util
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
A = "https://example.invalid/item/1"
B = "https://example.invalid/item/2"


def slot(url):
    # Pin the layout across viewer/worker versions, independently of server constants.
    return int(hashlib.sha256(url.encode()).hexdigest()[:8], 16) % 4096


def child_attempt(cache, url):
    # A fresh interpreter opens its own database, module and lock descriptor.
    script = r"""
import fcntl, os, sys
sys.path.insert(0, sys.argv[1])
os.environ['MATOME_CACHE_DIR'] = sys.argv[2]
import server
original = fcntl.flock
def attempt(fd, flags):
    return original(fd, flags | fcntl.LOCK_NB)
fcntl.flock = attempt
try:
    with server.cache_url_lock(sys.argv[3]):
        print('acquired')
except BlockingIOError:
    print('busy')
"""
    result = subprocess.run(
        [sys.executable, "-IB", "-c", script, str(ROOT), str(cache), url],
        check=True, capture_output=True, timeout=12, text=True)
    return result.stdout.strip()


class CacheSlotTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.cache = self.root / "cache"
        spec = importlib.util.spec_from_file_location("cache_test", ROOT / "server.py")
        self.s = importlib.util.module_from_spec(spec)
        with patch.dict(os.environ, {"MATOME_CACHE_DIR": str(self.cache)}):
            spec.loader.exec_module(self.s)
        self.addCleanup(self.s.MAINTENANCE.shutdown, wait=True)
        self.addCleanup(self.s.REFRESH.shutdown, wait=True)
        self.locks = self.s.CACHE_LOCK_DIR
        self.assertEqual(self.locks.resolve(), (self.cache / "locks").resolve())
        self.target = self.locks / f"slot-{slot(A):03x}.lock"

    def test_daily_distinct_urls_are_bounded_and_repeatable(self):
        urls = [f"https://example.invalid/fixture/{i}" for i in range(6131)]
        expected = {f"slot-{slot(u):03x}.lock" for u in urls}
        self.assertEqual(len(expected), 3178)
        for _ in range(2):
            for url in urls:
                with self.s.cache_url_lock(url):
                    pass
            self.assertEqual({p.name for p in self.locks.iterdir()}, expected)
        self.assertEqual(self.s.CACHE_LOCK_SLOTS, 4096)

    def test_legacy_files_and_other_data_are_untouched(self):
        legacy = self.locks / (hashlib.sha256(A.encode()).hexdigest() + ".lock")
        legacy.touch()
        other = self.locks / "kept"
        other.write_bytes(b"retained")
        before = legacy.stat()
        with self.s.cache_url_lock(A):
            self.assertEqual(self.target.stat().st_size, 0)
            self.assertEqual(stat.S_IMODE(self.target.stat().st_mode), 0o600)
        self.assertEqual(before.st_ino, legacy.stat().st_ino)
        self.assertEqual(before.st_mtime_ns, legacy.stat().st_mtime_ns)
        self.assertEqual(other.read_bytes(), b"retained")

    def test_independent_process_exclusion_and_release(self):
        with self.s.cache_url_lock(A):
            self.assertEqual(child_attempt(self.cache, A), "busy")
        self.assertEqual(child_attempt(self.cache, A), "acquired")

    def test_other_slot_can_proceed_across_processes(self):
        self.assertNotEqual(slot(A), slot(B))
        with self.s.cache_url_lock(A):
            self.assertEqual(child_attempt(self.cache, B), "acquired")

    def test_exception_releases_descriptor_and_thread_guard(self):
        with self.assertRaisesRegex(ValueError, "incomplete"):
            with self.s.cache_url_lock(A):
                raise ValueError("incomplete")
        self.assertEqual(child_attempt(self.cache, A), "acquired")
        with self.s.cache_url_lock(A):
            self.assertEqual(child_attempt(self.cache, A), "busy")

    def test_same_slot_nested_in_this_thread_does_not_relock(self):
        original = fcntl.flock
        def acquire(fd, mode):
            return original(fd, mode | fcntl.LOCK_NB)
        with patch.object(self.s, "CACHE_LOCK_SLOTS", 1), patch.object(
                fcntl, "flock", side_effect=acquire) as spy:
            with self.s.cache_url_lock(A):
                with self.s.cache_url_lock(A), self.s.cache_url_lock(B):
                    self.assertEqual(spy.call_count, 1)
            with self.s.cache_url_lock(A):
                self.assertEqual(spy.call_count, 2)

    def test_same_slot_never_shares_cached_bytes_or_metadata(self):
        def reply(url, **kwargs):
            return url.encode(), "text/plain", url
        with patch.object(self.s, "CACHE_LOCK_SLOTS", 1), patch.object(
                self.s, "upstream", side_effect=reply) as call:
            for state in ("MISS", "HIT"):
                for url in (A, B):
                    body, meta, tag = self.s.get_cached_or_fetch(url)
                    self.assertEqual((body, meta["url"], tag), (url.encode(), url, state))
            self.assertEqual(call.call_count, 2)
            self.assertEqual(len(list(self.locks.iterdir())), 1)
            self.assertNotEqual(self.s.get_meta(A)["file_name"], self.s.get_meta(B)["file_name"])

    def test_two_threads_share_one_origin_request(self):
        entered = threading.Event()
        waiting = threading.Event()
        original = self.s.cache_url_lock
        def lock(url, **kwargs):
            if entered.is_set():
                waiting.set()
            return original(url, **kwargs)
        def reply(url, **kwargs):
            entered.set()
            self.assertTrue(waiting.wait(5))
            return b"fixture", "text/plain", url
        with patch.object(self.s, "cache_url_lock", side_effect=lock), patch.object(
                self.s, "upstream", side_effect=reply) as call, ThreadPoolExecutor(2) as pool:
            left = pool.submit(self.s.get_cached_or_fetch, A)
            self.assertTrue(entered.wait(5))
            right = pool.submit(self.s.get_cached_or_fetch, A)
            responses = [job.result(timeout=10) for job in (left, right)]
            self.assertEqual([(v[0], v[2]) for v in responses],
                             [(b"fixture", "MISS"), (b"fixture", "HIT")])
            self.assertEqual(call.call_count, 1)

    def test_file_contention_is_bounded_and_never_starts_a_second_download(self):
        self.s.save_cache(A, b"archive", "text/plain", A, "text")
        with self.target.open("wb") as busy, patch.object(self.s, "upstream") as fetch:
            fcntl.flock(busy, fcntl.LOCK_EX)
            started = time.monotonic()
            body, _, tag = self.s.get_cached_or_fetch(A, force=True, timeout=.25)
            elapsed = time.monotonic() - started
            self.assertGreaterEqual(elapsed, .20)
            self.assertLess(elapsed, 1.5)
            self.assertEqual((body, tag), (b"archive", "STALE"))
            fetch.assert_not_called()
        self.assertEqual(child_attempt(self.cache, A), "acquired")

    def test_local_wait_cancels_and_does_not_occupy_the_network(self):
        signal = threading.Event()
        waiting = threading.Event()
        def run():
            waiting.set()
            return self.s.get_cached_or_fetch(A, timeout=10, cancel_event=signal)
        with ThreadPoolExecutor(1) as pool, patch.object(self.s, "upstream") as fetch:
            with self.s.cache_url_lock(A):
                task = pool.submit(run)
                self.assertTrue(waiting.wait(1))
                time.sleep(.1)
                self.assertFalse(task.done())
                signal.set()
                with self.assertRaises(self.s.CacheWaitExpired):
                    task.result(timeout=1)
                fetch.assert_not_called()
        self.assertEqual(child_attempt(self.cache, A), "acquired")

    def test_cross_process_wait_cancels_with_no_cache_entry(self):
        ev = threading.Event()
        with self.target.open("wb") as busy, ThreadPoolExecutor(1) as pool, patch.object(self.s, "upstream") as fetch:
            fcntl.flock(busy, fcntl.LOCK_EX)
            task = pool.submit(self.s.get_cached_or_fetch, A, timeout=4, cancel_event=ev)
            time.sleep(.1)
            self.assertFalse(task.done())
            ev.set()
            with self.assertRaises(self.s.CacheWaitExpired):
                task.result(timeout=1)
            fetch.assert_not_called()
        self.assertEqual(child_attempt(self.cache, A), "acquired")

    def test_file_wait_is_part_of_the_upstream_budget(self):
        with self.target.open("wb") as busy, ThreadPoolExecutor(1) as pool, patch.object(
                self.s, "upstream", return_value=(b"live", "text/plain", A)) as fetch:
            fcntl.flock(busy, fcntl.LOCK_EX)
            task = pool.submit(self.s.get_cached_or_fetch, A, timeout=2)
            time.sleep(.18)
            self.assertFalse(task.done())
            fcntl.flock(busy, fcntl.LOCK_UN)
            self.assertEqual(task.result(timeout=2)[0], b"live")
            self.assertTrue(0 < fetch.call_args.kwargs["timeout"] < 1.93)
            fetch.assert_called_once()

    def test_cancellation_does_not_consume_the_slot(self):
        signal = threading.Event()
        signal.set()
        with patch.object(self.s, "upstream") as call:
            with self.assertRaises(TimeoutError):
                self.s.get_cached_or_fetch(A, cancel_event=signal)
            call.assert_not_called()
        self.assertEqual(child_attempt(self.cache, A), "acquired")

    def test_lock_failure_uses_valid_stale_entry_without_publishing(self):
        self.s.save_cache(A, b"saved", "text/plain", A, "text")
        with patch.object(fcntl, "flock", side_effect=OSError("blocked")), patch.object(
                self.s, "upstream") as call:
            body, meta, tag = self.s.get_cached_or_fetch(A, force=True)
            self.assertEqual((body, meta["url"], tag), (b"saved", A, "STALE"))
            with self.assertRaisesRegex(OSError, "blocked"):
                self.s.get_cached_or_fetch(B)
            call.assert_not_called()
        self.assertEqual(child_attempt(self.cache, A), "acquired")

    def test_nonempty_slot_is_not_modified(self):
        self.target.write_bytes(b"existing")
        with self.assertRaises(OSError):
            with self.s.cache_url_lock(A):
                self.fail("foreign file was accepted")
        self.assertEqual(self.target.read_bytes(), b"existing")

    def test_links_are_not_followed(self):
        protected = self.root / "retained"
        protected.touch()
        self.target.symlink_to(protected)
        with self.assertRaises(OSError):
            with self.s.cache_url_lock(A):
                self.fail("symlink followed")
        self.assertTrue(self.target.is_symlink())
        other = self.locks / f"slot-{slot(B):03x}.lock"
        os.link(protected, other)
        with self.assertRaises(OSError):
            with self.s.cache_url_lock(B):
                self.fail("hard link accepted")
        self.assertEqual(protected.stat().st_nlink, 2)

    def test_replaced_lock_is_not_used_after_waiting(self):
        original = fcntl.flock
        def replace(fd, flags):
            self.target.rename(self.locks / "held")
            self.target.touch(mode=0o600)
            return original(fd, flags)
        with patch.object(fcntl, "flock", side_effect=replace):
            with self.assertRaisesRegex(OSError, "changed"):
                with self.s.cache_url_lock(A):
                    self.fail("renamed slot was accepted")
        self.assertEqual(child_attempt(self.cache, A), "acquired")


if __name__ == "__main__":
    unittest.main()
