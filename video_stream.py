"""On-demand video relay. No persistent video cache; only short-lived resolved URL metadata."""
import html
import json
import mimetypes
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

_URLS={}
_WARMING={}
_WARM_FAIL={}
_LOCK=threading.RLock()
_WARM_GATE=threading.BoundedSemaphore(2)

def _prune_meta_cache(now=None):
    now=time.time() if now is None else now
    for cache,expiry in ((_URLS,lambda v:v[1]),(_WARM_FAIL,lambda v:v)):
        for key in [k for k,v in cache.items() if not v or expiry(v)<=now]:
            cache.pop(key,None)
        if len(cache)>1000:
            for key in sorted(cache,key=lambda k:expiry(cache[k]))[:len(cache)-800]:
                cache.pop(key,None)


def _movie_destination(raw):
    # Old prepared records can contain the HTML interstitial. Their lookup
    # keys must still work; deduplicate only after resolving known MP4 links.
    if not isinstance(raw,str):
        return raw
    match=re.fullmatch(r'https?://(?:jump5\.ch|jump\.5ch\.io)/\?'
                       r'(https://video\.twimg\.com/(?:ext_tw_video|amplify_video|tweet_video)/'
                       r'[^\s#?]+\.mp4(?:\?[^\s#]*)?)',raw,re.I)
    return match[1] if match else raw


def video_key(raw):
    try:
        u=urllib.parse.urlparse(_movie_destination(raw))
        if u.hostname=='video.twimg.com':
            m=re.match(r'^/(ext_tw_video|amplify_video|tweet_video)/([A-Za-z0-9_-]+)',u.path)
            if m:return 'twimg:'+m.group(1)+':'+m.group(2)
        return urllib.parse.urlunparse(u._replace(fragment=''))
    except Exception:return ''


def _http_url(raw):
    try:
        u=urllib.parse.urlparse(str(raw or '').strip())
        return str(raw).strip() if u.scheme in ('http','https') and u.hostname and u.username is None else ''
    except Exception:return ''


def _is_x(record):
    return bool(record.get('tweet_id')) or str(record.get('key') or '').startswith('twimg:')


def _candidate_urls(record,cached_url='',fresh_url=''):
    out=[]
    def add(raw):
        u=_movie_destination(_http_url(raw))
        if u and u not in out:out.append(u)
    # A successfully warmed/refreshed X URL is the best candidate.
    add(cached_url);add(fresh_url);add(record.get('url'))
    for u in record.get('urls') or []:add(u)
    return out


def request_remote(url,ua,range_header='',method='GET',referer='',timeout=12):
    if not _http_url(url):raise ValueError('動画URLがありません')
    headers={'User-Agent':ua,'Accept':'*/*','Accept-Encoding':'identity'}
    if range_header:headers['Range']=range_header
    host=(urllib.parse.urlparse(url).hostname or '').lower()
    if host in ('video.twimg.com','pbs.twimg.com'):
        headers['Referer']='https://x.com/'
    elif referer:headers['Referer']=referer
    return urllib.request.urlopen(urllib.request.Request(url,headers=headers,method=method),timeout=timeout)


def _timeout(deadline,maximum):
    if deadline is None:return maximum
    remaining=deadline-time.monotonic()
    if remaining<.1:raise TimeoutError('media startup deadline')
    return min(maximum,remaining)


