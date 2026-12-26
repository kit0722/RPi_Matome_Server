// Exercise both filters on the actual pages. All requests terminate in this process.
'use strict';
const {chromium}=require('playwright');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');

const photo='<img data-keep="photo" alt="投稿写真" src="/prepared/assets/april.png">';
const normal='<a data-keep="source" href="/archives/main">投稿元</a>';
const reply='<p data-keep="reply" data-required-reply="1">文中の広告は記事です</p>';
const ad='<a data-drop href="https://ads.doubleclick.net/slot"><img alt="広告" src="/prepared/assets/promo.png"></a>';
const label='<span data-drop>スポンサーリンク</span>';
const banner='<img data-drop alt="広告" src="/prepared/assets/promo.png">';
const items={
  normal:reply+normal+photo,
  bare:label+photo,
  link:label+'<p>'+normal+'</p>'+photo,
  slot:label+'<div data-drop class="ads"><img src="/slot.png"></div>'+photo,
  mixed:label+ad+'<figure>'+photo+'</figure>'+reply,
  reply:label+'<div data-required-reply="1">'+photo+'</div>',
  required:label+'<div><img data-required-media="1" data-keep="hero" src="/article.png"></div>',
  adjacent:'<div>'+ad+photo+'</div>',
  outside:ad+photo,
  source:'<p>'+normal+ad+'</p>',
  embedded:'<p><span data-keep="text">本文</span>'+ad+'</p>',
  banner:'<div>'+banner+photo+'</div>',
  nested:'<div>'+ad+'<span data-keep="text">残す</span>'+photo+'</div>',
  onlyAd:label+ad,
  video:label+'<div class="prepared-video" data-keep="video"></div>',
  wrapped:'<div>'+label+photo+'</div>',
  labelMedia:'<div>PR'+photo+'</div>',
  notAd:'<div data-required-reply="1"><span data-keep="pr">PR</span>'+photo+'</div>',
  linkLabel:label+'<a data-keep="source" href="/post">'+photo+'</a>',
  unknown:'<p>PR</p><p><span data-keep="caption">写真の説明</span>'+photo+'</p>'+normal,
  header:label+'<p>2: 名無しさん</p>'+photo,
  poster:label+'<div data-keep="embed" class="youtube-inline-card"></div>',
  cards:label+'<div data-keep="repost" class="x-static-card"></div>',
  advert:label+'<div data-drop id="top-ad"><iframe title="advert"></iframe></div>'+reply,
  requiredAd:label+'<p data-required-reply="1" data-keep="pr">広告</p>'+photo,
  linkedSource:'<div>'+normal+'<span data-keep="caption">本文の一節</span>'+banner+'</div>',
  sponsoredReply:'<div data-required-reply="1"><span data-keep="kept">記事の写真</span>'+ad+photo+'</div>',
  asinReply:'<section data-required-reply="1"><a data-drop href="https://www.amazon.co.jp/o/ASIN/1234567890/example-22">'+banner+'</a>'+photo+'</section>',
  tagReply:'<div data-required-reply="1"><a data-drop href="https://www.amazon.co.jp/dp/1234567890?tag=test-22">'+banner+'</a>'+reply+'</div>',
  ordinaryProduct:'<div data-required-reply="1"><a data-keep="source" href="https://www.amazon.co.jp/dp/1234567890">投稿で言及した本</a>'+photo+'</div>',
  requiredProduct:'<div data-required-reply="1"><a href="https://www.amazon.co.jp/dp/1234567890?tag=test-22"><img data-keep="cover" data-required-media="1" src="/book.png"></a></div>',
  quoted:'<div data-keep="text">記事中の広告という言葉は残す</div>'+photo,
};
const web=path.resolve(__dirname,'../web');
const tiny=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+lpozAAAAASUVORK5CYII=','base64');

