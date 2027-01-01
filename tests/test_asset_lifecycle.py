"""Local image and body retention across write errors. The only data is temporary."""
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from ready_store import ReadyStore, SCHEMA


class PreparedImageTypeTests(unittest.TestCase):
    def test_mislabeled_raster_keeps_original_bytes(self):
        from PIL import Image
        from io import BytesIO
        with tempfile.TemporaryDirectory() as tmp:
            db=ReadyStore(tmp)
            for fmt,hint,actual,suffix in (('JPEG','image/png','image/jpeg','.jpg'),
                                           ('WEBP','image/jpeg','image/webp','.webp'),
                                           ('PNG','image/jpeg','image/png','.png'),
                                           ('GIF','image/png','image/gif','.gif')):
                with self.subTest(fmt=fmt):
                    fp=BytesIO()
                    Image.new('RGB',(64,40),'navy').save(fp,format=fmt)
                    data=fp.getvalue()
                    result=db.save_asset(data,hint)
                    self.assertEqual(result['mime'],actual)
                    self.assertTrue(result['path'].endswith(suffix))
                    self.assertEqual(db.asset_path(result['path']).read_bytes(),data)
            self.assertEqual(ReadyStore.asset_media_type(b'RIFF1234WAVE','image/jpeg'),'image/jpeg')
            self.assertEqual(ReadyStore.asset_media_type(b'GIF89a','image/svg+xml'),'image/svg+xml')
            self.assertEqual(ReadyStore.asset_media_type(b'GIFjunk','image/png'),'image/png')
            with self.assertRaises(ValueError):
                db.save_asset(data,'text/html')

    def test_old_file_served_by_signature_for_get_head_and_nonzero_range(self):
        import ast, io, mimetypes, re
        from types import SimpleNamespace
        text=(Path(__file__).resolve().parents[1]/'server.py').read_text()
        tree=ast.parse(text)
        handler=next(n for n in tree.body if isinstance(n,ast.ClassDef)and n.name=='Handler')
        tree.body=[n for n in handler.body if getattr(n,'name','')=='prepared_asset']
        with tempfile.TemporaryDirectory() as tmp:
            from PIL import Image
            f=Path(tmp)/'legacy.png'
            Image.new('RGB',(27,15),'navy').save(f,format='JPEG')
            payload=f.read_bytes()
            scope=dict(READY=SimpleNamespace(asset_path=lambda _:f),ReadyStore=ReadyStore,
                       mimetypes=mimetypes,re=re)
            exec(compile(tree,'server.py','exec'),scope)
            for verb,rng,code,expected in [('GET','',200,payload),('GET','bytes=18-35',206,payload[18:36]),
                                          ('HEAD','',200,b''),('HEAD','bytes=-11',206,b'')]:
                headers={};codes=[]
                request=SimpleNamespace(headers={'Range':rng},command=verb,wfile=io.BytesIO(),
                    send_header=headers.__setitem__,send_response=codes.append,end_headers=lambda:None)
                scope['prepared_asset'](request,'legacy.png')
                self.assertEqual(codes,[code])
                self.assertEqual(headers['Content-Type'],'image/jpeg')
                self.assertEqual(headers['X-Content-Type-Options'],'nosniff')
                self.assertEqual(request.wfile.getvalue(),expected)
                self.assertEqual(f.read_bytes(),payload)


