import tempfile,time,json,unittest,hashlib
from unittest.mock import patch
from ready_store import ReadyStore

class RetentionTests(unittest.TestCase):
    # Exercise cleanup failures and leases under stock pressure.
    @patch.object(ReadyStore, "_stock_capacity", new=staticmethod(lambda target: 0))
    def test_restart_offline_expiry_removal_and_storage(self):
        with tempfile.TemporaryDirectory() as tmp:
            s=ReadyStore(tmp)
            urls=['https://example.org/'+str(i) for i in range(503)]
            shared=s.save_asset(b'common','image/png')['path']
            with s.connect() as c:
                for i,u in enumerate(urls):
                    name=hashlib.sha256(u.encode()).hexdigest()+'.json'
                    data=dict(url=u,html='<p>reply</p>',videos=[dict(key=str(i))],assets=[shared])
                    (s.bodies/name).write_text(json.dumps(data))
                    c.execute("INSERT INTO articles(url,item,source_time,ready_time,release_time,body_file,state,assets,revision) VALUES(?,'{}',1,2,3,?,'retired',?,'v1')",(u,name,json.dumps([shared])))
            s.lease_many(urls[:500],owner='iphone',generation=2,saved=urls[500:502])
            s.lease_many(urls[502:],owner='ipad',generation=1,saved=[])
            for bad in [[],['invalid']]:
                with self.assertRaises(ValueError):s.lease_many(bad,owner='iphone',generation=3,saved=[])
            with self.assertRaises(ValueError):s.lease_many(urls[:1],owner='iphone',generation=1,saved=[])
            for day in [3,7,14,30]:
                with patch('ready_store.time.time',return_value=time.time()+day*86400):
                    s=ReadyStore(tmp)
                    s.maintain()
                    self.assertEqual(len(list(s.bodies.glob('*.json'))),503)
                    for i,u in enumerate(urls):self.assertEqual(s.article(u)['videos'][0]['key'],str(i))
                    self.assertTrue(s.asset_path(shared).is_file())
                    self.assertIsNotNone(s.app_cache_info(urls[0]))
                    print('restart+offline',day,503,'bodies and video metadata, one shared image')
            for i in range(3,13):
                s.lease_many(urls[100:500],owner='iphone',generation=i,saved=urls[500:502])
            s.maintain()
            self.assertEqual(len(list(s.bodies.glob('*.json'))),403)
            self.assertTrue(s.asset_path(shared).is_file())
            with s.connect() as c:self.assertEqual(c.execute('SELECT count(*) FROM article_owners').fetchone()[0],403)
            for owner in ('ipad','iphone'):s.lease_many(['https://example.org/new'],owner=owner,generation=13,saved=[])
            s.maintain()
            self.assertEqual(len(list(s.bodies.glob('*.json'))),0)
            self.assertFalse(s.asset_path(shared).exists())
