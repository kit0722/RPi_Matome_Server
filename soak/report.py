import json,sys,statistics as st,collections
from pathlib import Path
root=Path(sys.argv[1])
def lines(path,prefix=''):
    for line in path.open():
        if line.startswith(prefix):
            try:yield json.loads(line[len(prefix):])
            except ValueError:pass
samples=list(lines(root/'samples.jsonl'))
rounds={p.stem:list(lines(p,'@')) for p in sorted(root.glob('round*.log'))}
incomplete=[k for k,v in rounds.items() if not v or v[-1]['event']!='end']
events=[x for k,v in rounds.items() if k not in incomplete for x in v]
counts=collections.Counter(x['event'] for x in events)
feeds={}
for x in events:
    if 'site' in x and x['event'].startswith('feed'):
        a=feeds.setdefault(x['site'],dict(success=0,failed=0,updates=0,duplicates=0,seen=set(),missing=set()))
        if 'urls' not in x:a['failed']+=1;continue
        if a['success']:a['updates']+=len(set(x['urls'])-a['seen'])
        a['success']+=1
        a['duplicates']+=x['duplicate']
        a['missing'].update(a['seen'].intersection(x['urls'])-set(x['states']))
        a['missing'].difference_update(x['states'])
        a['seen'].update(x['urls'])
for a in feeds.values():
    a['seen']=len(a['seen'])
    a['missing']=sorted(a['missing'])
def trend(v):
    if not v:return None
    k=max(1,len(v)//4)
    return dict(samples=len(v),first=st.median(v[:k]),last=st.median(v[-k:]),peak=max(v),low=min(v))
rss=collections.defaultdict(list)
for x in samples:
    for u in ('rpi-matome','rpi-matome-prepare'):
        if u in x:rss[x['boot']+' '+u+' '+x[u][0]].append(x[u][1])
report=dict(incomplete=incomplete,state=json.loads((root/'state.json').read_text()),events=counts,sites=feeds,
    rssKiB={u:trend(v) for u,v in rss.items()},
    metrics={k:trend([x[k] for x in samples if x.get(k)!=None]) for k in ['cpu','availableMB','load','latency','discoveryAge','heartbeatAge']},
    freeBytes=[trend([x['free'][i] for x in samples if 'free' in x]) for i in range(2)],
    statusErrors=sum('error' in x for x in samples),stalls=[x['t'] for x in samples if x.get('stalled')],
    healthyBoots=[x['boot'] for x in samples if x.get('firstHealthy')],
    ackSeconds=trend([x['elapsed'] for x in events if x['event']=='ack']),
    bodies=[x for x in events if x['event']=='bodies'],
    failures=[x for x in events if x['event'] in ('error','article_error')])
(root/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2))
