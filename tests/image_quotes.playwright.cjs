'use strict';
const display=require('./quote_viewer.cjs');
const {chromium}=require('playwright');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const source='https://kanasoku.info/articles/123456.html';
const title='番号つきの画像記事の検査';
const web=path.resolve(__dirname,'../web');
const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+lpozAAAAASUVORK5CYII=','base64');
const embed=n=>'<blockquote class="imgur-embed-pub" data-id="demo00'+n+'"><a href="//imgur.com/demo00'+n+'">View post on imgur.com</a></blockquote><script src="//s.imgur.com/min/embed.js"></script><br>';
const reply=(n,pics=[])=>'<div class="num">'+n+'</div><br><div>第'+n+'番の本文を正常に保存して確認するためのテスト<br>'+pics.map(embed).join('')+'<br><br></div>';
const html='<!doctype html><html><head><title>'+title+'</title></head><body>'+
 '<div class="article"><h1 class="article-title"><a href="'+source+'">'+title+'</a></h1><div class="article-body"><div class="article-body-inner"><div></div><img src="https://example.test/header.jpg"><br><br><br>'+
 reply(1,[1,2,3])+reply(2)+reply(3)+reply(4)+'</div></div>'+
 '<div class="article-body"><div class="article-body-inner"><div class="more article-body-more">'+reply(5)+reply(6,[4,5,6])+reply(7,[7])+
 [8,9,10,11,12,13,14].map(n=>reply(n)).join('')+'</div></div></div></div></body></html>';
