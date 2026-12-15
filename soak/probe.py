import sys,os,json,time,hashlib,sqlite3,threading,traceback,re,html,collections
import urllib.request as http,urllib.parse as url,xml.etree.ElementTree as ET
from pathlib import Path as P
from contextlib import closing
source=P('/opt/rpi-matome')
work=P.cwd()/'work'
assert work.parent==P('/mnt/kit-hdd/MatomeSoak') and work.is_dir()
n=int(sys.argv[1])
sys.path.insert(0,str(source))
os.environ['MATOME_CACHE_DIR']=str(work/'cache')
import server as api,prepare_worker as worker
store=api.READY
assert store.db.is_relative_to(work)
def log(event,**kw):
    print('@'+json.dumps(dict(event=event,t=time.time(),**kw),ensure_ascii=False),flush=True)
def httpd(handler):
    h=api.ThreadingHTTPServer(('127.0.0.1',0),handler)
    threading.Thread(target=h.serve_forever,daemon=True).start()
    return h,'http://127.0.0.1:'+str(h.server_port)
h,origin=httpd(api.Handler)
def get(path,data=None):
    with http.urlopen(origin+path,None if data is None else json.dumps(data).encode(),timeout=16) as f:
        if path.startswith('/prepared/'):return f.read()
        a=json.load(f)
        assert a.get('ok',True),a.get('error')
        return a
health=get('/api/health')
log('tested_build',version=health.get('version'),build=health.get('build'),
    sha256={name:hashlib.sha256((source/name).read_bytes()).hexdigest()
            for name in ('server.py','ready_store.py','prepare_worker.py','web/index.js')})
def live():
    return closing(sqlite3.connect((source/'cache/prepared/ready.sqlite3').as_uri()+'?mode=ro',uri=True,timeout=6))
def inspect_item(x):
    u=x['link']
    assert url.urlsplit(u).scheme in ('http','https') and url.urlsplit(u).hostname
    a=get('/api/app-article?'+url.urlencode(dict(url=u,rev=x['revision'])))
    b=a['article']
    assert b['url']==u and b['revision']==x['revision'] and b['title']==x['title'] and b['title'].strip()
    raw=b['html']
    text=html.unescape(re.sub('<[^>]*>','',raw)).strip()
    links=re.findall(r'''href=["']([^"']*)''',raw,re.I)
    bad=[v for v in links if not v or v.lower().startswith('javascript:') or (v.startswith('http') and not url.urlsplit(v).hostname)]
    assets=a['cache']['assets']
    assert text or assets
    assert not bad,bad[:2]
    refs=set(re.findall('/prepared/assets/[0-9a-f]{64}[.][a-z0-9]+',raw))
    assert refs.issubset({v['path'] for v in assets})
    for v in assets:
        assert store.asset_path(v['path']).stat().st_size==v['bytes']>0
    sample=assets if n%6==3 else ([assets[n%len(assets)]] if assets else [])
    for v in sample:
        data=get(v['path'])
        assert len(data)==v['bytes'] and hashlib.sha256(data).hexdigest()==P(v['path']).stem
        worker._validate_image_bytes(data,v['mime'])
    return len(text),len(links),len(assets),len(sample)
def check300():
    with live() as db:
        db.row_factory=sqlite3.Row
        db.execute('BEGIN')
        cutoff=db.execute("select value from status where key='new_buffer_cutoff'").fetchone()[0]
        rows=db.execute("""select * from articles where schema_version>=33 and body_file is not null and ready_time is not null
          and release_time>0 and state in ('ready','retry','preparing') order by release_time desc,url limit 800""").fetchall()
    with store.connect() as c:
        c.execute("insert or replace into status values('new_buffer_cutoff',?)",(cutoff,))
        for r in rows:
            assert P(r['body_file']).name==r['body_file']
            (store.bodies/r['body_file']).symlink_to(source/'cache/prepared/bodies'/r['body_file'])
            for path in json.loads(r['assets'] or '[]'):
                p=store.asset_path(path)
                if not p.is_symlink():p.symlink_to(source/'cache/prepared/assets'/p.name)
            c.execute('insert into articles ('+','.join(r.keys())+') values ('+','.join('?'*len(r))+')',tuple(r))
        assert c.execute('pragma integrity_check').fetchone()[0]=='ok'
    st=get('/api/new-buffer-state')
    before=get('/api/ready-list')['items']
    expected=[r['url'] for r in sorted(rows,key=lambda r:(r['release_time'],r['url']),reverse=True) if r['release_time']>float(cutoff)]
    count=len(expected)
    assert count==st['new_buffer']<=300,(count,st)
    assert [x['link'] for x in before[:count]]==expected
    if count<300:
        log('not_full',available=count,required=300)
        if not count:return
    h.shutdown()
    h.server_close()
    try:get('/api/ready-list')
    except OSError:pass
    else:raise AssertionError('disconnect')
    reconnect()
    start=time.monotonic()
    result=get('/api/consume-new-buffer',dict(through=st['latest_new_release_time']))
    elapsed=time.monotonic()-start
    items=result['items']
    assert result['consumed_count']==count and len(items)==500 and result['new_buffer']==0
    assert [x['link'] for x in items[:count]]==expected and len(set(x['link'] for x in items))==500
    assert [x['link'] for x in get('/api/ready-list')['items']]==[x['link'] for x in items]
    assert get('/api/consume-new-buffer',dict(through=st['latest_new_release_time']))['consumed_count']==0
    log('ack' if count==300 else 'partial_ack',elapsed=elapsed,count=count,committed=len(items),reconnect=True,duplicateTitles=[k for k,v in collections.Counter(x['title'] for x in items).items() if v>1],sources=collections.Counter(x['source'] for x in items[:count]))
    checked=[]
    for x in items[:count]:
        try:checked.append(inspect_item(x))
        except Exception:log('article_error',url=x['link'],error=traceback.format_exc())
        time.sleep(.12)
    log('bodies' if count==300 else 'partial_bodies',expected=count,checked=len(checked),totals=list(map(sum,zip(*checked))))
