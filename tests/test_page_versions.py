import json
from pathlib import Path
import re
import unittest

ROOT=Path(__file__).resolve().parents[1]


class PageVersions(unittest.TestCase):
    def test_browser_versions_match_update_check(self):
        gate=(ROOT/'UPDATE_ONLY.sh').read_text()
        pages={'index.html':('index.css','article_layout.js','index.js'),
               'reader.html':('reader.css','article_parts.js','article_layout.js','ready_viewer.js'),
               'legacy_reader.html':('article_parts.js','article_layout.js','reader.js'),
               'prepare.html':('article_parts.js','article_layout.js','reader.js','prepare_snapshot.js')}
        entries=re.findall(r'\$\{PORT\}/([a-z_]+\.html)"[^\n]*?grep -F?q \'([^\']+\?v=\d+)\'',gate)
        self.assertGreaterEqual(len(entries),10)
        for page,name in entries:
            with self.subTest(page=page,asset=name):
                self.assertIn('"'+name+'"',(ROOT/'web'/page).read_text())
                self.assertTrue((ROOT/'web'/name.split('?')[0]).is_file())
        for page,names in pages.items():
            for name in names:
                with self.subTest(page=page,filename=name):
                    self.assertEqual(sum(p==page and n.split('?')[0]==name for p,n in entries),1)

    def test_order_and_version_of_shared_filter(self):
        versions=[]
        for name,consumer in zip(('prepare','reader','legacy_reader'),
                                 ('prepare_snapshot','ready_viewer','reader')):
            page=(ROOT/'web'/(name+'.html')).read_text()
            version=re.findall(r'src="article_parts\.js\?v=(\d+)"',page)
            self.assertEqual(len(version),1)
            versions.extend(version)
            self.assertLess(page.index('src="article_parts.js'),page.index('src="'+consumer+'.js'))
        self.assertEqual(len(set(versions)),1)

    def test_server_version_matches_update_check(self):
        version=json.loads((ROOT/'latest.json').read_text())
        gate=(ROOT/'UPDATE_ONLY.sh').read_text()
        server=(ROOT/'server.py').read_text()
        self.assertIn('d.get("version")=="'+version['version']+'"',gate)
        self.assertIn('d.get("build")=='+str(version['build']),gate)
        self.assertIn('"version":"'+version['version']+'","build":'+str(version['build']),server)
