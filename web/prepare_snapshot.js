/* Runs only in the low-priority preparation browser. No partial snapshot is published. */
const preparedAssets = new Set();
const preparedRequests = new Map();
const preparedVideos = [];
const preparedSizes = new Map();
function preserveAssetSize(img) {
  // Do not import a publisher-supplied size or the dimensions of its
  // tracking image. Prefer the animation to its poster.
  delete img.dataset.preparedSize;
  const key=img.dataset.preparedGif||img.getAttribute('src');
  const dims=preparedSizes.get(key);
  if(dims)img.dataset.preparedSize=dims;
}
function registerPreparedImage(path){
  if(removedReaderImage(path))throw new Error('Imgurが元画像の代わりに削除案内を返しました');
  preparedAssets.add(path);
  return path;
}
async function prepareAsset(raw, kind='image') {
  const value = String(raw || '');
  if (!value) throw new Error('必要メディアのURLがありません');
  if (value.startsWith('/prepared/assets/')) return registerPreparedImage(value);
  let url = value;
  if (!url.startsWith('data:')) {
    const u = new URL(url, location.href);
    if (u.pathname === '/api/proxy') url = u.searchParams.get('url') || url;
    else if (u.pathname.startsWith('/prepared/assets/')) return registerPreparedImage(u.pathname);
  }
  if (!preparedRequests.has(url)) {
    const request=(async () => {
      const res = await fetch('/api/prepare-asset', {
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url,kind,article:requestedUrl})
      });
      const data = await res.json();
      if (!res.ok || !data.path) throw new Error(data.error || 'メディア取得失敗');
      registerPreparedImage(data.path);
      if([data.width,data.height].every(n=>Number.isInteger(n)&&n>0&&n<=32768))
        preparedSizes.set(data.path,data.width+'x'+data.height);
      return data.path;
    })();
    // Encoded GIFs can occupy hundreds of MB across one long article.
    // Only retain reusable network URLs in the preparation request map.
    if(url.startsWith('data:') && url.length>262144)return request;
    // Rejected promises must not permanently poison the same candidate URL.
    request.catch(()=>{ if (preparedRequests.get(url)===request) preparedRequests.delete(url); });
    preparedRequests.set(url,request);
  }
  return preparedRequests.get(url);
}
async function prepareBlob(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i=0;i<bytes.length;i+=16384) bin += String.fromCharCode(...bytes.subarray(i,i+16384));
  return prepareAsset(`data:${blob.type};base64,${btoa(bin)}`, blob.type.startsWith('video/')?'video':'image');
}
function preparedYouTubeCard(id) {
  const card=document.createElement('div');card.className='youtube-inline-card';card.dataset.youtubeId=id;
  const button=document.createElement('button');button.type='button';button.className='youtube-inline-thumb';
  const img=document.createElement('img');img.src=displayImageUrl(`https://i.ytimg.com/vi/${id}/hqdefault.jpg`);img.alt='YouTube動画';
  const play=document.createElement('span');play.className='youtube-inline-play';play.textContent='▶';
  button.append(img,play);card.append(button);return card;
}

async function prepareInstagramPosts(root,warnings=[]) {
  const articleHasText=cleanText(root?.textContent||'').length >= 160;
  const blocks=[...root.querySelectorAll('[data-instagram-post-url]')];
  const seen=new Set(),scoped=readerMediaKeys(),cards=new Map();
  for(const block of blocks){
    const required=block.dataset?.requiredMedia==='1' || block.dataset?.requiredReply==='1' || !!block.closest('[data-required-reply="1"]');
    const kind=String(block.dataset.instagramKind||'').toLowerCase();
    const postUrl=String(block.dataset.instagramPostUrl||'').trim();
    const postId=String(block.dataset.instagramPostId||'').trim();
    if(!postUrl||!postId){block.remove();continue;}
    const ref=scoped(block,postId);
    if(seen.has(ref)){block.remove();continue;}seen.add(ref);
    if(cards.has(postId)){
      const copy=cards.get(postId).cloneNode(true);
      for(const img of copy.querySelectorAll('img,video')){
        if(required)img.dataset.requiredMedia='1';else delete img.dataset.requiredMedia;
      }
      block.replaceWith(copy);continue;
    }
    const card=document.createElement('div');card.className='instagram-static-card';card.dataset.instagramPostId=postId;card.dataset.instagramPostUrl=postUrl;
    let resolved=null;
    try{
      const r=await fetch(`/api/instagram-resolve?url=${encodeURIComponent(postUrl)}`,{cache:'no-store'});
      if(r.ok)resolved=await r.json();
    }catch{}
    const beforeImages=warnings.length;
    if(resolved?.ok){
      if(resolved.caption){
        const caption=document.createElement('p');caption.textContent=resolved.caption;card.append(caption);
      }
      const images=new Set([resolved.image_url,...(Array.isArray(resolved.image_urls)?resolved.image_urls:[])].filter(Boolean));
      for(const src of images){
        try{
          const img=document.createElement('img');img.src=await prepareAsset(src);img.alt='Instagram投稿画像';img.loading='lazy';img.decoding='async';
          if(required)img.dataset.requiredMedia='1';card.append(img);
        }catch(e){
          warnings.push({media_type:'instagram-image',failed_url:postUrl,reason:String(e.message||e),completed:false});
        }
      }
      if(resolved.video_url?.startsWith('https://')){
        const v=document.createElement('video');v.dataset.videoSource=resolved.video_url;
        if(resolved.image_url)v.dataset.videoPoster=resolved.image_url;
        if(required)v.dataset.requiredMedia='1';
        v.controls=true;v.playsInline=true;card.append(v);
      }
    }
    if(!card.querySelector('img,video')){
      if(required && !articleHasText) throw new Error('レス1のInstagram投稿画像を取得できません');
      // A long reply and a link back to the post do not prove image retrieval.
      // A failed gallery item already has its own diagnostic.
      if(warnings.length===beforeImages)warnings.push({media_type:'instagram-post',failed_url:postUrl,
        required_reply:required,completed:false,reason:resolved?.ok?'Instagram投稿の媒体なし':'Instagram投稿を取得できません'});
      const msg=document.createElement('p');msg.className='instagram-static-fallback';msg.textContent='Instagram投稿画像を取得できませんでした';card.append(msg);
    }
    const link=document.createElement('a');link.href=postUrl;link.target='_blank';link.rel='noopener noreferrer';link.textContent='Instagramで見る';card.append(link);
    cards.set(postId,card);
    block.replaceWith(card);
  }
}

