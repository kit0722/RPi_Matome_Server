// Local deterministic test of the production queue. All image responses are synthetic.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const baseline = process.argv[2] === '--baseline';
assert.deepEqual(process.argv.slice(2), baseline ? ['--baseline'] : []);
const src = fs.readFileSync(path.join(__dirname, '../web/index.js'), 'utf8');
const start = src.indexOf('let activeThumbs = 0;');
const end = src.indexOf('let thumbMapLoadPending', start);
assert(start > 0 && end > start);
const code = new vm.Script(src.slice(start, end) + '\nthis.inspectQueue = () => [activeThumbs, thumbQueue.length]; this.resetList = () => ++thumbGeneration; this.retire = () => retireListThumbnails(); this.resourcesHeld = () => pendingThumbnails.size;');
const allMiss = () => [0, false];
const mapped = '/assets/mapped.svg';
const noImage = '画像なし';
function harness(reply = allMiss, {observer = true, clock = t => t} = {}) {
  const tasks = new Map(), calls = [], intersections = [];
  let now = 0, sequence = 0, active = 0, peak = 0;
  const resources = new Map();
  function schedule(action, wait) {
    assert(Number.isFinite(wait) && wait >= 0);
    tasks.set(++sequence, {at: now + wait, action});
    return sequence;
  }
  function cancel(token) { tasks.delete(token); }
  class MockImage {
    get src() { return this.current; }
    set src(url) {
      this.current = url;
      if (!url) { this.abort?.(); return; }
      const call = {url, at: now};
      calls.push(call);
      active++;
      peak = Math.max(peak, active);
      const [latency, success, status = success ? 200 : 404] = reply(call, calls.length);
      const id = schedule(() => {
        this.abort = null;
        active--;
        if (status !== null) resources.set(url, {startTime:call.at, initiatorType:'img', responseStatus:status});
        if (success) this.onload?.(); else this.onerror?.();
      }, latency);
      this.abort = () => { cancel(id); active--; this.abort = null; };
    }
  }
  const window = {};
  if (observer) window.IntersectionObserver = class {
    constructor(cb, options) {
      assert.equal(options.rootMargin, '500px 0px');
      this.send = flag => cb([{isIntersecting:flag}]);
    }
    observe() { intersections.push(this); }
    disconnect() { this.closed = true; }
  };
  const context = vm.createContext({
    document:{createElement: () => ({
      appendChild(node) { this.child = node; },
      replaceChildren(node) { this.child = node; }
    })},
    window, IntersectionObserver:window.IntersectionObserver, Image:MockImage,
    Date:{now: () => 1700000000000 + clock(now)}, performance:{now: () => now, getEntriesByName:(url, type) => {
      assert.equal(type, 'resource');
      return resources.has(url) ? [resources.get(url)] : [];
    }},
    setTimeout:schedule, clearTimeout:cancel
  });
  code.runInContext(context);
  const add = (index = 0, thumb = '') => context.makeThumb({link:'https://example.test/' + index, thumb}, index, 0);
  async function until(time) {
    assert(time >= now);
    for (let n = 0; n < 20000; n++) {
      await new Promise(resolve => setImmediate(resolve));
      let first = 0, at = Infinity;
      for (const [id, task] of tasks) if (task.at < at) { first = id; at = task.at; }
      if (at > time) { now = time; return; }
      const task = tasks.get(first);
      tasks.delete(first);
      now = at;
      task.action();
    }
    assert.fail('timer loop');
  }
  const idle = () => {
    assert.equal(tasks.size, 0);
    assert.equal(active, 0);
    assert.deepEqual(Array.from(context.inspectQueue()), [0, 0]);
  };
  return {add, until, idle, calls, intersections, resources, perf:context.performance, peak: () => peak,
    retire:context.retire, held:context.resourcesHeld, stale:context.resetList, pause:context.pauseThumbsForArticle, window};
}
const old = Array.from({length:41}, (_, i) => 1500*i);
const bounded = [0, 1500, 3000, 6000, 12000, 20000, 28000, 36000, 44000, 52000, 60000];
const schedule = baseline ? old : bounded;
const tests = [];
function check(name, f) { tests.push([name, f]); }
check('unmapped misses through the full minute', async () => {
  const h = harness(), box = h.add();
  await h.until(120000);
  assert.deepEqual(h.calls.map(r => r.at), schedule);
  assert(h.calls.every(r => r.url === '/api/thumb?article=https%3A%2F%2Fexample.test%2F0'));
  assert.equal(box.child.textContent, noImage);
  h.idle();
});
check('mapped URL retains original retry timing', async () => {
  const h = harness(), box = h.add(0, mapped);
  await h.until(120000);
  assert.deepEqual(h.calls.map(r => r.at), old);
  assert(h.calls.every(r => r.url === mapped));
  assert.equal(box.child.textContent, noImage);
  h.idle();
});
check('first hit retains local and native paths', async () => {
  const h = harness(() => [1, true]);
  h.window.MatomePi = {assetUrl:x => '/native' + x, articleThumbUrl:() => '/native/thumb'};
  const boxes = [h.add(0, mapped), h.add(1)];
  await h.until(120000);
  assert.deepEqual(h.calls.map(r => r.url), ['/native'+mapped, '/native/thumb']);
  assert(boxes.every(b => b.child.className === 'thumb'));
  h.idle();
});
check('28 missing images have a six-request cap', async () => {
  const h = harness();
  const boxes = Array.from({length:28}, (_, i) => h.add(i));
  for (const io of h.intersections) io.send(true);
  await h.until(120000);
  assert.equal(h.calls.length, 28 * schedule.length);
  assert.equal(new Set(h.calls.map(r => r.url)).size, 28);
  assert.equal(h.peak(), 6);
  assert(boxes.every(b => b.child.textContent === noImage));
  h.idle();
  console.log('batch', h.calls.length, 'requests for 28 persistent misses');
});
check('404 becomes available early, late and at the boundary', async () => {
  for (const t of [1, 1500, 1501, 3000, 3040, 11000, 24000, 47000, 59999, 60000]) {
    const h = harness(r => [0, r.at >= t]), box = h.add();
    await h.until(120000);
    assert.equal(h.calls.at(-1).at, schedule.find(x => x >= t));
    assert(h.calls.at(-1).at - t <= 8000);
    assert.equal(box.child.className, 'thumb');
    h.idle();
  }
});
check('map arrival during backoff cancels pending retry', async () => {
  const h = harness(r => [0, r.url === mapped]), box = h.add();
  await h.until(13200);
  box.refreshThumb(mapped);
  await h.until(120000);
  assert.equal(h.calls.at(-1).at, 13200);
  assert.equal(h.calls.filter(r => r.url === mapped).length, 1);
  assert.equal(box.child.className, 'thumb');
  h.idle();
});
check('map arrival while request is outstanding', async () => {
  const h = harness(r => [100, r.url === mapped]), box = h.add();
  await h.until(50);
  box.refreshThumb(mapped);
  await h.until(120000);
  assert.deepEqual(h.calls.map(r => r.at), [0, baseline ? 1600 : 100]);
  assert.equal(box.child.className, 'thumb');
  h.idle();
});
check('valid map after expiry still displays', async () => {
  const h = harness(r => [0, r.url === mapped]), box = h.add();
  await h.until(80000);
  assert.equal(box.child.textContent, noImage);
  box.refreshThumb(mapped);
  await h.until(120000);
  assert.equal(box.child.className, 'thumb');
  assert.equal(h.calls.length, schedule.length + 1);
  h.idle();
});
check('stale queued and pending requests do not mutate new list', async () => {
  const h = harness(() => [40, true]);
  const boxes = Array.from({length:20}, (_, i) => h.add(i));
  h.stale();
  await h.until(120000);
  assert.equal(h.calls.length, 6);
  assert(boxes.every(b => b.child.textContent === '画像'));
  h.idle();
});
check('stale timer is ignored', async () => {
  const h = harness();
  h.add();
  await h.until(300);
  h.stale();
  await h.until(120000);
  assert.equal(h.calls.length, 1);
  h.idle();
});
check('below fold waits for observation and uses latest map', async () => {
  const h = harness(() => [1, true]), box = h.add(24);
  h.intersections[0].send(false);
  box.refreshThumb(mapped);
  await h.until(20000);
  assert.equal(h.calls.length, 0);
  h.intersections[0].send(true);
  assert(h.intersections[0].closed);
  await h.until(120000);
  assert.deepEqual(h.calls, [{at:20000, url:mapped}]);
  h.idle();
});
check('fallback without observer keeps initial delay', async () => {
  const h = harness(() => [1, true], {observer:false});
  h.add(80);
  await h.until(120000);
  assert.deepEqual(h.calls.map(r => r.at), [800]);
  h.idle();
});
check('article pause defers work', async () => {
  const h = harness(() => [0, true]);
  h.pause(2000);
  h.add();
  await h.until(1999);
  assert.equal(h.calls.length, 0);
  await h.until(3000);
  assert.equal(h.calls.length, 1);
  h.idle();
});
check('hung image times out and releases the slot', async () => {
  const h = harness(() => [9000, true]), box = h.add();
  await h.until(120000);
  assert(h.calls.length >= 4 && h.calls.length <= 8);
  assert.equal(h.peak(), 1);
  assert.equal(box.child.textContent, noImage);
  h.idle();
});
check('disconnected requests and 503 retain fast retries', async () => {
  for (const status of [0, 403, 429, 500, 503, 200, 410, null]) {
    const h = harness(() => [0, false, status]);
    h.add();
    await h.until(120000);
    assert.deepEqual(h.calls.map(r => r.at), old);
    h.idle();
  }
});
check('transport recovery after 21s does not wait for a backoff', async () => {
  for (const thumb of [mapped, '']) {
    const h = harness(r => [0, r.at >= 21000, r.at >= 21000 ? 200 : 0]);
    const box = h.add(0, thumb);
    await h.until(120000);
    assert.equal(h.calls.at(-1).at, 21000);
    assert.equal(box.child.className, 'thumb');
    h.idle();
  }
});
check('blocked or unsupported status inspection falls back safely', async () => {
  for (const timing of [undefined, () => {throw new Error('blocked')},
                         () => [{startTime: -800, initiatorType:'img',responseStatus:404}],
                         () => [{startTime: 1e8, initiatorType:'fetch',responseStatus:404}],
                         () => [{startTime: 1e8, initiatorType:'img'}]]) {
    const h = harness();
    h.perf.getEntriesByName = timing;
    h.add();
    await h.until(120000);
    assert.deepEqual(h.calls.map(r => r.at), old);
    h.idle();
  }
});
if (!baseline) {
  check('a complete list replacement releases all requests, queued work and observers', async () => {
    const h = harness(() => [60000, true]);
    const boxes = Array.from({length:100}, (_,i) => h.add(i));
    assert.equal(h.held(),100);
    await h.until(50);
    h.retire();
    await h.until(51);
    assert.equal(h.held(),0);
    assert.equal(h.calls.length,6);
    assert.equal(h.intersections.length,76);
    assert(h.intersections.every(x => x.closed));
    assert(boxes.every(b => b.child.textContent === '画像'));
    h.idle();
  });
  check('retiring a list also clears delayed work without an observer', async () => {
    const h = harness(allMiss, {observer:false});
    h.add(0); h.add(28);
    await h.until(65);
    h.retire();
    await h.until(66);
    assert.equal(h.held(),0);
    h.idle();
  });
  check('one queued request per row even during a burst of map changes', async () => {
    const h = harness(() => [10, true]);
    h.pause(80);
    const box = h.add();
    for (let i=1;i<=60;i++) box.refreshThumb('/new-'+i+'.jpg');
    await h.until(5000);
    assert.deepEqual(h.calls.map(r => r.url),['/new-60.jpg']);
    assert.equal(h.held(),0);
    h.idle();
  });
  check('a newer map supersedes an older in-flight success', async () => {
    const h = harness(() => [70, true]), box = h.add();
    await h.until(10);
    box.refreshThumb(mapped);
    await h.until(200);
    assert.equal(box.child.src,mapped);
    assert.equal(h.calls.length,2);
    assert.equal(h.held(),0);
    h.idle();
  });
  check('last 404 still bounded when resource buffer fills', async () => {
    const h = harness((r,n) => [0, false, n <= 3 ? 404 : null]);
    h.add();
    await h.until(120000);
    assert.deepEqual(h.calls.map(r => r.at), bounded);
    h.idle();
  });
  check('new connection error overrides earlier 404', async () => {
    const h = harness((r,n) => [0, n === 5, n <= 3 ? 404 : 0]);
    h.add();
    await h.until(120000);
    assert.deepEqual(h.calls.map(r => r.at), [0, 1500, 3000, 6000, 7500]);
    h.idle();
  });
  check('offline browser with no response still retries at the original interval', async () => {
    const h = harness(() => [0, false, 0]);
    h.window.navigator = {onLine:false};
    h.add();
    await h.until(120000);
    assert.deepEqual(h.calls.map(r => r.at), old);
    h.idle();
  });
  check('a local 404 remains authoritative even with no Internet', async () => {
    const h = harness();
    h.window.navigator = {onLine:false};
    h.add();
    await h.until(120000);
    assert.deepEqual(h.calls.map(r => r.at), bounded);
    h.idle();
  });
  check('backward wall-clock step cannot defeat retry cap', async () => {
    const h = harness(allMiss, {clock:t => -t}), box = h.add();
    await h.until(180000);
    assert.equal(h.calls.length, 11);
    assert.equal(box.child.textContent, noImage);
    h.idle();
  });
  check('late map at last in-flight miss cannot be lost', async () => {
    const h = harness(r => [100, r.url === mapped]), box = h.add();
    await h.until(60020);
    box.refreshThumb(mapped);
    await h.until(120000);
    assert.equal(h.calls.at(-1).url, mapped);
    assert.equal(box.child.className, 'thumb');
    h.idle();
  });
}
(async () => {
  assert.equal(tests.length, baseline ? 17 : 27);
  for (const [name, test] of tests) { await test(); console.log('PASS', name); }
  console.log('total', tests.length, baseline ? 'baseline' : 'candidate');
})().catch(error => { console.error(error); process.exitCode = 1; });
