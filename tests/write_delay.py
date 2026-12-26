"""Measure when another reader can see a delayed write. Runs only in cadence's private server."""
from contextlib import closing, contextmanager
import json
from queue import SimpleQueue
import sqlite3
import time
from cadence import isolated, small_sample


def run():
    seen=SimpleQueue()

    def seed(store):
        small_sample(store)
        original=store.connect
        batch=0

        @contextmanager
        def measured():
            nonlocal batch
            writes=[]
            with original() as conn:
                def trace(sql):
                    nonlocal batch
                    if sql.startswith("UPDATE articles SET release_time="):
                        if not writes:
                            batch+=1
                            writes.append(time.monotonic())
                            if batch==2:
                                time.sleep(1.1)
                        else:
                            writes.append(time.monotonic())
                conn.set_trace_callback(trace)
                yield conn
                if writes:
                    # Also measure old versions which relied on context exit.
                    conn.commit()
                    committed=time.monotonic()
                    with closing(sqlite3.connect(store.db.as_uri()+"?mode=ro",uri=True)) as reader:
                        count=reader.execute("SELECT COUNT(*) FROM articles WHERE release_time>1499").fetchone()[0]
                        visible=time.monotonic()
            if writes:
                seen.put((len(writes),count,committed-writes[0],visible))
                time.sleep(.95)
        store.connect=measured

    samples=[]
    with isolated(seed) as (_,api):
        assert len(api("ready-list")["items"])==500
        for n in (2,4,5):
            sample=seen.get(timeout=14)
            assert sample[1]==n
            items=api("ready-list")["items"]
            assert len(items)==len(set(r['link'] for r in items))==500+n
            assert api("standby-settings")["standby_ready"]==5-n
            samples.append(sample)
    durations=[r[2] for r in samples]
    gaps=[b[3]-a[3] for a,b in zip(samples,samples[1:])]
    sizes=[s[0] for s in samples]
    print(json.dumps(dict(sizes=sizes,writeSeconds=durations,visibleIntervals=gaps)),flush=True)
    assert sizes==[2,2,1] and seen.empty()
    assert 1.09<=durations[1] and 5.95<=gaps[0]<6.75
    assert 4.85<=gaps[1]<5.65, "unexpected interval after a delayed write"
    print("PASS delayed write, independent reader, list and standby")


if __name__=="__main__":
    run()
