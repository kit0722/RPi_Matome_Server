"""Compare the installed collector with a single buffer on synthetic responses.

No server import, application configuration, socket, or installation is needed.
The transform is limited to a verified function in a disposable copy.
"""
import hashlib
import io
from pathlib import Path
import socket
from types import SimpleNamespace
import tracemalloc
import unittest

PRODUCTION = '50837d35b35d6a995c8d289ab821ba90bfc9b9a2fa287091148b9f60705006b5'
CANDIDATE = 'f4e63840b4a78303476b40136df86a723376020540da0398a1f2112b7646a027'
CHUNK = 128 * 1024
EDITS = (
    (b'parts=[];total=0', b'out=io.BytesIO();total=0'),
    (b'parts.append(chunk)', b'out.write(chunk)'),
    (b'return b"".join(parts)', b'return out.getvalue()'),
)


def variants(source):
    start = source.index(b'def _read_response_limited(')
    end = source.index(b'def _acquire_upstream_gate(', start)
    current = source[start:end]
    versions = {}
    observed = hashlib.sha256(current).hexdigest()
    if observed not in {PRODUCTION, CANDIDATE}:
        raise ValueError('Review the changed collector before comparing it.')
    versions[observed] = current
    changed = current
    target = CANDIDATE if observed == PRODUCTION else PRODUCTION
    for old, new in EDITS:
        if observed == CANDIDATE:
            old, new = new, old
        if changed.count(old) != 1:
            raise ValueError('Unexpected edit boundary.')
        changed = changed.replace(old, new)
    if hashlib.sha256(changed).hexdigest() != target:
        raise ValueError('Collector verification failed.')
    versions[target] = changed
    return versions[PRODUCTION], versions[CANDIDATE], source[:start] + versions[CANDIDATE] + source[end:]


SOURCE = Path(__file__).resolve().parents[1].joinpath('server.py').read_bytes()
OLD, NEW, _ = variants(SOURCE)


def collector(body, clock, calls):
    env = {'io': io, 'time': clock, 'socket': socket,
           '_set_response_socket_timeout': lambda response, seconds: calls.append(seconds)}
    exec(compile(body, '<pinned collector>', 'exec'), env)
    return env['_read_response_limited']


class Reader:
    def __init__(self, chunks, length=None):
        self.chunks = iter(chunks)
        self.headers = {} if length is None else {'Content-Length': str(length)}
        self.requests = []

    def read(self, maximum):
        self.requests.append(maximum)
        block = next(self.chunks, b'')
        if isinstance(block, BaseException):
            raise block
        return block


def run_case(body, chunks, length=None, limit=6, timeout=6, cancelled_at=None, times=()):
    times = iter(times)
    clock = SimpleNamespace(monotonic=lambda: next(times, 0.0))
    waits = []
    pull = collector(body, clock, waits)
    src = Reader(chunks, length)
    cancel = SimpleNamespace(is_set=lambda: len(src.requests) == cancelled_at)
    try:
        payload = pull(src, limit, timeout, cancel)
        result = (type(payload), payload)
    except (ValueError, TimeoutError, OSError) as error:
        result = (type(error), str(error))
    return result, src.requests, waits


class ResponseAssembly(unittest.TestCase):
    def compare(self, expected_type, expected, chunks, **kw):
        a = run_case(OLD, chunks, **kw)
        b = run_case(NEW, chunks, **kw)
        self.assertEqual(a, b)
        self.assertIs(b[0][0], expected_type)
        if expected is not None:
            self.assertEqual(b[0][1], expected)
        self.assertEqual(b[1], [CHUNK] * len(b[2]))
        return b[1], b[2]

    def test_empty(self):
        self.compare(bytes, b'', [], length=0, limit=0)

    def test_binary_order(self):
        self.compare(bytes, b'\0z\xff\x80\n', [b'\0', b'z\xff', b'\x80\n'])

    def test_exact_limit(self):
        self.compare(bytes, b'abcdef', [b'abc', b'de', b'f'], length=6)

    def test_declared_over_limit(self):
        reads, _ = self.compare(ValueError, None, [], length=7)
        self.assertEqual(reads, [])

    def test_chunk_over_limit(self):
        reads, _ = self.compare(ValueError, None, [b'12345', b'67', b'ignored'])
        self.assertEqual(len(reads), 2)

    def test_malformed_length(self):
        reads, _ = self.compare(ValueError, None, [], length='unparseable')
        self.assertEqual(reads, [])

    def test_cancelled_before_read(self):
        reads, _ = self.compare(TimeoutError, None, [], cancelled_at=0)
        self.assertEqual(reads, [])

    def test_cancelled_midway(self):
        reads, _ = self.compare(TimeoutError, None, [b'12', b'34'], cancelled_at=1)
        self.assertEqual(len(reads), 1)

    def test_deadline_after_partial_read(self):
        reads, _ = self.compare(TimeoutError, None, [b'123', b'45'], times=[0, 1, 6])
        self.assertEqual(len(reads), 1)

    def test_read_timeout_then_success(self):
        reads, waits = self.compare(bytes, b'abc', [b'a', socket.timeout(), b'bc'],
                                    times=[0, 0, 2, 3, 4, 5])
        self.assertEqual(len(reads), 4)
        self.assertEqual(waits, [3, 3, 2, 1])

    def test_timeout_when_deadline_reached(self):
        self.compare(TimeoutError, None, [TimeoutError()], times=[0, 1, 6])

    def test_connection_error_is_not_an_answer(self):
        self.compare(ConnectionResetError, None, [b'ab', ConnectionResetError()])

    def test_read1_is_preferred(self):
        for body in (OLD, NEW):
            src = Reader([b'abc'])
            src.read1 = src.read
            src.read = lambda _: self.fail('read used while read1 available')
            self.assertEqual(collector(body, SimpleNamespace(monotonic=lambda: 1), [])(src, 3, 5), b'abc')

    def test_many_chunk_boundaries(self):
        for size in (1, CHUNK - 1, CHUNK, CHUNK + 1, 2*CHUNK + 17):
            raw = (bytes(range(256)) * (1+size//256))[:size]
            chunks = [raw[i:i+CHUNK] for i in range(0, size, CHUNK)]
            self.compare(bytes, raw, chunks, limit=size, length=size)

    def test_transform_is_pinned(self):
        with self.assertRaises(ValueError):
            variants(SOURCE.replace(b'declared=int(response.headers', b'declared= int(response.headers'))

    def test_bounded_peak_on_supported_runtime(self):
        size = 6 * 1024 * 1024
        def measure(body):
            src = Reader((bytes([i])*CHUNK for i in range(size//CHUNK)), size)
            pull = collector(body, SimpleNamespace(monotonic=lambda: 0), [])
            self.assertFalse(tracemalloc.is_tracing())
            tracemalloc.start(1)
            try:
                value = pull(src, size, 30)
                peak = tracemalloc.get_traced_memory()[1]
            finally:
                tracemalloc.stop()
            self.assertEqual(type(value), bytes)
            self.assertEqual(len(value), size)
            self.assertTrue(all(value[i*CHUNK:(i+1)*CHUNK] == bytes([i])*CHUNK
                                for i in range(size//CHUNK)))
            return peak, hashlib.sha256(value).digest()
        used, h = measure(OLD)
        revised, h2 = measure(NEW)
        print('6 MiB traced allocation peak (old, candidate)', used, revised, flush=True)
        self.assertEqual(h, h2)
        self.assertGreaterEqual(used, 2*size)
        self.assertLess(revised, 3*size//2)


if __name__ == '__main__':
    unittest.main(verbosity=2)
