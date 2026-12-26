"""Concurrent rebuilds on a private store, including deliberate SQL errors. No external requests."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import argparse
import json
import math
import resource
import sqlite3
import statistics
import sys
import tempfile
import threading
import time

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from ready_store import ReadyStore, SCHEMA


def exercise(rounds):
    started = time.monotonic()
    url = 'https://example.invalid/burst'
    with tempfile.TemporaryDirectory(prefix='matome-rebuild-') as tmp:
        store = ReadyStore(tmp)
        thumb = store.save_asset(b'image', 'image/png')['path']
        with store.connect() as c:
            c.execute("INSERT INTO status VALUES ('new_buffer_cutoff','1500')")
            c.execute("INSERT INTO articles(url,source_time,item) VALUES (?, ?, ?)",
                      (url,1000,json.dumps(dict(link=url))))
            c.execute("""CREATE TRIGGER rejected BEFORE UPDATE OF body_file ON articles
                      WHEN NEW.title LIKE 'abort-%' BEGIN SELECT RAISE(ABORT,'test abort'); END""")

        def write(title):
            store.publish(url,dict(title=title,thumb=thumb,schema=SCHEMA,complete=True,
                html='<p>'+title+'</p>'+'<strong>本文</strong>'*240,assets=[thumb]))

        write('v-0')
        with store.connect() as c:
            start = c.execute("SELECT ready_time, release_time FROM articles WHERE url=?", (url,)).fetchone()
        done = threading.Event()
        gate = threading.Barrier(3)
        durations = []
        readers = [ReadyStore(tmp) for _ in range(2)]

        def read(reader):
            bad = empty = n = 0
            worst = 0
            gate.wait(timeout=20)
            while not done.is_set() or not n:
                t = time.monotonic()
                article = reader.article(url)
                worst = max(worst,time.monotonic()-t)
                n += 1
                if not article:
                    empty += 1
                elif (not article['title'].startswith('v-') or
                      not article['html'].startswith('<p>'+article['title']+'</p>') or
                      article['revision'] != reader._snapshot_revision(article,{thumb})):
                    bad += 1
                time.sleep(.004)
            return dict(reads=n,missing=empty,wrong=bad,slowest_ms=round(worst*1000,2))

        aborted = mismatches = 0
        last = 'v-0'
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(read, r) for r in readers]
            try:
                gate.wait(timeout=20)
                for i in range(1,rounds+1):
                    with store.connect() as c:
                        c.execute("UPDATE articles SET state='preparing' WHERE url=?", (url,))
                    t = time.monotonic()
                    if i%4:
                        last = 'v-'+str(i)
                        write(last)
                    else:
                        try:
                            write('abort-'+str(i))
                        except sqlite3.IntegrityError as e:
                            assert 'test abort' in str(e)
                            aborted += 1
                        else:
                            raise AssertionError('expected rollback')
                    durations.append((time.monotonic()-t)*1000)
                    result = store.article(url)
                    mismatches += int(not result or result['title'] != last or
                                      result['revision'] != store.app_cache_info(url)['revision'])
                    if i % 30 == 0:
                        store.maintain()
                    time.sleep(.006)
            finally:
                done.set()
            reports = [f.result() for f in futures]
        store=ReadyStore(tmp)
        recovered=store.article(url)
        with store.connect() as c:
            final=c.execute("SELECT ready_time, release_time FROM articles WHERE url=?", (url,)).fetchone()
            quick=c.execute('PRAGMA quick_check').fetchone()[0]
        payload=dict(rounds=rounds,aborted=aborted,readers=reports,writer_mismatches=mismatches,
                     restart_ok=bool(recovered and recovered['title']==last),check=quick,
                     release_unchanged=tuple(start)==tuple(final),files=len(list(store.bodies.iterdir())),
                     ms=[round(statistics.median(durations),3),
                         round(sorted(durations)[math.ceil(.95*len(durations))-1],3)],
                     seconds=round(time.monotonic()-started,3),
                     peak_rss=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
    print(json.dumps(payload),flush=True)
    assert payload['check']=='ok' and payload['restart_ok'] and payload['release_unchanged']
    assert 1<=payload['files']<=2 and payload['writer_mismatches']==0 and aborted==rounds//4
    assert all(r['reads']>0 and r['wrong']==r['missing']==0 for r in reports)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--rounds',type=int,default=240)
    args=parser.parse_args()
    if not __debug__ or not 8<=args.rounds<=1800:
        parser.error('enable assertions and choose 8 to 1800 rounds')
    exercise(args.rounds)
