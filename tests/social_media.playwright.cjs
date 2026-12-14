const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const path=require('node:path');
const fs=require('node:fs');
(async()=>{
 const b=await chromium.launch({headless:true});
 try{
  const page=await b.newPage();
  await page.route('**/*',async r=>{
    const u=new URL(r.request().url());
    if(u.hostname!=='localhost')return r.abort();
    const f=path.join(__dirname,'../web',path.basename(u.pathname));
    return fs.existsSync(f)?r.fulfill({path:f}):r.abort();
  });
  await page.goto('http://localhost/prepare.html?worker=1&url=https%3A%2F%2Fexample.test%2F123');
  const result=await page.evaluate(async()=>{
    const root=document.createElement('div'),warnings=[];
    const sample=document.createElement('div');
    sample.innerHTML='<header><a aria-label="おーるじゃんる トップページ"><img alt="おーるじゃんる"></a></header><div><a data-remodal-target="searchbox">検索</a><a data-remodal-target="spnavi">メニュー</a></div><main><article><header><p><a href="/archives/category/test">国内ニュース</a><time datetime="2026-12-14">2026.12.14</time>おーるじゃんる</p><figure><img alt="記事写真" src="/prepared/assets/1.png"></figure></header><section><div data-required-reply="1">1: 本文の検索とメニュー</div><p>末尾のレス</p></section></article></main>';
    trimAllJungleHeader(sample);
    if(sample.querySelector('time,[data-remodal-target],img[alt="おーるじゃんる"]')||!sample.querySelector('figure img')||!sample.textContent.includes('本文の検索とメニュー'))throw Error('article header cleanup');
    const imgurClip=document.createElement('div');
    imgurClip.innerHTML='<a href="https://imgur.com/abc123.mp4?x=1">movie</a>';
    await expandImgurLinks(imgurClip);
    expandDirectVideoLinks(imgurClip);
    if(!isImgurPageUrl('https://imgur.com/abc123') ||
       imgurClip.querySelectorAll('video[data-video-source]').length!==1 ||
       imgurClip.querySelector('img'))throw Error('Imgur imgurClip routed as a still image');
    const gif=n=>new Blob(['GIF89a',new Uint8Array(7),new Uint8Array([33,255,11]),'NETSCAPE2.0',new Uint8Array([3,1,n,0,0,59])],{type:'image/gif'});
    const looping=gif(0),once=gif(1);
    if(await forceGifInfiniteLoop(looping)!==looping)throw Error('unchanged GIF should reuse its asset');
    const converted=await forceGifInfiniteLoop(once);
    if(converted===once || new Uint8Array(await converted.arrayBuffer())[29]!==0)throw Error('finite loop conversion');
    const fixture=new DOMParser().parseFromString('<article id="contents"><div class="article"><p>記事本文</p></div><div id="comment"><div id="comment_list"><dl><dt>1 名前：読者</dt><dd>コメント1</dd><dt>2 名前：読者</dt><dd>コメント2</dd></dl></div></div></article>','text/html');
    if(prepareRawFirstReply(fixture,fixture.body,'https://jin115.com/archives/123.html'))throw Error('site comment restored as article');
    const embedded=id=>'<blockquote class="twitter-tweet" data-x-embed-preserve="1">投稿'+id+'<a href="https://x.com/i/status/'+id+'">X</a></blockquote>';
    const ids=['1234567890123456788','1234567890123456789'];
    const original=new DOMParser().parseFromString('<article id="contents"><div class="article"><div class="article_bodymore"><blockquote>'+ids.map(embedded).join('')+'</blockquote></div></div></article>','text/html');
    const nested=document.createElement('div');nested.innerHTML='<blockquote data-x-embed-preserve="1">残す説明'+embedded(ids[1])+'</blockquote>';
    restoreJin115NestedPosts(nested,original,'https://jin115.com/archives/123.html');
    if(nested.firstChild.hasAttribute('data-x-embed-preserve')||nested.querySelectorAll('a').length!==2||!nested.textContent.includes('残す説明'))throw Error('nested X');
    for(const [host,cls] of [['hamusoku.com','article-body-inner'],['lifehack2ch.livedoor.biz','blogbody']]){
      const doc=new DOMParser().parseFromString('<div class="'+cls+'">'+ids.map(embedded).join('')+'<aside>'+embedded('1111111111111111111')+'</aside></div>','text/html');
      const body=document.createElement('div');
      body.innerHTML='<blockquote data-x-embed-preserve="1">説明'+embedded(ids[1])+'</blockquote>';
      restoreArticleTweets(body,doc,'https://example.org/');
      if(body.querySelectorAll('a').length!==1)throw Error('unrelated site');
      for(let j=0;j<2;j++)restoreArticleTweets(body,doc,'https://'+host+'/archives/123.html');
      if(body.querySelectorAll('a').length!==2||!body.querySelector('a').href.endsWith(ids[0])||!body.textContent.includes('説明')||body.querySelector('blockquote').hasAttribute('data-x-embed-preserve'))throw Error('article posts');
    }
    const clip='https://video.twimg.com/amplify_video/123/vid/abc.mp4';
    const v=document.createElement('video');
    v.dataset.videoSource='https://jump5.ch/?'+clip;
    if(videoSourceUrls(v)[0]!==clip)throw Error('X jump page');
    const summary=new DOMParser().parseFromString('<article class="main_article"><div class="article_body"><div class="weekly-access-ranking"><a href="/a">一位</a><a href="/b">二位</a></div></div></article>','text/html');
    if(preparedEditorialBody(summary,'https://alfalfalfa.com/articles/1.html')?.textContent!=='一位二位')throw Error('ranking body');
    if(preparedEditorialBody(summary,'https://example.com/'))throw Error('unrelated summary');
    const stories=new DOMParser().parseFromString('<div class="article-body-inner"><div id="nwkindex"><a href="#nwks1">01</a></div><div id="nwks1">第一話</div><div id="nwks2">第二話</div></div>','text/html');
    if(!preparedEditorialBody(stories,'https://nwknews.jp/archives/123.html')?.textContent.includes('第一話第二話'))throw Error('indexed stories');
    stories.querySelector('#nwks2').remove();
    if(preparedEditorialBody(stories,'https://nwknews.jp/archives/123.html'))throw Error('unmatched story link');
    const lead='動画の前に掲載されている記事の導入文です。'.repeat(3);
    const blog=new DOMParser().parseFromString('<article class="hentry"><div class="article-outer-3"><h2>動画記事</h2><div class="pc_smn"><div class="pc_smn_right">'+lead+'</div></div><section class="entry-content"><a href="https://x.com/i/status/123">動画</a></section></div></article>','text/html');
    const bundle=make1000mgBodyBundle(blog,'動画記事','https://1000mg.jp/123456');
    if(bundle?.textContent.split(lead).length!==2 || !bundle.querySelector('a[href]'))throw Error('missing video introduction');
    const ink=document.createElement('div');
    ink.innerHTML='<font color="black"><b>レス14</b></font><font color="purple">保持</font><div style="background:white"><font color="black">紙</font></div>';
    inheritQualityReplyInk(ink,'https://jin115.com/archives/1.html');
    if(ink.querySelectorAll('font[color]').length!==3)throw Error('unrelated theme changed');
    inheritQualityReplyInk(ink,'https://news4vip.livedoor.biz/archives/1.html');
    if(ink.firstChild.hasAttribute('color')||ink.querySelectorAll('font[color]').length!==2||ink.textContent!=='レス14保持紙')throw Error('reply ink');
    document.body.append(root);root.innerHTML='<p>本文とレス</p><span data-instagram-post-url="https://www.instagram.com/p/abc/" data-instagram-post-id="abc"></span><span data-instagram-post-url="https://www.instagram.com/p/def/" data-instagram-post-id="def"></span><a href="https://x.com/i/status/1234567890123456789">post</a>';
    const one='https://example.test/1.jpg',two='https://example.test/2.jpg',video='https://example.test/movie.mp4';
    window.fetch=async (url,opts)=>{
      if(url.startsWith('/api/instagram-resolve'))return Response.json({ok:true,caption:'投稿キャプション',image_url:one,image_urls:[one,two,one],video_url:video});
      if(url.startsWith('/api/prepare-asset'))return Response.json({path:'/prepared/assets/'+JSON.parse(opts.body).url.split('/').pop()});
      if(url.startsWith('https://cdn.syndication.twimg.com/'))return Response.json({id_str:'1234567890123456789',text:'Xの本文',mediaDetails:[{type:'photo',media_url_https:one},{type:'photo',media_url_https:two},{type:'video',video_info:{variants:[{url:video,content_type:'video/mp4'}]}}]});
      throw Error('unexpected URL');
    };
    await prepareInstagramPosts(root,warnings);await prepareXPosts(root,warnings);
    dedupeArticleMedia(root);removeDuplicateVideoMedia(root);deduplicatePreparedVideos(root);
    const stats=sel=>[...root.querySelectorAll(sel)].map(el=>[el.querySelectorAll('img').length,el.querySelectorAll('video[data-video-source]').length]);
    const text=root.textContent;
    contentEl.innerHTML='<div> </div>';
    let empty=false;
    try{await prepareSnapshot({title:'empty',finalUrl:requestedUrl})}catch(e){if(!e.message.includes('本文が空'))throw e;empty=e.message.includes('本文が空')}
    return {ig:stats('.instagram-static-card'),x:stats('.x-static-card'),text,empty,warnings};
  });
  assert.deepEqual(result.ig,[[2,1],[2,1]]);assert.deepEqual(result.x,[[2,1]]);
  assert.match(result.text,/投稿キャプション/);assert.match(result.text,/Xの本文/);
  assert.equal(result.empty,true);assert.deepEqual(result.warnings,[]);
  await page.goto('http://localhost/prepare.html?worker=1&url=http%3A%2F%2Fgossip1.net%2Farticle%2F123.html');
  const deferred=await page.evaluate(async()=>{
    const urls=Array.from({length:24},(_,i)=>'https://i.imgur.com/example'+i+'.gif');
    contentEl.innerHTML=urls.map(u=>'<div data-gossip-reply-unit><a href="'+u+'">'+u+'</a></div>').join('');
    await expandDirectImageLinks(contentEl);
    dedupeArticleMedia(contentEl);
    const images=[...contentEl.querySelectorAll('img')];
    return [images.length,images.every((img,i)=>!img.hasAttribute('src')&&animationCandidates(img).includes(urls[i]))];
  });
  assert.deepEqual(deferred,[24,true]);
  let active=0,peak=0,requests=0;
  await page.route('**/api/prepare-asset',async r=>{
    const id=++requests;
    peak=Math.max(peak,++active);
    await new Promise(resolve=>setTimeout(resolve,30));
    active--;
    await r.fulfill({json:{path:'/prepared/assets/'+id+'.svg'}});
  });
  await page.route('**/prepared/assets/*',r=>r.fulfill({contentType:'image/svg+xml',
    body:'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"></svg>'}));
  const saved=await page.evaluate(async()=>{
    await prepareSnapshot({title:'test',finalUrl:requestedUrl});
    return contentEl.querySelectorAll('img[src^="/prepared/assets/"]').length;
  });
  assert.deepEqual([saved,requests,peak],[24,24,2]);
  const movie=await page.evaluate(async()=>{
    contentEl.innerHTML='<p>本文</p><a href="https://imgur.com/test123.mp4">動画</a>';
    expandDirectVideoLinks(contentEl);
    const snapshot=await prepareSnapshot({title:'movie',finalUrl:requestedUrl});
    return snapshot.videos.map(v=>v.urls);
  });
  assert.deepEqual(movie,[['https://imgur.com/test123.mp4','https://i.imgur.com/test123.mp4']]);
  console.log('PASS IG carousel and caption, X photos, video sources, empty snapshot rejection');
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
