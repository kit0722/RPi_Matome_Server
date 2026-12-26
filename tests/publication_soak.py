"""Measure a full publication window in real time, using cadence.py's private Pi service."""
import argparse
import json
import resource
import statistics
import time

from cadence import isolated


def url(i):
    return "https://example.invalid/soak/"+str(i)


def insert(store, start, count, base=False):
    now=time.time()
    with store.connect() as c:
        if base:
            c.execute("INSERT OR REPLACE INTO status VALUES ('new_buffer_cutoff','1499')")
        for i in range(start,start+count):
            name=str(i)+".json"
            item=dict(url=url(i),title="item "+str(i),html="<p>本文</p>",complete=True,revision=str(i))
            (store.bodies/name).write_text(json.dumps(item))
            # All initial standby articles were prepared before the first publication.
            # A later insert represents a burst of *newly* completed articles.
            released=1000+i if base and i<500 else 0
            c.execute("""INSERT INTO articles
                 (url,title,item,source_time,ready_time,state,body_file,schema_version,revision,release_time)
                 VALUES (?,?,?,?,?,'ready',?,33,?,?)""",
                 (url(i),item["title"],json.dumps({"link":url(i)}),i,int(now*1000),name,str(i),released))


def initial(store):
    insert(store,0,2900,True)


class Window:
    def __init__(self,server,api):
        self.server,self.api=server,api
        self.store=server.READY
        self.total=0
        self.top=None
        self.previous=[]
        self.samples={"grow":[],"rotate":[]}
        self.sizes=[]
        self.requests=0
        self.deadlines=[]
        self.worst_ms=0
        self.snapshot(500,499,True)
        time.sleep(5.25)
        assert not api("standby-settings")["viewer_active"]
        self.state(0,2400)
        self.snapshot(500,499)

    def state(self,count,stock):
        state=self.store.new_buffer_status()
        assert (state["standby_target"],state["new_buffer"],state["standby_ready"])==(2000,count,stock),state

    def snapshot(self,n,latest,prefetch=False,step=0):
        start=time.monotonic()
        items=self.api("ready-list",prefetch=prefetch)["items"]
        self.worst_ms=max(self.worst_ms,round((time.monotonic()-start)*1000,2))
        self.requests+=1
        links=[item["link"] for item in items]
        assert all(item["ready"] and item["revision"] for item in items)
        assert len(items)==len(set(links))==n and links[0]==url(latest)
        if step:
            assert links[:step]==[url(latest-i) for i in range(step)]
            assert links[step:]==self.previous[:n-step],"gap or stale order"
        elif self.previous:
            assert links==self.previous
        self.previous=links
        return items[0]["ready_time"]/1000

    def next(self,step,latest,phase):
        grow=phase=="grow"
        deadline=time.monotonic()+(18 if grow else 47)
        stock=self.stock-step
        while self.store.standby_count()==self.stock:
            if time.monotonic()>deadline:
                raise RuntimeError("missed "+phase+" batch after "+str(self.total))
            time.sleep(.32)
        count=min(500,self.total+step)
        self.state(count,stock)
        at=self.snapshot(500+count,latest,step=step)
        if self.top is not None:
            seconds=round(at-self.top,4)
            self.samples[phase].append(seconds)
            if not ((4.85<=seconds<5.65) if grow else (29.8<=seconds<33)):
                self.deadlines.append([phase,self.total,seconds])
        self.top=at
        self.stock=stock
        self.total+=step
        self.sizes.append(step)
        print(json.dumps(dict(phase=phase,step=step,new=count,stock=stock,total=self.total,
                   at=at,rss=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)),flush=True)

    def run(self,cycles):
        self.stock=2400
        for i in range(250):
            self.next(2,2899-i*2,"grow")
        assert self.sizes==[2]*250
        # Let the actual 100-second viewing grace period end. Reading the
        # standby status and the prefetch list must not extend it.
        for _ in range(10):
            time.sleep(10.25)
            self.snapshot(1000,2401,True)
        assert not self.server.viewer_recently_active()
        self.state(500,1900)
        self.top=None
        for i in range(cycles):
            first=2900+61*i
            insert(self.store,first,61)
            self.stock+=61
            if i==0:
                time.sleep(10.5)
                self.snapshot(1000,2401,True)
                assert not self.server.viewer_recently_active()
                self.state(500,1961)
                self.snapshot(1000,2401)
            for j,step in enumerate((20,20,20,1)):
                self.next(step,first+60-j*20,"rotate")
            assert self.stock==1900
        assert self.sizes[250:]==[20,20,20,1]*cycles
        time.sleep(32)
        self.snapshot(1000,first)
        self.state(500,1900)
        with self.store.connect() as c:
            reserve={r[0] for r in c.execute("SELECT url FROM articles WHERE release_time<=0")}
            assert reserve=={url(i) for i in range(500,2400)},"old reserve changed"
            assert c.execute("PRAGMA quick_check").fetchone()[0]=="ok"
        assert len(self.samples["grow"])==249 and len(self.samples["rotate"])==4*cycles-1
        return dict(articles=self.total,groups=len(self.sizes),list_reads=self.requests,
                    slowest_list_ms=self.worst_ms,old_reserve=len(reserve),missed=self.deadlines,
                    intervals={k:[min(a),statistics.median(a),max(a)] for k,a in self.samples.items()})


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--cycles",type=int,default=20,choices=range(1,31))
    args=parser.parse_args()
    start=time.monotonic()
    with isolated(initial) as (server,api):
        report=Window(server,api).run(args.cycles)
    report.update(elapsed=round(time.monotonic()-start,3),cpu=round(time.process_time(),3))
    print("RESULT",json.dumps(report),flush=True)
    assert not report["missed"],"one or more intervals out of range"
    print("PASS full window, idle, late completions, reserve and cleanup")


if __name__=="__main__":
    main()