def reconnect():
    global h,origin
    h,origin=httpd(api.Handler)
def feed_key(raw):
    # Match web/index.js canonicalUrl for article paths and tracking fields.
    p=url.urlsplit(raw)
    path=p.path.rstrip('/') or '/'
    query='&'.join(part for part in p.query.split('&') if not re.match(
        r'^(utm_|fbclid$|gclid$|yclid$|ref$|referrer$)',
        url.unquote_plus(part.partition('=')[0]),re.I))
    return url.urlunsplit((p.scheme,p.netloc,path,query,''))

def feeds():
    sites=re.findall(r'\{ name: "([^"]+)", url: "([^"]+)" \}',(api.WEB/'index.js').read_text())
    assert sites
    log('registry',count=len(sites))
    for name,feed in sites:
        try:
            with http.urlopen(http.Request(feed,headers={'User-Agent':api.UA}),timeout=10) as f:raw=f.read(4000000)
            root=ET.fromstring(raw)
            urls=[]
            for item in root.iter():
                if item.tag.split('}')[-1] not in ('item','entry'):continue
                for link in item.findall('{*}link'):
                    u=(link.get('href') or link.text or '').strip()
                    if u.startswith(('https://','http://')) and item.findtext('{*}title'):
                        urls.append(feed_key(u))
                        break
            assert urls,'no valid entries'
            with live() as db:
                states=dict(db.execute('select url,state from articles where url in ('+','.join('?'*len(urls[:40]))+')',urls[:40]))
            log('feed',site=name,count=len(urls),duplicate=len(urls)-len(set(urls)),urls=urls[:40],states=states)
        except Exception:log('feed_error',site=name,feed=feed,error=traceback.format_exc())
        time.sleep(1)
def test_browser(base):
    # Avoid starting a second renderer during production article preparation.
    group=P('/sys/fs/cgroup/system.slice/rpi-matome-prepare.service/cgroup.procs')
    for attempt in range(31):
        try:
            if len(group.read_text().split())<=1 and worker._available_memory_mb()>=1500:
                break
        except OSError:
            pass
        if attempt==30:raise worker.SeleniumDeferred('本番ワーカーの空き待ち')
        time.sleep(3)
    b=worker.Browser(base)
    try:
        # Chromium startup may briefly page out memory. Keep all worker limits.
        worker.wait_for_selenium_headroom('soak-startup',max_wait=8)
        time.sleep(1)
        return b
    except Exception:
        b.close()
        raise

def browser():
    local,base=httpd(worker.PreparationHandler)
    fault=n%6==1 or not list(P(P('active').read_text().strip()).glob('timeout.ok'))
    if fault:
        b=test_browser(base)
        try:
            pid=b.driver_pid
            proc=b.service.process
            started=time.monotonic()
            try:b._operation('local-test','timeout',lambda:b.driver.execute_async_script('setTimeout(arguments[0], 15000)'),1)
            except worker.SeleniumDeferred:raise
            except Exception as exc:
                log('webdriver_interrupted',error=traceback.format_exc())
                assert time.monotonic()-started>=1
            else:raise AssertionError('timeout not signalled')
            rc=proc.wait(timeout=8)
            assert not P('/proc',str(pid)).exists()
            log('driver_stopped',pid=pid,rc=rc)
        finally:b.close()
    b=test_browser(base)
    try:
        d=b.discover()
        candidates=d['items']
        assert candidates
        log('discovery',count=len(candidates),sites=collections.Counter(x['source'] for x in candidates),stats={k:v for k,v in d.items() if k!='items' and isinstance(v,(int,float))})
        if fault:(P(P('active').read_text().strip())/'timeout.ok').touch()
        with store.connect() as c:seen={r[0] for r in c.execute('select url from articles')}
        fresh=[x for x in candidates if x['link'] not in seen]
        assert fresh
        store.discover(fresh[:10],authoritative=False)
        job=store.next_job()
        assert job
        worker.wait_for_selenium_headroom('soak-article',max_wait=8)
        time.sleep(1)
        worker._prepare_claimed_job(b,job)
        get('/api/new-buffer-state')
        stop=threading.Event()
        threading.Thread(target=api.standby_release_pump,args=(stop,),daemon=True).start()
        try:
            for i in range(12):
                time.sleep(5)
                matches=[x for x in get('/api/ready-list')['items'] if x['link']==job['link']]
                if matches:
                    log('fresh',url=job['link'],site=job['source'],content=inspect_item(matches[0]))
                    return
            raise TimeoutError('not listed')
        finally:stop.set()
    finally:b.close()
stages=(browser,) if P('browser-only').exists() else (check300,feeds,browser)
P('browser-only').unlink(missing_ok=True)
for fn in stages:
    try:fn()
    except Exception as exc:
        deferred=isinstance(getattr(exc,'original',exc),worker.SeleniumDeferred)
        log('deferred' if deferred else 'error',stage=fn.__name__,error=traceback.format_exc())
log('end')
