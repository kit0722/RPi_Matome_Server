"""Regression for empty bodies, interrupted rebuilds and readers on the previous version."""
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from ready_store import ReadyStore, SCHEMA


class PublishSafety(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.db = ReadyStore(self.temp.name)
        self.url = 'https://example.invalid/article/1'
        self.thumb = self.db.save_asset(b'test-thumbnail', 'image/png')['path']
        with self.db.connect() as c:
            c.execute("INSERT INTO articles(url,item,source_time,state) VALUES (?, ?, 3, 'pending')",
                      (self.url, json.dumps(dict(link=self.url))))

    def write(self, html='<p>before</p>', title='one'):
        self.db.publish(self.url, dict(schema=SCHEMA, complete=True, title=title, html=html,
                                       thumb=self.thumb, assets=[self.thumb]))

    def row(self):
        with self.db.connect() as c:
            return dict(c.execute("SELECT * FROM articles WHERE url=?", (self.url,)).fetchone())

    def prepare(self):
        with self.db.connect() as c:
            c.execute("UPDATE articles SET state='preparing' WHERE url=?", (self.url,))

    def test_app_inventory_reuses_only_the_request_connection(self):
        from unittest.mock import patch
        self.write()
        with patch.object(self.db, 'connect', wraps=self.db.connect) as connect:
            actual, info = self.db.app_article(self.url)
            self.assertEqual(connect.call_count, 1)
            self.assertEqual(actual['revision'], info['revision'])
            self.assertEqual(self.db.app_article(self.url+'absent'), (None, None))
            self.assertEqual(connect.call_count, 2)
        self.assertEqual(actual, self.db.article(self.url))
        self.assertEqual(info, self.db.app_cache_info(self.url))

    def test_app_inventory_sees_commit_between_body_and_media(self):
        from unittest.mock import patch
        self.write()
        original = self.db.app_cache_info

        def interleave(url, **kwargs):
            self.assertFalse(kwargs['_reader'].in_transaction)
            self.prepare()
            self.write('<p>new revision</p>')
            return original(url, **kwargs)

        with patch.object(self.db, 'app_cache_info', side_effect=interleave):
            old, inventory = self.db.app_article(self.url)
        self.assertNotEqual(old['revision'], inventory['revision'])
        new, fresh = self.db.app_article(self.url)
        self.assertEqual(new['revision'], fresh['revision'])
        self.assertEqual(new['html'], '<p>new revision</p>')

    def test_blank_vectors_do_not_enter_the_database(self):
        samples = json.loads((Path(__file__).parent/'article_content.json').read_bytes())
        self.assertEqual((len(samples['empty']),len(samples['visible'])), (14,14))
        for idx, html in enumerate(samples['empty']):
            with self.subTest(case=idx), self.assertRaisesRegex(ValueError, 'empty extracted article'):
                self.write(html)
        self.assertEqual(self.row()['state'], 'pending')
        self.assertIsNone(self.db.article(self.url))
        self.assertEqual(list(self.db.bodies.iterdir()), [])

    def test_invisible_title_and_hidden_text_cannot_replace_snapshot(self):
        self.write()
        self.prepare()
        expected = self.row()
        for title, html in [('　\u200b ', 'visible'), ('one', '<style>p {color:red}</style>'),
                            ('one', '<template>future</template>'), ('one', '<div>&ZeroWidthSpace;</div>')]:
            with self.subTest(title=title, html=html), self.assertRaisesRegex(ValueError, 'empty extracted article'):
                self.write(html, title)
        self.assertEqual(self.row(), expected)
        self.assertEqual(self.db.article(self.url)['html'], '<p>before</p>')

    def test_short_reply_literal_markup_and_prepared_media_survive(self):
        for html in ('<p>1</p>', '&amp;nbsp;', '&lt;br&gt;', '<p>。<!-- --> </p>', '<div>😄</div>',
                     '<svg><circle r="1"/></svg>', '<img src="'+self.thumb+'">',
                     '<video poster="'+self.thumb+'"></video>', '<div class="prepared-video"></div>'):
            self.prepare()
            self.write(html)
            body = self.db.article(self.url)
            self.assertEqual((body['html'], body['revision']), (html, self.row()['revision']))

    def test_commit_failure_keeps_the_previous_snapshot_after_restart(self):
        self.write()
        self.prepare()
        expected, body = self.row(), self.db.article(self.url)
        with self.db.connect() as c:
            c.execute("""CREATE TRIGGER broken BEFORE UPDATE OF body_file ON articles
                         BEGIN SELECT RAISE(ABORT,'write failed'); END""")
        with self.assertRaisesRegex(sqlite3.DatabaseError, 'write failed'):
            self.write('<p>uncommitted</p>', 'two')
        self.assertEqual(self.row(), expected)
        reopened = ReadyStore(self.temp.name)
        self.assertEqual(reopened.article(self.url), body)
        self.assertEqual(reopened.app_cache_info(self.url)['revision'], body['revision'])
        self.assertEqual([p.name for p in self.db.bodies.iterdir()], [expected['body_file']])

    def test_reader_only_sees_the_new_content_after_commit(self):
        self.write()
        self.prepare()
        before = self.row()
        observed = []
        saved = self.db.atomic
        def interleave(path, data):
            saved(path, data)
            observed.append((self.db.article(self.url)['html'], self.row()['revision']))
        with patch.object(self.db, 'atomic', side_effect=interleave):
            self.write('<p>after</p>', 'two')
        self.assertEqual(observed, [('<p>before</p>', before['revision'])])
        after = self.row()
        self.assertNotEqual(before['revision'], after['revision'])
        self.assertEqual((before['ready_time'], before['release_time']),
                         (after['ready_time'], after['release_time']))
        self.assertEqual(self.db.article(self.url)['html'], '<p>after</p>')
        self.assertEqual(self.db.article(self.url)['revision'], after['revision'])

    def test_after_file_write_error_cannot_damage_publication(self):
        self.write()
        self.prepare()
        expected, body = self.row(), self.db.article(self.url)
        saved = self.db.atomic
        def fail_after_write(path, data):
            saved(path, data)
            raise OSError("simulated flush error")
        with patch.object(self.db, 'atomic', side_effect=fail_after_write):
            with self.assertRaisesRegex(OSError, 'flush error'):
                self.write('<p>lost</p>')
        self.assertEqual(self.row(), expected)
        self.assertEqual(ReadyStore(self.temp.name).article(self.url), body)
        self.assertEqual([p.name for p in self.db.bodies.iterdir()], [expected['body_file']])

    def test_many_rebuilds_are_bounded_and_reclaimed_after_grace(self):
        self.write()
        files = set()
        for n in range(24):
            self.prepare()
            self.write('<p>revision '+str(n)+'</p>')
            row = self.row()
            files.add(row['body_file'])
            self.assertEqual(self.db.article(self.url)['revision'], row['revision'])
            with self.db.connect() as c:
                self.assertEqual(c.execute('SELECT COUNT(*) FROM superseded_bodies').fetchone()[0], 1)
            self.assertEqual(len(list(self.db.bodies.iterdir())), 2)
        self.assertEqual(len(files), 2)
        self.db.maintain()
        self.assertTrue(all((self.db.bodies/name).is_file() for name in files))
        with self.db.connect() as c:
            c.execute('UPDATE superseded_bodies SET collect_after=0')
        db = ReadyStore(self.temp.name)
        db.maintain()
        self.assertEqual([p.name for p in db.bodies.iterdir()], [row['body_file']])
        self.assertEqual(db.article(self.url)['html'], '<p>revision 23</p>')
        self.assertEqual(db.app_cache_info(self.url)['revision'], row['revision'])
        with db.connect() as c:
            self.assertEqual(c.execute('SELECT COUNT(*) FROM superseded_bodies').fetchone()[0], 0)
            self.assertEqual(c.execute('PRAGMA quick_check').fetchone()[0], 'ok')

    def test_maintenance_does_not_unlink_replaced_or_reused_files(self):
        self.write()
        f = self.db.bodies/self.row()['body_file']
        self.prepare()
        self.write('<p>committed</p>')
        active = self.row()['body_file']
        # A stale garbage collection record even with a matching stamp cannot
        # cause deletion of a referenced file. The original is no longer ours.
        with self.db.connect() as c:
            c.execute('INSERT INTO superseded_bodies VALUES (?,?,0)', (active,self.db._body_stamp(active)))
            c.execute('UPDATE superseded_bodies SET collect_after=0')
        f.write_bytes(b'unknown')
        self.db.maintain()
        self.assertEqual(f.read_bytes(), b'unknown')
        self.assertEqual(ReadyStore(self.temp.name).article(self.url)['html'], '<p>committed</p>')

    def test_rebuild_cannot_overwrite_a_foreign_file_in_the_inactive_slot(self):
        self.write()
        self.prepare()
        _, slot = self.db._body_names(self.url)
        f = self.db.bodies/slot
        f.write_text('{"url":"https://example.invalid/different"}')
        with self.assertRaisesRegex(ValueError, 'owner mismatch'):
            self.write('<p>changed</p>')
        self.assertEqual(json.loads(f.read_text())['url'], 'https://example.invalid/different')
        self.assertEqual(self.db.article(self.url)['html'], '<p>before</p>')

    def test_file_reuse_with_same_time_and_length_does_not_serve_stale_content(self):
        import os
        self.write('<p>n1</p>')
        f = self.db.bodies/self.row()['body_file']
        old = f.stat()
        self.assertEqual(self.db.article(self.url)['html'], '<p>n1</p>')
        for n in (2,3):
            self.prepare()
            self.write('<p>n'+str(n)+'</p>')
        os.utime(f, ns=(old.st_atime_ns, old.st_mtime_ns))
        self.assertEqual(self.db.article(self.url)['html'], '<p>n3</p>')

    def test_malformed_json_is_an_unavailable_article_not_a_handler_crash(self):
        self.write()
        (self.db.bodies/self.row()['body_file']).write_bytes(b'[]')
        self.assertIsNone(self.db.article(self.url))
        self.assertEqual(self.row()['state'], 'retry')

    def test_an_old_audit_cannot_mark_the_new_body_failed(self):
        self.write()
        old = self.row()
        original = self.db.fail
        def interleave(*args, **kw):
            self.prepare()
            self.write('<p>repaired</p>')
            return original(*args, **kw)
        (self.db.bodies/old['body_file']).unlink()
        with patch.object(self.db, 'fail', side_effect=interleave):
            self.db.audit()
        self.assertEqual(self.row()['state'], 'ready')
        self.assertEqual(self.db.article(self.url)['html'], '<p>repaired</p>')

    def test_a_slow_reader_losing_the_old_file_rechecks_the_commit_once(self):
        self.write()
        old = self.row()
        original = self.db.fail
        def interleave(*args, **kw):
            self.prepare()
            self.write('<p>newer</p>')
            return original(*args, **kw)
        (self.db.bodies/old['body_file']).unlink()
        with patch.object(self.db, 'fail', side_effect=interleave) as fault:
            article = self.db.article(self.url)
        self.assertEqual(fault.call_count, 1)
        self.assertIsNotNone(article)
        self.assertEqual(article['html'], '<p>newer</p>')
        self.assertEqual(self.row()['state'], 'ready')

    def test_reconciliation_accepts_verified_second_slot(self):
        self.write()
        self.prepare()
        self.write('<p>second</p>')
        before = self.row()
        with self.db.connect() as c:
            c.execute("UPDATE articles SET revision='old' WHERE url=?", (self.url,))
        self.assertTrue(self.db.reconcile_revision(self.url,'old'))
        self.assertEqual(self.row()['revision'], before['revision'])
        self.assertFalse(self.db.reconcile_revision(self.url,'old'))

    def test_deferred_error_at_commit_preserves_the_old_revision(self):
        from contextlib import contextmanager
        self.write()
        self.prepare()
        original = self.db.connect
        before = self.row()
        with original() as c:
            c.executescript("""
                CREATE TABLE valid_commit(n INTEGER PRIMARY KEY);
                CREATE TABLE check_commit(n INTEGER REFERENCES valid_commit(n)
                  DEFERRABLE INITIALLY DEFERRED);
                CREATE TRIGGER reject_commit AFTER UPDATE OF body_file ON articles
                  BEGIN INSERT INTO check_commit VALUES(5); END;
            """)

        @contextmanager
        def reject():
            with original() as c:
                c.execute("PRAGMA foreign_keys=ON")
                yield c
        with patch.object(self.db, 'connect', reject):
            with self.assertRaisesRegex(sqlite3.IntegrityError, 'FOREIGN KEY'):
                self.write('<p>new</p>')
        self.assertEqual(self.row(), before)
        self.assertEqual(ReadyStore(self.temp.name).article(self.url)['html'], '<p>before</p>')
        self.assertEqual([p.name for p in self.db.bodies.iterdir()], [before['body_file']])

    def test_worker_interrupted_between_rename_and_sql_commit(self):
        # The disposable worker exits from the fault injection itself. There is
        # no service control and no signal sent to any running worker or build.
        import subprocess
        import sys
        self.write()
        self.prepare()
        original = self.row()
        fault = """
import os,sys
from ready_store import ReadyStore,SCHEMA
store=ReadyStore(sys.argv[1])
real=store.atomic
def stop_after_rename(path, data):
    real(path, data)
    os._exit(52)
store.atomic=stop_after_rename
store.publish(sys.argv[2],dict(schema=SCHEMA,complete=True,title='fresh',
              html='<p>discard</p>',assets=[sys.argv[3]],thumb=sys.argv[3]))
"""
        status = subprocess.run([sys.executable, '-B', '-c', fault, self.temp.name, self.url, self.thumb],
                                stdin=subprocess.DEVNULL, cwd=Path(__file__).resolve().parents[1])
        self.assertEqual(status.returncode, 52)
        self.db = ReadyStore(self.temp.name)
        self.assertEqual(self.db.article(self.url)['html'], '<p>before</p>')
        self.assertEqual(self.row()['revision'], original['revision'])
        self.prepare()
        self.write('<p>recovered</p>')
        self.assertEqual(self.db.article(self.url)['html'], '<p>recovered</p>')
        self.assertEqual(len(list(self.db.bodies.iterdir())), 2)

    def test_preexisting_inactive_file_survives_write_refused_before_rename(self):
        self.write()
        self.prepare()
        self.write('<p>keep</p>')
        self.prepare()
        before = {p.name:p.read_bytes() for p in self.db.bodies.iterdir()}
        with patch.object(self.db,'atomic',side_effect=OSError('device full')):
            with self.assertRaisesRegex(OSError, 'device full'):
                self.write()
        self.assertEqual({p.name:p.read_bytes() for p in self.db.bodies.iterdir()}, before)
        self.assertEqual(self.db.article(self.url)['html'], '<p>keep</p>')

    def test_wrong_bytes_after_rename_are_not_committed(self):
        self.write()
        self.prepare()
        expected = self.row()
        saved = self.db.atomic
        def wrong(path,data):
            saved(path, data.replace(b'new',b'old'))
        with patch.object(self.db,'atomic',side_effect=wrong):
            with self.assertRaisesRegex(ValueError, 'readback'):
                self.write('<p>new</p>')
        self.assertEqual(self.row(), expected)
        self.assertEqual(ReadyStore(self.temp.name).article(self.url)['html'], '<p>before</p>')
        self.assertEqual([p.name for p in self.db.bodies.iterdir()], [expected['body_file']])

    def test_retry_after_a_failed_replacement_keeps_an_unpublished_body_hidden(self):
        with self.db.connect() as c:
            c.execute("INSERT OR REPLACE INTO status VALUES ('new_buffer_cutoff','1499')")
        self.write()
        self.prepare()
        before = self.row()
        with self.assertRaises(ValueError):
            self.write('<p>&#x200b;</p>')
        self.db.fail(self.url, 'malformed snapshot')
        self.assertEqual(self.db.new_buffer_status()['new_buffer'], 0)
        self.write('<b>recovered</b>')
        after = self.row()
        self.assertEqual((after['ready_time'],after['release_time']), (before['ready_time'],0))
        self.assertEqual(self.db.standby_count(),1)
        self.assertEqual(self.db.new_buffer_status()['new_buffer'],0)
        self.assertEqual(self.db.article(self.url)['html'], '<b>recovered</b>')


if __name__ == '__main__':
    unittest.main()
