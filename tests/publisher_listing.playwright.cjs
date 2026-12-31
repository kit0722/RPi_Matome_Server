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
  // The publisher may wrap the heading in a link, append social links or
  // omit the clock on the card. A date inside a reply is never a fallback.
  const cards=await page.evaluate(()=>{
    const title='冬休みの図書館で見つけた新しい本';
    const now=Date.parse('2026-12-31T16:00:00+09:00');
    const iso='2026-12-31T12:34:00+09:00',date='2026年12月31日',clock='12:34';
    const stamp=date+' '+clock;
    const run=(id,html)=>{
      const cfg=HIGH_UPDATE_FEEDS[id-1],base=publisherHome(cfg);
      return parsePublisherListing(html,cfg,base.href,now);
    };
    const visited=[],invalid=[];
    const sample=(id,render,path='archives/812345.html',metadata=null)=>{
      const root=publisherHome(HIGH_UPDATE_FEEDS[id-1]),url=new URL(path,root).href;
      const deco='<div class="comment-body"><time datetime="2026-12-31T15:59:00+09:00"></time></div>';
      const card=render(url,title),meta=metadata?.(url)||'';
      const items=run(id,deco+meta+card+card);
      visited.push([id,items.length,items[0]?.link===(id===3?root.origin+'/apple-812345':url),items[0]?.title===title,items[0]?.time]);
      const wrapper='<div class="ranking">'+card+'</div><nav>'+card+'</nav><div hidden>'+card+'</div>';
      invalid.push([id,run(id,meta+wrapper).length,run(id,meta+render(url,'【広告】'+title)).length,
        run(id,meta+render('https://outside.test/archives/812345.html',title)).length]);
      return {url,meta,card};
    };
    const anchor=(url,text)=>'<a href="'+url+'">'+text+'</a>';
    const compact=(u,t)=>'<article class="articleBottom"><h2 class="articleBottom-title">'+
      '<a class="articleBottom-title-link" href="'+u+'">'+t+'</a></h2>'+
      '<ul class="articleBottom-main-date"><li class="articleBottom-date">2026.12.31 12:34</li></ul></article>';
    const footer=(kind,u,t)=>'<div class="article-outer hentry"><div class="article-outer-2"><div class="article-outer-3">'+
      '<div class="article-header"><h2 class="article-title">'+anchor(u,t)+
      '<a class="twitter-share-button" href="https://example.test/share">共有</a></h2></div>'+
      '<div class="'+kind+'"><div class="article-footer"><ul class="article-post">'+
      '<li class="article-date-outer"><abbr class="updated" title="'+iso+'">'+date+'</abbr></li></ul></div></div></div></div></div>';
    const mania=sample(3,(u,t)=>'<li class="p-postList__item"><a class="p-postList__link" href="'+u+'">'+
      '<h2 class="p-postList__title">'+t+'</h2><div>概要と分類を含めない</div><div class="p-postList__meta">'+
      '<time class="c-postTimes__posted" datetime="2026-12-31">'+stamp+'</time></div></a></li>','apple-812345/');
    sample(9,compact);sample(36,compact);
    const vip=sample(10,(u,t)=>'<div class="article-wrapper"><div class="article2">'+
      anchor(u,'<time class="article-time" datetime="'+iso+'">'+date+'</time>')+
      anchor(u,'<h2 class="article-text">'+t+'</h2><div>続き</div>')+'</div></div>');
    sample(11,(u,t)=>'<div class="top_cnt5"><abbr title="'+iso+'"></abbr><h2>'+anchor(u,t)+'</h2></div>');
    sample(14,(u,t)=>footer('article-inner',u,t));
    sample(65,(u,t)=>footer('article-body entry-content',u,t));
    sample(17,(u,t)=>'<div class="section"><h1>'+anchor(u,t)+'</h1><ul class="info"><li class="info_time">'+stamp+'</li></ul></div>');
    sample(25,(u,t)=>'<div class="articles-body-innner"><div class="recent_article-r"><h2>'+anchor(u,t)+
      '</h2><div class="rparts"><div class="article-date">'+stamp+'</div></div></div></div>');
    sample(30,(u,t)=>'<div class="entry"><h2>'+anchor(u,t)+'</h2><ul class="postmeta"><li class="meta-time">'+date+'　12:34　｜</li></ul></div>');
    sample(37,(u,t)=>'<div class="article-outer"><div class="article-body"><div class="article-title-outer">'+
      '<h2 class="article-title">'+anchor(u,t)+'</h2><ol><li class="date"><abbr title="'+iso+'">'+date+'</abbr></li></ol></div></div></div>');
    sample(39,(u,t)=>'<div class="article_list_box"><div class="article_list_title"><h1>'+anchor(u,t)+
      '</h1><ul><li>'+date+'：12:34</li><li>2026/12/31 13:00</li></ul></div></div>');
    sample(56,(u,t)=>'<div class="entryList"><h2>'+anchor(u,t)+'</h2><ul class="entryHeader"><li class="entryDate">'+stamp+'</li></ul></div>');
    const dated=(u,t)=>'<div class="blogbody"><h3 class="title">'+anchor(u,t)+'</h3><div class="posted">'+
      '<a class="aposted" href="'+u+'">12:34</a><a class="aposted" href="'+u+'#comments">コメント(7)</a></div></div>';
    const group=sample(19,(u,t)=>'<h2 class="date">'+date+'</h2>'+dated(u,t));
    sample(27,(u,t)=>'<div class="datetop"></div><div class="fullbody"><div class="datebody"><div class="date">'+date+'</div></div>'+
      '<div class="blogbody"><div class="titlebody"><h2 class="title">'+anchor(u,t)+'</h2></div>'+
      '<div class="posted">'+anchor('archives/cat_1.html','話題')+' | │12:34│'+anchor(u+'#comments','123')+'</div></div></div>');
    const index=u=>"<script>if (ld_blog_vars) { ld_blog_vars.articles.push({ id : '812345', permalink : '"+u+
      "', title : '見出しは表示欄から取得', categories : [ { id:'1', name:'記事', permalink:'https://example.test/' } ], date : '2026-12-31 12:34:00' }); }</script>";
    sample(5,(u,t)=>'<article class="main_article_continue"><div class="main_article_title">'+
      anchor(u,'<h2>'+t+'</h2>')+'</div></article>','articles/812345.html',index);
    const legacy=sample(6,(u,t)=>'<div class="ently_outline"><h2 class="ently_title">'+anchor(u,t)+
      '</h2><div class="by"><time>2026/12/31 15:59:00</time></div></div>',undefined,index);
    sample(18,(u,t)=>'<div class="article"><div class="article-title">'+anchor(u,t)+'</div></div>',undefined,index);
    sample(21,(u,t)=>'<div class="recent_article"><div class="recent_article-r"><h2>'+anchor(u,t)+'</h2></div></div>',undefined,index);
    sample(64,(u,t)=>'<div class="article-outer hentry"><div class="article-header"><h2 class="article-title">'+anchor(u,t)+'</h2></div></div>',undefined,index);
    const blog=sample(46,(u,t)=>'<article class="entry"><h2 class="entry__title">'+anchor(u,t)+'</h2></article>',
      'article/812345.html',u=>'<!--<rdf:RDF xmlns:rdf="urn:test"><rdf:Description rdf:about="'+u+
        '" dc:identifier="'+u+'" dc:date="'+iso+'" /></rdf:RDF>-->');
    const split=run(19,group.card+dated('archives/812346.html',title).replace('12:34','23:45')+
      dated('archives/812347.html',title).replace('12:34','08:00'));
    const errors=[
      run(3,mania.card.replace('datetime="2026-12-31"','datetime="2026-12-29"')),
      run(10,vip.card.replace(vip.url,'archives/812346.html')),
      run(19,dated('archives/812347.html',title)),
      run(6,legacy.card),run(6,legacy.meta.replace("id : '812345'","id : '812346'")+legacy.card),
      run(6,legacy.meta+legacy.meta.replace('12:34','12:35')+legacy.card),
      run(6,legacy.meta.replace('12:34','25:59')+legacy.card),
      run(6,'<blockquote>'+legacy.meta+'</blockquote>'+legacy.card),
      run(6,legacy.meta.replace('ld_blog_vars.articles.push','other.articles.push')+legacy.card),
      run(46,blog.meta.replace(blog.url,'http://gossip1.net/article/812346.html')+blog.card)
    ];
    return {visited,invalid,errors:errors.map(a=>a.length),group:split.map(x=>x.time)};
  });
  assert.equal(new Set(cards.visited.map(v=>v[0])).size,21);
  for(const [id,...fields] of cards.visited)assert.deepEqual(fields,[1,true,true,'12:34'],'title and time '+id);
  console.log('PASS 21 publisher layouts with exact visible title and matching publication time');
  for(const [id,...fields] of cards.invalid)assert.deepEqual(fields,[0,0,0],'publisher boundaries '+id);
  console.log('PASS 21 publisher cards ignore paid titles, hidden cards, rankings and offsite links');
  assert.deepEqual(cards.errors,Array(10).fill(0));
  assert.deepEqual(cards.group,['12:34']);
  console.log('PASS reject ambiguous or unpaired metadata, reply timestamps and clock rollover');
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
