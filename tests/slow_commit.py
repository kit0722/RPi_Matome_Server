"""Simulate a slow connection close after commit. Run as a stand-alone, loopback-only test."""
from contextlib import contextmanager
from queue import SimpleQueue
import json
import time
from cadence import isolated, small_sample


def run():
    closes=SimpleQueue()
    def seed(store):
        small_sample(store)
        original=store.connect
        @contextmanager
        def delayed():
            publishes=[]
            with original() as c:
                def trace(sql):
                    if sql.startswith("UPDATE articles SET release_time="):
                        publishes.append(time.monotonic())
                c.set_trace_callback(trace)
                yield c
            if publishes:
                closes.put((len(publishes),time.monotonic()))
                # The transaction has succeeded and the reader already sees
                # the update. The next *wait* must include this time.
                time.sleep(.95)
        store.connect=delayed
    batches=[]
    with isolated(seed) as (_,api):
        assert len(api("ready-list")["items"])==500
        for expected in [2,4,5]:
            count,at=closes.get(timeout=12)
            view=api("ready-list")["items"]
            assert len(view)==500+expected
            assert len(set(r["link"] for r in view))==len(view)
            assert api("standby-settings")["standby_ready"]==5-expected
            batches.append((count,at))
    result=dict(sizes=[p[0] for p in batches],afterCommit=.95,
                intervals=[round(b[1]-a[1],4) for a,b in zip(batches,batches[1:])])
    print(json.dumps(result),flush=True)
    assert result["sizes"]==[2,2,1] and closes.empty()
    assert len(result["intervals"])==2 and all(4.85<=n<5.65 for n in result["intervals"])
    print("PASS post-commit delay, list and standby")


if __name__=="__main__":
    run()