class AssetLifecycle(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.db=ReadyStore(self.temp.name)
        self.post='https://example.invalid/posts/1'
        self.image='https://example.invalid/media/1.gif'
        self.data=b'GIF89a'+b'provided sample'
        self.media=self.db.save_asset(self.data,'image/gif',self.image)['path']
        self.file=self.db.asset_path(self.media)
        self.variant=self.db.mobile/(hashlib.sha256(self.data).hexdigest()+'_w640_q55.webp')
        self.variant.write_bytes(b'thumbnail')

    def row(self):
        with self.db.connect() as c:
            return c.execute('SELECT state,body_file FROM articles WHERE url=?',(self.post,)).fetchone()

    def retired(self):
        with self.db.connect() as c:
            c.execute("INSERT INTO articles(url,item,source_time) VALUES(?,?,10)",
                      (self.post,json.dumps(dict(link=self.post))))
        self.db.publish(self.post,dict(title='old',html='<img src="'+self.media+'">',
                        assets=[self.media],thumb=self.media,schema=SCHEMA,complete=True))
        with self.db.connect() as c:
            c.execute("UPDATE articles SET state='retired' WHERE url=?",(self.post,))
        return self.db.bodies/self.row()['body_file']

    # Exercise cleanup failures and leases under stock pressure.
    @patch.object(ReadyStore, "_stock_capacity", new=staticmethod(lambda target: 0))
    def test_failed_retirement_cannot_remove_gif_or_thumbnail(self):
        body=self.retired()
        real=self.db.connect
        with real() as c:
            c.executescript("""
                CREATE TABLE parent_key(n INTEGER PRIMARY KEY);
                CREATE TABLE retire_check(n INTEGER REFERENCES parent_key(n)
                  DEFERRABLE INITIALLY DEFERRED);
                CREATE TRIGGER rollback_at_end AFTER UPDATE OF body_file ON articles
                  BEGIN INSERT INTO retire_check VALUES(9); END;
            """)
        @contextmanager
        def broken():
            with real() as c:
                c.execute('PRAGMA foreign_keys=ON')
                yield c
        with patch.object(self.db,'connect',broken), self.assertRaises(sqlite3.IntegrityError):
            self.db.maintain()
        self.assertEqual(tuple(self.row()),('retired',body.name))
        self.assertTrue(body.is_file())
        self.assertTrue(self.file.is_file() and self.variant.is_file())
        self.assertEqual(self.file.read_bytes(),self.data)

    # Exercise cleanup failures and leases under stock pressure.
    @patch.object(ReadyStore, "_stock_capacity", new=staticmethod(lambda target: 0))
    def test_cleanup_failure_is_retried_without_losing_the_identity(self):
        body=self.retired()
        with patch.object(Path,'unlink',side_effect=OSError('not available')):
            self.db.maintain()
        self.assertEqual(tuple(self.row()), ('evicted',None))
        self.assertTrue(all(p.is_file() for p in (body,self.file,self.variant)))
        # Advance past the retry interval without changing the machine clock.
        db=ReadyStore(self.temp.name)
        with db.connect() as c:
            c.execute('UPDATE superseded_bodies SET collect_after=0')
        db.maintain()
        self.assertFalse(any(p.exists() for p in (body,self.file,self.variant)))

    def test_failed_removal_then_new_claim_keeps_newly_reused_bytes(self):
        self.retired()
        with patch.object(Path,'unlink',side_effect=OSError('busy')):
            self.db.maintain()
        claimed=self.db.known_asset(self.image,article='https://example.invalid/new')
        self.assertIsNotNone(claimed)
        self.db.maintain()
        self.assertEqual(self.file.read_bytes(),self.data)
        self.assertEqual(self.variant.read_bytes(), b'thumbnail')

    def test_equal_size_damage_is_not_a_cache_hit_and_can_be_repaired(self):
        self.file.write_bytes(b'x'*len(self.data))
        self.assertIsNone(self.db.known_asset(self.image,article=self.post))
        item=self.db.save_asset(self.data,'image/gif',self.image,self.post)
        self.assertEqual(item['path'],self.media)
        self.assertEqual(self.file.read_bytes(),self.data)
        self.assertEqual(self.db.known_asset(self.image,self.post),item)

    def test_same_data_arriving_after_a_sweep_is_available_to_its_claimant(self):
        real=self.db.connect
        done=[]
        @contextmanager
        def sweep_first():
            if not done:
                done.append(True)
                ReadyStore(self.temp.name).maintain()
                self.assertFalse(self.file.exists())
            with real() as c:
                yield c
        with patch.object(self.db,'connect',sweep_first):
            item=self.db.save_asset(self.data,'image/gif',self.image,self.post)
        self.assertEqual(len(done),1)
        self.assertEqual(self.file.read_bytes(), self.data)
        self.assertEqual(self.db.known_asset(self.image,self.post),item)

    def test_foreign_symlink_never_counts_as_prepared_media(self):
        extra=Path(self.temp.name)/'unrelated'
        extra.write_bytes(self.data)
        self.file.unlink()
        self.file.symlink_to(extra)
        self.assertIsNone(self.db.known_asset(self.image))
        with self.assertRaises((OSError,ValueError)):
            self.db.save_asset(self.data,'image/gif', self.image,self.post)
        self.assertEqual(extra.read_bytes(),self.data)
        self.assertTrue(self.file.is_symlink())

    def test_claimless_asset_lost_before_begin_cannot_create_a_broken_publication(self):
        with self.db.connect() as c:
            c.execute("INSERT INTO articles(url,item,source_time) VALUES(?,?,10)",
                      (self.post,json.dumps(dict(link=self.post))))
        real=self.db.connect
        done=[]
        @contextmanager
        def sweep_before_publish():
            if not done:
                done.append(True)
                ReadyStore(self.temp.name).maintain()
                self.assertFalse(self.file.is_file())
            with real() as c:
                yield c
        with patch.object(self.db,'connect',sweep_before_publish), self.assertRaises(ValueError):
            self.db.publish(self.post,dict(title='bad',html='<img src="'+self.media+'">',
                            assets=[self.media],thumb=self.media,schema=SCHEMA,complete=True))
        self.assertEqual(tuple(self.row()),('pending',None))


if __name__ == '__main__':
    unittest.main()
