"""Time real standby publications in an isolated server and database."""
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import threading
import time
import urllib.request

def main():
    with tempfile.TemporaryDirectory(prefix='matome-cadence-') as d:
        path = Path(d)
        for name in ('server.py', 'ready_store.py', 'video_stream.py'):
            shutil.copy(Path(__file__).resolve().parents[1] / name, path / name)
        (path/'config.json').write_text('{"standby_articles":2000}')
        os.environ['MATOME_CACHE_DIR'] = str(path/'cache')
        sys.path.insert(0, str(path))
        import server
        store = server.READY
        with store.connect() as conn:
            conn.execute("INSERT OR REPLACE INTO status VALUES ('new_buffer_cutoff','1499')")
            for i in range(1000, 1505):
                url = 'https://example.test/' + str(i)
                name = str(i)+'.json'
                (store.bodies/name).write_text(json.dumps(dict(url=url, title='test', html='<p>test</p>', complete=True)))
                conn.execute("""INSERT INTO articles
                    (url,title,item,source_time,ready_time,state,body_file,schema_version,release_time)
                    VALUES (?,?,?,?,?,'ready',?,33,?)""",
                    (url, 'test', json.dumps({'link': url}), i, i, name, i if i < 1500 else 0))
        class QuietHandler(server.Handler):
            def log_message(self, *args):
                pass
        service = server.ThreadingHTTPServer(('127.0.0.1', 0), QuietHandler)
        http = threading.Thread(target=service.serve_forever, daemon=True)
        def api(endpoint, prefetch=False):
            request = urllib.request.Request('http://127.0.0.1:%s/api/%s' % (service.server_port, endpoint))
            if prefetch:
                request.add_header('X-Matome-Purpose','prefetch')
            with urllib.request.urlopen(request, timeout=3) as r:
                return json.load(r)
        stop = threading.Event()
        pump = threading.Thread(target=server.standby_release_pump, args=(stop,), daemon=True)
        http.start()
        pump.start()
        try:
            assert len(api('ready-list',prefetch=True)['items'])==500
            time.sleep(5.25)
            assert api('standby-settings')['new_buffer'] == 0, 'inactive must not drain stock'
            assert not api('standby-settings')['viewer_active']
            assert api('new-buffer-state')['standby_ready'] == 5
            start = time.monotonic()
            previous = 0
            events = []
            while time.monotonic() - start < 24:
                state = api('new-buffer-state')
                count = state['new_buffer']
                if count != previous:
                    t = time.monotonic() - start
                    assert state['standby_ready'] + count == 5
                    rows = api('ready-list')['items']
                    assert len(rows) == len(set(row['link'] for row in rows)) == count + 500
                    assert all(row['ready'] for row in rows)
                    events.append([round(t,3),count-previous,count])
                    print('publication',events[-1],flush=True)
                    previous = count
                if count == 5:
                    break
                time.sleep(.05)
            assert [row[1] for row in events] == [2,2,1],events
            intervals = [round(b[0]-a[0],3) for a,b in zip(events,events[1:])]
            assert all(4.85 <= t < 5.65 for t in intervals),intervals
            time.sleep(5.2)
            assert api('new-buffer-state')['new_buffer'] == 5
            print('PASS',json.dumps(dict(events=events,intervals=intervals,idle=0,empty=0)))
        finally:
            stop.set()
            pump.join(timeout=4)
            service.shutdown()
            service.server_close()
            server.MAINTENANCE.shutdown(wait=True)
            server.REFRESH.shutdown(wait=True)
            http.join(timeout=4)
            assert not pump.is_alive() and not http.is_alive()

if __name__ == '__main__':
    main()
