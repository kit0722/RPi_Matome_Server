'use strict';
const display=require('./quote_viewer.cjs');
const {chromium}=require('playwright');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const source='https://news4vip.livedoor.biz/archives/123.html';
const image='https://livedoor.blogimg.jp/news4vip2/imgs/1/2/';
const title='【画像】みんなの投稿を紹介する特集';
const web=path.resolve(__dirname,'../web');
const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+lpozAAAAASUVORK5CYII=','base64');
const ids=Array.from({length:11},(_,i)=>'11111111111111111'+String(i+1).padStart(2,'0'));
const quote=(id,i)=>'<blockquote class="twitter-tweet"><p lang="ja">投稿を再現するための架空の本文その'+(i+1)+'番</p>&mdash; テスト (@fixture) '+
  '<a href="https://'+(i%2?'twitter':'x')+'.com/fixture/status/'+id+'?ref_src=twsrc">2026年12月27日</a></blockquote>';
const html='<!doctype html><html><head><title>'+title+'</title></head><body>'+
 '<div class="article"><h1>'+title+'</h1><div class="article-body-more"><div>'+
 '<a href="https://www.amazon.co.jp/dp/XYZ0123456?tag=demo"><img alt="広告" src="https://example.test/ad.jpg"></a>'+
 [1,2].map(n=>'<a href="'+image+n+'.jpg"><img src="'+image+n+'.jpg"></a>').join('')+
 '<iframe src="https://blog.livedoor.com/ad"></iframe>'+
 ids.map(quote).join('<br>')+'</div></div></div></body></html>';
