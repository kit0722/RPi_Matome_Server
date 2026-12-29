// Run the real fetch, proxy, decode, parse and merge code against fixed responses.
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const browser=await chromium.launch({headless:true,args:['--mute-audio']});
 try{
  const page=await browser.newPage();
  let mode='STALE',requests=0;
  await page.route('**/*',async route=>{
   const u=new URL(route.request().url()),file=path.basename(u.pathname);
   if(u.origin!=='http://localhost')return route.abort();
   if(u.pathname==='/'+file && ['index.js','index.html','article_layout.js','web_shim.js','index.css'].includes(file))
     return route.fulfill({path:path.resolve(__dirname,'../web',file)});
   if(u.pathname!=='/api/proxy')return route.abort();
   requests++;
   const url=u.searchParams.get('url');
   if(['upstream HTTP 404','ssl handshake','read timed out'].includes(mode))
     return route.fulfill({status:502,json:{error:mode}});
   if(mode==='PARK')return route.fulfill({body:'<title>Redirecting...</title><script src="//router.parklogic.com/landing"></script>'});

   const body='<?xml version="1.0"?><rss><channel><item><title>RSSテスト記事の最新情報</title><link>https://example.test/123</link><pubDate>Tue, 22 Dec 2020 01:00:00 GMT</pubDate></item></channel></rss>';
   return route.fulfill({status:mode==='ERROR'?502:200,body:mode==='EMPTY'?'':body,
      headers:{'Content-Type':'application/xml','X-Upstream-URL':url,'X-RPi-Cache':mode}});
  });
  await page.goto('http://localhost/index.html?worker=1');
  assert.equal(await page.evaluate(()=>typeof readerDisplayHeadline),'function');
  await page.evaluate(()=>HIGH_UPDATE_FEEDS.splice(1));
  const results={};
  for(mode of ['STALE','STALE-HIT','MISS','HIT','EMPTY','ERROR']){
   results[mode]=await page.evaluate(async()=>{
    const f=await fetchHighUpdateFeeds();
    return [f.ok,f.stale,f.total,f.items.length];
   });
  }
  mode='EMPTY';
  const core=await page.evaluate(async()=>{const c=await fetchFastCore();return [c.ok,c.total,c.items.length]});
  console.log(JSON.stringify({results,core,requests}));
  assert.equal(requests,10);
  for(const k of ['STALE','STALE-HIT'])assert.deepEqual(results[k],[0,1,1,1]);
  for(const k of ['MISS','HIT'])assert.deepEqual(results[k],[1,0,1,1]);
  for(const k of ['EMPTY','ERROR'])assert.deepEqual(results[k],[0,0,1,0]);
  assert.deepEqual(core,[0,4,0]);
  console.log('PASS cached fallback remains usable without claiming fresh discovery');
  const codes=[];
  for(mode of ['upstream HTTP 404','ssl handshake','read timed out','EMPTY','PARK','STALE']){
   const detail=await page.evaluate(async()=>{
    const f=await fetchHighUpdateFeeds(0);
    return [f.ok,f.listing.ok,f.issues.map(x=>[x.source,x.channel,x.reason])];
   });
   assert.deepEqual(detail.slice(0,2),[0,0]);
   assert.deepEqual(detail[2].map(x=>x.slice(0,2)),[[1,'rss'],[1,'listing']]);
   codes.push(detail[2][0][2]);
  }
  assert.deepEqual(codes,['upstream_404','tls','timeout','empty','parked','stale']);
  mode='HIT';
  assert.deepEqual(await page.evaluate(async()=>{
   const data=await fetchFullFastSet();
   const cfg={url:'https://blog.livedoor.jp/rbkyn844/index.rdf'};
   const route=finalUrl=>publisherRoute(cfg,{text:'',finalUrl});
   return [data.feedParsed,data.feedOk,data.publisherIssues[0].reason,route('https://blog.livedoor.jp/rbkyn844/'),
      route('https://blog.livedoor.jp/another/'),route('https://news.example.org/')];
  }),[1,0,'no_articles','','redirect','redirect']);
  assert.equal(requests,27);
  console.log('PASS separate RSS and listing failures, foreign redirects, parked domains and expired feeds');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
