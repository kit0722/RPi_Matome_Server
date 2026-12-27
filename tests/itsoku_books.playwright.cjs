// Synthetic book lists and unrelated ad cards. No article data or network access.
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');
const display=require('./quote_viewer.cjs');
const web=path.resolve(__dirname,'../web');
const source='https://itsoku.org/archives/12345678.html';
const title='Kindleのセールで読める作品一覧、対象の本が一冊100円';
const marker=i=>'検査書名・第'+String(i+1).padStart(2,'0')+'番';
const intro='Kindleのセールが始まりました。<br>本の選び方をまとめます。<br>今回は旅と料理、それから暮らしの読み物を取り上げます。<br>初めての人にもわかるようにシリーズ順に並べています。<br>対象となる作品と期間は案内をご確認ください。<br>';
function card(i){
  const code='B'+String(i+1).padStart(9,'0');
  const href='https://www.amazon.co.jp/'+(i%2?'sample/':'')+'dp/'+code+'/?tag=demo-22';
  return '<div class="amazon"><div><a href="'+href+'"><img src="https://m.media-amazon.com/images/I/ad'+i+'.jpg"></a></div>'+
    '<div class="itemTitle"><a href="'+href+'">'+marker(i)+(i===3?'あ'.repeat(140):'')+'</a></div>'+
    '<div class="itemPrice">購入案内</div><div>広告の説明</div>'+(i%2?'<div>お支払い</div>':'')+'</div>';
}
function fixture(n=25){
  return '<!doctype html><html><head><title>'+title+'</title></head><body><article class="article">'+
    '<h1 class="article-title">'+title+'</h1><div class="article-body"><div class="article-body-inner">'+
    '<p style="font-size:16px">'+intro+'<a href="https://www.amazon.co.jp/events/?tag=demo-22">案内リンク</a></p>'+
    '<p style="font-size:12px">広告の表示についての説明です。</p>'+
    Array.from({length:n},(_,i)=>card(i)).join('<br><br>')+
    '<dl class="article-tags"><dt>タグ</dt><dd>作品情報</dd></dl></div></div></article>'+
    '<aside>'+card(89)+'</aside></body></html>';
}
(async()=>{
  const browser=await chromium.launch({headless:true,args:['--mute-audio']});
  try{
    const page=await browser.newPage({serviceWorkers:'block'});
    const faults=[];
    const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+lpozAAAAASUVORK5CYII=','base64');
    page.on('pageerror',e=>faults.push(e.name));
    await page.route('**/*',r=>{
      const u=new URL(r.request().url());
      if(u.origin!=='http://localhost')return r.abort();
      if(u.pathname==='/prepared/assets/local-thumb.png')return r.fulfill({contentType:'image/png',body:pixel});
      const f=path.join(web,path.basename(u.pathname));
      if(/^\/[\w.-]+\.(?:html|js|css)$/.test(u.pathname)&&fs.existsSync(f))return r.fulfill({path:f});
      return r.fulfill({status:404,json:{error:'fixture'}});
    });
    await page.goto('http://localhost/prepare.html?worker=1&url='+encodeURIComponent(source));
    const result=await page.evaluate(async({source,html})=>{
      fetchDecoded=async()=>({text:html,finalUrl:source});
      const report={generated:0,calls:0,complete:false,html:'',warnings:0};
      window.fetch=async(url,opts)=>{
        if(url==='/api/prepare-asset'){
          const src=JSON.parse(opts.body).url;
          if(/^data:image\//.test(src)){
            report.generated++;
            return Response.json({path:'/prepared/assets/local-thumb.png'});
          }
        }
        report.calls++;
        throw Error('unexpected extra fetch '+new URL(url,location.href).pathname);
      };
      try{
        const ready=await extractArticle();
        report.complete=ready.complete;
        report.html=ready.html;
        report.warnings=ready.warnings.length;
      }catch(e){report.error=e.message.slice(0,90);}
      return report;
    },{html:fixture(),source});
    const markers=Array.from({length:25},(_,i)=>marker(i));
    const found=markers.filter(x=>result.html.includes(x)).length;
    console.log('prepared',result.complete,'books',found,'local thumb',result.generated,'length',result.html.length,'extra fetch',result.calls,'warnings',result.warnings,result.error||'');
    assert.equal(found,25);
    assert.ok(result.complete);
    assert.equal(result.calls,0);
    assert.equal(result.generated,1);
    assert.equal(result.warnings,0);
    assert.doesNotMatch(result.html,/amazon|demo-22|広告|購入案内|案内リンク|お支払い|<img|<iframe|<script|<a\b|<style|検査書名・第90番/i);
    await display(browser,source,title,result.html,[],markers);

    const results=await page.evaluate(({source,title,cases})=>{
      const report={};
      const parsed=html=>new DOMParser().parseFromString(html,'text/html');
      function trial(name,change=()=>{},url=source,caption=title,html=cases[25]){
        const d=parsed(html);
        const el=d.querySelector('.article-body-inner'),h=d.querySelector('h1');
        const card=el.querySelector('.amazon');
        change(el,h,card,card?.querySelector('.itemTitle a'),el.querySelector('p'));
        const values=itsokuBookNames(el,h,caption,url);
        report[name]=values?.names.length||0;
      }
      for(const n of [0,4,5,25,50,51])trial('n'+n,undefined,source,title,cases[n]);
      trial('wrongDomain',undefined,source.replace('itsoku.org','itsoku.org.example.invalid'));
      trial('wrongSection',undefined,source.replace('/archives/','/ranking/'));
      trial('hiddenBody',el=>el.setAttribute('aria-hidden','true'));
      trial('hiddenLink',(_e,_h,_c,a)=>a.style.visibility='hidden');
      trial('transparent',(_e,_h,c)=>c.style.opacity='0');
      trial('parentHidden',e=>e.closest('article').hidden=true);
      trial('externalCard',(_e,_h,_c,a)=>a.href=a.href.replace('amazon.co.jp','amazon.co.jp.example.invalid'));
      trial('mismatch',(_e,_h,_c,a)=>a.href=a.href.replace('B000000001','X000000001'));
      trial('shortId',(_e,_h,_c,a)=>a.href=a.href.replace('B000000001','XYZ'));
      trial('noCardImage',(_e,_h,c)=>c.querySelector('img').remove());
      trial('nested',(_e,_h,_c,a)=>a.append(document.createElement('span')));
      trial('script',(_e,_h,c)=>c.append(document.createElement('script')));
      trial('promo',(_e,_h,_c,a)=>a.textContent='広告・購入はこちら');
      trial('external',(_e,_h,_c,a)=>a.textContent='https://example.invalid/tracking');
      trial('longTitle',(_e,_h,_c,a)=>a.textContent='本'.repeat(161));
      trial('boundaryTitle',(_e,_h,_c,a)=>a.textContent='本'.repeat(160));
      trial('ordinaryHeadline',(_e,h)=>h.textContent='一般の見出し',source,'一般の見出し');
      trial('sponsored',(_e,h)=>h.textContent='【PR】'+title,source,'【PR】'+title);
      trial('unrelated',(_e,h)=>h.textContent='他の記事');
      trial('noIntro',(_e,_h,_c,_a,p)=>p.remove());
      trial('shortIntro',(_e,_h,_c,_a,p)=>p.textContent='Kindleセール');
      trial('lateIntro',(e,_h,_c,_a,p)=>e.append(p));
      trial('leadImage',(_e,_h,_c,_a,p)=>p.append(document.createElement('img')));
      trial('leadSource',(_e,_h,_c,_a,p)=>p.querySelector('a').href='https://example.invalid/report');
      trial('withReplies',e=>e.insertAdjacentHTML('beforeend','<div class="t_b">別の本文</div>'));
      trial('duplicate',(_e,_h,c)=>c.after(c.cloneNode(true)));
      trial('conflicting',(_e,_h,c)=>{const copy=c.cloneNode(true);copy.querySelector('.itemTitle a').textContent='別題';c.after(copy);});
      trial('suffix',undefined,source,title+' : IT速報');
      return report;
    },{source,title,cases:Object.fromEntries([0,4,5,25,50,51].map(n=>[n,fixture(n)]))});
    assert.equal(Object.keys(results).length,34);
    const good={n5:5,n25:25,n50:50,duplicate:25,suffix:25,boundaryTitle:25};
    for(const [label,count] of Object.entries(results))assert.equal(count,good[label]||0,label);
    console.log('boundaries',Object.keys(results).length);
    assert.deepEqual(faults,[]);
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