def refresh_url(record,ua,deadline=None):
    """Resolve a fresh X/Twitter MP4 URL without downloading the video body."""
    candidates=[]
    tweet=record.get('tweet_id') or ''
    if re.fullmatch(r'\d+',tweet):
        query=urllib.parse.urlencode({'id':tweet,'lang':'ja','token':record.get('tweet_token') or ''})
        try:
            with request_remote('https://cdn.syndication.twimg.com/tweet-result?'+query,ua,timeout=_timeout(deadline,8)) as r:
                data=json.loads(r.read(2_000_000))
            def walk(obj):
                if isinstance(obj,dict):
                    bitrate=int(obj.get('bitrate') or 0) if str(obj.get('bitrate') or '0').isdigit() else 0
                    for k in ('url','src'):
                        value=obj.get(k)
                        if isinstance(value,str) and re.search(r'\.mp4(?:[?#]|$)',value,re.I):candidates.append((bitrate,value))
                    for value in obj.values():walk(value)
                elif isinstance(obj,list):
                    for value in obj:walk(value)
            walk(data)
        except urllib.error.HTTPError as exc:exc.close()
        except Exception:pass
    source=record.get('source_page') or ''
    if source and not any(video_key(u)==record.get('key') for _,u in candidates):
        try:
            with request_remote(source,ua,timeout=_timeout(deadline,8)) as r:
                text=html.unescape(r.read(4_000_000).decode('utf-8','replace')).replace('\\/','/').replace('\\u002F','/')
            for url in re.findall(r'https?://[^\s"<>\\]+?\.mp4(?:\?[^\s"<>\\]*)?',text):
                candidates.append((0,url.rstrip("'")))
        except urllib.error.HTTPError as exc:exc.close()
        except Exception:pass
    matching=[x for x in candidates if video_key(x[1])==record.get('key')]
    if not matching and tweet and not _http_url(record.get('url')) and len({video_key(u) for _,u in candidates})==1:
        matching=candidates
    return max(matching,key=lambda x:x[0])[1] if matching else ''


def _probe(url,record,ua,deadline=None):
    """A one-byte GET must return actual media bytes on the expected interval."""
    try:
        response,*_=_open_candidate(url,record,ua,None,'HEAD',timeout=_timeout(deadline,8))
        response.close()
        return True
    except urllib.error.HTTPError as exc:
        exc.close()
    except Exception:
        pass
    return False


def warm(handler,store,parsed,ua):
    """Best effort only. Never queue a viewer thread behind another preload."""
    q=urllib.parse.parse_qs(parsed.query)
    article_url=(q.get('article') or [''])[0];key=(q.get('key') or [''])[0]
    article=store.article(article_url)
    record=next((v for v in (article or {}).get('videos',[]) if v.get('key')==key),None)
    if not record:return handler._json({'ok':False,'error':'再生情報がありません'},404)
    cache_key=(article_url,key)
    status=None
    with _LOCK:
        _prune_meta_cache()
        if cache_key in _URLS:
            status={'ok':True,'warmed':True,'shared':False}
        elif cache_key in _WARM_FAIL:
            status={'ok':True,'warmed':False,'cooldown':True}
        elif cache_key in _WARMING:
            status={'ok':True,'warmed':False,'shared':True,'pending':True}
        elif not _WARM_GATE.acquire(blocking=False):
            status={'ok':True,'warmed':False,'busy':True}
        else:
            _WARMING[cache_key]=True
    if status is not None:
        return handler._json(status)
    chosen=''
    try:
        # A valid stored URL needs no page fetch or syndication request.
        # The reader cancels a preload at ten seconds. Share one budget
        # across all candidates instead of multiplying it by the URL count.
        deadline=time.monotonic()+9
        for candidate in _sources(record,'',ua,deadline):
            if time.monotonic()>=deadline:break
            if _probe(candidate,record,ua,deadline):
                chosen=candidate
                break
        with _LOCK:
            if chosen:
                _URLS.setdefault(cache_key,(chosen,time.time()+600))
            elif cache_key not in _URLS:
                _WARM_FAIL[cache_key]=time.time()+20
            if len(_URLS)>1000 or len(_WARM_FAIL)>1000:
                _prune_meta_cache()
    finally:
        with _LOCK:
            _WARMING.pop(cache_key,None)
            _WARM_GATE.release()
    return handler._json({'ok':True,'warmed':bool(chosen),'shared':False})


def _mime_for(response,url,kind='video'):
    mime=(response.headers.get('Content-Type') or '').split(';',1)[0].strip().lower()
    if mime.startswith(('video/','audio/')):return mime
    guess=(mimetypes.guess_type(urllib.parse.urlparse(url).path)[0] or '').lower()
    if guess.startswith(('video/','audio/')):return guess
    return 'audio/mpeg' if kind=='audio' else 'video/mp4'


class _Unsatisfied(ValueError):
    """The origin ignored a range outside the returned representation."""


