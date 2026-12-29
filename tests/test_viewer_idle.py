"""Viewer keep-alive tests on loopback. Use an empty, disposable cache."""
import http.client
import importlib.util
import json
import os
from pathlib import Path
import socket
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch


HEALTH = b"GET /api/health HTTP/1.1\r\nHost: localhost\r\n\r\n"
SLOW = b"GET /test-slow HTTP/1.1\r\nHost: localhost\r\n\r\n"
IDLE = 0.50


class ViewerIdleTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cache = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cache.cleanup)
        module_file = Path(__file__).resolve().parents[1] / "server.py"
        spec = importlib.util.spec_from_file_location("matome_idle_test", module_file)
        cls.mod = importlib.util.module_from_spec(spec)
        with patch.dict(os.environ, {"MATOME_CACHE_DIR": cache.name}):
            spec.loader.exec_module(cls.mod)

        class ShortIdle(cls.mod.ViewerHandler):
            idle_between_requests = IDLE

            def log_message(self, *args):
                pass

            def do_GET(self):
                if self.path != "/test-slow":
                    return super().do_GET()
                self.send_response(200)
                self.send_header("Content-Length", "131072")
                self.end_headers()
                self.wfile.write(b"a" * 65536)
                time.sleep(IDLE * 1.6)
                self.wfile.write(b"b" * 65536)

        class LocalServer(cls.mod.ThreadingHTTPServer):
            def handle_error(self, request, address):
                cls.errors.append(sys.exc_info()[0].__name__)

        cls.errors = []
        cls.httpd = LocalServer(("127.0.0.1", 0), ShortIdle)
        cls.addClassCleanup(cls.httpd.server_close)
        cls.worker = threading.Thread(target=cls.httpd.serve_forever, args=(0.02,), daemon=True)
        cls.worker.start()
        cls.addClassCleanup(cls.worker.join, 3)
        cls.addClassCleanup(cls.httpd.shutdown)

    @classmethod
    def tearDownClass(cls):
        if cls.errors:
            raise AssertionError(cls.errors)

    def connect(self):
        c = socket.create_connection(self.httpd.server_address, timeout=4)
        self.addCleanup(c.close)
        return c

    def reply(self, c, code=200):
        with http.client.HTTPResponse(c) as response:
            response.begin()
            self.assertEqual(response.status, code)
            return response.read()

    def ping(self, c):
        c.sendall(HEALTH)
        self.assertTrue(json.loads(self.reply(c))["ok"])

    def test_only_viewer_uses_five_minute_limit(self):
        self.assertEqual(self.mod.ViewerHandler.idle_between_requests, 300)
        self.assertFalse(hasattr(self.mod.Handler, "idle_between_requests"))
        with patch.object(sys, "argv", ["server.py"]), patch.object(
            self.mod, "ThreadingHTTPServer", side_effect=RuntimeError("test before bind")
        ) as create:
            with self.assertRaisesRegex(RuntimeError, "test before bind"):
                self.mod.main()
            self.assertIs(create.call_args.args[1], self.mod.ViewerHandler)

    def test_close_idle_reuse_and_reconnect(self):
        c = self.connect()
        self.ping(c)
        self.ping(c)
        before = time.monotonic()
        self.assertEqual(c.recv(1), b"")
        self.assertGreaterEqual(time.monotonic() - before, IDLE * 0.65)
        self.ping(self.connect())

    def test_first_request_can_be_late(self):
        c = self.connect()
        time.sleep(IDLE * 1.6)
        self.ping(c)

    def test_slow_header_after_first_byte(self):
        c = self.connect()
        self.ping(c)
        c.sendall(HEALTH[:1])
        time.sleep(IDLE * 1.6)
        c.sendall(HEALTH[1:])
        self.assertTrue(json.loads(self.reply(c))["ok"])

    def test_slow_post_body_keeps_application_response(self):
        c = self.connect()
        self.ping(c)
        c.sendall(b"POST /test HTTP/1.1\r\nHost: localhost\r\nContent-Length: 2\r\n\r\n[")
        time.sleep(IDLE * 1.6)
        c.sendall(b"]")
        self.assertEqual(json.loads(self.reply(c, 400))["error"], "JSON object required")
        self.ping(c)

    def test_slow_response_is_complete_and_socket_stays_reusable(self):
        c = self.connect()
        self.ping(c)
        c.sendall(SLOW)
        self.assertEqual(self.reply(c), b"a" * 65536 + b"b" * 65536)
        self.ping(c)

    def test_pipelined_bytes_in_buffer_are_seen(self):
        c = self.connect()
        c.sendall(HEALTH + HEALTH[:-2] + b"Connection: close\r\n\r\n")
        with c.makefile("rb") as stream:
            data = stream.read()
        self.assertEqual(data.count(b"HTTP/1.1 200 OK"), 2)
        self.assertEqual(data.count(b'"ok":true'), 2)

    def test_http_10_and_half_close(self):
        c = self.connect()
        c.sendall(HEALTH.replace(b"1.1", b"1.0"))
        self.assertTrue(json.loads(self.reply(c))["ok"])
        self.assertEqual(c.recv(1), b"")
        other = self.connect()
        self.ping(other)
        other.shutdown(socket.SHUT_WR)
        self.assertEqual(other.recv(1), b"")

    def test_shorter_existing_timeout_is_respected_and_restored(self):
        obj = self.mod.ViewerHandler.__new__(self.mod.ViewerHandler)
        obj.close_connection = False
        a, b = socket.socketpair()
        with a, b, a.makefile("rb") as stream:
            obj.connection = a
            obj.rfile = stream
            a.settimeout(0.08)
            start = time.monotonic()
            obj.handle_one_request()
            self.assertLess(time.monotonic() - start, 2.0)
            self.assertTrue(obj.close_connection)
            self.assertAlmostEqual(a.gettimeout(), 0.08)


if __name__ == "__main__":
    unittest.main()
