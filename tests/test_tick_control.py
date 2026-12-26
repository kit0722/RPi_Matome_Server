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

    def pump(self, cycles, *, writer=0, tail=0, inactive=(), busy=(), full=False, commit=None):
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
                    if sql=="COMMIT" and c.total_changes and commit is not None:
                        elapsed+=commit(i)
                c.set_trace_callback(trace)
                yield c
                active=c.total_changes>0
            if active:
                committed.append(starts[-1])
            # Connection teardown follows the transaction. The reader can
            # already see the publication during this delay.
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

    def test_pending_commit_is_not_deducted_from_the_next_publication(self):
        waits,ticks=self.pump(3,commit=lambda i:1.1 if i==2 else 0,tail=.95)
        self.assertEqual(waits,[5,4.05,4.05])
        self.assertEqual(ticks,[5,10,16.1])
        self.assertEqual(self.store.buffer_count(),6)

    def test_full_rotation_timed_from_commit(self):
        _,ticks=self.pump(7,full=True,commit=lambda i:1.1 if i==1 else 0,tail=.8)
        self.assertEqual(ticks,[5,36.1])
        self.assertEqual(self.store.buffer_count(),500)
        self.assertEqual(self.store.standby_count(),1981)

    def test_manual_and_pump_share_the_clock_after_a_slow_commit(self):
        self.seed('reserve',3000,3005,hidden=True)
        base=self.store.connect
        elapsed=[0.]
        clock=SimpleNamespace(time=lambda:self.epoch+elapsed[0],monotonic=lambda:elapsed[0])
        @contextmanager
        def stalled():
            with base() as c:
                def trace(sql):
                    if sql=='COMMIT':
                        elapsed[0]+=1.1
                c.set_trace_callback(trace)
                yield c
        with patch.object(ready_store,'time',clock):
            with patch.object(self.store,'connect',stalled):
                self.assertEqual(self.store.release_waiting()['released_count'],2)
            elapsed[0]=5.2
            self.assertEqual(self.store.new_buffer_status()['release_wait_seconds'],1)
            self.assertEqual(self.store.release_waiting()['released_count'],0)
            result,delay=self.store.release_tick()
            self.assertEqual(result['released_count'],0)
            self.assertAlmostEqual(delay,.9,places=5)
            elapsed[0]=6.101
            self.assertEqual(self.store.release_waiting()['released_count'],2)

    def test_failed_commit_does_not_reserve_the_next_five_seconds(self):
        self.seed('reserve',3000,3005,hidden=True)
        base=self.store.connect
        @contextmanager
        def refused():
            with base() as c:
                def allow(action,key,*_):
                    if action==sqlite3.SQLITE_TRANSACTION and key=='COMMIT':
                        return sqlite3.SQLITE_DENY
                    return sqlite3.SQLITE_OK
                c.set_authorizer(allow)
                yield c
        with patch.object(self.store,'connect',refused),self.assertRaises(sqlite3.DatabaseError):
            self.store.release_tick()
        self.assertEqual(self.store.buffer_count(),0)
        self.assertEqual(self.store.standby_count(),5)
        self.assertEqual(self.store.release_waiting()['released_count'],2)
        self.assertEqual(self.store.standby_count(),3)

    def test_anchor_cannot_write_or_pin_a_wal_snapshot(self):
        reader=self.store.open_viewer_reader()
        try:
            self.assertFalse(reader.in_transaction)
            with self.assertRaises(sqlite3.OperationalError):
                reader.execute("DELETE FROM status")
            reader.rollback()
            self.store.set_status('test_checkpoint',5)
            with self.store.connect() as c:
                self.assertEqual(c.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()[0],0)
            self.assertEqual(reader.execute("SELECT value FROM status WHERE key='test_checkpoint'").fetchone()[0],'5')
        finally:
            reader.close()

    def test_anchor_closes_between_viewers_and_at_stop(self):
        connections=[]
        real=self.store.open_viewer_reader
        def watch():
            conn=real()
            connections.append(conn)
            return conn
        with patch.object(self.store,'open_viewer_reader',watch):
            self.assertEqual(self.pump(5,inactive=(3,))[1],[5,10,20,25])
        self.assertEqual(len(connections),2)
        for conn in connections:
            with self.assertRaises(sqlite3.ProgrammingError):
                conn.execute('SELECT 1')

    def test_reader_failure_still_publishes(self):
        with patch.object(self.store,'open_viewer_reader',side_effect=sqlite3.OperationalError('busy')):
            self.assertEqual(self.pump(2)[1],[5,10])
        self.assertEqual(self.store.buffer_count(),4)

    def test_wall_clock_jump_cannot_publish_twice_during_active_session(self):
        self.seed('reserve',3000,3005,hidden=True)
        elapsed=[0.]
        now=[self.epoch]
        clock=SimpleNamespace(time=lambda:now[0],monotonic=lambda:elapsed[0])
        with patch.object(ready_store,'time',clock):
            self.assertEqual(self.store.release_waiting()['released_count'],2)
            now[0]+=7200
            self.assertEqual(self.store.release_waiting()['released_count'],0)
            now[0]-=14400
            self.assertEqual(self.store.release_waiting()['released_count'],0)
            elapsed[0]=5.
            self.assertEqual(self.store.release_waiting()['released_count'],2)

    def test_idle_ticks_do_not_open_sqlite(self):
        with patch.object(self.store,'open_viewer_reader') as anchor:
            self.assertEqual(self.pump(4,inactive=(1,2,3,4)),([5]*4,[]))
            anchor.assert_not_called()
        self.assertEqual(self.store.buffer_count(),0)
        self.assertEqual(self.store.standby_count(),50)
