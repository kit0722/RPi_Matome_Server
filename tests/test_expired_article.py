import concurrent.futures,json,tempfile,time,unittest
from ready_store import ReadyStore,SCHEMA

class ExpiredArticle(unittest.TestCase):
    def test_expired_list(self):
        with tempfile.TemporaryDirectory() as tmp:
            store=ReadyStore(tmp)
            urls=['https://example.org/'+str(i) for i in range(20)]
            with store.connect() as c:
                c.executemany("INSERT INTO articles(url,item,state,source_time,ready_time,release_time,revision) VALUES(?,?,'evicted',1,2345,3,'rev')",[(u,json.dumps(dict(source='A',link=u))) for u in urls])
            def recover(u):return store.recover_published(u,{'A'})
            self.assertEqual(recover('https://example.org/unlisted'),'unavailable')
            self.assertEqual(store.recover_published(urls[0],{'B'}),'unavailable')
            with concurrent.futures.ThreadPoolExecutor(3) as pool:
                self.assertEqual(list(pool.map(recover,urls*2)),['preparing']*40)
            asset='/prepared/assets/'+'a'*64+'.png'
            store.asset_path(asset).write_bytes(b'fixture')
            for _ in urls:
                u=store.next_job()['link']
                self.assertEqual(recover(u),'preparing')
                store.publish(u,dict(schema=SCHEMA,complete=True,html='<p>article '+u+'</p>',title='test',assets=[asset],thumb=asset))
                self.assertIn(u,store.article(u)['html'])
            self.assertIsNone(store.next_job())
            with store.connect() as c:
                self.assertEqual(c.execute("SELECT count(*) FROM articles WHERE state='retired' AND ready_time=2345 AND release_time=3 AND view_until>?",(time.time(),)).fetchone()[0],20)
                c.execute("UPDATE articles SET state='failed',body_file=NULL WHERE url=?",(urls[0],))
            self.assertEqual(recover(urls[0]),'failed')
            self.assertEqual(store.recover_published(urls[0],{'A'},True),'preparing')
