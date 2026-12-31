// Real elapsed time, real Image callbacks. Only synthetic, intercepted localhost traffic.
'use strict';
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const baseline = process.argv[2] === '--baseline';
assert.deepEqual(process.argv.slice(2), baseline ? ['--baseline'] : []);
const src = fs.readFileSync(path.join(__dirname, '../web/index.js'), 'utf8');
const start = src.indexOf('let activeThumbs = 0;');
const end = src.indexOf('let thumbMapLoadPending', start);
assert(start > 0 && end > start);
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2"/></svg>';
(async () => {
  const browser = await chromium.launch({headless:true, args:['--mute-audio']});
  try {
    const page = await browser.newPage({serviceWorkers:'block', viewport:{width:834, height:1194}});
    const errors = [], seen = new Map();
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'http://localhost') { errors.push('external'); return route.abort(); }
      if (url.pathname === '/trial') return route.fulfill({contentType:'text/html', body:'<!DOCTYPE html><body></body>'});
      const missing = url.pathname === '/api/thumb';
      const key = missing ? url.searchParams.get('article') : url.pathname;
      const times = seen.get(key) || [];
      times.push(performance.now());
      seen.set(key, times);
      const elapsed = times.at(-1) - times[0];
      if (['transport','/mapped-drop.svg','unavailable'].includes(key)) {
        if (elapsed >= 21000) return route.fulfill({contentType:'image/svg+xml', body:svg});
        if (key === 'unavailable') return route.fulfill({status:503, headers:{'Cache-Control':'no-store'},body:''});
        return route.abort('internetdisconnected');
      }
      if (missing && key === 'update') {
        await page.evaluate(() => document.getElementById('update').refreshThumb('/new.svg'));
      }
      if ((!missing && ['/new.svg', '/hit.svg'].includes(key)) || (key === 'returns' && elapsed >= 21000)) {
        return route.fulfill({contentType:'image/svg+xml', body:svg});
      }
      if (!/^absent-(?:[0-9]|1[0-9]|2[0-7])$/.test(key) && !['update','returns'].includes(key)) errors.push('unknown request');
      return route.fulfill({status:404, headers:{'Cache-Control':'no-store','Retry-After':'1'}, body:''});
    });
    await page.goto('http://localhost/trial');
    await page.addScriptTag({content:src.slice(start,end)});
    await page.evaluate(() => {
      for (const [i, link] of [...Array.from({length:28}, (_,i) => 'absent-'+i), 'hit','update','returns','transport','mapped-drop','unavailable'].entries()) {
        const box = makeThumb({link, thumb:link === 'hit' ? '/hit.svg' : link === 'mapped-drop' ? '/mapped-drop.svg' : ''}, i, 0);
        box.id = link;
        document.body.appendChild(box);
      }
    });
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('[id^=absent-] .noimg')).filter(p => p.textContent === '画像なし').length === 28 &&
      document.querySelectorAll('img.thumb').length === 6 &&
      activeThumbs === 0 && thumbQueue.length === 0, null, {timeout:85000});
    const count = () => Array.from(seen.values()).reduce((n,seq) => n+seq.length,0);
    const before = count();
    await page.waitForTimeout(2000);
    assert.equal(count(), before);
    assert.deepEqual(errors, []);
    assert.equal(seen.size, 35);
    for (const key of ['update','/hit.svg','/new.svg']) assert.equal(seen.get(key)?.length,1);
    const recovery = seen.get('returns');
    const latency = recovery.at(-1) - recovery[0] - 21000;
    assert(latency >= 0 && latency <= 9000);
    const service = {};
    for (const name of ['transport','/mapped-drop.svg','unavailable']) {
      const times = seen.get(name);
      const lag = times.at(-1) - times[0] - 21000;
      assert(lag >= 0 && lag <= 2500);
      assert(times.length >= 13 && times.length <= 15);
      service[name] = Math.round(lag);
    }
    console.log('timing transport and service restoration ms', JSON.stringify(service));
    assert(await page.evaluate(() =>
      ['hit','update','returns','transport','mapped-drop','unavailable'].every(id => document.getElementById(id).querySelector('img.thumb')?.naturalWidth === 2)));
    const absent = Array.from({length:28}, (_,i) => seen.get('absent-'+i));
    const attempts = absent.map(seq => seq.length);
    const spans = absent.map(seq => Math.round(seq.at(-1) - seq[0]));
    console.log('RESULT', JSON.stringify({baseline, total:attempts.reduce((a,b) => a+b,0), min:Math.min(...attempts),
      max:Math.max(...attempts), spanMs:[Math.min(...spans), Math.max(...spans)], availableAfter404Ms:Math.round(latency)}));
    assert(attempts.every(n => baseline ? n >= 35 && n <= 41 : n >= 9 && n <= 11));
    assert(spans.every(ms => ms >= 59500 && ms < 69000));
    console.log('PASS 28 permanent 404s, first-hit, in-flight map, 404 restored, transport and HTTP 503 recovery, queue idle');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
