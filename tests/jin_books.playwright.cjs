// Reproduce split book lists without original content, remote scripts or article requests.
'use strict';
const assert=require('node:assert/strict');
const {chromium,devices}=require('playwright');
const fs=require('node:fs');
const path=require('node:path');
const web=path.resolve(__dirname,'../web');
const source='https://jin115.com/archives/123.html';
const cover='https://livedoor.blogimg.jp/jin115/imgs/';
const title='マンガ全巻セールで割引中の作品一覧';
const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+lpozAAAAASUVORK5CYII=','base64');
const numbered=n=>String(n).padStart(2,'0');
function quote(start,size,group,edit=x=>x){
  const entries=Array.from({length:size},(_,i)=>{
    const id=numbered(start+i);
    const stem=id==='02'?'name/':'';
    const link='https://www.amazon.co.jp/'+stem+'dp/B0000000'+id+'/?tag=demo-22';
    const text='検査作品'+id+'・巻ごとの特集';
    return edit('<a href="'+link+'" target="_blank"><font><b>'+text+'</b></font><br>'+
      '<img src="'+cover+id+'.jpg" alt="書影" width="240"></a><br><br>',i);
  }).join('');
  return '<blockquote><font><b>'+group+'</b></font><br>'+entries+'</blockquote>';
}
const teaser='<blockquote><b>いま開催している企画のご紹介</b><br>'+
  '<a href="'+cover+'top.jpg"><img src="'+cover+'top.jpg"></a><br>'+
  '<a href="https://www.amazon.co.jp/events/?tag=demo-22"><b>広告の宣伝のみ</b></a></blockquote>';
const parts=teaser+quote(1,11,'その一')+quote(12,6,'その二');
function fixture(contents,subject=title){
  return '<!doctype html><html><head><title>'+subject+'</title></head><body>'+
    '<div id="contents"><article class="article"><h1>'+subject+'</h1>'+
    '<div class="article_body"><img src="'+cover+'intro.jpg"><br></div>'+
    '<div class="article_bodymore">'+contents+'</div></article></div></body></html>';
}