(async()=>{
 const b=await chromium.launch({headless:true,args:['--mute-audio']});
 try{
  const page=await b.newPage({serviceWorkers:'block'});
  const faults=[];
  page.on('pageerror',e=>faults.push(e.name));
  await page.route('**/*',r=>{
    const u=new URL(r.request().url());
    if(u.origin!=='http://localhost')return r.abort();
    if(u.pathname.startsWith('/prepared/assets/'))return r.fulfill({body:pixel,contentType:'image/png'});
    const f=path.join(web,path.basename(u.pathname));
    if(/^\/[\w.-]+\.(?:html|js|css)$/.test(u.pathname)&&fs.existsSync(f))return r.fulfill({path:f});
    return r.fulfill({status:404,json:{error:'test'}});
  });
  for(const variant of ['full','outage','wrong-id']){
    await page.goto('http://localhost/prepare.html?worker=1&url='+encodeURIComponent(source));
    const result=await page.evaluate(async({source,html,variant})=>{
      const state={assets:[],calls:[],faults:[]};
      fetchDecoded=async()=>({text:html,finalUrl:source});
      const localFetch=window.fetch.bind(window);
      window.fetch=async(url,opts)=>{
        if(String(url).startsWith('/prepared/assets/'))return localFetch(url,opts);
        if(url.startsWith('https://cdn.syndication.twimg.com/tweet-result?')){
          const id=new URL(url).searchParams.get('id');
          state.calls.push(id);
          if(variant==='outage')return new Response('',{status:503});
          const sent=(variant==='wrong-id'&&state.calls.length===4)?'9000000000000000001':id;
          return Response.json({id_str:sent,text:'検査投稿'+id.slice(-2),user:{name:'検査',screen_name:'fixture'}});
        }
        if(url.startsWith('/api/prepare-asset')){
          const what=JSON.parse(opts.body).url;
          const key=what.startsWith('data:')?'thumb':what.split('/').pop();
          state.assets.push(key);
          return Response.json({path:'/prepared/assets/'+key+'.png'});
        }
        state.faults.push(new URL(url,location.href).pathname.slice(0,60));
        throw Error('unexpected');
      };
      try{
        const ready=await extractArticle();
        const root=new DOMParser().parseFromString(ready.html,'text/html');
        state.complete=ready.complete;
        state.html=ready.html;
        state.warnings=ready.warnings.length;
        state.preserved=[...root.querySelectorAll('.x-static-card')].map(e=>xStatusId(e.dataset.xStaticUrl));
        state.posts=(root.body.innerText||root.body.textContent).match(/検査投稿\d{2}/g)?.length||0;
        state.sourceTexts=[...root.querySelectorAll('.x-static-fallback p')].map(el=>el.textContent.match(/架空の本文その(\d+)/)?.[1]||'lost');
        state.images=root.images.length;
        state.frame=root.querySelectorAll('iframe,script').length;
        state.ads=/amazon|tag=demo|ad\.jpg/.test(ready.html);
      }catch(e){state.error=e.message.slice(0,107);}
      return state;
    },{source,html,variant});
    console.log(variant,!!result.complete,result.posts||0,result.warnings||0);
    assert.deepEqual(result.calls,ids);
    assert.deepEqual(result.faults,[]);
    if(variant==='wrong-id'){
      assert.match(result.error,/NEWS4VIPの複数X投稿/);
      assert.ok(!result.complete);
      continue;
    }
    assert.deepEqual(faults,[]);
    assert.equal(result.complete,true);
    assert.deepEqual(result.preserved,ids);
    const offline=variant==='outage';
    assert.equal(result.posts,offline?0:11);
    assert.equal(result.warnings,offline?11:0);
    assert.deepEqual(result.sourceTexts,offline?ids.map((id,i)=>String(i+1)):[]);
    assert.equal(result.images,2);
    assert.equal(result.frame,0);
    assert.equal(result.ads,false);
    assert.deepEqual(result.assets,['1.jpg','2.jpg']);
    const visible=offline?ids.map((k,i)=>'本文その'+(i+1)+'番'):ids.map(k=>'検査投稿'+k.slice(-2));
    await display(b,source,title,result.html,result.assets.map(k=>'/prepared/assets/'+k+'.png'),visible);
  }
  // Boundary tests below run on a parsed article without relying on global ranking.
  const tests=await page.evaluate(({source,html})=>{
    const cases={};
    const run=(name,change,url=source)=>{
      const d=new DOMParser().parseFromString(html,'text/html');
      const scope=d.querySelector('.article-body-more');
      const box=scope.firstElementChild;
      const posts=[...box.querySelectorAll('blockquote')];
      change(box,posts,posts[0],posts[0].querySelector('a'),scope);
      cases[name]=quotedNews4vipBody(d,url,'テスト')?.ids.length||0;
    };
    for(const n of [0,7,8,32,33]){
      run('n'+n,(box,p,first)=>{
        p.slice(n).forEach(e=>e.remove());
        for(let i=p.length;i<n;i++){
          const q=first.cloneNode(true);
          q.querySelector('a').href='https://x.com/fixture/status/1234567890'+i;
          box.append(q);
        }
      });
    }
    run('other-site',()=>{},source.replace('.biz','.biz.example'));
    run('category',()=>{},source.replace('archives','category'));
    run('empty',(b,p,t)=>t.querySelector('p').textContent=' ');
    run('hidden',(b,p,t)=>t.setAttribute('hidden',''));
    run('css-hidden',(b,p,t)=>t.querySelector('p').style.display='none');
    run('related',b=>b.className='related-articles');
    run('dupe',(b,p,t,a)=>a.href=p[2].querySelector('a').href);
    run('two',(b,p,t,a)=>t.append(a.cloneNode(true)));
    run('host',(b,p,t,a)=>a.href=a.href.replace('.com/','.com.example/'));
    run('redirect',(b,p,t,a)=>a.href='https://example.test/url?next='+a.href);
    run('format',(b,p,t,a)=>a.href=a.href.replace('?','abc?'));
    run('missing',(b,p,t,a)=>a.remove());
    run('injected',b=>b.insertAdjacentHTML('beforeend','<a href="https://example.test/post/">別記事</a>'));
    run('comment',(b,p,t)=>t.className='related');
    run('two-roots',(b,p,t,a,s)=>s.after(s.cloneNode(true)));
    run('split',(b,p,t)=>{const group=document.createElement('div');group.append(t);b.after(group);});
    run('first-reply',b=>b.insertAdjacentHTML('afterbegin','<div>1: 名無し 2026/12/26(土) 21:51:51 ID:TEST</div><div>レスの本文</div><div>2: 名無し 2026/12/26(土) 21:52:21 ID:TEXT</div>'));
    return cases;
  },{source,html});
  assert.deepEqual(faults,[]);
  for(const [key,value] of Object.entries(tests))
    assert.equal(value,key==='n8'?8:key==='n32'?32:0,key);
  console.log('PASS quoted posts snapshots=3 boundaries='+Object.keys(tests).length);
 }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
