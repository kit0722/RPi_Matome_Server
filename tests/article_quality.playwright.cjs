'use strict';
// Run only with the common runner's offline Playwright. All sources, video
// links, quotes, images and reader comments here are synthetic fixtures.
const {chromium,devices}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const completed=new Set();
function passed(...parts){
  const label=parts.join(' ');
  assert.ok(!completed.has(label),'duplicate check: '+label);
  completed.add(label);
  console.log(label);
}
const web=path.resolve(__dirname,'../web');
const server='http://matome.local';
const source='https://gahalog.2chblog.jp/archives/100.html';
const title='春の図書館を歩いたときに見つけた風景の話';
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+lpozAAAAASUVORK5CYII=','base64');
function reply(n,body){
  return '<div class="t_h"><b>'+n+'</b>：読者　2026/12/27(日) 13:00:0'+n+'.12</div><div class="t_b">'+body+'</div>';
}
function comment(n){
  return '<li id="comment-'+n+'" class="comment-set"><span class="comment-author">読者'+n+'</span><div class="comment-body">'+
      (n===2?'※1 ':'')+'同じ感想です<br>続きも楽しみです'+
      '<script>window.unsafeExample=1</script><button>投票ノイズ</button></div></li>';
}
const pageOf=(body,comments,pager='')=>'<html lang="ja"><head><title>'+title+'</title></head><body><h1>'+title+'</h1>'+
  '<div class="article-body"><div class="article-body-inner">'+body+'</div></div>'+
  '<div class="pagination">'+pager+'</div><ol class="comment-list">'+comments+'</ol></body></html>';
const middle='<div class="sponsoredsink"><div>広告用の見出し</div><img src="https://fixture.test/ad.jpg"></div>';
const raw1=pageOf(reply(1,'この町で見つけた古い写真を見てきました。')+middle+
  reply(2,'&gt;&gt;1 駅の近くには大きな時計が残っています。<br><strong>強調を保つ</strong>')+
  '<div class="related-articles">ランキング用の別記事タイトル</div>',comment(1)+comment(2),'<a rel="next" href="?page=2">次のページ</a>');
const raw2=pageOf(reply(3,'二ページ目の最初の文章です。')+
  reply(4,'二ページ目の最後の文章も読めました。'),comment(1)+comment(3),'<a rel="next" href="/archives/1001.html">次の記事</a>');
async function stub(page,extracted,log,origin=server){
  page.on('pageerror',e=>log.errors.push(e.name));
  await page.route('**/*',async r=>{
    const u=new URL(r.request().url()),key=u.pathname;
    if(u.origin!==origin){log.external++;return r.abort()}
    if(/^\/[\w.-]+\.(?:html|css|js)$/.test(key)){
      const f=path.join(web,path.basename(key));
      if(fs.existsSync(f))return r.fulfill({path:f});
    }
    if(key==='/api/ready-article')return r.fulfill({json:{ok:true,article:{...extracted,url:source,revision:'qa'}}});
    if(key==='/api/prepare-asset'){
      const raw=r.request().postDataJSON().url;
      if(!raw.startsWith('data:'))log.attempts.push(raw);
      if(raw.includes('unavailable'))return r.fulfill({status:503,json:{error:'source unavailable'}});
      return r.fulfill({json:{path:'/prepared/assets/'+hash(raw)+'.png'}});
    }
    if(key.startsWith('/prepared/assets/'))return r.fulfill({body:image,contentType:'image/png'});
    return r.fulfill({json:{ok:true,verified:[],bodyOnly:[],urls:[]},status:200});
  });
}
// A centered square still can share one grid cell with a play control and
// a source link. Test the actual reader rules, including the tablet image cap.
async function clipGeometry(browser){
  const rows=[];
  const page=await browser.newPage({viewport:{width:390,height:1100},serviceWorkers:'block'});
  try{
    const network=[];
    await page.route('**/*',route=>{network.push(route.request().resourceType());return route.abort()});
    await page.setContent('<!doctype html><html lang="ja"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><article id="article"><div id="content" class="content"></div></article></main></body></html>');
    await page.addStyleTag({content:fs.readFileSync(path.join(web,'reader.css'),'utf8')});
    for(const width of [320,390,430,680,681,708,709,744,834,1024,1366,390]){
      await page.setViewportSize({width,height:1100});
      for(const linked of [false,true]){
        const row=await page.evaluate(async({width,linked})=>{
          const root=document.getElementById('content'),html=document.documentElement;
          html.className=(width>=700?'tablet-ui':'mobile-ui')+(linked?' setting-light-mode':' setting-dark-mode');
          html.style.setProperty('--reader-user-size',linked?'41px':'13px');
          root.innerHTML='<div data-reader-post="2"><span class="reader-clip-preview">'+
            '<div class="prepared-video"><button class="prepared-video-play"><span>動画を再生</span></button>'+
            '<a href="#source" class="prepared-video-source">動画URLを開く</a></div>'+
            (linked?'<a href="#picture"><img></a>':'<img>')+'</span></div>';
          const image=root.querySelector('img'),button=root.querySelector('button');
          const canvas=document.createElement('canvas');canvas.width=canvas.height=500;
          const ctx=canvas.getContext('2d');ctx.fillStyle='#777';ctx.fillRect(0,0,500,500);
          ctx.fillStyle='#111';ctx.beginPath();ctx.arc(250,250,66,0,2*Math.PI);ctx.fill();
          image.src=canvas.toDataURL();await image.decode();
          const bounds=node=>node.getBoundingClientRect();
          const center=r=>[r.left+r.width/2,r.top+r.height/2];
          const point=(x,y)=>document.elementFromPoint(x,y);
          const box=bounds(image),play=bounds(button),mark=bounds(button.querySelector('span'));
          const link=root.querySelector('.prepared-video-source'),src=bounds(link);
          const [cx,cy]=center(box),[px,py]=center(play),[mx,my]=center(mark);
          const taps=[0,-.12,.12].map(f=>button.contains(point(cx,cy+f*Math.min(box.width,box.height))));
          const outside=point(box.left+.12*box.width,cy)===image;
          const target=point(...center(src));
          const post=bounds(root.firstElementChild);
          return {width,linked,image:[box.width,box.height],button:[play.width,play.height],
            offset:Math.max(Math.abs(px-cx),Math.abs(py-cy),Math.abs(mx-cx),Math.abs(my-cy)),
            centered:Math.abs(cx-center(post)[0]),taps,outside,source:link.contains(target),
            fits:box.width>=Math.min(200,post.width)&&box.left>=0&&box.right<=width+1&&
                 src.top>=box.bottom-1&&src.bottom<=post.bottom+1&&html.scrollWidth<=width+1};
        },{width,linked});
        rows.push(row);
      }
    }
    assert.deepEqual(network,[]);
    return rows;
  }finally{await page.close()}
}

// Use the saved reader's real width reservation and glyph detection. The
// reserved width can be smaller than both the screen and the decoded preview.
async function preparedClipGeometry(browser){
  const page=await browser.newPage({viewport:{width:834,height:1100},serviceWorkers:'block'});
  const log={errors:[],external:0,attempts:[]},rows=[];
  try{
    await stub(page,{html:'<div data-reader-post="1">動画の位置を確認するための記事本文です。</div>',title},log);
    await page.goto(server+'/reader.html?url='+encodeURIComponent(source)+'&rev=qa');
    await page.locator('#content [data-reader-post]').first().waitFor({state:'visible',timeout:5000});
    for(const width of [834,390,1024]){
      await page.setViewportSize({width,height:1100});
      rows.push(...await page.evaluate(async()=>{
        const root=document.getElementById('content'),rows=[];
        document.documentElement.className=innerWidth>=700?'tablet-ui':'mobile-ui';
        const canvas=document.createElement('canvas');canvas.width=canvas.height=500;
        const ctx=canvas.getContext('2d');ctx.fillStyle='#aaa';ctx.fillRect(0,0,500,500);
        ctx.fillStyle='#202020';ctx.beginPath();ctx.arc(250,250,66,0,Math.PI*2);ctx.fill();
        ctx.fillStyle='#fff';ctx.beginPath();ctx.moveTo(230,215);ctx.lineTo(300,250);ctx.lineTo(230,285);ctx.fill();
        const glyph=canvas.toDataURL();
        const cases=[['180x180',180],['320x320',320],['500x500',500],['680x680',680],
                     ['900x900',900],['32768x32768',32768],['320x32769',0],['320px',0],['',0]];
        for(const [size,limit] of cases)for(const linked of [false,true]){
          root.innerHTML='<div data-reader-post="2"><div class="prepared-video" data-video-key="sample">'+
            '<button class="prepared-video-play"><span>動画を再生</span></button>'+
            '<a class="prepared-video-source" href="#source">動画URLを開く</a></div>'+
            (linked?'<a href="#picture"><img></a>':'<img>')+'</div>';
          const post=root.firstElementChild,img=post.querySelector('img'),card=post.firstElementChild;
          img.dataset.originalSrc='/prepared/assets/'+'3'.repeat(64)+'.jpg';
          if(size)img.dataset.preparedSize=size;
          reserveReaderPhoto(img);
          img.src=glyph;await img.decode();
          pairReaderClip(card,{url:'https://i.imgur.com/movie.mp4'},{url:'https://inutomo11.com/archives/1.html'});
          const button=card.querySelector('button'),source=card.querySelector('a');
          const rect=el=>el.getBoundingClientRect(),photo=rect(img),play=rect(button),link=rect(source);
          const x=photo.left+photo.width/2,y=photo.top+photo.height/2;
          const hit=(x,y)=>document.elementFromPoint(x,y);
          const postBox=rect(post);
          rows.push({width:innerWidth,size,linked,paired:!!card.closest('.reader-clip-preview'),
            expected:Math.min(limit||680,680,postBox.width),image:[photo.width,photo.height],
            button:[play.width,play.height],offset:Math.max(Math.abs(x-(play.left+play.right)/2),
              Math.abs(y-(play.top+play.bottom)/2),Math.abs(x-(postBox.left+postBox.right)/2)),
            play:[-.12,0,.12].every(f=>button.contains(hit(x+f*photo.width,y))),
            zoom:hit(photo.left+.1*photo.width,y)===img,
            link:link.top>=photo.bottom-1&&source.contains(hit(link.left+link.width/2,link.top+link.height/2)),
            fits:document.documentElement.scrollWidth<=innerWidth+1});
        }
        return rows;
      }));
    }
    assert.deepEqual(log.errors,[]);assert.equal(log.external,0);
    return rows;
  }finally{await page.close()}
}

// A verified still may be the only local copy after an animation failed.
// A retry must come from a tap. A different query, a successful warning,
// or a local animation must retain its normal playback behavior.
async function checkUnavailableGif(browser){
  const page=await browser.newPage({viewport:{width:390,height:800},serviceWorkers:'block'});
  const log={errors:[],external:0,attempts:[]},seen=[];
  try{
    const photo='/prepared/assets/'+'4'.repeat(64)+'.jpg',gif='/prepared/assets/'+'5'.repeat(64)+'.gif';
    const uri='https://fixture.test/preview.gif?version=1';
    const alternate=uri.replace('=1','=11'),next='https://fixture.test/ready.gif';
    const still=(id,url,local='')=>'<div data-reader-post="'+id+'"><a href="'+url+'"><img id="retry-'+id+'" src="'+photo+
      '" data-prepared-size="200x200" '+(local?'data-prepared-gif="'+local+'"':'')+'></a></div>';
    const warnings=[{media_type:'gif',failed_url:uri,completed:false},
      {media_type:'gif',failed_url:next,completed:true},{media_type:'image',failed_url:alternate,completed:false},null];
    const html=still(1,uri)+still(2,alternate)+still(3,next)+still(4,uri,gif)+'<div>本文を保持</div>';
    await stub(page,{title,html,warnings},log);
    const data=await page.evaluate(()=>{
      const c=document.createElement('canvas');c.width=c.height=200;
      c.getContext('2d').fillRect(0,0,200,200);
      return c.toDataURL().split(',')[1];
    });
    await page.route(/\/prepared\/assets\/|\/api\/mobile-image\?|^https:\/\/fixture\.test\//,async route=>{
      const u=new URL(route.request().url());
      if(u.origin==='https://fixture.test'){
        seen.push({key:u.pathname,version:u.searchParams.get('version'),retry:u.searchParams.has('_gif_retry')});
      }
      return route.fulfill({body:Buffer.from(data,'base64'),contentType:'image/png'});
    });
    await page.goto(server+'/reader.html?url='+encodeURIComponent(source)+'&rev=qa');
    await page.waitForFunction(()=>document.querySelectorAll('#content img[data-gif-controller-ready="1"]').length===4,null,{timeout:5000});
    const img=page.locator('#retry-1');
    const visit=async id=>{
      await page.locator('#retry-'+id).evaluate(node=>node.scrollIntoView({block:'center',behavior:'instant'}));
      await page.waitForFunction(i=>document.getElementById('retry-'+i).classList.contains('hover-gif-playing'),id,{timeout:3500});
    };
    await visit(2);await visit(3);await visit(4);
    await img.evaluate(node=>node.scrollIntoView({block:'center',behavior:'instant'}));
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const state=await img.evaluate(el=>[el.complete,el.naturalWidth,el.dataset.originalSrc,el.closest('a').href,
      el.closest('.prepared-gif-shell').classList.contains('gif-manual'),el.src===new URL(el.dataset.preparedPoster,location.href).href]);
    const before=[...seen];
    await img.click({timeout:3000});
    await page.waitForFunction(()=>document.querySelector('#retry-1').classList.contains('hover-gif-playing')||
      document.getElementById('lightbox')?.hidden===false,null,{timeout:3500});
    const restored=await img.evaluate(el=>[el.complete,el.naturalWidth,el.closest('a').href,
      el.classList.contains('hover-gif-playing'),el.closest('.prepared-gif-shell').classList.contains('gif-manual')]);
    assert.deepEqual(log.errors,[]);assert.equal(log.external,0);
    return {photo,uri,before,seen,state,restored};
  }finally{await page.close()}
}

// Both fixtures have the GIF extension. Only one has a second frame.
// A publisher-provided "single frame" claim is intentionally wrong.
async function singleFramePlayback(browser){
  const page=await browser.newPage({viewport:{width:480,height:1080},serviceWorkers:'block'});
  const log={errors:[],external:0,attempts:[]},item={title};
  const header='474946383961f000a000800000000000ffffff';
  const frame='21f904000a0000002c0000000001000100000202440100';
  const single=Buffer.from(header+frame+'3b','hex');
  const moving=Buffer.from(header+frame+frame.replace('440100','4c0100')+'3b','hex');
  const paths=['6','7','8'].map((x,i)=>'/prepared/assets/'+x.repeat(64)+(i===2?'.png':'.gif'));
  const direct=[];
  try{
    await stub(page,item,log);
    await page.route(/\/prepared\/assets\/|\/api\/mobile-image\?/,async route=>{
      const u=new URL(route.request().url()),local=u.searchParams.get('src')||u.pathname;
      const i=paths.indexOf(local);
      if(i<0)return route.abort();
      if(u.pathname===local)direct.push(i);
      return route.fulfill({body:[single,moving,image][i],contentType:i===2?'image/png':'image/gif'});
    });
    await page.goto(server+'/prepare.html?worker=1&url='+encodeURIComponent(source));
    const result=await page.evaluate(async({source,title,paths})=>{
      const store=prepareBlob;
      try{
        prepareBlob=async blob=>blob.type==='image/gif'?paths[1]:paths[2];
        document.getElementById('content').innerHTML='<div data-reader-post="1">動かない画像と動く画像を別に保存します。'+
          '<img src="'+paths[0]+'"><img src="'+paths[1]+'" data-prepared-single-frame="1"></div>';
        const article=await prepareSnapshot({title,finalUrl:source});
        const wrapper=document.createElement('template');wrapper.innerHTML=article.html;
        return {html:article.html,flags:[...wrapper.content.querySelectorAll('img')].map(img=>[
          img.dataset.preparedSingleFrame||'',img.dataset.preparedGif||'',img.getAttribute('src')])};
      }finally{prepareBlob=store}
    },{source,title,paths});
    item.html=result.html;
    direct.length=0;
    await page.goto(server+'/reader.html?url='+encodeURIComponent(source)+'&rev=qa');
    await page.waitForFunction(()=>{
      const imgs=document.querySelectorAll('#content img');
      return imgs.length===2&&[...imgs].every(img=>img.complete&&img.naturalWidth===240)&&
             imgs[1].classList.contains('hover-gif-playing');
    },null,{timeout:4500});
    const live=await page.evaluate(()=>{
      const rows=[...document.querySelectorAll('#content img')];
      return rows.map(img=>[!!img.closest('.prepared-gif-shell'),img.naturalWidth,
        img.naturalHeight,img.dataset.gifControllerReady||'']);
    });
    const beforeTap=direct.slice();
    const first=page.locator('#content img').first();
    await first.click({timeout:3000});
    await page.waitForFunction(()=>!document.getElementById('lightbox').hidden,null,{timeout:3000});
    // Opening the viewer and decoding its first image are separate tasks.
    await page.waitForFunction(()=>{
      const img=document.getElementById('lightboxImg');
      return img.complete&&img.naturalWidth>0&&!img.hidden;
    },null,{timeout:3000});
    const zoom=await page.evaluate(()=>{
      const img=document.getElementById('lightboxImg'),box=img.getBoundingClientRect();
      return [img.naturalWidth,img.naturalHeight,box.width>0&&box.height>0,img.getAttribute('src')];
    });
    assert.deepEqual(log.errors,[]);assert.equal(log.external,0);
    return {flags:result.flags,paths,live,zoom,beforeTap,direct};
  }finally{await page.close()}
}

