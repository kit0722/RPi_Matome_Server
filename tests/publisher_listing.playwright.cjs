// Real site parsers and scheduler with deterministic, entirely local HTML.
'use strict';
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const browser=await chromium.launch({headless:true,args:['--mute-audio']});
 try{
  const page=await browser.newPage({serviceWorkers:'block'});
  let external=0,failures=0;
  page.on('pageerror',()=>failures++);
  await page.route('**/*',async route=>{
   const u=new URL(route.request().url()),file=path.basename(u.pathname);
   if(u.origin!=='http://localhost'){external++;return route.abort()}
   if(u.pathname==='/'+file && ['index.js','index.html','article_layout.js','web_shim.js','index.css'].includes(file))
     return route.fulfill({path:path.resolve(__dirname,'../web',file)});
   return route.fulfill({json:{ok:true,items:[],urls:[]}});
  });
  await page.goto('http://localhost/index.html?worker=1');
  assert.equal(await page.evaluate(()=>typeof readerDisplayHeadline),'function');
  for(const host of ['itaishinja.com','ayacnews2nd.com','konoyubitomare.jp','honwaka2ch.livedoor.biz','lifehack2ch.livedoor.biz']){
    const capture=await page.evaluate(host=>{
      const cfg=HIGH_UPDATE_FEEDS.find(s=>new URL(s.url).hostname===host);
      const timestamp=Date.now(),links=['/archives/198765.html','/archives/cat_711.html','/comments/198765/','/feed','/page/2'];
      const rows=links.map(path=>({link:'http://'+host+path,source:cfg.name,timestamp}));
      return [cfg.url,publisherHome(cfg).protocol,eligibleFeedArticles(rows,timestamp).map(r=>new URL(r.link).pathname)];
    },host);
    assert.deepEqual(capture,['https://'+host+'/index.rdf','https:',['/archives/198765.html']]);
  }
  assert.deepEqual(await page.evaluate(()=>{
    const cfg=HIGH_UPDATE_FEEDS.find(s=>s.url==='https://2logch.com/feed'),timestamp=Date.now();
    const rows=['【写真】図書館の春','新刊%2Findex','タグ%5C続き','分類%ZZ','記事%252F別'].map(slug=>({
      link:new URL('/articles/'+slug+'.html',cfg.url).href,source:cfg.name,timestamp
    }));
    return eligibleFeedArticles(rows,timestamp).map(r=>decodeURIComponent(new URL(r.link).pathname));
  }),['/articles/【写真】図書館の春.html']);
  const controls=await page.evaluate(()=>{
   const root='https://itainews.com/';
   const lookup=url=>HIGH_UPDATE_FEEDS.find(c=>c.url.startsWith(url));
   const cfg=lookup(root),cfg2=lookup('https://lifehack2ch.livedoor.biz/');
   const now=Date.parse('2026-12-29T12:00:00+09:00');
   const title='駅前図書館の利用者から届いた感想';
   const item=(n,date,clock,label=title,url)=>'<div class="hentry"><div class="datebody">'+
    (date?'<abbr class="updated" title="'+date+'"></abbr>':'')+'</div>'+
    '<h3 class="entry-title"><a href="'+(url||'/archives/'+n+'.html')+'">'+label+'</a></h3>'+
    '<div class="entry-content"><time datetime="2026-12-29T11:59:00+09:00"></time><img src="https://external.test/pixel"></div>'+
    '<div class="posted vcard author"> example at '+clock+'｜Comments(2)</div></div>';
   const dat='2026-12-29T10:07:39+09:00';
   const h=item(1,dat,'10:07')+item(2,'','09:06')+item(3,'','23:56')+item(4,'','20:00')+
      item(5,'2026-12-28T23:15:00+09:00','23:15')+item(6,'','21:01');
   const good=parsePublisherListing(h,cfg,root,now);
   const other='<div class="blogbody2"><div class="entrylistbody">2026年12月29日 11:36'+
     '<div class="titlebody2"><h2><a href="/archives/42.html">'+title+'</a></h2></div><div class="posted3">カテゴリ</div></div></div>';
   const result=parsePublisherListing(other,cfg2,publisherHome(cfg2),now);
   const ads=['【ＰＲ】','［PR］','PR：','広告:','【提供】','【タイアップ】'].map((k,i)=>item(i+10,dat,'10:07',k+title)).join('');
   const fake=['https://other.test/archives/10.html','https://user@itainews.com/archives/20.html',
      '/archives/cat_124.html','/archives/2026-12.html','javascript:void(0)','/feed','/archives/18000.html/comments'].map(
         (url,i)=>item(i+30,dat,'10:07',title,url)).join('');
   const invalid=ads+fake+'<nav>'+item(50,dat,'10:07')+'</nav><div class="sponsored">'+item(51,dat,'10:07')+'</div>'+
      item(60,'2026-12-20T10:07:39+09:00','10:07')+item(61,'2026-12-29T14:07:00+09:00','14:07');
   const bad=parsePublisherListing(invalid,cfg,root,now);
   const xml='<rss><channel>'+['PR:特別ご招待のお知らせ',title,'PR担当者が紹介した図書館の蔵書'].map((t,i)=>
      '<item><title>'+t+'</title><link>'+root+'archives/'+(i+1)+'.html</link><pubDate>Wed, 22 Jul 2020 01:02:03 GMT</pubDate></item>').join('')+'</channel></rss>';
   return {items:good.map(i=>[i.link.slice(root.length),i.time,i.listing]),next:result.map(r=>r.time),
    dates:['2026-02-29 14:00','2026/11/31 11:05','2026-12-29','2026-12-29 24:30','2026年12月29日 14:71'].map(v=>Number.isNaN(listingTime(v))),
    bad:bad.length,duplicate:parsePublisherListing(item(1,dat,'10:07')+item(1,dat,'10:07'),cfg,root,now).length,
    feed:parseFeed(xml,cfg,root+'index.rdf').length};
  });
  assert.deepEqual(controls.items,[['archives/1.html','10:07',true],['archives/2.html','09:06',true],
     ['archives/5.html','23:15',true],['archives/6.html','21:01',true]]);
  assert.deepEqual(controls.next,['11:36']);
  assert.deepEqual(controls.dates,Array(5).fill(true));
  assert.deepEqual([controls.bad,controls.duplicate,controls.feed],[0,1,2]);
  console.log('PASS listing article dates, day boundary, duplicate URLs, ad and invalid date exclusions');
  const coverage=await page.evaluate(()=>{
    const now=Date.UTC(2026,11,29);
    const feed=HIGH_UPDATE_FEEDS.find(f=>new URL(f.url).pathname==='/kinisoku/index.rdf');
    const host=new URL(feed.url).origin;
    const articles=[
      ['/kinisoku/archives/100.html',now],
      ['/kinisoku/archives/101.html',now-30*86400000],
      ['/kinisoku/archives/102.html',now-30*86400000-1],
      ['/kinisoku/archives/103.html',now+21*60000],
      ['/kinisoku/archives/104.html',null],['/other/archives/100.html',now],
      ['/kinisoku/../other/archives/100.html',now],['/kinisoku/index.rdf',now],
      ['/kinisoku/',now],['/kinisoku/archives/cat_124.html',now],
      ['/kinisoku/archives/100.html/comments',now],['/kinisoku/misc/info.html',now],
      ['https://other.test/kinisoku/archives/1.html',now],
      ['https://blog.livedoor.jp:8010/kinisoku/archives/1.html',now],
      ['https://test@blog.livedoor.jp/kinisoku/archives/1.html',now]
    ].map(([url,timestamp])=>({source:feed.name,link:new URL(url,host).href,timestamp}));
    return eligibleFeedArticles(articles,now).map(r=>new URL(r.link).pathname);
  });
  assert.deepEqual(coverage,['/kinisoku/archives/100.html','/kinisoku/archives/101.html']);
  console.log('PASS feed boundaries, host and blog isolation, stale and future dates');
  const cycle=await page.evaluate(async()=>{
    // Exercise the actual task scheduler. These stubs consume no request slots outside the fixture.
    let requested=[],inFlight=0,busy=0,peak=0;
    fetchDecoded=async url=>{
      inFlight++;peak=Math.max(peak,inFlight);
      await Promise.resolve();inFlight--;
      return {text:'test',finalUrl:url,stale:false};
    };
    parseFeed=(xml,cfg)=>[{link:cfg.url,title:cfg.name,timestamp:Date.now()}];
    parsePublisherListing=(html,cfg)=>{requested.push(cfg.name);return [{link:cfg.url,title:cfg.name,timestamp:Date.now()}]};
    const normal=await fetchHighUpdateFeeds(),count=HIGH_UPDATE_FEEDS.length;
    const noCursor=requested.length;
    for(let n=0;n<count;n+=2){
      const r=await fetchHighUpdateFeeds(n);
      if(r.ok!==count||r.listing.ok!==2||r.listing.total!==2)busy++;
    }
    return {normal:normal.ok,count,noCursor,busy,order:requested.every((k,i)=>k===HIGH_UPDATE_FEEDS[i%count].name),
      sites:new Set(requested).size,peak,limit:FEED_CONCURRENCY};
  });
  assert.equal(cycle.count,67);assert.equal(cycle.sites,67);assert.equal(cycle.normal,67);
  assert.equal(cycle.noCursor+cycle.busy,0);assert.equal(cycle.order,true);
  assert.ok(cycle.peak>0 && cycle.peak<=cycle.limit && cycle.limit<=4);
  assert.equal(external+failures,0);
  console.log('PASS listing rotation 67 sources, two per cycle, unchanged feed concurrency');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
