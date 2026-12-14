import runpy
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch


class InstagramRecovery(unittest.TestCase):
    def setUp(self):
        server=Mock(CFG={},Handler=object)
        server.instagram_post_info.side_effect=lambda u:dict(id=u,url=u,kind='p')
        with patch.dict(sys.modules,server=server):
            ns=runpy.run_path(str(Path(__file__).resolve().parents[1]/'prepare_worker.py'))
        self.snapshot=ns['_snapshot_after_instagram']
        self.fresh=Mock()
        self.snapshot.__globals__.update(Browser=self.fresh,_selenium_log=Mock(),
                                        _instagram_urls_from_article=lambda url:['one','two'])
        self.browser=Mock(_closed=False,origin='local')
        self.job={'link':'article'}
        self.deferred=ns['SeleniumDeferred']
        self.recycle=ns['Browser'].should_recycle

    def test_timeout(self):
        def stop(url):
            self.browser._closed=True
            raise TimeoutError()
        self.browser.resolve_instagram.side_effect=stop
        self.assertIs(self.snapshot(self.browser,self.job),self.fresh.return_value.prepare.return_value)
        self.browser.resolve_instagram.assert_called_once_with('one')
        self.browser.prepare.assert_not_called()
        self.fresh.assert_called_once_with('local')
        self.fresh.return_value.close.assert_called_once()
        self.assertTrue(self.recycle(self.browser))

    def test_defer(self):
        self.browser.resolve_instagram.side_effect=self.deferred('busy')
        with self.assertRaises(self.deferred):
            self.snapshot(self.browser,self.job)
        self.fresh.assert_not_called()
        self.browser.prepare.assert_not_called()

    def test_optional_miss(self):
        self.browser.resolve_instagram.return_value={'ok':False}
        self.snapshot(self.browser,self.job)
        self.browser.prepare.assert_called_once_with(self.job)
        self.fresh.assert_not_called()