(async()=>{
 const b=await chromium.launch({headless:true,args:['--mute-audio']});
 try{
  const page=await b.newPage({serviceWorkers:'block'});
  const faults=[];
  page.on('pageerror',e=>faults.push(e.name));
  await page.route('**/*',r=>{
    const u=new URL(r.request().url());
    if(u.pathname==='/api/proxy' || u.hostname==='i.imgur.com'){
      return r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"></svg>'});
    }
    if(u.origin!=='http://localhost')return r.abort();
    if(u.pathname.startsWith('/prepared/assets/'))return r.fulfill({body:pixel,contentType:'image/png'});
    const f=path.join(web,path.basename(u.pathname));
    if(/^\/[\w.-]+\.(?:html|js|css)$/.test(u.pathname)&&fs.existsSync(f))return r.fulfill({path:f});
    return r.fulfill({status:404,json:{error:'test'}});
  });
  for(const variant of ['split','ads','full','direct','reordered','lost-asset']){
    await page.goto('http://localhost/prepare.html?worker=1&url='+encodeURIComponent(source));
    const result=await page.evaluate(async({source,html,variant})=>{
      const nav='<a href="https://example.test/other.html">前のページの説明</a><a href="https://example.test/new.html">次の記事</a>';
      if(variant==='split')html=html.replace('<div class="article">','').replace('</h1>','</h1>'+nav);
      if(variant==='ads')html=html.replace('</h1>','</h1>'+nav);
      if(variant==='reordered')html=html.replace('>8</div>', '>16</div>').replace('第8番','第16番');
      const state={assets:[],calls:[],faults:[]};
      fetchDecoded=async u=>{
        if(String(u)===source)return {text:html,finalUrl:source};
        const url=new URL(u);
        if(url.hostname!=='imgur.com')throw new Error('unexpected');
        state.calls.push(url.pathname);
        return {text:'<meta property="og:image" content="https://i.imgur.com'+url.pathname+'.jpg">',finalUrl:u};
      };
      if(variant==='direct')displayImageUrl=u=>u;
      const localFetch=window.fetch.bind(window);
      window.fetch=async(url,opts)=>{
        if(String(url).startsWith('/prepared/assets/'))return localFetch(url,opts);
        if(url.startsWith('/api/prepare-asset')){
          const what=JSON.parse(opts.body).url;
          const key=what.startsWith('data:')?'thumb':what.split('/').pop();
          state.assets.push(key);
          if(variant==='lost-asset'&&key.includes('demo002'))return Response.json({error:'failed'},{status:503});
          return Response.json({path:'/prepared/assets/'+key+'.png'});
        }
        state.faults.push(new URL(url,location.href).pathname.slice(0,60));
        throw Error('unexpected');
      };
      try{
        const ready=await extractArticle();
        const root=new DOMParser().parseFromString(ready.html,'text/html');
        state.complete=ready.complete;
        if(variant==='ads')state.html=ready.html;
        state.warnings=ready.warnings.length;
        state.preserved=[...root.images].map(e=>e.getAttribute('src').split('/').pop());
        state.posts=(root.body.textContent.match(/第\d+番/g)||[]);
        state.scripts=root.querySelectorAll('script,iframe').length;
        state.unresolved=root.querySelectorAll('a[href*="imgur.com"],.prepared-image-fallback').length;
        state.extra=/次の記事|前のページの説明/.test(root.body.textContent);
        state.leading=[...root.images].filter(img=>img.compareDocumentPosition([...root.querySelectorAll('div')].find(d=>d.textContent==='2'))&Node.DOCUMENT_POSITION_FOLLOWING).length;
      }catch(e){state.error=e.message.slice(0,100);}
      return state;
    },{source,html,variant});
    console.log(variant,result.complete,result.posts?.length,result.preserved?.length,result.error);
    assert.deepEqual(faults,[]);
    if(variant==='lost-asset'){
      assert.ok(!result.complete);
      assert.match(result.error,/カナ速の埋め込み画像/);
      continue;
    }
    assert.equal(result.complete,true);
    assert.equal(result.warnings,0);
    assert.equal(result.scripts,0);
    assert.equal(result.unresolved,0);
    assert.equal(result.extra,false);
    assert.deepEqual(result.faults,[]);
    assert.deepEqual(result.posts,Array.from({length:14},(_,i)=>'第'+(variant==='reordered'&&i===7?16:i+1)+'番'));
    assert.deepEqual(result.calls,Array.from({length:7},(_,i)=>'/demo00'+(i+1)));
    assert.deepEqual(result.preserved,['header.jpg.png',...result.calls.map(k=>k.slice(1)+'.jpg.png')]);
    assert.equal(result.leading,4);
    if(variant==='ads')await display(b,source,title,result.html,result.preserved.map(k=>'/prepared/assets/'+k),result.posts);
  }
  const exclusions=await page.evaluate(({source,html})=>{
    const cases={};
    const run=(key,change,base=source)=>{
      const doc=new DOMParser().parseFromString(html,'text/html');
      const heads=[...doc.querySelectorAll('.num')];
      const embeds=[...doc.querySelectorAll('blockquote')];
      change(doc,heads,embeds);
      cases[key]=!!splitKanasokuImages(doc,base,'試験');
    };
    run('other-site',()=>{},source.replace('.info','.info.example'));
    run('missing-2',(doc,h)=>h[1].remove());
    run('dupe-reply',(doc,h)=>h[5].textContent='1');
    run('single-part',doc=>doc.querySelector('.article-body-more').remove());
    run('sidebar',doc=>doc.querySelector('.article-body').classList.add('related-articles'));
    run('wrong-id',(d,h,posts)=>posts[0].dataset.id='other00');
    run('redirect',(d,h,posts)=>posts[0].querySelector('a').href='https://example.test/?url=https://imgur.com/demo001');
    run('nested',(d,h,posts)=>posts[0].append(posts[0].querySelector('a').cloneNode(true)));
    run('third-part',doc=>{const part=doc.querySelector('.article-body');part.after(part.cloneNode(true));});
    return cases;
  },{source,html});
  assert.deepEqual(faults,[]);
  for(const [key,value] of Object.entries(exclusions))assert.equal(value,false,key);
  console.log('PASS split images snapshots=6 exclusions='+Object.keys(exclusions).length);
 }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
