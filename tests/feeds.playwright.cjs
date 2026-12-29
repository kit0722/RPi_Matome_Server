// Exercise the real worker in a browser with outbound requests blocked.
const {chromium}=require('playwright');
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path');
(async()=>{
 const browser=await chromium.launch({headless:true,args:['--mute-audio']});
 try{
  const page=await browser.newPage();
  await page.route('**/*',route=>{
   const u=new URL(route.request().url()),file=path.basename(u.pathname);
   if(u.origin!=='http://localhost')return route.abort();
   if(u.pathname==='/'+file && ['index.js','index.html','article_layout.js','web_shim.js','index.css'].includes(file))
     return route.fulfill({path:path.resolve(__dirname,'../web',file)});
   return route.abort();
  });
  await page.goto('http://localhost/index.html?worker=1');
  assert.equal(await page.evaluate(()=>typeof readerDisplayHeadline),'function');
  const sample=process.argv[2]?JSON.parse(fs.readFileSync(process.argv[2])):[];
  const result=await page.evaluate(sample=>{
   const url='https://example.test/feed';
   const xml='<?xml version="1.0"?><rss><channel><item><title>RSSテスト記事の最新情報</title><link>https://example.test/123</link><pubDate>Tue, 22 Dec 2020 01:00:00 GMT</pubDate></item></channel></rss>';
   const inputs=[xml,'\n'+xml,'\ufeff \r\n'+xml,'junk'+xml,xml.slice(0,-8),xml.replace('2020','2099')];
   const counts=inputs.map(x=>parseFeed(x,{name:'Example'},url).length);
   const live=sample.flatMap(([src,b64,mime])=>{
    const cfg=HIGH_UPDATE_FEEDS.find(f=>f.url===src);
    if(!cfg)return [];
    const bytes=Uint8Array.from(atob(b64),s=>s.charCodeAt(0));
    return [parseFeed(decodeBuffer(bytes.buffer,mime),cfg,src).length];
   });
   return {counts,files:live.length,parsed:live.filter(n=>n>0).length,items:live.reduce((a,b)=>a+b,0)};
  },sample);
  console.log(result);
  assert.deepEqual(result.counts,[1,1,1,0,0,0]);
  if(sample.length)assert(result.files>0&&result.files===result.parsed);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
