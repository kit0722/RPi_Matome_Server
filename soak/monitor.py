import os,json,time,shutil,subprocess as sp,urllib.request as http,traceback,signal,statistics
from pathlib import Path as P
root=P('/mnt/kit-hdd/MatomeSoak')
assert P.cwd()==root and root.parent.is_mount()
run=P('active').read_text().strip()
assert run.isalnum()
out=P(run)
out.mkdir(exist_ok=True)
state=out/'state.json'
s=json.loads(state.read_text()) if state.exists() else dict(seconds=0,round=0)
boot=P('/proc/sys/kernel/random/boot_id').read_text().strip()
def save():
    tmp=state.with_suffix('.tmp')
    tmp.write_text(json.dumps(s))
    tmp.replace(state)
def record(**d):
    with (out/'samples.jsonl').open('a') as f:
        print(json.dumps(dict(t=time.time(),boot=boot,**d),ensure_ascii=False),file=f)
def clean():
    w=root/'work'
    if w.exists() and not w.is_symlink(): shutil.rmtree(w)
def stop(*args):
    raise SystemExit
signal.signal(signal.SIGTERM,stop)
child=None
old=None
last=time.monotonic()
record(start=True,previous=s.get('boot'))
if s.get('boot')!=boot or P('retry').exists():
    P('retry').unlink(missing_ok=True)
    s.update(boot=boot,next=0,recovered=False)
clean()
try:
    while P('active').exists():
        now=time.time()
        cpu=list(map(int,P('/proc/stat').read_text().splitlines()[0].split()[1:9]))
        busy=100*(1-(cpu[3]-old[3])/max(1,sum(cpu)-sum(old))) if old else None
        old=cpu
        mem=int(P('/proc/meminfo').read_text().split('MemAvailable:')[1].split()[0])//1024
        m=dict(cpu=busy,availableMB=mem,load=os.getloadavg()[0],free=[shutil.disk_usage(p).free for p in ['/',root]])
        for unit in ['rpi-matome','rpi-matome-prepare']:
            try:
                ids=P('/sys/fs/cgroup/system.slice/'+unit+'.service/cgroup.procs').read_text().split()
                rss=[int(P('/proc',i,'statm').read_text().split()[1])*os.sysconf('SC_PAGE_SIZE')//1024 for i in ids]
                m[unit]=[ids[0],rss[0],sum(rss)]
            except Exception: pass
        try:
            with http.urlopen('http://127.0.0.1:8767/api/preparation-status',timeout=12) as f:a=json.load(f)
            m.update(latency=time.time()-now,health=a.get('discovery_health'),counts=a['counts'],buffer=a['new_buffer'],heartbeatAge=now-a['worker']['heartbeat']/1000,discoveryAge=now-a['last_discovery']/1000)
            m['stalled']=m['heartbeatAge']>360 or m['discoveryAge']>900
            if not s.get('recovered') and not m['stalled'] and a['active_ready']==500:
                s['recovered']=True
                m['firstHealthy']=True
        except Exception:m['error']=traceback.format_exc()
        record(**m)
        tick=time.monotonic()
        s['seconds']+=min(90,tick-last)
        last=tick
        if child:
            if child.poll() is None and (now-start>1500 or mem<750 or m['free'][1]<20*2**30):
                record(abort=s['round'],elapsed=now-start)
                child.kill()
                raise RuntimeError("aborted")
            if child.poll() is not None:
                record(finished=s['round'],rc=child.returncode,elapsed=now-start)
                child=None
                save()
                clean()
        if s['seconds']>=90000 and not child:break
        if not child and P('probe.py').exists() and now>=s.get('next',0) and mem>1500 and m['load']<3.2 and m['free'][1]>20*2**30 and s.get('recovered'):
            start=now
            s.update(round=s['round']+1,next=now+3600)
            save()
            clean()
            P('work').mkdir()
            record(begin=s['round'])
            with (out/('round%04d.log'%s['round'])).open('a') as log:
                child=sp.Popen(['python3','-Bu','probe.py',str(s['round'])],stdout=log,stderr=sp.STDOUT)
        save()
        time.sleep(60)
    save()
    sp.run(['python3','-B','report.py',run],check=True)
    P('active').rename(out/'completed')
finally:
    if child and child.poll() is None:
        child.terminate()
        try:child.wait(6)
        except sp.TimeoutExpired:child.kill();child.wait()
    clean()
