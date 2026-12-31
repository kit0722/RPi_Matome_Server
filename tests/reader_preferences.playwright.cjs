// Read the live application DOM. All data, including the video metadata, are local fixtures.
'use strict';
const {chromium,devices}=require('playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const ui=path.resolve(__dirname,fs.existsSync(path.join(__dirname,'../web'))?'../web':'../../RPiMatome/WebUI');
const url='https://example.test/archives/238.html';
const videos=Array.from({length:12},(_,n)=>{
 const id=String(20003000+n);
 return {key:'twimg:ext_tw_video:'+id,url:'https://video.twimg.com/ext_tw_video/'+id+'/vid/a.mp4',tweet_id:id};
});
const article={url,revision:'r1',complete:true,title:'表示検査',videos,
 html:'<p id="lead">表示検査のために用意した文章です。</p>'+
 '<div class="t_h" data-reader-head="1" data-reader-number="1">1: 名前</div>'+
 '<div class="t_b" data-reader-post="1">通常のレス<span id="reply-text">記事中の強調文も保持</span></div>'+
 '<section class="site-feedback-section"><div class="site-feedback-card" data-comment-number="1">'+
 '<div class="site-feedback-meta">1. 読者の声</div><div class="site-feedback-body">読者のコメント<span id="comment-text">コメント本文の続き</span></div></div></section>'+
 '<div class="youtube-inline-card" data-youtube-id="exampleABCD"><button type="button" class="youtube-inline-thumb">動画</button></div>'+
 '<p>この先に動画のある長い記事です。</p>'.repeat(105)+videos.map((v,n)=>
 '<p>掲載された動画の説明 '+n+'</p><div class="prepared-video" data-video-key="'+v.key+'">'+
 '<button type="button" class="prepared-video-play"><span>動画を再生</span></button></div>').join('')};
const broken=[],report=[];
async function check(browser,model){
 const page=await browser.newPage({...devices[model],serviceWorkers:'block'});
 const errors=[],warmed=[],external=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',route=>{
  const u=new URL(route.request().url());
  if(u.origin!=='http://localhost'){external.push(u.hostname);return route.abort()}
  if(u.pathname==='/api/ready-article')return route.fulfill({json:{ok:true,article}});
  if(u.pathname==='/api/video-warm')warmed.push(u.searchParams.get('key'));
  if(u.pathname.startsWith('/api/'))return route.fulfill({json:{ok:true}});
  const file=path.join(ui,path.basename(u.pathname));
  return fs.existsSync(file)&&fs.statSync(file).isFile()?route.fulfill({path:file}):route.abort();
 });
 page.setDefaultTimeout(5500);
 const ok=(condition,label)=>{if(!condition)broken.push([model,label]);else console.log('PASS',model,label)};
 try{
  await page.goto('http://localhost/reader.html?url='+encodeURIComponent(url)+'&rev=r1');
  await page.waitForFunction(()=>document.querySelector('#content')?.innerText.includes('読者のコメント'));
  await page.waitForTimeout(190);
  const samples=await page.evaluate(async()=>{
   const out=[];
   for(const [font,line]of [[16,1.6],[13,1.3],[23,1.9],[41,2.2],[16,1.6]]){
    applyReaderFont(font);applyReaderLine(line);
    await new Promise(resolve=>setTimeout(resolve,110));
    const parts=['#lead','[data-reader-post]','#reply-text','.site-feedback-body','#comment-text'];
    const styles=parts.map(query=>{
     const e=document.querySelector('#content '+query);
     if(!e||!e.getClientRects().length)return null;
     const s=getComputedStyle(e);return [parseFloat(s.fontSize),parseFloat(s.lineHeight)];
    });
    out.push({font,line,styles,width:document.documentElement.scrollWidth,viewport:innerWidth});
   }
   return out;
  });
  ok(samples.every(r=>r.styles.every(s=>s&&s[0]===r.font)),'article, reply and comment follow all five font settings');
  ok(samples.every(r=>r.styles.every(s=>s&&Math.abs(s[1]-r.font*r.line)<.02)),'all line heights including inline text follow the chosen setting');
  ok(samples.every(r=>r.width<=r.viewport+1),'no horizontal overflow through the largest setting');
  const cards=page.locator('#content .prepared-video[data-video-key]');
  ok(await cards.count()===videos.length,'keep every independent video');
  const initial=warmed.length;
  ok(!initial,'no offscreen video lookups at first paint');
  await cards.first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(280);
  ok(warmed.includes(videos[0].key)&&warmed.length<videos.length,'only nearby video metadata is requested');
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.waitForTimeout(130);
  await cards.first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(220);
  ok(warmed.length===new Set(warmed).size,'scrolling back does not repeat a warmed lookup');
  // Late refresh heuristics only apply to four publishers. Reading innerText
  // on every other page forces a synchronous layout of long, hidden replies.
  const layoutReads=await page.evaluate(()=>{
   const c=document.getElementById('content');
   const reads=[];
   let count=0;
   Object.defineProperty(c,'innerText',{configurable:true,get(){count++;return '1: 先頭\n2: 次のレス\n3: 長い記事\n'+'本文'.repeat(300);}});
   try{
    for(const name of ['example.test','news23vip.livedoor.blog','world-fusigi.net','blog.livedoor.jp/other','konoyubitomare.jp','blog.livedoor.jp/news23vip']){
     count=0;maybeFallbackThinPrepared({original_url:'https://'+name+'/archives/123.html'});reads.push(count);
    }
   }finally{delete c.innerText;}
   return reads;
  });
  ok(JSON.stringify(layoutReads)==='[0,1,1,0,1,1]','limit synchronous text layout to affected publishers');
  const mutedFrame=await page.evaluate(()=>{
   const card=document.querySelector('.youtube-inline-card');
   const proto=HTMLIFrameElement.prototype;
   const descriptor=Object.getOwnPropertyDescriptor(proto,'src');
   let target;
   // Capture the navigation before the browser could request anything.
   Object.defineProperty(proto,'src',{configurable:true,set(value){target=new URL(value);}});
   try{card.querySelector('button').click();}finally{Object.defineProperty(proto,'src',descriptor);}
   return target?.hostname==='www.youtube-nocookie.com'&&target.searchParams.get('mute')==='1'&&
    target.searchParams.get('autoplay')==='1'&&card.querySelector('a')?.href==='https://www.youtube.com/watch?v=exampleABCD';
  });
  ok(mutedFrame,'embedded player requests muted startup');
  // A locally stored SHA can occur in several posts. Only an adjacent, proven
  // duplicate of the same card may be suppressed. No image network is involved.
  const posterChecks=await page.evaluate(()=>{
   const source='/prepared/assets/'+'a'.repeat(64)+'.jpg';
   const other='/prepared/assets/'+'b'.repeat(64)+'.jpg';
   const photo=(extra='',url=source)=>'<img src="'+url+'" '+extra+'>';
   const card='<div class="youtube-inline-card" data-youtube-id="VfOZLQfDluU"><button class="youtube-inline-thumb">'+photo()+'</button></div>';
   const link='<a href="https://www.youtube.com/watch?v=VfOZLQfDluU">'+photo('alt="YouTube"')+'</a>';
   const clip='<div class="prepared-video" data-video-key="twimg:amplify_video:1234567890"><button class="prepared-video-play">'+photo()+'</button></div>';
   const media='<a href="https://jump5.ch/?https://video.twimg.com/amplify_video/1234567890/vid/1/1.mp4">'+photo()+'</a>';
   const x='<div class="x-static-card" data-x-static-url="https://x.com/i/status/1234567890">'+photo()+'</div>';
   const xphoto='<a href="https://pbs.twimg.com/media/Ey12345678.jpg">'+photo()+'</a>';
   const cases=[
    ['YT repeated standalone poster',card+'<br> '+photo(),1],
    ['YT link retained',link+card,1],
    ['X static photo with link',x+'<br>'+xphoto,1],
    ['MP4 thumbnail and source',media+clip,1],
    ['other reply',card+'</div><div data-reader-post="2">'+photo(),2],
    ['another YouTube link',link.replace('VfOZLQfDluU','N83XfugCd36')+card,2],
    ['other bytes',card+photo('',other),2],
    ['captioned image',card+photo('alt="記事の図表"'),2],
    ['animation',card+photo('data-prepared-gif="'+other+'.gif"'),2],
    ['separate text',card+'<br>本文の続き'+photo(),2],
    ['two independent movies',card+clip,2],
    ['untrusted destination',x+xphoto.replace('pbs.twimg.com','photos.example.test'),2],
    ['no repeated controls',card+photo()+'<br><span>次の動画</span>'+card,2]
   ];
   return cases.map(([name,markup,expected])=>{
    const t=document.createElement('template');
    t.innerHTML='<div data-reader-post="1">'+markup+'</div>';
    const block=t.content;
    const navigation=()=>JSON.stringify([...block.querySelectorAll('a')].map(x=>x.getAttribute('href')));
    const before=navigation(),buttons=block.querySelectorAll('button').length;
    dedupePreparedMediaDisplay(block);
    const once=t.innerHTML;
    dedupePreparedMediaDisplay(block);
    return [block.querySelectorAll('img').length===expected&&before===navigation()&&buttons===block.querySelectorAll('button').length&&t.innerHTML===once,name];
   });
  });
  for(const [value,label] of posterChecks)ok(value,label);
  // Exercise error timing without requesting or playing any real media.
  const retryRun=await page.evaluate(()=>{
   const el=document.querySelector('.prepared-video[data-video-key]');
   const deadlines=new Map(),calls=[],checks=[];
   const originalSet=window.setTimeout,originalClear=window.clearTimeout;
   let sequence=-1;
   window.setTimeout=(cb,delay,...a)=>{
    if(delay===8000||delay===20000){
     const id=sequence--;deadlines.set(id,()=>{deadlines.delete(id);cb(...a);});return id;
    }
    return originalSet(cb,delay,...a);
   };
   window.clearTimeout=id=>deadlines.delete(id)||originalClear(id);
   const proto=HTMLMediaElement.prototype;
   Object.defineProperties(proto,{
    src:{configurable:true,get(){return this.testSource||'';},set(v){this.testSource=v;this.setAttribute('data-test-src',v);}},
    load:{configurable:true,value(){}},
    play:{configurable:true,value(){calls.push(this.src);return Promise.resolve();}},
    pause:{configurable:true,value(){this.didPause=true;}},
    currentTime:{configurable:true,get(){return this.testTime||0;}}
   });
   const visibleRetry=()=>!el.querySelector('.prepared-video-retry').hidden&&el.querySelector('.prepared-video-loading').hidden;
   const expire=()=>deadlines.values().next().value?.();
   const event=(target,name)=>target.dispatchEvent(new Event(name));
   el.querySelector('button').click();
   const v=el.querySelector('video');
   const deadline=deadlines.keys().next().value;
   for(let n=0;n<10;n++){event(v,'stalled');event(v,'playing');event(v,'canplay');}
   checks.push([v.muted&&v.defaultMuted&&calls.length===1,'muted single initial attempt']);
   checks.push([deadline&&deadlines.size===1&&deadlines.has(deadline),'repeated stalls and metadata do not extend or clear initial deadline']);
   expire();
   checks.push([calls.length===2&&calls[0]!==calls[1]&&deadlines.size===1,'stall falls back once to a distinct source']);
   Object.defineProperty(document,'hidden',{value:true,configurable:true});
   event(document,'visibilitychange');expire();
   checks.push([visibleRetry()&&v.didPause&&!deadlines.size,'interrupted startup releases the player and exposes retry']);
   delete document.hidden;event(document,'visibilitychange');event(v,'error');
   checks.push([calls.length===2,'returning to article never autoplays a failed or interrupted source']);
   el.querySelector('.prepared-video-retry').click();
   const next=el.querySelector('video');
   checks.push([next!==v&&calls.length===3&&next.muted&&deadlines.size===1,'explicit retry is a single fresh attempt']);
   next.testTime=.17;event(next,'timeupdate');
   checks.push([!deadlines.size&&el.querySelector('.prepared-video-loading').hidden&&el.querySelector('.prepared-video-retry').hidden,'first decoded progress dismisses both notices']);
   const second=document.querySelectorAll('.prepared-video[data-video-key]')[1];
   second.querySelector('button').click();
   const other=second.querySelector('video');
   event(window,'pagehide');expire();event(other,'error');
   checks.push([calls.length===4&&other.didPause&&next.didPause&&!deadlines.size&&second.querySelector('.prepared-video-loading').hidden,'page exit cancels pending fallback and pauses active player']);
   window.setTimeout=originalSet;window.clearTimeout=originalClear;
   return checks;
  });
  for(const [value,label] of retryRun)ok(value,label);
  ok(!errors.length&&!external.length,'no script errors or external requests');
  report.push({model,samples,initial,warmed:warmed.length,errors,external});
 }finally{await page.close();}
}
(async()=>{
 const browser=await chromium.launch({headless:true,args:['--mute-audio']});
 try{for(const model of ['iPhone 13','iPad Pro 11'])await check(browser,model);}
 finally{await browser.close();}
 console.log('MEASURE',JSON.stringify(report));
 assert.deepEqual(broken,[]);assert.equal(report.length,2);
})().catch(e=>{console.error(e);process.exitCode=1});