def _range_header(raw):
    if not raw:return None
    m=re.fullmatch(r'bytes=([0-9]{0,20})-([0-9]{0,20})',raw.strip(),re.I)
    if not m or not any(m.groups()):raise ValueError('invalid range')
    start,end=(int(part) if part else None for part in m.groups())
    if (start is None and not end) or (None not in (start,end) and start>end):
        raise ValueError('invalid range')
    return start,end


def _interval(requested,total):
    start,end=requested
    if start is None:
        if total is None:raise ValueError('unknown suffix position')
        return max(0,total-end),total-1
    if total is not None:
        if start>=total:raise _Unsatisfied(total)
        end=min(end,total-1) if end is not None else total-1
    return start,end


def _layout(response,requested):
    """Check upstream headers before selecting a source or writing any client bytes."""
    headers=response.headers
    raw=headers.get('Content-Length')
    if raw is not None and not re.fullmatch(r'[0-9]{1,20}',raw.strip()):
        raise ValueError('invalid length')
    size=int(raw) if raw is not None else None
    mime=headers.get('Content-Type','').split(';',1)[0].strip().lower()
    if (size==0 or response.status not in (200,206)
            or headers.get('Content-Encoding','identity').strip().lower() not in ('','identity')
            or mime.startswith(('text/','image/','multipart/')) or mime.endswith(('json','xml'))):
        raise ValueError('not a playable response')
    part=headers.get('Content-Range','').strip()
    if response.status==206:
        m=re.fullmatch(r'bytes ([0-9]{1,20})-([0-9]{1,20})/([0-9]{1,20}|\*)',part,re.I)
        if not m:raise ValueError('missing or invalid content range')
        start,end=int(m[1]),int(m[2])
        total=None if m[3]=='*' else int(m[3])
        if (start>end or (total is not None and end>=total)
                or (size is not None and size!=end-start+1)):
            raise ValueError('inconsistent content range')
        if not requested:
            if start or total!=end+1:raise ValueError('unsolicited partial response')
            return 200,0,total,None,total
        first,last=_interval(requested,total)
        if start!=first or (last is not None and end>last) or (requested[0] is None and end!=last):
            raise ValueError('wrong content range')
        return 206,0,end-start+1,f'bytes {start}-{end}/{m[3]}',total
    if part:raise ValueError('unexpected content range')
    if not requested:return 200,0,size,None,size
    if size is None:
        if requested[0]!=0:raise ValueError('cannot seek without length')
        return 200,0,None,None,None
    start,end=_interval(requested,size)
    return 206,start,end-start+1,f'bytes {start}-{end}/{size}',size


def _open_candidate(url,record,ua,requested,method,timeout=None):
    # Never send HEAD to a CDN that may reject it. A one-byte GET reveals total size.
    head=method=='HEAD'
    if head:requested=(0,0)
    header='bytes=%s-%s'%tuple('' if p is None else p for p in requested) if requested else ''
    timeout=timeout or (10 if head else 15)
    deadline=time.monotonic()+timeout
    response=request_remote(url,ua,header,'GET',record.get('source_page',''),timeout=timeout)
    try:
        status,skip,length,part,total=_layout(response,requested)
        while skip:
            # Do not drain a very large range-ignoring server forever.
            if time.monotonic()>=deadline:raise TimeoutError('media seek deadline')
            chunk=response.read(min(skip,65536))
            if not chunk:raise ValueError('short video before requested position')
            skip-=len(chunk)
        # For short seeks verify the complete body. Bound startup buffering on long streams.
        count=min(length,8192) if length is not None else 8192
        if length is None:
            prefix=getattr(response,'read1',response.read)(count)
        else:
            prefix=response.read(count)
        if not prefix or (length is not None and len(prefix)!=count):
            raise ValueError('incomplete video prefix')
        if (not requested or requested[0]==0) and re.match(
                br'(?i)\s*(?:<!doctype\s+html|<html\b|<\?xml\b|<head\b|\{\s*")',prefix):
            raise ValueError('error document')
        if head:return response,200,total,None,b''
        return response,status,length,part,prefix
    except Exception:
        response.close()
        raise