async function run(){
  const browser=await chromium.launch({headless:true,args:['--mute-audio']});
  try{
    const ctx=await browser.newContext({serviceWorkers:'block'});
    const errors=[],uploaded=[];
    await ctx.route('**/*',r=>{
      const u=new URL(r.request().url());
      if(u.origin!=='http://localhost')return r.abort();
      if(u.pathname==='/api/prepare-asset'){
        const raw=r.request().postDataJSON().url;
        const name=raw.startsWith(cover)?raw.slice(cover.length).replace('.jpg',''):'other';
        uploaded.push(name);
        return r.fulfill({json:{path:'/prepared/assets/'+name+'.png'}});
      }
      if(u.pathname.startsWith('/prepared/assets/'))return r.fulfill({contentType:'image/png',body:pixel});
      if(/^\/[\w.-]+\.(?:html|js|css)$/.test(u.pathname)){
        const f=path.join(web,path.basename(u.pathname));
        if(fs.existsSync(f))return r.fulfill({path:f});
      }
      return r.fulfill({status:404,json:{error:'fixture'}});
    });
    const page=await ctx.newPage();
    page.on('pageerror',e=>errors.push(e.name));
    // Use the actual bundled viewer on a phone-sized, offline Chromium page.
    // --iphone is for the paired runner, which supplies a verified iOS WebUI.
    const iphone=process.argv.includes('--iphone');
    const reader=iphone?path.resolve(__dirname,'../RPiMatome/WebUI'):web;
    const viewed=[];
    async function display(html,books,covers){
      const view=await browser.newPage({...devices['iPhone 13'],serviceWorkers:'block'});
      view.on('pageerror',e=>errors.push(e.name));
      view.setDefaultTimeout(6000);
      const image=Buffer.from(await view.evaluate(()=>{
        const canvas=document.createElement('canvas');
        canvas.width=132;canvas.height=192;
        const g=canvas.getContext('2d');
        g.fillStyle='#29475a';g.fillRect(0,0,132,192);
        return canvas.toDataURL().split(',')[1];
      }),'base64');
      const served=new Set();
      let articles=0;
      await view.route('**/*',r=>{
        const u=new URL(r.request().url());
        if(u.origin!=='http://matome.local')return r.abort();
        if(u.pathname==='/api/ready-article'){
          articles++;
          return r.fulfill({json:{ok:true,article:{url:source,revision:'r1',complete:true,title,html}}});
        }
        const key=u.pathname==='/api/mobile-image'?u.searchParams.get('src'):u.pathname;
        if(covers.includes(key)){
          served.add(key);
          return r.fulfill({contentType:'image/png',body:image});
        }
        if(u.pathname.startsWith('/api/'))return r.fulfill({json:{ok:true}});
        if(/^\/[\w.-]+\.(?:html|js|css)$/.test(u.pathname)){
          const f=path.join(reader,path.basename(u.pathname));
          if(fs.existsSync(f))return r.fulfill({path:f});
        }
        return r.abort();
      });
      try{
        await view.goto('http://matome.local/reader.html?url='+encodeURIComponent(source)+'&rev=r1');
        const content=view.locator('#article #content');
        await content.waitFor({state:'visible'});
        const images=content.locator('img');
        // Offscreen sections use content-visibility:auto. Verify storage
        // order now, then check every rendered title in the viewport.
        const initial=await content.evaluate(el=>[(el.textContent.match(/検査作品\d{2}/g)||[]).length,
          (el.innerText.match(/検査作品\d{2}/g)||[]).length,
          getComputedStyle(el.lastElementChild).contentVisibility]);
        console.log('initial stored and visible titles',initial);
        const summary=await content.evaluate(el=>({
          books:el.textContent.match(/検査作品\d{2}/g)||[],
          bad:!!el.querySelector('a,script,iframe,form,[onclick],[onerror]')||
            /amazon|tag=|宣伝のみ/i.test(el.innerText),
          overflow:document.documentElement.scrollWidth>innerWidth+1
        }));
        assert.deepEqual(summary,{books,bad:false,overflow:false});
        assert.equal(await images.count(),covers.length);
        const visible=[];
        for(const name of books){
          const text=content.getByText(name,{exact:false});
          await text.evaluate(el=>el.scrollIntoView({block:'center'}));
          await view.waitForFunction(label=>{
            const node=[...document.querySelectorAll('#content b')].find(el=>el.textContent.includes(label));
            if(!node || !node.innerText.includes(label))return false;
            const r=node.getBoundingClientRect();
            const x=r.left+r.width/2,y=r.top+r.height/2;
            return r.width>0 && r.height>0 && x>0 && x<innerWidth && y>0 && y<innerHeight &&
              node.contains(document.elementFromPoint(x,y)) && getComputedStyle(node).visibility==='visible';
          },name);
          visible.push((await text.innerText()).match(/検査作品\d{2}/)?.[0]);
        }
        assert.deepEqual(visible,books);
        for(let i=0;i<covers.length;i++){
          const img=images.nth(i);
          await img.evaluate(el=>el.scrollIntoView({block:'center'}));
          await img.evaluate(el=>el.decode());
          await img.scrollIntoViewIfNeeded();
          assert.deepEqual(await img.evaluate(el=>[el.naturalWidth,el.naturalHeight,
            el.getBoundingClientRect().height>0]),[132,192,true]);
        }
        assert.equal(articles,1);
        assert.deepEqual([...served].sort(),covers.slice().sort());
        viewed.push([visible.length,served.size]);
      }finally{await view.close();}
    }
    async function checkAll(adLead){
      await page.goto('http://localhost/prepare.html?worker=1&url='+encodeURIComponent(source));
      uploaded.length=0;
      const outcome=await page.evaluate(async({text,finalUrl})=>{
        fetchDecoded=async()=>({text,finalUrl});
        try{
          const ready=await extractArticle();
          const doc=new DOMParser().parseFromString(ready.html,'text/html');
          const text=doc.body.textContent;
          return {html:ready.html,complete:ready.complete,books:(text.match(/検査作品\d{2}/g)||[]),
            covers:[...doc.images].map(i=>i.getAttribute('src')),
            warnings:ready.warnings.length,unsafe:!!doc.querySelector('a,script,iframe,form,[onclick],[onerror]')||
              /amazon|tag=|宣伝のみ|https?:/i.test(ready.html)};
        }catch(e){return {complete:false,reason:e.message.slice(0,90)};}
      },{text:adLead?fixture(parts).replace('intro.jpg"','intro.jpg" alt="広告"'):fixture(parts),finalUrl:source});
      console.log('split book list',JSON.stringify({ok:outcome.complete,books:outcome.books?.length,
        covers:outcome.covers?.length,unsafe:outcome.unsafe,reason:outcome.reason,uploads:uploaded,errors}));
      assert.equal(outcome.complete,true,'recovery from first short quote');
      assert.deepEqual(outcome.books,Array.from({length:17},(_,i)=>'検査作品'+numbered(i+1)));
      const covers=Array.from({length:17},(_,i)=>'/prepared/assets/'+numbered(i+1)+'.png');
      if(!adLead)covers.unshift('/prepared/assets/intro.png');
      assert.deepEqual(outcome.covers,covers);
      assert.equal(outcome.unsafe,false);
      assert.equal(outcome.warnings,0);
      assert.deepEqual(uploaded.slice().sort(),covers.map(s=>path.basename(s,'.png')).sort());
      await display(outcome.html,outcome.books,covers);
    }
    await checkAll(true);
    await checkAll(false);
    // The narrow recovery must never bring back unrelated promotions.
    const groupA=quote(1,3,'検査A'),groupB=quote(4,3,'検査B');
    const pair=groupA+groupB;
    const invalid=[
      [groupA+groupA.replaceAll('/dp/B','/dp/b')],
      [groupA+groupB.replaceAll('<b>検査作品','<b hidden>検査作品')],
      [groupA+groupB.replaceAll('<img ','<img hidden ')],
      [quote(1,10,'一欄')], [groupA+groupA], [groupA+quote(4,2,'少数')],
      [pair,'家電セール'], [pair,'漫画の感想'], [pair,'セールに巻き込まれた'],
      [pair,title,'https://jin115.com.example.test/x'],
      [groupA+groupB.replaceAll('amazon.co.jp/','amazon.co.jp.example.test/')],
      [groupA+groupB.replaceAll(cover,'https://assets.example.test/')],
      [groupA+groupB.replaceAll(cover,cover+'../ad/')],
      [groupA+groupB.replaceAll('<b>検査作品','<b>広告 検査作品')],
      [groupA+groupB.replaceAll('<b>検査作品','<b><script>0</script>検査作品')],
      [groupA+'<aside>'+groupB+'</aside>'],
      [groupA+'<blockquote>'+groupB+'</blockquote>']
    ];
    const verify=async(html,t=title,link=source)=>page.evaluate(({html,t,link})=>{
      const root=document.createElement('div');
      const doc=new DOMParser().parseFromString(html,'text/html');
      for(let i=0;i<2;i++)restoreJin115BookGroups(root,doc,t,link);
      return [root.querySelectorAll('img').length,
        root.querySelectorAll('a,[href],[onclick],[onerror],[style],script,iframe,form').length,
        (root.textContent.match(/検査作品\d{2}/g)||[]).length];
    },{html:fixture(html,t),t,link});
    for(const [html,t,link] of invalid)assert.deepEqual(await verify(html,t,link),[0,0,0]);
    assert.deepEqual(await verify(pair.replaceAll('<img ','<img onerror="0" style="display:none" ')),[6,0,6]);
    const shared=await verify(pair.replace('06.jpg','01.jpg'));
    assert.deepEqual(shared,[5,0,6]);
    // Retain b294's single-block path for the long existing book-list format.
    await page.reload();
    const single='<blockquote><b>これまでの書籍一覧の見出し</b>'+
      '<a href="https://www.amazon.co.jp/amz-books/demo?tag=demo-22">目次</a>'+
      quote(1,7,'一覧').replace(/^<blockquote>|<\/blockquote>$/g,'')+'</blockquote>';
    const old=await page.evaluate(async({text,finalUrl})=>{
      fetchDecoded=async()=>({text,finalUrl});
      const quote=new DOMParser().parseFromString(text,'text/html').querySelector('blockquote');
      const diagnostic={length:cleanText(quote.textContent).length,heading:cleanText(quote.querySelector('b').textContent).length,
        dp:quote.querySelectorAll('a[href*="amazon.co.jp/dp/"]').length};
      const snapshot=prepareSnapshot;
      prepareSnapshot=async meta=>{
        diagnostic.beforeBooks=(contentEl.textContent.match(/検査作品\d{2}/g)||[]).length;
        diagnostic.beforeHeading=contentEl.textContent.includes('これまでの書籍一覧の見出し');
        diagnostic.beforeCovers=contentEl.querySelectorAll('img').length;
        return snapshot(meta);
      };
      const ready=await extractArticle();
      const doc=new DOMParser().parseFromString(ready.html,'text/html');
      return [diagnostic,ready.complete,(doc.body.textContent.match(/検査作品\d{2}/g)||[]).length,
        !!doc.querySelector('a[href*="amazon"]'),!!doc.querySelector('[data-jin-book-groups]')];
    },{text:fixture(single),finalUrl:source});
    console.log('original',JSON.stringify(old));
    assert.deepEqual(old.slice(1),[true,7,false,false]);
    assert.equal(old[0].beforeHeading,true);
    assert.equal(old[0].beforeCovers,8);
    assert.equal(old[0].beforeBooks,7);
    console.log('boundaries',invalid.length,'rejections, repeated recovery, original single group');
    assert.deepEqual(errors,[]);
    assert.deepEqual(viewed,[[17,17],[17,18]]);
    console.log('BOOKS '+JSON.stringify({viewer:iphone?'iphone':'pi',viewed,
      single:[old[0].beforeBooks,old[0].beforeCovers],shared,excluded:invalid.length,errors}));
    console.log('PASS JIN split book list with 17 titles and covers, no commercial links');
  }finally{await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