async function run(){
  const browser=await chromium.launch({headless:true,args:['--mute-audio']});
  try {
    const context=await browser.newContext({serviceWorkers:'block'});
    const faults=[];
    const foreign=[];
    await context.route('**/*',route=>{
      const u=new URL(route.request().url());
      if(u.origin!=='http://localhost'){foreign.push(u.hostname);return route.abort();}
      if(u.pathname==='/api/prepare-asset')return route.fulfill({json:{path:'/prepared/assets/thumb.png'}});
      if(u.pathname.endsWith('.png'))return route.fulfill({contentType:'image/png',body:tiny});
      if(/^\/[\w.-]+\.(?:html|js|css)$/.test(u.pathname)){
        const file=path.join(web,path.basename(u.pathname));
        if(fs.existsSync(file))return route.fulfill({path:file});
      }
      return route.fulfill({status:404,json:{error:'fixture'}});
    });
    const results=[];
    let snapshot,extract;
    for(const type of ['prepare','reader']){
      const page=await context.newPage();
      page.on('pageerror',e=>faults.push(e.name+' '+e.message.slice(0,120)));
      await page.goto('http://localhost/'+type+'.html?'+(type==='prepare'?'worker=1&':'')+'url=https%3A%2F%2Fexample.test%2F123');
      const cases=await page.evaluate(({items,type})=>{
        const clean=type==='prepare'?stripNonArticleChromeBeforePrepare:stripDisplayChrome;
        const tags=r=>Array.from(r.querySelectorAll('[data-keep]'),el=>el.dataset.keep);
        return Object.entries(items).map(([name,html])=>{
          const root=document.createElement('div');
          root.innerHTML=html;
          document.body.append(root);
          try{
            const wanted=tags(root);
            clean(root);
            const first=root.innerHTML;
            clean(root);
            const keep=tags(root);
            const drop=root.querySelectorAll('[data-drop]').length;
            const passed=root.isConnected&&!drop&&JSON.stringify(keep)===JSON.stringify(wanted)&&first===root.innerHTML;
            return {name,type,wanted,keep,drop,connected:root.isConnected,passed};
          }finally{root.remove();}
        });
      },{items,type});
      results.push(...cases);
      if(type==='prepare'){
        extract=await page.evaluate(({ad,label,reply,photo,banner})=>{
          const next='<p>15: 名無しさん ID:abc123 次の投稿</p>';
          const root=document.createElement('section');
          document.body.append(root);
          try{
            const base='https://example.test/123';
            root.innerHTML=label+ad+'<figure>'+photo+'</figure>'+reply+next;
            removeSponsoredInlineBlocks(root,base);
            removeAffiliateImageAds(root,base);
            const mixed=!!root.querySelector('[data-keep="photo"]')&&!!root.querySelector('[data-keep="reply"]')&&
              root.textContent.includes('次の投稿')&&!root.querySelector('[data-drop]');
            root.innerHTML='<p>'+photo+banner+'</p>'+next;
            removeStandalonePromoImages(root,base);
            const sibling=!!root.querySelector('[data-keep="photo"]')&&!root.querySelector('[data-drop]');
            const photos=['road.png','upload/photo.png','bread.webp','thread-1.png','download.jpg','april.png'];
            const names=[];
            for(const src of photos.concat('ad-poster.png','ad/banner.png')){
              root.innerHTML='<p><img data-source src="/assets/'+src+'"></p>'+next;
              removeStandalonePromoImages(root,base);
              if(root.querySelector('[data-source]'))names.push(src);
            }
            const disconnected=document.createElement('div');
            disconnected.innerHTML='<p>'+photo+banner+'</p>'+next;
            removeStandalonePromoImages(disconnected,base);
            return {mixed,sibling,filenames:JSON.stringify(names)===JSON.stringify(photos),
              detached:!!disconnected.querySelector('[data-keep="photo"]')&&!disconnected.querySelector('[data-drop]')};
          }finally{root.remove();}
        },{ad,label,photo,reply,banner});
        snapshot=await page.evaluate(async html=>{
          contentEl.innerHTML='<p>ニュースの本文です。短い返信の後の写真も保存します。</p>'+html;
          const item=await prepareSnapshot({title:'検査',date:'2026-12-26',finalUrl:'https://example.test/123'});
          const saved=document.createElement('div');
          saved.innerHTML=item.html;
          return {complete:item.complete,photos:saved.querySelectorAll('img[alt="投稿写真"]').length,
            promo:!!saved.querySelector('[data-drop]'),warnings:item.warnings.length,
            png:item.assets.includes('/prepared/assets/april.png'),ad:item.assets.some(f=>f.includes('promo'))};
        },items.mixed);
      }
      await page.close();
    }
    const failures=results.filter(r=>!r.passed);
    console.log(JSON.stringify({count:results.length,failures,snapshot,extract,foreign,faults}));
    assert.equal(results.length,2*Object.keys(items).length);
    assert.equal(failures.length,0,'lost media or advertisement survived');
    assert.deepEqual(snapshot,{complete:true,photos:1,promo:false,warnings:0,png:true,ad:false});
    assert.deepEqual(extract,{mixed:true,sibling:true,filenames:true,detached:true});
    assert.deepEqual(foreign,[]);
    assert.deepEqual(faults,[]);
    console.log('PASS '+results.length+' filter checks and one full prepared article');
  }finally{await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