async function main(){
 const browser=await chromium.launch({headless:true,args:['--mute-audio']});
 const log={errors:[],external:0,attempts:[]};
 try{
  const p=await browser.newPage({serviceWorkers:'block'});
  await stub(p,{},log);
  const start=()=>p.goto(server+'/prepare.html?worker=1&url='+encodeURIComponent(source));
  await start();
  const photos=await p.evaluate(async()=>{
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=32;
    const jpeg=async color=>{
      const ctx=canvas.getContext('2d');
      ctx.fillStyle=color;ctx.fillRect(0,0,32,32);
      const result=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg'));
      // Canvas encoders differ in the metadata they emit. Locate the real
      // quantization table and explicitly construct each header under test.
      const b=new Uint8Array(await result.arrayBuffer());
      let i=2;
      while(b[i]===255&&b[i+1]>=224&&b[i+1]<=239)i+=2+b[i+2]*256+b[i+3];
      if(b[i]!==255||b[i+1]!==219)throw new Error('missing JPEG quantization table');
      return new Uint8Array([255,216,...b.slice(i)]);
    };
    const bare=await jpeg('#284041'),other=await jpeg('#bd4527'),changed=bare.slice();
    changed[9]^=1;
    const segment=(id,bytes)=>new Uint8Array([255,216,255,id,0,bytes.length+2,...bytes,...bare.slice(2)]);
    const ink=segment(224,[74,70,73,70,0,1,1,0,0,1,0,1,0,0]);
    const header=[...new TextEncoder().encode('ICC_PROFILE\0'),1,1];
    const profile=new Uint8Array(132);profile[3]=132;profile.set([97,99,115,112],36);
    const icc=segment(226,[...header,...profile]),shortICC=segment(226,[...header,12]);
    const comment=segment(254,[1,2,3]),exif=segment(225,[69,120,105,102,0,0]);
    const invalid=ink.slice();invalid[5]=255;
    const compare=[
      sameSnapshotJPEG(ink,bare),sameSnapshotJPEG(comment,bare),sameSnapshotJPEG(icc,bare),
      sameSnapshotJPEG(ink,other),sameSnapshotJPEG(ink,changed),
      sameSnapshotJPEG(exif,bare),sameSnapshotJPEG(invalid,bare),
      sameSnapshotJPEG(ink,bare.slice(0,-2)),sameSnapshotJPEG(ink,ink),sameSnapshotJPEG(bare,ink),sameSnapshotJPEG(shortICC,bare)
    ];
    const linked='/prepared/assets/'+'c'.repeat(64)+'.jpg',mirror='/prepared/assets/'+'d'.repeat(64)+'.jpg';
    const blob=b=>new Blob([b],{type:'image/jpeg'});
    async function check(kind,existing=''){
      const tmpl=document.createElement('template');
      const before='<a href="https://one.test/l.jpg">記事のリンク</a>';
      const preview='<img class="direct-image-preview" alt="リンク先画像" data-source-href="https://one.test/l.jpg">';
      const photo='<a href="https://two.test/m.jpg" title="元ページ"><img alt="掲載写真"></a>';
      const gap={text:'補足',caption:'<figcaption>別の写真</figcaption>',embed:'<video></video>',
        link:'<a href="#x"></a>',post:'</div><div data-reader-post="2">',spacer:'<br> ',nested:'<div><span><br></span></div>'};
      tmpl.innerHTML='<div data-reader-post="1"><p><span>'+before+preview+' </span></p>'+(gap[kind]||'')+photo+'</div>';
      const root=tmpl.content,[first,last]=root.querySelectorAll('img');
      if(kind==='figure'){
        const fig=document.createElement('figure');
        last.parentElement.after(fig);fig.append(last.parentElement);
      }
      if(kind==='original')first.className='';
      if(kind==='other')first.removeAttribute('data-source-href');
      if(kind==='hidden')last.style.display='none';
      if(kind==='label')first.title='画像の別名';
      if(kind==='quote')first.parentNode.className='x-static-card';
      if(kind==='second')last.className='direct-image-preview';
      if(kind==='absent')first.parentElement.parentElement.parentElement.removeAttribute('data-reader-post');
      const prior=root.textContent;
      const pair=snapshotPhotoPairs();
      let data=blob(ink);
      if(kind==='broken')data.arrayBuffer=async()=>{throw new Error('read error')};
      let reads=0;
      if(kind==='big')data={type:'image/jpeg',size:3*1024*1024,arrayBuffer(){reads++;throw new Error()}};
      preparedAssets.add(mirror);
      first.src=await pair.accept(first,{local:linked,blob:data},kind==='interrupted'?null:last)||linked;
      const still=kind==='animation'?undefined:blob(kind==='change'?changed:bare);
      last.src=await pair.accept(last,{local:mirror,blob:still})||mirror;
      pair.finish(tmpl.innerHTML+(existing==='another'?mirror:''),existing==='thumb'?mirror:'');
      const kept=preparedAssets.has(mirror);
      preparedAssets.delete(mirror);
      return [root.querySelectorAll('img').length,last.getAttribute('src')===linked,kept,
        root.textContent===prior&&last.alt==='掲載写真'&&last.parentNode.title==='元ページ'&&
        root.querySelectorAll('a[href]').length===(kind==='link'?3:2),reads];
    }
    const guards=['text','caption','embed','link','post','original','other','label','quote',
      'second','absent','broken','big','interrupted','animation','change','figure','hidden'];
    const guarded=[];
    for(const kind of guards)guarded.push(await check(kind));
    return {compare,seen:await check('spacer'),nested:await check('nested'),
      retained:[await check('','thumb'),await check('','another')],
      guarded};
  });
  assert.deepEqual(photos.compare.slice(0,3),[true,true,true]);
  passed('PASS direct JPEG retains the source profile and comments when a mirror removed those headers');
  assert.deepEqual(photos.compare.slice(3),Array(8).fill(false));
  passed('PASS changed scans, quantization, EXIF, truncation and ambiguous headers never certify a mirror');
  assert.deepEqual(photos.seen,[1,true,false,true,0]);
  assert.deepEqual(photos.nested,photos.seen);
  passed('PASS adjacent mirror keeps the publisher link, caption, source bytes and original prose');
  assert.deepEqual(photos.retained,Array(2).fill([1,true,true,true,0]));
  passed('PASS still referenced mirrors remain available for the list thumbnail and other posts');
  assert.deepEqual(photos.guarded,Array(18).fill([2,false,true,true,0]));
  passed('PASS only generated neighbouring previews qualify and uncertain or over-budget images are kept');
  const markers=await p.evaluate(()=>{
    const url='https://footballnet.2chblog.jp/archives/458867.html';
    const at='2026/12/30(水) 10:11:12.99 ID:xyz';
    const post=(n,text)=>'<div class="t_h"><span>'+n+': 投稿者 '+at+'</span></div><div class="t_b">'+text+'</div>';
    const comment=n=>'<div id="comment-'+n+'"></div><li class="comment-set"><div><span class="comment-number">'+
        n+'<!-- slot --></span><span class="comment-author">読者</span></div><div class="comment-body">応援'+n+'</div></li>';
    const tail='<ol>'+comment(1)+comment(2)+'</ol>';
    function inspect(article,extra=tail){
      const doc=new DOMParser().parseFromString('<article><div class="article-body"><div class="article-body-inner">'+
        article+'</div></div></article>'+extra,'text/html');
      const box=doc.querySelector('article');
      const first=rawFirstReplyBundle(doc,box);
      const text=first?.textContent||'';
      return [!!first,text.includes('先頭'),text.includes('応援'),text.includes('次の投稿'),
        doc.querySelectorAll('.comment-set .comment-body').length];
    }
    return [
      inspect(post(250,'本文')+post(309,'次の投稿')),
      inspect(post(1,'先頭')+post(25,'次の投稿')),
      inspect('<span>1</span><p>先頭</p><span>2</span><p>次の投稿</p>'),
      inspect('<p>編集部による記事</p>','<section class="site-feedback-section"><div class="site-feedback-card">'+
        '<span>1: 読者</span><span>応援</span></div><div class="site-feedback-card"><span>2: 読者</span></div></section>'),
      inspect(post(37,'<span>&gt;&gt;1</span>')+post(38,'<span>&gt;&gt;2</span>'),''),
      inspect('<span>1</span><p>先頭</p>')
    ];
  });
  assert.deepEqual(markers[0],[false,false,false,false,2]);
  passed('PASS numbered reader comments never become a missing opening reply on a thread starting at 250');
  assert.deepEqual(markers[1],[true,true,false,false,2]);
  assert.deepEqual(markers[2],[true,true,false,false,2]);
  passed('PASS retain actual numbered and bare opening replies with a separate numbered comment list');
  assert.deepEqual(markers[3],[false,false,false,false,0]);
  assert.deepEqual(markers[4],[false,false,false,false,0]);
  assert.deepEqual(markers[5],[false,false,false,false,2]);
  passed('PASS formatted feedback and citations cannot supply either boundary of a bare reply');
  const leadPhotos=await p.evaluate(()=>{
    const asset='/prepared/assets/'+'a'.repeat(64)+'.jpg';
    const href='https://fixture.test/original.jpg';
    const link='<a data-required-media="1" href="'+href+'" rel="noopener">';
    const photo='<img alt="no title" src="'+asset+'">';
    const image=link+photo+'</a>';
    const preview=link.replace('<a ','<a data-direct-image-expanded="1" ')+'<b>'+href+'</b><br></a>'+
      '<img class="direct-image-preview" alt="リンク先画像" src="'+asset+'">';
    const more='<a name="more"></a>';
    function inspect(first,between=more,second=image){
      const box=document.createElement('template');
      box.innerHTML='<div data-raw-first-reply="1" data-required-reply="1"><div data-reader-head="1">1: 作者</div>'+
        '<div><div data-reader-post="1"><span>本文'+first+'</span></div></div>\n<br>'+between+
        '<div><div>'+second+'<br>末尾</div></div></div>';
      const root=box.content;
      const keep=()=>JSON.stringify([root.textContent,[...new Set([...root.querySelectorAll('a[href]')].map(x=>x.getAttribute('href')))],
        root.querySelectorAll('a[name="more"]').length,root.querySelectorAll('[data-reader-post],.site-feedback-card').length]);
      const prior=keep();
      collapseAdjacentPosters(root);
      const once=box.innerHTML;
      collapseAdjacentPosters(root);
      return [root.querySelectorAll('img').length,root.querySelectorAll('.direct-image-preview').length,
        root.querySelectorAll('a[data-required-media="1"] > img').length,prior===keep()&&once===box.innerHTML];
    }
    return [inspect(preview,' '),inspect(image),[
      inspect(image,''),inspect(image,'本文'+more),inspect(preview,'<span>図の説明</span>'),
      inspect(image,more,'<div data-reader-post="1">'+image+'</div>'),
      inspect(preview,'','<div class="site-feedback-card">'+image+'</div>'),
      inspect(image,more,'<figure>'+image+'<figcaption>別の図</figcaption></figure>'),
      inspect(image,more,image.replace(href,href+'?page=2')),
      inspect(image,more,image.replace('a'.repeat(64),'b'.repeat(64))),
      inspect(image,more,image.replace('no title','旅行の記録')),
      inspect(preview,'',image.replace('<img ','<img data-prepared-gif="/saved/clip.gif" ')),
      inspect(image,more,image.replace('<a ','<a id="source" ')),
      inspect(image,more,image.replace('<img ','<img class="reader-glyph" ')),
      inspect(image,more+'<a href="#jump"></a>'),inspect(image,more+'<button>拡大</button>'),
      inspect(image,more,'<div hidden>'+image+'</div>')
    ]];
  });
  assert.deepEqual(leadPhotos[0],[1,0,1,true]);
  passed('PASS keep the source URL and original photo once across a restored preview boundary');
  assert.deepEqual(leadPhotos[1],[1,0,1,true]);
  passed('PASS keep the first photo and the article continuation anchor across a restored first reply');
  assert.equal(leadPhotos[2].length,15);
  for(const item of leadPhotos[2])assert.ok(item[0]===2&&item[3],JSON.stringify(item));
  passed('PASS preserve separate replies, captions, media, links, controls and reader comments across photo boundaries');
  const compactNews=await p.evaluate(()=>{
    const address='https://news4vip.livedoor.biz/archives/91400201.html';
    const row=(n,text,num=n)=>'<div id="n'+n+'" data-res="'+num+'"><div><div>'+
      '<a href="https://hayabusa9.5ch.io/test/read.cgi/news/1798393225/'+n+'">'+n+'</a>: '+
      '<b>住人</b> 2026/12/28(月) 15:22:32.01 ID:aa'+n+'</div><div>'+text+'</div></div></div>';
    const photo='<img data-src="https://livedoor.blogimg.jp/archive/pic.jpg">';
    const html='<div class="ently_text"><div><img src="https://livedoor.blogimg.jp/archive/lead.jpg"></div>'+
      row(1,'見出しを含む記事の本文です。').replace('</div></div></div>','</div><div class="source"><a href="https://hayabusa9.5ch.io/">出典</a></div></div></div>')+'</div>'+
      '<div class="article-body-more"><div class="nq-amazon">買い物の枠</div>'+
      row(7,'はじめの返信')+row(92,'<a class="ref" href="#n7">&gt;&gt;7</a>追記'+photo)+row(11,'最後の返信')+
      '<aside>'+row(8,'サイドバー')+'</aside>'+row(40,'不正な番号',17)+'</div>';
    const d=new DOMParser().parseFromString(html,'text/html');
    removeTemplateFurniture(d,address);
    const posts=threadParts(d,address);
    const box=rebuildNumberedThread(d,posts,address);
    return [posts.map(x=>x.num),box?[...box.querySelectorAll('[data-reader-post]')].map(x=>x.textContent.trim()):[],
      box?.querySelectorAll('[data-reader-post="3"] img').length||0,
      box?.querySelectorAll('img').length||0,box?.querySelector('img')?.getAttribute('src')===displayImageUrl('https://livedoor.blogimg.jp/archive/lead.jpg'),
      box?.textContent.includes('サイドバー')||false,box?.textContent.includes('買い物の枠')||false];
  });
  assert.deepEqual(compactNews,[['1','7','92','11'],['見出しを含む記事の本文です。','はじめの返信','>>7追記','最後の返信'],1,2,true,false,false]);
  passed('PASS anonymous news blocks with nonconsecutive post numbers, photos and a false neighbour');
  const legacyReplies=await p.evaluate(()=>{
    const stamp='2026/12/24(木) 12:34:56.07 ID:abc';
    const name='<b>投稿者</b>';
    const reply='&gt;&gt;7 番号を保持する';
    const hidden='<details id="nwk-r8-photo"><summary>写真</summary><img src="https://livedoor.blogimg.jp/verify/main.png"></details>';
    function read(host,html){
      const address='https://'+host+'/archives/701321.html';
      const d=new DOMParser().parseFromString(html,'text/html');
      removeTemplateFurniture(d,address);
      const posts=threadParts(d,address);
      return posts.map(r=>[r.num,r.label.includes('12:34:56.07'),r.label.includes('ID:abc'),r.body.textContent.trim(),
        r.body.querySelectorAll('details[open]>img').length]);
    }
    const chapter=(n,label,contents)=>'<div id="nwk-r-'+n+'">'+label+': '+name+'<span>'+stamp+'</span><br><b>'+reply+'</b>'+contents+'</div>';
    const ham=(n,t)=>'<div><span>'+n+':</span><span>住人</span><span>'+t+'</span></div>';
    const watch=(n,el)=>'<p><'+el+'>'+n+': <span>'+stamp+'</span></'+el+'><br><'+el+'><strong>'+reply+'</strong></'+el+'></p>';
    return [
      read('nwknews.jp','<div class="article-body-more"><div id="nwk-ch-01">'+chapter(8,8,hidden)+chapter(23,24,'')+
        '<div id="nwk-r-9"><a href="https://example.org/">9: '+stamp+'</a><br>商品</div>'+
        '<blockquote>'+chapter(3,3,'')+'</blockquote></div></div>'),
      read('hamusoku.com','<div class="article-body-inner">'+ham(5,stamp)+ham(11,stamp)+'<div>'+reply+'</div>'+
        '<aside>'+ham(13,stamp)+'<div>広告</div></aside>'+ham(12,'日付なし')+'<div>宣伝</div></div>'),
      read('watch2chan.com','<div class="entry-content">'+watch(17,'font')+watch(32,'span')+'</div>'+watch(1,'span'))
    ];
  });
  assert.deepEqual(legacyReplies[0],[['8',true,true,'>>7 番号を保持する写真',1]]);
  passed('PASS chapter reply identity, dates and expandable photos without nested sources');
  assert.deepEqual(legacyReplies[1],[['11',true,true,'>>7 番号を保持する',0]]);
  passed('PASS sibling reply after a missing body with a non-post control');
  assert.deepEqual(legacyReplies[2],[['17',true,true,'>>7 番号を保持する',0],['32',true,true,'>>7 番号を保持する',0]]);
  passed('PASS mixed inline forum templates preserve post order across explicit breaks');
  const splitRows=await p.evaluate(()=>{
    const day='2025/08/13(水) 02:45:57.13 ID:reply';
    const photo='<img data-src="https://livedoor.blogimg.jp/gallery/photo.jpg">';
    function read(url,content){
      const d=new DOMParser().parseFromString('<div class="article-body-more">'+content+'</div>','text/html');
      removeTemplateFurniture(d,url);
      return threadParts(d,url).map(({num,body,label})=>[num,body.textContent.trim(),body.querySelectorAll('img').length,label.includes(day)]);
    }
    const label=n=>'<span>'+n+'：</span><span>住人</span><span>'+day+'</span>';
    const gap=(a,b,n)=>'<div id="resid'+a+'">'+label(n)+'</div><div id="resid'+b+'"><b>返信'+photo+'</b><br></div>';
    const thin='<div id="resid23"><span>23: 住人 '+day+'</span>途中<div><blockquote><b>記録</b></blockquote></div></div>';
    const block='<div id="resid9"><div>9：住人 '+day+'</div><br><span><b>引用</b><br></span></div>';
    const section='<div class="entry-content"><p><span>33: <span>'+day+'</span></span></p><p><span><strong>'+photo+'添付</strong></span></p></div>';
    const field='<span>住人</span><span>'+day+'</span><div class="t_b">本文</div>';
    const bare=n=>'<div><br>'+n+': 住人 '+day+'</div>';
    return [
      read('https://blog.livedoor.jp/kinisoku/archives/921278.html',gap(3,5,5)+gap(10,13,11)+thin),
      read('https://rabitsokuhou.2chblog.jp/archives/321.html',block+'<aside>'+thin+'</aside>'),
      read('https://ideal2ch.livedoor.biz/archives/328.html','<br>31: '+field+'<br>前文32: '+field+'<blockquote>2: '+field+'</blockquote>'),
      read('https://taikankyohou.com/archives/224.html','<div class="t_h">1: 住人 '+day+'</div><div class="t_h %indentc%"><div class="t_b">先頭</div><div class="t_h">7: 住人 '+day+'</div><div class="t_b">後続</div></div>'),
      read('https://hamusoku.com/archives/123.html','<div>'+label(14)+'</div><br><span><b>画像'+photo+'</b></span><br><br><div>'+label(15)+'</div><div>本文</div>'),
      read('https://watch2chan.com/archives/492.html',section),
      read('https://ayacnews2nd.com/archives/920.html',bare(97)+'<div>引用元</div><div>続き'+bare(113)+'<div>別レス</div></div><div class="quote">終端</div>')
    ];
  });
  assert.deepEqual(splitRows[0],[['5','返信',1,true],['23','途中記録',0,true]]);
  passed('PASS moved byline requires exact visible ordinal and adjacent body, preserving inline citation');
  assert.deepEqual(splitRows[1],[['9','引用',0,true]]);
  passed('PASS quote and span below an explicit reply break');
  assert.deepEqual(splitRows[2],[['31','本文',0,true]]);
  passed('PASS isolated preceding text ordinal, author and time without surrounding prose');
  assert.deepEqual(splitRows[3],[['1','先頭',0,true],['7','後続',0,true]]);
  passed('PASS malformed indentation around existing replies preserves the opening message');
  assert.deepEqual(splitRows[4],[['14','画像',1,true],['15','本文',0,true]]);
  assert.deepEqual(splitRows[5],[['33','添付',1,true]]);
  passed('PASS photo and quotation leads spanning two adjacent containers');
  assert.deepEqual(splitRows[6],[['97','引用元続き',0,true],['113','別レス',0,true]]);
  passed('PASS adjacent text rows interrupted by nested source replies and end credits');
  const articleLeads=await p.evaluate(()=>{
    const day='2026/12/28(月) 11:44:10.99';
    const label=n=>'<div class="t_h">'+n+': <span>住人</span><span>'+day+' ID:123</span></div>';
    const post='<div class="t_b">本文</div>';
    const img='<img data-src="https://livedoor.blogimg.jp/sample/file.jpg">';
    const row='<span class="num">7:</span><span class="name">投稿者</span><span class="time">'+day+'</span><span class="unq-id">ID:reply</span>';
    const quote='<blockquote>参照文</blockquote>';
    function read(host,html){
      const address='https://'+host+'/archives/981121.html';
      const d=new DOMParser().parseFromString('<div class="article-body-inner">'+html+'</div>','text/html');
      removeTemplateFurniture(d,address);
      return threadParts(d,address).map(r=>[r.num,r.body.textContent.trim(),r.body.querySelectorAll('img').length]);
    }
    return [
      read('kinisoku.com','<div id="resid1"><span>1：投稿者 '+day+'</span>'+quote+'<b>続き</b></div><div id="resid19"><div>19：投稿者 '+day+'</div><span>'+img+'</span></div>'),
      read('rabitsokuhou.2chblog.jp','<div id="resid23_1"><div>23：投稿者 '+day+'</div><br><span><b>画像'+img+'</b></span></div>'),
      read('ayacnews2nd.com','<div class="div-custom">'+row+'</div><div class="div-custom"><p>続き</p></div><div class="article-body-more"><div>23:住人 '+day+'ID:foo</div><div>メッセージ</div></div>'),
      read('kasemato.net',label(1)+'<br>先頭<div>'+img+'</div>'+label(1001)+'<br>編集部'),
      read('nwknews.jp',label(1)+'<div><div><p>冒頭の記事</p></div></div>'+label(9)+post),
      read('gadget2ch.com',label(1)+'<div><span><strong>補足</strong></span></div><div></div>'+post),
      read('footballnet.2chblog.jp',label(1)+'<div><span><a href="https://news.yahoo.co.jp/story">参照</a></span></div><br><br>'+post)
    ];
  });
  assert.deepEqual(articleLeads.slice(0,2),[[['1','参照文続き',0],['19','',1]],[['23','画像',1]]]);
  passed('PASS source quotation before bold text, photo-only post and repeated suffix');
  assert.deepEqual(articleLeads[2],[['7','続き',0],['23','メッセージ',0]]);
  passed('PASS a byline in another container and a timestamp without an ID separator');
  assert.deepEqual(articleLeads.slice(3),[[['1','先頭',1]],[['1','冒頭の記事',0],['9','本文',0]],
    [['1','補足本文',0]],[['1','参照本文',0]]]);
  passed('PASS text, editorial, image and source link at the start of a thread');
  const headerFixtures=await p.evaluate(()=>{
    const stamp='2024/08/08(木) 12:34:56.07 ID:abc';
    const title='<h1>記事の題名</h1>';
    const head='<div class="t_h">11: 住人 '+stamp+'</div>';
    const pic='<img data-src="https://livedoor.blogimg.jp/test/a.jpg">';
    const end='<div class="t_b">末尾</div>';
    function read(url,content){
      const doc=new DOMParser().parseFromString(content,'text/html');
      removeTemplateFurniture(doc,url);
      const posts=threadParts(doc,url);
      return [posts.map(r=>[r.num,r.body.textContent.trim(),r.body.querySelectorAll('img').length]),
        doc.body.textContent.includes('誘導文'),doc.body.textContent.includes('記事の題名')];
    }
    return [
      read('https://blog.livedoor.jp/kinisoku/archives/792.html','<div class="section clearfix">'+title+
        '<p class="section_comment"><a>誘導文</a></p><ul class="info"><li class="info_category">誘導文</li></ul>'+
        '<div class="article_body"><div id="resid24"><span>24: 住人 '+stamp+'</span></div><div><span>'+pic+'</span><b>'+pic+'</b></div></div></div>'),
      read('https://www.gadget2ch.com/archives/19.html',title+head+'<div><span><strong>要点</strong></span></div><div>&nbsp;</div>'+end),
      read('https://ayacnews2nd.com/archives/732.html',title+'<div class="article-body-more">'+head+
          '<br><div></div><br><div>'+pic+'</div><div></div>'+end+'<span class="num"><br>23:</span><span class="name">住人</span>'+
          '<span class="time">'+stamp+'</span><p>返信</p></div>'),
      read('https://kasemato.net/archives/247.html',title+'<div class="article-header-inner"><div class="article-header-top"><ul class="article-header-category">誘導文</ul></div></div>'+
          '<div class="article-body">'+head+'<div class="t_b"><span class="article-header-top">本文の記事情報</span></div></div>')
    ];
  });
  assert.deepEqual(headerFixtures,[[[['24','',2]],false,true],[[['11','要点末尾',0]],false,true],
    [[['11','末尾',1],['23','返信',0]],false,true],[[['11','本文の記事情報',0]],false,true]]);
  passed('PASS side widgets, adjacent photo bodies and loose authored bylines preserve story text');
  const breaks=await p.evaluate(()=>{
    const body='一行目<br>\n  二行目<br>\n<br>\n三行目<br>四行目\n五行目';
    const html='<ol id="comment_list"><li id="comment-86" class="comment-set"><span class="comment-author">読者</span>'+
      '<div class="comment-body">'+body+'</div></li></ol>';
    return captureReaderFeedback(new DOMParser().parseFromString(html,'text/html'),'https://example.test/archives/11.html').map(r=>r.body);
  });
  assert.deepEqual(breaks,['一行目\n二行目\n\n三行目\n四行目\n五行目']);
  passed('PASS HTML source whitespace after a break is not an extra paragraph');
  const toc=await p.evaluate(()=>{
    const label='<span class="p-toc__ttl">目次</span>';
    const markup='<div class="post_content"><div class="p-toc">'+label+'</div><p>目次</p>'+
      '<div class="p-toc">'+label+'<a href="#1">第1節</a></div><div class="w-beforeToc"><div class="widget_swell_ad_widget">購入</div></div></div>';
    const d=new DOMParser().parseFromString(markup,'text/html');
    removePublisherNavigation(d,'https://iphone-mania.jp/news-616612/');
    return [d.querySelectorAll('.p-toc').length,d.body.textContent];
  });
  assert.deepEqual(toc,[1,'目次目次第1節']);
  passed('PASS empty contents widget only, keep working section links and body text');
  const posterStatus=await p.evaluate(async()=>{
    const status=async raw=>{
      const v=document.createElement('video'),warnings=[];
      if(raw)v.dataset.videoPoster=raw;
      const poster=await prepareVideoPoster(v,'https://fixture.test/p/1',warnings);
      return [poster.startsWith('/prepared/assets/'),warnings.map(w=>[w.media_type,w.completed,w.failed_url])];
    };
    return [await status(''),await status('/preview.jpg'),await status('/unavailable.jpg?size=320')];
  });
  assert.deepEqual(posterStatus,[[false,[]],[true,[]],[false,[['video-poster',false,'https://fixture.test/unavailable.jpg']]]]);
  passed('PASS distinguish absent, available and failed movie thumbnails without leaking URL parameters');

  const pairStatus=await p.evaluate(async()=>{
    const canvas=document.createElement('canvas');canvas.width=canvas.height=500;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#aaa';ctx.fillRect(0,0,500,500);
    const plain=canvas.toDataURL();
    ctx.fillStyle='#202020';ctx.beginPath();ctx.arc(250,250,66,0,Math.PI*2);ctx.fill();
    ctx.fillStyle='#fff';ctx.beginPath();ctx.moveTo(230,215);ctx.lineTo(300,250);ctx.lineTo(230,285);ctx.fill();
    const glyph=canvas.toDataURL();
    const run=async(host,still,between='',extra={},attached=true)=>{
      const root=document.createElement('div');
      root.innerHTML='<div data-reader-post="1"><div class="prepared-video" data-video-key="a">'+
        '<button class="prepared-video-play"><span>動画を再生</span></button></div>'+between+
        '<a><img></a><span>結び</span></div>';
      const img=root.querySelector('img'),button=root.querySelector('button');
      img.dataset.originalSrc='/prepared/assets/'+'3'.repeat(64)+'.jpg';
      img.src=still;await img.decode();
      const article={url:'https://'+host+'/archives/100.html',videos:[
        {key:'a',url:'https://video.twimg.com/ext_tw_video/795863214529/vid/a.mp4',...extra}]};
      if(attached!==true){
        const clip=root.querySelector('.prepared-video'),link=document.createElement('a');
        const src=article.videos[0].url;
        clip.dataset.videoKey=article.videos[0].key=readerVideoTarget(src).key;
        link.dataset.directVideoPreserve='1';link.href=attached?src:'https://i.imgur.com/another.mp4';
        link.textContent=link.href;
        root.append(link,clip,...clip.parentNode.querySelectorAll(':scope > a,:scope > span'));
      }
      bindReaderVideos(root,article);
      const pair=root.querySelector('.reader-clip-preview');
      // A different direct MP4 must retain its own recovery player as well.
      const players=root.querySelectorAll('.prepared-video > button.prepared-video-play');
      if(root.querySelector('img')!==img||players.length!==(attached===false?2:1)||
         players[players.length-1]!==button||root.querySelectorAll('img').length!==1||
         !root.textContent.endsWith('結び'))return 'changed';
      return !!pair&&pair.contains(img)&&pair.contains(button);
    };
    const host='inutomo11.com';
    return [await run(host,glyph),await run('www.negisoku.com',glyph,'\n'),await run(host,plain),
      await run(host,glyph,'</div><div data-reader-post="2">'),await run(host,glyph,'説明'),
      await run('other.test',glyph),await run(host,glyph,'',{poster:'poster.jpg'}),
      await run(host,glyph,'',{url:'https://example.org/movie.mp4'}),
      await run(host,glyph,'',{url:'https://i.imgur.com/verified.mp4'},'after'),
      await run(host,glyph,'',{},false)];
  });
  assert.deepEqual(pairStatus,[true,true,false,false,false,false,false,false,true,false]);
  passed('PASS join only a matching printed play glyph to its clip within one reply, keeping photo and control');
  const lateVideos=await p.evaluate(()=>{
    const root=document.createElement('div');
    const url='https://video.twimg.com/ext_tw_video/795863214529/vid/a.mp4?tag=14';
    const alt='https://example.org/second.webm';
    const third='https://example.org/third.mp4';
    const anchor=u=>'<a href="'+u+'">'+u+'</a>';
    root.innerHTML='<div data-reader-post="1">'+anchor(url)+'</div>';
    expandDirectVideoLinks(root);
    // The restore pass replaces a damaged first reply AFTER the initial video pass.
    root.firstElementChild.innerHTML='<a href="'+url+'" data-video-expanded="1" data-required-media="1">'+url+'</a>'+anchor(url);
    root.insertAdjacentHTML('beforeend','<div data-reader-post="8"><a href="'+alt+'"><img data-src="https://example.org/preview.jpg"></a></div>'+
      '<div data-reader-post="11">'+anchor(third)+'<video data-video-source="'+third+'"></video></div>'+
      '<aside class="ads">'+anchor('https://doubleclick.net/movie.mp4')+anchor('https://example.org/ads.mp4')+'</aside>');
    const wanted=repairPreparedVideoLinks(root);
    repairPreparedVideoLinks(root);
    const players=[...root.querySelectorAll('video')];
    const sources=players.map(n=>videoSourceUrls(n));
    const records=players.map((n,i)=>({url:sources[i][0],key:preparedVideoKey(sources[i][0]),urls:sources[i]}));
    const verify=entries=>{
      const bound=document.createElement('div');
      for(const x of entries){
        const n=document.createElement('div');n.className='prepared-video';n.dataset.videoKey=x.key;bound.append(n);
      }
      return verifyPreparedVideoLinks(bound,entries,wanted);
    };
    let mismatch=false;
    try{verify(records.slice(1));}catch(e){mismatch=e.message.includes('動画');}
    return [sources.map(list=>new URL(list[0]).pathname.split('/').pop()),players.map(n=>n.parentElement.dataset.readerPost),
      players[1]?.dataset.videoPoster,players[0]?.dataset.requiredMedia,verify(records),mismatch];
  });
  assert.deepEqual(lateVideos,[['a.mp4','second.webm','third.mp4'],['1','8','11'],'https://example.org/preview.jpg','1',3,true]);
  passed('PASS direct MP4/WebM restored after the initial pass with poster, player metadata and omission check');
  const savedVideos=await p.evaluate(()=>{
    const root=document.createElement('div');
    const src='https://video.twimg.com/amplify_video/24401/vid/source.mp4?tag=7';
    const jump='https://jump.5ch.io/?'+src,clip='https://example.test/f.webm';
    const link=(href,text=href)=>'<a href="'+href+'">'+text+'</a>';
    const card='<div class="prepared-video" data-video-key="cov"><button>再生</button></div>';
    root.innerHTML='<div data-reader-post="1">'+link(jump,src.slice(0,-17)+'…')+card+
      link(src,'撮影時の映像')+link('https://jump5.ch/?'+src,'中継')+'</div>'+
      '<div data-reader-post="4">'+link(clip)+link(clip)+'</div>'+
      '<div class="x-static-card">'+link(src,'別投稿内の映像')+card+'</div>'+
      '<p>'+link('https://example.test/?u=https://example.test/x.mp4')+
      link('https://name@example.test/y.mp4')+'</p><aside class="ads">'+link('https://example.test/b.mp4')+'</aside>';
    const article={videos:[{key:'cov',url:src}]};
    const bindings=bindReaderVideos(root,article);
    const players=()=>[...root.querySelectorAll('.prepared-video')];
    const data=players().map(e=>[bindings.get(e)?.key,!!bindings.get(e)?.directOnly]);
    const order=players().map(e=>e.parentElement.dataset.readerPost||'X');
    bindReaderVideos(root,article);
    return [data,order,players().length,article.videos.length,Array.from(root.querySelectorAll('a'),a=>a.textContent)
      .filter(t=>/映像|中継/.test(t)),root.querySelectorAll('video').length,
      root.querySelectorAll('[data-reader-post="1"] > a:not([hidden])').length,
      readerVideoTarget('https://video.twimg.com.evil.test/amplify_video/24401/vid/source.mp4').key.startsWith('twimg:')];
  });
  assert.deepEqual(savedVideos,[[['cov',false],['https://example.test/f.webm',true],['cov',false]],['1','4','X'],3,1,
      ['撮影時の映像','中継','別投稿内の映像'],0,2,false]);
  passed('PASS saved X jump links and independent WebM share one tap player per clip while preserving attribution and containment');
  const frameControls=await p.evaluate(()=>{
    const cases=[
      ['news4vip.livedoor.biz','<div class="ently_outline"><div class="ently_navi_top"><span class="ently_navi-comment">不要</span></div></div>'],
      ['nanjpride.blog.jp','<div class="article-header"><div class="article-date-outer"><abbr class="updated">不要</abbr></div></div>'],
      ['negisoku.com','<div class="article-category-outer"><dl class="article-category"><dt>不要</dt></dl></div>'],
      ['hamusoku.com','<div class="article-category-outer"><dl class="article-category"><dt>不要</dt></dl></div>'],
      ['kanasoku.info','<div class="headrank2"><div class="headrank2_title">不要</div></div>'],
      ['taikankyohou.com','<div id="main-inner"><br><table><tr><td><ins class="adsbygoogle"></ins>不要</td></tr></table><br><article class="first-article"><time>本文の日付</time></article></div>'],
      ['world-fusigi.net','<section class="article_title_box1"><h1 class="article_title"><a href="/1">不要</a></h1><h1 class="article_title"><a href="/2">他記事への引用</a></h1></section>'],
      ['www.gadget2ch.com','<article class="post"><header><div class="date-tags"><span class="post-date"><time class="entry-date">不要</time></span></div></header></article>']
    ];
    return cases.map(([host,html])=>{
      const el=document.createElement('div');
      el.innerHTML=html+'<div class="t_b">'+html+'</div><section class="site-feedback-card">'+html+'</section>';
      removePublisherNavigation(el,'https://'+host+'/1');
      return [(el.textContent.match(/不要/g)||[]).length,el.textContent.includes('本文の日付'),el.textContent.includes('他記事への引用')];
    });
  });
  assert.deepEqual(frameControls,Array.from({length:8},(_,i)=>[2,i===5,i===6]));
  passed('PASS publisher dates, blank ad table, category strips and duplicate heading removed outside posts and comments only');
  const parallelBylines=await p.evaluate(()=>{
    const stamp='2026/12/27(日) 11:24:45.87 ID:abcde/fg';
    const nested='3 ：引用の人 ：'+stamp;
    const doc=new DOMParser().parseFromString('<div class="article-body-inner">'+
      '<div id="tbr6">6: <b>投稿者</b> '+stamp+'<br><b>最初</b></div>'+
      '<div id="tbr4">4: <b>別の人</b> '+stamp+'<div><div>'+nested+'</div><b>引用文</b></div></div>'+
      '<div id="tbr8">9: <b>別の人</b> '+stamp+'<br>番号の異なる例</div>'+
      '</div>','text/html');
    normalizeLegacyHeads(doc,'nwknews.jp');
    const sequence=threadParts(doc,'https://nwknews.jp/archives/123.html');
    formatPreparedReplies(doc.body);formatPreparedReplies(doc.body);
    const itai=new DOMParser().parseFromString('<div id="articlebody"><div class="blogbody">'+
        '<div class="main entry-content"><link>1 名前：読者 ：'+stamp+'<br><div><b>冒頭</b></div><a href="/a">出典</a></div>'+
        '<div class="mainmore"><div class="t_h">8: 著者 '+stamp+'</div><div class="t_b">後半</div></div></div></div>','text/html');
    normalizeLegacyHeads(itai,'itainews.com');
    const list=threadParts(itai,'https://itainews.com/archives/123.html');
    const world=new DOMParser().parseFromString('<div class="main_content_bgColor"><header>ロゴ</header>'+
      '<div class="article_box_upper"><div class="kiji_box"><article><img data-src="/cover.jpg"><div class="t_h">1</div><div class="t_b">冒頭</div></article></div></div>'+
      '<div class="OUTBRAIN">広告</div><div class="more_body"><div class="t_h">5</div><div class="t_b">末尾</div></div></div>','text/html');
    const kept=makeWorldFusigiBodyBundle(world);
    return [sequence.map(n=>n.num),doc.body.querySelectorAll('.reader-quote-byline').length,
      doc.body.querySelectorAll('[data-reader-head]').length,doc.body.textContent.includes('引用文'),
      list.map(n=>[n.num,n.body.textContent]),kept?.textContent,kept?.querySelectorAll('img').length];
  });
  assert.deepEqual(parallelBylines,[['6','4'],1,2,true,[['1','冒頭出典'],['8','後半']],'1冒頭5末尾',1]);
  passed('PASS first raw byline, split body and quoted older posts preserve reading order and independent numbers');
  const emptySource=await p.evaluate(()=>{
    const src='https://itaishinja.com/archives/14533.html';
    const raw=n=>'<div id="resid'+n+'"><span>'+n+'：投稿者：2026/12/24(木) 01:42:02.30 ID:abc<br></span><b><span>'+(n===3?'':'実文'+n)+'</span></b></div>';
    const doc=new DOMParser().parseFromString(raw(1)+raw(3)+raw(8)+'<div id="resid9"><span>9:</span><b></b></div>','text/html');
    const rec=threadParts(doc,src),out=rebuildNumberedThread(doc,rec,src);
    const stats=inspectThreadParts(out,rec,true);
    const original=out.querySelectorAll('[data-reader-head]').length;
    const seq=[...out.querySelectorAll('[data-reader-post]')].map(e=>e.textContent);
    out.querySelector('[data-reader-post="3"]').remove();
    try{inspectThreadParts(out,rec,true);return 'missing post accepted';}catch{}
    return [stats.source,stats.sourceEmpty,original,seq];
  });
  assert.deepEqual(emptySource,[2,['2'],3,['実文1','実文8']]);
  passed('PASS genuine empty source includes its own dated byline but cannot mask a missing next post');
  const numberedOnly=await p.evaluate(()=>{
    const src='https://kanasoku.info/archives/100.html';
    const marker=(n,cl,txt)=>'<div class="num">'+n+'</div><br><div class="'+cl+'">'+txt+'<br><br><br></div>';
    const part=(html)=>'<div class="article-body"><div class="article-body-inner">'+html+'</div></div>';
    const doc=new DOMParser().parseFromString('<article class="article">'+
      part('<img data-src="/photo.jpg">'+marker(1,'ic','冒頭')+marker(2,'aoo','次'))+
      '<aside>関連ニュース</aside>'+part('<div class="article-body-more">'+marker(21,'ako','続き')+
      marker(16,'tt','&gt;&gt;1 最後')+'</div>')+'</article>','text/html');
    removeTemplateFurniture(doc,src);
    const seq=threadParts(doc,src),out=makeKanasokuBundle(doc,src);
    const info=inspectThreadParts(out,seq,true);
    return [seq.map(n=>n.num),info.measured,out.querySelectorAll('img').length,out.textContent.includes('関連ニュース'),out.textContent.endsWith('最後')];
  });
  assert.deepEqual(numberedOnly,[['1','2','21','16'],4,1,false,true]);
  passed('PASS Kanasoku numbers without dates retain the whole discussion on both sides of a feed');
  const brokenPictures=await p.evaluate(()=>{
    const src='https://itaishinja.com/archives/14533.html';
    const pic='https://livedoor.blogimg.jp/itaishinja/imgs/1/2/12abd123.jpg';
    const photo=u=>'<a target="_blank" href="'+u+'"><img class="pict" hspace="5" alt="" border="0" width="500" src="'+u+'"></a>';
    function check(markup,url=src,wrap=''){
      const doc=new DOMParser().parseFromString('<div id="resid8"><span>8：名前：2026/12/09 09:01:02</span><b>前</b>'+
        (wrap?'<'+wrap+'>':'')+markup+(wrap?'</'+wrap+'>':'')+'後<a class="ref" href="/keep">参照</a></div>','text/html');
      const el=doc.getElementById('resid8'),before=el.innerHTML;
      const warnings=repairNestedPostPictures(doc,url,markup);
      const first=el.innerHTML;
      const again=repairNestedPostPictures(doc,url,markup);
      const images=[...el.querySelectorAll('img')].map(n=>[n.getAttribute('src'),n.closest('a')?.getAttribute('href')]);
      return [images,el.textContent.split('09:01:02').at(-1),warnings.map(w=>[w.media_type,w.failed_url,w.required_reply,w.completed]),
        first===el.innerHTML&&again.length===0,el.querySelector('.ref')?.getAttribute('href'),before===first];
    }
    const nested=photo(photo(pic)),empty=photo(photo(''));
    return [pic,src,check(nested),check(empty+'次'+nested+'続'+empty),
      [check(nested,'https://other.test/'),check(nested,src,'blockquote'),check(photo(pic)+photo(pic)),
       check(nested.replace(pic,'https://example.test/keep.png')),check(nested.replace('alt=""','alt="図"')),
       check(nested.replace('"></a>"><img','"></a>">保護<img')),check(photo(photo('https://other.test/1.jpg'))),check(nested.replaceAll('hspace="5"','hspace="4"'))].map(x=>x[5])];
  });
  const [repairedURL,reportedPage,fixedPhoto,emptyPhoto,untouchedPhoto]=brokenPictures;
  assert.deepEqual(fixedPhoto,[[[repairedURL,repairedURL]],'前後参照',[],true,'/keep',false]);
  passed('PASS duplicated nested post picture restores a single working link at the same position');
  const sourceMissing=['image',reportedPage,true,false];
  assert.deepEqual(emptyPhoto,[[[repairedURL,repairedURL]],'前元記事に画像URLがありません次続元記事に画像URLがありません後参照',[sourceMissing,sourceMissing],true,'/keep',false]);
  passed('PASS missing publisher image URLs remain explicit, ordered and incomplete on replay');
  assert.deepEqual(untouchedPhoto,[true,true,true,true,true,true,true,true]);
  passed('PASS keep ordinary pictures, partial templates, different links, captions, quotes and other publishers');
  const verifiedPromos=await p.evaluate(()=>{
    const article='https://itaishinja.com/archives/14533.html';
    const link='https://itaishinja.com/archives/%3Ca%20target=';
    const banner='/prepared/assets/34c5c046e1865f84d6a20dbee33e89eacabfcabc07afb4077268c62ca5ed0325.jpg';
    const book='/prepared/assets/f8a0742354ac1fe1b041fb1cb2fb918838685819321010e1671753d1ca1e3541.jpg';
    const ok=book.replace('f8a0','f8a1');
    const reply=src=>'<a target="_blank" href="'+src+'"><img class="pict" hspace="5" alt="" border="0" width="500" src="'+src+'"></a>';
    const nested=reply(reply('https://livedoor.blogimg.jp/itaishinja/imgs/f/4/f4ccc01c.jpg'));
    const doc=new DOMParser().parseFromString('<div id="resid33">前'+nested+'続き<img src="/ordinary.jpg"></div>','text/html');
    const warnings=repairNestedPostPictures(doc,article,nested);
    const legacy=src=>'<a href="'+link+'">'+(src?'<img src="'+src+'">':'')+'</a>"&gt;<a class="prepared-image-fallback" href="'+link+'">画像を取得できません（元画像を開く）</a>"&gt;';
    const old=document.createElement('div');
    old.innerHTML='<div data-reader-post="3">前'+legacy(banner)+'中'+legacy('')+'後</div>'+
      '<section class="jin-reaction-fallback-aa"><img src="'+book+'" alt="やる夫AA"><img src="'+ok+'" alt="やる夫AA"></section>'+
      '<div data-reader-post="9"><a href="/review"><img src="'+book+'">書評</a></div>'+
      '<div class="site-feedback-card"><img src="'+banner+'">感想</div>';
    repairStoredImageNotices(old);
    const once=old.innerHTML;repairStoredImageNotices(old);
    const body=document.createElement('article');
    const raw=new DOMParser().parseFromString('<h3>＜ネットでの反応＞</h3><p>前後の反応を残して検証する読者の本文です。</p>'+
      '<a href="https://www.amazon.co.jp/exec/obidos/ASIN/B012345678/archive-22/ref=nosim/"><img src="https://livedoor.blogimg.jp/jin115/imgs/9/9/99112233.jpg"></a>'+
      '<a href="https://www.amazon.co.jp/dp/B012345678"><img src="https://livedoor.blogimg.jp/jin115/imgs/a/a/aabbccdd.jpg"></a>'+
      '<img src="https://livedoor.blogimg.jp/jin115/imgs/c/c/ccddddaa.gif">','text/html');
    restoreJin115ReactionFallback(body,raw,'https://jin115.com/archives/100.html');
    return [[doc.body.textContent,doc.images.length,warnings.length],
      [old.textContent,old.querySelectorAll("img").length,old.querySelectorAll("a").length,once===old.innerHTML,old.querySelector('.jin-reaction-fallback-aa img')?.getAttribute('src')===ok],
      [...body.querySelectorAll('img')].map(el=>['99112233','aabbccdd','ccddddaa'].find(t=>el.src.includes(t)))];
  });
  assert.deepEqual(verifiedPromos[0],['前続き',1,0]);
  passed('PASS suppress the verified cross-promotion inside an exact duplicated template, retain adjacent photos');
  assert.deepEqual(verifiedPromos[1],['前中元記事に画像URLがありません後書評感想',3,1,true,true]);
  passed('PASS immutable cache repairs preserve reviews and comments while dropping two scoped banner copies');
  assert.deepEqual(verifiedPromos[2],['aabbccdd','ccddddaa']);
  passed('PASS do not resurrect an affiliate cover when restoring reaction pictures, retain ordinary citations and art');
  assert.deepEqual(await p.evaluate(()=>{
    const pic='/prepared/assets/34c5c046e1865f84d6a20dbee33e89eacabfcabc07afb4077268c62ca5ed0325.jpg';
    const link='https://itaishinja.com/archives/42.html';
    return [isReaderRankingThumb(pic,link),isReaderRankingThumb(pic+'2',link),
      isReaderRankingThumb(pic,'https://notitaishinja.com/archives/42.html'),isReaderRankingThumb(pic,'')];
  }),[true,false,false,false]);
  passed('PASS known ranking image cannot reappear via the article thumbnail on its original host');
  const oldEscapes=await p.evaluate(()=>{
    const doc=new DOMParser().parseFromString('<div id="resid8"><span>8: <span>&amp;#21517;&amp;#21069;&amp;#60;</span> 2026/11/23(月) 18:57:21.90</span><b><span>&amp;#21517;&amp;#21069;</span></b></div>','text/html');
    normalizeLegacyHeads(doc,'itaishinja.com');
    return [doc.querySelector('#resid8 > span > span').textContent,doc.querySelector('b').textContent];
  });
  assert.deepEqual(oldEscapes,['名前&#60;','&#21517;&#21069;']);
  passed('PASS second encoding layer handled only on author labels and never interpreted as markup');
  const widgets=await p.evaluate(()=>{
    const samples=[
      ['vippers.jp','<div class="articleHeader"><p class="comment">外枠</p></div>'],
      ['inutomo11.com','<header class="article-header"><div class="article-header-inner"><div class="article-header-top"><ul class="article-header-category"><li>外枠</li></ul></div></div></header>'],
      ['goldennews.blog.jp','<div class="radius5px"><div class="article-title"><a href="/42">外枠</a></div></div>'],
      ['akb48matomemory.com','<div class="popular-header"><ul class="nav-popular-list"><li>外枠</li></ul></div>'],
      ['onecall2ch.com','<div class="article-body-inner"><div class="selector00"><a href="https://2ch-c.net/1">外枠</a></div></div>'],
      ['news30over.com','<div id="main"><div class="column-inner"><div class="toptitle">外枠</div></div></div>'],
      ['watch2chan.com','<div class="breadcrumb"><div class="breadcrumb-item">外枠</div></div>'],
      ['anihatsu.com','<div class="article-body-more"><div><b>厳選オススメ記事</b><a href="https://2ch-c.net/1">外枠</a><a href="https://2ch-c.net/2">リンク</a></div></div>'],
      ['footballnet.2chblog.jp','<div class="right-container-ads"><div class="sidewrapper"><div class="sidetitle">外枠</div></div></div>']
    ];
    return samples.map(([host,html])=>{
      const root=document.createElement('div');
      root.innerHTML=html+'<div class="t_b">'+html+'</div><div class="site-feedback-card">'+html+'</div><p>通常の関連記事という文章</p>';
      removePublisherNavigation(root,'https://'+host+'/42');
      return [(root.textContent.match(/外枠/g)||[]).length,root.textContent.includes('通常の関連記事')];
    });
  });
  assert.deepEqual(widgets,Array.from({length:9},()=>[2,true]));
  passed('PASS nine more inspected publisher controls removed without discarding reader comments, posts or free text');
  const splitLead=await p.evaluate(()=>{
    const head='1: <span>空</span><span>2026/12/01(火) 12:34:56 ID:aa</span>';
    const photo='<a href="/normal.jpg"><img src="/normal.jpg" class="pict"></a>';
    const story='本文の一行です。'.repeat(29);
    const check=(host,css,html)=>{
      const address='https://'+host+'/archives/234.html';
      const d=new DOMParser().parseFromString('<article class="article"><div class="article-body"><div class="'+css+'">'+html+
        '<div class="t_h">12: <span>雲</span>2026/12/01(火) 12:36:17 ID:b</div><div class="t_b">次</div></div></div></article>','text/html');
      removeTemplateFurniture(d,address);
      const posts=threadParts(d,address),first=posts[0];
      return [posts.map(r=>r.num),first.label.includes('ID:aa'),first.body.textContent.includes(story),
        first.body.querySelectorAll('img').length,d.querySelectorAll('img').length,d.body.textContent.includes('独立した見出し')];
    };
    const lead='<div class="t_h"><b><span><br><span>独立した見出しです<br></span></span></b><br>'+head+'</div>';
    return [
      check('www.akb48matomemory.com','article_body_more',lead+'<div class="t_b">'+story+'</div>'),
      check('chaos2ch.com','article-body-inner','<div>'+photo+'<br></div<div class="t_h">'+head+'</div><div class="t_b">'+photo+'</div>'),
      check('nwknews.jp','article-body-inner','<div class="t_h">'+head+'</div><div class="t_h"><span><div><p>'+story+'</p></div>'+photo+
        '</span></div><div class="t_b"><blockquote class="twitter-tweet"></blockquote>'+photo+'</div>')
    ];
  });
  assert.deepEqual(splitLead,[[['1','12'],true,true,0,0,true],[['1','12'],true,false,1,2,false],[['1','12'],true,true,2,2,false]]);
  passed('PASS mixed lead headers keep the title, cover and two-part opening post separate from the next post');
  const protectedNav=await p.evaluate(()=>{
    const samples=[
      ['anihatsu.com','<div class="article-header-inner"><div class="article-header-top"><span class="article-header-category-kobetu">外枠</span></div></div>'],
      ['pokemon-goh.doorblog.jp','<div class="article-header-inner-k"><div class="article-header-top"><time class="article-header-date">外枠</time></div></div>'],
      ['footballnet.2chblog.jp','<div class="topArticle"><div class="pankuzu">外枠</div></div>'],
      ['news30over.com','<div class="mainmore"><div class="fb-box"><div class="fb-box-text">外枠</div></div></div>'],
      ['anige-sokuhouvip.com','<div class="entry-body3"><div class="komentitiran">外枠</div></div>'],
      ['kyousoku.net','<div class="article-body-inner"><p class="today">外枠</p><ul class="pickup1"></ul></div>'],
      ['watch2chan.com','<header class="entry-header"><div class="eye-catch-wrap display-none"><img class="eye-catch-image">外枠</div></header>'],
      ['ideal2ch.livedoor.biz','<article class="article"><h1 class="sita-rss">外枠</h1></article>'],
      ['onecall2ch.com','<article class="article"><div class="name2">最新記事 外枠</div></article>'],
      ['akb48matomemory.com','<div class="popular-header"><ul class="nav-popular-list"><li>1日 3日 7日 外枠</li></ul></div>']
    ];
    return samples.map(([host,html])=>{
      const root=document.createElement('div');
      root.innerHTML=html+'<div class="t_b">'+html+'</div><div class="site-feedback-card">'+html+'</div><p>1日 3日 7日</p><img class="eye-catch-image" alt="写真">';
      removePublisherNavigation(root,'https://'+host+'/42');
      return [(root.textContent.match(/外枠/g)||[]).length,root.textContent.endsWith('1日 3日 7日'),!!root.querySelector('img[alt="写真"]')];
    });
  });
  assert.deepEqual(protectedNav,Array.from({length:10},()=>[2,true,true]));
  passed('PASS menus, hidden covers and ranking links distinguished from the same content in replies and comments on ten sites');
  const sizes=await p.evaluate(async()=>{
    const original=window.fetch;
    try{
      const asset='/prepared/assets/'+'a'.repeat(64)+'.gif';
      window.fetch=async()=>new Response(JSON.stringify({path:asset,width:209,height:353}));
      const img=document.createElement('img');
      img.dataset.preparedSize='1x1';
      const value=el=>{preserveAssetSize(el);return el.dataset.preparedSize||null};
      const unverified=value(img);
      img.dataset.preparedGif=await prepareAsset('https://example.test/dimension-check.gif');
      const verified=value(img);
      window.fetch=async()=>new Response(JSON.stringify({path:asset.replace('aaa','bbb'),width:40960,height:1}));
      img.dataset.preparedGif=await prepareAsset('https://example.test/abnormal-check.gif');
      return [unverified,verified,value(img)];
    }finally{window.fetch=original}
  });
  assert.deepEqual(sizes,[null,'209x353',null]);
  passed('PASS reserve the intrinsic size only from verified local media for a GIF with a different poster');
  const publicity=await p.evaluate(()=>{
    const label='中間おすすめ記事（記事の続きは下にあります）';
    const box='https://newmofu.doorblog.jp/archives/8.html?url=9';
    const links='<a href="'+box+'">他の記事への誘導1</a><a href="https://2ch-c.net/?gt=1&amp;eid=10">他の記事への誘導2</a>';
    const mid='<span><span><b>'+label+'</b></span></span><br><div class="t_h t_i">'+links+'</div>';
    const page='<div class="t_b">投稿の前半'+mid+'投稿後半です。</div>'+
      '<div class="t_b">次の投稿です。</div><div class="site-feedback-card">'+mid+'</div>';
    function run(host,html){
      const root=document.createElement('article');
      root.innerHTML=html;
      const before=root.textContent;
      for(let i=0;i<2;i++)removePublisherNavigation(root,'https://'+host+'/archives/12.html');
      return [root.firstElementChild?.textContent||'',root.querySelectorAll('a').length,
        root.lastElementChild?.textContent||'',root.querySelectorAll('img').length,before===root.textContent];
    }
    const chosen=run('akb48matomemory.com',page);
    const samples=[
      ['news4vip.livedoor.biz','<div><h5>コメントの投稿</h5></div>'],
      ['watch2chan.com','<article><div><div>人気記事画像RSS</div></div></article>'],
      ['anihatsu.com','<article><div>おすすめサイトの人気記事</div></article>'],
      ['openworldnews.net','<section><h3>📌関連記事</h3></section>'],
      ['world-fusigi.net','<div class="out_link"><p>こんな記事も読まれています！</p></div>'],
      ['kasemato.net','<article><h3><font>こちらもおすすめ！</font></h3></article>'],
      ['news30over.com','<div><p class="honjitsu">本日注目の話題！</p></div>']
    ];
    const modules=samples.map(([host,code])=>{
      const quote='<blockquote>'+code+'</blockquote>';
      const result=run(host,code+quote);
      return !result[0]&&result[2].length>0&&run(host,'<div data-reader-post="1">'+code+'</div>')[4]&&
        run('unrelated.test',code)[4]&&run(host,'<div class="site-feedback-card">'+code+'</div>')[4];
    });
    const common='同じ語句を使った反応であっても、複数人の投稿や記事の続きは残す。'.repeat(4);
    const later='後半に初めて登場する本文';
    const tail='<section class="jin-reaction-tail"><p>'+common+'</p><p>'+later+
       '</p><a href="https://example.test/2">欠けていた出典</a><img data-src="2.png"></section>';
    const root=document.createElement('div');
    root.innerHTML='<p>'+common+'</p><p>'+common+'</p>'+tail;
    mergeJinReactions(root);
    const recovered=[root.textContent.split(common).length-1,root.textContent.includes(later),
      root.querySelectorAll('img').length,root.querySelector('a')?.textContent];
    const pair=n=>'<font><b>定型の案内'+n+'</b></font><br><b><a href="https://jin115.com/archives/'+n+
      '.html">ほかの記事へのリンクだけを含む連続した定型の案内です</a></b><br>';
    const footer=pair(1)+pair(2)+pair(3);
    const old=run('jin115.com','<p>本文</p>'+footer+'<blockquote>'+footer+'</blockquote>');
    return {modules,chosen:[chosen[0],chosen[1],chosen[2].includes(label)],other:run('x.test',page)[4],
      editorial:run('akb48matomemory.com',page.replaceAll('?url=9',''))[4],
      recovered,kept:[old[0],old[1],run('jin115.com',pair(1))[1]]};
  });
  assert.deepEqual(publicity.chosen,['投稿の前半投稿後半です。',2,true]);
  assert.ok(publicity.other&&publicity.editorial);
  passed('PASS remove only the scoped in-reply recommendation bundle and keep the same words and links in reader comments');
  assert.deepEqual(publicity.modules,Array(7).fill(true));
  passed('PASS remove publisher widgets on seven article layouts while preserving the same phrases inside posts and quotes');
  assert.deepEqual(publicity.recovered,[2,true,1,'欠けていた出典']);
  passed('PASS preserve a distinct reaction, picture and citation after repeated lead text without merging equal reader replies');
  assert.deepEqual(publicity.kept,['本文',3,1]);
  passed('PASS suppress a repeated related footer without stripping sources in quotes or an isolated article link');
  const legacyBoxes=await p.evaluate(()=>{
    function run(host,html,source=false){
      const root=source?document.implementation.createHTMLDocument(''):document.createElement('article');
      (source?root.body:root).innerHTML=html;
      for(let i=0;i<2;i++)removePublisherNavigation(root,'https://'+host+'/archives/28.html');
      return [(source?root.body:root).textContent,root.querySelectorAll('.reader-editor-heading').length,
              root.querySelectorAll('img').length,root.querySelectorAll('a').length];
    }
    const byline='<div>1001: <span>以下名無しさんに代わりまして管理人がお伝えします</span>'+
      '<span>2026/12/27(？) 12:00:00 ID:234</span></div>';
    const heading='<span><b>現在よく読まれている記事：</b></span>';
    const first=byline+'<br>管理人の見解<img src="chart.png">';
    const second=byline+'<br><!-- footer -->'+heading;
    const publisher='kasemato.net';
    const result=run(publisher,first+second+'<div class="site-feedback-card">'+second+'</div>');
    const noise='<div class="check"><div class="rsslink">'+'<b>☆<br></b>'.repeat(47)+
      '<div data-reader-post="1">'+'★<br>'.repeat(5)+'最初のレス<img src="image.png"></div></div></div>';
    const id='inazumanews2.com';
    const author='<span>1001</span><span>：</span><div><span><b>おすすめ記事をお送りします</b></span></div>'+
      '<span>202X/XX/XX(X) 00:00:.00 ID:000</span>';
    const post='<div class="t_b">'+author+'本文</div>';
    const url='https://www.amazon.co.jp/dp/14?tag=test';
    const link=text=>'<a href="'+url+'">'+text+'</a>';
    const sale='<div><p>'+link('作品の名前')+'</p><p>価格: ￥1200</p><p>ポイント: 50 (4%)pt</p><p>'+link('Amazonで見る')+'</p></div>';
    const art=sale.replace('価格: ￥1200','自分が読んで気づいたこと').replace('ポイント: 50 (4%)pt','後半も紹介する。');
    const product='https://www.amazon.co.jp/gp/product/14?tag=test&amp;creativeASIN=14&amp;linkId=8';
    const vip='<div><a href="'+product+'">作品</a><a href="/nsq.html">別の記事</a></div>';
    const shelf='<blockquote><span>'+link('<img src="cover.png">')+'</span><span>'+link('作品名')+
      '</span><span>'+link('購入')+'</span></blockquote>';
    const inArticle=sale+art+'<div data-reader-post="1">'+sale+'</div>';
    const inQuote=vip+'<blockquote>'+vip+'</blockquote>';
    return {before:[run(publisher,inArticle,true)[3],run('news4vip.livedoor.biz',inQuote,true)[3]],
      byline:[result[0].split('1001:').length-1,result[0].includes('管理人の見解'),...result.slice(1)],
      stars:run(id,noise),elsewhere:run('example.test',noise)[0].startsWith('☆'),
      plain:run(id,'☆<br>'.repeat(4)+'評価')[0],
      end:run('akb48matomemory.com',author+post)[0]===run('akb48matomemory.com',post)[0],
      comment:run('akb48matomemory.com',post)[0].includes('1001'),
      sale:run(publisher,inArticle),
      vip:run('news4vip.livedoor.biz',inQuote),
      shelf:run('lifehack2ch.livedoor.biz',shelf+'<div class="comment-body">'+shelf+'</div>')};
  });
  assert.deepEqual(legacyBoxes.byline,[2,true,1,1,0]);
  passed('PASS keep a real editorial byline with its picture and a reader quote; drop only the matching sponsored heading');
  assert.deepEqual(legacyBoxes.stars,['★★★★★最初のレス',0,1,0]);
  assert.ok(legacyBoxes.elsewhere&&legacyBoxes.plain==='☆☆☆☆評価');
  passed('PASS delete the empty RSS feed prefix and preserve stars in the first post, short ratings and other sites');
  assert.ok(legacyBoxes.end&&legacyBoxes.comment);
  passed('PASS delete the placeholder date and split footer banner only outside actual posts');
  assert.deepEqual(legacyBoxes.before,[4,2]);
  assert.deepEqual(legacyBoxes.sale,[
    '作品の名前自分が読んで気づいたこと後半も紹介する。Amazonで見る作品の名前価格: ￥1200ポイント: 50 (4%)ptAmazonで見る',0,0,0]);
  assert.deepEqual(legacyBoxes.vip,['作品別の記事',0,0,1]);
  assert.deepEqual(legacyBoxes.shelf,['作品名購入',0,1,3]);
  passed('PASS distinguish three stored affiliate card structures from editorial text and quoted products');
  const gone=await p.evaluate(async()=>{
    const src='https://richlink.blogsys.jp/embed/a1111111-2222-3333-4444-555555555555';
    const news='https://news.yahoo.co.jp/articles/example';
    const doc=new DOMParser().parseFromString('<div class="article-body"><div class="article-text">'+
      '<a href="'+news+'">ニュースの出典</a><br><iframe src="'+src+'"></iframe> 続きの段落</div></div>','text/html');
    await recoverNewsQuotes(doc,'https://footballnet.2chblog.jp/archives/123456.html',
      async url=>({finalUrl:url,text:'<div class="ogp-body"><div class="ogp-box"><div class="ogp-sub-error">'+
        'リンク先のページが見つかりません</div></div></div>'}));
    const note=readerQuoteWarnings.get(doc)?.[0];
    return [doc.querySelector('a')?.href===news,doc.body.textContent.includes('続きの段落'),
      !!doc.querySelector('iframe'),note?.failed_url===src,note?.completed,note?.required_reply,note?.reason];
  });
  assert.deepEqual(gone,[true,true,false,true,false,true,'配信元の引用カードにリンク先なし（削除・掲載終了の可能性）']);
  passed('PASS classify an unavailable citation returned with HTTP 200 while preserving the neighbouring news source');
  const richer=await p.evaluate(async()=>{
    const make=s=>new DOMParser().parseFromString(s,'text/html');
    const src=k=>'https://richlink.blogsys.jp/embed/'+String(k).padStart(8,'0')+'-1111-2222-3333-444444444444';
    const frame=k=>'<iframe src="'+src(k)+'"></iframe>';
    const wrap=s=>'<div class="article-body"><div class="article-body-inner"><div class="article-text">'+s+'</div></div></div>';
    const card=(host='news.yahoo.co.jp',pic='newsatcl-pctr.c.yimg.jp/a.jpg')=>
      '<div class="ogp-body"><a href="https://'+host+'/a" class="ogp-link"><span style="background-image:url(https://'+pic+')" class="ogp-image"></span>'+
      '<div class="ogp-box"><span class="ogp-title">見出し</span><span class="ogp-sub">根拠を詳しく</span></div><script>document.body.remove()</script></a></div>';
    let calls=0;
    async function load(host,source,read=u=>({finalUrl:u,text:card()})){
      const doc=make(source);
      try{
        await recoverNewsQuotes(doc,'https://'+host+'/archives/123.html',u=>{calls++;return read(u);});
      }catch(e){return String(e.message);}
      return doc;
    }
    const first='<div class="t_b">冒頭<a href="/x">'+frame(1)+'</a>'+frame(1)+'最後</div>';
    const doc=await load('footballnet.2chblog.jp',wrap(first+'<div class="t_b">'+frame(1)+'</div><aside>'+frame(2)+'</aside>'));
    const rows=[...doc.querySelectorAll('.t_b')].map(r=>[r.textContent,r.querySelectorAll('img').length,r.querySelectorAll('a > blockquote,script,iframe').length]);
    const full=[calls,rows,doc.querySelectorAll('aside iframe').length];
    const miss=await load('nanjpride.blog.jp',wrap(first),u=>({finalUrl:u,text:'<b>見つかりません</b>'}));
    const gone=readerQuoteWarnings.get(miss);
    const redir=await load('kasemato.net',wrap(frame(3)),u=>({finalUrl:u+'?r',text:card()}));
    const lost=[gone.length,gone[0].required_reply,gone[0].completed,gone[0].failed_url===src(1),
      miss.querySelector('a[href]')?.href===src(1),readerQuoteWarnings.get(redir)?.length,redir.querySelectorAll('img').length];
    const group=s=>'<article><section id="maintext">'+s+'</section></article>';
    const stores=await load('openworldnews.net',group('発表'+frame(1)+frame(2)+frame(3)+frame(4)+frame(5)+'感想'),
      u=>({finalUrl:u,text:card(['store.playstation.com','openworldnews.net','store.steampowered.com','store.rwear.jp','news.yahoo.co.jp'].find((_,k)=>u===src(k+1)))}));
    const cap=await load('openworldnews.net',group(Array.from({length:13},(_,k)=>frame(k)).join('')));
    const extra=[stores.body.textContent,stores.querySelectorAll('img').length,stores.querySelectorAll('iframe').length,/上限/.test(cap)];
    const hostile=await load('footballnet.2chblog.jp',wrap(frame(5)+frame(6).replace('blogsys.jp','blogsys.jp.example.com')),
      u=>({finalUrl:u,text:card('news.yahoo.co.jp','news-pctr.c.yimg.jp.example.com/b.jpg')}));
    const ext=await load('nanjpride.blog.jp',wrap('<div class="t_b">'+frame(4)+'</div>'),
      u=>({finalUrl:u,text:card('news.yahoo.co.jp','news-pctr.c.yimg.jp/'+'a'.repeat(61)+'==')}));
    const origin=[hostile.querySelectorAll('img').length,hostile.querySelectorAll('iframe').length,
      hostile.querySelectorAll('blockquote').length,ext.querySelectorAll('img').length];
    // A citation outside .t_b used to lose its headline in both later
    // promotion passes. The same-looking unverified link must not opt out.
    const official=await load('kasemato.net',wrap(frame(2)),u=>({finalUrl:u,text:card('watchcharts.com','cdn.watchcharts.com/logo/apple-touch-icon.png')}));
    const copy=official.querySelector('.article-body-inner').cloneNode(true);
    const following=document.createElement('p');following.textContent='続きの本文を最後まで保持する。'.repeat(40);
    copy.append(following);
    const base='https://kasemato.net/archives/123.html';
    removeMidArticleExternalCards(copy,base);
    removeMidArticleLinkModules(copy,base);
    const a=copy.querySelector('blockquote > a');
    const verified=[a?.textContent,a?.href,copy.querySelectorAll('img').length,!!a&&isResolvedCitation(a,base)];
    if(a){a.textContent='無関係なおすすめ';verified.push(isResolvedCitation(a,base));}
    const media=await load('openworldnews.net',group(frame(2)+'参考資料置き場<br>'+frame(1)+frame(2)+frame(3)+frame(4)),
      u=>({finalUrl:u,text:u===src(1)?card('store.steampowered.com','clan.fastly.steamstatic.com/test.png').replace('.com/a"', '.com/news/app/123/view/456"'):
        u===src(2)?card('prtimes.jp').replace('.jp/a"','.jp/main/html/rd/p/123.456.html"'):
        u===src(3)?card('www.satofull.jp').replace('.jp/a"','.jp/products/detail.php"'):card('store.playstation.com')}));
    const articleLinks=[media.body.textContent,media.querySelectorAll('img').length,media.querySelectorAll('a').length];
    const splitSource=async fake=>{
      const url='https://footballnet.2chblog.jp/archives/555.html';
      const header=n=>'<div class="t_h">'+n+': 記者 2026/12/24(木) 05:01:02 ID:a</div>';
      const doc=make(wrap(header(1)+'<div><span><a href="https://news.yahoo.co.jp/articles/1">出典</a><br>'+
        (fake?'<blockquote><img src="https://newsatcl-pctr.c.yimg.jp/a.jpg"></blockquote>':frame(1))+
        '</span></div><br><div class="t_b">冒頭の本文</div>'+header(5)+'<div class="t_b">次の返信</div>'));
      await recoverNewsQuotes(doc,url,u=>({finalUrl:u,text:card()}));
      removeTemplateFurniture(doc,url);
      return threadParts(doc,url).map(r=>[r.num,r.body.textContent.trim(),r.body.querySelectorAll('img').length]);
    };
    const split=[await splitSource(false),await splitSource(true)];
    return {full,lost,extra,origin,verified,articleLinks,split};
  });
  assert.deepEqual(richer.split,[
    [['1','出典見出し根拠を詳しく冒頭の本文',1],['5','次の返信',0]],
    [['5','次の返信',0]]]);
  passed('PASS recover a split first reply with a verified citation while rejecting unrelated photos in the same slot');
  assert.deepEqual(richer.full,[1,[['冒頭見出し根拠を詳しく最後',1,0],['見出し根拠を詳しく',1,0]],1]);
  passed('PASS restore an article citation at its original position, once per post and preserve a second reply');
  assert.deepEqual(richer.lost,[1,true,false,true,true,1,0]);
  passed('PASS a missing or redirected source remains visible, incomplete and eligible for retry');
  assert.deepEqual(richer.extra,['発表見出し根拠を詳しく感想',1,0,true]);
  assert.deepEqual(richer.origin,[0,1,1,1]);
  assert.deepEqual(richer.articleLinks,['参考資料置き場見出し根拠を詳しくプレスリリース',1,2]);
  assert.deepEqual(richer.verified,['見出し','https://watchcharts.com/a',0,true,false]);
  passed('PASS separate store cards from quotations and limit lookups to verified frames and paired media origins');
  const furniture=await p.evaluate(()=>{
    function render(host,markup){
      const root=document.createElement('div');root.innerHTML=markup;
      for(let i=0;i<2;i++)removePublisherNavigation(root,'https://'+host+'/archives/1.html');
      return root;
    }
    const frame='<iframe src="/nsq.html"></iframe>';
    const link='<a href="/nsq.html" data-required-media="1">埋め込みを開く</a>';
    const reply=render('news4vip.livedoor.biz','<div class="t_b">'+link+frame+'本文<a href="/nsq.html">自分のリンク</a>'+
      '<iframe src="/watch"></iframe></div><div><div>Follow Me!</div><span><a href="#top">このページの上へ</a></span><div>│</div></div>'+
      '<div class="site-feedback-card">'+link+'</div>');
    const count='<li><a href="/archives/1.html#comments">Comment(104)</a></li>';
    const thread=render('nwknews.jp','<ul>'+count+count.replace('1.html','2.html')+'</ul><div class="t_b"><ul>'+count+'</ul></div>');
    const shop='<section><h3>🛒 在庫・価格をチェックしてみる</h3><h3>関連記事の感想</h3></section>';
    const cta=render('openworldnews.net',shop+'<blockquote>'+shop+'</blockquote>');
    const before='<div><a href="/">TOP</a> &gt;&gt;</div>';
    const crumbs=render('footballnet.2chblog.jp',before+'<article>本文<hr color="green" size="1"></article><blockquote>'+before+'</blockquote>');
    const note='<p>コメント1げっとおおおお≡≡≡≡≡≡</p><p>誹謗中傷な投稿内容には訴訟リスクが発生します。自己責任でお願いします。</p>';
    const posting=render('lifehack2ch.livedoor.biz',note+'<h3>みんなが見てる</h3><div class="comment-body">'+note+'</div>');
    return [[reply.textContent,reply.querySelectorAll('iframe').length,reply.querySelectorAll('.t_b a').length],
      [thread.querySelectorAll('li').length,cta.querySelectorAll('h3').length,crumbs.querySelectorAll('a').length,
       crumbs.querySelectorAll('.reader-post-divider').length,posting.querySelectorAll('p').length,posting.querySelectorAll('h3').length]];
  });
  assert.deepEqual(furniture[0],['本文自分のリンク埋め込みを開く',1,1]);
  passed('PASS drop only the publisher form frame or its legacy placeholder, keep inline videos and comments');
  assert.deepEqual(furniture[1],[2,3,1,1,2,0]);
  passed('PASS trim standalone navigation, comment counter and store hints, preserving quotes and reader text');
  const hiddenAssembly=await p.evaluate(()=>{
    const frame=document.createElement('article');
    frame.hidden=true;
    const root=document.createElement('div');
    frame.append(root);
    document.body.append(frame);
    const anchor=path=>'<a href="https://example.test/'+path+'">動画</a>';
    const markup='<div data-reader-post="9">'+anchor('v1.mp4')+'<span hidden>'+anchor('v2.mp4')+'</span></div>'+
      '<div aria-hidden="true">'+anchor('v3.webm')+'</div><div class="ads">'+anchor('v4.mp4')+'</div>'+
      '<div data-reader-post="19">'+anchor('v5.webm')+'</div>';
    root.innerHTML=markup;
    const wanted=repairPreparedVideoLinks(root);
    const where=selector=>[...root.querySelectorAll(selector)].map(el=>el.closest('[data-reader-post]')?.dataset.readerPost);
    const before=where('video');
    root.innerHTML=markup;
    bindReaderVideos(root,{videos:[]});
    frame.hidden=false;
    const shown=where('.prepared-video');
    frame.remove();
    return [wanted.size,before,shown];
  });
  assert.deepEqual(hiddenAssembly,[2,['9','19'],['9','19']]);
  passed('PASS hidden reader shell does not block the article MP4 and WebM while embedded ads stay excluded');
  const postCases=await p.evaluate(()=>{
    function render(host,middle){
      const root=new DOMParser().parseFromString('<article>'+middle+
        '<div class="t_h">109: 後 16:44</div><div class="t_b">結びの記事本文を途中で切り捨てないために十分な長さの段落を後ろに置きます。'.repeat(1)+
        '追加の最終部分です。'.repeat(20)+'</div></article>','text/html');
      const link='https://'+host+'/archives/1278.html';
      removeTemplateFurniture(root,link);
      const posts=threadParts(root,link);
      const cleaned=sanitize(root.querySelector('article'),link);
      removeGenericArticleNoise(cleaned,link);
      removeMidArticleExternalCards(cleaned,link);
      unlinkShopTargets(cleaned,link);
      compactWhitespace(cleaned);
      const post=cleaned.querySelector('[data-reader-post="1"]');
      return [posts.length,post?.textContent.includes('原文')||false,
        post?.querySelectorAll('img').length||0,post?.querySelectorAll('[data-imgur-preserve]').length||0,
        cleaned.querySelectorAll('a[href*="amazon" i],a[href*="afl.rakuten" i],a[href*="2ch-c.net"],a[href*="cl-3.net"]').length];
    }
    const photo=n=>'<a href="https://livedoor.blogimg.jp/source/'+n+'.png"><img class="image pict" src="https://livedoor.blogimg.jp/thumb/'+n+'.png"></a>';
    const heading='<div class="t_h">11: 投稿者 2026/12/28 16:12 ID:sid</div>';
    const block=(body,tag='div')=>heading+'<'+tag+' class="t_b">'+body+'</'+tag+'>';
    const embed=n=>'<blockquote class="imgur-embed-pub" data-id="'+n+'"></blockquote>';
    return [
      render('burusoku-vip.com',block('<div>原文'+Array.from({length:12},(_,i)=>photo(i)).join('<br>')+'</div>')),
      render('itsoku.org',heading+'<p>原文<br><a href="https://news.test/archives/17358.html">報道へのリンク記事見出し</a></p>'),
      render('itsoku.org',heading+'<p>原文<br><a href="https://link.amazon/example">https://amazon.co.jp/dp/example</a></p>'),
      render('ideal2ch.livedoor.biz',block('原文<a href="https://hb.afl.rakuten.co.jp/test/">https://hb.afl.rakuten.co.jp/test/</a>')),
      render('www.negisoku.com',block('')+photo(1)+'<br>'+photo(2)+'<br>'),
      render('inutomo11.com',block('')+'<div class="imgur-container">'+embed('Img1111')+'</div>'),
      render('chomangasokuho.blog.jp',block(embed('Img1111')+embed('Img2222'))),
      render('anihatsu.com',block('<div class="pickup-link">'+'<li><a href="https://2ch-c.net/1">外部からのお知らせ</a></li>'.repeat(8)+'</div>')),
      render('www.news30over.com','<noscript>'+block('<a href="https://cl-3.net/1">外部からのお知らせ</a><br>'.repeat(8))+'</noscript>'),
      render('www.news30over.com',block('原文内のリンクです<a href="https://news.test/article/38">情報源</a>')),
    ];
  });
  assert.deepEqual(postCases,[[2,true,12,0,0],[2,true,0,0,0],[2,true,0,0,0],[2,true,0,0,0],
    [2,false,2,0,0],[2,false,0,1,0],[2,false,0,2,0],[1,false,0,0,0],[1,false,0,0,0],[2,true,0,0,0]]);
  passed('PASS preserved numbered posts, sibling images and galleries, excluded ad lookalikes');
  const folded=await p.evaluate(async()=>{
    const url=host=>'https://'+host+'/archives/253.html';
    const doc=t=>new DOMParser().parseFromString('<article>'+t+'</article>','text/html');
    const header='<div class="t_h">1: 投稿 2026/12/26 20:10 ID:demo</div>';
    const source='https://video.twimg.com/a.mp4';
    const clip=doc(header+'<div class="t_b"></div><a href="'+source+'">'+source+'</a>'+
      '<a href="https://livedoor.blogimg.jp/1.jpg"><img src="https://livedoor.blogimg.jp/1.jpg" class="pict"></a>'+
      '<div>動画の説明文です。</div>'+header+'<div class="t_b">本文に残す</div>');
    const u=url('www.negisoku.com');
    removeTemplateFurniture(clip,u);
    const rows=threadParts(clip,u);
    const embed='<blockquote class="twitter-tweet"><p>引用された本文</p></blockquote>';
    const h=doc(header+embed);removeTemplateFurniture(h,url('itsoku.org'));
    const a=threadParts(h,url('itsoku.org'));
    const old=doc('<div class="div-custom"><span class="num">1:</span><span class="name">投稿主</span>'+
      '<span class="time">2026/12/26 16:40</span><p><br></p>'+embed+'<p><br></p></div>');
    removeTemplateFurniture(old,url('ayacnews2nd.com'));
    const b=threadParts(old,url('ayacnews2nd.com'));
    const link='https://richlink.blogsys.jp/embed/a1111111-2222-3333-4444-555555555555';
    const q=doc('<div class="article-main1"><dl><dt>1: 投稿</dt><dd><span><iframe src="'+link+'"></iframe></span></dd></dl></div>');
    const card='<div class="ogp-body"><a class="ogp-link" href="https://x.com/i/trending/456">'+
      '<div class="ogp-image" style="background-image:url(https://pbs.twimg.com/media/test?format=jpg&amp;name=medium)"></div>'+
      '<div class="ogp-box"><div class="ogp-title">出典の題名</div><div class="ogp-sub">引用元の要約</div></div></a></div>';
    await recoverNewsQuotes(q,url('goldennews.blog.jp'),async x=>({text:card,finalUrl:x}));
    const first=header+'<div class="t_b"><img src="/first.jpg"></div>';
    const more=Array.from({length:18},(_,i)=>header.replace('1:',(i+3)+':')+'<div class="t_b">見失わない発言</div>').join('');
    const whole=doc('<main><div class="article-body-inner">'+first+'<div class="article-body-more">'+more+'</div></div></main>');
    const page=url('blog.livedoor.jp/love120331');
    threadParts(whole,page);
    return [rows.length,rows[0].body.querySelector('a')?.href===source,!!rows[0].body.querySelector('img'),
      !rows[0].body.textContent.includes('説明文'),rows[1].text,
      !!a[0].body.querySelector('blockquote'),!!b[0].body.querySelector('blockquote'),
      q.querySelector('dd').textContent.includes('引用元の要約'),!!q.querySelector('dd img'),
      pickRabbitArticleRoot(whole,'',false)?.querySelectorAll('[data-reader-post]').length];
  });
  assert.deepEqual(folded,[2,true,true,true,'本文に残す',true,true,true,true,19]);
  passed('PASS first reply outside fold, cited post, attached video and source-only message');
  const variants=await p.evaluate(()=>{
    const parse=s=>new DOMParser().parseFromString(s,'text/html');
    const doc=(host,body)=>{
      const d=parse('<article>'+body+'</article>');
      const u='https://'+host+'/archives/90000001.html';
      removeTemplateFurniture(d,u);
      const r=threadParts(d,u);
      return [d,r];
    };
    const time='12/23(月) 09:31:04 ID:speaker';
    const h='<div class="t_h">1: <span>名前</span> '+time+'</div>';
    const pair=i=>'<div class="t_h"><div>'+i+'：<span><b>名前</b></span> <span>'+time+'</span></div><div><span>本文'+i+'</span></div></div>';
    const [,vip]=doc('news4vip.livedoor.biz','<div class="ently_text">'+pair(1)+'</div>'+
      '<div class="article-body-more"><article class="matome-comments-section">'+pair(8)+pair(4)+'</article></div>');
    const life=[1,2,3,4,5].map(n=>'<span class="t_name">'+n+': 名前</span><p class="r'+n+'">本文'+n+'</p><br><span class="idtm">'+time+n+'</span>').join('');
    const [lc,rows]=doc('lifehack2ch.livedoor.biz','<div class="blogbody"><div class="mainmore">'+life+'</div></div>');
    const [,gossip]=doc('gossip1.net','<div class="ent_res">'+h+'<div class="ent_body"><p>発言</p></div></div>');
    const [bad,nested]=doc('inazumanews2.com',h+'<div class="t_b">本当の先頭<span>の末尾'+h.replace('1:','5:')+'<div class="t_b">二番目</div></span></div>');
    const quote=doc('inazumanews2.com',h+'<div class="t_b"><blockquote>'+h+'<div class="t_b">引用の本文</div></blockquote></div>')[1];
    const [af]=doc('alfalfalfa.com','<div class="article_body"><div class="res_block"><div class="res_info"><span>1</span></div>'+
      '<div class="res_body"><img src="https://example.test/p.jpg">最初</div></div></div><ul><li>関連</li></ul>'+
      '<div class="article_bodymore"><div class="res_block"><div class="res_info"><span>2</span></div><div class="res_body">次の発言</div></div></div>');
    const opener=rawFirstReplyBundle(af,af.body);
    const site=doc('www.gadget2ch.com','<div class="blogcard"><img src="/lead.jpg"><div class="blogcard-site">'+
      '<div class="blogcard-favicon"><img class="blogcard-favicon-image" src="https://www.google.com/s2/favicons"><noscript><img src="/icon"></noscript></div>出典</div></div>'+
      h+'<div class="t_b"><img src="/story.jpg">通常画像</div>')[0];
    const direct='https://video.twimg.com/amplify_video/98765/vid/900x500/movie.mp4?tag=21';
    const video=u=>videoSourceUrls(parse('<video src="'+u+'"></video>').querySelector('video'))[0];
    return [vip.map(o=>[o.num,o.text]),vip.every(o=>o.label.includes('ID:speaker')),
      rows.map(o=>o.label.endsWith('speaker'+o.num)),lc.querySelectorAll('.mainmore > .idtm').length,
      gossip.map(o=>o.text),nested.map(o=>o.text),quote.length,bad.querySelectorAll('[data-reader-post] [data-reader-post]').length,
      opener?.querySelectorAll('[data-reader-head]').length,opener?.textContent.trim()==='1最初',
      site.querySelectorAll('img').length,site.body.textContent.includes('出典'),
      video('https://jump.5ch.io/?'+direct)===direct,video('https://jump5.ch/?'+direct)===direct,
      video('https://jump.5ch.io/?'+direct.replace('twimg.com','twimg.com.fake'))===direct.replace('twimg.com','twimg.com.fake')];
  });
  assert.deepEqual(variants,[[['1','本文1'],['8','本文8'],['4','本文4']],true,
     [true,true,true,true,true],0,['発言'],['本当の先頭の末尾','二番目'],1,0,1,true,2,true,true,true,false]);
  passed('PASS legacy reply variants, trailing dates, nested spans, first reply range, favicons and MP4 destination');
  const malformed=await p.evaluate(()=>{
    const parse=s=>new DOMParser().parseFromString('<article>'+s+'</article>','text/html');
    const base='https://inazumanews2.com/archives/1234.html';
    const h=n=>'<div class="t_h">'+n+'：名前 11/01 12:03 ID:tr</div>';
    const doc=parse(h(14)+'<div class="t_b t_i"> <span>\n\n'+h(6)+'<div class="t_b">元の発言</div>'+
      h(15)+'<div class="t_b">末尾</div></span></div>');
    removeTemplateFurniture(doc,base);
    const rows=threadParts(doc,base);
    compactWhitespace(doc.body);
    const proof=(()=>{try{return inspectThreadParts(doc.body,rows,false)}catch{return null}})();
    const ad='<div class="yahoo-ad1b"><a href="https://amazon.jp/item"><img src="https://images-na.ssl-images-amazon.com/img.jpg"></a></div>';
    const page=parse('<div class="blogbody">'+ad+'<div class="mainmore">'+h(1)+'<div class="t_b">'+
      '<a href="https://amazon.jp/news">本についての投稿</a><img src="/article.jpg"></div></div></div>');
    removeTemplateFurniture(page,'https://lifehack2ch.livedoor.biz/archives/1.html');
    return [rows.map(r=>r.num),rows.map(r=>r.sourceEmpty),proof?.sourceEmpty,proof?.identified,
      page.querySelectorAll('img').length,page.body.textContent.includes('本についての投稿')];
  });
  assert.deepEqual(malformed,[['14','6','15'],[true,false,false],['1'],2,1,true]);
  passed('PASS unclosed publisher wrapper has no body of its own, retain the following posts and ordinary shopping discussion');
  const plainSource=await p.evaluate(()=>{
    const origin='http://example.5ch.net/test/read.cgi/test_2/1700000000/';
    const test=extra=>citedThread(new DOMParser().parseFromString('<div class="article-body-inner">'+
      '<div class="t_h">1: 発言</div><div class="t_b">本文</div><div class="article-body-more">'+extra+'</div></div>','text/html'));
    return [test('<p>'+origin+'</p>'),test('<div class="t_b"><p>'+origin+'</p></div>'),
      test('<p>このリンクについて '+origin+'</p>'),test('<p>'+origin+'</p><p>'+origin.replace('0000/','0123/')+'</p>'),
      test('<p>'+origin.replace('.net/','.net.fake/')+'</p>')];
  });
  assert.deepEqual(plainSource,['ch/test_2/1700000000','','','','']);
  passed('PASS standalone original source line, ignore inline commentary, untrusted domain and ambiguous threads');
  const firstOnly=await p.evaluate(()=>{
    const uri='https://alfalfalfa.com/articles/123.html';
    function sample(n){
      const post=(num,body)=>'<div class="res_block"><div class="res_info"><span class="res_num">'+num+'</span>'+
        '<span class="res_matome"></span></div><div class="res_body">'+body+'</div></div>';
      const doc=new DOMParser().parseFromString('<div class="main_article_contents_inner">'+
        '<div class="article_body">'+post(1,'最初の発言です<a href="https://example.test/news">記事を引用</a>')+
        '<div class="manual-related">別のヘッダ</div></div><div class="article_bodymore">'+post(n,'続きの発言')+
        post(14,'最後の発言')+'</div></div>','text/html');
      const found=threadParts(doc,uri);
      const raw=prepareRawFirstReply(doc,doc.body,uri);
      const shell=sanitize(makeAlfalfalfaBodyBundle(doc),uri);
      retainThreadParts(shell,found);
      const stats=firstReplyStats(shell);
      return [stats.present,firstReplyNeedsRestore(shell,raw),
         stats.textLen===firstReplyStats(raw).textLen,
         raw.querySelectorAll('[data-reader-head]').length,raw.querySelectorAll('[data-reader-post]').length,
         !!raw.querySelector('a[href]'),!raw.textContent.includes('続き')];
    }
    return [sample(2),sample(3),sample(4)];
  });
  assert.deepEqual(firstOnly,Array(3).fill([true,false,true,1,1,true,true]));
  passed('PASS first bare reply survives sanitizing without requiring a published second reply');
  const sharedStatus=await p.evaluate(async()=>{
    const holder=document.createElement('article');
    const quote=(id,caption)=>'<blockquote data-x-embed-preserve="1" data-tweet-id="'+id+'" class="twitter-tweet"><p>'+caption+'</p><a href="https://x.com/i/status/'+id+'">日時</a></blockquote>';
    const copy=quote('12345678','同じ引用');
    holder.innerHTML='<div data-reader-post="1">'+copy+copy+'</div><div data-reader-post="2">'+
      quote('12345678','後の引用')+'</div><div class="site-feedback-card">'+quote('12345678','読者の引用')+'</div>';
    document.body.append(holder);
    const old=window.fetch;let calls=0;
    window.fetch=async()=>{calls++;return new Response('',{status:410})};
    try{
      dedupeArticleMedia(holder);
      const raw=[...holder.children].map(n=>n.querySelectorAll('blockquote').length);
      await prepareXPosts(holder,[]);
      cleanupXEmbedDuplicates(holder);
      return [raw,calls,...[...holder.children].map(n=>
        [n.querySelectorAll('.x-static-card').length,n.querySelector('p')?.textContent.slice(0,3)])];
    }finally{window.fetch=old;holder.remove();}
  });
  assert.deepEqual(sharedStatus,[[1,1,1],1,[1,'同じ引'],[1,'後の引'],[1,'読者の']]);
  passed('PASS repeated embedded posts retain separate captions, one request per ID');
  const headlines=await p.evaluate(()=>{
    const parse=s=>new DOMParser().parseFromString(s,'text/html');
    const base='https://news.2chblog.jp/archives/100.html';
    const article='図書館で見かけた二冊の本の話';
    const site='【2ch】コピペ情報局';
    const head='<h1 id="blog-title">'+site+'</h1><h2 class="article-title entry-title">'+article+'</h2>';
    const tag='IT速報';
    const shown=(text,source=tag,url='https://example.test/archives/123.html')=>readerHeadline(text,source,url);
    return [
      sourceHeadline(parse(head),site,base,site),
      sourceHeadline(parse(head+'<h2 class="article-title">無関係な話</h2>'),'別の実記事',base,site),
      shown(article+' ： '+tag),shown(article+' | '+tag+' : '+tag),
      shown(article+' : スコールちゃんねる｜２ちゃんまとめブログ','スコールちゃんねる','https://squallchannel.com/archives/21.html'),
      shown(article+' — '+article),shown('【速報】【速報】見出しの意味は守るｗｗｗ'),
      shown(article+'と'+tag),shown(article+'：別のブログ'),shown('並んだ本：上：下'),
      shown('いよいよ、いよいよ'),shown('IT速報'),shown('【前編】【後編】両方の記事について')];
  });
  const headline='図書館で見かけた二冊の本の話';
  assert.deepEqual(headlines,[headline,'別の実記事',headline,headline,headline,headline,
    '【速報】見出しの意味は守るｗｗｗ',headline+'とIT速報',headline+'：別のブログ',
    '並んだ本：上：下','いよいよ、いよいよ','IT速報','【前編】【後編】両方の記事について']);
  passed('PASS article heading over site masthead, verified suffix only, preserve deliberate repetitions');
  const inserted=await p.evaluate(()=>{
    const parse=(html,host)=>{
      const root=new DOMParser().parseFromString(html,'text/html');
      removePublisherNavigation(root,'https://'+host+'/archives/123.html');
      return [root.body.textContent.trim(),root.querySelectorAll('img').length];
    };
    const buy='<a href="https://www.amazon.co.jp/dp/BOOK?tag=publisher"><img src="https://m.media-amazon.com/images/item.jpg">品名</a>';
    const card='<span class="amz-card"><span class="amz-card-inner">'+buy+'<span class="amz-card-title">'+buy+'</span></span></span>';
    const post='<div class="blogbody"><span class="t_name">1：読者</span><p class="r4">はじめ'+card+
      '途中<img src="/normal.jpg">終わり</p><blockquote>引用'+card.replaceAll('?tag=publisher','')+'</blockquote></div>';
    const recommend='<table><tr><td><b>厳選サイト様記事紹介</b><img alt="001" src="lead.gif"><a href="/other">他のサイト</a></td></tr></table>';
    const review='<div class="t_b">意見<div class="AmaQuick-box"><div class="AmaQuick-image">'+buy+
      '</div><div class="AmaQuick-info">提供</div></div>最後</div>';
    return [parse(post,'lifehack2ch.livedoor.biz'),parse(review,'2chcopipe.com'),
      parse(recommend+'本文','nwknews.jp'),parse('<div class="t_b">'+recommend+'本文</div>','nwknews.jp')];
  });
  assert.deepEqual(inserted,[['1：読者はじめ途中終わり引用品名品名',3],['意見最後',0],['本文',0],['厳選サイト様記事紹介他のサイト本文',1]]);
  passed('PASS shopping units inside numbered replies, publisher cross-promotion and ordinary product quotations');
  const continued=await p.evaluate(()=>{
    const doc=new DOMParser().parseFromString('<div class="entrybody">'+
      '<div id="resid1"><div>1：匿名 2026/12/27 12:34</div><br><b><span></span></b>'+
      '<a href="/article.jpg"><img src="/article.jpg"></a><br><blockquote>出典</blockquote><b>続き</b><br><br></div>'+
      '<div id="resid3"><span>3：読者</span><b>前半</b><img src="two.png"><span>後半</span><div id="resid5">'+
      '<span>5：別の読者</span><b>次のレス</b><span><br></span></div></div></div>','text/html');
    const link='https://rabitsokuhou.2chblog.jp/archives/100.html';
    removeTemplateFurniture(doc,link);
    return threadParts(doc,link).map(m=>[m.num,m.body.textContent,m.body.querySelectorAll('img').length]);
  });
  assert.deepEqual(continued,[['1','出典続き',1],['3','前半後半',1],['5','次のレス',0]]);
  passed('PASS empty bold opener, sibling citation and gallery stay inside their own reply');
  const damagedHead=await p.evaluate(()=>{
    const box=document.createElement('div');
    const retry='<a class="prepared-image-fallback" href="https://example.test/recover.jpg">画像を取得できません</a>';
    box.innerHTML='<div data-reader-head="1">'+retry+'<img src="/actual.jpg"><br>1: 記者 2026/12/29 ID:a</div>'+
      '<div data-reader-post="1">先頭</div>'+
      '<div data-reader-head="2">13：読者 12:34 ID:b<span class="prepared-image-fallback">配信元に画像がありません</span></div>'+
      '<div data-reader-post="2">末尾</div>'+
      '<div data-reader-head="3" data-reader-number="15"><img src="/last.jpg">15: 引用</div>'+
      '<div data-reader-post="3">本文</div>';
    formatPreparedReplies(box);const once=box.innerHTML;
    formatPreparedReplies(box);
    return [[...box.querySelectorAll('[data-reader-head]')].map(h=>[h.dataset.readerNumber,h.textContent]),
      [...box.querySelectorAll('img,.prepared-image-fallback')].map(n=>[n.getAttribute('src')||n.getAttribute('href')||n.textContent,
        n.closest('[data-reader-post]')?.dataset.readerPost||'']),
      box.querySelector('[data-reader-post="2"]').textContent,once===box.innerHTML];
  });
  assert.deepEqual(damagedHead,[[['1','1　記者 2026/12/29 ID:a'],['13','13　読者 12:34 ID:b'],['15','15　引用']],
    [['https://example.test/recover.jpg',''],['/actual.jpg',''],['配信元に画像がありません','2'],['/last.jpg','']],
    '配信元に画像がありません末尾',true]);
  passed('PASS isolate failed lead and trailing photos from reply headers without losing adjacent text');
  const linkedPosters=await p.evaluate(()=>{
    const site='https://www.youtube.com/watch?v=',image='https://i.ytimg.com/vi/';
    const k='abcdEf01234',other='zyxWV987654';
    const sample=(id,src,alt='',extra='',aria='')=>{
      const el=document.implementation.createHTMLDocument('').createElement('article');
      el.innerHTML='<span><span><a href="'+site+id+'">動画の出典</a></span><span><a href="'+site+id+'">'+
        '<img data-required-media="1" src="'+src+'" alt="'+alt+'">'+extra+'</a></span></span>';
      if(aria)el.querySelector('img').setAttribute('aria-label',aria);
      const pending=new Set(el.querySelectorAll('img'));
      expandYouTubeLinks(el);
      pairSnapshotYouTubeThumbnails(el,pending);
      const once=el.innerHTML;pairSnapshotYouTubeThumbnails(el,pending);
      const target=el.querySelector('.youtube-inline-card img');
      return [el.querySelectorAll('img').length,el.querySelectorAll('a').length,
        el.querySelector('a').textContent,el.querySelectorAll('button').length,pending.size,
        Array.from(pending).every(n=>el.contains(n)),target.dataset.requiredMedia||'',
        snapshotPictureSources(animationCandidates(target)).map(v=>readerFailedPhotoURL(v)).filter(Boolean),
        once===el.innerHTML,el.textContent.includes('出典を参照')];
    };
    const external=site+k;
    return [sample(k,image+k+'/default.jpg'),sample(k,image+other+'/default.jpg'),
      sample(k,'https://example.org/'+k+'.jpg'),sample(k,image+k+'/default.jpg','', '出典を参照'),
      sample(k,image+k+'/0.jpg','取材現場'),sample(k,image+k+'/default.jpg','','','撮影現場'),
      snapshotPictureSources([external]),
      snapshotPictureSources([location.origin+'/api/proxy?url='+encodeURIComponent(external),
        'https://img.example.org/movie-still','https://img.example.org/movie-still'])];
  });
  assert.deepEqual(linkedPosters[0],[1,1,'動画の出典',1,1,true,'1',
    ['https://i.ytimg.com/vi/abcdEf01234/hqdefault.jpg','https://i.ytimg.com/vi/abcdEf01234/default.jpg'],true,false]);
  passed('PASS same YouTube poster beside the video source resolves once, in high-to-low order, with its required marker');
  assert.deepEqual(linkedPosters.slice(1,6).map(t=>[...t.slice(0,7),...t.slice(-2)]),
    [false,false,true,false,false].map(caption=>[2,2,'動画の出典',1,1,true,'',true,caption]));
  passed('PASS separate video IDs, ordinary photos, captions and distinct frames remain intact');
  assert.deepEqual(linkedPosters.slice(6),[[],['https://img.example.org/movie-still']]);
  passed('PASS a YouTube watch page cannot be requested as a picture, including a proxy alias');
  const shares=await p.evaluate(()=>{
    const el=document.createElement('article');
    const post='<span class="ninja_onebutton_hidden">https://blog.example/1.html</span>'+
      '<span class="ninja_onebutton_hidden">記事名</span>';
    el.innerHTML='<div>'+post+'</div><p><a href="https://blog.example/1.html">記事名</a></p>'+
      '<blockquote>引用元 https://blog.example/1.html</blockquote><div class="site-feedback-card">'+post+'</div>'+
      '<div class="ninja_onebutton_hidden"><img src="/real.jpg"></div><span>記事名</span>';
    captureArticleMedia(el,'https://blog.example/1.html');
    return [el.firstElementChild.textContent,el.querySelector('a').textContent,el.querySelector('blockquote').textContent,
      el.querySelector('.site-feedback-card').textContent,el.querySelectorAll('img').length,el.lastElementChild.textContent];
  });
  assert.deepEqual(shares,['','記事名','引用元 https://blog.example/1.html','https://blog.example/1.html記事名',1,'記事名']);
  passed('PASS discard only hidden share metadata before sanitization without erasing quotations or reader comments');
  const shareTitles=await p.evaluate(()=>{
    const address='https://ideal2ch.livedoor.biz/archives/1234.html',title='記事のタイトル';
    function fixture(url,caption,wrapper,extra='',display=address){
      const root=document.createElement('div'),block=document.createElement(wrapper);
      block.innerHTML='<div class="matome-normal-flow">\n<span class="matome-normal-flow">'+url+
        '</span><span class="matome-normal-flow">'+caption+'</span>'+extra+'</div>';
      root.append(block);
      removeStoredShareLabel(root,display,title);
      const kept=block.childElementCount;removeStoredShareLabel(root,display,title);
      return [kept,block.childElementCount];
    }
    const other='https://unrelated.example/article';
    return [fixture(address,title,'article'),fixture(address,title,'blockquote'),
      fixture(address,'別の内容','article'),fixture(address+'#4',title,'article'),
      fixture(address,title,'div','<span>続き</span>'),fixture(other,title,'article','',other),
      fixture(address,'<strong>'+title+'</strong>','div'),fixture(address,title,'article','本文')];
  });
  assert.deepEqual(shareTitles,[[0,0],[1,1],[1,1],[1,1],[1,1],[1,1],[1,1],[1,1]]);
  passed('PASS remove only the exact same-article hidden share pair from previously prepared HTML');
  const missingMovie=await p.evaluate(()=>{
    const item=document.createElement('article');
    item.innerHTML='<div class="youtube-inline-card" data-youtube-id="test0000001">'+
      '<button type="button" class="youtube-inline-thumb"><a class="prepared-image-fallback" href="https://i.ytimg.com/vi/test0000001/hqdefault.jpg">取得失敗</a>'+
      '<span class="youtube-inline-play">▶</span></button></div>';
    document.body.append(item);
    try{
      repairStoredImageNotices(item);const once=item.innerHTML;repairStoredImageNotices(item);
      const b=item.querySelector('button'),label=b.querySelector('.prepared-image-fallback'),play=b.querySelector('.youtube-inline-play');
      let taps=0;b.addEventListener('click',()=>taps++);play.click();
      return [item.querySelector('a')===null,b.ariaLabel.includes('再生'),label.textContent,
        once===item.innerHTML,b.closest('[data-youtube-id]').dataset.youtubeId,taps];
    }finally{item.remove();}
  });
  assert.deepEqual(missingMovie,[true,true,'サムネイル取得不可',true,'test0000001',1]);
  passed('PASS missing external poster preserves the video and a single play target in older caches');
  const attempted=await p.evaluate(()=>{
    const gif='https://example.org/original.gif?ver=1',proxy=location.origin+'/api/proxy?url='+encodeURIComponent(gif);
    const still='https://example.org/preview.jpg',local='/prepared/assets/offline.png',inline='data:image/png;base64,AA';
    return [snapshotPictureSources([proxy,gif,still,local,inline,still]),
      [proxy,still,local,inline,'https://example.org/blank.gif'].map(missingOriginalGif),proxy,gif];
  });
  assert.deepEqual(attempted.slice(0,2),[[attempted[2],'https://example.org/preview.jpg','/prepared/assets/offline.png','data:image/png;base64,AA'],
    [attempted[3],'','','','']]);
  passed('PASS distinguish a missing GIF from static fallbacks and avoid duplicate requests for the same URL');
  const originalPhoto=await p.evaluate(()=>{
    const direct='https://example.org/pic.jpg?fit=1200&ref=a%2Bb';
    const wrap=url=>location.origin+'/api/proxy?url='+encodeURIComponent(url);
    const root=document.createElement('div');
    root.innerHTML='<a class="prepared-image-fallback" href="'+wrap(direct)+'">再表示</a>'+
      '<a class="prepared-image-fallback" href="'+wrap('javascript:void(1)')+'">不明</a>'+
      '<a href="'+wrap(direct)+'">本文の参照先</a>';
    repairStoredImageNotices(root);const once=root.innerHTML;repairStoredImageNotices(root);
    const links=[...root.querySelectorAll('a')].map(a=>a.getAttribute('href'));
    return [links[0]===direct,links[1]===null,links[2]===wrap(direct),once===root.innerHTML,root.textContent,
      [wrap(direct),'/api/proxy?url='+encodeURIComponent(direct),direct,'https://example.org/api/proxy?url=published',
        'data:image/gif;base64,AA','file:///private','https://name@example.org/p.jpg',wrap('javascript:alert(1)'),wrap(wrap(direct)),
        '/prepared/assets/image.jpg'].map(s=>readerFailedPhotoURL(s))];
  });
  const exactPhoto='https://example.org/pic.jpg?fit=1200&ref=a%2Bb';
  assert.deepEqual(originalPhoto,[true,true,true,true,'再表示不明本文の参照先',
    [exactPhoto,exactPhoto,exactPhoto,'https://example.org/api/proxy?url=published','','','','','','']]);
  passed('PASS failed image links point to the publisher and preserve encoded queries while unsafe targets stay inert');
  const artwork=await p.evaluate(()=>{
    const root=document.createElement('div');
    root.innerHTML='<div data-reader-head="1"><a href="/zoom"><img src="/lead.jpg"></a><br>1：投稿者 12:34 ID:x</div>'+
      '<div data-reader-post="1">本人の文章</div>'+
      '<div data-reader-head="2">7：引用者 12:56 ID:y<span><img src="/a.jpg"><br><img src="/b.jpg"></span></div>'+
      '<div data-reader-post="2">二人目の文章</div>';
    splitReaderHeaderPhotos(root);formatPreparedReplies(root);
    const keys=[...root.querySelectorAll('img')].map(el=>[el.getAttribute('src'),el.closest('[data-reader-post]')?.dataset.readerPost||'',el.closest('a')?.getAttribute('href')||'']);
    const h=[...root.querySelectorAll('[data-reader-head]')].map(el=>[el.dataset.readerNumber,el.firstElementChild.textContent,el.textContent.trim()]);
    return [keys,h,[...root.querySelectorAll('[data-reader-post]')].map(el=>el.textContent),
      ['https://negisoku.com/?p=3','https://rabitsokuhou.2chblog.jp/?p=2&utm_source=mob',
       'https://wp.example/?p=9','https://negisoku.com/archives/8.html?p=3'].map(isPublisherListing)];
  });
  assert.deepEqual(artwork,[[['/lead.jpg','','/zoom'],['/a.jpg','2',''],['/b.jpg','2','']],
    [['1','1','1　投稿者 12:34 ID:x'],['7','7','7　引用者 12:56 ID:y']],['本人の文章','二人目の文章'],[true,true,false,false]]);
  passed('PASS masthead photo and post gallery with author data, WordPress versus Livedoor pagination');
  const aligned=await p.evaluate(()=>{
    const uri='https://www.negisoku.com/archives/128.html';
    const h='<div class="t_h">1: 投稿主 2026/12/25 17:00</div>';
    const doc=new DOMParser().parseFromString('<article>'+h+'<div class="t_b">同文</div>'+h+
       '<div class="t_b">同文</div>'+h+'<div class="t_b"></div><a href="https://pbs.twimg.com/media/card.jpg">'+
       '<img class="pict" src="https://pbs.twimg.com/media/card.jpg"></a>'+h+'<div class="t_b"></div>'+
       '<blockquote class="twitter-tweet"><a href="https://x.com/user/status/12345678"></a></blockquote>'+
       h+'<div class="t_b"></div><br><br>'+h+'<div class="t_b">末尾</div></article>','text/html');
    removeTemplateFurniture(doc,uri);
    const refs=threadParts(doc,uri);
    const test=fn=>{
      const a=doc.querySelector('article').cloneNode(true);
      compactWhitespace(a);
      if(fn)fn(a);
      try{return inspectThreadParts(a,refs,false)}catch{return null}
    };
    const t=test();
    return [t?.ordered,t?.source,t?.identified,t?.sourceEmpty,t?.retained,
      test(a=>a.querySelector('[data-reader-post="1"]').remove()),
      test(a=>a.append(a.querySelector('[data-reader-post="1"]'))),
      test(a=>a.querySelector('[data-reader-post="1"]').textContent='異文'),
      test(a=>a.querySelector('[data-reader-head="3"]').remove()),
      test(a=>a.querySelector('[data-reader-post="6"]').dataset.readerPost='2')];
  });
  assert.deepEqual(aligned,[true,5,5,['5'],3,null,null,null,null,null]);
  passed('PASS per-post content, missing header, duplicate ordinal, order and truly empty source');
  const controls=await p.evaluate(source=>{
    const d=t=>new DOMParser().parseFromString(t,'text/html');
    const match=(a,b,n=2)=>followsArticlePage(a,b,n);
    const ok=[source+'?page=2',source+'?paged=2',source+'?p=2',source+'/2',source.replace('.html','_2.html')].map(u=>match(source,u));
    ok.push(match('https://book.test/?p=12','https://book.test/?p=12&page=2'));
    const bad=[source+'?page=3',source+'?page=2&pg=2',source+'?page=2&page=2',source.replace('100','101'),
       source.replace('https:','http:')+'?page=2',source.replace('https://','https://user@')+'?page=2',
       'https://other.test/archives/100.html?page=2'].map(u=>match(source,u));
    bad.push(match('https://book.test/','https://book.test/?p=2'));
    const media=d('<p><picture><source data-srcset="/small.jpg 320w, /large.jpg 1600w"><img data-src="/medium.png" src="/spacer.gif"></picture>'+
      '<a href="/movie.gif"><img src="/cover.jpg"></a><img data-pagespeed-lazy-src="/last.jpg" src="/loading.gif"></p>'+
      '<div class="adsbygoogle"><img src="/ad.png"><video src="/ad.mp4"></video></div>'+
      '<video data-poster="/movie.jpg"><source data-lazy-src="/alternate.webm"><source data-src="/main.mp4"></video>'+
      '<iframe data-src="/second.mp4"></iframe><iframe data-src="https://player.vimeo.com/video/1234" srcdoc="forbidden"></iframe>');
    captureArticleMedia(media.body,source);
    const pics=[...media.querySelectorAll('img')].map(i=>animationCandidates(i).map(u=>new URL(u).pathname));
    const videos=[...media.querySelectorAll('video')].map(v=>videoSourceUrls(v).map(u=>new URL(u).pathname));
    const portal=media.querySelector('[data-video-embed-fallback]');
    const p1='街を歩いて発見した新しい展示のお知らせ';
    const crop=d('<a href="/articles/222.html">'+p1+'</a><a href="/articles/333.html">街を歩いて</a>');
    const selected=findPickupTarget(crop,'https://alfalfalfa.com/articles/111.html',p1+'【Pickup】');
    const posts=d('<div data-reader-post="1">同じレスの文面</div><div data-reader-post="2"></div>').body;
    let lost=false;
    try{inspectThreadParts(posts,['1','2'].map(seq=>({seq,text:'同じレスの文面',verify:true})),true)}
    catch{lost=true}
    return {ok,bad,pics,videos,selected,lost,portal:portal?.getAttribute('href'),iframed:!!media.querySelector('iframe[srcdoc]'),
        mixed:matchesPickup(p1,'街を歩いて発見した新しい建物の予定'),poster:media.querySelector('video').dataset.videoPoster};
  },source);
  assert.deepEqual(controls.ok,Array(6).fill(true));
  assert.deepEqual(controls.bad,Array(8).fill(false));
  assert.equal(controls.lost,true);
  assert.equal(controls.selected,'https://alfalfalfa.com/articles/222.html');
  assert.equal(controls.mixed,false);
  assert.deepEqual(controls.pics.map(a=>a[0]),['/large.jpg','/movie.gif','/last.jpg']);
  assert.deepEqual(controls.videos,[['/main.mp4','/alternate.webm'],['/second.mp4']]);
  assert.ok(controls.poster.endsWith('/movie.jpg')&&!controls.iframed);
  assert.equal(controls.portal,'https://player.vimeo.com/video/1234');
  passed('PASS pagination 14 controls, media order, fallback and distinct posts');
  const preserved=await p.evaluate(source=>{
    const parse=s=>new DOMParser().parseFromString(s,'text/html');
    const links=Array.from({length:7},(_,i)=>'<a href="https://example.org/article/'+i+'">参考にした関連資料の見出し'+i+'</a>').join('');
    const body='<p>'+'沿道の写真を順に見てみます。'.repeat(18)+'</p>';
    const movie='<iframe src="https://www.youtube.com/embed/abcdefgh123"></iframe>';
    const lead=parse('<section>'+body+links+movie+'</section>').body;
    cutTerminalNavigationTail(lead,source);
    const tail=parse(body+'<div>'+links+'</div>').body;
    trimLinkFarmTail(tail);
    const mid=parse(body+'<div>おすすめ</div><div>'+links+'</div><div>'+movie+'<p>結びの文章</p></div>').body;
    cutTerminalNavigationTail(mid,source);
    const one='<blockquote class="twitter-tweet"><p>地域新聞 <a href="https://x.com/other/status/14">前回</a></p>'+
       '<a href="https://twitter.com/news/status/22?s=10">掲載日</a></blockquote>';
    const root=parse('<blockquote>出典と写真<img src="https://example.org/1.jpg">'+one+'<p>解説</p>'+movie+'</blockquote>').body;
    protectXEmbeds(root,source);
    const quote=root.querySelector('blockquote');
    const cite=parse('<blockquote>編集部の引用文<a href="https://x.com/topic/status/123">出典</a></blockquote>').body.firstElementChild;
    const h='2026/12/28(月) 01:23:45 ID:abc';
    const doc=parse('<div id="article_single"><div class="article_main"><div class="t_h"><div>1: 氏 '+h+'</div>'+
        '<div>地図</div></div></div><div class="article-body-more"><div><span>8：筆者 '+h+'</span><br><font>写真</font></div>'+
        '<div><span>2. 町の記録</span><br><span>地の文</span></div></div></div>');
    normalizeSquallRows(doc);
    const inline=parse('<div id="comment"><div class="comment-lists"><div class="comment-list" id="comment-list__35">'+
      '<div class="comment-list-header"><span class="comment-list-number">35.</span> <span class="comment-list-name">旅人</span>'+
      ' <time class="comment-list-date">2026/12/26</time><a class="comment-list-res">投票</a></div>'+
      '<div class="comment-list-body">朝の景色</div></div></div></div>');
    const row=captureReaderFeedback(inline,'https://blog.esuteru.com/archives/100.html')[0];
    const page=parse('<div class="pagination"><a rel="next" href="?page=3">次へ</a></div>');
    const printed=['https://example.org/status/123','https://example.org/?u=https://x.com/me/status/32',
       'https://x.com@other.example/status/123','https://x.com/me/status/123wrong','ftp://x.com/me/status/123',
       'https://mobile.twitter.com/me/status/123?s=1','https://x.com/i/web/status/234/photo/1'].map(u=>xStatusId(u));
    const promo='<b><span><a href="https://www.amazon.co.jp/b?node=123&amp;tag=demo-22">Kindleストア - 写真集 セール＆キャンペーンはこちら</a></span></b>';
    const catalog='<div class="amz-card"><a href="https://www.amazon.co.jp/dp/sample?tag=demo-22">広告商品</a></div>';
    const layout=parse('<blockquote id="offer"><p>独立した記事中の引用</p>'+promo+'<br>\n'+catalog+'</blockquote>'+
      '<blockquote id="unrelated">'+promo.replace('www.amazon.co.jp','example.org')+catalog+'</blockquote>'+
      '<blockquote id="author">'+promo.replace('はこちら','にも参加した')+catalog+'</blockquote>'+
      '<div class="amz-card"><a>広告枠</a></div><blockquote><p>著者の記録</p>'+movie+'</blockquote>'+
      '<div class="t_b">参考資料<a href="https://moudamepo.com/news/">元の記録を確認する</a></div>'+
      '<div class="comment-body">読者の感想'+promo+'</div>');
    removePublisherNavigation(layout,'https://blog.esuteru.com/archives/100.html');
    return {
      lead:lead.querySelectorAll('iframe').length,mid:mid.textContent.includes('結びの文章')&&!!mid.querySelector('iframe'),
      menus:tail.querySelectorAll('a').length,marked:[...root.querySelectorAll('[data-x-embed-preserve]')].map(n=>n.className),
      own:xStatusId(xStatusUrlFromElement(quote.querySelector('blockquote'))),parent:xStatusUrlFromElement(quote,source),
      quoted:isXEmbedBlockquote(cite),printed,headers:doc.querySelectorAll('.t_h').length,
      bodies:[...doc.querySelectorAll('.t_b')].map(n=>n.textContent),
      inline:hasInlineComments(inline)&&row?.number==='35'&&row.meta.includes('旅人')&&row.meta.includes('2026/12/26')&&!row.meta.includes('投票'),
      gap:!!findNextPageUrl(page,source,new Set()),pages:['pageno','pagenum'].map(key=>inferPageNumber(source+'?'+key+'=3')),
      offer:['#offer','#unrelated','#author','.comment-body'].map(s=>layout.querySelector(s).textContent.trim()),
      ads:layout.querySelectorAll('.amz-card').length,cites:layout.querySelectorAll('iframe,.comment-body,.t_b a').length
    };
  },source);
  assert.deepEqual(preserved,{lead:1,mid:true,menus:0,marked:['twitter-tweet'],own:'22',parent:'',quoted:false,
    printed:['','','','','','123','234'],headers:2,bodies:['地図','写真'],inline:true,gap:false,pages:[3,3],
    offer:['独立した記事中の引用','Kindleストア - 写真集 セール＆キャンペーンはこちら',
      'Kindleストア - 写真集 セール＆キャンペーンにも参加した','読者の感想Kindleストア - 写真集 セール＆キャンペーンはこちら'],
    ads:0,cites:3});
  passed('PASS nested references, video after navigation, numbered replies, inline comments and page gaps');
  const recovery=await p.evaluate(async()=>{
    const answer=[];
    const normal=window.fetch;
    const href='https://x.com/paper/status/400000001';
    try{
      for(const kind of ['good','picture','short','different','unsafe','clipped','refused','busy','proxy-403','wrong-primary','outage']){
        const holder=document.createElement('div');
        document.body.append(holder);
        holder.innerHTML='<div data-required-reply="1">'+('記事の続きです。'.repeat(12))+
          '<blockquote class="twitter-tweet"><p>元のコメント</p><a href="'+href+'?ref_src=twsrc">掲載時刻</a></blockquote></div>';
        protectXEmbeds(holder,location.href);
        const warnings=[],calls=[];
        window.fetch=async url=>{
          const u=new URL(url,location.href);
          if(u.hostname==='cdn.syndication.twimg.com'){
            if(kind==='refused'||kind==='busy')return new Response('',{status:kind==='refused'?403:429});
            if(kind==='proxy-403')return Response.json({error:'upstream HTTP 403'},{status:502});
            if(kind==='wrong-primary')return Response.json({id_str:'1000000001',text:'別の投稿'});
            return new Response('',{status:503});
          }
          if(u.origin!=='https://publish.x.com'||u.pathname!=='/oembed')throw Error('unexpected path');
          calls.push(u.searchParams.get('url'));
          if(kind==='outage')return new Response('',{status:503});
          const extra=kind==='picture'?'<a href="https://t.co/image">pic.twitter.com/image</a>':
            kind==='short'?'<a href="https://t.co/story">https://t.co/story</a>':
            kind==='unsafe'?'<img src="/unauthorized" onerror="window.testImage=true">':kind==='clipped'?'…':'';
          const dest=kind==='different'?href.replace('400','500'):href;
          return Response.json({type:'rich',provider_name:'X',url:href,author_name:'図書館',
            author_url:'https://x.com/paper',
            html:'<blockquote class="twitter-tweet"><p>元のコメント<br>展示の案内'+extra+'</p>— 図書館 (@paper) '+
              '<a href="'+dest+'">掲載日</a></blockquote>'});
        };
        await prepareXPosts(holder,warnings);
        const block=holder.querySelector('.x-static-card');
        answer.push([kind,calls.length,calls.every(url=>url===href),block?.textContent.includes('元のコメント'),
          block?.textContent.includes('展示の案内'),!!block?.querySelector('img,script,iframe'),
          warnings.some(w=>w.completed===false&&w.required_reply),block?.querySelector(':scope > a:last-child')?.href.endsWith('/status/400000001')]);
        if(kind==='short'&&block?.querySelector('.x-static-text > a')?.href!=='https://t.co/story')throw Error('short reference lost');
        holder.remove();
      }
    }finally{window.fetch=normal}
    return answer;
  });
  assert.equal(recovery.length,11);
  for(const [kind,...fields] of recovery){
    const terminal=['refused','busy','proxy-403','wrong-primary'].includes(kind);
    const quoted=['good','picture','short'].includes(kind);
    assert.deepEqual(fields,[terminal?0:1,true,true,quoted,false,kind!=='good',true],kind);
  }
  passed('PASS 11 official text fallback, missing media, upstream refusal, unsafe and mismatched responses');
  const retailRecovery=await p.evaluate(()=>{
    const box=document.createElement('section');
    const product='https://www.amazon.co.jp/dp/B012345678';
    const search='https://search.rakuten.co.jp/search/event/demo/?ev=47';
    const short='https://link.amazon/example';
    box.innerHTML='<div data-reader-post="1">前半<a href="'+short+'">'+short+'</a><br>'+
      '<a href="'+product+'?tag=demo-22"><strong>本のタイトル</strong></a>後半</div>'+
      '<div class="x-static-card"><p class="x-static-text">読者の話 <a href="https://amzn.to/test">https://t.co/source</a></p></div>'+
      '<div data-reader-post="2"><a href="'+product+'">読んだ本の出典</a>'+
      '<a href="'+search+'">'+search+'</a>'+
      '<a href="'+product+'" rel="sponsored">こちらから</a>'+
      '<a href="'+product+'?campaign=x">読んだ本</a>'+
      '<a href="'+product+'">今すぐ購入</a></div>'+
      '<div class="site-feedback-card"><p class="site-feedback-body">感想<a href="'+short+'">作者名</a></p></div>';
    document.body.append(box);
    try{
      stripRestoredOffers(box);const once=box.innerHTML;stripRestoredOffers(box);
      return [once===box.innerHTML,box.firstElementChild.textContent,box.querySelector('strong')?.textContent,
        box.querySelector('.x-static-text').textContent.trim(),box.querySelector('.site-feedback-body').textContent,
        [...box.querySelectorAll('a')].map(isReaderStoreCitation)];
    }finally{box.remove()}
  });
  assert.deepEqual(retailRecovery,[true,'前半本のタイトル後半','本のタイトル','読者の話','感想作者名',[true,true,false,false,false]]);
  passed('PASS remove restored affiliate destinations without losing citations, reader names, post labels or adjacent lines');
  const adjacent=await p.evaluate(async()=>{
    const normal=window.fetch,results=[];
    const url='https://x.com/example/status/1234512345123';
    try{
      window.fetch=async()=>new Response('',{status:403});
      for(const kind of ['legacy','paragraph','repaired','raw','other','text','gap','media','split']){
        const root=document.createElement('div');
        document.body.append(root);
        const rich='<div class="x-static-card x-static-fallback" data-x-static-url="'+url+'"><p>元記事の本文</p><a href="'+url+'">Xで見る</a></div>';
        const one='<a href="'+url+'">'+(kind==='text'?'出典についての意見':url)+'</a>';
        const prev=kind==='legacy'?rich.replace('元記事の本文',url):one;
        const end=kind==='legacy'?rich:'<blockquote class="twitter-tweet" data-x-embed-preserve="1"><p>元記事の本文</p>'+
          '<a href="'+(kind==='other'?url+'1':url)+'">日付</a></blockquote>';
        root.innerHTML='<div data-reader-post="1"><strong>発言<br>'+prev+'<br></strong>'+
          (kind==='media'?'<video muted></video>':'')+'</div>'+(kind==='gap'?'新しい段落':'')+
          (kind==='split'?'<div data-reader-post="2">'+end+'</div>':end);
        if(kind==='repaired'){
          const intro=document.createElement('div');
          intro.dataset.requiredReply='1';intro.dataset.rawFirstReply='1';
          intro.innerHTML='<p data-reader-head="1">1 名前</p>';
          intro.append(...root.childNodes);root.append(intro);
        }
        if(kind==='paragraph'){
          root.dataset.requiredReply='1';
          const para=document.createElement('p');para.dataset.readerPost='1';
          para.append('段落の先頭に写真があっても同じ発言です。'.repeat(4),...root.firstElementChild.childNodes);root.firstElementChild.replaceWith(para);
        }
        if(kind==='legacy')dedupeReaderStatuses(root,readerMediaKeys());
        else{
          const warnings=[];
          await prepareXPosts(root,warnings);
          if(kind==='repaired'&&!warnings.some(w=>w.required_reply&&!w.completed))throw Error('remote media incorrectly confirmed');
        }
        const copy=document.createElement('template');
        copy.innerHTML=readerMediaMarkup(root.innerHTML);
        const post=copy.content.querySelector('[data-reader-post]');
        results.push([kind,root.querySelectorAll('.x-static-card').length,
          post.textContent.includes('元記事の本文'),root.textContent.includes('発言'),
          !!root.querySelector('video'),root.textContent.includes('出典についての意見')]);
        root.remove();
      }
      const thin=document.createElement('div');thin.dataset.requiredReply='1';
      thin.innerHTML='<a href="'+url+'">X</a>';document.body.append(thin);
      let rejected=false;
      try{await prepareXPosts(thin,[])}catch(e){rejected=e.message.includes('レス1のX投稿')}
      thin.remove();if(!rejected)throw Error('link only passed');
    }finally{window.fetch=normal}
    return results;
  });
  assert.deepEqual(adjacent,[['legacy',1,true,true,false,false],['paragraph',1,true,true,false,false],['repaired',1,true,true,false,false],['raw',1,true,true,false,false],
    ['other',2,false,true,false,false],['text',2,false,true,false,true],['gap',2,false,true,false,false],
    ['media',2,false,true,true,false],['split',2,false,true,false,false]]);
  passed('PASS link-only repeat followed by a detached native quote rejoins its own reply only when contiguous and identical');
  const inlineCopies=await p.evaluate(async()=>{
    const original=window.fetch,root=document.createElement('div'),calls=[],warnings=[];
    document.body.append(root);
    try{
      const href='https://x.com/letters/status/123456789012';
      const source='<blockquote class="twitter-tweet"><p>本文一行目<br>二行目 <em>大事</em> '+
        '<a href="https://example.org/article?a=1&amp;b=2" onclick="bad()">記事の出典</a> '+
        '<a href="https://x.com/other/status/123456789011">別の投稿</a> '+
        '<a href="javascript:bad()">会話は残す</a><a rel="sponsored" href="https://example.org/foo">広告への誘導</a>'+
        '<a href="https://www.amazon.co.jp/dp/X?tag=refer-22">商品名の引用</a></p>'+
        '— 山田 (@letters) <a href="'+href+'">2026年1月2日</a></blockquote>';
      root.innerHTML='<div data-required-reply="1" data-reader-post="1">'+source+'</div>'+
        '<div data-reader-post="2">'+source.replace('一行目','別のレス')+'</div>'+
        '<div data-reader-post="3"><a href="https://x.com/letters/status/123456789013">後の会話</a></div>';
      protectXEmbeds(root,location.href);
      window.fetch=async url=>{calls.push(new URL(url,location.href).hostname);return new Response('',{status:429})};
      await prepareXPosts(root,warnings);
      const [one,two,three]=[...root.querySelectorAll('.x-static-card')];
      const p=one.querySelector('p');
      return {copies:root.querySelectorAll('.x-static-card').length,
        body:p?.textContent.includes('二行目')&&two.textContent.includes('別のレス')&&three.textContent.includes('後の会話'),
        author:one.querySelector('.x-static-meta')?.textContent,
        hrefs:[...p.querySelectorAll('a')].map(a=>a.href),
        breaks:p.textContent.split('\n').length-1,lines:p.innerText.split('\n').slice(0,2).map(s=>s.trim().slice(0,4)),emphasis:p.querySelector('em')?.textContent,
        safe:!root.querySelector('[onclick],a[rel~="sponsored"],a[href^="javascript:"],script,form,iframe'),
        words:['会話は残す','商品名の引用'].every(value=>p.textContent.includes(value)),
        errors:warnings.length,incomplete:warnings.filter(w=>w.required_reply&&!w.completed).length,
        refused:warnings.every(w=>w.reason.includes('429')),calls};
    }finally{window.fetch=original;root.remove()}
  });
  assert.deepEqual(inlineCopies,{copies:3,body:true,author:'— 山田 (@letters) 2026年1月2日',
    hrefs:['https://example.org/article?a=1&b=2','https://x.com/other/status/123456789011'],
    breaks:1,lines:['本文一行','二行目 '],emphasis:'大事',safe:true,words:true,errors:2,incomplete:1,refused:true,
    calls:['cdn.syndication.twimg.com']});
  passed('PASS keep publisher post lines, citation labels, safe links and attribution at each reply after X refusal');
  const protectedReplies=await p.evaluate(()=>{
    const base='https://nwknews.jp/archives/1234.html';
    const ad='<div><div><a rel="sponsored nofollow" href="https://www.amazon.co.jp/dp/B000000000?tag=shop-22">作品名 <b>Amazonで見る ›</b></a></div></div>';
    const exercise=(markup)=>{
      const root=document.createElement('div');
      root.innerHTML=markup+'<div data-reader-head="2">次</div><div data-reader-post="2">'+'続き'.repeat(75)+'</div>';
      removeMidArticleCommercialBlocks(root,base);
      return [root.querySelector('[data-reader-post="1"]')?.textContent||'',root.querySelectorAll('[data-reader-post]').length,
              root.querySelectorAll('[rel~=sponsored]').length,!!root.querySelector('a[href="/source"]'),!!root.querySelector('img')];
    };
    const plain='<div data-reader-post="1">冒頭<br>感想'+ad+'</div>';
    const mixed='<div data-reader-post="1"><div>感想<a href="/source">出典</a><img alt="写真">'+ad+'</div></div>';
    const footer='<section>'+ad+'</section>';
    return [exercise(plain),exercise(mixed),exercise(footer)];
  });
  assert.deepEqual(protectedReplies[0],['冒頭感想',2,0,false,false]);
  passed('PASS stop removal at a post boundary when a retail card follows the reply text');
  assert.deepEqual(protectedReplies[1],['感想出典',2,0,true,true]);
  passed('PASS keep nested editorial citation and photo beside an affiliate block');
  assert.deepEqual(protectedReplies[2],['',1,0,false,false]);
  passed('PASS remove a separate retail panel between genuine article sections');
  const quoteLayouts=await p.evaluate(()=>{
    const url='https://news4vip.livedoor.biz/archives/52599188.html';
    const post=n=>'<blockquote class="twitter-tweet"><p>引用'+n+'</p><a href="https://x.com/example/status/12345678'+n+'">リンク</a></blockquote>';
    const get=(tail,attrs='')=>{
      const doc=new DOMParser().parseFromString('<div class="ently_text"><iframe id="nqx-2026122720-123456781"></iframe></div><div class="article-body-more" '+attrs+'>'+tail+'</div>','text/html');
      doc.querySelector('iframe').setAttribute('srcdoc','<div id="post">'+post(1)+'</div>');
      const q=embeddedNews4vipBody(doc,url);
      return q?[...q.box.querySelectorAll('blockquote p')].map(e=>e.textContent):[];
    };
    return [get(post(2)+post(3)),get('<div>'+post(2)+post(3)+'</div>'),
            get(post(2)+post(2)),get('<div class="ad">'+post(2)+'</div>'),
            get(post(2),'style="display:none"'),get(post(2)+'<aside>'+post(3)+'</aside>')];
  });
  assert.deepEqual(quoteLayouts.slice(0,2),Array(2).fill(['引用1','引用2','引用3']));
  passed('PASS preserve the isolated opening quote and the direct or contained reactions in page order');
  assert.deepEqual(quoteLayouts.slice(2),[[],[],[],[]]);
  passed('PASS reject hidden and ad reactions, ambiguous quote containers and duplicate permalinks');
  const emptySlots=await p.evaluate(()=>{
    const attrs='data-ad-client="ca-pub-0000000000000000" data-ad-slot="0000000000"';
    const slot='<ins '+attrs+'></ins>';
    function clean(raw){
      const root=document.createElement('article');
      root.innerHTML=raw;
      stripRestoredOffers(root);
      const first=root.innerHTML;
      stripRestoredOffers(root);
      return [first,first===root.innerHTML];
    }
    const early='<p>記者の追記</p>', late='<p>次の段落</p>';
    const paired=clean(early+'<center>\n'+slot+'\n'+slot+'\n</center>'+late);
    const saved=clean(early+'<div>\n<div> '+slot+'</div><div>'+slot+'</div>\n</div>'+late);
    const mixed=clean('<div data-reader-post="1">本文の前半'+slot+'<ins>訂正</ins>本文の後半</div>');
    const linked=clean('<div id="destination">'+slot+'</div><a href="#destination">参照</a>');
    const examples=[
      '<ins>普通の追記</ins>', '<ins '+attrs+'>補足と本文</ins>',
      '<ins '+attrs+'><img alt="残す挿絵"></ins>', '<ins '+attrs+'><a href="#note">注釈</a></ins>',
      '<ins '+attrs+' datetime="2026-12-31"></ins>', '<ins '+attrs+' aria-label="補足"></ins>',
      '<ins data-ad-slot="0000000000"></ins>', slot.replace('ca-pub-','unrelated-'),
      slot.replace('0000000000"', 'x"'), '<code>'+slot+'</code>', '<pre>'+slot+'</pre>',
      '<blockquote>'+slot+'</blockquote>', '<div class="site-feedback-body">'+slot+'</div>',
      '<div class="comment-body">'+slot+'</div>', '<ins '+attrs+'>&nbsp;</ins>'
    ];
    return {paired,saved,mixed,linked,examples:examples.map(v=>{
      const root=document.createElement('div');root.innerHTML=v;
      const [html,same]=clean(v);return same&&html===root.innerHTML;
    })};
  });
  for(const sample of [emptySlots.paired,emptySlots.saved])
    assert.deepEqual(sample,['<p>記者の追記</p><p>次の段落</p>',true]);
  passed('PASS remove empty paired publisher ad slots and their anonymous wrappers in prepared and restored articles');
  assert.deepEqual(emptySlots.mixed,['<div data-reader-post="1">本文の前半<ins>訂正</ins>本文の後半</div>',true]);
  assert.deepEqual(emptySlots.linked,['<div id="destination"></div><a href="#destination">参照</a>',true]);
  assert.deepEqual(emptySlots.examples,Array(15).fill(true));
  passed('PASS preserve insertions, photos, citations, comment examples and fragment destinations around empty ads');
  const decoding=await p.evaluate(async()=>{
    const declared='text/html; charset=utf-8';
    const ascii=t=>Array.from(new TextEncoder().encode(t));
    const jp=Uint8Array.from([...ascii('<meta charset=EUC-JP><title>'),198,252,203,220,184,236,164,206,202,184,190,207,...ascii('</title>')]);
    const utf='元の本文と引用を保つ。誤った宣言でも日本語の情報を失わない。';
    const mojibake='���Υ����ȤϺ���ޤ�����';
    const label='元サイトの文字化けで判読できません';
    const clean=(host,line,child='')=>{
      const el=document.createElement('div');
      el.innerHTML='<div class="site-feedback-card"><span class="site-feedback-meta">4. 名前</span><div class="site-feedback-body">'+line+child+'</div></div>';
      describeUnreadableComments(el,'https://'+host+'/archives/300.html');
      describeUnreadableComments(el,'https://'+host+'/archives/300.html');
      return [el.textContent,el.querySelectorAll('.reader-source-damaged').length];
    };
    const read=(title,body)=>readerCheckedPayload({article:{title,html:'<p>'+body+'</p>',complete:true}},'https://test.example/3','');
    return {euc:decodeBuffer(jp.buffer,declared),utf:decodeBuffer(new TextEncoder().encode(utf).buffer,'text/html; charset=euc-jp')===utf,
      bad:[await read('����無効���',utf),await read('タイトル',mojibake.repeat(3))],
      valid:[await read('入力文字「�」の説明',utf),await read('星の表示例',utf+'�')],
      marker:clean('gahalog.2chblog.jp',mojibake),unrelated:clean('example.org',mojibake),
      mixed:clean('itainews.com',mojibake,'<a href="/link">注釈</a>'),
      ordinary:clean('itainews.com','一文字�の解説'),
      expected:['4. 名前'+label,1]};
  });
  assert(decoding.euc.includes('<title>日本語の文章</title>')&&decoding.utf);
  passed('PASS select a Japanese encoding from conflicting declarations only with evidence of decoding damage');
  assert.deepEqual(decoding.bad,[false,false]);
  assert.deepEqual(decoding.valid,[true,true]);
  passed('PASS reject seriously garbled title or article text even with a complete response and keep isolated marks');
  assert.deepEqual(decoding.marker,decoding.expected);
  assert.equal(decoding.unrelated[1],0);assert.equal(decoding.mixed[1],0);assert.deepEqual(decoding.ordinary,['4. 名前一文字�の解説',0]);
  passed('PASS report the exact unreadable publisher comment marker without changing author, link, or normal reply');
  const leadSafety=await p.evaluate(()=>{
    const headline='表紙付きの特集記事をどう読むか考えた';
    function clean(host,lead,title=headline,within=''){
      const root=document.createElement('div');
      root.innerHTML=lead+'<div data-reader-head="1">1</div><div data-reader-post="1">本文'+within+'</div>';
      for(const marker of root.querySelectorAll('i[data-template]'))marker.remove();
      removeRepeatedReaderLead(root,'https://'+host+'/archives/100.html',title);
      return [root.textContent,root.querySelectorAll('img').length,root.querySelectorAll('a').length];
    }
    const cover='<dd><span>'+headline+'…</span><br><img alt="表紙"></dd>';
    const pane='<ul><li><a title="前の記事の見出し" href="https://nwknews.jp/archives/90.html">&lt; 前の記事の見出し</a></li>'+
      '<li><a title="次の記事の見出し" href="https://nwknews.jp/archives/101.html">次の記事の見出し &gt;</a></li></ul>';
    const intro=headline+'<br>';
    const market='<div class="article-body-inner"><p>本記事はアフィリエイト広告を含みます。</p>'+
      Array.from({length:12},(_,i)=>'<div class="amazon Default"><div class="itemTitle"><a href="https://www.amazon.co.jp/dp/B00TEST0'+(i+10)+'?tag=demo-22">商品</a></div></div>').join('')+'</div>';
    const shop=(html,title='Amazonの年末福袋')=>offerOnlyPage(new DOMParser().parseFromString(html,'text/html'),'https://itsoku.org/archives/100.html',title);
    return {nav:clean('nwknews.jp',pane,headline,pane),normal:clean('nwknews.jp',pane.replace('次の記事の見出し &gt;','出典')),
      wrong:clean('nwknews.jp',pane.replace('/90.html','/100.html')),other:clean('example.org',pane),
      split:clean('kanasoku.info',intro.replace('特集','特<i data-template></i>集')),
      opener:clean('kanasoku.info',intro),notSame:clean('kanasoku.info',intro,headline+'第2部'),
      cover:clean('kyousoku.net',cover,headline+'・・・・・・'),quote:clean('kyousoku.net','',headline,cover),
      source:clean('kanasoku.info','<a href="/info">'+headline+'</a><br>'),
      offers:[shop(market),shop(market.replace('アフィリエイト広告','写真')),shop(market.replace('<p>','<div class="t_b">返信</div><p>')),
              shop(market+'<li class="comment-body">読者の意見</li>'),shop(market,'福袋の中身について語る')]};
  });
  assert.equal(leadSafety.nav[2],2);
  assert.deepEqual([leadSafety.normal[2],leadSafety.wrong[2],leadSafety.other[2]],[2,2,2]);
  passed('PASS remove the paired publisher pager ahead of the first reply only, preserving genuine links and in-post lists');
  assert.deepEqual(leadSafety.opener,['1本文',0,0]);
  assert.deepEqual(leadSafety.split,leadSafety.opener);
  assert(leadSafety.notSame[0].startsWith('表紙付き'));
  assert.equal(leadSafety.source[2],1);
  passed('PASS remove an exact standalone Kana headline at the opener without removing linked or different text');
  assert.deepEqual(leadSafety.cover,['1本文',1,0]);
  assert(leadSafety.quote[0].includes('表紙付き')&&leadSafety.quote[1]===1);
  passed('PASS remove repeated Kyousoku headline text before the cover while retaining the picture and quoted text');
  assert.deepEqual(leadSafety.offers,[true,false,false,false,false]);
  passed('PASS exclude a tagged grab bag catalogue only with an affiliate notice and without an actual discussion');
  const earlyArticle=await p.evaluate(()=>{
    const sponsor='<a rel="sponsored nofollow" href="https://www.amazon.co.jp/dp/1234567890?tag=demo-22"><img alt="表紙"><span>【PR】作品をAmazonで見る</span></a>';
    const base='https://nwknews.jp/archives/1234.html';
    const doc=new DOMParser().parseFromString('<div class="article-body-inner"><div class="t_b">本文<img alt="写真"></div>'+sponsor+
      '<a href="https://www.amazon.co.jp/dp/1234567890"><img alt="書影"></a>'+
      '<a href="https://example.org">Amazonで見るという表現</a></div><div class="comment-body">'+sponsor+'</div>','text/html');
    removeTemplateFurniture(doc,base);
    const scope=doc.querySelector('.article-body-inner');
    return [[...scope.querySelectorAll('img')].map(i=>i.alt),scope.textContent,doc.querySelectorAll('.comment-body a').length];
  });
  assert.deepEqual(earlyArticle,[['写真','書影'],'本文Amazonで見るという表現',1]);
  passed('PASS exclude tagged sponsored Amazon art before marking lead photos while retaining genuine art and comments');
  const mathMarkup=await p.evaluate(()=>{
    const render=(content,host='matometanews.com')=>{
      const t=document.createElement('template');t.innerHTML='<div data-reader-post="1">'+content+'</div>';
      restoreInnerProductText(t.content,'https://'+host+'/archives/123.html',content);
      return [t.content.textContent,t.content.querySelectorAll('em').length];
    };
    const formula='内積を考えると<br><v,e2>=2 <em>第二成分</em>';
    return [render(formula),render(formula,'example.org'),render('<v,e2>=2'),render('内積<v,e2 class="widget">=2'),render('内積&lt;v,e2&gt;=2')];
  });
  assert.deepEqual(mathMarkup,[['内積を考えると<v,e2>=2 第二成分',1],['内積を考えると=2 第二成分',1],['=2',0],['内積=2',0],['内積<v,e2>=2',0]]);
  passed('PASS repair the source inner product token without changing its following text or interpreting HTML');
  const decodedPreview=await p.evaluate(async()=>{
    const run=async(switchSource,move=false,placeholder=false)=>{
      const root=document.createElement('div');
      root.innerHTML='<div data-reader-post="1"><div class="prepared-video" data-video-key="a"><button class="prepared-video-play">再生</button></div> <a><img></a></div>';
      const img=root.querySelector('img'),card=root.querySelector('.prepared-video');
      const src='/prepared/assets/'+'0'.repeat(64)+'.jpg';
      img.dataset.originalSrc=src;
      const canvas=document.createElement('canvas');canvas.width=canvas.height=400;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle='#202020';ctx.fillRect(0,0,400,400);
      ctx.fillStyle='#fff';ctx.beginPath();ctx.moveTo(184,172);ctx.lineTo(240,200);ctx.lineTo(184,228);ctx.fill();
      pairReaderClip(card,{kind:'video',key:'a',url:''},{url:'https://inutomo11.com/archives/1.html'});
      if(placeholder){
        const blank=document.createElement('canvas');
        blank.width=blank.height=2;
        img.src=blank.toDataURL();
        await img.decode();await new Promise(done=>requestAnimationFrame(done));
      }
      if(switchSource)img.dataset.originalSrc=src.replace('000','111');
      if(move)card.after(document.createTextNode('別の話題'));
      img.src=canvas.toDataURL();await img.decode();
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      img.dispatchEvent(new Event('load'));
      return [root.querySelectorAll('.reader-clip-preview').length,root.querySelectorAll('img').length];
    };
    return [await run(false),await run(true),await run(false,true),await run(false,false,true),await run(true,false,true)];
  });
  assert.deepEqual(decodedPreview,[[1,1],[0,1],[0,1],[1,1],[0,1]]);
  passed('PASS match the poster after deferred image decoding and leave changed sources and unrelated photos alone');
  const restoredQuoteMedia=await p.evaluate(async()=>{
    const asset=prepareAsset;
    const key=k=>'/prepared/assets/'+k.repeat(64)+'.jpg';
    const check=async(native,parts,fail=false)=>{
      const holder=document.createElement('div'),card=document.createElement('div'),warnings=[];
      card.className='x-static-card';
      if(native)card.innerHTML='<img src="'+key('a')+'">';
      const source=parts.map(k=>'<img data-required-media="1" data-src="https://cdn.example.test/'+k+'.jpg">').join('');
      holder.innerHTML=source+'<img width="18" height="18" alt="avatar" data-src="https://cdn.example.test/avatar.jpg">';
      const before=[...holder.querySelectorAll('[data-required-media]')],pending=new Set(before);
      let calls=0;
      prepareAsset=async url=>{
        calls++;
        if(fail)throw Error('test source unavailable');
        const k=new URL(url).pathname[1];return key(k==='d'?'a':k);
      };
      await restoreXSourceImages(card,[holder],true,warnings,pending);
      const shown=[...card.querySelectorAll('img')];
      const accounted=shown.filter(img=>pending.delete(img)).length;
      return [shown.map(img=>img.getAttribute('src').split('/').pop()[0]).join(''),accounted,
        pending.size,calls,warnings.filter(w=>w.media_type==='x-image'&&!w.completed&&w.required_reply).length,
        card.querySelectorAll('a.prepared-image-fallback').length];
    };
    try{
      return [await check(false,['a','a','b']),await check(true,['a','b','d']),
        await check(false,['a'],true),await check(false,['a','b','c','d','e'])];
    }finally{prepareAsset=asset}
  });
  assert.deepEqual(restoredQuoteMedia[0],['ab',2,0,2,0,0]);
  passed('PASS carry required quoted pictures through a card replacement and preserve source order');
  assert.deepEqual(restoredQuoteMedia[1],['ab',2,0,3,0,0]);
  passed('PASS retain extra publisher photos on a media card and collapse only identical saved bytes');
  assert.deepEqual(restoredQuoteMedia[2],['',0,1,1,1,1]);
  passed('PASS a failed quoted picture keeps its retry evidence and is never counted as transferred');
  assert.deepEqual(restoredQuoteMedia[3],['abc',3,1,4,0,0]);
  passed('PASS keep the bounded media budget without clearing an unprocessed required photo');
  const cardTransfer=await p.evaluate(async()=>{
    const normal=window.fetch,asset=prepareAsset,holder=document.createElement('div');
    document.body.append(holder);
    try{
      const url='https://x.com/letters/status/123456789012';
      const post=n=>'<div data-reader-post="'+n+'" data-required-reply="1">'+
        '<blockquote class="twitter-tweet"><p>保存する引用の本文と返信 '+n+
        '<img data-required-media="1" data-src="https://cdn.example.test/shared.jpg"></p>'+
        '— 元記事の投稿者 <a href="'+url+'">日付</a></blockquote></div>';
      holder.innerHTML=post(1)+post(2);
      protectXEmbeds(holder,location.href);
      window.fetch=async()=>new Response('',{status:429});
      prepareAsset=async()=>'/prepared/assets/'+'e'.repeat(64)+'.png';
      const pending=new Set(holder.querySelectorAll('img[data-required-media="1"]')),before=pending.size;
      const warnings=[];
      await prepareXPosts(holder,warnings,pending);
      cleanupXEmbedDuplicates(holder);
      const owners=[...holder.querySelectorAll('.x-static-card img')].filter(img=>pending.delete(img))
        .map(img=>img.closest('[data-reader-post]')?.dataset.readerPost);
      return [before,owners,pending.size,warnings.filter(w=>w.media_type==='x'&&!w.completed).length];
    }finally{holder.remove();window.fetch=normal;prepareAsset=asset}
  });
  assert.deepEqual(cardTransfer,[2,['1','2'],0,1]);
  passed('PASS preserve a shared picture at both quoted replies while keeping the X refusal separate');
  const fallbackProof=await p.evaluate(async()=>{
    const original=window.fetch,box=document.createElement('div'),warnings=[];
    document.body.append(box);
    try{
      box.dataset.requiredReply='1';
      const href='https://x.com/letters/status/223456789012';
      const native='<blockquote class="twitter-tweet"><p>掲載された文章<br>後半 <a href="https://example.org/report">参照</a></p>'+
        '— 図書室 (@letters) <a href="'+href+'">掲載日の表示</a></blockquote>';
      box.innerHTML='読者が紹介したレポートについての書き込み。'.repeat(4)+native;
      protectXEmbeds(box,location.href);
      window.fetch=async u=>new URL(u).hostname==='cdn.syndication.twimg.com'?new Response('',{status:404}):
        Response.json({provider_name:'X',type:'rich',url:href,author_name:'図書室',author_url:'https://x.com/letters',html:native});
      await prepareXPosts(box,warnings);
      const card=box.querySelector('.x-static-card');
      return [card?.dataset.xSource,card?.querySelector('.x-static-text a')?.href,
        card?.querySelector('.x-static-text')?.innerText.split('\n').length-1,card?.textContent.includes('掲載日の表示'),
        card?.textContent.match(/図書室/g)?.length,warnings.some(w=>w.required_reply&&!w.completed)];
    }finally{window.fetch=original;box.remove()}
  });
  assert.deepEqual(fallbackProof,['oembed','https://example.org/report',1,true,1,true]);
  passed('PASS keep the exact local quote with matching oEmbed text and retain unresolved attachment status');
  const sourceProof=await p.evaluate(()=>{
    const make=s=>new DOMParser().parseFromString(s,'text/html');
    const anchor=host=>'<a href="https://'+host+'/test/read.cgi/news/1234567890/l50?foo=bar">引用元</a>';
    const excluded='<aside>'+anchor('news.open2ch.net')+'</aside><div id="comments">'+anchor('news.open2ch.net')+'</div>';
    const genuine=make(excluded+anchor('a.5ch.net')+anchor('b.2ch.sc')+anchor('fake5ch.io'));
    const multiple=make(anchor('a.5ch.io')+anchor('news.open2ch.net'));
    const shop='https://honwaka2ch.livedoor.biz/archives/200.html';
    const linked=n=>'<div class="amazon Default"><div class="pictBox"><a href="https://www.amazon.co.jp/dp/'+n+'?tag=example">商品</a></div></div>';
    const catalogue='<div class="article-body-inner"><div>本日のセール</div>'+linked(1)+linked(2);
    const offer=offerOnlyPage(make(catalogue+'</div>'),shop,'期間限定セール');
    const conversation=offerOnlyPage(make(catalogue+'<p>1 名前：読者 2026/12/26 12:14:01</p></div>'),shop,'期間限定セール');
    const article=offerOnlyPage(make(catalogue+'</div>'),'https://example.org/archives/200.html','期間限定セール');
    const albums=Array.from({length:18},(_,i)=>'<a href="https://livedoor.blogimg.jp/pics/'+i+'.jpg">'+
       '<img class="pict" src="https://livedoor.blogimg.jp/pics/'+i+'.jpg"></a>').join('');
    const book=make('<div class="article-body"><div class="article-body-inner"><p>連載の扉</p></div>'+
       '<div class="article-body-more"><div>'+albums+'</div><p>最終ページの後記</p><div id="ad2">宣伝</div></div></div>');
    const album=imageChapter(book,'https://nwknews.jp/archives/1234.html');
    const kept=album&&Array.from(album.querySelectorAll('img'),img=>new URL(img.getAttribute('src'),location.href).searchParams.get('url'));
    return [citedThread(genuine),citedThread(multiple),offer,conversation,article,kept,album?.textContent];
  });
  assert.deepEqual(sourceProof,['ch/news/1234567890','',true,false,false,Array.from({length:18},(_,i)=>'https://livedoor.blogimg.jp/pics/'+i+'.jpg'),'連載の扉最終ページの後記']);
  const archiveForms=await p.evaluate(()=>{
    const make=t=>new DOMParser().parseFromString(t,'text/html');
    const check=(host,t)=>{
      const u='https://'+host+'/archives/312.html';
      const doc=make('<div class="article-body">'+t+'</div>');
      removeTemplateFurniture(doc,u);
      const rows=threadParts(doc,u);
      return rows.map(r=>[r.num,r.label.includes('◇'),r.text,!!r.head.querySelector('img')]);
    };
    const stamp='2020/02/20(木) 08:05:10.12';
    const dd='<dl><dt>2 ：'+stamp+'</dt><dd class="t_b">続き</dd></dl>';
    const flat='<div class="div-custom"><span class="num">2:</span><span class="name">匿名</span>'+
        '<span class="time">'+stamp+'</span><span class="unq-id">ID:ABC12345</span><p>続き</p></div>';
    const list=[
      check('gahalog.2chblog.jp','<div class="t_h"><div>◇ 2:<span>匿名</span>'+stamp+'</div></div><div class="t_b">続き</div>'),
      check('toushichannel.net','<div><div class="t_h">2:<span>'+stamp+'</span></div></div><div class="t_b">続き</div>'),
      check('kyousoku.net',dd),check('blog.livedoor.jp/jyoushiki43',dd),
      check('ayacnews2nd.com',flat),
      check('kasemato.net','<div id="post-2"><div>2:匿名 '+stamp+'</div><div>続き</div></div>'),
      check('news.2chblog.jp','<div id="resid2"><div><u>2</u>:匿名 '+stamp+'</div><div>続き</div></div>'),
      check('www.watch2chan.com','<div class="entry-content"><p><span>2:<span>'+stamp+'</span></span><span><strong>続き</strong></span></p></div>'),
      check('2logch.com','<div class="res"><div class="res_h">2：匿名</div><div class="res_b2">続き</div></div>'),
      check('news4vip.livedoor.biz','<div class="ently_text"><div><span><img alt="冒頭"><br>2:<b>匿名</b> '+stamp+'</span><br><font><b>続き</b></font></div></div>'),
      check('unrelated.test',flat+dd),
      check('kyousoku.net','<dl><dt>3 番目の例</dt><dd>説明</dd></dl>')
    ];
    const raw='<div class="article-content"><div class="article-body"><img src="https://livedoor.blogimg.jp/test/a.jpg">'+
     '<br>1:01/11(木) 18:47:01.930:<b><span>ABCDEFGHIJ</span></b><br>冒頭<br>'+
     '<div>12:01/11(木) 18:48:01.930:KLMNOPQRST</div><div>末尾</div>'+
     '<div class="ninki_article">人気記事</div></div></div>';
    const part=readArchiveBody(make(raw),'https://fesoku.net/archives/100.html');
    const guard=readArchiveBody(make(raw.replace('12:01/11','12:01_11')),'https://fesoku.net/archives/100.html');
    return [list,part?.records.map(q=>[q.num,q.text,q.label.endsWith('ABCDEFGHIJ')]),
      part?.box.querySelectorAll('img').length,guard===null];
  });
  assert.deepEqual(archiveForms,[[...Array.from({length:10},()=>[['2',false,'続き',false]]),[],[]],
    [['1','冒頭',true],['12','末尾',false]],1,true]);
  const quotes=await p.evaluate(async()=>{
    const u='https://news.2chblog.jp/archives/1234.html';
    const frame='https://richlink.blogsys.jp/embed/a1111111-2222-3333-4444-555555555555';
    const html='<div class="ogp-body"><a class="ogp-link" href="https://news.yahoo.co.jp/articles/123">'+
     '<div class="ogp-image" style="background-image:url(https://newsatcl-pctr.c.yimg.jp/article.jpg)"></div>'+
     '<div class="ogp-box"><div class="ogp-title">公開された見出し</div><div class="ogp-sub">見出しの説明</div></div></a></div>';
    const run=async(src,markup,final=frame)=>{
      const doc=new DOMParser().parseFromString('<div class="article-body"><div id="resid1"><div>1:名前</div><div>'+
       '<iframe src="'+src+'"></iframe></div></div><aside><iframe src="'+frame+'"></iframe></aside></div>','text/html');
      let n=0;
      try{
        await recoverNewsQuotes(doc,u,async()=>{n++;return {text:markup,finalUrl:final};});
        return [n,doc.querySelector('a')?.textContent,doc.querySelectorAll('img').length,doc.querySelectorAll('iframe').length];
      }catch{return [n,'error'];}
    };
    return [await run(frame,html),await run(frame,html.replace('article.jpg','ogp_default.png')),
       await run(frame,html.replace('news.yahoo.co.jp','www.amazon.co.jp')),
       await run(frame,'<p>404</p>'),await run(frame,html,frame+'?next'),
       await run(frame.replace('.jp/','.jp.example/'),html)];
  });
  assert.deepEqual(quotes,[[1,'公開された見出し',1,1],[1,'公開された見出し',0,1],
    [1,'error'],[1,'error'],[1,'error'],[0,undefined,0,2]]);
  passed('PASS legacy templates, isolated labels and publisher citations');
  const commerce=await p.evaluate(()=>{
    const doc=t=>new DOMParser().parseFromString(t,'text/html');
    const base=h=>'https://'+h+'/archives/441.html';
    const make=n=>'<a href="https://www.amazon.co.jp/dp/'+n+'?tag=shop">シリーズの紹介文</a>';
    const offers=Array.from({length:12},(_,i)=>'<div class="amazon Default"><div class="pictBox">'+
      make(i)+'</div><div class="itemTitle">'+make(i)+'</div></div>').join('');
    const it='<div class="article-body-inner">'+offers+'</div>';
    const promo='<div class="article_bodymore">'+Array.from({length:13},(_,i)=>'<blockquote>'+make(i)+'</blockquote>').join('')+'</div>';
    const cat=(h,q)=>offerOnlyPage(doc(q),base(h),'期間限定セール');
    const summary=[cat('itsoku.org',it),cat('jin115.com',promo),
       cat('itsoku.org',it+'<div class="article-body-more"><div class="t_b">記事についての意見です。</div></div>'),
       cat('jin115.com',promo.replaceAll('?tag=','?q=')),cat('other.org',it)];
    const run=(h,q)=>{
      const root=doc(q).body;removePublisherNavigation(root,base(h));
      return [root.textContent,root.querySelectorAll('a').length,root.querySelectorAll('img').length];
    };
    const thread='<div class="t_b">読みたい本はここです。<a href="https://link.amazon/abcdefghi">https://link.amazon/abcdefghi</a>'+
      '<a href="https://example.com/report">出典</a>末尾</div>';
    const count=run('ideal2ch.livedoor.biz',thread+offers);
    const reference=run('itsoku.org','<aside><a href="https://docs.example.com/a"><img><span><span>引用元</span></span><span>本文</span></a></aside>');
    const links='<div class="f1link-card"><div class="f1link-label">おすすめ</div><ul class="f1link-list">'+
      '<li><a href="https://moudamepo.com/a">宣伝</a></li><li><a href="https://2channeler.com/b">紹介</a></li></ul></div>';
    const real=run('crx7601.com','<div class="t_b">開始'+links+'<blockquote><a href="https://news.example.com/a">元記事</a></blockquote>終了</div>');
    const sale=run('itsoku.org','<div class="t_b">画像の見え方<a href="https://www.amazon.co.jp/dp/1?tag=test">本の名前</a></div>');
    return {summary,count,reference,real,sale};
  });
  assert.deepEqual(commerce,{summary:[true,true,false,false,false],count:['読みたい本はここです。出典末尾',1,0],
    reference:['引用元本文',1,1],real:['開始元記事終了',1,0],sale:['画像の見え方本の名前',0,0]});
  passed('PASS tagged catalogues vs articles, external sources and mid-post feeds');
  const distinct=await p.evaluate(()=>{
    const example='https://gossip1.net/article/12345.html';
    const msg='地図の新しい路線について';
    const text=(i)=>'<div class="ent_res"><div class="ent_header" id="res_'+i+'">'+
      '<span class="ent_num">'+i+' </span><span class="ent_name">住民</span> '+
      '<span class="ent_data">2026/12/27(日) 10:01:02.12</span><span class="ent_id"> ID:abc'+i+'</span></div>'+
      '<div class="ent_body"><p class="ent_body_p">'+msg+i+'</p></div></div>';
    const feedback='<li class="comment-set" id="comment-2"><span class="comment-author">投稿者</span>'+
      '<time class="comment-date">2026/12/28 10:24</time><div class="comment-body">'+msg+'1</div></li>';
    const probe=(rows,canonical=true)=>{
      const archive='<div class="article__content"><div class="qwer">'+text(1)+'<h4>オススメ記事</h4>'+text(2)+'</div></div>';
      const html='<nav><span>Comment</span></nav>'+archive+
        (canonical?'<div class="module module--comments"><h3>この記事へのコメント</h3><div class="comments"><ul class="comments__list">'+rows+'</ul></div></div>':
          '<h3>この記事へのコメント</h3><div id="comments"><ul>'+rows+'</ul></div>');
      const doc=new DOMParser().parseFromString(html,'text/html'),out=doc.createElement('div');
      const records=threadParts(doc,example);
      const count=appendSiteCommentCards(out,doc,'gossip1',example);
      return [records.map(r=>r.num),count,out.querySelectorAll('.site-feedback-card').length,
        !!out.textContent.includes(msg+'2'),!!out.textContent.includes(msg+'1')];
    };
    const ex='<dl><dt><span>3</span>：名前 2026/12/28</dt><dd>図書室</dd><dt>8：氏名 2026/12/28</dt><dd>参考資料</dd></dl>';
    const gold=new DOMParser().parseFromString('<div class="article-main1">'+ex+'</div><dl><dt>1: 辞書</dt><dd>説明</dd></dl>','text/html');
    const forum=new DOMParser().parseFromString('<div class="article__content"><div class="qwer">'+
       '<div class="ent_res center"><img src="https://example.org/intro.jpg"></div>'+
       text(1).replace('class="ent_body"','class="ent_ichi"').replace('</p>','<img src="https://example.org/first.jpg"></p>')+
       text(8).replace('</p>','<video src="https://example.org/eighth.mp4"></video></p>')+'</div></div>','text/html');
    const notes=threadParts(forum,example),bundle=makeGossip1BodyBundle(forum,'');
    const original=firstReplyStats(forum.body);
    for(const node of bundle.querySelectorAll('[data-reader-head]'))putThreadLabel(node,notes[Number(node.dataset.readerHead)-1]);
    for(const node of bundle.querySelectorAll('[id],[class]')){node.removeAttribute('class');node.removeAttribute('id');}
    const final=firstReplyStats(bundle);
    const restored=prepareRawFirstReply(forum,forum.body,example);
    const replaced=restored&&replacePreparedFirstReply(bundle,restored),later=firstReplyStats(bundle);
    const eighth=bundle.querySelectorAll('[data-reader-number="8"]').length;
    return [probe(''),probe(feedback),probe(feedback,false),threadParts(gold,'https://goldennews.blog.jp/archives/2345.html').map(q=>q.num),
            [original.present,original.images,original.video,final.present,final.images,final.video,replaced,later.present,later.images,later.video,eighth]];
  });
  assert.deepEqual(distinct,[[['1','2'],0,0,false,false],[['1','2'],1,1,false,true],[['1','2'],1,1,false,true],['3','8'],[true,1,false,true,1,false,true,true,1,false,1]]);
  passed('PASS numbered definitions, forum and reader comments in their own sections');
  const packed=await p.evaluate(n=>{
    const cells=Array.from({length:n},(_,i)=>{
      const seq=i+1;
      return '<div id="comment-'+seq+'"></div><span id="cmnt'+seq+'">'+
        '<span class="comment-author">'+seq+' 名前 ： 読者'+seq+'番 投稿日：2025-07-31 23:30 '+
        '<a href="#comment_area">▼このコメントに返信</a></span><span class="comment-body">同じ感想です</span></span><hr>';
    }).join('');
    const doc=new DOMParser().parseFromString('<ol><li class="comment-set"><ul class="comment-info">'+cells+'</ul></li></ol>','text/html');
    const records=captureReaderFeedback(doc,'https://himasoku.com/archives/12345678.html');
    const box=document.createElement('div');
    const result=appendReaderFeedback(box,[records,[records[0]]]);
    return {count:records.length,appended:result?.final,
      isolated:records.every((r,i)=>r.number===String(i+1)&&r.meta.includes('読者'+(i+1)+'番')&&
        r.meta.includes('2025-07-31')&&!/[▼]|返信/.test(r.meta)&&r.meta.length<70&&r.body==='同じ感想です'),
      last:box.querySelector('.site-feedback-card:last-child')?.dataset.commentNumber};
  },32);
  assert.deepEqual(packed,{count:32,appended:32,isolated:true,last:'32'});
  passed('PASS packed comments, independent headers, equal reactions, duplicate block');
  const fidelity=await p.evaluate(async()=>{
    const read=(text,url='https://news.2chblog.jp/archives/912.html')=>{
      const doc=new DOMParser().parseFromString(text,'text/html');
      const rows=captureReaderFeedback(doc,url);
      const root=document.createElement('div');appendReaderFeedback(root,[rows]);
      const cards=[...root.querySelectorAll('.site-feedback-card')];
      return cards.map(c=>[c.dataset.commentNumber||'',c.querySelector('.site-feedback-meta')?.textContent||'',
        c.querySelector('.site-feedback-body').textContent,c.querySelectorAll('img').length]);
    };
    const identity=read('<ol><div id="comment-17"></div><li class="comment-set"><ul class="comment-info">17：'+
     '<li class="comment-author">匿名</li><li class="comment-date">2026年1月2日 15:40</li><li class="comment-body">'+
     '<img src="https://parts.blog.livedoor.jp/img/star/3.gif" alt="3">先頭'+
     '<img src="//static.fc2.com/image/v/345.gif" class="emoji">末尾</li></ul></li>'+
     '<div id="comment-9"></div><li class="comment-set"><span class="comment-author">9. 甘夏</span>'+
     '<div class="comment-body"><img src="https://parts.blog.livedoor.jp/img/face/1.gif" alt="1">>>17 賛成です</div></li></ol>');
    const opaque=read('<ol><li class="comment" id="comment-888123"><div class="comment-body"><div class="comment-author">筆者</div>'+
        '<div class="commentmetadata">2026年1月2日 15:00</div><p>本文</p></div></li></ol>','https://2logch.com/archives/test.html');
    const f=read('<div class="commentwrap"><div class="commentheader"><span class="commentnumber"></span>. 寄稿者'+
      '<span class="commentdate"> 2026年1月2日 14:55</span></div><div class="commentbody" id="com_21999332">絵文字'+
      '<img class="emoji" src="https://static.fc2.com/image/v/345.gif"></div></div>','https://sample.example/archives/112.html');
    const same=read('<li class="comment-set"><span class="comment-author">17. 読者</span><span class="comment-body">同じ</span></li>'+
     '<li class="comment-set"><span class="comment-author">8. 読者</span><span class="comment-body">同じ</span></li>');
    return {identity,opaque,f,same};
  });
  assert.deepEqual(fidelity.identity,[['17','17　匿名 2026年1月2日 15:40','先頭末尾',2],['9','9. 甘夏','>>17 賛成です',1]]);
  assert.deepEqual(fidelity.opaque,[['','筆者 2026年1月2日 15:00','本文',0]]);
  assert.deepEqual(fidelity.f,[['','寄稿者 2026年1月2日 14:55','絵文字',1]]);
  assert.deepEqual(fidelity.same.map(r=>[r[0],r[2]]),[['17','同じ'],['8','同じ']]);
  passed('PASS publisher ordinals, opaque keys, same-text readers, inline rating and emoji');
  const vip='https://news23vip.livedoor.blog/archives/5902234.html';
  const older=n=>n+' 名前：<b>寄稿者</b> 2026/12/23(水) 14:00:00 ID:AB'+n+'<br>'+
     '<span>実際に読んで感じたことを記載した長めの投稿です。本文の順番も確認します。'+n+'</span><br>';
  const rated=n=>'<div id="comment-'+n+'"></div><li class="comment-set" id="comdiv_'+n+'"><ul class="comment-info">'+
     '<li class="comment-author">'+n+'. 感想</li><li class="comment-date">2026年12月23日 14:20</li>'+
     '<li class="comment-body" id="com_'+n+'"><img src="//parts.blog.livedoor.jp/img/star/3.gif" alt="3">感想本文'+n+'</li></ul></li>';
  await p.goto(server+'/prepare.html?worker=1&url='+encodeURIComponent(vip));
  const vipProbe=await p.evaluate(async({raw,vip})=>{
    fetchDecoded=async u=>{if(u!==vip)throw Error('unavailable');return {text:raw,finalUrl:vip};};
    fetchVipperOreCommentPage=async()=>{throw Error('no lite page')};
    const x=await extractArticle();
    const frag=document.createElement('template');frag.innerHTML=x.html;
    const cards=[...frag.content.querySelectorAll('.site-feedback-card')];
    const hub=document.createElement('div');
    hub.innerHTML='<div class="article-body"><span>今週の人気記事</span><div class="popularArticlesWithImage"></div>'+
       '<div class="t_b">今週の人気記事</div><div class="comment-body">今週の人気記事</div></div>';
    removePublisherNavigation(hub,'https://hamusoku.com/archives/123.html');
    return [x.quality.forum.source,x.quality.forum.retained,cards.map(c=>[c.dataset.commentNumber,
      c.querySelector('.site-feedback-body').textContent,c.querySelector('img.reader-rating')?.getAttribute('src')?.startsWith('/prepared/assets/')]),
      hub.textContent,hub.querySelectorAll('.popularArticlesWithImage').length];
  },{raw:pageOf(older(1)+older(12)+older(9),rated(4)+rated(1)),vip});
  assert.deepEqual(vipProbe,[3,3,[['4','感想本文4',true],['1','感想本文1',true]],'今週の人気記事今週の人気記事',0]);
  assert.equal(log.attempts.filter(u=>u==='https://parts.blog.livedoor.jp/img/star/3.gif').length,1);
  passed('PASS reconstructed forum, distinct reader section, shared rating and adjacent popular widget');
  const failedRating=async raw=>{
    await p.goto(server+'/prepare.html?worker=1&url='+encodeURIComponent(vip));
    return p.evaluate(async({raw,vip})=>{
      fetchDecoded=async u=>{if(u!==vip)throw Error('unavailable');return {text:raw,finalUrl:vip};};
      fetchVipperOreCommentPage=async()=>{throw Error('no lite page')};
      let tries=0;
      const normal=prepareAsset;
      prepareAsset=async (url,...args)=>{
        if(String(url).startsWith('https://parts.blog.livedoor.jp/img/')){
          tries++;throw new Error('unavailable glyph');
        }
        return normal(url,...args);
      };
      let x;
      try{x=await extractArticle()}catch(e){return {error:e.message,tries}}
      const t=document.createElement('template');t.innerHTML=x.html;
      return {tries,rows:[...t.content.querySelectorAll('.site-feedback-body')].map(c=>c.textContent.trim()),
        warnings:x.warnings.filter(w=>w.media_type==='reader-rating').map(w=>[w.completed,w.failed_url.endsWith('/star/3.gif'),w.reason.includes('unavailable glyph')]),
        remote:t.content.querySelectorAll('img.reader-rating,[data-comment-source]').length,
        expected:x.comment_stats.expected,retained:x.comment_stats.final,posts:x.quality.forum.retained};
    },{raw,vip});
  };
  const failedRaw=pageOf(older(1)+older(12)+older(9),rated(4)+rated(1));
  assert.deepEqual(await failedRating(failedRaw),{tries:1,rows:['★3 感想本文4','★3 感想本文1'],
    warnings:[[false,true,true]],remote:0,expected:2,retained:2,posts:3});
  passed('PASS missing shared rating retains both ordered comments with explicit text value and a single warning');
  assert.deepEqual(await failedRating(failedRaw.replaceAll('/star/3.gif','/face/3.gif')),
    {tries:1,error:'unavailable glyph'});
  passed('PASS missing non-rating pictogram cannot be silently replaced by an unrelated numeric label');
  await start();
  const streams=await p.evaluate(async()=>{
    const parse=t=>new DOMParser().parseFromString(t,'text/html');
    const get=async(text,base,items)=>{
      const calls=[];
      try{
        const rows=await collectPublishedFeedback(parse(text),base,async url=>{
          calls.push(url);
          const data=items[url];
          if(!data)throw new Error('missing');
          return {text:data,finalUrl:data==='redirect'?base:url};
        });
        return [calls.length,...rows.map(r=>[r.number,r.meta,r.body])];
      }catch(e){return [calls.length,e.message]}
    };
    const o='https://crx7601.com/archives/290/', list=o.replace('archives','comments');
    const oj='<aside class="oj-comment-cta"><a class="oj-comment-cta-link" href="'+list+'">コメントを読む</a></aside>';
    const card=(id,body,nested='')=>'<li class="oj-comment-item comment" data-comment-id="'+id+'" id="comment-'+id+'"><article class="oj-comment-card">'+
      '<header class="oj-comment-card-header"><strong class="oj-comment-author">読者</strong><time>2026/12/28 14:30</time>'+
      '<span class="oj-comment-public-id">ID:R'+id+'</span><button>投票</button></header>'+
      '<div class="oj-comment-body">'+body+'</div></article>'+nested+'</li>';
    const all='<section class="oj-comments-section"><div class="oj-comments-heading"><p>3件</p></div>'+
      '<ol class="oj-comment-list">'+card(71,'親','<ol class="children">'+card(99,'子')+'</ol>')+card(75,'末尾')+'</ol></section>';
    const obj=await get(oj,o,{[list]:all});
    const bad=await get(oj.replace('290/','291/'),o,{[list]:all});
    const cut=await get(oj,o,{[list]:all.replace('3件','4件')});
    const redir=await get(oj,o,{[list]:'redirect'});
    const w='https://waranote.livedoor.biz/archives/77.html';
    const url='https://waranote.livedoor.biz/lite/archives/77/comments/1408642/';
    const war='<p class="article-header-commentnum"><a href="'+w+'#comments">コメント(3)</a></p>';
    const post=n=>'<article class="comment-list"><h3 class="comment-author"><span class="comment-id">'+n+'.</span> 返信者 <time>2026年12月28日 14:35</time></h3>'+
      '<p class="comment-body">返事'+n+'</p><div class="comment-reaction">投票する</div></article>';
    const wrap=t=>'<span class="comment-count-num">3</span><div class="comment-list-outer">'+t+'</div>';
    const one=wrap(post(1)+post(13))+'<a href="?p=2">次へ</a>';
    return {obj,bad,cut,redir,good:await get(war,w,{[url]:one,[url+'?p=2']:wrap(post(6))}),
      missing:await get(war,w,{[url]:one}),repeat:await get(war,w,{[url]:one,[url+'?p=2']:one})};
  });
  assert.deepEqual(streams.obj,[1,['','読者 2026/12/28 14:30 ID:R71','親'],['','読者 2026/12/28 14:30 ID:R99','子'],['','読者 2026/12/28 14:30 ID:R75','末尾']]);
  assert.equal(streams.bad[0],0);assert.match(streams.bad[1],/別記事/);
  assert.match(streams.cut[1],/不完全/);assert.match(streams.redir[1],/取得先/);
  assert.equal(streams.good[0],2);
  assert.deepEqual(streams.good.slice(1).map(x=>[x[0],x[2]]),[['1','返事1'],['13','返事13'],['6','返事6']]);
  assert.deepEqual(streams.missing,[2,'missing']);assert.match(streams.repeat[1],/重複/);
  passed('PASS read-only public comments, nested lists, page boundaries, redirect and truncation');
  const tpl=await p.evaluate(()=>{
    const parent='<div id="comments-list"><div class="comment-box"><div class="comment-header"><span class="comment-number">8</span> '+
      '<span class="comment-author">作者</span> <span class="comment-datetime">2026年12月28日 09:30</span></div><div class="comment-body">逆順</div></div></div>';
    const list='<section class="comments"><ul class="comment-list"><li class="comment-item"><div class="comment-meta">'+
      '<p class="comment-num">2:</p><p class="comment-author">読者</p><p class="comment-date">2026年12月28日 09:31</p>'+
      '<p class="comment-reply">返信</p></div><div class="comment-body">意見</div></li></ul></section>';
    const ryusoku='<li class="comment" id="comment-1"><article class="comment-body"><footer class="commentttl comment-meta">'+
      '<span class="comment-num">15</span> <span class="comment-metadata">26/12/28 11:29</span></footer><div class="commenttext">短文</div></article></li>';
    const wordpress='<section class="comment-list"><ol class="commets-list"><li id="comment-210004" class="comment"><div class="comment-meta">'+
      '4 ：読者：2026/12/28 11:29:47 ID:111</div><div class="comment-content"><p>本文のみ</p></div></li></ol></section>';
    const expected=captureReaderFeedback(new DOMParser().parseFromString(parent+list+ryusoku+wordpress,'text/html'),'https://fixture.test/archives/123.html');
    return expected.map(r=>[r.number,r.meta,r.body]);
  });
  assert.deepEqual(tpl,[['8','8 作者 2026年12月28日 09:30','逆順'],['2','2: 読者 2026年12月28日 09:31','意見'],
    ['15','15 26/12/28 11:29','短文'],['4','4 ：読者：2026/12/28 11:29:47 ID:111','本文のみ']]);
  passed('PASS publisher-specific comments, visible list numbers, names, IDs, timestamps');
  const checks=await p.evaluate(()=>{
    const cards=[{number:'6',meta:'筆者',body:'見本の例'}, {number:'3',meta:'読者',body:'異なる投稿'}];
    const broken=['swap','clip','meta','same','media'].map(t=>{
      const root=document.createElement('div');
      appendReaderFeedback(root,[cards]);
      const section=root.querySelector('section'), pair=section.querySelectorAll('.site-feedback-card');
      if(t==='swap')section.append(pair[0]);
      if(t==='clip')pair[1].lastElementChild.textContent='異なる投';
      if(t==='meta')pair[1].firstElementChild.textContent='別人';
      if(t==='same')pair[0].replaceWith(pair[1].cloneNode(true));
      if(t==='media')pair[0].lastElementChild.append(document.createElement('img'));
      try{verifyReaderCards(section,cards);return false;}catch(e){return /読者コメント/.test(e.message);}
    });
    const parse=(raw,url)=>{
      const doc=new DOMParser().parseFromString(raw,'text/html');
      removePublisherNavigation(doc,'https://'+url+'/archives/192.html');
      return [doc.body.textContent,doc.querySelectorAll('img').length,doc.querySelectorAll('a').length];
    };
    const quote='<blockquote>引用文<div class="amz-card"><a href="https://www.amazon.co.jp/dp/AAA?tag=abc">商品広告</a></div>'+
      '<span class="amz-card"><a href="https://fixture.test/">引用</a></span>続き</blockquote>';
    const offer='<a href="https://www.amazon.co.jp/dp/BBB?tag=t" onclick="p_kndt_count(product_name)">購入</a>';
    return {broken,quote:parse(quote,'blog.esuteru.com'),
      catalogue:parse('<div class="article-body">導入'+offer+'<div class="t_b">投稿'+offer+'</div>結び</div>','kasemato.net')};
  });
  assert.deepEqual(checks,{broken:[true,true,true,true,true],quote:['引用文引用続き',0,1],catalogue:['導入投稿購入結び',0,1]});
  passed('PASS content and order independent of count, targeted affiliate removal within a quote');
  const images=await p.evaluate(()=>{
    const extract=(host,html)=>{
      const doc=new DOMParser().parseFromString(html,'text/html');
      const url='https://'+host+'/archives/123.html';
      removePublisherNavigation(doc,url);
      captureArticleMedia(doc.body,url);
      return Array.from(doc.querySelectorAll('img'),img=>[img.dataset.src?.split('/').pop(),
        img.dataset.readerSources||'',img.getAttribute('src')?.includes('pagespeed_static')||false]);
    };
    const lead='<img src="/cover.jpg">',pic='<img src="/post.jpg">',post='<div class="t_b">'+pic+'</div>';
    const share='<a href="https://twitter.com/intent/tweet?url=example"><img src="/share.jpg" alt="ツイート"></a>';
    return [
      extract('taikankyohou.com','<header><img id="blog-header-image" src="/banner.jpg"></header>'+lead+post),
      extract('anihatsu.com','<div class="gazou-link-bottom-image"><img src="/link.jpg"></div>'+share+lead+'<div class="to-pagetop"><a href="#top"><img src="https://parts.blog.livedoor.jp/top.jpg"></a></div>'+post),
      extract('2logch.com','<div class="header-box"><div class="tn-logo-size"><img src="/logo.jpg"></div></div>'+lead+post),
      extract('rabitsokuhou.2chblog.jp','<div class="actre-grid"><div class="actre-item"><img src="/ad.jpg"></div></div>'+lead+'<div class="actre-grid"><div class="actre-item">'+post+'</div></div>'),
      extract('www.gadget2ch.com','<div class="eye-catch-wrap display-none">'+pic+'</div>'+lead+'<img src="/pagespeed_static/1.ABC-12.gif" data-pagespeed-lazy-src="/post.jpg">'),
      extract('kanasoku.info','<div class="rss2"><a href="https://open2ch.net"><img src="/open.jpg" alt="open2ch"></a></div><div id="blog-footer"><div class="rss1"><img src="/rss.jpg"></div></div>'+lead+post),
      extract('blog.esuteru.com','<header><div class="blog-title-outer"><h1 class="blog-title"><a data-ga-clickcount="title"><img src="/site.jpg"></a></h1></div></header>'+lead+post),
      extract('example.test','<div class="t_b">'+share+'</div>')
    ];
  });
  for(const row of images.slice(0,-1))assert.deepEqual(row,[['cover.jpg','',false],['post.jpg','',false]]);
  assert.deepEqual(images.at(-1),[['share.jpg','',false]]);
  passed('PASS mastheads, shared buttons, reader images and PageSpeed lazy sources');
  const detached=await p.evaluate(async()=>{
    const parse=async(site,markup)=>{
      const source='https://'+site+'/archives/232.html';
      const doc=new DOMParser().parseFromString('<article><div class="t_b">引用した本文</div>'+markup+'</article>','text/html');
      const result=await collectPublishedFeedback(doc,source);
      return [result.map(r=>r.body),doc.body.textContent.trim(),!!doc.querySelector('section,#commentlist,#comment_list')];
    };
    const field='<div class="commentwrap"><div class="commentheader">筆者</div><div class="commentbody">引用した本文</div></div>';
    const akb='<section id="article-options" class="comments"><ul class="comment-list"><li class="comment-item">'+
      '<div class="comment-meta"><p class="comment-num">1</p></div><div class="comment-body">読者の感想</div></li></ul></section>';
    const jin='<div id="comment_list"><h3>この記事へのコメント</h3><ul><li><dl><dt id="commentttl_1">1.読者</dt>'+
      '<dd id="commenttext_1" itemprop="text">読者の感想</dd></dl></li></ul></div>';
    const books='<article class="article"><h1 class="article-title">Kindleセールの読み物</h1><div class="article-body"><div class="article-body-inner">'+
      '<p>Kindleセールの対象を五十音で整理しています。短編や写真集も含む読み物を集めた特集です。<a href="https://link.amazon/AbCdE0123">案内</a></p>'+
      Array.from({length:12},(_,i)=>{
        const url='https://www.amazon.co.jp/dp/B0000000'+String(i+1).padStart(2,'0')+'?tag=demo-22';
        return '<div class="amazon Default"><div class="pictBox"><a href="'+url+'"><img src="https://m.media-amazon.com/images/test.jpg"></a></div>'+
          '<div class="itemTitle"><a href="'+url+'">検査番号'+i+'</a></div></div>';
      }).join('')+'</div></div></article>';
    const read=s=>{
      const doc=new DOMParser().parseFromString(s,'text/html');
      const base='https://itsoku.org/archives/123.html',t='Kindleセールの読み物';
      if(offerOnlyPage(doc,base,t))return 'offer';
      removeTemplateFurniture(doc,base);
      const root=makeItsokuBodyBundle(doc,t,base);
      return [root?.querySelectorAll('li').length,root?.querySelectorAll('a,img').length];
    };
    const doc=new DOMParser().parseFromString(jin,'text/html');
    return {akb:await parse('www.akb48matomemory.com',akb),jin:await parse('jin115.com',jin),
      anige:await parse('anige-sokuhouvip.com','<div id="commentlist">'+field+field+'</div>'),
      preserved:(await parse('anige-sokuhouvip.com','<div id="commentlist">'+field+field.replace('引用した本文','')+'</div>'))[2],
      quote:(await parse('jin115.com','<blockquote>'+jin+'</blockquote>'))[2],
      marker:!!findJin115ReactionMarker(doc),books:read(books),untrusted:read(books.replace('link.amazon/','link.amazon.invalid/'))};
  });
  assert.deepEqual(detached,{akb:[['読者の感想'],'引用した本文',false],jin:[['読者の感想'],'引用した本文',false],
     anige:[['引用した本文','引用した本文'],'引用した本文',false],preserved:true,quote:true,marker:false,books:[12,0],untrusted:'offer'});
  passed('PASS captured list appears once, quoted comments remain, title list contains no retailer links');
  const read=async(mode)=>{
    await start();
    return p.evaluate(async({mode,source,raw1,raw2})=>{
      const calls=[];
      fetchDecoded=async u=>{
        calls.push(u);
        if(u===source)return {text:raw1,finalUrl:source};
        if(u!==source+'?page=2')throw Error('unexpected follow');
        if(mode==='outage')throw Error('source timeout');
        return {text:mode==='repeat'?raw1:raw2,finalUrl:mode==='redirect'?source+'?page=4':u};
      };
      try{return {article:await extractArticle(),calls}}
      catch(e){return {error:e.message,calls}}
    },{mode,source,raw1,raw2});
  };
  await start();
  const galleryUrls=Array.from({length:7},(_,i)=>'https://i.imgur.com/Proof'+i+(i%2?'.jpeg':'.png'));
  const gallery=pageOf(reply(1,'最初のレスです。'+galleryUrls.map(x=>'<a href="'+x+'">'+x+'</a><br>').join('')+'最後の写真です。')+
    reply(3,'次のレスの本文をなくさずに最後まで保存する。駅前の様子も教えてほしい。')+
    reply(9,'もう一度見に行きたいです。'),'');
  const restored=await p.evaluate(async({gallery,source})=>{
    const address='https://itainews.com/archives/100.html';
    fetchDecoded=async u=>{if(u!==source)throw Error('unexpected follow');return {text:gallery,finalUrl:address}};
    const out=await extractArticle();
    const d=new DOMParser().parseFromString(out.html,'text/html');
    return [[...d.querySelectorAll('img')].map(i=>i.getAttribute('src')),d.querySelectorAll('a[href*="imgur.com"]').length,
      /最後の写真です。.*次のレスの本文.*もう一度/s.test(d.body.textContent)];
  },{gallery,source});
  assert.deepEqual(restored,[galleryUrls.map(u=>'/prepared/assets/'+hash(u)+'.png'),0,true]);
  passed('PASS all seven first-reply photo links still resolve in order after the integrity check');
  const lazyMedia=await p.evaluate(source=>{
    const d=new DOMParser().parseFromString('<a href="/large.jpg"><img src="/plugins/lazy_placeholder.gif" data-src="/small.jpg"></a>'+
      '<img src="/plugins/lazy-placeholder.gif?ver=1" data-src="/standalone.jpg"><img src="/plugins/lazy_placeholder.gif" data-src="/clip.gif">','text/html');
    captureArticleMedia(d.body,source);
    return Array.from(d.images,i=>animationCandidates(i).map(u=>new URL(u).pathname));
  },source);
  assert.deepEqual(lazyMedia,[['/large.jpg','/small.jpg'],['/standalone.jpg'],['/clip.gif']]);
  passed('PASS exclude lazy image placeholders from real GIF and high resolution candidates');
  const tutorial=await p.evaluate(()=>{
    const picture=(name,label,linked)=>'<figure class="wp-block-image">'+(linked?'<a href="https://hb.afl.rakuten.co.jp/abc/">':'')+
      '<img class="wp-image-721" src="https://iphone-mania.jp/wp-content/uploads/'+name+'.jpg" alt="'+label+'">'+(linked?'</a>':'')+'</figure>';
    const d=new DOMParser().parseFromString(picture('RakutenRebates','手順の解説')+picture('step2','楽天市場で表示された設定の例')+
      picture('example','楽天市場のおすすめ',true)+picture('sponsor-banner','説明')+'<p>'+'これは手順を解説する記事の続きの本文です。'.repeat(12)+'</p>','text/html');
    const url='https://iphone-mania.jp/news-12345/';
    removeStandalonePromoImages(d.body,url);
    stripNonArticleChromeBeforePrepare(d.body,url);
    return Array.from(d.images,i=>new URL(i.src).pathname.split('/').pop());
  });
  assert.deepEqual(tutorial,['RakutenRebates.jpg','step2.jpg']);
  passed('PASS keep unlinked editorial screenshots about retailers and remove affiliate and banner images');
  const history=await p.evaluate(()=>{
    const base='https://blog.livedoor.jp/love120331/archives/123.html';
    const image='<img class="pict" src="https://livedoor.blogimg.jp/sample/imgs/cover.jpg">';
    const head='<div class="t_h"><b>※画像はGIFになっております、クリック等でお楽しみください。</b><br>29: <span>2019/08/04(日) 20:42:12 ID:abc</span>';
    const opener=head+'</div><div class="t_b"><a href="https://livedoor.blogimg.jp/sample/imgs/run.gif">'+image+'</a></div>';
    const probe=(intro,url=base)=>{
      const doc=new DOMParser().parseFromString('<div class="article-body-inner">'+intro+'<div class="google-user-ad-mid">広告</div>'+
        '<div class="article-body-more"><div class="t_h">4: 2019/08/04(日) 20:42:35</div><div class="t_b">次の投稿</div></div></div>','text/html');
      removeTemplateFurniture(doc,url);
      const records=threadParts(doc,url);
      const body=pickRabbitThreadRegion(doc,doc.body);
      return [records.map(x=>x.num),records[0]?.label.includes('20:42:12 ID:abc'),body?.querySelectorAll('[data-reader-post="1"] img').length||0];
    };
    const cover='<div class="article-eyecatch"><a href="https://livedoor.blogimg.jp/sample/imgs/full.png">'+image+'</a></div>';
    const extract=photo=>{
      const doc=new DOMParser().parseFromString('<div class="article-body-inner">'+photo+
        '<div id="res1" class="resHtml"><div class="resBody">最初の投稿</div></div></div>','text/html');
      const box=makeKonoyubiReplyBlockBundle(doc);
      return [box.querySelectorAll('img').length,box.firstElementChild.tagName];
    };
    return [probe(opener),probe('<div class="t_h">'+opener+'</div>'),probe(head+image+'</div>'),probe(opener,'https://example.org/'),
      extract(cover),extract(cover.replace('livedoor.blogimg.jp','affiliate.invalid'))];
  });
  assert.deepEqual(history.slice(0,3),Array(3).fill([['29','4'],true,1]));
  assert.deepEqual(history[3][0],['4']);
  passed('PASS keep HeartLog photo openers before the fold in three byline variants');
  assert.deepEqual(history.slice(4),[[1,'A'],[0,'DIV']]);
  passed('PASS keep the Konoyubi full cover before the first reply without promoting a third party banner');
  const leads=await p.evaluate(()=>{
    const parse=src=>new DOMParser().parseFromString(src,'text/html');
    const cover='<img src="https://livedoor.blogimg.jp/a/cover.png">';
    const post=(n,what)=>'<div class="res_block"><div class="res_info"><span class="res_num">'+n+
       ':</span><span>読者 2026/12/29 15:02:00</span></div><div class="res_body">'+what+'</div></div>';
    const base='https://alfalfalfa.com/articles/555.html';
    const doc=parse('<div class="article_body"><div class="eye-catch">'+cover+'</div>'+
      post(1,'第一声')+'</div><div class="article_bodymore">'+post(8,'別のレス')+'</div>');
    threadParts(doc,base);
    const first=rawFirstReplyBundle(doc,doc.body);
    const gated=parse('<div class="blogbody"><div class="posted1p"><a href="/123#comments"><span class="commentprc">1</span><span>：コメント</span></a></div>'+
       '<div class="main"><blockquote>冒頭の引用文</blockquote>'+cover+'</div><div class="mainmore">'+
       '<span class="t_name">2: 読者</span><p class="r2">次の本文</p></div></div>');
    const life='https://lifehack2ch.livedoor.biz/archives/123.html';
    removeTemplateFurniture(gated,life);threadParts(gated,life);
    const falseOne=prepareRawFirstReply(gated,gated.body,life);
    const legacy=parse('<div>'+cover+'</div><div data-raw-first-reply="1" data-required-reply="1"><div>'+cover+'</div>'+
       '<div data-reader-head="1">1</div><div data-reader-post="1">本文</div></div>'+
       '<div data-reader-head="2">2</div><div data-reader-post="2">'+cover+'</div>'+
       '<div data-reader-head="3">3</div><div data-reader-post="3">'+cover+'</div>');
    retainReaderPhotos(legacy.body,canonicalMediaKey,readerMediaKeys());
    return [!!first,first?.textContent.includes('第一声'),first?.querySelectorAll('img').length,!!falseOne,
      legacy.images.length,legacy.querySelectorAll('[data-reader-post] img').length];
  });
  assert.deepEqual(leads.slice(0,4),[true,true,0,false]);
  passed('PASS a dated opening message excludes the cover and a counter cannot introduce a bogus reply');
  assert.deepEqual(leads.slice(4),[2,2]);
  passed('PASS already saved duplicate covers do not hide photos intentionally quoted by two different replies');
  const jumps=await p.evaluate(()=>{
    const root=document.createElement('div');
    const link='<div><a href="#nwk-index">↑ 目次へ戻る</a></div>';
    const words='<div><a href="#nwk-index">見出しの資料</a></div>';
    const story='<div data-reader-post="1">'+link+'</div>';
    const comment='<div class="site-feedback-card">'+link+'</div>';
    const earlier='<div><a href="/other#nwk-index">↑ 目次へ戻る</a></div>';
    const check=host=>{
      root.innerHTML=link+words+story+comment+earlier;
      removePublisherNavigation(root,'https://'+host+'/archives/101.html');
      return [root.querySelectorAll('a').length,root.querySelector('[data-reader-post] a')?.textContent,
        !!root.querySelector('.site-feedback-card a'),root.innerText.includes('見出しの資料'),
        !!root.querySelector('a[href^="/other"]')];
    };
    return [check('nwknews.jp'),check('example.test')];
  });
  assert.deepEqual(jumps,[[4,'↑ 目次へ戻る',true,true,true],[5,'↑ 目次へ戻る',true,true,true]]);
  passed('PASS remove only repeated publisher jumps to the missing local chapter menu and keep replies and sources');
  {
    const relay=await p.evaluate(async()=>{
      const doc=document.implementation.createHTMLDocument('');
      const root=doc.body;
      root.innerHTML='<p><span data-reader-head="1">1</span><span data-reader-post="1"><strong>先頭<br>続きです</strong></span>'+
        '<span data-reader-head="2">2</span><span data-reader-post="2">別のレス</span></p>'+
        '<p data-reader-post="3">先頭から視聴後の説明</p><p title="例 > 1">普通の段落</p>';
      const card=doc.createElement('div');card.className='x-static-card x-static-fallback';
      card.innerHTML='<p class="x-static-text">引用の本文</p>';
      root.querySelector('br').after(card);
      const video=doc.createElement('div');video.className='youtube-inline-card';
      const end=root.querySelector('p[data-reader-post]').firstChild.splitText(4);
      end.before(video);
      const archived=root.innerHTML;
      const canonical=await verifiedMarkup(root,{});
      function read(input){
        const view=doc.createElement('template');view.innerHTML=input;
        const a=view.content;
        return [a.querySelector('[data-reader-post="1"]')?.textContent,
          !!a.querySelector('[data-reader-post="1"] > strong > .x-static-card'),
          a.querySelector('[data-reader-post="2"]')?.textContent,
          a.querySelector('[data-reader-post="3"]')?.textContent,
          !!a.querySelector('[data-reader-post="3"] > .youtube-inline-card'),
          !!a.querySelector('p[title]'),a.querySelectorAll('[data-reader-head]').length];
      }
      const saved=read(canonical);
      const repaired=typeof readerMediaMarkup==='function'?readerMediaMarkup(archived):archived;
      return [saved,read(repaired),canonical===repaired,root.innerHTML===archived];
    });
    const continued=['先頭引用の本文続きです',true,'別のレス','先頭から視聴後の説明',true,true,2];
    assert.deepEqual(relay[0],continued);
    passed('PASS serialize a paragraph with a nested quote and video without splitting reply boundaries');
    assert.deepEqual(relay.slice(1),[continued,true,true]);
    const unchanged=await p.evaluate(()=>{
      const tests=[
        '<p title="> 内側 <div class=&quot;x-static-card&quot;>">本文</p>',
        '<p>文字列 &lt;div class="x-static-card"&gt;</p><!--<p><div class="prepared-video"></div></p>-->',
        '<pre><code>&lt;p&gt;youtube-inline-card&lt;/p&gt;</code></pre><p>本文</p>',
        '<p><div class="other">x-static-card</div></p>',
        '<p><div class="prepared-video"></div>',
        '<p><textarea><div class="prepared-video"></div></textarea></p>',
        '<p>段落のまま</p><div class="youtube-inline-card"></div>'
      ];
      return tests.every(text=>readerMediaMarkup(text)===text);
    });
    assert.equal(unchanged,true);
    passed('PASS restore old cached media boundaries in memory only and preserve unrelated tags and literal markup');
    const tables=await p.evaluate(()=>{
      const host=document.createElement('section'),old=document.getElementById('content');
      if(old)old.id='saved-content';
      const theme=document.documentElement.getAttribute('class');
      try{
        host.id='content';host.className='content';host.style.cssText='width:330px;font-size:18px;position:fixed;left:0;top:0;';
        document.body.append(host);
        const labels=['項目','利用条件','大人の料金','営業時間','確認先'];
        const head='<tr>'+labels.map(t=>'<td><strong><mark>'+t+'</mark></strong></td>').join('')+'</tr>';
        const row='<tr><td>記念公園</td><td>予約不要</td><td>入場無料</td><td>早朝から日没まで</td>'+
          '<td>案内は<a href="/route">こちら</a>を参照</td></tr>';
        const chart=s=>'<figure><table><tbody>'+s+'</tbody></table></figure>';
        host.innerHTML=chart(head+row)+chart(row)+chart(head+row.replace('<td>','<td colspan="2">'))+
          chart(head+row.replace('記念公園','<img alt="公園">'))+chart(row+row);
        const text=host.textContent;
        const inspect=()=>{
          formatPreparedReplies(host);
          const t=host.querySelector('table'),cell=t.rows[1].cells[4],link=cell.querySelector('a');
          const cs=getComputedStyle(cell),m=getComputedStyle(t.querySelector('mark'));
          const key=getComputedStyle(cell,'::before').content;
          return [t.getBoundingClientRect().width,cell.getBoundingClientRect().width,cs.display,key,
            link.getBoundingClientRect().right<=host.getBoundingClientRect().right+1,
            cell.textContent,host.textContent===text,host.querySelectorAll('.reader-table').length,
            m.backgroundColor,t.scrollWidth<=host.clientWidth+1];
        };
        document.documentElement.classList.add('setting-light-mode');
        const phone=inspect();document.documentElement.classList.remove('setting-light-mode');
        document.documentElement.classList.add('setting-dark-mode');
        const dark=inspect();host.style.width='810px';const pad=inspect();
        return [phone,dark,pad];
      }finally{
        host.remove();if(old)old.id='content';
        if(theme===null)document.documentElement.removeAttribute('class');else document.documentElement.setAttribute('class',theme);
      }
    });
    for(const [w,column,display,key,link,description,text,n,bg,contained] of tables.slice(0,2)){
      assert.ok(w>=326&&column>=310&&w<=331);
      assert.deepEqual([display,key,link,description,text,n,bg,contained],['grid','"確認先"',true,'案内はこちらを参照',true,1,'rgba(0, 0, 0, 0)',true]);
    }
    passed('PASS retain labelled text and links in wide editorial tables on a narrow light or dark reader');
    assert.ok(tables[2][0]>=800&&tables[2][1]>=140);
    assert.deepEqual(tables[2].slice(2),['table-cell','none',true,'案内はこちらを参照',true,1,'rgba(0, 0, 0, 0)',true]);
    passed('PASS reuse native columns on tablet and preserve media tables, spans, prose and single-row layouts');
  }
  const missingImage=await p.evaluate(async()=>{
    const gone='/prepared/assets/9b5936f4006146e4e1e9025b474c02863c0b5614132ad40db4b925a10e8bfbb9.png';
    const original=gone.replace('9b5936','9b5937');
    const loop=original.replace('.png','.gif');
    const host=document.createElement('template');
    const saved='<span data-reader-post="7">前<a href="https://i.imgur.com/old.png"><img src="'+gone+'"></a>後</span>'+
      '<img width="161" height="81" src="'+original+'"><img src="'+gone+'" data-prepared-gif="'+loop+'">'+
      '<img src="'+original+'" data-prepared-gif="'+gone+'" data-gif-click-mode="1">';
    host.innerHTML=saved;
    repairStoredImageNotices(host.content);
    const once=host.innerHTML;
    repairStoredImageNotices(host.content);
    const targets=[...host.content.querySelectorAll('img')].map(x=>x.getAttribute('src'));
    const old=window.fetch;
    const oldSet=preparedAssets.has(gone);
    const thrown=[];
    try{
      window.fetch=async()=>new Response(JSON.stringify({path:gone,width:161,height:81}));
      for(const s of [gone,location.origin+gone,'https://example.test/missing-image.png']){
        try{await prepareAsset(s);thrown.push(false);}catch(e){thrown.push(String(e).includes('Imgur'));}
      }
      return [once===host.innerHTML,!once.includes(gone),targets.join()=== [original,loop,original].join(),
              host.content.querySelectorAll('.prepared-image-fallback').length,
              host.content.querySelector('[data-reader-post]').textContent,
              host.content.querySelector('a').getAttribute('href'),thrown,!oldSet&&!preparedAssets.has(gone)];
    }finally{window.fetch=old;}
  });
  assert.deepEqual(missingImage.slice(0,6),[true,true,true,2,'前配信元に画像がありません後','https://i.imgur.com/old.png']);
  passed('PASS identify old removal notices without hiding ordinary same-sized photos, animation, links or replies');
  assert.deepEqual(missingImage.slice(6),[[true,true,true],true]);
  passed('PASS decline cached and newly fetched removal notices before they become article assets');
  const firstMedia=await p.evaluate(()=>{
    const sample=document.implementation.createHTMLDocument('').body;
    const path='video.twimg.com/ext_tw_video/1111938474/pu/vid/avc1/640x320/EN-57.mp4';
    const broken='htttps://'+path;
    sample.innerHTML='<div class="ent_res"><p><a name="target"></a><a href="'+broken+'">'+broken+
      '</a><a href="htttps://example.test/offer.mp4">解説</a></p></div>';
    const clean=sanitizeRequiredFirstReply(sample,'https://gossip1.net/article/10001.html');
    const link='https://'+path;
    const first=Array.from(clean.querySelectorAll('a[href]'),a=>[a.getAttribute('href')===link,a.textContent===link]);
    const header='オススメ・最新記事！！！';
    sample.innerHTML='<div><div>'+header+'</div></div><div data-reader-post="2">'+header+'</div>'+
      '<p>通常の文</p><div class="site-feedback-card">'+header+'</div>';
    removePublisherNavigation(sample,'https://inazumanews2.com/archives/202.html');
    return [first,clean.textContent.includes('解説'),sample.textContent];
  });
  assert.deepEqual(firstMedia,[[[true,true]],true,'オススメ・最新記事！！！通常の文オススメ・最新記事！！！']);
  passed('PASS protected first reply repairs one literal clip URL without enabling unrelated schemes or losing a quoted phrase');
  const sourceAndReactions=await p.evaluate(()=>{
    const base='https://lifehack2ch.livedoor.biz/archives/123.html';
    const link='https://www.athome.co.jp/story/1/';
    const raw=document.implementation.createHTMLDocument('').body;
    raw.innerHTML='<div><blockquote class="AAA">記事の出典を以下に示します。<br><a href="'+link+'">'+link+'</a>'+
      '<a href="https://hb.afl.rakuten.co.jp/store/">買い物に誘導</a></blockquote></div>'+
      '<a name="more"></a><a href="javascript:void(0)">残す発言</a>'+
      '<div data-reader-post="1">'+'十分な長さの通常の投稿です。'.repeat(30)+'</div>';
    const out=prepareCandidate(raw,base,'確認');
    const cached=document.createElement('div');
    cached.innerHTML='<a name="more" href="https://lifehack2ch.livedoor.biz/archives/null"></a>'+
      '<a href="https://example.test/null">正式なページ</a><a href="javascript:void(0)">リンクの説明</a>';
    cleanStoredArticleLinks(cached,base);
    const hrefs=root=>Array.from(root.querySelectorAll('a[href]'),a=>a.getAttribute('href'));
    const checks=[hrefs(out),!!out.querySelector('a[name=more]'),out.textContent.includes('残す発言'),
      hrefs(cached),!!cached.querySelector('a[name=more]'),cached.textContent.includes('リンクの説明')];
    const holder=document.createElement('div');
    const hollow='<blockquote><blockquote data-x-embed-preserve="1"> </blockquote><br>'+
      '<a href="https://example.test/a.jpg" data-direct-image-expanded="1"></a><br></blockquote>';
    const tail=part=>'<section class="jin-reaction-tail"><div>'+hollow+part+'</div></section>';
    holder.innerHTML='<p>前の本文</p>'+tail('')+tail('<blockquote>元記事からの追加の感想</blockquote>')+
      tail('<blockquote><img src="a.jpg"></blockquote>')+tail('<a href="https://example.test/source">出典</a>');
    mergeJinReactions(holder);mergeJinReactions(holder);
    return [checks,[holder.querySelectorAll('section').length,holder.querySelectorAll('blockquote').length,
      holder.querySelectorAll('img').length,holder.textContent.trim(),hrefs(holder)],
      ['https://blog.esuteru.com/lite/archives/123/comments/1823708/?p=2',
       'https://blog.esuteru.com/archives/123.html#comments',
       'https://example.test/lite/archives/123/comments/1823708/'].map(isPublisherListing)];
  });
  assert.deepEqual(sourceAndReactions[0],[['https://www.athome.co.jp/story/1/'],true,true,
    ['https://example.test/null'],true,true]);
  passed('PASS keep the editorial citation and named anchor without inventing a null or executable link');
  assert.deepEqual(sourceAndReactions[1],[3,2,1,'前の本文元記事からの追加の感想出典',['https://example.test/source']]);
  passed('PASS discard empty duplicate quotation frames after retaining unique words, source and media');
  assert.deepEqual(sourceAndReactions[2],[true,false,false]);
  passed('PASS keep the Esuteru comment pager as an attachment only, not a completed article');
  const videoGallery=await p.evaluate(()=>{
    const isolated=document.implementation.createHTMLDocument('');
    const root=isolated.createElement('div');
    const url='https://video.twimg.com/amplify_video/918273645/vid/avc1/400x300/sample.mp4';
    const full=url.replace('400x300','800x600'),key=preparedVideoKey(url);
    const card='<div class="prepared-video" data-video-key="'+key+'"><button class="prepared-video-play"></button></div>';
    const record=(u,poster)=>({key,url:u,urls:[u],poster,kind:'video'});
    root.innerHTML='<div data-reader-post="1">本文'+card+'<div class="x-static-card">引用も残す'+card+'</div></div>'+
      '<div data-reader-post="2">別の投稿'+card+'</div>';
    const items=[record(url,''),record(full,'/local.jpg'),record(url,'')];
    const merged=consolidateReaderClips(root,items);
    bindReaderVideos(root,{videos:merged});
    const copies=Array.from(root.querySelectorAll('[data-reader-post]'),el=>el.querySelectorAll('.prepared-video').length);
    const source=isolated.createElement('div');
    const movie='<video data-video-source="'+url+'"></video>';
    source.innerHTML='<div data-reader-post="1">'+movie+movie+'</div><div data-reader-post="2">'+movie+'</div>';
    removeDuplicateVideoMedia(source);
    const img='<img src="https://example.test/photo.jpg">';
    const photos=isolated.createElement('div');
    photos.innerHTML='<img class="direct-image-preview" src="https://example.test/photo.jpg">'+
      '<div class="x-static-card">元の投稿'+img+'</div><div data-reader-post="2">'+img+'</div>';
    retainReaderPhotos(photos,canonicalMediaKey,readerMediaKeys());
    return [copies,root.textContent.includes('引用も残す'),merged.length,new Set(merged[0].urls).size,
      merged[0].poster,items.length,source.querySelectorAll('video').length,photos.querySelectorAll('img').length];
  });
  assert.deepEqual(videoGallery.slice(0,6),[[1,1],true,1,2,'/local.jpg',3]);
  passed('PASS a duplicate player in a quote is merged while both bitrates and the next reply survive');
  assert.deepEqual(videoGallery.slice(6),[2,2]);
  passed('PASS do not deduplicate videos across replies or duplicate a direct preview beside a quoted photo');
  const reopened=await p.evaluate(()=>{
    const parse=s=>new DOMParser().parseFromString(s,'text/html');
    const photo='https://livedoor.blogimg.jp/author/imgs/7/0/cover.jpg';
    const cover=dest=>'<div class="catch"><a href="'+dest+'"><img class="pict" width="560" height="293" src="'+photo+'"></a><br></div>';
    const item=n=>'<div class="res_block"><div class="res_info"><span class="res_num">'+n+'</span> ： 筆者 ID:Writer</div>'+
      '<div class="res_body">紹介する本文'+n+'</div></div>';
    const documentFor=href=>parse('<div class="main_article_contents_inner"><div class="article_body"><div id="ad_rs"></div>'+
       cover(href)+'<div class="pickup_main"><h2>話題の紹介</h2>'+item(1)+item(2)+item(3)+'</div></div></div>');
    const bundle=href=>makeAlfalfalfaBodyBundle(documentFor(href));
    const selected=bundle(photo),other=bundle('https://example.test/promos');
    const url='https://video.twimg.com/amplify_video/113355/vid/avc1/540x540/c.mp4';
    const key=preparedVideoKey(url),record={url,key,urls:[url],kind:'video'};
    const movie='<div class="prepared-video" data-video-key="'+key+'">'+
       '<button class="prepared-video-play"><span>再生</span></button><a class="prepared-video-source" href="'+url+'">元動画</a></div>';
    const text='<span data-reader-head="1">1:</span><span data-reader-post="1"><strong>冒頭<br>'+
       '<a href="'+url+'" data-video-expanded="1">'+url+'</a>';
    const next='<p><span data-reader-post="2">次の投稿</span></p>';
    // A block card inside P is moved out of the reply on HTML reparse.
    // Reload a legacy snapshot and verify both the binding and its owner.
    const reload=parse('<p>'+text+movie+'</strong></span></p>'+next).body;
    const bindings=bindReaderVideos(reload,{videos:[record]});
    const card=reload.querySelector('.prepared-video');
    const fresh=parse('<p>'+text+'</strong></span></p>'+next).body;
    bindReaderVideos(fresh,{videos:[record]});
    const onceMore=parse(fresh.innerHTML).body;
    const own=n=>n.querySelector('.prepared-video')?.closest('[data-reader-post]')?.dataset.readerPost;
    return [selected.querySelectorAll('.catch img.pict').length,selected.querySelectorAll('.res_block').length,
       other.querySelectorAll('.catch img').length,reload.querySelectorAll('.prepared-video').length,own(reload),
       bindings.get(card)?.key===key,card.querySelector('a.prepared-video-source')?.getAttribute('href')===url,
       reload.querySelector('[data-reader-post="2"]').textContent,own(onceMore)];
  });
  assert.deepEqual(reopened.slice(0,3),[1,3,0]);
  passed('PASS editorial cover in the separate Alfalfalfa pickup template stays before all replies');
  assert.deepEqual(reopened.slice(3),[1,'1',true,true,'次の投稿','1']);
  passed('PASS keep a single player in the owning paragraph after legacy and new HTML round trips');
  const good=await read('full');
  assert.equal(good.error,undefined);
  assert.deepEqual(good.calls,[source,source+'?page=2']);
  const article=good.article;
  assert.ok(article.complete);
  assert.equal(article.quality.pages,2);
  assert.equal(article.quality.reader_comments,3);
  assert.deepEqual([article.quality.forum.source,article.quality.forum.identified,article.quality.forum.retained],[4,4,4]);
  assert.doesNotMatch(article.html,/広告用の見出し|ランキング用の別記事|ad\.jpg|unsafeExample|投票ノイズ/);
  for(const [mode,pattern] of [['outage',/source timeout/],['repeat',/同一ページ/],['redirect',/転送先/]]){
    const missing=await read(mode);
    assert.ok(!missing.article);assert.match(missing.error,pattern);
  }
  passed('PASS two pages, four replies, three comments and three negative controls');
  for(const mode of ['light','dark']){
    const page=await browser.newPage({...devices['iPhone 13'],locale:'ja-JP',serviceWorkers:'block'});
    await stub(page,article,log);
    await page.addInitScript(k=>localStorage.setItem('matome_theme_dark_v1',k),mode==='dark'?'1':'0');
    await page.goto(server+'/reader.html?url='+encodeURIComponent(source)+'&rev=qa');
    await page.locator('#article #content').waitFor({state:'visible',timeout:5400});
    const placeholder=await page.evaluate(()=>{
      const root=document.querySelector('#content'),block=document.createElement('div');
      block.style.cssText='width:240px;margin:0;padding:0';
      block.innerHTML='<div><img loading="lazy" data-prepared-size="480x720"></div>'+
        '<img data-prepared-size="80x48"><img data-prepared-size="forged"><img class="reader-glyph" data-prepared-size="100x100">';
      for(const img of block.querySelectorAll('img'))reserveReaderPhoto(img);
      root.append(block);
      const [large,small,bad,glyph]=block.querySelectorAll('img');
      const r=el=>[Math.round(el.getBoundingClientRect().width),Math.round(el.getBoundingClientRect().height)];
      const result=[r(large),r(small),bad.style.aspectRatio,glyph.style.aspectRatio,
        getComputedStyle(block).contentVisibility,getComputedStyle(large).contentVisibility,large.loading];
      block.remove();
      return result;
    });
    assert.deepEqual(placeholder,[[240,360],[80,48],'','','visible','visible','lazy']);
    passed('PASS lazy portrait and small image have their actual space before decoding without changing glyphs',mode);
    const oldLabels=await page.evaluate(()=>{
      const el=document.createElement('div');
      el.innerHTML='<div><span>17:</span><span>名前：海</span><span>2026/12/24(木) 09:31:42.01</span><span>ID:q+7</span></div>'+
         '<div>21：別の人 2026/12/24(木) 09:45:42 ID:ef</div>'+
         '<p data-reader-post="2"><span>9: 引用 2026/12/24(木) 09:46:11 ID:g1</span></p>'+
         '<div><span>11:</span><a href="#date">2026/12/24(木) 10:01:15</a></div>'+
         '<div><span>12:</span>本文<span>2026/12/24(木) 10:01:15</span></div>'+
         '<div class="site-feedback-card"><span>18:</span><span>名前：木</span><span>2026/12/24(木) 10:41:42.02</span></div>';
      document.body.append(el);
      const count=normalizeSplitReplyMeta(el);
      const list=[...el.querySelectorAll('.reply-meta')].map(n=>n.textContent);
      const r=[count,normalizeSplitReplyMeta(el),list,el.querySelectorAll('a').length,el.textContent.includes('本文'),el.querySelectorAll('.site-feedback-card span').length];
      el.remove();return r;
    });
    assert.deepEqual(oldLabels,[2,0,['17: 海 2026/12/24(木) 09:31:42.01 ID:q+7','21: 別の人 2026/12/24(木) 09:45:42 ID:ef'],1,true,3]);
    passed('PASS legacy split byline and date/time preserve text, anchors, quotes and reader comments '+mode);
    const quoteStyle=await page.evaluate(()=>{
      const html=document.documentElement,old=html.className,root=document.getElementById('content');
      const block=document.createElement('div');
      block.innerHTML='<div class="x-static-card x-static-fallback"><p>投稿本文</p><small>出典</small><a href="#source">URL</a></div>';
      root.prepend(block);
      try{
        const check=()=>{
          const n=block.firstElementChild,style=getComputedStyle(n);
          return [style.backgroundColor,getComputedStyle(n.firstElementChild).color,parseFloat(style.paddingLeft),
            getComputedStyle(n.querySelector('a')).color,n.scrollWidth<=root.clientWidth+1];
        };
        const mobile=check();
        html.classList.remove('mobile-ui');html.classList.add('tablet-ui');
        return [mobile,check()];
      }finally{html.className=old;block.remove();}
    });
    for(const [bg,fg,pad,link,fits] of quoteStyle){
      const dark=mode==='dark';
      assert.equal(bg,dark?'rgb(23, 25, 28)':'rgb(248, 249, 251)');
      assert.equal(fg,dark?'rgb(236, 239, 242)':'rgb(30, 37, 45)');
      assert.equal(link,dark?'rgb(136, 202, 255)':'rgb(18, 93, 156)');
      assert.ok(pad>=7&&pad<=16&&fits);
    }
    passed('PASS X fallback contrast and inset in both phone and tablet layouts',mode);
    const sharedMedia=await page.evaluate(()=>{
      const holder=document.createElement('article');
      const jpg='<img src="/prepared/assets/photo.jpg">';
      const gifs='<img data-prepared-gif="/prepared/assets/one.gif" src="/prepared/assets/shared.webp">'+
          '<img data-prepared-gif="/prepared/assets/two.gif" src="/prepared/assets/shared.webp">';
      const x='<div class="x-static-card" data-x-static-url="https://x.com/i/status/34567">関連の引用</div>';
      const gram='<div class="instagram-static-card" data-instagram-post-id="shared">投稿</div>';
      const video='<div class="prepared-video">'+jpg+'</div>';
      holder.innerHTML='<header><figure>'+jpg+'</figure></header>'+
          '<div data-reader-post="1">'+jpg+jpg+gifs+x+x+gram+gram+'</div>'+
          '<div data-reader-post="8">'+jpg+x+gram+'</div>'+
          '<div class="site-feedback-card">'+jpg+x+gram+'</div>'+video;
      document.body.append(holder);
      try{
        dedupePreparedMediaDisplay(holder);
        dedupePreparedMediaDisplay(holder);
        return [...holder.children].map(n=>[n.querySelectorAll('img').length,n.querySelectorAll('.x-static-card').length,
          n.querySelectorAll('.instagram-static-card').length]);
      }finally{holder.remove()}
    });
    assert.deepEqual(sharedMedia,[[0,0,0],[3,1,1],[1,1,1],[1,1,1],[1,0,0]]);
    passed('PASS poster, GIF identity and per-reply photo association',mode);
    const weights=await page.evaluate(()=>{
      const root=document.createElement('div');root.id='content';root.className='content';
      const lines=['全部同じテンプレート','強調は<strong>この語句</strong>だけ','最後のレス'];
      root.innerHTML=lines.map((text,n)=>'<div data-reader-post="'+(n+1)+'"><b>'+text+'</b></div>').join('');
      const mixed=document.createElement('div');
      mixed.innerHTML='<div data-reader-post="1"><b>重要なお知らせ</b></div><div data-reader-post="2">通常文</div><div data-reader-post="3">通常文</div>';
      root.after(mixed);document.body.append(root,mixed);
      try{
        formatPreparedReplies(root);formatPreparedReplies(mixed);
        return [getComputedStyle(root.querySelector('b')).fontWeight,
          getComputedStyle(root.querySelector('strong')).fontWeight,getComputedStyle(mixed.querySelector('b')).fontWeight];
      }finally{root.remove();mixed.remove()}
    });
    assert.equal(weights[0],'400');assert.ok(+weights[1]>=600 && +weights[2]>=600);
    passed('PASS automatic template weight, nested emphasis and a distinct bold reply',mode);
    const ordinary=await page.evaluate(()=>{
      const holder=document.createElement('div');
      holder.innerHTML='<div data-reader-post="2"><div><a href="https://livedoor.blogimg.jp/source/cover.jpg">'+
        '<img alt="セールの表示について議論" src="/prepared/assets/cover.jpg"></a></div>本人の感想</div>';
      document.body.append(holder);
      try{
        stripArticleFooterJunkDisplay(holder);
        return [holder.querySelectorAll('img').length,holder.textContent];
      }finally{holder.remove()}
    });
    assert.deepEqual(ordinary,[1,'本人の感想']);
    passed('PASS normal photo discussing a sale inside the post',mode);
    const preparedRetail=await page.evaluate(()=>{
      const restore=base=>{
        const el=document.createElement('div');
        const photo=(tag,text,linked=false)=>'<figure>'+(linked?'<a href="https://hb.afl.rakuten.co.jp/shop/">':'')+
          '<img alt="'+text+'" src="/prepared/assets/'+tag.repeat(64)+'.jpg">'+(linked?'</a>':'')+
          '<figcaption>設定の確認手順</figcaption></figure>';
        el.innerHTML=photo('a','楽天市場の利用制限画面')+photo('b','楽天 商品を購入')+
          photo('c','楽天 広告')+photo('d','Amazonの設定例')+photo('e','楽天市場',true)+
          '<figure><img alt="楽天" src="/prepared/assets/unverified.jpg"></figure>';
        document.body.append(el);
        try{
          stripDisplayChrome(el,base);
          return Array.from(el.querySelectorAll('img'),i=>i.alt);
        }finally{el.remove()}
      };
      return [restore('https://iphone-mania.jp/news-12345/'),restore('https://example.test/other')];
    });
    assert.deepEqual(preparedRetail,[['楽天市場の利用制限画面','Amazonの設定例'],[]]);
    passed('PASS final reader keeps local tutorial figures but rejects ads, purchase links and unrelated hosts',mode);
    const savedStudy=await page.evaluate(()=>{
      const el=document.createElement('div'),base='https://iphone-mania.jp/news-12345/';
      const image='/prepared/assets/'+'7'.repeat(64)+'.jpg';
      for(const [label,valid] of [['楽天市場の制限画面',true],['楽天市場',false],['楽天市場 PR',true]]){
        const box=document.createElement('figure');
        box.innerHTML='<img><figcaption>アカウントの制限を確認したところ</figcaption>';
        const pic=box.querySelector('img');
        pic.alt=label;pic.setAttribute('src',image);
        if(typeof preparePreview==='function')preparePreview(pic);
        else{
          pic.dataset.originalSrc=image;
          pic.setAttribute('src','/api/mobile-image?src='+encodeURIComponent(image)+'&w=768&q=80');
        }
        if(!valid)pic.dataset.originalSrc=image.replace('777','888');
        el.append(box);
      }
      document.body.append(el);
      try{
        // Use the image URL actually assigned before display cleanup.
        const before=Array.from(el.querySelectorAll('img'),i=>new URL(i.src).pathname);
        stripDisplayChrome(el,base);
        return [before,Array.from(el.querySelectorAll('img'),i=>[i.alt,i.dataset.originalSrc===image,
          new URL(i.src).searchParams.get('src')===image])];
      }finally{el.remove()}
    });
    assert.deepEqual(savedStudy,[Array(3).fill('/api/mobile-image'),[['楽天市場の制限画面',true,true]]]);
    passed('PASS tutorial photo after real mobile preview assignment with matching original and no PR or stale source',mode);
    const paused=await page.evaluate(async()=>{
      const scenarios=['offscreen','rewind','ended','error','replaced','playing','different','unplayed','detached'];
      const group=scenarios.map(kind=>{
        const box=document.createElement('div'),video=document.createElement('video');
        document.getElementById('content').append(box);
        box.append(video);
        let now=.81,writes=0,playing=false;
        let source='clip.mp4';
        const emit=name=>video.dispatchEvent(new Event(name));
        Object.defineProperties(video,{
          currentTime:{get:()=>now,set:value=>{now=value;writes++}},
          readyState:{get:()=>4},duration:{get:()=>8},paused:{get:()=>!playing},
          currentSrc:{get:()=>source},played:{get:()=>({length:kind==='unplayed'?0:1,start:()=>0,end:()=>.81})}
        });
        preserveReaderPause(video);
        emit('pause');
        now=kind==='different'?2:0;
        if(kind==='rewind'){emit('seeking');emit('seeked')}
        if(kind==='ended'||kind==='error')emit(kind);
        if(kind==='playing'){playing=true;emit('play')}
        if(kind==='replaced')source='other.mp4';
        if(kind==='detached')box.remove();
        return ()=>{emit('emptied');box.remove();return [now,writes]};
      });
      for(let i=0;i<3;i++)window.dispatchEvent(new Event('scroll'));
      await new Promise(resolve=>setTimeout(resolve,270));
      return group.map(read=>read());
    });
    assert.deepEqual(paused,[[.81,1],[0,0],[0,0],[0,0],[0,0],[0,0],[2,0],[0,0],[0,0]]);
    passed('PASS paused scroll position recovers only a spontaneous reset in the same played clip',mode);
    const indent=await page.evaluate(()=>{
      const test=document.createElement('div');
      test.innerHTML='<span>見出し<br>欄外'+'　'.repeat(12)+'━━<br>文末</span><span>標準</span><pre>'+'　'.repeat(12)+'</pre>';
      const original=test.textContent;
      normalizeReaderArticleSpacing(test);
      return [original===test.textContent,...[...test.children].map(e=>e.classList.contains('reader-text-wrap'))];
    });
    assert.deepEqual(indent,[true,true,false,false]);
    const screen=await page.evaluate(async()=>{
      const root=document.querySelector('#article #content');
      const txt=root.textContent,body=root.querySelector('[data-reader-post]'),meta=root.querySelector('[data-reader-head]');
      const assertOrder=['古い写真','大きな時計','二ページ目の最初','二ページ目の最後','同じ感想です'].map(x=>txt.indexOf(x));
      const anchors=[...root.querySelectorAll('a.reader-reference')];
      const dest=anchors.map(a=>a.hash);
      const repeated=root.querySelectorAll('.site-feedback-card').length;
      const style=getComputedStyle(body),h=getComputedStyle(meta);
      anchors.forEach(a=>a.click());
      const title=getComputedStyle(document.getElementById('title'));
      const titleColor=title.webkitTextFillColor||title.color;
      return {assertOrder,dest,repeated,titleColor,theme:document.documentElement.classList.contains('setting-dark-mode'),
        overflow:document.documentElement.scrollWidth-innerWidth,inks:[style.color,h.color],
        strong:!![...root.querySelectorAll('b,strong')].find(x=>x.textContent.includes('強調を保つ')),
        heads:root.querySelectorAll('[data-reader-head]').length,bodySize:parseFloat(style.fontSize)};
    });
    assert.equal(screen.theme,mode==='dark');
    const ink=screen.titleColor.match(/[0-9]+/g).slice(0,3).map(Number);
    assert.ok(mode==='light'?Math.max(...ink)<=100:Math.min(...ink)>=200,'reader title against '+mode+' background '+screen.titleColor);
    assert.ok(screen.assertOrder.every((v,i,a)=>v>=0&&(!i||v>a[i-1])));
    assert.ok(screen.overflow<=1&&screen.bodySize>=14);
    assert.equal(screen.strong,true);
    assert.equal(screen.heads,4);assert.equal(screen.repeated,3);
    assert.deepEqual(screen.dest,['#reply-1','#comment-1']);
    const legacy=await page.evaluate(()=>{
      const stamp='2026/12/23(水) 23:57:48.323 ID:abc123 ';
      const original=stamp+'次の日にもう一度';
      const probe=(rows,stats={},host='gossip1.net')=>{
        const root=document.createElement('template');
        root.innerHTML='<div data-gossip-reply-unit="1">1 名前 '+original+'</div>'+
          '<section class="site-feedback-section"><div class="site-feedback-heading">コメント</div>'+
          rows.map(body=>'<div class="site-feedback-card"><div class="site-feedback-body">'+body+'</div></div>').join('')+'</section>';
        const comment_stats={kind:'gossip1',marker:'Comment',primary:0,expected:0,marker_items:rows.length,appended:rows.length,...stats};
        removeLegacyForumCopies(root.content,{original_url:'https://'+host+'/article/12345.html',comment_stats});
        return [root.content.querySelectorAll('.site-feedback-card').length,root.content.querySelectorAll('.site-feedback-section').length];
      };
      return [probe([original]),probe([original,'次の日にもう一度',stamp+'別の感想']),
        probe([original],{primary:1}),probe([original],{expected:1}),probe([original],{},'example.org'),
        probe([original+'<a>追記</a>']),probe([original+' https://example.org/image.jpg'])];
    });
    assert.deepEqual(legacy,[[0,0],[2,1],[1,1],[1,1],[1,1],[1,1],[1,1]]);
    const extras=await page.evaluate(()=>{
      const area=document.createElement('div');
      const src='https://nwknews.jp/archives/1.html';
      const link='<a href="https://nwknews.jp/archives/2.html">';
      const promo=link+'<img><span>今回の読み物を無料で読む</span>'+'<span>装飾</span>'.repeat(9)+'</a>';
      const user=link+'<img>記事中の参考資料です</a>';
      area.innerHTML='<div class="t_h">1 番</div><div class="t_b">本物の発言'+promo+user+'</div>'+
        '<div class="site-feedback-card">'+promo+'</div><div class="article-footer"><ul><li class="article-author"><a href="'+src+'"><img><span>著者</span></a></li></ul></div>';
      removePublisherNavigation(area,src);
      const clean=[area.querySelector('.t_b').textContent,area.querySelectorAll('img').length,area.textContent.includes('著者')];
      area.innerHTML='<aside><a href="/archives/3.html"><img><span><span>別の記事</span></span><span>紹介</span></a></aside>'+
        '<aside><blockquote>補足説明</blockquote></aside><p>関連資料</p>';
      removePublisherNavigation(area,'https://itsoku.org/archives/2.html');
      const note=area.textContent;
      const summary='<div class="daily-pv-summary-202612"><div class="war-article"><a href="/a">要約</a>'+
                    '<p class="summary-text">取材の結果と経緯</p></div></div>';
      area.innerHTML='<article class="main_article"><div class="article_body">'+summary+'</div></article>'+
          '<footer>'+summary+'</footer>';
      removePublisherNavigation(area,'https://alfalfalfa.com/archives/2.html');
      return {clean,note,digest:area.textContent};
    });
    assert.deepEqual(extras,{clean:['本物の発言記事中の参考資料です',2,false],note:'補足説明関連資料',digest:'要約取材の結果と経緯'});
    const intact=await page.evaluate(()=>{
      const run=html=>{
        const root=document.createElement('section');
        root.innerHTML='<p>'+'本文が続きます。'.repeat(36)+'</p>'+html;
        document.body.append(root);
        stripDisplayChrome(root);
        stripArticleFooterJunkDisplay(root);
        const result=[root.querySelectorAll('[data-reader-post]').length,
          root.textContent.includes('結びの感想'),root.textContent.includes('ランキングのリンク'),
          root.querySelectorAll('.prepared-video').length];
        root.remove();return result;
      };
      const seq=Array.from({length:14},(_,i)=>'<div class="reply-meta" data-reader-head="'+(36+i)+'">'+(36+i)+' 名前 日時</div>'+
        '<div data-reader-post="'+(36+i)+'">'+(i===0?'ADSLの話':i===1?'PR画像の色':i===2?'おすすめ記事':i===13?'結びの感想':'途中の感想')+'</div>').join('');
      const menu='<div>関連記事</div><a href="/list">ランキングのリンク</a>';
      return [run(seq),run('<p>ADSLの話</p><p>結びの感想</p>'),
        run('<p>PRですか</p><p>結びの感想</p>'),
        run(menu+'<div class="prepared-video"></div><p>結びの感想</p>'),
        run('<div class="ent_body_p">オススメ記事を読んだ</div><div class="ent_body_p">結びの感想</div>'),
        run('<div class="reply-meta">1 氏名</div><div data-reader-post="1">結びの感想</div>'+menu)];
    });
    assert.deepEqual(intact,[[14,true,false,0],[0,true,false,0],[0,true,false,0],[0,true,false,1],[0,true,false,0],[1,true,false,0]]);
    await page.close();
    passed('PASS final reader',mode,'anchors, emphasis, post order and width');
  }
  // Load through the viewer, not just the link parser. No video body or
  // third-party page may be contacted while reading the posts.
  const longList=await browser.newPage({...devices['iPhone 13'],serviceWorkers:'block'});
  const count=15000;
  const rows=Array.from({length:count},(_,i)=>'<div class="site-feedback-card" data-comment-number="'+(i+1)+'">'+
     '<div class="site-feedback-meta">'+(i+1)+' 番　読者　2026/12/29(火) 18:24</div>'+
     '<div class="site-feedback-body">図書館の本棚 '+(i+1)+' 番の記録です。</div></div>');
  await stub(longList,{...article,html:'<p>写真つきの本文です。</p><img loading="lazy" src="/prepared/assets/'+hash('picture')+'.png">'+
    '<section class="site-feedback-section" data-extracted-comments="'+count+'" data-reader-feedback="1">'+
    '<div class="site-feedback-heading">コメント</div>'+rows.join('')+'</section>',videos:[]},log);
  await longList.goto(server+'/reader.html?url='+encodeURIComponent(source)+'&rev=qa',{waitUntil:'domcontentloaded'});
  await longList.waitForFunction(()=>!document.querySelector('#article').hidden,null,{polling:'raf',timeout:4500});
  const census=await longList.evaluate(async()=>{
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    const painted=performance.now();
    const cards=[...document.querySelectorAll('#content .site-feedback-card')];
    const correct=cards.every((c,i)=>c.dataset.commentNumber===String(i+1)&&
       c.querySelector('.site-feedback-meta')?.textContent===(i+1)+' 番　読者　2026/12/29(火) 18:24'&&
       c.querySelector('.site-feedback-body')?.textContent==='図書館の本棚 '+(i+1)+' 番の記録です。');
    cards.at(-1)?.scrollIntoView({block:'end',behavior:'instant'});
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    const box=cards.at(-1)?.getBoundingClientRect();
    return [cards.length,correct,painted,box?.height>0&&box.top>=0&&box.bottom<=innerHeight+1];
  });
  assert.deepEqual([census[0],census[1],census[3]],[count,true,true]);
  assert.ok(census[2]>0&&census[2]<4500,'first paint with 15000 comments exceeded display deadline');
  await longList.close();
  passed('PASS timely opening and end of 15000 ordered comments with all names and bodies intact');
  // Scroll through a structured list beyond a long first screen, then
  // reopen at an interior card. Every comment must remain addressable.
  for(const profile of ['iPhone 13','iPad Pro 11']){
    const screen=await browser.newPage({...devices[profile],serviceWorkers:'block'});
    const size=320;
    const intro=Array.from({length:40},(_,i)=>'<p data-reader-post="1">'+('今日は図書館で本を読みました。'.repeat(12))+(i+1)+'</p>').join('');
    await stub(screen,{...article,comment_stats:{kind:'structured',expected:size,verified:size,appended:size,final:size},
      html:intro+'<section class="site-feedback-section" data-reader-feedback="1"><div class="site-feedback-heading">コメント</div>'+
        rows.slice(0,size).join('')+'</section>',videos:[]},log);
    const addr=server+'/reader.html?url='+encodeURIComponent(source)+'&rev=long';
    const open=async()=>{
      await screen.goto(addr,{waitUntil:'domcontentloaded'});
      await screen.waitForFunction(n=>!document.querySelector('#article').hidden&&
        document.querySelectorAll('#content .site-feedback-body').length===n,size,{polling:'raf',timeout:5000});
    };
    await open();
    const first=await screen.evaluate(async()=>{
      const section=document.querySelector('#content .site-feedback-section');
      const style=getComputedStyle(section);
      const estimate=style.containIntrinsicBlockSize,offscreen=section.offsetTop>innerHeight*2;
      const cards=section.querySelectorAll('.site-feedback-card');
      const move=async el=>{
        el.scrollIntoView({block:'center',behavior:'instant'});
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const box=el.getBoundingClientRect();
        return box.height>0&&box.top>0&&box.bottom<=innerHeight+1;
      };
      const end=await move(cards[319]),middle=await move(cards[168]);
      return {estimate,offscreen,end,middle,y:scrollY,top:cards[168].getBoundingClientRect().top};
    });
    assert.equal(first.estimate,'auto 35840px');
    assert.ok(first.offscreen&&first.end&&first.middle&&first.y>0,JSON.stringify(first));
    await open();
    await screen.waitForFunction(y=>Math.abs(y-scrollY)<=1,first.y,{polling:'raf',timeout:4000});
    const last=await screen.evaluate(()=>{
      const section=document.querySelector('#content .site-feedback-section');
      const card=section.querySelectorAll('.site-feedback-card')[168];
      return {top:card.getBoundingClientRect().top,text:card.querySelector('.site-feedback-body').textContent,
        strategy:getComputedStyle(section).contentVisibility};
    });
    assert.equal(last.strategy,'visible');
    assert.equal(last.text,'図書館の本棚 169 番の記録です。');
    assert.ok(Math.abs(last.top-first.top)<=1,JSON.stringify({first,last}));
    await screen.close();
  }
  passed('PASS defer only offscreen feedback layout on phone and tablet with bottom and interior cards intact');
  passed('PASS restore exact interior card position on reopen with measured comment heights');
  const savedClip=async stale=>{
    const screen=await browser.newPage({...devices['iPhone 13'],serviceWorkers:'block'});
    const src='https://example.test/inside.webm',link='<a href="'+src+'">'+src+'</a>';
    const recovered={...article,html:'<div data-reader-head="1" data-reader-number="1">1: 山</div>'+
        '<div data-reader-post="1">本文の最初<br>'+link+'<br>'+link+'<br>本文の最後</div>',videos:[]};
    await stub(screen,recovered,log);
    if(!stale)await screen.addInitScript(()=>{
      const observer=new MutationObserver(()=>{
        const area=document.querySelector('#content');
        if(!area?.querySelector('.prepared-video-play'))return;
        observer.disconnect();
        const text=area.innerText;
        window.__clipFirstLayout=text.includes('本文の最初')&&text.includes('本文の最後');
      });
      observer.observe(document,{childList:true,subtree:true});
    });
    if(stale)await screen.route('**/article_layout.js*',r=>r.fulfill({contentType:'text/javascript',
      body:fs.readFileSync(path.join(web,'article_layout.js'),'utf8')+'\nwindow.bindReaderVideos=undefined;\nwindow.readerVideoTarget=undefined;'}));
    await screen.goto(server+'/reader.html?url='+encodeURIComponent(source)+'&rev=qa');
    await screen.locator(stale?'#content video.direct-video-preview':'#content .prepared-video-play').first().waitFor({state:'visible',timeout:5000});
    if(!stale){
      const size=await screen.locator('#content .prepared-video-play').boundingBox();
      assert.ok(size.height>=72&&size.width>=230&&size.x+size.width<=391,'no-poster button must be visible and fit the phone');
    }
    const result=await screen.locator('#content').evaluate(el=>{
      const v=el.querySelector('video.direct-video-preview');
      return [el.querySelectorAll('video.direct-video-preview,.prepared-video').length,
        el.querySelector('a.prepared-video-source')?.href||v?.src,
        el.innerText.includes('本文の最初')&&el.innerText.includes('本文の最後'),
        v?v.preload==='none'&&v.muted:!el.querySelector('video')];
    });
    assert.deepEqual(result,[1,src,true,true]);
    if(!stale)assert.equal(await screen.evaluate(()=>window.__clipFirstLayout),true,
      'the first committed video frame must include the preceding and following text');
    await screen.close();
  };
  await savedClip(false);
  passed('PASS real viewer one unprepared WebM tap card and fallback without loading a video while scrolling');
  await savedClip(true);
  passed('PASS cached layout still binds one muted no-preload fallback in the Pi viewer');
  assert.deepEqual(log.errors,[]);assert.equal(log.external,0);
  await start();
  const publicLoop=await p.evaluate(async()=>{
    const section=n=>'<li class="comment-set" id="comment-'+n+'"><ul class="comment-info">'+
      '<li class="comment-author">'+n+'. 投稿者</li><li class="comment-date">2026年12月28日 07:12</li>'+
      '<li class="comment-body">同じ文</li></ul></li>';
    const entry=(no,body='同じ文')=>({id:String(700+no),no:String(no),num:String(no),author:'読者',
      datetime:'2026年12月28日 07:12',body_exclude_reply_no:body});
    const data=async(mode='ok')=>{
      const host=mode==='foreign'?'other.test':'alfalfalfa.com';
      const root='https://'+host+'/articles/123.html',calls=[];
      const h='<script>var ld_blog_vars = { provider_name : "livedoor", url : "https://'+host+'/", articles : [ { id : "'+
        (mode==='wrong'?'333':'123')+'" } ] };</script>'+
        '<ol id="ld_blog_article_comment_entries">'+section(4)+section(3)+'</ol>'+
        '<div id="ld_blog_article_comment_pager">'+(mode==='ok'?
        '<div id="ld_blog_article_comment_pager_link"><script>document.write(\'<a href="#" onclick="comment_loader.next()">もっと読む</a>\')</script></div>':
        '<a id="ld_blog_article_comment_pager_link" onclick="comment_loader.next()">もっと読む</a>')+'</div>'+
        '<script type="text/x-template" id="ld_blog_article_comment_entries_tmpl"><%== entry.body_exclude_reply_no %></script>'+
        '<script>var comment_loader = new LDBlogCommentLoop('+(mode==='over'?200:5)+', 2, 0, 0, 704, 1);</script>';
      const doc=new DOMParser().parseFromString(h,'text/html');
      try{
        const rows=await collectPublishedFeedback(doc,root,async u=>{
          calls.push(u);
          if(u==='https://alfalfalfa.com/archives/123/comment.json?p=2'){
            const mid=entry(5,'<a href="#comment-1">&gt;&gt;1</a><br>途中<br>続き<script>bad()</script>');
            if(mode==='blank')mid.body_exclude_reply_no='<br>';
            if(mode==='conflict')mid.no='4';
            if(mode==='photo')mid.body_exclude_reply_no='<img src="//parts.blog.livedoor.jp/img/face/2.gif">文字';
            const list=mode==='missing'?[mid]:[mid,entry(2)];
            return {text:JSON.stringify({count:mode==='drift'?'6':'5',entries_per_page:2,comments:list}),finalUrl:mode==='redirect'?root:u};
          }
          if(u!=='https://alfalfalfa.com/archives/123/comment.json?p=1')throw new Error('wrong archive');
          return {text:mode==='broken'?'<html>':JSON.stringify({count:'5',entries_per_page:2,comments:[entry(mode==='dup'?5:1)]}),finalUrl:u};
        });
        const out=doc.createElement('div'),stats=appendReaderFeedback(out,[rows,rows]);
        return [calls.length,rows.map(x=>x.number).join(','),rows[1]?.meta,rows[1]?.body,stats.verified,out.querySelectorAll('img.reader-glyph').length];
      }catch(e){return ['failed',calls.length,e.message]}
    };
    const names=['ok','missing','drift','conflict','blank','broken','redirect','dup','wrong','over','foreign','photo'];
    const out={};for(const mode of names)out[mode]=await data(mode);return out;
  });
  assert.deepEqual(publicLoop.ok,[2,'1,5,2,4,3','5. 読者 2026年12月28日 07:12','>>1\n途中\n続き',5,0]);
  assert.equal(publicLoop.photo[5],1);
  passed('PASS public comment pages retain tree order, metadata, glyphs, repeated messages and reply anchors');
  for(const name of ['missing','drift','conflict','blank','broken','redirect','dup','wrong','over']){
    assert.equal(publicLoop[name][0],'failed',name);
    assert.match(publicLoop[name][2],/読者コメント/,name);
  }
  assert.equal(publicLoop.wrong[1],0);assert.equal(publicLoop.over[1],0);
  assert.deepEqual(publicLoop.foreign.slice(0,2),[0,'4,3']);
  passed('PASS incomplete, redirected, repeated or foreign comment pages never become a verified article');
  await start();
  const digest=await p.evaluate(()=>{
    const address='https://alfalfalfa.com/articles/100.html';
    const heading='図書館の古い窓を季節ごとに撮影した記録';
    const a=(id,t=heading)=>'<a href="/articles/'+id+'.html?ref=lp">'+t+'</a>';
    const pick=(suffix,links=a(7),aside='',sibling='')=>{
      const t=heading+'【'+suffix+'】 : アルファルファモザイク';
      const doc=new DOMParser().parseFromString('<article class="main_article"><div class="article_body">'+sibling+
        '<div class="weekly-access-ranking">'+links+a(9,heading+'その後')+'</div></div></article>'+aside,'text/html');
      return findPickupTarget(doc,address,t);
    };
    return [['HotEntry','BestTag','BestEntry','HotComment','summary'].map(s=>pick(s)),
      pick('summary',a(7)+a(8)),pick('記録'),pick('BestTag','',a(2)),
      pick('BestTag',a(2),'','<div class="res_block"><div class="res_info">1</div>発言</div>'),
      pick('BestEntry',a(7),'','<p>単独の読み物を消さない</p>'),
      pick('HotEntry','<a href="https://other.test/articles/77.html">'+heading+'</a>'),
      readerDisplayHeadline(heading+'【BestEntry】',heading,'アルファルファモザイク',address),
      readerDisplayHeadline(heading+'【HotEntry】',heading+'続き','アルファルファモザイク',address)];
  });
  assert.deepEqual(digest,[Array(5).fill('https://alfalfalfa.com/articles/7.html'),'','','','','','',
    '図書館の古い窓を季節ごとに撮影した記録','図書館の古い窓を季節ごとに撮影した記録【HotEntry】']);
  passed('PASS follow a unique digest headline only inside a ranking wrapper with no independent article or reader discussion');
  await start();
  const dependencies=await p.evaluate(async()=>{
    const orig=window.fetch,forced=[];
    const src='https://alfalfalfa.com/articles/113.html';
    const addr='https://alfalfalfa.com/archives/113/comment.json?p=1';
    let cached=0,status='MISS';
    const ordinary=async url=>{cached++;return {text:'old',cacheState:'PI-HIT',finalUrl:url}};
    const state=[];
    try{
      window.fetch=async path=>{
        const u=new URL(path,location.href);
        forced.push(u.pathname==='/api/proxy'&&u.searchParams.get('url')===addr&&u.searchParams.get('referer')===src&&
          u.searchParams.get('force')==='1');
        return new Response('recent',{headers:{'X-Upstream-URL':addr,'X-RPi-Cache':status,'Content-Type':'application/json; charset=utf-8'}});
      };
      state.push((await readCommentSource(ordinary,addr,src)).text);
      params.set('refreshFeedback','1');
      for(const key of ['MISS','STALE','STALE-HIT','HIT']){
        status=key;
        try{state.push((await readCommentSource(ordinary,addr,src)).text)}
        catch(e){state.push(e.message.includes('読者コメント')?'rejected':e.name)}
      }
      params.delete('refreshFeedback');
      let declined=false;
      const partial='<ol id="ld_blog_article_comment_entries"><li class="comment-set" id="comment-1">'+
        '<b class="comment-author">1. 読者</b><p class="comment-body">残った投稿</p></li></ol>'+
        '<script>var comment_loader = new LDBlogCommentLoop(2, 100, 0, 0, 1234567, 1);</script>';
      try{await collectPublishedFeedback(new DOMParser().parseFromString(partial,'text/html'),src,ordinary);}
      catch(e){declined=e.message.includes('読者コメント')}
      return {state,cached,forced,declined};
    }finally{window.fetch=orig;params.delete('refreshFeedback')}
  });
  assert.deepEqual(dependencies,{state:['old','recent','rejected','rejected','rejected'],cached:1,
    forced:[true,true,true,true],declined:true});
  passed('PASS only an explicit article retry refreshes the associated reader source and a partial single page stays incomplete');
  assert.deepEqual(log.errors,[]);assert.equal(log.external,0);
  await start();
  const promotions=await p.evaluate(()=>{
    const source='https://alfalfalfa.com/articles/11.html';
    const menu='<div class="social-list"><ul><li class="social-fb"><a href="/share"><img src="/facebook_64x64.png"></a></li></ul></div>';
    const promo='<div id="related-title">関連記事</div><ul class="manual-related" id="mainmore">'+
      '<li class="imageli"><a href="/articles/13.html"><img src="//resize.blogsys.jp/b.jpg">案内枠</a></li></ul>';
    const layout=(host)=>{
      const doc=new DOMParser().parseFromString('<article class="main_article"><div class="main_article_contents_inner">'+
        menu+'<div class="article_body"><p>冒頭</p>'+promo+'<div class="res_block"><b class="res_info">2</b>'+
        '<div class="res_body">発言'+promo+'<img src="/original.png"></div></div>'+
        '<div class="site-feedback-card">'+promo+'最後の感想</div>'+
        '<ul class="manual-related" id="mainmore"><li class="imageli"><a href="/"><img src="/story.png"></a>'+
        '<div class="t_b">記事の続き</div></li></ul></div>'+menu+'</div></article>','text/html');
      removePublisherNavigation(doc,host);
      return [doc.querySelectorAll('.social-list').length,doc.querySelectorAll('img').length,
        doc.querySelectorAll('#related-title').length,doc.body.textContent];
    };
    return [layout(source),layout('https://else.test/articles/11.html')];
  });
  assert.deepEqual(promotions[0],[0,4,2,'冒頭2発言関連記事案内枠関連記事案内枠最後の感想記事の続き']);
  assert.deepEqual(promotions[1].slice(0,3),[2,7,3]);
  passed('PASS remove only the publisher share and manual promotion widgets before media registration');
  await start();
  const relabel=await p.evaluate(()=>{
    const src='https://alfalfalfa.com/articles/100.html', dest='https://alfalfalfa.com/articles/200.html';
    const photo='https://livedoor.blogimg.jp/sample/imgs/a/b/abcdef01-s.jpg';
    const lead='駅前の図書館で',tag='冬に見つけた図書館の古い窓を季節ごとに撮影した記録';
    const heading='【記録】'+lead+tag, name=heading+'【Pickup20261226】', edited=lead+'建物の移り変わりを見守る写真展';
    const extract=(mode)=>{
      const documentFor=(url,title,pic,main,info='')=>new DOMParser().parseFromString(
        '<meta property="og:image" content="'+pic+'"><meta property="og:url" content="'+url+'">'+
        '<header class="main_article_header"><div class="main_article_title">'+title+'</div>'+
        '<div class="main_article_info">'+info+'</div></header>'+
        '<article class="main_article"><div class="article_body">'+main+'</div></article>','text/html');
      const eye='<div class="eye-catch"><img class="pict" src="'+photo+'"></div>';
      const row='<div class="daily_popular_title"><a href="'+dest+'">'+heading+'</a></div>';
      const index=documentFor(src,name,photo,eye+(mode==='no-story'?'':row)+(mode==='own'?
        '<div class="t_b">独立した本文</div>':'')+(mode==='twice'?row:''));
      const topic='<a href="/tag/'+encodeURIComponent(mode==='bad-path'?'無関係':tag)+'">'+tag+'</a>';
      const target=documentFor(mode==='canonical'?src:dest,edited,mode==='photo'?photo+'2':photo,
        (mode==='cover'?'':eye)+(mode==='empty'?'':'<div class="res_block"><div class="res_info">1</div>'+
        '<div class="res_body">本文</div></div>'),mode==='no-tag'?'':topic);
      return confirmedPickupRetitle(index,src,name,target,dest,mode==='unrelated'?'無関係な別記事':edited);
    };
    return [matchesPickup(name,edited),['ok','canonical','photo','cover','no-tag','no-story','own','twice',
      'empty','unrelated','bad-path'].map(extract),
      readerDisplayHeadline(name,edited,'アルファルファモザイク',src,dest)===edited,
      readerDisplayHeadline(name,edited,'アルファルファモザイク',src,'https://other.test/articles/200.html')===name,
      readerDisplayHeadline(name,edited,'アルファルファモザイク',src,src)===name];
  });
  assert.deepEqual(relabel,[false,[true,...Array(10).fill(false)],true,true,true]);
  passed('PASS distinguish a retitled Pickup with matching story link, canonical addresses, local artwork and encoded topic from unrelated pages');
  await start();
  const instagramQuality=await p.evaluate(async()=>{
    const normal=window.fetch,asset=prepareAsset,box=document.createElement('article');
    const ref=id=>'<div data-instagram-post-id="'+id+'" data-instagram-post-url="https://www.instagram.com/p/'+id+'/"></div>';
    box.innerHTML='<p>本文</p><div data-reader-post="2">'+ref('missing')+'</div>'+
      '<div data-reader-post="3">'+ref('partial')+'</div><div class="site-feedback-card">'+ref('missing')+'</div>'+
      '<div data-reader-post="4">'+ref('good')+'</div>';
    document.body.append(box);
    try{
      let requests=0;
      window.fetch=async url=>{
        requests++;
        if(String(url).includes('missing'))return new Response('',{status:404});
        return Response.json({ok:true,image_urls:String(url).includes('partial')?['one','two']:['one']});
      };
      prepareAsset=async url=>{if(url==='two')throw new Error('2枚目を取得できません');return '/prepared/assets/'+'c'.repeat(64)+'.png'};
      const warnings=[];await prepareInstagramPosts(box,warnings);
      return [requests,[...box.querySelectorAll('.instagram-static-card')].map(n=>[n.dataset.instagramPostId,
        n.querySelectorAll('img').length,!!n.querySelector('.instagram-static-fallback'),!!n.querySelector('a[href]')]),
        warnings.map(w=>[w.media_type,w.completed,!!w.reason,w.failed_url.includes('/p/')])];
    }finally{window.fetch=normal;prepareAsset=asset;box.remove()}
  });
  assert.deepEqual(instagramQuality,[3,[['missing',0,true,true],['partial',1,false,true],['missing',0,true,true],['good',1,false,true]],
    [['instagram-post',false,true,true],['instagram-image',false,true,true]]]);
  passed('PASS report unavailable Instagram posts and partial galleries once while keeping reply and comment placement');
  await start();
  const savedEmbed=await p.evaluate(async()=>{
    const holder=document.createElement('article');
    const url='https://x.com/sample/status/20000002';
    const links=Array.from({length:5},(_,i)=>'<a href="https://x.com/hashtag/word'+i+'">#語'+i+'</a>').join(' ');
    const quote='<blockquote data-x-embed-preserve="1" class="twitter-tweet"><p>前半の引用<br>後半の引用 '+links+
      '</p>— 筆者 (@sample) <a href="'+url+'">掲載日</a></blockquote>';
    holder.innerHTML='<div data-reader-post="2"><a href="'+url+'">'+url+'</a><b>引用直前の本文</b>'+quote+'</div>'+
      '<div class="site-feedback-card">'+quote.replace('前半の引用','読者の引用')+'</div>'+
      '<div data-reader-head="3" class="t_h">3: 別の人</div><div data-reader-post="3" class="t_b">別の発言と続く記事の本文を保持する</div>';
    document.body.append(holder);
    const old=window.fetch;let calls=0;
    window.fetch=async()=>{calls++;return new Response('',{status:410})};
    try{
      removeGenericArticleNoise(holder,'https://article.test');
      const hasText=holder.querySelector('blockquote p')?.textContent.includes('後半の引用')||false;
      const warnings=[];
      await prepareXPosts(holder,warnings);
      cleanupXEmbedDuplicates(holder);
      const cards=[...holder.querySelectorAll('.x-static-card')];
      return [hasText,calls,warnings.length,cards.length,cards[0]?.previousElementSibling?.tagName,
        ...cards.map(n=>[n.querySelector('p')?.textContent.split('\n')[0],
          n.textContent.includes('後半の引用'),n.textContent.includes('#語4'),n.textContent.includes('掲載日'),
          n.querySelector('a:last-child')?.href.endsWith('/status/20000002'),!n.querySelector('script,iframe')])];
    }finally{window.fetch=old;holder.remove()}
  });
  assert.deepEqual(savedEmbed,[true,1,1,2,'B',['前半の引用',true,true,true,true,true],['読者の引用',true,true,true,true,true]]);
  passed('PASS keep line breaks, hashtags and native quotations with their reply when an earlier bare status URL is unavailable');
  await start();
  const embedOrder=await p.evaluate(()=>{
    const holder=document.createElement('div');
    const url=id=>'https://x.com/topic/status/'+id;
    const quote=(i,text)=>'<blockquote class="twitter-tweet" data-x-embed-preserve="1">'+
      (text?'<p>'+text+'<a href="'+url(9999)+'">参照</a></p>':'')+'<a href="'+url(i)+'">発表日</a></blockquote>';
    holder.innerHTML='<div data-reader-post="5">'+quote(1001,'')+quote(1001,'本文一')+
      quote(1002,'本文二')+quote(1002,'本文二')+'</div><div data-reader-post="6">'+quote(1002,'次の人')+'</div>';
    dedupeArticleMedia(holder);
    return [...holder.querySelectorAll('blockquote')].map(e=>[e.parentElement.dataset.readerPost,e.querySelector('p')?.firstChild?.textContent]);
  });
  assert.deepEqual(embedOrder,[['5','本文一'],['5','本文二'],['6','次の人']]);
  passed('PASS use the native status permalink to retain distinct quotes of the same source and prefer a complete caption over a placeholder');
  const worker=await browser.newPage({serviceWorkers:'block'});
  const loopback='http://127.0.0.1:61853';
  const mock={errors:[],external:0,attempts:[]};
  try{
    await stub(worker,{},mock,loopback);
    await worker.goto(loopback+'/prepare.html?worker=1&url='+encodeURIComponent(source));
    const result=await worker.evaluate(async({html,url})=>{
      fetchDecoded=async()=>({text:html,finalUrl:url});
      const shot=await extractArticle();
      return {html:shot.html,version:shot.quality.version,digest:shot.quality.markup_sha256};
    },{url:source,html:pageOf(reply(1,'本文と記号 &amp; 絵文字🙂を保存する検査です。')+
      reply(2,'続きの段落に置いた言葉も残します。'),comment(1)+comment(2),'')});
    assert.equal(result.version,2);
    assert.ok(result.html.includes('🙂')&&result.html.includes('site-feedback-card'));
    assert.equal(result.digest,hash(result.html));
    assert.notEqual(result.digest,hash(result.html.replace('言葉','文字')));
    assert.equal(mock.external,0);assert.deepEqual(mock.errors,[]);
  }finally{await worker.close()}
  passed('PASS compare the exact verified worker HTML including non-ASCII text and comments at the persistence boundary');
  const sealed=await browser.newPage({viewport:{width:390,height:844},isMobile:true,serviceWorkers:'block'});
  const atReader=loopback+'/reader.html?url='+encodeURIComponent(source)+'&rev=qa';
  const marker='<div data-reader-head="1">1 名前</div><div data-reader-post="1">本文の先頭です🙂</div>';
  const response='<div data-reader-head="2">2 名前</div><div data-reader-post="2">末尾のレスです</div>';
  const remark=n=>'<div class="site-feedback-card"><div class="site-feedback-body">掲載された感想'+n+'</div></div>';
  const validHTML=marker+response+'<section class="site-feedback-section" data-reader-feedback="1">'+remark(1)+remark(2)+'</section>';
  const verified={title,url:source,revision:'qa',complete:true,html:validHTML,
    quality:{version:2,markup_sha256:hash(validHTML),reader_comments:2,forum:{ordered:true,source:2,sourceEmpty:[]}},
    comment_stats:{kind:'structured',expected:2,verified:2,appended:2,final:2}};
  const broken=validHTML.replace(remark(2),'');
  const swapped=validHTML.replace(remark(1)+remark(2),remark(2)+remark(1));
  const trace={errors:[],external:0,attempts:[]};
  try{
    await stub(sealed,verified,trace,loopback);
    let fetches=0;
    await sealed.route('**/api/ready-article?*',r=>{
      const html=++fetches===1?swapped:validHTML;
      return r.fulfill({json:{ok:true,article:{...verified,html}}});
    });
    await sealed.goto(atReader);
    const inspect=async()=>{
      await sealed.waitForFunction(()=>document.querySelector('#content [data-reader-post]')?.innerText.includes('先頭'));
      return sealed.locator('#content [data-reader-post],#content .site-feedback-body').allTextContents();
    };
    const expected=['本文の先頭です🙂','末尾のレスです','掲載された感想1','掲載された感想2'];
    assert.deepEqual(await inspect(),expected);
    assert.equal(fetches,2);
    passed('PASS reject reordered reader comments in a successful HTTP response and read the recovered article in source order');
    const cache=article=>sealed.evaluate(a=>sessionStorage.setItem(mobilePreparedCacheKey(requestedUrl,requestedRevision),JSON.stringify({ok:true,article:a})),article);
    for(const html of [broken,swapped,validHTML.replace(response,''),validHTML.replace('🙂','字')]){
      const prior=fetches;
      await cache({...verified,html});
      await sealed.reload();
      assert.deepEqual(await inspect(),expected);
      assert.equal(fetches,prior+1);
    }
    await cache(verified);
    const prior=fetches;
    await sealed.reload();
    assert.deepEqual(await inspect(),expected);
    assert.equal(fetches,prior,'verified cache must stay usable without another download');
    assert.equal(trace.external,0);assert.deepEqual(trace.errors,[]);
    passed('PASS reject changed same-revision cache entries and keep a verified offline response without downloading it again');
  }finally{await sealed.close()}
  const flowChecks=[];
  for(const model of ['iPhone 13','iPad Pro 11']){
    const scene=await browser.newPage({...devices[model],serviceWorkers:'block'});
    const records={errors:[],external:0,attempts:[]};
    scene.setDefaultTimeout(4800);
    let hits=0;
    try{
      // Same two-colour GIF fixture as the gallery tests at 4 by 4 pixels.
      const gif=Buffer.from('47494638396104000400800000ff552200447721ff0b4e45545343415045322e300301000000'+
        '21f904000a0000002c000000000400040000020d0441100441100441100441100500'+
        '21f904000a0000002c000000000400040000020d0cc3300cc3300cc3300cc33005003b','hex');
      const src='/prepared/assets/'+'6'.repeat(64)+'.gif';
      await stub(scene,{html:'<p>画像の動きを確認する記事です。</p>',title:'写真',complete:true},records,loopback);
      await scene.route('**'+src,async r=>{
        if(++hits>2)return r.fulfill({status:503,body:''});
        await new Promise(resolve=>setTimeout(resolve,180));
        return r.fulfill({body:gif,contentType:'image/gif'});
      });
      await scene.route('**/unavailable.webp',r=>r.fulfill({status:404,body:''}));
      await scene.goto(atReader);
      await scene.waitForSelector('#article:not([hidden]) #content');
      const result=await scene.evaluate(async url=>{
        const holder=document.createElement('div');
        holder.style.cssText='position:fixed;left:15px;top:140px;width:165px;z-index:3';
        document.body.append(holder);
        const img=new Image();img.alt='写真';img.style.display='block';
        img.src='/unavailable.webp';holder.append(img);
        await img.decode().catch(()=>{});
        const missing=img.complete&&img.naturalWidth===0;
        img.dataset.preparedPoster='/unavailable.webp';
        img.dataset.preparedGif=url;
        setupPreparedGifPlayback(img);
        const shell=img.closest('.prepared-gif-shell');
        let zero=0,frames=0;
        const t=performance.now();
        while(performance.now()-t<680){
          await new Promise(resolve=>requestAnimationFrame(resolve));
          if(shell.classList.contains('gif-loading')){
            frames++;
            if(shell.getBoundingClientRect().height<1)zero++;
          }
        }
        const running=img.complete&&img.naturalWidth===4&&img.classList.contains('hover-gif-playing');
        holder.style.top='-900px';window.dispatchEvent(new Event('scroll'));
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const idle=img.getAttribute('src')==='/unavailable.webp'&&!img.classList.contains('hover-gif-playing');
        holder.remove();
        const root=document.createElement('div');
        const breaks='<br> \u200b<br>&nbsp;';
        const keep='<pre><br>  あ<br><br></pre><div class="site-feedback-card"><br>そのまま<br></div>';
        root.innerHTML=breaks.repeat(80)+'<div data-reader-head="1"></div><div data-reader-post="1">'+breaks+
          '最初'+breaks+'次'+breaks+'</div><p>'+breaks+'</p>'+keep+breaks;
        normalizeReaderArticleSpacing(root);
        const post=root.querySelector('[data-reader-post]');
        const flow=[root.querySelectorAll(':scope > br,p').length,root.querySelectorAll('[data-reader-head]').length,
          post.querySelectorAll('br').length,post.textContent.replace(/[\s\u200b]+/g,''),root.innerHTML.includes(keep)];
        const once=root.innerHTML;
        normalizeReaderArticleSpacing(root);
        const sample=document.createElement('section');
        sample.className='content';
        sample.style.cssText='position:fixed;top:8px;left:8px;width:290px;font-size:16px;line-height:1.6';
        document.body.append(sample);
        const read=html=>{
          sample.innerHTML=html;
          const before=sample.textContent;
          markReaderBlankLines(sample);
          const visible=[...sample.querySelectorAll('br')].filter(br=>getComputedStyle(br).display!=='none');
          const once=sample.innerHTML;
          markReaderBlankLines(sample);
          const rows=[...sample.querySelectorAll('span')].map(node=>node.getBoundingClientRect().top);
          return {visible:visible.length,unchanged:before===sample.textContent&&once===sample.innerHTML,
            height:sample.getBoundingClientRect().height,rows};
        };
        const three=read('最初<br>次の行<br>最後');
        const two=read('最初<br>最後');
        const split=read('最初<br>次の行<br> \u200b <!--空行--> <br>&nbsp;<br>最後');
        const inline=read('<span>前<br>次<br>終</span><span>続き</span>');
        const safe=read('<pre>上<br><br>下</pre><code>前<br><br>後</code>');
        const author=read('前<br>0<br>。<br>🙂<br>後');
        sample.innerHTML='前<br> \u200b <br>後';
        markReaderBlankLines(sample);
        const tail=sample.querySelector('br:last-of-type');
        const old=getComputedStyle(tail).display;
        tail.previousSibling.nodeValue='追記';
        markReaderBlankLines(sample);
        const restored=old==='none'&&getComputedStyle(tail).display!=='none';
        sample.remove();
        const breaksOK={three,two,split,inline,safe,author,restored};
        return {zero,frames,missing,running,idle,flow,breaksOK,stable:root.innerHTML===once};
      },src);
      assert.deepEqual(records.errors,[]);assert.equal(records.external,0);
      flowChecks.push({...result,hits});
    }finally{await scene.close()}
  }
  assert.equal(flowChecks.length,2);
  for(const r of flowChecks)assert.ok(r.missing&&r.frames>0&&r.zero===0);
  passed('PASS keep a measurable GIF loading area even if the saved poster is missing');
  for(const r of flowChecks)assert.ok(r.running&&r.hits===1&&r.idle);
  passed('PASS a delayed GIF with a failed poster starts once on screen and stops off screen');
  for(const r of flowChecks){assert.deepEqual(r.flow,[0,1,1,'最初次',true]);assert.equal(r.stable,true);}
  passed('PASS normalize runs of blank lines once without altering protected comments, headers and preformatted text');
  for(const {breaksOK:r} of flowChecks){
    assert.equal(r.three.visible,2);assert.equal(r.two.visible,1);
    assert.ok(r.three.height-r.two.height>20);
    assert.equal(r.inline.visible,2);assert.equal(r.author.visible,4);
  }
  passed('PASS preserve authored line breaks separated by ordinary text, zero, punctuation and emoji');
  for(const {breaksOK:r} of flowChecks){
    assert.equal(r.split.visible,2);assert.equal(r.three.height,r.split.height);
    assert.equal(r.safe.visible,4);assert.equal(r.restored,true);
    for(const sample of [r.three,r.two,r.split,r.inline,r.safe,r.author])assert.equal(sample.unchanged,true);
  }
  passed('PASS collapse only blank runs and preserve code and inserted text on the second layout');
  const previewRows=await clipGeometry(browser);
  assert.equal(previewRows.length,24);
  for(const row of previewRows){
    assert.ok(row.image[0]>0&&Math.abs(row.image[0]-row.image[1])<=1,JSON.stringify(row));
    assert.ok(row.image.every((n,i)=>Math.abs(n-row.button[i])<=1),JSON.stringify(row));
    assert.ok(row.offset<=1&&row.centered<=1&&row.fits,JSON.stringify(row));
  }
  passed('PASS center the play control on the square movie still through tablet and phone rotations');
  for(const row of previewRows){
    assert.deepEqual(row.taps,[true,true,true],JSON.stringify(row));
    assert.ok(row.outside&&row.source,JSON.stringify(row));
  }
  passed('PASS keep the play disc, image zoom and source link separately tappable at both font limits');
  const sizedRows=await preparedClipGeometry(browser);
  assert.equal(sizedRows.length,54);
  for(const r of sizedRows){
    assert.ok(r.paired&&r.play&&r.zoom&&r.link&&r.fits&&r.offset<=1,JSON.stringify(r));
    assert.ok([...r.image,...r.button].every(n=>Math.abs(n-r.expected)<=1),JSON.stringify(r));
  }
  passed('PASS honor prepared photo sizes when centering video playback and keep malformed sizes bounded');
  const retryGif=await checkUnavailableGif(browser);
  assert.deepEqual(retryGif.state,[true,200,retryGif.photo,retryGif.uri,true,true]);
  assert.ok(retryGif.before.some(x=>x.version==='11')&&retryGif.before.some(x=>x.key==='/ready.gif'));
  assert.ok(!retryGif.before.some(x=>x.version==='1'));
  passed('PASS a failed external GIF does not replace a saved still on scroll while other animations continue');
  assert.deepEqual(retryGif.seen.filter(x=>x.version==='1'),[{key:'/preview.gif',version:'1',retry:true}]);
  assert.deepEqual(retryGif.restored,[true,200,retryGif.uri,true,false]);
  passed('PASS one deliberate GIF retry uses its exact query and leaves the original image link intact');
  const stillGif=await singleFramePlayback(browser);
  const [one,many,poster]=stillGif.paths;
  assert.deepEqual(stillGif.flags,[['1','',one],['',many,poster]]);
  passed('PASS use decoded frames instead of the GIF extension or a supplied playback hint');
  assert.deepEqual(stillGif.live,[[false,240,160,''],[true,240,160,'1']]);
  assert.deepEqual(stillGif.zoom,[240,160,true,one]);
  assert.ok(stillGif.direct.includes(0)&&stillGif.direct.includes(1));
  passed('PASS a one-frame GIF remains zoomable without a player beside a running animation');
  assert.equal(completed.size,198,'article quality check count');
  console.log('PASS ARTICLE_QUALITY '+completed.size);
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});
