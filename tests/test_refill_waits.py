import json
import runpy
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from ready_store import ReadyStore


class RefillTests(unittest.TestCase):
    def test_pressure_recheck(self):
        with patch.dict(sys.modules, server=Mock(CFG={},Handler=object)):
            check=runpy.run_path(str(Path(__file__).resolve().parents[1]/'prepare_worker.py'))['_operation_headroom']
        spike=(False,['active-swapout'],{})
        low=(False,['low-memory','active-swapout'],{})
        clear=(True,[],{})
        for initial,after in [(spike,clear),(spike,spike),(spike,low),(low,clear),(clear,low)]:
            sample=Mock(side_effect=[initial,after])
            clock=Mock()
            with patch.dict(check.__globals__,_selenium_pressure=sample,time=clock,_selenium_log=Mock()):
                self.assertEqual(check('discovery'),after if initial==spike else initial)
                self.assertEqual(clock.sleep.call_count,int(initial==spike))

    def test_equal_rows_skip_writes_but_window_and_metadata_changes_apply(self):
        with tempfile.TemporaryDirectory() as tmp:
            store=ReadyStore(tmp)
            item=dict(link='https://example.invalid/new',title='fixture',source_time=1700000000000)
            store.discover([item])
            with store.connect() as c:
                c.execute('CREATE TABLE writes(n)')
                c.execute('CREATE TRIGGER record AFTER UPDATE ON articles BEGIN INSERT INTO writes VALUES(1); END')
            store.discover([item])
            with store.connect() as c:
                self.assertEqual(c.execute('SELECT count(*) FROM writes').fetchone()[0],0)
                c.execute("UPDATE articles SET state='evicted',error='最新待機枠の対象外'")
            store.discover([item])
            store.discover([dict(item,title='changed')])
            with store.connect() as c:
                state,data=c.execute('SELECT state,item FROM articles').fetchone()
                self.assertEqual(state,'pending')
                self.assertEqual(json.loads(data)['title'],'changed')