def _send_416(handler,part=''):
    handler.send_response(416)
    if re.fullmatch(r'bytes \*/[0-9]{1,20}',part,re.I):handler.send_header('Content-Range',part)
    handler.send_header('Content-Length','0')
    handler.send_header('Cache-Control','no-store')
    handler.end_headers()


def _sources(record,cached_url,ua,deadline=None):
    candidates=_candidate_urls(record,cached_url=cached_url)
    yield from candidates
    if _is_x(record) and (deadline is None or time.monotonic()<deadline):
        fresh=refresh_url(record,ua,deadline)
        if fresh and fresh not in candidates:yield fresh


def _send_stream(handler,record,chosen,result):
    response,status,length,part,prefix=result
    with response:
        handler.send_response(status)
        handler.send_header('Content-Type',_mime_for(response,chosen,record.get('kind') or 'video'))
        handler.send_header('Cache-Control','no-store, no-cache, max-age=0')
        handler.send_header('Accept-Ranges','bytes')
        handler.send_header('X-Content-Type-Options','nosniff')
        handler.send_header('X-RPi-Video-Source','resolved' if handler.command=='HEAD' else 'relay')
        if length is not None:handler.send_header('Content-Length',str(length))
        if part:handler.send_header('Content-Range',part)
        handler.end_headers()
        if handler.command=='HEAD':return
        if length is None:handler.close_connection=True
        handler.wfile.write(prefix)
        remaining=None if length is None else length-len(prefix)
        while remaining is None or remaining>0:
            chunk=response.read(128*1024 if remaining is None else min(128*1024,remaining))
            if not chunk:
                if remaining:raise EOFError('truncated upstream stream')
                return
            handler.wfile.write(chunk)
            if remaining is not None:remaining-=len(chunk)


def relay(handler,store,parsed,ua):
    q=urllib.parse.parse_qs(parsed.query)
    article_url=(q.get('article') or [''])[0]
    key=(q.get('key') or [''])[0]
    article=store.article(article_url)
    record=next((v for v in (article or {}).get('videos',[]) if v.get('key')==key),None)
    if not record:return handler._json({'error':'再生情報がありません。一覧を更新してください'},404)
    try:
        requested=_range_header(handler.headers.get('Range',''))
    except ValueError:
        return _send_416(handler)

    cache_key=(article_url,key)
    with _LOCK:
        _prune_meta_cache()
        cached=_URLS.get(cache_key)
    unsatisfied=None
    # Limit setup and alternate lookups, never the duration of a healthy stream.
    deadline=time.monotonic()+15
    for candidate in _sources(record,cached[0] if cached else '',ua,deadline):
        if time.monotonic()>=deadline:break
        try:
            result=_open_candidate(candidate,record,ua,requested,handler.command,
                                   timeout=_timeout(deadline,10 if handler.command=='HEAD' else 15))
        except urllib.error.HTTPError as exc:
            if exc.code==416 and requested:
                unsatisfied=exc.headers.get('Content-Range','') if exc.headers else ''
            exc.close()
            if exc.code!=416 and cached and candidate==cached[0]:
                with _LOCK:
                    if _URLS.get(cache_key)==cached:_URLS.pop(cache_key,None)
            continue
        except _Unsatisfied as exc:
            unsatisfied='bytes */'+str(exc.args[0])
            continue
        except Exception:
            with _LOCK:
                if cached and candidate==cached[0] and _URLS.get(cache_key)==cached:
                    _URLS.pop(cache_key,None)
            continue
        stamp=(candidate,time.time()+300)
        with _LOCK:
            _URLS[cache_key]=stamp
            _WARM_FAIL.pop(cache_key,None)
            if len(_URLS)>1000:_prune_meta_cache()
        try:
            _send_stream(handler,record,candidate,result)
        except Exception:
            # A second HTTP reply would corrupt the player's existing response.
            handler.close_connection=True
            with _LOCK:
                if _URLS.get(cache_key)==stamp:_URLS.pop(cache_key,None)
        return
    if unsatisfied is not None:return _send_416(handler,unsatisfied)
    return handler._json({'error':'動画を取得できませんでした'},502)
