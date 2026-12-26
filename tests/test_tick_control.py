"""Deterministic pump scheduling with real transactions, a private DB and no wall sleeps."""
from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import patch
import sqlite3
import unittest
import test_auto_slide as seeds
import test_http_stability as http
import ready_store


class TickTests(unittest.TestCase):
    setUpClass=classmethod(http.HTTPStabilityTests.setUpClass.__func__)
    tearDownClass=classmethod(http.HTTPStabilityTests.tearDownClass.__func__)
    setUp=seeds.AtomicFullBufferSwapTests.setUp
    seed=seeds.AtomicFullBufferSwapTests.seed
    epoch=1800000000

    def pump(self, cycles, *, writer=0, tail=0, inactive=(), busy=(), full=False):
        self.seed('old',1000,1500)
        if full:
            self.seed('visible',1500,2000)
        self.seed('reserve',3000,5021 if full else 3050,hidden=True)
        store=self.store
        elapsed=0
        waits=[]
        committed=[]
        starts=[]
        base=store.connect

        @contextmanager
        def timed():
            nonlocal elapsed
            i=len(waits)
            if i in busy:
                raise sqlite3.OperationalError('database is busy')
            with base() as c:
                def trace(sql):
                    nonlocal elapsed
                    if sql.upper().startswith('BEGIN IMMEDIATE'):
                        elapsed+=writer if i==1 else 0
                        starts.append(elapsed)
                c.set_trace_callback(trace)
                yield c
                active=c.total_changes>0
            if active:
                committed.append(starts[-1])
            # A delayed commit or checkpoint happens after the timestamp
            # governing the next 5s interval has been set.
            elapsed+=tail(i) if callable(tail) else tail

        def wait(delay):
            nonlocal elapsed
            if len(waits)==cycles:
                return True
            self.assertGreater(delay,0)
            self.assertLessEqual(delay,5)
            waits.append(round(delay,4))
            elapsed+=delay
            return False

        clock=SimpleNamespace(time=lambda:self.epoch+elapsed,monotonic=lambda:elapsed)
        server=self.module
        with (patch.object(server,'READY',store),patch.object(store,'connect',timed),
              patch.object(ready_store,'time',clock),patch.object(server,'time',clock),
              patch.object(server,'viewer_recently_active',side_effect=lambda:len(waits) not in inactive)):
            server.standby_release_pump(SimpleNamespace(wait=wait))
        return waits,[round(n,4) for n in committed]

    def test_slow_commit_does_not_accumulate(self):
        waits,ticks=self.pump(4,tail=.95)
        self.assertEqual(ticks,[5,10,15,20])
        self.assertEqual(waits,[5,4.05,4.05,4.05])
        self.assertEqual(self.store.buffer_count(),8)

    def test_writer_wait_precedes_publication_clock(self):
        _,ticks=self.pump(3,writer=1.1,tail=.9)
        self.assertEqual(ticks,[6.1,11.1,16.1])
        self.assertEqual(self.store.buffer_count(),6)

    def test_manual_publication_between_ticks_resumes_at_the_gate(self):
        self.store.set_status('standby_last_release_ms',(self.epoch+1.25)*1000)
        _,ticks=self.pump(3,tail=.45)
        self.assertEqual(ticks,[6.25,11.25])
        self.assertEqual(self.store.buffer_count(),4)

    def test_stalled_pump_never_catches_up_in_a_burst(self):
        waits,ticks=self.pump(3,tail=lambda i:7 if i==1 else 0)
        self.assertEqual(waits,[5,5,5])
        self.assertEqual(ticks,[5,17,22])
        self.assertEqual(self.store.buffer_count(),6)

    def test_no_viewer_and_busy_writer_never_spend_stock(self):
        _,ticks=self.pump(5,inactive=(1,3),busy=(2,),tail=.8)
        self.assertEqual(ticks,[20,25])
        self.assertEqual(self.store.buffer_count(),4)

    def test_rotation_preserves_the_30_second_gate(self):
        _,ticks=self.pump(7,full=True,tail=.95)
        self.assertEqual(ticks,[5,35])
        self.assertEqual(self.store.buffer_count(),500)
        self.assertEqual(self.store.standby_count(),1981)

    def test_idle_ticks_do_not_open_sqlite(self):
        self.assertEqual(self.pump(4,inactive=(1,2,3,4)),([5]*4,[]))
        self.assertEqual(self.store.buffer_count(),0)
        self.assertEqual(self.store.standby_count(),50)
