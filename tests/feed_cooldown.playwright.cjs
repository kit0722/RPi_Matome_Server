// Cross-check the worker JS stage with a fully isolated transport.
'use strict';
const {chromium}=require('playwright'),assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const browser=await chromium.launch({headless:true,args:['--mute-audio']});
 try{
  const page=await browser.newPage({serviceWorkers:'block'});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
   const u=new URL(route.request().url()),name=path.basename(u.pathname);
   if(u.origin!=='http://localhost'||!['index.html','index.js','web_shim.js','article_layout.js','index.css'].includes(name))return route.abort();
   return route.fulfill({path:path.resolve(__dirname,'../web',name)});
  });
  await page.goto('http://localhost/index.html?worker=1');
  const results=await page.evaluate(async()=>{
   const calls=[];
   const names=new Map(HIGH_UPDATE_FEEDS.map((f,i)=>[f.url,i+1]));
   const keep=fetchDecoded,oldCore=fetchFastCore;
   const mapping=[23,45,60];
   try{
    fetchFastCore=async()=>({ok:4,total:4,stale:0,items:[]});
    fetchDecoded=async url=>{
     calls.push(url);
     const n=names.get(url);
     if(!n)return {finalUrl:url,text:''};
     const address=new URL('archives/'+(500000+n)+'.html',publisherHome(HIGH_UPDATE_FEEDS[n-1]));
     const text='<rss><channel><item><title>今日の出来事をまとめました '+n+'</title><link>'+address.href+'</link><pubDate>'+new Date().toUTCString()+'</pubDate></item></channel></rss>';
     return {text,finalUrl:url};
    };
    const round=async(cursor,probe,paused)=>{
     calls.length=0;
     const d=await fetchFullFastSet(cursor,probe,paused);
     return {calls:calls.length,ok:d.feedOk,parsed:d.feedParsed,total:d.feedTotal,
       articles:new Set(d.items.map(i=>i.source)).size,
       skipped:d.publisherIssues.filter(i=>i.reason==='deferred').map(i=>[i.channel,i.source]),
       touched:mapping.filter(n=>calls.includes(HIGH_UPDATE_FEEDS[n-1].url))};
    };
    const s=await round(0,23,[...mapping,23,1,2,'45',false,-1,999]);
    const overlap=await round(22,60,[...mapping]);
    const after=await round(0,null,[]);
    const home=HIGH_UPDATE_FEEDS[22];
    const downgrade=publisherRoute(home,{text:'',finalUrl:home.url.replace('https:','http:')});
    return {s,overlap,after,downgrade};
   }finally{fetchDecoded=keep;fetchFastCore=oldCore}
  });
  assert.deepEqual(errors,[]);
  assert.deepEqual(results.s,{calls:66,ok:64,parsed:64,total:67,articles:64,
   skipped:[['rss',23],['rss',45],['rss',60]],touched:[]});
  assert.deepEqual(results.overlap,{...results.s,calls:65,skipped:[...results.s.skipped,['listing',23]]});
  assert.deepEqual(results.after,{calls:69,ok:67,parsed:67,total:67,articles:67,skipped:[],touched:[23,45,60]});
  assert.equal(results.downgrade,'redirect');
  console.log('PASS preserve 67 slots and 64 healthy results while deferring three failed publishers');
  console.log('PASS avoid overlapping listing retries and reject a downgrade, resume all registered feeds');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
