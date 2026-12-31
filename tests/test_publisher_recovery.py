"""Simulate discovery on a monotonic clock, not against the production queue."""
import runpy
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock,patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
OUTAGES=(23,45,60)


def round_report(source,reason,listing=None):
    issues=[]
    if reason:
        issues.append(dict(source=source,channel='rss',reason=reason))
    if listing:
        issues.append(dict(source=source,channel='listing',reason=listing))
    return dict(publisherIssues=issues,feedTotal=67,feedOk=67-int(bool(reason)),listingTotal=3)


class PublisherRecovery(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with patch.dict(sys.modules,server=Mock(CFG={},Handler=object)):
            cls.worker=runpy.run_path(str(ROOT/'prepare_worker.py'))

    def test_first_timeout_can_still_trigger_registered_listing(self):
        state=self.worker['PublisherRecovery']()
        for i,n in enumerate(OUTAGES):
            state.record(round_report(n,'timeout'),i*2,0)
            self.assertEqual(state.plan(1),(n,()))

    def test_stale_or_failed_listing_is_never_success(self):
        for reason in ['tls','timeout','parked','redirect','stale','empty','upstream_404']:
            with self.subTest(reason=reason):
                state=self.worker['PublisherRecovery']()
                state.record(round_report(23,'timeout'),0,0)
                state.record(round_report(23,'listing_probe',reason),2,60)
                self.assertEqual(state.plan(120),(None,(23,)))
                self.assertEqual(state.plan(180),(None,()))

    def test_no_persistent_block_after_recovery(self):
        s=self.worker['PublisherRecovery']()
        s.record(round_report(45,'timeout'),2,0)
        s.record(round_report(45,'listing_probe','timeout'),4,60)
        s.record(round_report(45,'deferred'),6,120)
        self.assertEqual(s.plan(180),(None,()))
        s.record(round_report(45,None),0,180)
        s.record(round_report(45,'timeout'),2,240)
        self.assertEqual(s.plan(300),(45,()))
        s.record(round_report(45,'listing_probe'),4,300)
        self.assertEqual(s.plan(360),(None,()))

    def test_deferrals_do_not_extend_deadline_or_fake_feed_success(self):
        s=self.worker['PublisherRecovery']()
        s.record(round_report(60,'timeout'),4,0)
        s.record(round_report(60,'listing_probe','timeout'),6,60)
        d=round_report(60,'deferred')
        for n in range(61,180):
            s.record(d,0,n)
            self.assertEqual(s.plan(n),(None,(60,)))
        self.assertEqual(s.plan(180),(None,()))
        self.assertEqual(self.worker['_publisher_issues'](d),d['publisherIssues'])

    def test_no_cooldown_for_working_publishers_or_unknown_registry(self):
        s=self.worker['PublisherRecovery']()
        for n in range(1,68):
            if n in OUTAGES:continue
            s.record(round_report(n,'upstream_403'),0,1)
        s.record(dict(round_report(23,'upstream_403'),feedTotal=66),0,2)
        self.assertEqual(s.plan(3),(None,()))

    def test_no_alternate_after_denial_and_limit_recovery_delay(self):
        for refusal in ('upstream_401','upstream_403','upstream_429','parked','redirect'):
            s=self.worker['PublisherRecovery']()
            for k in range(10):
                s.record(round_report(23,refusal),0,k*1000)
                self.assertEqual(s.plan(k*1000+1),(None,(23,)))
                self.assertEqual(s.plan(k*1000+900),(None,()))

    def test_browser_only_receives_valid_registered_positions(self):
        b=Mock()
        self.worker['Browser'].discover(b,64,None,[23,60,23,0,-1,True,2,'45',4.0])
        b.run.assert_called_once_with('/index.html?worker=1','return await fetchFullFastSet(64,null,[23,60]);','discovery')

    def test_one_hour_budget_and_restart(self):
        s=self.worker['PublisherRecovery']()
        counts={n:0 for n in OUTAGES};normal=0;probes=set();skips=0;last={}
        for i in range(60):
            now=i*60;cursor=i*2
            alt,paused=s.plan(now);issues=[]
            self.assertFalse(alt in paused)
            for n in OUTAGES:
                scheduled=n-1 in (cursor%67,(cursor+1)%67)
                if n in paused:
                    reason='deferred';skips+=1
                else:
                    counts[n]+=1
                    if n in last:self.assertLessEqual(now-last[n],900)
                    last[n]=now
                    reason='listing_probe' if n==alt and not scheduled else 'timeout'
                    if reason=='listing_probe':probes.add(n)
                issues.append(dict(source=n,channel='rss',reason=reason))
                if scheduled or reason=='listing_probe':
                    issues.append(dict(source=n,channel='listing',reason='deferred'if n in paused else 'timeout'))
            normal+=64
            s.record(dict(feedTotal=67,feedOk=64,publisherIssues=issues,listingTotal=3 if alt else 2),cursor+2,now)
        self.assertEqual(probes,set(OUTAGES))
        self.assertEqual(sum(counts.values())+skips,180)
        self.assertGreater(skips,90)
        self.assertEqual(normal,3840)
        self.assertEqual(self.worker['PublisherRecovery']().plan(0),(None,()))
        print('publisher sample: 60 rounds, regular',normal,'failed-source attempts',counts,'deferred',skips)


if __name__=='__main__':unittest.main()