// Keep article/t.co links clickable without injecting remote HTML into prepared articles.
function fillXTextLinks(node, text, tweet) {
  const urls=[...(tweet?.entities?.urls||[]),...(tweet?.urls||[])];
  const expanded=new Map();
  for(const item of urls){
    const short=String(item?.url||'');
    const full=String(item?.expanded_url||item?.expandedUrl||item?.unwound_url||item?.unwoundUrl||'');
    if(/^https?:\/\//i.test(short)&&/^https?:\/\//i.test(full))expanded.set(short,full);
  }
  const source=String(text||'');
  const pattern=/https?:\/\/[^\s<>"'）】]+/ig;
  let from=0;
  for(const match of source.matchAll(pattern)){
    const index=match.index,raw=match[0].replace(/[.,!?、。]+$/,'');
    if(index>from)node.append(document.createTextNode(source.slice(from,index)));
    const link=document.createElement('a');link.href=expanded.get(raw)||raw;
    link.target='_blank';link.rel='noopener noreferrer';link.textContent=raw;
    node.append(link);from=index+raw.length;
  }
  if(from<source.length)node.append(document.createTextNode(source.slice(from)));
}

function xCardPreviewCandidates(tweet) {
  const card=tweet?.card;
  if(!card||typeof card!=='object')return [];
  const roots=[card.binding_values,card.bindingValues,card.legacy?.binding_values,
    card.legacy?.bindingValues,card];
  const keys=['photo_image_full_size_original','photo_image_original',
    'thumbnail_image_original','summary_photo_image_original','player_image',
    'thumbnail_image','summary_photo_image','card_image','image','thumbnail',
    'photo_image_full_size'];
  const found=[];
  const collect=value=>{
    if(!value)return;
    const candidates=[typeof value==='string'?value:'',value?.url,value?.image_value?.url,
      value?.imageValue?.url,value?.media_url_https,value?.image?.url,
      value?.value?.image_value?.url,value?.value?.imageValue?.url,value?.value?.url];
    for(const candidate of candidates){
      if(typeof candidate==='string'&&/^https?:\/\//i.test(candidate)&&!found.includes(candidate))
        found.push(candidate);
    }
  };
  for(const bindings of roots){
    if(!bindings)continue;
    if(Array.isArray(bindings)){
      for(const binding of bindings){
        const key=String(binding?.key||binding?.name||'');
        if(keys.some(k=>key===k||key.startsWith(k+'_')))collect(binding.value||binding);
      }
    }else{
      for(const key of keys)collect(bindings[key]);
    }
  }
  return found;
}

async function restoreXSourceImages(card,blocks,required,warnings,pendingPictures) {
  // Count a required photo only if its replacement in this reply reaches
  // the normal decoding loop. A different image cannot satisfy this check.
  const hasMedia=!!card.querySelector('img,video,.prepared-video');
  const files=new Map([...card.querySelectorAll(':scope > img')].map(img=>[img.getAttribute('src'),img]));
  const seen=new Map();
  const transfer=(original,replacement)=>{
    if(replacement&&pendingPictures?.delete(original)){
      replacement.dataset.requiredMedia='1';
      pendingPictures.add(replacement);
    }
  };
  for(const block of blocks){
    if(!block?.querySelectorAll)continue;
    for(const original of block.querySelectorAll('img')){
      if(hasMedia&&!pendingPictures?.has(original))continue;
      const raw=original.getAttribute('data-original')||original.getAttribute('data-src')||
        original.getAttribute('data-lazy-src')||original.getAttribute('src')||'';
      if(!raw)continue;
      let source='';
      try{source=new URL(raw,location.href).href;}catch{}
      if(!/^https?:\/\//i.test(source)&&!/^\/prepared\/assets\//.test(raw))continue;
      const label=String(original.className||'')+' '+String(original.alt||'')+' '+source;
      if(/(?:avatar|profile.image|profile.images|emoji|icon|logo)/i.test(label))continue;
      const w=Number(original.getAttribute('width')||0),h=Number(original.getAttribute('height')||0);
      if(w&&h&&w<=72&&h<=72)continue;
      const key=readerFailedPhotoURL(raw)||source||raw;
      if(seen.has(key)){transfer(original,seen.get(key));continue;}
      if(seen.size>=4)continue;
      seen.set(key,null);
      try{
        const file=await prepareAsset(raw);
        let img=files.get(file);
        if(!img){
          img=document.createElement('img');img.src=file;
          img.alt=original.alt||'X投稿画像';if(required)img.dataset.requiredMedia='1';
          const tail=card.querySelector(':scope > .x-static-card,:scope > .x-static-link');
          card.insertBefore(img,tail);
          files.set(file,img);
        }
        seen.set(key,img);
        transfer(original,img);
      }catch(error){
        warnings.push({media_type:'x-image',failed_url:key,required_reply:required,
          reason:String(error?.message||error),completed:false});
        const link=document.createElement('a');link.className='prepared-image-fallback';
        link.href=key;link.target='_blank';link.rel='noopener noreferrer';
        link.textContent='X画像を開く';card.append(link);
      }
    }
  }
}

// Retain only the publisher's visible quotation, never its HTML or script.
// The last direct permalink identifies this post. A citation in the text
// can instead point at an unrelated post, including in a different reply.
function retainPublishedQuote(card,source,id){
  if(!source.matches('blockquote') || source.querySelector('blockquote,iframe,form,script,style,video'))return false;
  const paragraph=source.querySelector(':scope > p'),stamp=source.lastElementChild;
  if(!paragraph || !stamp?.matches('a[href]') || xStatusId(stamp.href)!==id ||
     [...source.children].some(n=>n!==paragraph&&n!==stamp&&!n.matches('br,img')))return false;
  const msg=card.querySelector(':scope > p');
  if(!msg || !cleanText(paragraph.textContent))return false;
  const fallback=card.classList.contains('x-static-fallback');
  if(!fallback && card.dataset.xSource!=='oembed')return false;
  // Preserve a longer, authoritative response. Only restore local markup
  // over an oEmbed when all non-whitespace characters agree.
  if(!fallback && msg.textContent.replace(/\s/g,'')!==paragraph.textContent.replace(/\s/g,''))return false;
  const text=document.createDocumentFragment();
  function copy(from,to,depth){
    for(const node of from.childNodes){
      if(node.nodeType===3){to.append(node.data);continue}
      if(node.nodeType!==1||node.matches('script,style,template,noscript,svg,object,embed,iframe,button,[hidden],[inert],[aria-hidden="true" i]'))continue;
      if(node.tagName==='BR'){to.append('\n');continue}
      if(depth>20){to.append(node.textContent);continue}
      let wrap=null;
      if(node.matches('em,strong,b,i,s,del,code'))wrap=document.createElement(node.localName);
      if(node.matches('a[href]')&&!/\bsponsored\b/i.test(node.rel)){
        try{
          const u=new URL(node.getAttribute('href'));
          if(/^https?:$/.test(u.protocol)&&!u.username&&!u.password&&!u.port&&
             !isAffiliateAdUrl(u.href,u.href)&&!/[?&](?:(?:af_id|affiliate_id)=|scid=af_)/i.test(u.search)){
            wrap=document.createElement('a');wrap.href=u.href;
            wrap.target='_blank';wrap.rel='noopener noreferrer';
          }
        }catch{}
      }
      copy(node,wrap||to,depth+1);
      if(wrap&&wrap.textContent)to.append(wrap);
    }
  }
  copy(paragraph,text,0);
  if(!cleanText(text.textContent))return false;
  const byline=cleanText([...source.childNodes].filter(n=>n.nodeType===3).map(n=>n.data).join(' '));
  const date=cleanText(stamp.textContent);
  msg.replaceChildren(text);msg.className='x-static-text';
  if(fallback){
    card.dataset.xSource='publisher';
    const meta=document.createElement('span');meta.className='x-static-meta';
    meta.textContent=[byline,date].filter(Boolean).join(' ');
    if(meta.textContent)msg.append(meta);
    const note=document.createElement('small');
    note.textContent='Xの追加情報を取得できませんでした';
    card.insertBefore(note,card.lastElementChild);
  }else if(date){
    const meta=card.querySelector(':scope > .x-static-meta');
    if(meta)meta.append(' · '+date);
    else{
      const el=document.createElement('div');
      el.className='x-static-meta';el.textContent=date;msg.before(el);
    }
  }
  return true;
}

async function prepareXPosts(root, warnings=[],pendingPictures) {
  joinDetachedReaderQuotes(root);
  const targets=new Map();
  const fallbackBudget={remaining:2};
  let refusedStatus=0;
  for (const el of root.querySelectorAll('iframe[src],a[href],.x-static-card[data-x-static-url],[data-x-embed-preserve="1"]')) {
    const block=el.closest('.x-static-card,[data-x-embed-preserve="1"],.x-official-embed-wrap')||el;
    // A native quote includes its own links. Resolve the quote once by its
    // owner, without converting a referenced status into the whole quote.
    if(el!==block && block.matches('blockquote,.x-static-card'))continue;
    const raw=el.dataset.xStaticUrl || el.getAttribute('href') || xStatusUrlFromElement(el);
    const id=xStatusId(raw);
    if(!id)continue;
    const required=block.dataset?.requiredMedia==='1' || !!block.closest?.('[data-required-reply="1"]') || el.dataset?.requiredMedia==='1';
    if (!targets.has(id)) targets.set(id, {blocks:new Set(),required:false});
    const record=targets.get(id);
    record.blocks.add(block);
    if(!record.url)record.url=xCanonicalPost(raw);
    if(required)targets.get(id).required=true;
  }
  async function makeCard(tweet, depth=0, required=false) {
    if (!tweet?.id_str || typeof tweet.text!=='string') throw new Error('X投稿を完全に取得できません');
    const card=document.createElement('div');card.className='x-static-card';card.dataset.xStaticUrl=`https://x.com/i/status/${tweet.id_str}`; if(required)card.dataset.requiredMedia='1';
    const author=document.createElement('strong');author.className='x-static-author';author.textContent=tweet.user?.name || '';
    const meta=document.createElement('div');meta.className='x-static-meta';
    const handle=tweet.user?.screen_name ? '@'+tweet.user.screen_name : '';
    let date=''; try { if(tweet.created_at) date=new Intl.DateTimeFormat('ja-JP',{year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(tweet.created_at)); } catch {}
    meta.textContent=[handle,date].filter(Boolean).join(' · ');
    const body=document.createElement('p');body.className='x-static-text';fillXTextLinks(body,tweet.text,tweet);
    card.append(author);if(meta.textContent)card.append(meta);card.append(body);
    const details=(Array.isArray(tweet.mediaDetails)&&tweet.mediaDetails.length)?tweet.mediaDetails:
      ((tweet.extended_entities?.media?.length && tweet.extended_entities.media)||
       (tweet.entities?.media?.length && tweet.entities.media)||[]);
    for (const media of details) {
      if (media.type==='photo') {
        try { const img=document.createElement('img');img.src=await prepareAsset(media.media_url_https);if(required)img.dataset.requiredMedia='1';card.append(img); }
        catch (error) {
          warnings.push({media_type:'x-image',failed_url:media.media_url_https||card.dataset.xStaticUrl,
            required_reply:required,reason:String(error?.message||error),completed:false});
          const miss=document.createElement('a');miss.className='prepared-image-fallback';
          miss.href=media.media_url_https||card.dataset.xStaticUrl;miss.target='_blank';miss.rel='noopener noreferrer';
          miss.textContent='X画像を取得できません（元投稿を開く）';card.append(miss);
        }
      } else if (media.type==='video' || media.type==='animated_gif') {
        const variants=media.video_info?.variants || tweet.video?.variants || [];
        const variant=variants.filter(v=> /mp4/i.test(v.content_type || v.type || v.src || v.url || '')).sort((a,b)=>(b.bitrate||0)-(a.bitrate||0))[0];
        const video=document.createElement('video');video.controls=true;video.setAttribute('playsinline','');if(required)video.dataset.requiredMedia='1';
        video.dataset.videoSource=variant?.url || variant?.src || '';
        video.dataset.tweetId=tweet.id_str;
        video.dataset.mediaId=String(media.id_str || media.id || '');
        if (media.media_url_https) video.dataset.videoPoster=media.media_url_https;
        card.append(video);
      } else throw new Error('未対応のXメディアが含まれています');
    }
    if (!details.length) {
      for (const photo of tweet.photos || []) {
        try {const img=document.createElement('img');img.src=await prepareAsset(photo.url);if(required)img.dataset.requiredMedia='1';card.append(img);}
        catch(error) {
          warnings.push({media_type:'x-image',failed_url:photo.url||card.dataset.xStaticUrl,
            required_reply:required,reason:String(error?.message||error),completed:false});
          const miss=document.createElement('a');miss.className='prepared-image-fallback';
          miss.href=photo.url||card.dataset.xStaticUrl;miss.target='_blank';miss.rel='noopener noreferrer';
          miss.textContent='X画像を取得できません（元投稿を開く）';card.append(miss);
        }
      }
      if (tweet.video) {
        const video=document.createElement('video');video.dataset.tweetId=tweet.id_str;
        const fallbackVariant=(tweet.video.variants||[]).find(v=>/mp4/i.test(v.type||v.content_type||v.src||v.url||''));
        video.dataset.videoSource=fallbackVariant?.url || fallbackVariant?.src || '';
        video.dataset.videoPoster=tweet.video.poster || '';card.append(video);
      }
    }
    // Link-preview cards (such as Yahoo News shortlinks) carry pictures
    // separately from mediaDetails/photos. Save them to the offline archive.
    if(!card.querySelector('img,video')){
      for(const preview of xCardPreviewCandidates(tweet).slice(0,2)){
        try{
          const img=document.createElement('img');img.src=await prepareAsset(preview);
          img.alt='リンク先の記事画像';if(required)img.dataset.requiredMedia='1';
          card.append(img);break;
        }catch(error){
          warnings.push({media_type:'x-card-image',failed_url:preview,required_reply:required,
            reason:String(error?.message||error),completed:false});
        }
      }
    }
    if (tweet.quoted_tweet) {
      if (depth>=3) throw new Error('X引用の深さを超えました');
      try { card.append(await makeCard(tweet.quoted_tweet,depth+1,false)); } catch { const q=document.createElement('p');q.className='x-static-fallback';q.textContent='引用X投稿の追加情報を取得できませんでした';card.append(q); }
    }
    const link=document.createElement('a');link.className='x-static-link';link.href=card.dataset.xStaticUrl;link.textContent='Xで見る';card.append(link);
    return card;
  }
  for (const [id,target] of targets) {
    const blocks=target.blocks;
    const required=!!target.required;
    let card=null;
    try {
      if(refusedStatus)throw new Error('X投稿の取得を保留 ('+refusedStatus+')');
      const token=((Number(id)/1e15)*Math.PI).toString(36).replace(/(0+|\.)/g,'');
      const res=await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=ja&token=${token}`);
      if(!res.ok){
        const status=await xResponseStatus(res);
        if([401,403,407,429,451].includes(status))refusedStatus=status;
        const canRead=required&&[404,410,500,502,503,504].includes(status);
        const post=canRead&&await fetchXPostOEmbed(target.url,fallbackBudget);
        if(!post)throw new Error('X投稿の取得失敗 ('+(status||'不明')+')');
        card=await makeCard({id_str:id,text:post.text,user:{name:post.author,screen_name:post.handle}},0,required);
        card.dataset.xSource='oembed';
        if(post.mediaHint){
          warnings.push({media_type:'x',failed_url:post.url,required_reply:required,
            reason:'Xの本文のみ取得。リンク先の画像・動画は未確認',completed:false});
        }
      }else{
        const tweet=await res.json();
        if(String(tweet?.id_str||'')!==id)throw new Error('X投稿の参照先が一致しません');
        card=await makeCard(tweet,0,required);
      }
    } catch (e) {
      const articleText=cleanText(root.textContent||'').length;
      const otherMedia=root.querySelectorAll('img,video,iframe,blockquote,.x-static-card,.instagram-static-card').length;
      if(required && articleText<60 && otherMedia<=1){
        // Preserve a short but real publisher quote for diagnosis/repair.
        // A URL on its own is still insufficient. Keep the incomplete flag.
        const quoted=[...blocks].some(el=>{
          if(!el.matches('blockquote')||xStatusId(el.querySelector(':scope > a:last-child')?.href)!==id)return false;
          const body=el.querySelector(':scope > p');
          if(!body||body.closest('[hidden],[aria-hidden="true" i]'))return false;
          const text=cleanText(body.textContent).replace(/(?:https?:\/\/|pic\.twitter\.com\/)\S+/ig,'');
          return /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(text);
        });
        if(!quoted)throw new Error('レス1のX投稿を取得できません: '+id);
      }
      warnings.push({media_type:'x',failed_url:`https://x.com/i/status/${id}`,required_reply:required,
        reason:String(e?.message||e),completed:false});
      // A temporarily unavailable X post must not block publication when useful body/other media remains.
      card=document.createElement('div');card.className='x-static-card x-static-fallback';card.dataset.xStaticUrl=`https://x.com/i/status/${id}`;
      const msg=document.createElement('p');
      const link=document.createElement('a');link.href=card.dataset.xStaticUrl;link.target='_blank';link.rel='noopener noreferrer';link.textContent='Xで見る';
      card.append(msg,link);
    }
    // Resolve a status only once. Its quoted text and embedded images belong
    // to the quoting reply, including when the remote endpoint is unavailable.
    const groups=new Map();
    for(const el of blocks){
      if(!el.isConnected)continue;
      const owner=readerMediaOwner(el);
      if(!groups.has(owner))groups.set(owner,[]);
      groups.get(owner).push(el);
    }
    const prototype=card;
    for(const existing of groups.values()){
      const card=groups.size===1?prototype:prototype.cloneNode(true);
      const required=groups.size===1 ? !!target.required :
        existing.some(el=>el.dataset?.requiredMedia==='1'||el.closest('[data-required-reply="1"]'));
      if(!required&&target.required){
        delete card.dataset.requiredMedia;
        for(const media of card.querySelectorAll('[data-required-media]'))delete media.dataset.requiredMedia;
      }
      // A bare permalink or an iframe often precedes the real quotation.
      // Choose within this reply and leave the card at the quoted text.
      const primary=existing.find(n=>n.matches('blockquote')&&n.querySelector('p')?.textContent.trim())||
        existing.find(n=>n.matches('blockquote')&&n.textContent.trim())||existing[0];
      if(!retainPublishedQuote(card,primary,id)&&card.classList.contains('x-static-fallback')){
        const source=primary.cloneNode(true);
        for(const line of source.querySelectorAll('br'))line.replaceWith('\n');
        for(const line of source.querySelectorAll('p'))line.after('\n');
        const preserved=cleanText(source.textContent||'');
        const msg=card.querySelector('p');
        msg.className='x-static-text';
        msg.textContent=preserved||'X投稿を取得できませんでした';
        if(preserved){
          const info=document.createElement('small');
          info.textContent='Xの追加情報を取得できませんでした';msg.after(info);
        }
      }
      await restoreXSourceImages(card,existing,required,warnings,pendingPictures);
      primary.replaceWith(card);
      for(const extra of existing)if(extra!==primary)extra.remove();
    }
  }
}
function cleanupXEmbedDuplicates(root) {
  const idOf=el=>xStatusId(el?.dataset?.xStaticUrl||xStatusUrlFromElement(el));
  const keepById=new Map(),scoped=readerMediaKeys();
  for (const card of [...root.querySelectorAll('.x-static-card[data-x-static-url]')]) {
    const id=idOf(card); if(!id)continue;
    const key=scoped(card,id);if(!keepById.has(key)) keepById.set(key,card); else card.remove();
  }
  for (const el of [...root.querySelectorAll('blockquote[data-x-embed-preserve="1"],[data-x-embed-preserve="1"]')]) {
    if(!el.isConnected || el.classList?.contains('x-static-card'))continue;
    const id=idOf(el); if(!id)continue;
    const keep=keepById.get(scoped(el,id));
    if(keep){
      if(el.contains(keep)) el.replaceWith(keep); else el.remove();
    }
  }
  for (const f of [...root.querySelectorAll('iframe[src]')]) {
    if(isXEmbedIframe(f)){
      const wrap=f.closest('.x-official-embed-wrap,[data-x-embed-preserve="1"]')||f;
      const id=idOf(f); const keep=id?keepById.get(scoped(f,id)):null;
      if(keep && wrap.contains?.(keep)) wrap.replaceWith(keep); else wrap.remove();
    }
  }
}
function removeFloatingDuplicates(root) {
  const mediaKey = el => {
    const img=el.matches?.('img') ? el : el.querySelector?.('img');
    if (!img) return '';
    return String(img.getAttribute('src') || img.getAttribute('data-src') || img.getAttribute('data-original') || '').trim();
  };
  for (const el of [...root.querySelectorAll('*')]) {
    if(el.closest?.('[data-required-reply="1"]')) continue;
    const inlinePos=String(el.style?.position || '').toLowerCase();
    let pos=inlinePos;
    try { if (!pos) pos=String(getComputedStyle(el).position || '').toLowerCase(); } catch {}
    if (pos!=='fixed' && pos!=='sticky') continue;
    const key=mediaKey(el);
    if (key) {
      const dup=[...root.querySelectorAll('img')].some(img=>!el.contains(img) && String(img.getAttribute('src') || img.getAttribute('data-src') || img.getAttribute('data-original') || '').trim()===key);
      if (dup) { el.remove(); continue; }
    }
    el.style.position='static';
    for (const k of ['top','right','bottom','left','zIndex','transform']) el.style[k]='';
  }
}


function stripArticleFooterJunk(root){
  const clean=s=>String(s||'').replace(/\s+/g,' ').trim();
  const mediaSel='img,video,audio,iframe,.youtube-inline-card,.prepared-video,.x-static-card,.instagram-static-card,[data-instagram-post-url]';
  const exact=/^(?:人気記事画像RSS|最新記事[（(]外部[）)]|お勧め記事[（(]外部[）)]|おすすめ記事[（(]外部[）)]|人気記事リストRSS|人気サイトヘッドライン|楽天市場|逆アクセスランキング|Amazon人気アイテム|最新コメント|カテゴリー|アーカイブ|リンク|About|Comment\s*[（(]\s*\d+\s*[）)]|コメント\s*[（(]\s*\d+\s*[）)])$/i;
  const disclosure=/(?:Amazonアソシエイト|楽天アフィリエイト|その他ASP|プロモーションを含みます|当ブログについて|広告を掲載|アフィリエイト・プログラム)/i;
  for(const el of [...root.querySelectorAll('footer,aside,nav,div,p,li,span,a')]){
    if(!el.isConnected)continue; if(el.closest?.('.site-feedback-section')||el.matches?.('.site-feedback-section')||el.querySelector?.('.site-feedback-section'))continue; if(el.closest?.('[data-required-reply="1"],[data-gossip-reply-unit="1"]')||el.matches?.('[data-required-reply="1"],[data-gossip-reply-unit="1"]')||el.querySelector?.('[data-required-reply="1"],[data-gossip-reply-unit="1"]'))continue; const t=clean(el.textContent); if(!t||t.length>1200)continue;
    const media=el.querySelectorAll(mediaSel).length;
    if((exact.test(t)||disclosure.test(t))&&media===0){
      const wrap=el.closest('footer,aside,section,ul,ol')||el;
      if(clean(wrap.textContent).length<1800 && !wrap.querySelector(mediaSel)) wrap.remove(); else el.remove();
    }
  }
  // Date/category/comment metadata-only lists near the tail.
  for(const list of [...root.querySelectorAll('ul,ol')]){
    if(!list.isConnected || list.closest?.('[data-required-reply="1"]') || list.querySelector?.('[data-required-reply="1"]') || list.querySelector(mediaSel))continue;
    const vals=[...list.querySelectorAll(':scope > li')].map(li=>clean(li.textContent)).filter(Boolean);
    if(!vals.length||vals.length>5)continue;
    const hasDate=vals.some(t=>/(?:20\d{2}年\d{1,2}月\d{1,2}日|20\d{2}[.\/-]\d{1,2}[.\/-]\d{1,2})/.test(t));
    const hasCount=vals.some(t=>/^(?:0|\d+\s*(?:コメ|コメント)|Comment\s*[（(]?\d+[）)]?)$/i.test(t));
    if(hasDate&&hasCount)list.remove();
  }
  // Compact blocks made almost entirely of site navigation/RSS links.
  for(const box of [...root.querySelectorAll('div,section,p')].reverse()){
    if(!box.isConnected||box.closest?.('[data-required-reply="1"]')||box.querySelector?.('[data-required-reply="1"]')||box.querySelector(mediaSel))continue;
    const t=clean(box.textContent); if(!t||t.length>700)continue;
    const links=[...box.querySelectorAll('a[href]')]; if(links.length<2)continue;
    const noise=links.filter(a=>/(?:RSS|人気記事|最新記事|おすすめ|お勧め|ランキング|楽天市場|Amazon|アーカイブ|カテゴリー|About|Comment)/i.test(clean(a.textContent))).length;
    if(noise>=2 && noise>=Math.ceil(links.length*0.6)) box.remove();
  }
}

function stripNonArticleChromeBeforePrepare(root,base=''){
  const clean=s=>String(s||'').replace(/\s+/g,' ').trim();
  const mediaSel='img,video,audio,iframe,.x-static-card,.instagram-static-card,[data-instagram-post-url]';
  const {affiliate}=articleParts;
  const early=[...root.querySelectorAll('nav,div,p,ul,ol,li,span')].slice(0,120);
  for(const el of early){
    if(el.closest('[data-reader-post],[data-reader-head]')||el.querySelector('[data-reader-post]'))continue;
    if(!el.isConnected)continue; if(el.matches?.('[data-required-reply="1"],[data-gossip-reply-unit="1"],[data-instagram-preserve="1"],[data-instagram-post-url],.instagram-static-card,.site-feedback-section,.site-feedback-card')||el.closest?.('[data-required-reply="1"],[data-gossip-reply-unit="1"],.site-feedback-section')||el.querySelector?.('[data-required-reply="1"],[data-gossip-reply-unit="1"],[data-required-media="1"],[data-instagram-preserve="1"],[data-instagram-post-url],.instagram-static-card,.site-feedback-section,.site-feedback-card'))continue; const t=clean(el.textContent); if(!t||t.length>420)continue;
    if(/^\d+\s*(?:コメ|コメント)$/.test(t)&&!el.querySelector(mediaSel)){el.remove();continue;}
    if(/^(?:Date|Category)\s*[:：]?/i.test(t)&&t.length<100&&!el.querySelector(mediaSel)){el.remove();continue;}
    const as=el.querySelectorAll(':scope > a[href],:scope > span > a[href]');
    if(as.length>=2&&/(?:>|›|»|＞)/.test(t)&&!el.querySelector(mediaSel)){el.remove();continue;}
    if(/^(?:スポンサーリンク|スポンサードリンク|広告|PR)$/i.test(t)){
      articleParts.removeLabel(root,el);
    }
  }
  for(const a of [...root.querySelectorAll('a[href]')]){
    if(affiliate.test(a.href||''))articleParts.remove(root,a);
  }
  for(const img of [...root.querySelectorAll('img')]){
    if(img.dataset.requiredMedia==='1'||img.closest?.('[data-gossip-reply-unit="1"],.site-feedback-section'))continue;
    const a=img.closest('a[href]'),wrap=img.closest('figure,p,li,td,div')||img;
    const key=articlePhotoEvidence(img,`${img.getAttribute('src')||''} ${img.getAttribute('data-src')||''} ${img.getAttribute('data-original')||''} ${img.alt||''} ${img.title||''} ${a?.getAttribute('href')||''} ${wrap.id||''} ${wrap.className||''}`,base);
    const adKeyword=/(?:スポンサー|広告|Amazon|楽天|banner|promo|sponsor)/i.test(key);
    // PR must be a token, not the letters inside an ordinary word such as April/april.jpg.
    const prToken=/(?:^|[^A-Za-z0-9])PR(?:[^A-Za-z0-9]|$)/i.test(key);
    if(!affiliate.test(key)&&!adKeyword&&!prToken)continue;
    if(threadHeaderCount(wrap)>0)continue;
    articleParts.remove(root,img);
  }
}

// Legacy readers honor <font color=black> even on their dark surface.
// Inherit the device theme only for plain text on transparent reply panels.
function inheritQualityReplyInk(root,url){
  if(!isNews4vipQualityUrl(url))return;
  for(const font of root.querySelectorAll('font[color]')){
    if(!/^(black|#000|#000000)$/i.test(font.getAttribute('color').trim()))continue;
    if(font.closest('a,table,pre,code,button,[bgcolor],[style*="background" i],.x-static-card,.instagram-static-card'))continue;
    if(font.querySelector('[bgcolor],[style*="background" i]'))continue;
    font.removeAttribute('color');
  }
}

// Only remove the site's own navigation before the first article. Keep the
// article header itself: it can contain a featured photo or a caption.
function trimAllJungleHeader(root){
  const article=root.querySelector('main > article');
  if(!article||!article.querySelector(':scope > section'))return;
  const info=article.querySelector(':scope > header > p');
  if(info?.querySelector('time[datetime]')&&info.querySelector('a[href*="/archives/category/"]')&&
     info.textContent.trim().endsWith('おーるじゃんる')&&!info.querySelector('img,video,iframe,picture,blockquote')){
    info.remove();
  }
  for(const el of root.querySelectorAll('header a[aria-label="おーるじゃんる トップページ"],a[data-remodal-target="searchbox"],a[data-remodal-target="spnavi"]')){
    if(el.closest('article')||!(el.compareDocumentPosition(article)&Node.DOCUMENT_POSITION_FOLLOWING))continue;
    const name=el.dataset.remodalTarget;
    if(name ? el.textContent.trim()!==(name==='searchbox'?'検索':'メニュー') :
       !el.querySelector('img[alt="おーるじゃんる"]'))continue;
    let parent=el.parentElement;
    el.remove();
    while(parent&&parent!==root&&!parent.children.length&&!parent.textContent.trim()){
      const next=parent.parentElement;parent.remove();parent=next;
    }
  }
}

// Seal the exact serialization that was verified above, before it leaves
// the loopback worker. Archived snapshots and non-worker WebViews stay v1.
async function verifiedMarkup(root,quality){
  const html=readerMediaMarkup(root.innerHTML);
  if(location.hostname==='127.0.0.1'&&new URLSearchParams(location.search).get('worker')==='1'){
    const bytes=new TextEncoder().encode(html);
    const digest=await crypto.subtle.digest('SHA-256',bytes);
    quality.version=2;
    quality.markup_sha256=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
  }
  return html;
}

async function prepareVideoPoster(media,base,warnings){
  const raw=media.dataset.videoPoster||media.getAttribute('poster');
  if(!raw)return '';
  let source='';
  try{
    const url=new URL(raw,base);
    if(/^https?:$/.test(url.protocol)&&!url.username&&!url.password)source=url.origin+url.pathname;
    return await prepareAsset(url.href);
  }catch{
    // Keep the playable movie, but persist the failed thumbnail separately.
    warnings.push({media_type:'video-poster',failed_url:source,completed:false,
      reason:'動画のサムネイルを取得できませんでした'});
    return '';
  }
}

// A proxied source and its decoded URL represent a single attempt. The
// request map can retry on a later article without retrying every alias now.
function snapshotPictureSources(candidates){
  if(candidates.length<2 && !/youtu/i.test(candidates[0]||''))return candidates;
  const seen=new Set();
  return candidates.filter(raw=>{
    const key=readerFailedPhotoURL(raw)||raw;
    // An extensionless image is valid, a watch page is not a picture.
    if(seen.has(key)||(/youtu/i.test(key)&&youtubeVideoId(key)))return false;
    seen.add(key);
    return true;
  });
}
// Livedoor emits two adjacent spans for the same video, the source and
// its default poster. Keep the link and one player. Only the exact CDN
// thumbnail can become the second choice after the high quality poster.
function pairSnapshotYouTubeThumbnails(root,pending){
  for(const card of root.querySelectorAll('.youtube-inline-card[data-youtube-id]')){
    const id=card.dataset.youtubeId;
    const source=card.previousElementSibling;
    if(!source?.matches('a[href]')||youtubeVideoId(source.href)!==id||!card.parentElement?.matches('span'))continue;
    const next=card.parentElement.nextElementSibling;
    if(!next?.matches('span')||next.childElementCount!==1||next.textContent.trim())continue;
    const link=next.firstElementChild;
    if(!link.matches('a[href]')||link.childElementCount!==1||youtubeVideoId(link.href)!==id)continue;
    const image=link.firstElementChild,main=card.querySelector('button.youtube-inline-thumb > img');
    if(!image.matches('img')||!main||image.alt.trim()||image.title.trim()||link.title.trim()||
       link.hasAttribute('aria-label')||image.hasAttribute('aria-label')||image.hasAttribute('srcset'))continue;
    const original=readerFailedPhotoURL(image.getAttribute('src'));
    const match=original.match(/^https:\/\/i\.ytimg\.com\/vi\/([\w-]+)\/default\.jpg$/);
    if(!match||match[1]!==id)continue;
    const primary=readerFailedPhotoURL(main.getAttribute('src'));
    if(!primary||!primary.endsWith('/'+id+'/hqdefault.jpg'))continue;
    if(image.dataset.readerSources){
      let other;
      try{other=JSON.parse(image.dataset.readerSources);}catch{continue;}
      if(!Array.isArray(other)||other.some(src=>![original,primary].includes(readerFailedPhotoURL(src))))continue;
    }
    main.dataset.readerSources=JSON.stringify([primary,original]);
    if(pending.delete(image)){
      main.dataset.requiredMedia='1';
      pending.add(main);
    }
    next.remove();
  }
}

function missingOriginalGif(raw){
  const url=readerFailedPhotoURL(raw);
  return url&&isGifUrl(url)&&!isReaderSpacer(url)?url:'';
}
// A publisher may strip the source JPEG's metadata while mirroring a linked
// photo. Only the linked copy may have extra headers. Keep that richer file,
// including its colour profile, without guessing from dimensions or thumbnails.
function sameSnapshotJPEG(link,mirror){
  const start=b=>b.length>8&&b[0]===255&&b[1]===216&&b[b.length-2]===255&&b[b.length-1]===217;
  if(!start(link)||!start(mirror)||mirror[2]!==255||mirror[3]!==219)return false;
  const offset=link.length-mirror.length;
  if(offset<=0||offset>65536)return false;
  let i=2;
  while(i<offset+2){
    if(link[i]!==255)return false;
    const marker=link[i+1],size=link[i+2]*256+link[i+3],end=i+2+size;
    if(size<2||end>offset+2)return false;
    const prefix=s=>size>=s.length+2&&link.subarray(i+4,i+4+s.length).every((v,j)=>v===s.charCodeAt(j));
    if(marker===224){
      if(size!==16||!prefix('JFIF\0')||link[end-2]||link[end-1])return false;
    }else if(marker===226){
      if(size<148||!prefix('ICC_PROFILE\0')||link[i+16]!==1||link[i+17]!==1)return false;
      const profile=new DataView(link.buffer,link.byteOffset+i+18,size-16);
      if(profile.getUint32(0)!==size-16||profile.getUint32(36)!==0x61637370)return false; // 'acsp'
    }else if(marker!==254)return false; // Do not skip EXIF, orientation or other application data.
    i=end;
  }
  for(let k=2;k<mirror.length;k++)if(mirror[k]!==link[offset+k])return false;
  return true;
}

function adjacentSnapshotPhoto(first,img){
  const owner=readerMediaOwner(first);
  if(!owner||readerMediaOwner(img)!==owner||!img.parentElement?.matches('a[href]'))return false;
  const excluded='figure,blockquote,aside,[hidden],[aria-hidden="true"],.site-feedback-card,.prepared-video,'+
    '.youtube-inline-card,.x-static-card,.instagram-static-card';
  if(first.closest(excluded)||img.closest(excluded)||img.style.display==='none'||img.style.visibility==='hidden')return false;
  // Whitespace and line wrapping are harmless. Stop at prose, a second
  // link, another post, a caption, an embed or a long gap in the tree.
  let node=first;
  for(let steps=0;steps<48;steps++){
    while(!node.nextSibling){
      node=node.parentNode;
      if(!node||node===owner)return false;
    }
    node=node.nextSibling;
    while(node.nodeType===Node.ELEMENT_NODE){
      if(node===img)return true;
      if(node!==img.parentNode&&(!node.matches('div,p,span,br')||
          node.matches('[data-reader-head],[data-reader-post],[id],[role],[aria-label]')))return false;
      if(!node.firstChild)break;
      node=node.firstChild;
    }
    if(node.nodeType===Node.TEXT_NODE&&node.data.trim())return false;
  }
  return false;
}

function snapshotPhotoPairs(){
  let pending=null,remaining=8*1024*1024;
  const redundant=new Set();
  return {
    async accept(img,chosen,next){
      const prev=pending;
      pending=null;
      const blob=chosen.blob;
      if(!blob||blob.type!=='image/jpeg'||blob.size>2*1024*1024||blob.size>=remaining)return;
      if(img.matches('.direct-image-preview')){
        if(next&&img.dataset.sourceHref&&img.alt==='リンク先画像'&&!img.matches('[id],[title],[role],[aria-label],.direct-gif-preview'))
          pending={img,next,blob,path:chosen.local};
        return;
      }
      if(prev?.next!==img||blob.size>=prev.blob.size||prev.blob.size-blob.size>65536||
          blob.size+prev.blob.size>remaining||!adjacentSnapshotPhoto(prev.img,img))return;
      remaining-=blob.size+prev.blob.size;
      try{
        const a=new Uint8Array(await prev.blob.arrayBuffer()),b=new Uint8Array(await blob.arrayBuffer());
        if(!sameSnapshotJPEG(a,b))return;
      }catch{return} // A comparison failure must not remove a photo.
      prev.img.remove();
      redundant.add(chosen.local);
      return prev.path;
    },
    finish(html,thumb){
      for(const path of redundant){
        if(path!==thumb&&!html.includes(path)&&!preparedVideos.some(v=>v.poster===path))preparedAssets.delete(path);
      }
    }
  };
}

async function prepareSnapshot(info) {
  const root=contentEl;
  // Comment cards are never evidence that the article itself is readable.
  if(info.feedbackPages?.some(rows=>rows.length)){
    for(const section of root.querySelectorAll('.site-feedback-section'))section.remove();
  }
  // Count original nodes. A failed download has its own warning, and a
  // newly inserted image cannot stand in for one lost during cleanup.
  const pendingPictures=new Set(root.querySelectorAll('img[data-required-media="1"]'));
  const warnings=[...(info.quoteWarnings||[])];
  for(const el of root.querySelectorAll('[data-media-warning]')){
    warnings.push({media_type:el.dataset.mediaWarning||'media',failed_url:el.dataset.failedUrl||'',reason:'本文整形前のメディア解決失敗',completed:false});
    el.removeAttribute('data-media-warning');el.removeAttribute('data-failed-url');
  }
  stripNonArticleChromeBeforePrepare(root,info.finalUrl||requestedUrl);
  if(mediaHost(info.finalUrl)==='crx7601.com'){
    trimAllJungleHeader(root);
    // Inert related-link templates contain remote thumbnails outside the asset walk.
    for(const t of root.querySelectorAll('template')){
      if(t.content.querySelector('.oj-mobile-recirculation,.oj-sp-c-links'))t.remove();
    }
  }
  stripArticleFooterJunk(root);
  removeFloatingDuplicates(root);
  await prepareInstagramPosts(root,warnings);
  await prepareXPosts(root,warnings,pendingPictures);
  if(warnings.some(w=>w.media_type==='x'&&w.reason==='X投稿の参照先が一致しません')){
    const context=info.newsPostIds?.length?'NEWS4VIPの複数X投稿':info.jinPostIds?.length?'JINの複数X投稿':'X投稿';
    throw new Error('記事品質: '+context+'の参照先が一致しません');
  }
  cleanupXEmbedDuplicates(root);
  deduplicateYouTubeEmbeds(root);
  // Some summary sites embed a direct Imgur/image URL in an iframe. It is an image, not an active frame.
  for (const frame of [...root.querySelectorAll('iframe[src]')]) {
    const raw=frame.getAttribute('src')||'';
    let abs=''; try { abs=new URL(raw,location.href).href; } catch {}
    if (/\.(?:jpe?g|png|gif|webp|avif)(?:$|[?#])/i.test(abs)) {
      const img=document.createElement('img');img.src=abs;img.alt=frame.getAttribute('title')||'埋め込み画像';
      img.loading='lazy';img.decoding='async';frame.replaceWith(img);
    }
  }
  // No X/Twitter iframe is allowed in a completed snapshot. Official embeds are already converted
  // to static cards above; any leftover X frame is a broken/blocked duplicate.
  for (const frame of [...root.querySelectorAll('iframe[src]')]) {
    const raw=frame.getAttribute('src')||'';
    if (/(?:https?:\/\/)?(?:www\.)?(?:x|twitter)\.com\/|platform\.(?:x|twitter)\.com/i.test(raw)) frame.remove();
  }
  for (const frame of [...root.querySelectorAll('iframe')]) {
    const id=youtubeVideoId(frame.getAttribute('src'));
    if(id){frame.replaceWith(preparedYouTubeCard(id));continue;}
    // A non-YouTube embed must never make a complete article disappear.
    // Preserve its real HTTPS/HTTP source as a clickable fallback; don't save iframe scripts.
    let source='';
    try {
      const rawSrc=String(frame.getAttribute('src')||'').trim();
      if(rawSrc) {
        let parsed=new URL(rawSrc,info.finalUrl||location.href);
        if(parsed.pathname==='/api/proxy' && parsed.origin===location.origin) {
          const original=parsed.searchParams.get('url')||'';
          parsed=original?new URL(original):parsed;
        }
        if(['http:','https:'].includes(parsed.protocol) &&
           !/(?:^|\.)(?:doubleclick\.net|googlesyndication\.com|adservice\.google\.com)$/.test(parsed.hostname))
          source=parsed.href;
      }
    } catch {}
    if(source) {
      const card=document.createElement('div');card.className='embedded-video-source';
      const link=document.createElement('a');link.href=source;
      link.target='_blank';link.rel='noopener noreferrer';
      link.textContent='埋め込み動画・外部メディアを開く';card.append(link);
      frame.replaceWith(card);
    }else {
      frame.remove();
      warnings.push({media_type:'embed',failed_url:'',reason:'URL不明の埋め込みを除外しました',completed:false});
    }
  }
  expandYouTubeLinks(root);
  pairSnapshotYouTubeThumbnails(root,pendingPictures);
  const wantedVideos=repairPreparedVideoLinks(root);
  removeDuplicateVideoMedia(root);
  deduplicatePreparedVideos(root);
  // Resolve actual media once, before publication, keeping every nonduplicate image.
  // Old Livedoor/2ch themes often put the real GIF in href/data-original/srcset while src is only
  // a placeholder. Try all known media candidates and keep the first decodable one.
  const photos=snapshotPhotoPairs();
  const snapshotImages=[...root.querySelectorAll('img')];
  for (const [index,img] of snapshotImages.entries()) {
    // Overlap only the next deferred download with this one. prepareAsset
    // shares pending requests. Decode, fallback and publication stay ordered.
    const next=snapshotImages[index+1];
    if (isGossip1Url(info.finalUrl||requestedUrl) &&
        img.matches('.direct-image-preview[data-src]') &&
        next?.matches('.direct-image-preview[data-src]') &&
        /^https?:\/\/i\.imgur\.com\//i.test(next.dataset.src)) {
      prepareAsset(next.dataset.src).catch(()=>{});
    }
    pendingPictures.delete(img);
    const candidates = typeof animationCandidates === 'function' ? animationCandidates(img) : [
      img.dataset.hoverGifSrc, linkedGifUrl(img), img.getAttribute('data-src'),
      img.getAttribute('data-original'), img.getAttribute('data-lazy-src'), img.getAttribute('src')
    ].filter(Boolean);
    let chosen = null;
    let lastError = null;
    let requestedGif = '';

    // v0.1.181: HeartLog uses a static JPG thumbnail inside <a href="...gif">.
    // Do not depend on generic animation probing here. The wrapping .gif URL is the
    // actual media by site design, and the current <img src> is the intended poster.
    // Persist both explicitly so completed snapshots always carry data-prepared-gif.
    try {
      const host = new URL(info.finalUrl || requestedUrl || location.href).hostname.toLowerCase().replace(/^www\./,'');
      const linked = (host === 'blog.livedoor.jp' && /\/love120331\//.test(new URL(info.finalUrl || requestedUrl || location.href).pathname))
        ? (typeof linkedGifUrl === 'function' ? linkedGifUrl(img) : '') : '';
      if (linked) {
        requestedGif = linked;
        const animated = await prepareAsset(linked);
        const rawPoster = img.getAttribute('src') || img.getAttribute('data-src') || img.getAttribute('data-original') || '';
        let poster = '';
        if (rawPoster && rawPoster !== linked) {
          try { poster = await prepareAsset(rawPoster); } catch {}
        }
        if (!poster) {
          const response = await fetch(animated);
          if (!response.ok) throw new Error('保存GIFが見つかりません');
          const blob = await response.blob();
          poster = await prepareBlob(await firstFrameBlob(blob));
        }
        chosen = {local:animated, poster, animated, animatedImage:true};
      }
    } catch (e) {
      lastError = e;
      chosen = null;
    }
    for (const raw of (chosen ? [] : snapshotPictureSources(candidates).slice(0, 10))) {
      try {
        const local=await prepareAsset(raw);
        const response=await fetch(local);
        if (!response.ok) throw new Error('保存画像が見つかりません');
        const blob=await response.blob();
        if (!blob.type.startsWith('image/')) throw new Error('画像ではない応答です');
        if (await isAnimatedImageBlob(blob)) {
          const poster=await prepareBlob(await firstFrameBlob(blob));
          const looped=await forceGifInfiniteLoop(blob);
          const animated=looped===blob ? local : await prepareBlob(looped);
          chosen={local,poster,animated,animatedImage:true};
        } else {
          const probe=new Image();probe.src=local;await probe.decode();
          if (!probe.naturalWidth) throw new Error('画像デコード失敗');
          chosen={local,animatedImage:false,blob};
        }
        break;
      } catch (e) {
        lastError=e;
        if(!requestedGif)requestedGif=missingOriginalGif(raw);
      }
    }
    if(requestedGif && !chosen?.animatedImage){
      warnings.push({media_type:'gif',failed_url:requestedGif,required_reply:true,
        reason:'元のGIFを取得できません。静止画だけでは未完了です',completed:false});
    }else if(chosen && lastError && img.dataset.readerSources){
      warnings.push({media_type:'image-alternate',failed_url:candidates[0]||'',
        reason:'第一候補の画像を取得できないため別の解像度を使用',completed:true});
    }
    if (!chosen) {
      const required=img.dataset.requiredMedia==='1';
      const raw=candidates.map(readerFailedPhotoURL).find(Boolean)||readerFailedPhotoURL(img.getAttribute('src'));
      const textLen=cleanText(root.textContent||'').length;
      const otherMedia=[...root.querySelectorAll('img,video,iframe,blockquote,.x-static-card,.instagram-static-card')].filter(x=>x!==img).length;
      const firstReplyMedia=required && !!img.closest?.('[data-required-reply="1"]');
      if(firstReplyMedia && !raw) throw new Error('レス1の画像URLを取得できません');
      if(required && textLen<60 && otherMedia===0){
        throw new Error('重要画像を取得できません'+(raw?': '+raw:''));
      }
      warnings.push({media_type:'image',failed_url:raw,required_reply:firstReplyMedia,
        reason:String(lastError?.message||lastError||'取得失敗'),completed:false});
      const movieButton=img.closest('.youtube-inline-thumb');
      if(movieButton){
        img.replaceWith(readerPosterUnavailable(movieButton));
        continue;
      }
      const linked=img.closest('a[href]');
      const fallback=document.createElement(raw&&!linked?'a':'span');
      fallback.className='prepared-image-fallback';
      if(raw&&!linked){fallback.href=raw;fallback.target='_blank';fallback.rel='noopener noreferrer';}
      const alt=String(img.getAttribute('alt')||'').trim();
      fallback.textContent=alt ? '画像を取得できません: '+alt :
        (raw&&!linked?'画像を取得できません（元画像を開く）':'画像を取得できません');
      img.replaceWith(fallback);
      continue;
    }
    if (chosen.animatedImage) {
      img.dataset.preparedGif=chosen.animated;img.dataset.preparedPoster=chosen.poster;
      img.src=chosen.poster;img.dataset.gifClickMode='1';
    } else {
      img.src=await photos.accept(img,chosen,next)||chosen.local;
    }
    for (const name of [...img.attributes].map(a=>a.name)) {
      if (name.startsWith('data-') && !['data-prepared-gif','data-prepared-poster','data-gif-click-mode'].includes(name)) img.removeAttribute(name);
    }
    // Save the one-frame decision made by isAnimatedImageBlob above.
    // Apply it after removing untrusted data attributes. Never override a
    // real animation, an explicit linked GIF, or a different asset format.
    if(!chosen.animatedImage && !img.dataset.preparedGif && chosen.local.endsWith('.gif'))
      img.dataset.preparedSingleFrame='1';
    img.removeAttribute('srcset');img.loading='lazy';img.decoding='async';
  }
  if(pendingPictures.size){
    const textLen=cleanText(root.textContent||'').length;
    const otherMedia=root.querySelectorAll('img,video,iframe,blockquote,.x-static-card,.instagram-static-card').length;
    if(textLen<60 && otherMedia===0) throw new Error('重要画像が本文整形中に失われました');
    warnings.push({media_type:'image',failed_url:'',reason:`重要画像 ${pendingPictures.size}件が本文整形中に失われました`,completed:false});
  }
  const film=[...root.querySelectorAll('video,audio')];
  const ids=film.length?[...new Set([...root.querySelectorAll('a[href]')].map(a=>xStatusId(a.href)).filter(Boolean))]:[];
  for (const media of film) {
    const sources=videoSourceUrls(media);
    const url=sources[0] || '';
    // The Imgur share URL can return HTML instead of redirecting to the MP4.
    if(/^https:\/\/(?:www\.)?imgur\.com\/[a-zA-Z0-9]+\.mp4(?:[?#]|$)/i.test(url)){
      const file=url.replace(/^https:\/\/(?:www\.)?imgur\.com\//i,'https://i.imgur.com/');
      if(!sources.includes(file))sources.push(file);
    }
    const requiredVideo=media.dataset.requiredMedia==='1' || !!media.closest('[data-required-reply="1"]');
    const key=preparedVideoKey(url) || (media.dataset.tweetId?('tweet:'+media.dataset.tweetId+':'+(media.dataset.mediaId||'video')):'unknown:'+preparedVideos.length);
    const poster=await prepareVideoPoster(media,info.finalUrl,warnings);
    const nearby=media.closest('.x-static-card')?.dataset.xStaticUrl || '';
    const tweetId=media.closest('.instagram-static-card')?'':media.dataset.tweetId || xStatusId(nearby) || (ids.length===1?ids[0]:'');
    // An X post link is a usable recovery path even when no direct MP4 variant
    // exists. Non-X required videos with no source still need retrying.
    if(requiredVideo && !url && !tweetId) throw new Error('レス1の動画URLを取得できません');
    if(requiredVideo && !url && tweetId)
      warnings.push({media_type:'x-video',failed_url:'https://x.com/i/status/'+tweetId,
        required_reply:true,reason:'X動画のMP4リンクを取得できませんでした',completed:false});
    if(!requiredVideo && !url)
      warnings.push({media_type:tweetId?'x-video':'video',failed_url:tweetId?'https://x.com/i/status/'+tweetId:'',
        required_reply:false,reason:'再生用のメディアURLを取得できませんでした',completed:false});
    const record={key,url,urls:sources,poster,source_page:info.finalUrl,
      tweet_id:tweetId,tweet_token:tweetId?((Number(tweetId)/1e15)*Math.PI).toString(36).replace(/(0+|\.)/g,''):'',
      media_id:media.dataset.mediaId || '',kind:media.tagName.toLowerCase()};
    preparedVideos.push(record);
    // A DIV closes an enclosing P on reparse. The player has block
    // layout via CSS, but must remain phrasing content inside a paragraph.
    const card=document.createElement(media.closest('p')?'span':'div');card.className='prepared-video';card.dataset.videoKey=key;if(requiredVideo)card.dataset.requiredMedia='1';
    const button=document.createElement('button');button.type='button';button.className='prepared-video-play';
    if(poster){const img=document.createElement('img');img.src=poster;img.alt='動画サムネ';button.append(img);}
    const label=document.createElement('span');label.textContent='▶ 動画を再生';button.append(label);card.append(button);
    // Source fallback stays clickable when embedded playback or relay fails.
    const sourceUrl=url || (tweetId ? 'https://x.com/i/status/'+encodeURIComponent(tweetId) : '');
    if(/^https?:\/\//i.test(sourceUrl)) {
      const sourceLink=document.createElement('a');sourceLink.className='prepared-video-source';
      sourceLink.href=sourceUrl;sourceLink.target='_blank';sourceLink.rel='noopener noreferrer';
      sourceLink.textContent=url?'動画URLを開く':'Xで動画を見る';card.append(sourceLink);
    }
    media.replaceWith(card);
  }
  const clips=consolidateReaderClips(root,preparedVideos);
  preparedVideos.splice(0,preparedVideos.length,...clips);
  verifyPreparedVideoLinks(root,preparedVideos,wantedVideos);
  // Raw post restoration and site-specific inserts may bypass the first pass.
  for(const el of root.querySelectorAll('base,link,meta,script,style,object,embed'))el.remove();
  const notes=document.createTreeWalker(root,NodeFilter.SHOW_COMMENT);
  const discarded=[];
  while(notes.nextNode())discarded.push(notes.currentNode);
  for(const note of discarded)note.remove();
  for (const source of root.querySelectorAll('picture source')) source.remove();
  for (const el of root.querySelectorAll('*')) {
    for (const attr of [...el.attributes]) {
      if (attr.name.startsWith('on') || ['srcset','srcdoc','ping','background'].includes(attr.name) || /url\s*\(/i.test(attr.value) && attr.name==='style') el.removeAttribute(attr.name);
    }
    if (el.getAttribute('src')?.startsWith(location.origin+'/prepared/')) el.setAttribute('src',new URL(el.src).pathname);
    if (el.getAttribute('poster')?.startsWith(location.origin+'/prepared/')) el.setAttribute('poster',new URL(el.poster).pathname);
  }
  stripArticleFooterJunk(root);
  cleanupXEmbedDuplicates(root);
  joinDetachedReaderQuotes(root,true);
  stripRestoredOffers(root);
  removeRepeatedReaderLead(root,info.finalUrl||requestedUrl,info.title);
  if(readerEncodingDamaged(info.title,root))
    throw new Error('記事品質: タイトルまたは本文の文字化けを検出しました。元記事を再取得します。');
  // The same bytes may have several source URLs. Compare the resolved files
  // after preparation, with GIFs keyed by their animation and not the poster.
  retainReaderPhotos(root,canonicalMediaKey,readerMediaKeys());
  if(!cleanText(root.textContent)&&!root.querySelector('img[src],video,audio,iframe[src],.prepared-video,.youtube-inline-card'))
    throw new Error('整形後の本文が空です。既存の完成本文を維持して再試行します。');
  if(info.kanasoku){
    for(const id of info.kanasoku.ids){
      const image=info.kanasoku.previews.get(id);
      if(!image || !root.contains(image) || !image.getAttribute('src')?.startsWith('/prepared/assets/'))
        throw new Error('カナ速の埋め込み画像が整形中に失われました');
    }
  }
  if(info.jinPostIds?.length || info.newsPostIds?.length){
    const found=new Set([...root.querySelectorAll('.x-static-card[data-x-static-url],.x-fallback-card a[href]')].map(e=>xStatusId(e.dataset.xStaticUrl||e.href)));
    if(info.jinPostIds?.some(id=>!found.has(id)))throw new Error('JINの複数X投稿が整形中に失われました');
    if(info.newsPostIds?.some(id=>!found.has(id)))throw new Error('NEWS4VIPの複数X投稿が整形中に失われました');
  }
  inheritQualityReplyInk(root,info.finalUrl);
  const makeNoImageThumb=()=>prepareBlob(new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#eee"/><text x="160" y="96" text-anchor="middle" fill="#777" font-size="24">画像なし</text></svg>'],{type:'image/svg+xml'}));
  let thumb='';
  if (info.thumb) { try { thumb=await prepareAsset(new URL(info.thumb,info.finalUrl).href); } catch {} }
  if(isReaderRankingThumb(thumb,info.finalUrl)){
    if(!root.querySelector('img[src="'+thumb+'"]'))preparedAssets.delete(thumb);
    thumb='';
  }
  if (!thumb) thumb=root.querySelector('img')?.getAttribute('src') || '';
  if (!thumb) thumb=await makeNoImageThumb();
  try { const thumbProbe=new Image();thumbProbe.src=thumb;await thumbProbe.decode();if(!thumbProbe.naturalWidth)throw new Error('thumbnail decode failed'); }
  catch { thumb=await makeNoImageThumb();const thumbProbe=new Image();thumbProbe.src=thumb;await thumbProbe.decode(); }
  splitReaderHeaderPhotos(root);
  const threadStats=info.threadRecords && inspectThreadParts(root,info.threadRecords,info.structured);
  const commentStats=(info.feedbackPages && appendReaderFeedback(root,info.feedbackPages)) || (root.dataset?.esuteruCommentAppended!=null?{kind:'esuteru',expected:Number(root.dataset.esuteruCommentExpected||0),primary:Number(root.dataset.esuteruCommentPrimary||0),fallback:Number(root.dataset.esuteruCommentFallback||0),appended:Number(root.dataset.esuteruCommentAppended||0),final:Number(root.querySelectorAll?.('.site-feedback-card')?.length||0),fetch_pages:Number(root.dataset.esuteruCommentFetchPages||0),fetch_errors:Number(root.dataset.esuteruCommentFetchErrors||0),bytes:Number(root.dataset.esuteruCommentFetchBytes||0),loose:Number(root.dataset.esuteruCommentLoose||0),errors:String(root.dataset.esuteruCommentFetchErrorDetails||'')}:(root.dataset?.gossipCommentAppended!=null?{kind:'gossip1',marker:String(root.dataset.gossipCommentMarker||''),roots:Number(root.dataset.gossipCommentRoots||0),primary:Number(root.dataset.gossipCommentPrimary||0),marker_items:Number(root.dataset.gossipCommentMarkerItems||0),expected:Number(root.dataset.gossipCommentExpected||0),appended:Number(root.dataset.gossipCommentAppended||0),final:Number(root.querySelectorAll?.('.site-feedback-card')?.length||0)}:null));
  // v0.1.138: persist Esuteru comments separately from article HTML as plain structured records.
  // The body, thumbnail and numbering have already been validated. Resolve
  // only the distinct icons, then reuse their local paths at every occurrence.
  const glyphs=[...root.querySelectorAll('.site-feedback-section[data-reader-feedback] img.reader-glyph[data-comment-source]')];
  if(glyphs.length){
    const resolved=new Map();
    for(const img of glyphs){
      const url=img.dataset.commentSource;
      img.removeAttribute('data-comment-source');
      // Only the publisher's explicit 1..5 rating has a lossless text
      // equivalent. Faces, pictograms and article media still require bytes.
      const rating=/^https:\/\/parts\.blog\.livedoor\.jp\/img\/star\/([1-5])\.gif$/.exec(url);
      const value=rating&&img.matches('.reader-rating')&&img.alt==='★'+rating[1]?img.alt:'';
      if(!resolved.has(url)){
        if(resolved.size>=64)throw new Error('読者コメントの画像取得上限を超えました');
        const previous=value?new Set(preparedAssets):null;
        let file;
        try{
          file=await prepareAsset(url);
          const probe=new Image();probe.src=file;await probe.decode();
          if(!probe.naturalWidth||probe.naturalWidth>256||probe.naturalHeight>256)
            throw new Error('読者コメント用の画像を確認できません');
          resolved.set(url,file);
        }catch(e){
          if(!value)throw e;
          if(file&&!previous.has(file))preparedAssets.delete(file);
          warnings.push({media_type:'reader-rating',failed_url:url,reason:String(e.message||e),completed:false});
          resolved.set(url,null);
        }
      }
      const path=resolved.get(url);
      if(path)img.setAttribute('src',path);
      else if(value)img.replaceWith(img.ownerDocument.createTextNode(value+' '));
      else throw new Error('読者コメント用の評価値を確認できません');
    }
  }
  const siteFeedback=(root.dataset?.esuteruCommentAppended!=null)?[...root.querySelectorAll('.site-feedback-card')].map(card=>({
    number:String(card.dataset.commentNumber||''),
    meta:cleanText(card.querySelector('.site-feedback-meta')?.textContent||''),
    body:String(card.querySelector('.site-feedback-body')?.textContent||'').trim()
  })).filter(x=>x.body):[];
  const gossipBodyStats=root.dataset?.gossipBodySource!=null?{kind:'gossip1',source:Number(root.dataset.gossipBodySource||0),prepared:Number(root.dataset.gossipBodyPrepared||0),final:Number(root.querySelectorAll?.('[data-gossip-reply-unit="1"]').length||0)}:null;
  let alfalfaFinal=0;
  if(root.dataset?.alfalfaBodySource!=null){
    try{
      const probe=root.cloneNode(true);
      for(const el of probe.querySelectorAll('.site-feedback-section,#ld_blog_article_comment_entries,#comment,#comments,.comment-list,.comments'))el.remove();
      for(const br of [...probe.querySelectorAll('br')])br.replaceWith(document.createTextNode('\n'));
      const t=String(probe.textContent||'').replace(/\r/g,'\n');
      const strict=(t.match(/(?:^|\n)\s*(?:>>\s*)?\d{1,5}(?:\s*[：:](?!\d)|\s+名前\s*[：:])/gm)||[]).length;
      const nums=new Set();
      for(const m of t.matchAll(/(?:^|\n)\s*(\d{1,5})\s*(?=\n|$)/gm)){
        const n=Number(m[1]); if(n>=1&&n<=99999)nums.add(n);
      }
      for(const el of probe.querySelectorAll('p,div,span,li,dd,dt')){
        if(el.querySelector('img,picture,iframe,video,table,blockquote'))continue;
        const v=String(el.textContent||'').replace(/\s+/g,' ').trim();
        if(!/^\d{1,5}$/.test(v))continue;
        if([...el.children].some(ch=>/^\d{1,5}$/.test(String(ch.textContent||'').replace(/\s+/g,' ').trim())))continue;
        const n=Number(v); if(n>=1&&n<=99999)nums.add(n);
      }
      alfalfaFinal=Math.max(strict,nums.size);
    }catch{}
  }
  const alfalfaBodyStats=root.dataset?.alfalfaBodySource!=null?{kind:'alfalfalfa',source:Number(root.dataset.alfalfaBodySource||0),bundle:Number(root.dataset.alfalfaBodyBundle||0),prepared:Number(root.dataset.alfalfaBodyPrepared||0),final:Number(alfalfaFinal||0),mode:String(root.dataset.alfalfaBodyMode||'')}:null;
  // Retain the source-vs-final forum reply counts for post-deployment
  // diagnosis and recovery of previously truncated MatometaNews articles.
  const matometaReplyStats=root.dataset?.matometanewsSourceReplies!=null?{
    kind:'matometanews',
    source:Number(root.dataset.matometanewsSourceReplies||0),
    prepared:Number(root.dataset.matometanewsPreparedReplies||0),
    final:Number(root.dataset.matometanewsFinalReplies||0)
  }:null;
  const quality={version:1,forum:threadStats||null,...(info.forumRef?{forum_ref:info.forumRef}:{}),pages:Number(articleEl.dataset.joinedPages||1),
    reader_comments:root.querySelectorAll('.site-feedback-card').length};
  for(const img of root.querySelectorAll('img'))preserveAssetSize(img);
  const html=await verifiedMarkup(root,quality);
  photos.finish(html,thumb);
  return {schema:33,complete:true,title:info.title,original_url:info.finalUrl,quality,
    source_date:info.date,meta:metaEl.textContent,html,thumb,assets:[...preparedAssets],videos:preparedVideos,warnings,comment_stats:commentStats,site_feedback:siteFeedback,gossip_body_stats:gossipBodyStats,alfalfa_body_stats:alfalfaBodyStats,reply_stats:matometaReplyStats};
}

// Twitter variants and temporary query strings still refer to the same underlying video.
// A page or first-response recovery can occur after the normal link pass.
// Treat the *current* sources as evidence, not data-video-expanded inherited
// from an earlier DOM. Keep one fallback link for an unavailable player.
function repairPreparedVideoLinks(root) {
  const wanted=new Set();
  for(const link of root.querySelectorAll('a[href]')){
    if(readerVideoBlocked(root,link))continue;
    const href=link.href||link.getAttribute('href');
    if(!/\.(?:mp4|webm|m4v)(?:[?#]|$)/i.test(href)||!isDirectVideoUrl(href,location.href)||
       isNonRequiredMediaUrl(href)||isAffiliateAdUrl(href,location.href))continue;
    delete link.dataset.videoExpanded;
    const probe=document.createElement('video');
    probe.dataset.videoSource=href;
    const src=videoSourceUrls(probe)[0];
    if(src)wanted.add(preparedVideoKey(src));
  }
  if(wanted.size)expandDirectVideoLinks(root);
  return wanted;
}
function verifyPreparedVideoLinks(root,records,wanted) {
  if(!wanted.size)return 0;
  const cards=new Set(Array.from(root.querySelectorAll('.prepared-video[data-video-key]'),n=>n.dataset.videoKey));
  const keys=new Set();
  for(const v of records){
    if(!cards.has(v.key))continue;
    for(const src of [v.url,...(v.urls||[])])if(src)keys.add(preparedVideoKey(src));
  }
  for(const id of wanted)if(!keys.has(id))throw new Error('記事品質: 本文内の動画を準備できません');
  return wanted.size;
}

function preparedVideoKey(raw) {
  if(!String(raw||'').trim())return '';
  try {
    const u=new URL(String(raw||''),location.href);
    if (u.hostname==='video.twimg.com') {
      const m=u.pathname.match(/^\/(ext_tw_video|amplify_video|tweet_video)\/([A-Za-z0-9_-]+)/);
      if(m)return 'twimg:'+m[1]+':'+m[2].replace(/\.mp4$/i,'');
    }
    u.hash='';return u.href;
  } catch { return ''; }
}
function deduplicatePreparedVideos(root) {
  const videoGroups=new Map();
  const score=v=>{
    const rect=v.getBoundingClientRect();
    return Number(v.dataset.originalArea)||((parseFloat(v.getAttribute('width'))||rect.width||0)*(parseFloat(v.getAttribute('height'))||rect.height||0));
  };
  for(const video of [...root.querySelectorAll('video')]) {
    const post=readerClipContainer(video,root);
    if(!videoGroups.has(post))videoGroups.set(post,new Map());
    const byKey=videoGroups.get(post);
    const keys=videoSourceUrls(video).map(preparedVideoKey).filter(Boolean);
    if(!keys.length)continue;
    const previous=keys.map(k=>byKey.get(k)).find(v=>v?.isConnected);
    let keep=video;
    if(previous){
      keep=score(video)>score(previous)?video:previous;
      const drop=keep===video?previous:video;
      retainVideoAlternates(keep,drop);
      drop.remove();
    }
    for(const key of keys)byKey.set(key,keep);
    for(const [key,value]of byKey)if(!value.isConnected)byKey.set(key,keep);
  }
  // Keep original video URLs; only deduplicate equivalent video elements.

}
