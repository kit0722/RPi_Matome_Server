// Shared by the Pi snapshot viewer and archived HTML, including pre-update caches.
'use strict';
// Adjacent-element selectors ignore intervening text. Mark only actual
// spacer runs, including old inline wrappers that survive block cleanup.
function markReaderBlankLines(root){
  for(const br of root.querySelectorAll('br + br,br.reader-extra-break')){
    let prior=br.previousSibling;
    while(prior&&(prior.nodeType===Node.COMMENT_NODE ||
      (prior.nodeType===Node.TEXT_NODE&&!/[^\s\u200b\ufeff]/u.test(prior.data))))prior=prior.previousSibling;
    const spacer=prior?.nodeName==='BR'&&!br.closest('pre,code');
    br.classList.toggle('reader-extra-break',spacer);
  }
}

// Resolve references only within their own stream. The same number can occur
// in a forum post and a reader comment, or on two continuation pages.
function formatPreparedReplies(root){
  splitReaderHeaderPhotos(root);
  normalizeReplyWeight(root);
  markEmbeddedBylines(root);
  labelReaderTables(root);
  const forum=new Map(),comments=new Map();
  const index=(map,key,el)=>{
    if(/^\d{1,6}$/.test(key||''))map.set(key,map.has(key)?null:el);
  };
  for(const head of root.querySelectorAll('[data-reader-head][data-reader-number]')){
    const number=head.dataset.readerNumber;
    index(forum,number,head);
    head.classList.add('reply-meta');
    head.classList.remove('matome-normal-flow');
    for(const key of ['line-height','padding-top','padding-bottom','margin-top','margin-bottom','height','max-height'])head.style.removeProperty(key);
    // A picture between two pieces of metadata cannot be moved safely.
    // Leave the mixed node intact rather than removing it with replaceChildren.
    if(head.querySelector('img,video,iframe,.prepared-video,.prepared-image-fallback'))continue;
    const rest=head.textContent.trim().replace(/^(?:[>＞]{1,2}\s*)?\d{1,6}\s*[:：.]?\s*/, '').replace(/^名前\s*[:：]\s*/,'');
    const label=document.createElement('strong');
    label.textContent=number;
    head.replaceChildren(label,document.createTextNode(rest?'　'+rest:''));
  }
  for(const card of root.querySelectorAll('.site-feedback-card[data-comment-number]'))
    index(comments,card.dataset.commentNumber,card);
  const activate=(a,key,dest,prefix)=>{
    const target=prefix+key;
    dest.id=target;a.href='#'+target;a.classList.add('reader-reference');
    a.removeAttribute('target');
    a.addEventListener('click',event=>{
      event.preventDefault();event.stopPropagation();
      dest.scrollIntoView({block:'start',behavior:'instant'});
    });
  };
  const ref=/(?:>>|＞＞|※)\s*(\d{1,6})(?!\d)/g;
  for(const body of root.querySelectorAll('[data-reader-post],.site-feedback-body')){
    const feedback=body.matches('.site-feedback-body');
    if(/\p{M}{16,}/u.test(body.textContent))body.classList.add('reader-wide-cluster');
    const map=feedback?comments:forum;
    if(!map.size||!ref.test(body.textContent)){ref.lastIndex=0;continue;}
    ref.lastIndex=0;
    const walker=document.createTreeWalker(body,NodeFilter.SHOW_TEXT);
    const fields=[];
    while(walker.nextNode()){
      const n=walker.currentNode;
      if(n.parentElement.closest('pre,code,button,.prepared-video,.x-static-card,.instagram-static-card,script,style'))continue;
      if(/>>|＞＞|※/.test(n.data))fields.push(n);
    }
    for(const n of fields){
      const existing=n.parentElement.closest('a'),fragment=document.createDocumentFragment();
      let last=0;
      for(const m of n.data.matchAll(ref)){
        const to=map.get(m[1]);
        if(!to||(!feedback&&m[0].startsWith('※')))continue;
        if(existing){
          if(existing.textContent.trim()===m[0]&&!existing.querySelector('img'))
            activate(existing,m[1],to,feedback?'comment-':'reply-');
          break;
        }
        const a=document.createElement('a');a.textContent=m[0];
        activate(a,m[1],to,feedback?'comment-':'reply-');
        fragment.append(n.data.slice(last,m.index),a);last=m.index+m[0].length;
      }
      if(last){fragment.append(n.data.slice(last));n.replaceWith(fragment);}
    }
  }
  markReaderBlankLines(root);
}

// Saved articles may carry inline foregrounds (including <font color>).
// Measure inherited WebKit fill against the actual surface, then batch writes.
const originalReaderInks=new Map();
function balanceReaderInk(root){
  for(const [el,props] of originalReaderInks){
    for(const [key,value,priority] of props)el.style.setProperty(key,value,priority);
  }
  originalReaderInks.clear();
  if(!root||!root.firstChild)return;
  const dark=document.documentElement.classList.contains('setting-dark-mode');
  const colors=new Map(),changes=[];
  function rgb(raw){
    if(!colors.has(raw))colors.set(raw,/^rgba?\(/.test(raw)?raw.match(/[\d.]+/g).map(Number):null);
    return colors.get(raw);
  }
  const mix=(a,b,t)=>[0,1,2].map(i=>a[i]*(1-t)+b[i]*t);
  const lin=v=>v<=10.314?v/3294.6:Math.pow((v/255+.055)/1.055,2.4);
  // This cache lives for one layout pass. Ordinary replies share a small
  // palette, including their inherited background.
  const luminance=new WeakMap();
  const light=c=>{
    let value=luminance.get(c);
    if(value===undefined){
      value=.2126*lin(c[0])+.7152*lin(c[1])+.0722*lin(c[2]);
      luminance.set(c,value);
    }
    return value;
  };
  const backdrop=(style,parent)=>{
    const bg=rgb(style.backgroundColor);
    return !bg||bg[3]===0?parent:bg.length===3||bg[3]===1?bg:mix(parent,bg,bg[3]);
  };
  function hasText(el){
    for(let n=el.firstChild;n;n=n.nextSibling){
      if(n.nodeType===3&&n.data.trim())return true;
    }
    return false;
  }
  function visit(el,parent){
    if(el.matches('img,video,iframe,svg,canvas,script,style,button,input,select,textarea'))return;
    const st=getComputedStyle(el);
    if(st.display==='none')return;
    const bg=backdrop(st,parent);
    if(st.visibility==='visible'&&hasText(el)){
      const fg=rgb(st.webkitTextFillColor||st.color);
      if(fg&&fg[3]!==0){
        const ink=fg.length===3?fg:mix(bg,fg,fg[3]);
        const surface=light(bg);
        const needs=c=>{
          const level=light(c);
          return (Math.max(level,surface)+.05)/(Math.min(level,surface)+.05)<4.5;
        };
        if(needs(ink)){
          const pale=surface<.18;
          const target=pale?[255,255,255]:[0,0,0];
          const neutral=Math.max(...ink)-Math.min(...ink)<15;
          let next=el.closest('a')?(pale?[140,188,255]:[12,66,150]):
            neutral?(pale?[238,241,244]:[26,30,34]):mix(ink,target,.45);
          for(let pass=0;pass<12&&needs(next);pass++)next=mix(next,target,.25);
          if(needs(next))next=target;
          changes.push([el,'rgb('+next.map(Math.round).join(',')+')']);
        }
      }
    }
    for(const child of el.children)visit(child,bg);
  }
  visit(root,backdrop(getComputedStyle(document.body),dark?[16,18,20]:[255,255,255]));
  for(const [el,ink] of changes){
    originalReaderInks.set(el,['color','-webkit-text-fill-color'].map(k=>[k,el.style.getPropertyValue(k),el.style.getPropertyPriority(k)]));
    el.style.setProperty('color',ink,'important');
    el.style.setProperty('-webkit-text-fill-color','currentColor','important');
  }
}

// The worker checked the exact UTF-8 body. A correct URL and revision alone
// cannot rule out a cut-off or reordered comment in a cached response.
// Bad bytes in a site footer must not invalidate an article. Compare only
// visible text, and allow an isolated replacement mark in normal prose.
function readerEncodingDamaged(title,root){
  function damaged(text,limit){
    if(!text?.includes('\uFFFD'))return false;
    let marks=0;
    for(const c of text)if(c==='\uFFFD')marks++;
    return marks>=limit&&marks*5>=text.replace(/\s+/gu,'').length;
  }
  if(damaged(String(title||''),4))return true;
  const text=root.textContent;
  if(!damaged(text,12))return false;
  if(!root.querySelector('.site-feedback-section,.site-feedback-card'))return true;
  const copy=root.cloneNode(true);
  copy.querySelectorAll('.site-feedback-section,.site-feedback-card').forEach(n=>n.remove());
  return damaged(copy.textContent,12);
}

// These publishers send the same unreadable string as numeric entities in
// the HTML itself. No text can be reconstructed. Keep the source snapshot,
// author, number, time and position. Do not guess the missing comment.
function describeUnreadableComments(root,base){
  let host;
  try{host=new URL(base).hostname.replace(/^www\./,'');}catch{return;}
  if(!['itainews.com','gahalog.2chblog.jp','jin115.com'].includes(host))return;
  for(const node of root.querySelectorAll('.site-feedback-card .site-feedback-body')){
    if(node.childElementCount||node.textContent.trim()!=='���Υ����ȤϺ���ޤ�����')continue;
    node.classList.add('reader-source-damaged');
    node.textContent='元サイトの文字化けで判読できません';
  }
}

async function readerCheckedPayload(data,url,revision,cached=false){
  const article=data?.article;
  if(data?.ok===false||!article||article.complete===false||
     typeof article.html!=='string'||!article.html.trim())return false;
  if(article.url&&article.url!==url)return false;
  if(cached&&revision&&article.revision&&article.revision!==revision)return false;
  const quality=article.quality;
  if(quality?.version===2){
    const expected=quality.markup_sha256;
    if(typeof expected!=='string'||!/^[a-f0-9]{64}$/.test(expected))return false;
    if(globalThis.crypto?.subtle){
      try{
        const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(article.html));
        if(Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')!==expected)return false;
      }catch{return false}
    }else if(cached){
      // An HTTP LAN reader without WebCrypto can use the store's rechecked
      // response, but must not trust a stale prefetch entry.
      return false;
    }
  }
  const t=document.createElement('template');
  t.innerHTML=article.html;
  const body=t.content;
  body.querySelectorAll('script,style,noscript').forEach(n=>n.remove());
  if(readerEncodingDamaged(article.title,body))return false;
  if(quality?.version===2){
    const cards=body.querySelectorAll('.site-feedback-card').length;
    if(cards!==quality.reader_comments)return false;
    const forum=quality.forum;
    if(forum?.ordered){
      const empty=forum.sourceEmpty??[];
      if(!Array.isArray(empty))return false;
      const blank=new Set(empty);
      if(blank.size!==empty.length)return false;
      const units=body.querySelectorAll('[data-reader-head],[data-reader-post]');
      let n=0,page=0,position=0;
      for(let i=0;i<units.length;i++){
        const key=units[i].dataset.readerHead;
        const match=/^(?:p([1-9]\d{0,3})_)?([1-9]\d{0,6})$/.exec(key||'');
        if(!match||units[i].hasAttribute('data-reader-post'))return false;
        const part=Number(match[1]||1),current=Number(match[2]);
        if(part<page||(part===page&&current<=position))return false;
        page=part;position=current;
        if(blank.delete(key))continue;
        const post=units[++i];
        if(!post||post.dataset.readerPost!==key||post.hasAttribute('data-reader-head'))return false;
        n++;
      }
      if(blank.size||n!==forum.source)return false;
    }
  }
  return !!(body.textContent.trim()||body.querySelector('img[src],video,audio,iframe[src],.prepared-video,.youtube-inline-card'));
}

function archivedReaderPayload(){
  // The original URL, title and unsubstituted HTML are also present in
  // existing standalone files. Read their JSON once, never execute it.
  for(const script of document.scripts){
    if(script.src)continue;
    const json=script.textContent.match(/\bconst article = (\{[^\n]*\});\s*const requestedUrl = /);
    if(!json)continue;
    try{
      const payload=JSON.parse(json[1]);
      if(typeof payload.html==='string')return payload;
    }catch{}
    break;
  }
  return null;
}

function archivedOriginalSources(root,payload){
  const records=[...root.querySelectorAll('img')];
  if(!records.length)return;
  const raw=payload?.html||'';
  const template=document.createElement('template');
  if(raw)template.innerHTML=raw;
  const related=template.content.querySelectorAll('img');
  const localPath=src=>{
    const m=String(src||'').match(/^\/prepared\/assets\/([a-f0-9]{64}\.(?:jpg|jpeg|png|webp|avif|gif|bmp))$/);
    return m?'/archive-original/'+m[1]:'';
  };
  for(const [i,img] of records.entries()){
    if(img.closest('button,.prepared-video,.youtube-inline-card'))continue;
    const from=related.length===records.length&&related[i].id===img.id&&related[i].alt===img.alt?related[i]:img;
    const full=localPath(from.dataset.preparedGif)||localPath(from.getAttribute('src'));
    const preview=img.getAttribute('src')||'';
    if(!full||!/^\/?assets\/[a-z0-9_-]{1,128}\.(?:jpg|jpeg|png|webp|gif|avif)$/i.test(preview))continue;
    img.decoding='async';
    img.loading='lazy';
    // Reading an archived file must never trigger a full-size transfer.
    // A cache miss leaves the embedded preview available and tappable.
    if(full.endsWith('.gif')){
      img.addEventListener('error',()=>{if(img.getAttribute('src')===full)img.src=preview;},{once:true});
      img.src=full;
    }
    img.addEventListener('click',ev=>{
      ev.preventDefault();
      ev.stopPropagation();
      const dialog=document.createElement('dialog'),photo=document.createElement('img');
      dialog.className='archived-photo';
      photo.alt=img.alt||'画像';
      photo.addEventListener('error',()=>{photo.src=preview;},{once:true});
      dialog.append(photo);
      dialog.addEventListener('click',()=>dialog.close());
      dialog.addEventListener('close',()=>dialog.remove(),{once:true});
      document.body.append(dialog);
      photo.src=full;
      dialog.showModal();
    });
  }
}

function formatArchivedArticle(){
  const heading=document.getElementById('offlineArticleTitle')||document.getElementById('betaOfflineArticleTitle')||document.getElementById('title');
  const args=new URLSearchParams(location.search);
  const requested=args.get('url'),hint=args.get('title');
  const payload=(document.querySelector('img')||/[【\[]\s*Pickup/i.test(hint||''))?archivedReaderPayload():null;
  if(heading&&!heading.querySelector('img,video')){
    // Do not use a destination from a different cached page. Older pages
    // may only have a fallback heading populated with the feed title.
    const saved=payload?.url===requested?payload:null;
    const destination=typeof saved?.original_url==='string'?saved.original_url:'';
    const text=readerPickupRoute(hint,requested,destination)&&typeof saved?.title==='string'&&saved.title.trim()
      ?saved.title:heading.textContent;
    const shown=readerDisplayHeadline(hint,text,args.get('site'),requested,destination);
    if(shown&&shown!==heading.textContent)heading.textContent=shown;
    if(shown&&shown!==document.title)document.title=shown;
  }
  let root=document.getElementById('content');
  if(!root){
    const title=document.getElementById('offlineArticleTitle')||document.getElementById('betaOfflineArticleTitle')||document.getElementById('title');
    if(!title || title.parentElement!==document.body)return;
    root=document.createElement('div');
    root.id='content';
    // Move the existing nodes so image state and media button handlers survive.
    // A repaired heading can precede the injected navigation script.
    // Skip scripts in place, including the one before the first real post.
    for(let child=title.nextSibling;child;){
      const next=child.nextSibling;
      if(!child.matches?.('script,style,link,header#readerHeader,.offline-note'))root.append(child);
      child=next;
    }
    title.after(root);
  }
  root.classList.add('content');
  archivedOriginalSources(root,payload);
  removePublisherNavigation(root,requested);
  formatPreparedReplies(root);
  balanceReaderInk(root);
}

// Run before measuring replies and again for older prepared pages. A post
// mentioning a shop or another blog is not itself a recommendation block.
function unlinkShopTargets(root,base){
  const href=(el,key='href')=>{try{return new URL(el.getAttribute(key),base);}catch{return null;}};
  const safeParts='.site-feedback-card,.comment-list-body,li.comment-set,.comment-body,pre,code,.x-static-card,.instagram-static-card';
  // Keep phrases that are meaningful without the shop URL, including
  // quotations. A literal tracking link is not a second line of prose.
  for(const a of root.querySelectorAll('a[href*="rakuten.co.jp" i]')){
    const link=href(a);
    if(!link||!a.closest('[data-reader-post],.t_b,.resBody,.res_body')||
       !/^(?:hb\.afl|affiliate)\.rakuten\.co\.jp$/.test(link.hostname)||
       a.querySelector('img,video,iframe'))continue;
    if(/^https?:\/\/\S+$/i.test(a.textContent.trim()))a.remove();
    else a.replaceWith(...a.childNodes);
  }
  for(const a of root.querySelectorAll('a[href*="amazon" i],a[href*="amzn." i]')){
    const u=href(a);
    if(!u||a.closest(safeParts)||a.querySelector('iframe,video,.t_b,[data-reader-post]'))continue;
    const h=u.hostname.replace(/^www\./,'');
    const short=/^(link\.amazon|amzn\.to|amzn\.asia)$/.test(h);
    const tagged=/^amazon\.(?:co\.jp|com)$/.test(h)&&[...u.searchParams.keys()].some(k=>/^(?:tag|linkCode|ascsubtag)$/i.test(k));
    if(!short&&!tagged)continue;
    const t=a.textContent.trim();
    if(!t||/^https?:\/\/(?:www\.)?(?:amazon\.(?:co\.jp|com)|link\.amazon|amzn\.to|amzn\.asia)\/\S+$/i.test(t)){
      for(const image of a.querySelectorAll('img')){
        const src=href(image,image.hasAttribute('data-original-src')?'data-original-src':'src');
        if(!src||!/(?:^|\.)(?:media-amazon\.com|ssl-images-amazon\.com|amazon-adsystem\.com)$/.test(src.hostname)){
          if(image.parentNode)a.before(image);
        }
      }
      a.remove();
    }else if(a.closest('[data-reader-post],.t_b,.res-text,.resBody,.res_body,blockquote,p')||
       a.parentElement?.textContent.trim()!==t)a.replaceWith(...a.childNodes);
    else a.remove();
  }

}

const preservedBookLists=new WeakSet();
// The publisher provides both a main fragment and a recovery fragment.
// Only remove text from our own recovery fragment. Match whole text nodes
// monotonically so identical reactions by two readers stay in the article.
function mergeJinReactions(root){
  const compact=s=>s.normalize('NFC').replace(/[\s\u00ad\u200b-\u200f\ufeff]+/gu,'');
  const skip='.site-feedback-section,.site-feedback-card,.jin-reaction-tail,.comment-body,script,style,button';
  const doc=root.ownerDocument||document;
  for(const tail of root.querySelectorAll('section.jin-reaction-tail')){
    if(tail.closest('.site-feedback-card,[data-reader-post],pre,code'))continue;
    // A previous pass can leave the quote borders, line breaks and an
    // already expanded thumbnail link in a legacy reaction appendix.
    const keep='picture,img,svg,pre,code,iframe,video,audio,table,.prepared-video,.x-static-card,.instagram-static-card,.site-feedback-card,[data-reader-post],[data-media-warning]';
    const trimEmpty=()=>{
      const empty=el=>!compact(el.textContent)&&!el.querySelector(keep+',a[href]');
      for(const a of tail.querySelectorAll('a[data-direct-image-expanded="1"]'))if(empty(a))a.remove();
      for(const b of Array.from(tail.querySelectorAll('blockquote')).reverse()){
        if(!empty(b))continue;
        if(b.nextElementSibling?.matches('br')&&b.nextSibling?.textContent.trim()==='')b.nextElementSibling.remove();
        b.remove();
      }
      if(!empty(tail))return false;
      tail.remove();return true;
    };
    if(trimEmpty())continue;
    const before=e=>!!(e.compareDocumentPosition(tail)&Node.DOCUMENT_POSITION_FOLLOWING)&&!e.closest(skip);
    const existing=new Set([...root.querySelectorAll('a[href]')].filter(before).map(a=>a.getAttribute('href')));
    let main='',node;
    const original=doc.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    while((node=original.nextNode())){
      if(tail.contains(node))break;
      if(!node.parentElement?.closest(skip))main+=compact(node.data);
    }
    if(main.length<60)continue;
    const seen=[],anchors=new Set(),more=doc.createTreeWalker(tail,NodeFilter.SHOW_TEXT);
    let cursor=0,length=0;
    while((node=more.nextNode())){
      const t=compact(node.data);if(!t)continue;
      if(node.parentElement.closest('pre,code,button,.site-feedback-card,.x-static-card,.instagram-static-card,.prepared-video,[data-reader-post]'))continue;
      const link=node.parentElement.closest('a[href]');
      if(link&&!existing.has(link.getAttribute('href')))continue;
      const index=main.indexOf(t,cursor);
      if(index<0)continue;
      if(link)anchors.add(link);
      seen.push(node);length+=t.length;cursor=index+t.length;
    }
    // Require enough context, even when the remainder is a single reply.
    if(length<60||seen.length===1&&length<100&&compact(tail.textContent).length!==length)continue;
    for(const part of seen)part.remove();
    for(const a of anchors)if(!compact(a.textContent)&&!a.querySelector(keep))a.remove();
    trimEmpty();
  }
}

function trimJinFooter(root,url,href,protectedText){
  const prev=e=>{
    let p=e.previousElementSibling;
    while(p?.matches('br'))p=p.previousElementSibling;
    return p;
  };
  const pairs=new Map();
  for(const a of root.querySelectorAll('b > a[href]:only-child')){
    const u=href(a);
    if(u?.hostname.replace(/^www\./,'')!=='jin115.com'||u.pathname===url.pathname||
       !/^\/archives\/\d+\.html$/.test(u.pathname)||a.closest(protectedText+',.jin-reaction-tail')||
       a.querySelector('img,video,iframe')||a.textContent.trim().length<20)continue;
    const card=a.parentElement,h=prev(card);
    if(!h?.matches('font')||!h.querySelector(':scope > b:only-child')||
       h.querySelector('a,video,iframe,img,pre')||card.textContent.trim()!==a.textContent.trim()||
       h.textContent.trim().length>52)continue;
    const group=card.parentElement;
    if(!pairs.has(group))pairs.set(group,[]);
    pairs.get(group).push({card,h});
  }
  // The footer repeats three label + headline pairs. A single related
  // source inside a paragraph, reaction or blockquote is left intact.
  for(const group of pairs.values()){
    for(let i=2;i<group.length;i++){
      const rows=group.slice(i-2,i+1);
      if(prev(rows[2].h)!==rows[1].card||prev(rows[1].h)!==rows[0].card)continue;
      for(const {card,h} of rows){card.remove();h.remove();}
    }
  }
}

// Publisher controls sometimes outlive their script, frame or list. Match
// the component on the original document. On older classless snapshots
// require the same host, a standalone label and no message or media.
function trimPublisherControls(root,url,host,href,posts,safe){
  const protectedText=safe+','+posts+',blockquote,.t_h,.reply-meta,[data-reader-head]';
  const payload=protectedText+',video,img,picture,iframe,.prepared-video,.youtube-inline-card';
  const short=e=>e.textContent.replace(/[\s\u00a0]+/g,'').trim();
  const prune=(sel,test)=>{
    for(const el of root.querySelectorAll(sel)){
      if(!el.closest(protectedText)&&!el.querySelector(payload)&&test(el))el.remove();
    }
  };
  const heading=(sel,pattern)=>prune(sel,e=>pattern.test(short(e))&&!e.querySelector('a[href]'));
  const owned=a=>href(a)?.hostname.replace(/^www\./,'')===host;
  if(host==='jin115.com'){
    mergeJinReactions(root);
    trimJinFooter(root,url,href,protectedText);
  }
  // Older Pi snapshots may have already lost the publisher's class names.
  // Match intact card structure and destinations *before* unlinking tracking
  // targets. A lone product name in prose is not evidence of a widget.
  const shopTarget=a=>{
    const u=href(a);
    return /^(?:www\.)?amazon\.co\.jp$/.test(u?.hostname)&&u.searchParams.has('tag')?u:null;
  };
  if(host==='news4vip.livedoor.biz'){
    for(const a of root.querySelectorAll('div > a[href*="amazon.co.jp"]')){
      const u=shopTarget(a);
      if(!u||a.closest(protectedText)||!u.pathname.startsWith('/gp/product/')||
         !u.searchParams.has('creativeASIN')||!u.searchParams.has('linkId')||a.querySelector(payload))continue;
      const div=a.parentElement;
      const anchor=div.querySelector('a[href*="/nsq.html"]');
      if(anchor&&owned(anchor)&&href(anchor).pathname==='/nsq.html'&&
         div.querySelectorAll('a[href]').length===2&&!div.querySelector(payload)&&
         short(div)===short(a)+short(anchor))div.remove();
    }
  }
  if(host==='kasemato.net'||host==='lifehack2ch.livedoor.biz'){
    const quoted=host==='lifehack2ch.livedoor.biz';
    for(const a of root.querySelectorAll(quoted?'blockquote span a[href*="amazon.co.jp"]':'div p a[href*="amazon.co.jp"]')){
      const u=shopTarget(a);
      if(!u||a.closest(safe+','+posts)||!root.contains(a))continue;
      const box=quoted?a.closest('blockquote'):a.parentElement.parentElement;
      if(!box||box.querySelector(safe+','+posts+',video,iframe,pre,.prepared-video,blockquote'))continue;
      const pair=[...box.querySelectorAll('a[href]')],imgs=[...box.querySelectorAll('img')];
      if(pair.length!==(quoted?3:2)||pair.some(link=>shopTarget(link)?.pathname!==u.pathname))continue;
      if(quoted){
        if(imgs.length!==1||!pair[0].contains(imgs[0])||short(box)!==pair.map(short).join('')||
           !pair.every(link=>link.parentElement.matches('span')))continue;
      }else{
        const lines=Array.from(box.querySelectorAll(':scope > p'));
        if(imgs.length||lines.length!==4||short(box).length>250||short(box)!==lines.map(short).join('')||
           !pair.every((link,i)=>link.parentElement===lines[i*3]&&short(link)===short(link.parentElement))||
           !/^価格[:：][¥￥]?[0-9,]+/.test(short(lines[1]))||
           !/^ポイント[:：][0-9,]+/.test(short(lines[2]))||!short(pair[1]).startsWith('Amazon'))continue;
      }
      box.remove();
    }
  }
  if(host==='crx7601.com'){
    // For the legacy two-card footer require a matched pair under main,
    // different article paths and at least one thumbnail with a caption.
    for(const shelf of root.querySelectorAll('main > div')){
      if(shelf.closest(protectedText)||shelf.querySelector(protectedText+',video,iframe,.prepared-video'))continue;
      const cards=[...shelf.querySelectorAll('a[href]')];
      if(cards.length!==2||!cards.every(a=>{
        const u=href(a);
        return owned(a)&&/^\/archives\/\d+\/?(?:\.html)?$/.test(u.pathname)&&u.pathname!==url.pathname&&
          a.querySelector(':scope > span')&&short(a).length>=14;
      }))continue;
      if(href(cards[0]).pathname!==href(cards[1]).pathname&&short(shelf)===cards.map(short).join('')&&
         cards.some(a=>a.querySelector('img'))&&[...shelf.querySelectorAll('img')].every(img=>img.closest('a')))shelf.remove();
    }
    prune('ul',box=>{
      const links=[...box.querySelectorAll('li a[href]')];
      const origins=new Set(links.map(a=>href(a)?.hostname));
      return links.length===3&&origins.has('2channeler.com')&&origins.has('moudamepo.com')&&
        origins.has('newpuru.doorblog.jp')&&short(box)===links.map(short).join('');
    });
  }
  if(host==='gahalog.2chblog.jp')heading('font > font',/^スポンサードリンク$/);
  if(host==='fesoku.net')heading('div > div',/^[<＜]スポンサードリンク[>＞]$/);
  const tags=['nwknews.jp','itsoku.org','hamusoku.com','inazumanews2.com','kasemato.net','toushichannel.net'];
  if(tags.includes(host))prune('dl.article-tags,dl:has(> dt:first-child + dd)',el=>{
    const links=[...el.querySelectorAll('dd a[href]')];
    return /^タグ[:：]?$/.test(short(el.firstElementChild||el))&&links.length>0&&
      links.every(a=>owned(a)&&/\/(?:tag|tags|archives\/cat_)[/_\d]/i.test(href(a).pathname))&&
      [...el.children].every(e=>e.matches('dt,dd')&&(!e.matches('dd')||short(e)===short(e.querySelector('a')||el)));
  });
  if(host==='watch2chan.com'){
    heading('.widget-above-single-content-title > .main-widget-label,article > div > div',/^人気記事(?:画像|リスト)RSS$/);
  }
  if(host==='news4vip.livedoor.biz'){
    // Some older archives turned the publisher's own NSQ frame into a
    // "required media" link inside #1. Strip that exact frame or fallback,
    // not a reader's link to an article or a different embedded player.
    for(const node of root.querySelectorAll('iframe[src],a[href]')){
      const frame=node.tagName==='IFRAME';
      if(node.closest(safe+',blockquote')||(!frame&&(!node.matches('[data-required-media],.embedded-video-source > a')||
         !/^埋め込み(?:動画・外部メディア)?を開く$/.test(short(node))||node.querySelector(payload))))continue;
      const src=href(node,frame?'src':'href');
      if(src?.hostname==='news4vip.livedoor.biz'&&src.pathname==='/nsq.html'&&!src.search)node.remove();
    }
    heading('div > div',/^FollowMe[!！]$/);
    // Surviving single pipes originally separated the previous/next buttons.
    const top=[...root.querySelectorAll('div > span > a[href]')].filter(a=>{
      const u=href(a);
      return owned(a)&&u.pathname===url.pathname&&short(a)==='このページの上へ'&&
        !a.closest(protectedText)&&!a.querySelector(payload);
    });
    for(const a of top)a.remove();
    if(top.length||root.querySelector('.ently_body > .menu,.pagetop_navi')){
      prune('div > div',e=>!e.childElementCount&&short(e)==='│');
    }
  }
  if(host==='nwknews.jp'){
    prune('ul > li',li=>{
      const a=li.querySelector(':scope > a[href]:only-child');
      if(!a||!owned(a)||short(a)!==short(li)||!/^Comment\(\d+\)$/i.test(short(a)))return false;
      const target=href(a);
      return target.pathname===url.pathname&&target.hash==='#comments';
    });
  }
  if(host==='lifehack2ch.livedoor.biz'){
    for(const note of root.querySelectorAll('p + p')){
      if(note.closest(protectedText)||note.querySelector(payload+',a')||
         !/^誹謗中傷な投稿内容には訴訟リスクが発生します。自己責任でお願いします。$/.test(short(note)))continue;
      const prompt=note.previousElementSibling;
      if(!prompt||prompt.querySelector(payload+',a')||!/^コメント1げっとお{3,}≡{5,}/.test(short(prompt))||
         short(prompt).length>60)continue;
      prompt.remove();note.remove();
    }
    heading('h3',/^みんなが見てる$/);
  }
  if(host==='footballnet.2chblog.jp'){
    for(const first of root.querySelectorAll('article')){
      const crumb=first.previousElementSibling;
      if(!crumb?.matches('div')||crumb.closest(protectedText)||crumb.querySelector(payload)||
         !/^TOP(?:>>|＞＞)$/.test(short(crumb)))continue;
      const home=crumb.querySelector('a[href]:only-child');
      if(home&&short(home)==='TOP'&&owned(home)&&href(home).pathname==='/')crumb.remove();
    }
    for(const hr of root.querySelectorAll('hr[color="green" i][size="1"]')){
      if(!hr.closest(safe+',blockquote'))hr.classList.add('reader-post-divider');
    }
  }
  if(host==='openworldnews.net'){
    heading('section > h3',/^(?:📌(?:いま読まれている)?関連記事|🛒在庫・価格をチェックしてみる)$/);
  }
  if(host==='anihatsu.com'){
    heading('article > div',/^おすすめサイトの人気記事$/);
    heading('section > div > h2,section > h2',/^(?:この記事のコメント|コメントの投稿)$/);
  }
  if(host==='news4vip.livedoor.biz')heading('.commentForm > h5,div > h5',/^コメントの投稿$/);
  if(host==='anige-sokuhouvip.com')heading('#koment + div > font,.entry-body3 > div > font,div > font:only-child',/^コメントする$/);
  if(host==='lifehack2ch.livedoor.biz')prune('div > a:only-child',a=>owned(a)&&/^コメントする$/.test(short(a))&&
    /^#(?:comment|com)/i.test(href(a).hash));
  if(host==='world-fusigi.net'){
    heading('.out_link > p,div > p:only-child',/^こんな記事も読まれています[!！]$/);
  }
  if(host==='inazumanews2.com'){
    // The RSS script can leave only markers, with a chain of unclosed
    // <b> tags wrapping the following article. Remove only a leading run
    // before the first real post. Never discard the enclosing container.
    heading('.column-inner-2 > b,div > b',/^推薦記事[!！]$/);
    heading('div,p,b',/^オススメ・最新記事[!！]{3}$/);
    const clause=el=>{
      const nodes=[],walk=(root.ownerDocument||document).createTreeWalker(el,NodeFilter.SHOW_TEXT);
      let row;
      while((row=walk.nextNode())){
        const value=row.data.trim();
        if(!value||row.parentElement.closest('script,style'))continue;
        if(!/^[☆★]$/.test(value)||row.parentElement.closest('a,'+protectedText))break;
        nodes.push(row);
      }
      if(nodes.length>=5)for(const star of nodes){
        const next=star.nextSibling;
        if(next?.nodeName==='BR')next.remove();
        star.remove();
      }
    };
    for(const list of root.querySelectorAll('.checkll > .rsslinkll,.check > .rsslink'))clause(list);
    if(root.nodeType!==Node.DOCUMENT_NODE)clause(root);
  }
  if(host==='fesoku.net'){
    heading('div > div',/^(?:今週|先週)の人気記事(?:\(ゝω・´★\))?$/);
  }
  if(host==='kasemato.net'){
    for(const stamp of root.querySelectorAll('div > span + span:last-child')){
      const box=stamp.parentElement;
      if(box.children.length!==2||box.closest(protectedText)||box.querySelector(payload+',a')||
         short(stamp.previousElementSibling)!=='以下名無しさんに代わりまして管理人がお伝えします'||
         !/^\d{4}\/\d\d\/\d\d\(？\)\d\d:\d\d:\d\dID:\S+$/.test(short(stamp)))continue;
      if(short(box)!=='1001:'+short(stamp.previousElementSibling)+short(stamp))continue;
      // The publisher also uses this template for real editorial comments.
      // Keep the byline unless the very next thing is a promotions heading.
      let next=box.nextSibling;
      while(next&&(next.nodeType===3&&!next.textContent.trim()||next.nodeType===8||
                   next.matches?.('br,script,ins')))next=next.nextSibling;
      if(next?.matches?.('span')&&!next.querySelector(payload+',a')&&
         /^(?:現在よく読まれている(?:ニュース[!！]?|記事)|スポンサードリンク|楽天広告)[:：]$/.test(short(next)))box.remove();
      else if(root.nodeType!==Node.DOCUMENT_NODE)box.classList.add('reply-meta','reader-editor-heading');
    }
  }
  if(host==='kasemato.net'){
    heading('article > h3',/^こちらもおすすめ[!！]$/);
    heading('span > b',/^(?:現在よく読まれている(?:ニュース[!！]?|記事)|スポンサードリンク|楽天広告)[:：]$/);
  }
  if(host==='news30over.com'){
    heading('.column-inner > p.honjitsu,div > p',/^本日注目の話題[!！]$/);
    heading('.article-option > h6,div > h6',/^コメント投稿$/);
    heading('div > div',/^(?:この記事が気に入ったら|最新情報をお届けします|この記事が気に入ったらいいね！しよう|この記事が気に入ったら最新情報をお届けします)$/);
    prune('h3 > div > a',a=>owned(a)&&/^(前|次)の記事$/.test(short(a)));
    prune('div > a[href*="2ch.logpo.jp"]',a=>href(a)?.hostname==='2ch.logpo.jp'&&short(a).includes('全記事はこちらより'));
  }
  if(host==='blog.livedoor.jp'&&url.pathname.startsWith('/jyoushiki43/')){
    prune('.prev-next-navi,table',el=>{
      const text=short(el);
      return text.includes('次の記事')&&text.includes('前の記事')&&
        [...el.querySelectorAll('a[href]')].every(a=>owned(a)&&href(a).pathname.startsWith('/jyoushiki43/'))&&
        !el.querySelector('pre,blockquote,time');
    });
  }
  if(host==='blog.livedoor.jp'&&url.pathname.startsWith('/love120331/')){
    heading('.RSS00,div',/^おすすめサイト記事$/);
    heading('.article-body-more > b,div > b',/^(?:今|よく)?読まれてる記事$/);
  }
  if(host==='akb48matomemory.com'){
    for(const label of root.querySelectorAll('span > span > b')){
      if(label.closest(safe+',blockquote')||!label.closest('.t_b,[data-reader-post]')||
         !/^中間おすすめ記事[（(]記事の続きは下にあります[）)]$/.test(short(label)))continue;
      let box=label.parentElement.parentElement.nextElementSibling;
      while(box?.matches('br,script,ins'))box=box.nextElementSibling;
      if(!box?.matches('div')||box.querySelector(payload))continue;
      const links=[...box.querySelectorAll('a[href]')],urls=links.map(a=>href(a));
      if(!urls.some(u=>u?.hostname==='newmofu.doorblog.jp'&&u.searchParams.has('url'))||
         !urls.some(u=>u?.hostname==='2ch-c.net'&&u.searchParams.has('eid')))continue;
      if(label.querySelector('img,a,video,iframe')||links.length!==2)continue;
      label.remove();
      for(const link of links)link.remove();
      // A genuine continuation can be in the same malformed wrapper.
      if(!short(box)&&!box.querySelector(payload))box.remove();
    }
    for(const b of root.querySelectorAll('span > b,.style-2ch-author')){
      if(short(b)!=='おすすめ記事をお送りします'||b.closest(protectedText))continue;
      const part=b.closest('.section-title-style-2ch')||b.parentElement.parentElement;
      const stamp=part?.nextElementSibling;
      const colon=part?.previousElementSibling,number=colon?.previousElementSibling;
      if(stamp?.matches('span')&&/^202X\/XX\/XX\(X\)00:00:\.00ID:0+$/.test(short(stamp))&&
         colon?.matches('span')&&/^[:：]$/.test(short(colon))&&number?.matches('span')&&short(number)==='1001'&&
         short(part)===short(b)&&[number,colon,part,stamp].every(el=>!el.querySelector(payload+',a[href]'))){
        number.remove();colon.remove();part.remove();stamp.remove();continue;
      }
      if(!part||part.querySelector(payload+',a[href]'))continue;
      if(/^(?:100[01][:：]?)?おすすめ記事をお送りします(?:&nbsp;)?202X\/XX\/XX\(X\)00:00:\.00ID:0+$/.test(short(part)))part.remove();
    }
  }
  if(host==='blog.livedoor.jp'&&url.pathname.startsWith('/kinisoku/')){
    for(const q of root.querySelectorAll('blockquote')){
      if(q.closest(safe+','+posts)||q.querySelector(payload))continue;
      const links=[...q.querySelectorAll('a[href]')];
      if(links.length<3||!links.every(a=>href(a)?.hostname==='2ch-c.net'&&href(a).searchParams.has('eid')))continue;
      const check=q.cloneNode(true);
      check.querySelectorAll('a').forEach(a=>a.remove());
      if(/^(?:[◆■▼★※・]*)(?:今週の)?おすすめ(?:記事|サイト)?[！!:：]*$/.test(short(check)))q.remove();
    }
  }
  if(host==='iphone-mania.jp')prune('.post_content > .im-next',el=>/の新しい記事/.test(short(el))&&
     [...el.querySelectorAll('a[href]')].every(owned));
  if(host==='blog.esuteru.com'){
    for(const q of root.querySelectorAll('blockquote')){
      if(q.closest(safe+','+posts)||q.querySelector(payload))continue;
      const t=short(q);
      if(/^AmazonのKindle\+加入で/.test(t)&&t.endsWith('Kindle+の詳細はこちら')&&t.length<=82&&
         [...q.querySelectorAll('a[href]')].every(a=>/(^|\.)(?:amazon\.co\.jp|amzn\.to)$/.test(href(a)?.hostname)))q.remove();
    }
  }
}

function removePublisherNavigation(root,base){
  let url;
  try{url=new URL(base);}catch{return;}
  const host=url.hostname.replace(/^www\./,'');
  const href=(node,attr='href')=>{
    try{return new URL(node.getAttribute(attr),base);}catch{return null;}
  };
  const safeParts='.site-feedback-card,.comment-list-body,li.comment-set,.comment-body,pre,code,.x-static-card,.instagram-static-card';
  const posts='[data-reader-post],.res-text,.t_b,.res_body,.resBody,.res-body,[itemprop="comment"]';
  const protectedText=safeParts+','+posts+',blockquote';
  trimPublisherControls(root,url,host,href,posts,safeParts);
  if(host==='hamusoku.com')for(const widget of root.querySelectorAll('.article-body .popularArticlesWithImage')){
    if(widget.closest(protectedText)||widget.querySelector(posts+',.site-feedback-card,video'))continue;
    const label=widget.previousElementSibling;
    if(label?.matches('span,strong,b') && /^今週の人気記事(?:一覧)?$/.test(label.textContent.trim()) &&
       !label.querySelector('a,img,video')&&!label.closest(protectedText))label.remove();
    widget.remove();
  }
  const removeBoxes=selector=>{
    for(const box of root.querySelectorAll(selector)){
      if(!box.closest(protectedText)&&!box.querySelector(posts+',.site-feedback-card,.comment-body,video,.prepared-video'))box.remove();
    }
  };
  // Remove publisher controls while their classes (and a surrounding
  // byline, when needed) still exist. Never infer a control from a word in
  // a post, a time in a citation, or a count inside a reader comment.
  if(host==='news4vip.livedoor.biz')removeBoxes('.ently_outline > .ently_navi_top:has(.ently_navi-comment)');
  if(['negisoku.com','nanjpride.blog.jp','hamusoku.com'].includes(host)){
    removeBoxes('.article-header .article-date-outer:has(abbr.updated)');
    removeBoxes('.article-category-outer:has(> dl.article-category)');
  }
  if(host==='kanasoku.info'){
    removeBoxes('.headrank2:has(.headrank2_title),.article-header > .article-header-inner:has(.article-header-category)');
  }
  if(host==='taikankyohou.com'){
    removeBoxes('#main-inner > #rss_custom_area,#main-inner > .blogroll_wrapper');
    removeBoxes('article.article > header.article-header > .article-date:has(time)');
    // Some ads are a whole two-column table plus a script rendered as
    // text. Require the ad slot and no editorial links or media.
    for(const table of root.querySelectorAll('#main-inner > table:has(ins.adsbygoogle)')){
      if(!table.closest(protectedText)&&!table.querySelector(posts+',a,img,video,iframe,blockquote,pre,.comment-body,.site-feedback-card')&&
         table.nextElementSibling?.matches('br,#ad_rs,article.first-article')){
        const prev=table.previousElementSibling,next=table.nextElementSibling;
        if(prev?.matches('br'))prev.remove();
        if(next?.matches('br'))next.remove();
        table.remove();
      }
    }
  }
  if(host==='world-fusigi.net'){
    removeBoxes('.content_head_wrap .top_rss_wrap,.article_box_upper > .come_cat:has(.come_Number_kiji)');
    for(const h of root.querySelectorAll('section.article_title_box1 > h1.article_title')){
      const a=h.querySelector(':scope > a[href]'),u=a&&href(a);
      if(u&&u.hostname===url.hostname&&u.pathname===url.pathname&&!h.closest(protectedText)&&
         h.textContent.trim()===a.textContent.trim()&&!h.querySelector('img,iframe,video,blockquote,'+posts))h.remove();
    }
  }
  // Keep these rules local to the inspected templates. In particular a
  // generic header, date, list, "関連記事" or "広告" is not a removal cue.
  if(['inutomo11.com','pokemon-goh.doorblog.jp','ideal2ch.livedoor.biz','toushichannel.net',
      'anihatsu.com','chomangasokuho.blog.jp','kanasoku.info'].includes(host)){
    removeBoxes('.article-header :is(.article-header-inner,.article-header-inner-k):has(.article-header-top :is(.article-header-category,.article-header-category-kobetu,.article-header-date > time))');
    removeBoxes('.article-header .article-header-top:has(.article-header-category-kobetu),.article-body-inner > dl.article-tags');
  }
  if(['chaos2ch.com','reiwa.2chblog.jp','inazumanews2.com','burusoku-vip.com'].includes(host)){
    removeBoxes('.article-header .article-date-outer:has(abbr.updated),.article-header .article-category-outer:has(dl.article-category)');
    removeBoxes('.article-tool-box-header:has(li.article-comment-count),.article-footer .article-post:has(.article-date-outer)');
  }
  if(['ayacnews2nd.com','onecall2ch.com'].includes(host)||host==='blog.livedoor.jp'&&url.pathname.startsWith('/yakiusoku/')){
    removeBoxes('article.article > header.article-header > p.article-date:has(time)');
  }
  if(host==='vippers.jp')removeBoxes('.articleHeader > ul.meta:has(li > span),.articleHeader > p.comment');
  if(host==='burusoku-vip.com')removeBoxes('.column-inner-2 > .headline:has(.headline-title)');
  if(host==='goldennews.blog.jp'){
    removeBoxes('.radius5px > .article-title-date:has(table)');
    for(const h of root.querySelectorAll('.radius5px > .article-title')){
      const a=h.querySelector(':scope > a[href]'),u=a&&href(a);
      if(u&&u.hostname===url.hostname&&u.pathname===url.pathname&&!h.closest(protectedText)&&
         h.textContent.trim()===a.textContent.trim()&&!h.querySelector('img,iframe,video,blockquote,'+posts))h.remove();
    }
  }
  if(host==='akb48matomemory.com'){
    removeBoxes('.popular-header:has(.nav-popular-list),.popular-article:has(.popular-item)');
    removeBoxes('.article-body > .section-title-single0:has(+ ul.antenna-text-list),.article-body > ul.antenna-text-list');
  }
  if(host==='onecall2ch.com'){
    removeBoxes('.article-body-inner > .selector00:has(a[href*="2ch-c.net"])');
    for(const h of root.querySelectorAll('.article-body-more > div.name2')){
      if(!h.closest(protectedText)&&/^1001\s*[:：]?\s*おすすめ記事\s*$/.test(h.textContent.trim())&&
         h.previousElementSibling?.matches('hr')&&!h.childElementCount){
        h.previousElementSibling.remove();h.remove();
      }
    }
  }
  if(host==='anige-sokuhouvip.com')removeBoxes('.entry-body > .entry-footer:has(a[href])');
  if(host==='kyousoku.net')removeBoxes('ol#navi:has(li.home),.article-title-outer > ol#navi1:has(li.date)');
  if(host==='pokemon-goh.doorblog.jp')removeBoxes('.rss-section:has(.rss-section-title):has(.rss-blogroll)');
  if(host==='2logch.com')removeBoxes('header.cps-post-header > .cps-post-cat,header.cps-post-header > .cps-post-meta');
  if(host==='news30over.com'){
    removeBoxes('#main > .column-inner > .toptitle,.entryList > .entryHeader > :is(.entryDate,.entryCategories)');
  }
  if(host==='watch2chan.com'){
    removeBoxes('#breadcrumb:has(.breadcrumb-item),.breadcrumb:has(.breadcrumb-item),.widget-above-single-content-title:has(.rss_top),.widget-above-single-content-title:has(.rss_2nd)');
    removeBoxes('header.entry-header .date-tags:has(.post-date time),.under-entry-content .pager-post-navi');
  }
  if(host==='footballnet.2chblog.jp')removeBoxes('.right-container-ads > .sidewrapper:has(.sidetitle)');
  if(host==='lifehack2ch.livedoor.biz'){
    for(const p of root.querySelectorAll('.blogbody > div > p')){
      const t=p.textContent.trim();
      if(!p.childElementCount&&!p.closest(protectedText)&&t.length<=92&&
         /^当ブログ(?:サイトは|では)アフィリエイト広告/.test(t)&&/広告.*利用/.test(t)&&
         p.parentElement.nextElementSibling?.matches('.google-user-ad'))p.remove();
    }
  }
  if(host==='inazumanews2.com'){
    for(const h of root.querySelectorAll('.column-inner-2 > b,#content > b')){
      if(h.closest(protectedText)||!/^([◆■● ]*)?(?:おすすめ記事|注目記事|こちらも読まれています)[！!・ ]*$/i.test(h.textContent.trim())||
        h.querySelector('a,img,video,blockquote'))continue;
      const br=h.nextElementSibling;
      const links=br?.matches('br')?br.nextElementSibling:br;
      if(links?.matches('.checkll,.checkl,.check,.rsslinkll')&&links.querySelector('a')){
        h.remove();if(br!==links)br.remove();
      }
    }
  }
  if(host==='anihatsu.com'){
    for(const h of root.querySelectorAll('.article-body-more > div > b')){
      if(h.closest(protectedText)||h.textContent.trim()!=='厳選オススメ記事')continue;
      const box=h.parentElement,links=[...box.querySelectorAll('a[href]')];
      if(links.length>1&&links.every(a=>href(a)?.hostname==='2ch-c.net')&&
         !box.querySelector('video,blockquote,img,iframe,.t_h,'+posts))box.remove();
    }
  }
  if(host==='anihatsu.com')removeBoxes('article > .article-header-inner:has(.article-header-category-kobetu),.article-header-inner:has(.article-header-top > .article-header-category-kobetu)');
  if(host==='pokemon-goh.doorblog.jp'){
    removeBoxes('.article-header-inner-k > .article-header-top:has(.article-header-date)');
    removeBoxes('.article-body-inner dl.article-tags');
  }
  if(host==='footballnet.2chblog.jp'){
    removeBoxes('.article-header-top:has(.article-header-date):has(.ah-com),.topArticle > .pankuzu,.header-inner02 > ul.gbmenu');
  }
  if(host==='news30over.com')removeBoxes('.mainmore > .fb-box:has(.fb-box-text)');
  if(host==='anige-sokuhouvip.com')removeBoxes('.entry-body3 > .komentitiran,.entry-body3 .relate_dl:has(.relate_dt)');
  if(host==='kyousoku.net')removeBoxes('.article-body-inner > p.today:has(+ ul.pickup1),.article-body-inner dl.article-tags');
  if(host==='watch2chan.com')removeBoxes('header.entry-header .eye-catch-wrap.display-none:has(img.eye-catch-image)');
  if(host==='ideal2ch.livedoor.biz')removeBoxes('article.article > h1.sita-rss');
  if(host==='onecall2ch.com'){
    for(const h of root.querySelectorAll('article.article > div.name2')){
      if(!h.closest(protectedText)&&!h.childElementCount&&/最新記事/.test(h.textContent)&&h.textContent.trim().length<=14)h.remove();
    }
  }
  if(host==='gadget2ch.com')removeBoxes('article.post > header .date-tags:has(.post-date > time.entry-date)');
  // These templates include a masthead or a cross-site feed in the same
  // wrapper as the story. Keep the first *article* image, even if repeated.
  if(host==='taikankyohou.com')removeBoxes('header > img#blog-header-image');
  if(host==='blog.esuteru.com')removeBoxes('header .blog-title-outer .blog-title > a[data-ga-clickcount="title"] > img');
  if(host==='kanasoku.info'){
    removeBoxes('#blog-footer .rss0,.blog-footer .rss0,#blog-footer .rss1,.blog-footer .rss1');
    removeBoxes('.rss2:has(a[href*="open2ch.net"] > img[alt="open2ch"])');
  }
  if(host==='anihatsu.com')removeBoxes('.gazou-link-bottom-image,.gazou-link-top-image,.gazou-link-side-image');
  if(host==='2logch.com')removeBoxes('.header-box .tn-logo-size');
  if(host==='rabitsokuhou.2chblog.jp')removeBoxes('.actre-grid:has(.actre-item)');
  if(host==='gadget2ch.com'){
    removeBoxes('.eye-catch-wrap.display-none');
    // A blog card's source icon is not a photo. In particular a noscript
    // copy of Google's favicon was marked as a required reply attachment.
    for(const icon of root.querySelectorAll('.blogcard-site > .blogcard-favicon')){
      if(icon.closest(safeParts)||!icon.querySelector('img.blogcard-favicon-image')||
         icon.querySelector('a,video,iframe,blockquote'))continue;
      const copy=icon.cloneNode(true);
      for(const n of copy.querySelectorAll('noscript'))n.remove();
      if(!copy.textContent.trim()&&!copy.querySelector('img:not(.blogcard-favicon-image)'))icon.remove();
    }
  }
  for(const img of root.querySelectorAll('.to-pagetop a[href^="#"] img')){
    if(!img.closest(protectedText)&&href(img,'src')?.hostname==='parts.blog.livedoor.jp')img.remove();
  }
  if(host==='crx7601.com'){
    for(const box of root.querySelectorAll('.f1link-card')){
      if(box.closest(safeParts)||!box.querySelector(':scope > .f1link-label')||
         box.querySelector('img,video,iframe,blockquote,.t_b,[data-reader-post],.site-feedback-card'))continue;
      const links=Array.from(box.querySelectorAll('.f1link-list a[href]'));
      if(links.length>=2&&links.every(a=>/^(?:moudamepo\.com|2channeler\.com|newpuru\.doorblog\.jp|newmofu\.doorblog\.jp)$/.test(href(a)?.hostname)))
        box.remove();
    }
  }
  if(host==='toushichannel.net'||host==='chomangasokuho.blog.jp')removeBoxes('.article-sub-popular');
  if(host==='news.2chblog.jp'){
    removeBoxes('.ninki,.hotheadline,.pr-4,.kjs:has(a[href*="amazon.co.jp"])');
    for(const h of root.querySelectorAll('.sita-1')){
      if(!h.closest(protectedText)&&h.textContent.trim()==='人気記事ランキング'&&!h.querySelector('a,img,iframe,video'))h.remove();
    }
  }
  // Old Livedoor templates use an animated author avatar in a shared
  // footer. The first reply may contain a real GIF; only remove the byline.
  if(['news.2chblog.jp','negisoku.com','toushichannel.net'].includes(host)){
    removeBoxes('.article-footer .article-author:has(img[src*="member.livedoor.com/icon_img/"])');
  }
  for(const card of root.querySelectorAll('.amazon.Default,.amazon-default')){
    // Temporarily retain the verified source on this document. The
    // detached copy receives only plain names, with no retailer markup.
    if(host==='itsoku.org'&&root.nodeType===Node.DOCUMENT_NODE&&preservedBookLists.has(card.parentElement))continue;
    if(card.closest(safeParts)||card.querySelector('iframe,video,blockquote,.t_b,[data-reader-post],.site-feedback-card'))continue;
    const picture=card.querySelector(':scope > .pictBox a[href]'),caption=card.querySelector(':scope > .itemTitle a[href]');
    if(!picture||!caption)continue;
    const shop=a=>{
      const u=href(a);
      return u&&/^(?:(?:www\.)?amazon\.co\.jp|link\.amazon|amzn\.to|amzn\.asia)$/.test(u.hostname);
    };
    if(shop(picture)&&shop(caption))card.remove();
  }
  // Leave the source links in place until the reader has identified all
  // parts of a post. Some older #1 posts continue after the #more break.
  if(root.nodeType!==Node.DOCUMENT_NODE)unlinkShopTargets(root,base);
  if(host==='kasemato.net'){
    removeBoxes('.ad-widget-unit,.ad-fallback-unit,.article-header-inner:has(> .article-header-top .article-header-category),.article-tool-box-header:has(.article-comment)');
  }
  if(host==='kinisoku.com'||host==='blog.livedoor.jp'&&url.pathname.startsWith('/kinisoku/')){
    removeBoxes('.section:has(> .article_body) > p.section_comment,.section:has(> .article_body) > ul.info:has(> li.info_category)');
  }

  if(host==='iphone-mania.jp'){
    removeBoxes('.im-gfav,.w-beforeToc > .widget_swell_ad_widget');
    for(const toc of root.querySelectorAll('.post_content > .p-toc:has(> .p-toc__ttl:only-child)')){
      if(!toc.closest(protectedText)&&toc.textContent.trim()==='目次'&&
         !toc.querySelector('a,img,iframe,video'))toc.remove();
    }
  }
  if(host==='alfalfalfa.com'){
    removeBoxes('article.main_article .main_article_contents_inner > .social-list:has(li.social-fb a img)');
    for(const box of root.querySelectorAll('article.main_article .article_body > ul.manual-related#mainmore:has(> li.imageli > a img)')){
      if(box.closest(protectedText)||box.querySelector(posts+','+safeParts+',video,.prepared-video,iframe,blockquote,.res_info'))continue;
      const label=box.previousElementSibling;
      if(label?.matches('#related-title')&&!label.children.length&&label.textContent.trim()==='関連記事')label.remove();
      box.remove();
    }
    for(const box of root.querySelectorAll('[class*="daily-pv-summary-"]')){
      if(!box.querySelector('.war-article')||box.closest(protectedText))continue;
      // In a daily digest the publisher's summaries are the article itself.
      if(box.matches('article.main_article .article_body > *')&&box.querySelector('.war-article .summary-text')&&
         !box.parentElement.querySelector('.res_block,.t_b,[data-reader-post]'))continue;
      if(!box.querySelector(posts+',.site-feedback-card,video'))box.remove();
    }
  }
  if(host==='nwknews.jp'){
    removeBoxes('.article-footer .article-author,.random-article-box');
    // A long feature has one jump after each chapter. The site index
    // isn't part of the reader. Retain user quotes and real cross-links.
    for(const a of root.querySelectorAll('a[href$="#nwk-index"]')){
      const target=href(a);
      if(a.closest(protectedText)||a.children.length||!target||
         target.hostname!==url.hostname||target.pathname!==url.pathname||
         !/^↑\s*目次へ戻る$/.test(a.textContent.trim()))continue;
      const box=a.parentElement;
      a.remove();
      if(box&&box!==root&&box.matches('div,p')&&!box.children.length&&!box.textContent.trim())box.remove();
    }
    // This cross-promotion also occurs before the first post. Discard it
    // before requesting a thumbnail. Never delete a quoted example.
    for(const label of root.querySelectorAll('table b')){
      const box=label.closest('table');
      if(label.textContent.trim()==='厳選サイト様記事紹介'&&box.textContent.trim().length<90&&
         box.querySelector('img[alt="001"]')&&!box.closest(protectedText)&&
         !box.querySelector(posts+',video,iframe,.site-feedback-card'))box.remove();
    }
    for(const card of root.querySelectorAll('a[href]')){
      if(card.closest(safeParts+',blockquote')||card.querySelector('video,iframe,[data-reader-post]'))continue;
      const link=href(card);
      if(link?.hostname.replace(/^www\./,'')!==host||!/^\/archives\/\d+\.html$/.test(link.pathname))continue;
      const img=card.querySelector('img');
      if(!img||card.querySelectorAll('img').length!==1)continue;
      const count=card.querySelectorAll('span').length;
      const text=card.textContent.replace(/\s+/g,'');
      // Old snapshots retain these two inline templates, sometimes inside
      // the last reply. Remove only the linked card, never its parent post.
      if(link.pathname!==url.pathname && (
        (count>=8&&/(?:無料で読む|参加する|続きを読む)/.test(text)) ||
        (card.querySelectorAll('div').length>=8&&text.includes('連載')&&text.includes('無料')) ||
        (count>=15&&card.hasAttribute('aria-label')&&text.length>=24)
      ))card.remove();
      else if(link.pathname===url.pathname&&card.matches('ul>li>a:only-child')&&
              !card.closest(posts)&&count===1&&text.length<=32&&
              /\.gif(?:[?#]|$)/i.test(img.dataset.originalSrc||img.getAttribute('src')||''))card.remove();
    }
  }
  if(host==='itsoku.org'){
    for(const side of root.querySelectorAll('aside')){
      if(side.closest(protectedText)||side.querySelector('blockquote,video,iframe,[data-reader-post]'))continue;
      const card=side.querySelector(':scope > a[href]:only-child');
      if(card && card.querySelector('img') && card.querySelectorAll('span').length>=3 &&
         side.textContent.trim()===card.textContent.trim()&&
         /^(?:関連記事|別の記事|こちらもおすすめ)/.test(card.textContent.trim()))side.remove();
    }
  }
  // Remove the specific retail banner before downloading its picture;
  // an ordinary Amazon link inside a message is not a banner.
  if(host==='lifehack2ch.livedoor.biz'){
    for(const card of root.querySelectorAll('.blogbody .yahoo-ad1b')){
      if(card.closest(protectedText)||card.textContent.trim())continue;
      const link=card.querySelector(':scope > a[href]:only-child');
      const pic=link?.querySelector(':scope > img[src]:only-child');
      if(pic&&/^(?:www\.)?amazon\.(?:co\.)?jp$/.test(href(link)?.hostname)&&
         /(^|\.)(?:ssl-)?images-amazon\.com$/.test(href(pic,'src')?.hostname))card.remove();
    }
  }
  if(host==='akb48matomemory.com')removeBoxes('.antenna-text-list');
  if(host==='matometanews.com')removeBoxes('[id^="bottom-links"]');
  if(host==='crx7601.com')removeBoxes('.oj-external-rss-feed,.aoj-b-list');
  if(host==='toushichannel.net')removeBoxes('.bottom-link:has(.bottom-links)');
  if(host==='blog.esuteru.com'||host==='otakomu.jp')removeBoxes('.amz-card,.amazlet-box');
  // These hosts also put a whole affiliate component *inside* a reply.
  // Do not strip a product name used as prose, an untagged citation, its
  // containing paragraph, or any of the following messages.
  if(host==='lifehack2ch.livedoor.biz'||host==='2chcopipe.com'){
    const selector=host==='lifehack2ch.livedoor.biz'?'.blogbody .amz-card':'.AmaQuick-box';
    for(const card of root.querySelectorAll(selector)){
      if(card.closest(safeParts)||card.querySelector(posts+',.site-feedback-card,blockquote,video,iframe'))continue;
      const shop=host==='lifehack2ch.livedoor.biz';
      if(!card.querySelector(shop?'.amz-card-inner .amz-card-title':'.AmaQuick-info'))continue;
      const image=card.querySelector(shop?'.amz-card-inner a img':'.AmaQuick-image a img');
      if(!image)continue;
      const picture=href(image,'src');
      if(!picture||!/(?:^|\.)(?:media-amazon\.com|ssl-images-amazon\.com)$/.test(picture.hostname))continue;
      const links=Array.from(card.querySelectorAll('a[href]')).filter(a=>!a.closest('.AmaQuick-powered-date'));
      if(!links.length||!links.every(a=>/^(?:www\.)?amazon\.(?:co\.jp|jp)$/.test(href(a)?.hostname))||
         !links.some(a=>href(a).searchParams.has('tag')))continue;
      card.remove();
    }
  }
  if(['blog.esuteru.com','otakomu.jp','lifehack2ch.livedoor.biz'].includes(host)){
    // Affiliate merchandise inside a quotation does not make the entire
    // quotation an advertisement. Require publisher markup and tagged links.
    for(const card of root.querySelectorAll('blockquote .amz-card')){
      if(card.closest(safeParts+','+posts)||card.querySelector('video,iframe,.t_b,[data-reader-post],.site-feedback-card'))continue;
      const links=Array.from(card.querySelectorAll('a[href]'));
      if(!links.length||!links.every(a=>/^(?:www\.)?amazon\.co\.jp$/.test(href(a)?.hostname))||
          !links.some(a=>href(a).searchParams.has('tag')))continue;
      let prev=card.previousSibling;
      while(prev&&(prev.nodeType===3&&!prev.nodeValue.trim()||prev.nodeName==='BR'))prev=prev.previousSibling;
      // Some cards put a second tagged campaign link above the products.
      // Match that link alone. A quotation or reply beside it can be genuine.
      if(host==='blog.esuteru.com'&&prev?.matches?.('span,font,b,strong')&&
          !prev.querySelector('img,video,iframe,blockquote,code,pre,svg')&&
          !prev.closest(safeParts+','+posts)&&prev.querySelectorAll('a').length===1){
        const label=prev.querySelector('a[href]'),target=label&&href(label);
        const announcement=label?.textContent.normalize('NFKC').replace(/\s+/g,'');
        if(target&&/^(?:www\.)?amazon\.co\.jp$/.test(target.hostname)&&target.searchParams.has('tag')&&
            announcement===prev.textContent.normalize('NFKC').replace(/\s+/g,'')&&
            /^Kindleストア[-:・]?(?:.{0,28}セール|.{0,28}割引)(?:&キャンペーン)?はこちら$/.test(announcement))
          prev.remove();
      }
      if(host==='blog.esuteru.com'&&prev?.matches?.('span,font,b,strong')&&
          !prev.querySelector('img,video,a,iframe,blockquote,code')&&
          prev.textContent.length<120&&/(?:Kindle|セール|割引|クーポン|今すぐ購入|予約受付|[0-9０-９][円％%])/.test(prev.textContent))
        prev.remove();
      card.remove();
    }
  }
  if(host==='kasemato.net'){
    // Product catalogues can have a short introduction, a real quotation
    // and an author's follow-up. Remove only the tracked purchase entries.
    for(const a of root.querySelectorAll('.article-body a[onclick*="p_kndt_count"][onclick*="product_name"][href]')){
      const u=href(a);
      if(u?.hostname!=='www.amazon.co.jp'||!u.searchParams.has('tag')||a.closest(protectedText)||
         a.querySelector('video,iframe,.site-feedback-card,.t_b,.resBody'))continue;
      if([...a.querySelectorAll('img')].every(img=>/(^|\.)amazon(?:-adsystem)?\.com$|(^|\.)images-amazon\.com$/.test(href(img,'src')?.hostname)))a.remove();
    }
  }
  if(host==='blog.esuteru.com'){
    for(const img of root.querySelectorAll('img[src],img[data-src]')){
      const ad=['src','data-src','data-original'].some(k=>{
        const u=href(img,k);
        return u?.hostname==='mcgm.sakura.ne.jp' && /^\/sp_300x250\d*\.jpg$/i.test(u.pathname);
      });
      if(ad&&!img.closest(safeParts)){
        const a=img.closest('a');
        img.remove();
        if(a&&!a.textContent.trim()&&!a.querySelector('img,video'))a.remove();
      }
    }
  }
  const aggregators=new Set(['2ch-c.net','moudamepo.com','matomeantena.com','newmofu.doorblog.jp',
    'newpuru.doorblog.jp','owata.chann.net','tokkaban.com','matome-plus.com','yuukoku.net']);
  const special=['akb48matomemory.com','matometanews.com','crx7601.com','inazumanews2.com','rabitsokuhou.2chblog.jp'].includes(host);
  const candidates=[];
  const vip=host==='news23vip.livedoor.blog'||host==='blog.livedoor.jp'&&url.pathname.startsWith('/news23vip/');
  const older=[];
  for(const a of root.querySelectorAll('a[href]')){
    if(a.closest(safeParts))continue;
    const u=href(a);
    if(!u)continue;
    const h=u.hostname.replace(/^www\./,'');
    const post=a.closest(protectedText);
    if(!post&&((/^(?:twitter|x)\.com$/.test(h)&&/^\/(?:intent\/tweet|share)\/?$/.test(u.pathname)&&
           (a.querySelector('img[alt="ツイート"],img[alt="Tweet"]')||a.matches('.twitter-share-button')))||
       (h==='b.hatena.ne.jp' && (/^\/entry(?:\/|$)/.test(u.pathname)||a.matches('.hatena-bookmark-button')))||
       (h==='mixi.jp'&&u.pathname==='/share.pl')||
       (h==='google.com'&&u.pathname==='/preferences/favorites')||
       (h==='news4vip.livedoor.biz'&&u.pathname==='/nsq.html')||
       (h==='matometanews.com'&&u.pathname==='/antena.html')||
       (h===host&&/^\/(?:[\w-]+\/)?archives\/cat_\d+\.html$/.test(u.pathname)))){
      a.remove(); continue;
    }
    if(host==='otakomu.jp' && h==='dlaf.jp' && u.pathname.includes('/dlaf/') && !a.closest(posts)){
      const block=a.closest('blockquote');
      if(block&&!block.querySelector('video,iframe[src*="youtube"],img.pict,blockquote.twitter-tweet,[data-reader-post]') &&
         block.querySelectorAll('a[href*="dlaf.jp/"]').length>=2 && block.querySelector('.amazlet-box,img.target_type,iframe[src*="chobit.cc"]')){
        block.remove();
      }else a.remove();
      continue;
    }
    if(vip && !post && ((h==='blog.livedoor.jp' && /^\/news23vip\/archives\/\d+\.html$/.test(u.pathname)) ||
        (h==='news23vip.livedoor.blog'&&/^\/archives\/\d+\.html$/.test(u.pathname))))older.push(a);
    if(aggregators.has(h) && !a.querySelector('video,iframe') && a.textContent.trim().length>=6)candidates.push(a);
  }
  if(older.length>=3){
    for(const divider of root.querySelectorAll('hr')){
      if(divider.closest(protectedText))continue;
      const following=older.filter(a=>divider.compareDocumentPosition(a)&Node.DOCUMENT_POSITION_FOLLOWING);
      if(following.length<3)continue;
      for(const a of following)if(!a.querySelector('video,iframe,img'))a.remove();
      break;
    }
  }
  for(const a of candidates){
    const post=a.closest(protectedText);
    if(post){
      // Some templates insert a whole link farm *inside* a reply. Remove the
      // group only when several aggregator anchors have no intervening prose.
      if(!special||candidates.length<3)continue;
      let box=a.parentElement;
      const header=host==='akb48matomemory.com'&&a.closest('.t_b > .t_h.t_i');
      const minimum=header?2:3;
      while(box && box!==post && box.querySelectorAll('a[href]').length<minimum)box=box.parentElement;
      if(!box||box===post||box.querySelector('video,iframe,img,.site-feedback-card'))continue;
      const links=[...box.querySelectorAll('a[href]')];
      if(links.length<minimum||!links.every(x=>candidates.includes(x)))continue;
      const rest=box.cloneNode(true);
      for(const link of rest.querySelectorAll('a'))link.remove();
      if(rest.textContent.trim().length<=8)box.remove();
    }else if((special&&candidates.length>=2)||candidates.length>=3||a.closest('.bottom-links,.rss,.related-articles,.antenna-text-list')){
      if(!a.querySelector('img,video'))a.remove();
    }
  }
}

// A label attached to a link directory inside the article is local. Leave the
// following section (and any captions, readers or source citations) intact.
function removeInlineIndex(label,base){
  if(!/^(?:関連(?:記事|ニュース)|おすすめ記事|人気記事|最新記事一覧|ランキング)[:：]?$/.test(label.textContent.trim())||
     label.querySelector('a,img,iframe,video'))return;
  let node=label.nextElementSibling;
  const group=[];
  while(node){
    if(node.tagName==='BR'){node=node.nextElementSibling;continue;}
    if(!node.matches('a[href]')||node.querySelector('img,video,iframe')||
       node.closest('[data-reader-post],[data-reader-head],.ent_res,.site-feedback-card,blockquote'))break;
    let u;
    try{
      const origin=new URL(base,location.href);
      u=new URL(node.getAttribute('href'),origin);
      if(u.origin!==origin.origin||u.href===origin.href||
         !/^\/(?:list(?:\.html)?\/?$|(?:archives|articles?|entry|news)\/\d+(?:\.html)?\/?$)/i.test(u.pathname))break;
    }catch{break;}
    if(!node.textContent.trim()||node.textContent.trim().length>170)break;
    group.push(node);node=node.nextElementSibling;
  }
  if(!group.length)return;
  label.remove();
  for(const anchor of group)anchor.remove();
}

// Older GOSSIP snapshots sometimes used the "Comment" jump link above
// the article as the start of reader feedback. Correct their *display*
// only. A short reaction, or an identical message in a real comment list,
// is not enough evidence to merge two contributions.
function removeLegacyForumCopies(root,article){
  const proof=article?.comment_stats;
  if(proof?.kind!=='gossip1'||proof.primary!==0||proof.expected!==0||
     proof.marker!=='Comment'||!(proof.marker_items>0)||proof.marker_items!==proof.appended||
     article.site_feedback?.length)return;
  let host;
  try{host=new URL(article.original_url||article.url).hostname.toLowerCase();}catch{return;}
  if(!/^(?:www\.)?gossip1\.net$/.test(host))return;
  const section=root.querySelector('.site-feedback-section:not([data-reader-feedback])');
  if(!section)return;
  const cards=section.querySelectorAll('.site-feedback-card');
  if(!cards.length||cards.length!==proof.appended)return;
  const compact=t=>String(t||'').normalize('NFKC').replace(/[\s\u200b\u2060\ufeff]/g,'');
  const stamp=/\d{2,4}\/\d{1,2}\/\d{1,2}(?:\(.{1,5}?\))?\d{1,2}:\d{2}:\d{2}(?:\.\d+)?/;
  const byTime=new Map();
  for(const post of root.querySelectorAll('[data-gossip-reply-unit]')){
    if(post.closest('.site-feedback-section'))continue;
    const full=compact(post.textContent);
    const time=full.match(stamp)?.[0];
    if(!time)continue;
    if(!byTime.has(time))byTime.set(time,[]);
    byTime.get(time).push({full,post});
  }
  let kept=cards.length;
  for(const el of cards){
    if(el.matches('[data-comment-number]')||el.querySelector('img,video,a,iframe,blockquote'))continue;
    const body=el.querySelector('.site-feedback-body')?.textContent||'';
    const key=compact(body),time=key.match(stamp)?.[0];
    if(!time||key.length<time.length+6)continue;
    const matched=byTime.get(time)?.some(({full,post})=>{
      if(full.includes(key))return true;
      // Expanded media URLs no longer appear as text. Only treat those as
      // identical when a media element survives in the very same post.
      if(!post.querySelector('img,video,.prepared-video,.youtube-inline-card'))return false;
      const words=compact(body.replace(/https?:\/\/[0-9a-zA-Z._%/+~$@:#?&!=,-]+/g,''));
      return words!==key&&words.length>=time.length+6&&full.includes(words);
    });
    if(matched){el.remove();kept--;}
  }
  if(!kept)section.remove();
  else if(kept<cards.length){
    section.dataset.extractedComments=String(kept);
    const title=section.querySelector('.site-feedback-heading');
    if(title)title.textContent='コメント ('+kept+')';
  }
}

// A header thumbnail is often a copy of an image in a later post. Attribute
// a photo to its actual reply. Two separate authors can cite the same URL.
// These are Livedoor page numbers, not the WordPress ?p=<article> form.
// A legacy named target has no destination. URL(null,base) used to
// turn it into a live link to a fictitious /archives/null story.
// Retain the named target, its text, and any images on broken links.
// The first-reply repair and the X expander can insert fresh links after
// the first cleanup. Discard verified sales destinations, not the message,
// ordinary source links or the reader's pictures.
function stripRestoredOffers(root){
  // Restored fragments may keep the ad identifiers after their scripts and
  // classes have gone. An ordinary <ins> is an editorial insertion.
  for(const slot of root.querySelectorAll('ins[data-ad-client][data-ad-slot]')){
    if(slot.attributes.length!==2||!/^ca-pub-\d{16}$/.test(slot.dataset.adClient)||
       !/^\d{10}$/.test(slot.dataset.adSlot)||slot.childNodes.length||
       slot.closest('pre,code,blockquote,.site-feedback-card,.site-feedback-body,.comment-body,[itemprop="comment"]'))continue;
    let box=slot.parentElement;
    slot.remove();
    // Only the anonymous center or the two nested empty divs from a pair.
    for(let depth=0;depth<2&&box&&box!==root;depth++){
      if(!box.matches('center,div')||box.hasAttributes()||
         [...box.childNodes].some(n=>n.nodeType!==3||/[^\t\n\r ]/.test(n.data)))break;
      const parent=box.parentElement;
      box.remove();
      box=parent;
    }
  }
  const candidates='a[href*="amazon" i],a[href*="amzn." i],a[href*="rakuten.co.jp" i]';
  for(const a of root.querySelectorAll(candidates)){
    const owner=a.closest('[data-reader-post],.t_b,.x-static-text,.site-feedback-body,[data-required-reply="1"],.resBody,.res_body');
    if(!owner||a.querySelector('img,video,iframe,audio,svg,picture,.prepared-video,[data-reader-post]'))continue;
    let u;
    try{u=new URL(a.href)}catch{continue}
    const h=u.hostname.replace(/^www\./,'');
    const tagged=/^amazon\.(?:co\.jp|com)$/.test(h)&&
      ([...u.searchParams.keys()].some(k=>/^(?:tag|ascsubtag|linkCode)$/i.test(k))||
        /^\/(?:o|exec\/obidos)\/ASIN\/[\da-z]{10}\/[\w-]+-\d\d(?:\/|$)/i.test(u.pathname));
    if(!tagged&&!/^(?:link\.amazon|amzn\.to|amzn\.asia|(?:hb\.afl|affiliate)\.rakuten\.co\.jp)$/.test(h))continue;
    const label=a.textContent.trim();
    const raw=/^https?:\/\/(?:www\.)?(?:link\.amazon|amzn\.to|amzn\.asia|amazon\.(?:co\.jp|com)|(?:hb\.afl|affiliate)\.rakuten\.co\.jp|t\.co)\/\S+$/i.test(label);
    if(!label||raw&&!owner.closest('.site-feedback-card')&&owner.textContent.trim()!==label)a.remove();
    else a.replaceWith(...a.childNodes);
  }
}

function isReaderStoreCitation(a){
  if(!a.closest('[data-reader-post],.site-feedback-body')||a.children.length||
     a.closest('[rel~="sponsored" i],.ads,.affiliate,[data-ad]'))return false;
  try{
    const u=new URL(a.href);
    if(u.protocol!=='https:'||u.port||u.username||u.password||u.hash)return false;
    if(u.hostname==='search.rakuten.co.jp'&&a.textContent.trim()===a.href)
      return /^\/search\/(?:event|mall)\/[^/]+\/?$/.test(u.pathname)&&(!u.search||/^\?ev=\d{1,6}$/.test(u.search));
    return /^(?:www\.)?amazon\.co\.jp$/.test(u.hostname)&&!u.search&&
      /^\/dp\/[0-9A-Z]{10}\/?$/.test(u.pathname)&&!!a.textContent.trim()&&
      !/(?:割引|購入|注文|セール|クーポン|こちら|今すぐ|最安|予約|特価|還元|買う|ポイント)/.test(a.textContent);
  }catch{return false}
}

// A literal inner product in this publisher's math replies was parsed as
// an unknown element. Reinsert only the original token as inert text.
function restoreInnerProductText(root,base,html){
  if(!html||!html.includes('内積')||!/<[a-z]\w{0,6},[a-z]\w{0,6}>\s*=\s*[-+]?\d/.test(html))return;
  try{if(new URL(base).hostname.replace(/^www\./,'')!=='matometanews.com')return;}catch{return;}
  const tokens=new Set(html.match(/<[a-z]\w{0,6},[a-z]\w{0,6}>(?=\s*=\s*[-+]?\d)/g));
  if(tokens.size>16)return;
  for(const token of tokens){
    const key=token.slice(1,-1);
    for(const node of root.querySelectorAll(CSS.escape(key))){
      if(node.localName!==key||node.attributes.length||node.closest('a,pre,code,script,style,nav,aside,.site-feedback-card,.comment-body')||
         !/^\s*=\s*[-+]?\d/.test(node.firstChild?.nodeValue||'')||
         !node.parentElement?.textContent.includes('内積'))continue;
      node.replaceWith(node.ownerDocument.createTextNode(token),...node.childNodes);
    }
  }
}

// Older articles lost the publisher's "hidden" class during sanitization.
// Limit the display repair to the known two-span shape, origin, URL and
// headline. Never strip an ordinary link or a reader's discussion of it.
// These mastheads survive the publisher's mobile templates. Never search
// through reply text, quoted material or the comment thread for a match.
function removeRepeatedReaderLead(root,base,title){
  let page;
  try{page=new URL(base);}catch{return;}
  const host=page.hostname.replace(/^www\./,'');
  if(!['nwknews.jp','kanasoku.info','kyousoku.net'].includes(host))return;
  const head=root.querySelector('[data-reader-head]');
  if(!head)return;
  const inside='a,blockquote,pre,code,.t_b,.site-feedback-section,.site-feedback-card,.comment-body,[data-reader-post],[data-reader-head]';
  const extra=el=>[...el.childNodes].some(n=>n.nodeType===3&&n.textContent.trim());
  if(host==='nwknews.jp'){
    for(const list of root.querySelectorAll('ul')){
      if(!(list.compareDocumentPosition(head)&Node.DOCUMENT_POSITION_FOLLOWING)||
         list.contains(head)||list.closest(inside)||extra(list)||list.children.length!==2)continue;
      const paths=new Set();
      for(const [index,li] of [...list.children].entries()){
        const link=li.firstElementChild;
        if(!li.matches('li')||li.childElementCount!==1||extra(li)||
           !link?.matches('a[href][title]')||link.childElementCount)break;
        const label=link.title.trim(),text=link.textContent.trim();
        if(!label||text!==(index?label+' >':'< '+label))break;
        try{
          const target=new URL(link.getAttribute('href'),base);
          if(target.origin!==page.origin||target.search||target.hash||
             target.pathname===page.pathname||!/^\/archives\/\d+\.html$/.test(target.pathname))break;
          paths.add(target.pathname);
        }catch{break;}
      }
      if(paths.size===2){list.remove();return;}
    }
    return;
  }
  const previous=node=>{
    let n=node.previousSibling;
    while(n?.nodeType===3&&!n.textContent.trim())n=n.previousSibling;
    return n;
  };
  const prior=previous(head),headline=String(title||'').trim();
  if(headline.length<12||!prior?.matches||prior.closest(inside))return;
  if(host==='kanasoku.info'&&prior.matches('br')){
    // Removing a template comment may have split the title into text nodes.
    const lines=[];
    for(let n=prior.previousSibling;n;n=n.previousSibling){
      if(n.nodeType!==3)return;
      lines.push(n);
    }
    if(lines.reverse().map(n=>n.textContent).join('').trim()===headline){
      for(const n of lines)n.remove();
      prior.remove();
    }
  }
  if(host==='kyousoku.net'&&prior.matches('dd')&&!previous(prior)&&
     prior.children.length===3&&!extra(prior)){
    const [line,br,photo]=prior.children;
    const key=s=>s.trim().replace(/[・…]+$/u,'').replace(/([！!？?])\1+/gu,'$1');
    if(line.matches('span')&&!line.childElementCount&&br.matches('br')&&photo.matches('img')&&
       key(headline).length>=12&&key(line.textContent)===key(headline)){
      line.remove();br.remove();
    }
  }
}

function removeStoredShareLabel(root,base,title){
  if(!base||!title)return;
  let host;
  try{host=new URL(base).hostname;}catch{return;}
  if(!['ideal2ch.livedoor.biz','waranote.livedoor.biz'].includes(host))return;
  for(const address of root.querySelectorAll('div.matome-normal-flow > span.matome-normal-flow:first-child')){
    if(address.childElementCount||address.textContent.trim()!==base)continue;
    const box=address.parentElement,caption=address.nextElementSibling;
    if(box.childElementCount!==2||!caption?.matches('span.matome-normal-flow')||
       caption.childElementCount||caption.textContent.trim()!==title.trim())continue;
    if([...box.childNodes].some(n=>n.nodeType===3 && n.textContent.trim()))continue;
    if(box.closest('a,blockquote,pre,code,.t_b,.site-feedback-section,.site-feedback-card,.comment-body,[data-reader-post],[data-reader-head]'))continue;
    box.remove();
  }
}

function cleanStoredArticleLinks(root,base){
  for(const a of root.querySelectorAll('a[href]')){
    const raw=a.getAttribute('href').trim();
    if(a.hasAttribute('name')&&raw.endsWith('/null')&&!a.textContent.trim()&&!a.children.length){
      try{if(new URL('null',base).href===raw){a.removeAttribute('href');continue}}catch{}
    }
    if(!raw){a.removeAttribute('href');continue}
    if(/^https?:\/\//i.test(raw)||raw.startsWith('#'))continue;
    // A publisher typo in a direct clip is recoverable without guessing
    // a destination. Accept only the exact video CDN and plain MP4 link.
    if(/^htttps:\/\/video\.twimg\.com\/(?:ext_tw_video|amplify_video)\/[a-z0-9_./-]+\.mp4(?:\?[^#\s]*)?$/i.test(raw)){
      const target=raw.replace(/^htttps:/i,'https:');
      a.setAttribute('href',target);
      if(!a.children.length&&a.textContent.trim()===raw)a.textContent=target;
      continue;
    }
    try{
      if(/^https?:$/.test(new URL(raw,base).protocol))continue;
    }catch{}
    a.removeAttribute('href');
  }
}

function isPublisherListing(raw){
  try{
    const u=new URL(raw),host=u.hostname.replace(/^www\./,'');
    if(host==='blog.esuteru.com'&&/^\/(?:lite\/)?archives\/[0-9]+\/comments(?:\/|$)/.test(u.pathname))return true;
    return ['negisoku.com','rabitsokuhou.2chblog.jp'].includes(host)&&u.pathname==='/'&&
      /^\d+$/.test(u.searchParams.get('p')||'')&&
      [...u.searchParams.keys()].every(k=>k==='p'||/^(?:utm_|ref$|referrer$|fbclid$|gclid$|yclid$|from$)/i.test(k));
  }catch{return false}
}
// An author sometimes puts a lead image before the number, or attaches
// photographs below the date in the header. Formatting a mixed node with
// replaceChildren would otherwise destroy the picture and its zoom link.
function splitReaderHeaderPhotos(root){
  for(const h of root.querySelectorAll('[data-reader-head]')){
    const imgs=[...h.querySelectorAll('img,.prepared-image-fallback')];
    if(!imgs.length||h.querySelector('iframe,video,blockquote,.prepared-video,.x-static-card'))continue;
    const walker=document.createTreeWalker(h,NodeFilter.SHOW_TEXT);
    let first=null,last=null,headline='';
    while(walker.nextNode()){
      const node=walker.currentNode;
      // A visible retry message belongs to the picture, not to the name or ID.
      if(node.parentElement.closest('.prepared-image-fallback'))continue;
      headline+=node.textContent;
      if(!node.textContent.trim())continue;
      if(!first)first=node;
      last=node;
    }
    const text=headline.trim(),num=/^(?:[>＞]{1,2}\s*)?(\d{1,6})\b/.exec(text)?.[1];
    if(!first||!num||text.length>260||(h.dataset.readerNumber&&h.dataset.readerNumber!==num))continue;
    const leading=[],trailing=[];
    for(const img of imgs){
      const anchor=img.closest('a');
      const unit=anchor&&h.contains(anchor)&&(!anchor.textContent.trim()||
        (img.matches('.prepared-image-fallback')&&anchor.textContent.trim()===img.textContent.trim()))?anchor:img;
      if((unit.compareDocumentPosition(first)&Node.DOCUMENT_POSITION_FOLLOWING))leading.push(unit);
      else if((last.compareDocumentPosition(unit)&Node.DOCUMENT_POSITION_FOLLOWING))trailing.push(unit);
    }
    if(leading.length+trailing.length!==imgs.length)continue;
    const body=h.nextElementSibling;
    if(trailing.length&&(!body||body.dataset.readerPost!==h.dataset.readerHead))continue;
    h.before(...new Set(leading));
    if(trailing.length)body.prepend(...new Set(trailing));
    h.dataset.readerNumber=num;
    h.classList.add('reply-meta');
    h.textContent=text.replace(/\s+/g,' ');
  }
}
function xStatusId(url) {
  if(!url)return '';
  try{
    const u=new URL(url);
    if(!/^https?:$/.test(u.protocol)||u.username||u.password||u.port||
       !/^(?:(?:www|mobile|m)\.)?(?:twitter|x)\.com$/.test(u.hostname))return '';
    return u.pathname.match(/^\/(?:[\w]+|i\/web)\/status(?:es)?\/(\d{1,22})(?:\/|$)/i)?.[1]||'';
  }catch{return '';}
}

// Blockquotes automatically close a paragraph. Some publishers end the
// numbered paragraph with the same bare URL and put the embed just outside.
// Require a direct continuation and the same post, never cross another reply.
function joinDetachedReaderQuotes(root,storedOnly=false){
  for(const quote of root.querySelectorAll('[data-reader-post] + :is(blockquote,.x-static-card)')){
    const post=quote.previousElementSibling;
    const scope=readerMediaOwner(quote);
    if(storedOnly&&!quote.matches('.x-static-card'))continue;
    if(!post.matches('div,section,article,p')||
       (scope&&!(scope===root&&scope.matches('[data-required-reply="1"]:not([data-reader-post],.site-feedback-card)'))&&
        !(scope===post.parentElement&&scope.matches('[data-raw-first-reply="1"]')))||
       quote.closest('.site-feedback-section')||quote.querySelector('[data-reader-post],[data-reader-head]'))continue;
    if(quote.matches('blockquote')&&!quote.matches('.twitter-tweet,[data-x-embed-preserve="1"]'))continue;
    const id=xStatusId(quote.dataset.xStaticUrl||quote.querySelector(':scope > a:last-child')?.href);
    const p=quote.querySelector(':scope > p');
    if(!id||!p?.textContent.trim()||xStatusId(p.textContent.trim())===id)continue;
    let n=quote.previousSibling;
    while(n&&(n.nodeType===8||n.nodeType===3&&!n.data.trim()))n=n.previousSibling;
    if(n!==post)continue;
    const link=[...post.querySelectorAll('a[href]')].at(-1);
    const old=link?.closest('.x-static-card');
    if(!link||xStatusId(link.href)!==id||readerMediaOwner(link)!==post||
       (old&&!old.matches('.x-static-fallback')))continue;
    const anchor=old||link;
    const label=old?.querySelector(':scope>p')?.textContent||link.textContent;
    if(/\s/.test(label.trim())||xStatusId(label.trim())!==id||anchor.querySelector('img,video,iframe,.prepared-video,.prepared-image-fallback'))continue;
    const trailing=document.createRange();trailing.selectNodeContents(post);trailing.setStartAfter(anchor);
    const after=trailing.cloneContents();
    if(after.textContent.trim()||after.querySelector('img,picture,video,iframe,blockquote,.prepared-video,hr'))continue;
    // On a paragraph, readerMediaMarkup converts the container to a div
    // once the native quotation has become a static block.
    // Never place a block inside the original link's strong/span wrappers.
    if(anchor.dataset.requiredMedia==='1')quote.dataset.requiredMedia='1';
    anchor.remove();
    post.append(quote);
  }
}

// The last *own* permalink carries a native embed's publication date.
// Other links in its paragraph can point to the same third-party status
// from many distinct posts. Keep a single representation per reply.
function dedupeReaderStatuses(root,scoped){
  joinDetachedReaderQuotes(root,true);
  const seen=new Map();
  const selector='.x-static-card,[data-tweet-id],blockquote.twitter-tweet,[data-x-embed-preserve="1"]';
  for(const card of root.querySelectorAll(selector)){
    if(!root.contains(card)||card.matches('video,.prepared-video')||
        (!card.matches('.x-static-card')&&card.closest('.x-static-card')))continue;
    const supplied=card.dataset.tweetId;
    let id=xStatusId(card.dataset.xStaticUrl)||(/^\d{1,22}$/.test(supplied||'')?supplied:'');
    if(!id){
      for(const link of [...card.querySelectorAll('a[href]')].reverse()){
        if(card.matches('blockquote')&&link.closest('blockquote')!==card)continue;
        id=xStatusId(link.href);
        if(id)break;
      }
    }
    id=id||xStatusId(card.getAttribute('cite'));
    if(!id)continue;
    const key=scoped(card,id),old=seen.get(key);
    if(!old){seen.set(key,card);continue;}
    if(old.contains(card))continue;
    const rank=n=>n.matches('.x-static-card:not(.x-static-fallback)')?4:
      n.querySelector('p')?.textContent.trim()?3:n.querySelector('img,.prepared-video,video')?2:1;
    const keep=rank(card)>rank(old)?card:old,extra=keep===card?old:card;
    if(keep.matches('blockquote')&&extra.matches('blockquote')){
      const sources=new Set([...keep.querySelectorAll('img')].map(readerPhotoSource));
      for(const image of extra.querySelectorAll('img')){
        const src=readerPhotoSource(image);
        if(src&&!sources.has(src)){sources.add(src);keep.append(image);}
      }
    }
    seen.set(key,keep);
    extra.remove();
  }
}
function readerMediaOwner(el){
  const owner=el.closest('[data-reader-post],.site-feedback-card') ||
    el.closest('[data-gossip-reply-unit],[data-required-reply="1"],.resHtml,.resBody,.t_b');
  if(owner?.matches('[data-raw-first-reply="1"]')){
    const head=owner.querySelector('[data-reader-head="1"]');
    // Older saved snapshots occasionally include the article lead twice,
    // once outside and once just inside the restored first message.
    if(head && (el.compareDocumentPosition(head)&Node.DOCUMENT_POSITION_FOLLOWING))return null;
  }
  return owner;
}
function readerMediaKeys(scopes=new WeakMap()){
  let next=0;
  return (el,id)=>{
    const owner=readerMediaOwner(el);
    if(!owner)return 'article|'+id;
    if(!scopes.has(owner))scopes.set(owner,++next);
    return scopes.get(owner)+'|'+id;
  };
}
function readerPhotoSource(img){
  // Two different animations can share the same poster. An optimized display
  // URL is also transient, so compare the original before any lazy loading.
  return img.dataset.preparedGif||img.dataset.hoverGifSrc||img.dataset.originalSrc||
    img.getAttribute('data-original')||img.getAttribute('data-src')||img.getAttribute('data-lazy-src')||
    img.getAttribute('src')||img.currentSrc||'';
}
// A restored first reply can enclose the publisher's continuation. Its
// inner post and outer wrapper have distinct owners, even for the same
// image. Preserve the stored article and merge only the two known seams.
function collapseFirstReplyPhotos(root,still){
  const shellSelector='[data-raw-first-reply="1"][data-required-reply="1"]';
  const excluded='figure,figcaption,blockquote,aside,button,[hidden],[aria-hidden="true"],[data-reader-head],'+
    '.site-feedback-section,.site-feedback-card,.prepared-video,.youtube-inline-card,.x-static-card,.instagram-static-card';
  function imageLink(img){
    const a=img.parentElement;
    if(!a?.matches('a[href][data-required-media="1"]')||a.childElementCount!==1||a.textContent.trim()||
        a.matches('[id],[name],[role],[aria-label],[download],[class]')||
        img.matches('[id],[title],[role],[aria-label],[class],[usemap],[srcset]')||
        !/^(?:no title)?$/i.test(a.title.trim())||!/^(?:no title)?$/i.test(img.alt.trim()))return null;
    return a;
  }
  function adjacent(shell,first,last,link,preview){
    const walker=document.createTreeWalker(shell,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT);
    walker.currentNode=first;
    let more=false;
    for(let budget=32;budget>0;budget--){
      const node=walker.nextNode();
      if(!node)return false;
      if(node===last)return preview||more;
      if(node===link)continue;
      if(node.nodeType===Node.TEXT_NODE){
        if(node.data.trim())return false;
      }else if(!more&&node.matches('a[name="more"]')&&node.attributes.length===1&&!node.hasChildNodes()){
        more=true;
      }else if(!node.matches('br,b,div,span')||node.attributes.length)return false;
    }
    return false;
  }
  for(const shell of root.querySelectorAll(shellSelector)){
    const photos=shell.querySelectorAll('img');
    for(let i=1;i<photos.length;i++){
      const first=photos[i-1],last=photos[i];
      if(!shell.contains(first)||!last.parentElement?.matches('a[data-required-media="1"]'))continue;
      const key=still(first);
      if(!key||key!==still(last)||readerMediaOwner(last)!==shell||
          !readerMediaOwner(first)?.matches('[data-reader-post]')||first.closest(shellSelector)!==shell||
          first.closest(excluded)||last.closest(excluded))continue;
      const preview=first.matches('.direct-image-preview:not([id],[title],[role],[aria-label])')&&first.alt==='リンク先画像';
      const a=preview?first.previousElementSibling:imageLink(first),b=imageLink(last);
      if(!a||!b||!/^https?:\/\//i.test(b.getAttribute('href'))||a.getAttribute('href')!==b.getAttribute('href')||
          (preview&&(!a.matches('a[data-direct-image-expanded="1"][data-required-media="1"]')||!a.textContent.trim()))||
          !adjacent(shell,first,last,b,preview))continue;
      // Leave both the source text and a photo link when a generated preview
      // precedes the publisher image. Otherwise keep the original first link.
      if(preview)first.remove();
      else b.remove();
    }
  }
}
// A publisher may put the exact same still next to a generated card.
// Compare the immutable file, not a resized thumbnail or the host name.
// Keep every source link and never cross prose, captions or reply boundaries.
function collapseAdjacentPosters(root){
  function neighbour(card,step){
    let n=card[step];
    while(n && ((n.nodeType===3&&!n.textContent.trim())||n.nodeName==='BR'))n=n[step];
    if(n?.nodeType!==1)return null;
    if(n.matches('img'))return n;
    if(n.matches('a[href]')&&!n.textContent.trim()&&n.childElementCount===1)
      return n.querySelector(':scope > img');
    return null;
  }
  function still(img){
    if(!img||img.dataset.preparedGif||img.dataset.hoverGifSrc||img.dataset.gifClickMode)return '';
    const key=readerPhotoSource(img);
    return /^\/prepared\/assets\/[a-f0-9]{64}\.(?:jpe?g|png|webp)$/i.test(key)?key:'';
  }
  collapseFirstReplyPhotos(root,still);
  function label(link,card){
    try{
      const u=new URL(link.getAttribute('href'));
      if(!/^https?:$/.test(u.protocol)||u.username||u.password||u.port)return '';
      if(card.matches('.youtube-inline-card')){
        const id=card.dataset.youtubeId;
        if(/^[\w-]{11}$/.test(id)&&(
            (/^(?:www\.)?youtube\.com$/.test(u.hostname)&&u.pathname==='/watch'&&u.searchParams.get('v')===id)||
            (u.hostname==='youtu.be'&&u.pathname==='/'+id)))return 'YouTubeで開く';
      }else if(card.matches('.prepared-video')){
        if(card.dataset.videoKey&&readerVideoTarget(u.href)?.key===card.dataset.videoKey)return '元の動画を開く';
      }else if(u.hostname==='pbs.twimg.com'&&u.pathname.startsWith('/media/'))return '元画像を開く';
    }catch{}
    return '';
  }
  for(const card of root.querySelectorAll('.youtube-inline-card,.prepared-video,.x-static-card')){
    if(card.closest('a,figure,figcaption,.site-feedback-section,[hidden],[aria-hidden="true"]'))continue;
    const candidates=card.matches('.x-static-card')?':scope > img':
      ':scope > button:is(.youtube-inline-thumb,.prepared-video-play) > img';
    const keys=new Set([...card.querySelectorAll(candidates)].map(still).filter(Boolean));
    if(!keys.size)continue;
    for(const step of ['previousSibling','nextSibling']){
      const img=neighbour(card,step);
      if(!img||!keys.has(still(img))||readerMediaOwner(card)!==readerMediaOwner(img)||
         img.hasAttribute('id')||img.hasAttribute('title')||
         !/^(?:YouTube|動画サムネイル?)?$/i.test(img.alt.trim()))continue;
      const link=img.parentElement;
      if(link?.matches('a[href]')){
        const text=label(link,card);
        if(text)img.replaceWith(text);
      }else if(card.matches('.youtube-inline-card')&&!img.hasAttribute('data-required-media')){
        img.remove();
      }
    }
  }
}
function retainReaderPhotos(root,canonical,scoped){
  const owned=new Set(),seen=new Set(),others=[];
  const cards=new WeakMap();
  function discard(img){
    const anchor=img.parentElement;
    img.remove();
    if(anchor?.matches('a')&&!anchor.textContent.trim()&&!anchor.querySelector('img,video,audio,iframe,svg')&&
       !anchor.hasAttribute('id')&&!anchor.hasAttribute('name')&&!anchor.matches('[data-reader-post]'))
      anchor.remove();
  }
  for(const img of root.querySelectorAll('img')){
    if(!root.contains(img)||img.closest('.prepared-video,.youtube-inline-card,.site-feedback-emoji,.emoji,[data-reader-emoji]'))continue;
    const key=canonical(readerPhotoSource(img));if(!key)continue;
    const card=img.closest('.x-static-card,.instagram-static-card,[data-instagram-post-url]');
    if(card){
      if(!cards.has(card))cards.set(card,new Set());
      if(cards.get(card).has(key))discard(img);
      else cards.get(card).add(key);
      continue;
    }
    if(img.matches('.direct-image-preview')){
      const next=img.nextElementSibling;
      if(next?.matches('.x-static-card,.instagram-static-card')&&
         Array.from(next.querySelectorAll('img:not(.prepared-video img)')).some(n=>canonical(readerPhotoSource(n))===key)){
        // Keep the resolved photo with its quotation. Never match a
        // neighbouring numbered reply or a clip's poster.
        const link=img.previousElementSibling;
        if(link?.matches('a[data-direct-image-expanded="1"]')&&!link.childElementCount&&
           /^https?:\/\/\S+$/i.test(link.textContent.trim())&&canonical(link.href)===key)link.remove();
        discard(img);continue;
      }
    }
    const identity=scoped(img,key);
    if(seen.has(identity)){discard(img);continue}
    seen.add(identity);
    if(img.closest('[data-reader-post],.resHtml,.resBody,.t_b,[data-gossip-reply-unit]'))owned.add(key);
    else if(!readerMediaOwner(img)&&!img.closest('blockquote,figcaption,aside'))others.push([img,key]);
  }
  for(const [img,key] of others){
    if(owned.has(key)&&img.dataset.requiredMedia!=='1'&&!img.closest('figure')?.querySelector('figcaption'))
      discard(img);
  }
}
function pruneReaderImgurLinks(root,canonical,scoped){
  const resolved=new Set();
  for(const img of root.querySelectorAll('img')){
    const key=canonical(readerPhotoSource(img));
    if(key.startsWith('imgur:'))resolved.add(scoped(img,key));
  }
  if(!resolved.size)return;
  for(const a of root.querySelectorAll('a[href]')){
    if(a.querySelector('img,video,iframe')||a.closest('.x-static-card,.instagram-static-card'))continue;
    const key=canonical(a.getAttribute('href')||'');
    if(!key.startsWith('imgur:')||!resolved.has(scoped(a,key)))continue;
    const t=String(a.textContent||'').replace(/\s+/g,' ').trim();
    if(!t||/^https?:\/\/\S+$/i.test(t)||/^(?:Imgur画像|View post on imgur\.com)$/i.test(t))a.remove();
  }
}

// The masthead is not a fallback headline on blogs which publish both as h1.
// Keep original spelling and emphasis. Fold width and space only for matching.
const readerSiteAliases={
  'alfalfalfa.com':'アルファルファモザイク＠ネットニュースのまとめ',
  'news4vip.livedoor.biz':'【2ch】ニュー速クオリティ',
  'gahalog.2chblog.jp':'ガハろぐNewsヽ(･ω･)/ｽﾞｺｰ',
  'michaelsan.livedoor.biz':'もみあげチャ〜シュ〜',
  'usi32.com':'うしみつ-5chまとめ-',
  'squallchannel.com':'スコールちゃんねる｜２ちゃんまとめブログ',
  'akb48matomemory.com':'NEWSまとめもりー｜2chまとめブログ',
  'world-fusigi.net':'不思議.net - 5ch(2ch)まとめサイト',
  '2logch.com':'２ろぐちゃんねる-5chまとめブログ',
  'reiwa.2chblog.jp':'令和～気になるまとめ@雑食',
  'kasemato.net':'かせまと！',
  'openworldnews.net':'PlaySphere | PS5速報',
  'anihatsu.com':'アニはつ -アニメ発信場-',
  'chomangasokuho.blog.jp':'超マンガ速報',
  'news.2chblog.jp':'【2ch】コピペ情報局',
  'konoyubitomare.jp':'コノユビニュース｜みんなの反応まとめ'
};
function readerTitleKey(value){
  return String(value||'').normalize('NFKC').replace(/[\s\u200b-\u200f\ufeff]+/g,'').toLowerCase();
}
function readerHeadline(raw,source,url,meta=''){
  let value=String(raw||'').trim();
  let host='';
  try{host=new URL(url).hostname.toLowerCase().replace(/^www\./,'')}catch{}
  const sites=[source,readerSiteAliases[host],meta].map(readerTitleKey).filter(k=>k.length>=3&&k.length<=70);
  // Match a whole publisher name at a boundary. Some names contain a '|'
  // themselves. Do not chop an ordinary colon in the article text.
  if(value.length<1200)for(let pass=0;pass<3;pass++){
    let updated=value;
    for(const m of value.matchAll(/[:：|｜│]|\s+[-–—\/／]\s+/g)){
      const left=value.slice(0,m.index).trim(),right=value.slice(m.index+m[0].length).trim();
      if(!left||!right)continue;
      if(sites.includes(readerTitleKey(right))){updated=left;break}
      if(host==='chaos2ch.com'&&sites.includes(readerTitleKey(left))){updated=right;break}
      if(left.length>=12&&left===right){updated=left;break}
    }
    if(updated===value)break;
    value=updated;
  }
  // Only a repeated recognised label, not expressions such as ｗｗｗ or ！！.
  return value.replace(/^(【(?:悲報|朗報|速報|画像|動画|衝撃|緊急|話題|驚愕|注意)】)(?:\s*\1)+(?=.)/,'$1');
}
function sourceHeadline(doc,title,url,source){
  const site=doc.querySelector('meta[property="og:site_name"]')?.content||'';
  const current=readerHeadline(title,source,url,site);
  const masthead=doc.querySelector('#blog-title,.blog-title,#site-title')?.textContent;
  const heads=[...doc.querySelectorAll('h1.article-title,h2.article-title,h1.entry-title,h2.entry-title,article h1[itemprop="headline"]')]
    .filter(h=>!h.closest('nav,aside,footer,.related-articles,[hidden]'));
  if(heads.length!==1)return current;
  const heading=heads[0].textContent.trim().replace(/\s+/g,' ');
  if(!heading||heading.length>500)return current;
  const key=readerTitleKey(current);
  const clipped=key.replace(/(?:\.{3}|…)+$/,'');
  if(!key||[masthead,source,site].some(s=>readerTitleKey(s)===key)||
      (clipped.length>=8&&key!==clipped&&readerTitleKey(heading).startsWith(clipped)))
    return readerHeadline(heading,source,url,site);
  return current;
}
function readerDigestTitle(value,url){
  let page;
  try{page=new URL(url);}catch{return '';}
  if(!/^(?:www\.)?alfalfalfa\.com$/.test(page.hostname))return '';
  const title=readerHeadline(value,'アルファルファモザイク',url);
  return title.match(/^(.+?)\s*【(?:summary|HotEntry|BestTag|BestEntry|HotComment)】$/i)?.[1]?.trim()||'';
}
function readerPickupRoute(name,from,to){
  const article=/^https:\/\/(?:www\.)?alfalfalfa\.com\/articles\/\d+\.html$/;
  return !!to && to!==from && article.test(from) && article.test(to) &&
    new URL(from).origin===new URL(to).origin && /[【\[]\s*Pickup(?:\d{8})?\s*[】\]]/i.test(name);
}
function readerDisplayHeadline(hint,prepared,source,url,resolvedUrl){
  const title=readerHeadline(prepared,source,url);
  const list=readerHeadline(hint,source,url);
  if(!list||readerTitleKey(list)===readerTitleKey(source))return title||list||'記事';
  if(title){
    const key=readerTitleKey(list),full=readerTitleKey(title);
    if(readerPickupRoute(list,url,resolvedUrl))return title;
    const linked=readerDigestTitle(list,url);
    if(linked&&readerTitleKey(linked)===full)return title;
    const prefix=key.replace(/(?:\.{3}|…)+$/,'');
    if(prefix!==key&&prefix.length>=8&&full.startsWith(prefix))return title;
  }
  return list;
}

// Some retrospective posts quote an older thread verbatim. Preserve the
// original line, in order, without adding the quoted ordinal to the main
// navigation map or counting it as another reader comment.
function markEmbeddedBylines(root){
  for(const post of root.querySelectorAll('[data-reader-post]')){
    if(!/\d:\d\d:\d\d/.test(post.textContent))continue;
    const texts=document.createTreeWalker(post,NodeFilter.SHOW_TEXT);
    const spans=[];
    for(let node=texts.nextNode();node;node=texts.nextNode()){
      if(node.length>204||!node.data.includes(':')||node.parentElement.closest(
        'a,code,pre,.reader-quote-byline,.x-static-card,.instagram-static-card,[data-reader-head]'))continue;
      if(!/^\s*\d{1,6}[\s　]*[:：\s].{0,104}?\d{4}\/\d{1,2}\/\d{1,2}[(（].{1,5}[)）]\s*\d{1,2}:\d\d:\d\d(?:\.\d+)?\s+ID[:：][\w.+/=-]+\s*$/u.test(node.data))continue;
      if((node.previousSibling&&!node.previousSibling.matches?.('br'))||
         (node.nextSibling&&!node.nextSibling.matches?.('br')))continue;
      spans.push(node);
    }
    for(const node of spans){
      const label=document.createElement('span');label.className='reader-quote-byline';
      node.replaceWith(label);label.append(node);
    }
  }
}

// Many templates make *every* post a <b> wrapper. Normalize only that outer
// layer, preserving inline emphasis, colors and individually emphasized posts.
function normalizeReplyWeight(root){
  const posts=root.querySelectorAll('[data-reader-post]');
  if(posts.length<3)return;
  const uniform=[];
  for(const post of posts){
    if(post.matches('strong,b')){uniform.push(post);continue}
    const child=post.firstElementChild;
    if(!child?.matches('strong,b')||!child.textContent.trim())continue;
    if(Array.from(post.childNodes).every(el=>el===child||(el.nodeType===3&&!el.data.trim())||
      (el.nodeType===1&&el.matches('br,wbr'))))uniform.push(child);
  }
  if(uniform.length<3||uniform.length/posts.length<.8)return;
  for(const wrapper of uniform)wrapper.classList.add('reader-template-weight');
}

// Match an explicit media path, never a URL found in an arbitrary redirect
// parameter. The two 5ch jump pages return HTML, not an MP4 byte stream.
function readerVideoTarget(raw){
  try{
    let u=new URL(String(raw||'').trim());
    if(!/^https?:$/.test(u.protocol)||u.username||u.password)return null;
    if(['jump5.ch','jump.5ch.io'].includes(u.hostname)&&u.pathname==='/'&&
      /^\?https:\/\/video\.twimg\.com\/(?:ext_tw_video|amplify_video|tweet_video)\//i.test(u.search))
      u=new URL(u.search.slice(1));
    if(!/\.(mp4|m4v|webm)$/i.test(u.pathname))return null;
    const href=u.href;
    u.hash='';
    const x=u.hostname==='video.twimg.com'&&u.pathname.match(/^\/(ext_tw_video|amplify_video|tweet_video)\/([A-Za-z0-9_-]+)(?:\/|\.mp4$)/i);
    return {href,key:x?'twimg:'+x[1]+':'+x[2]:u.href};
  }catch{return null;}
}

// Saved articles can contain just a link, an old prepared card, or both.
// Use the normal tap/retry UI even for a link without a Pi media record.
// Only collapse the bare URL label when the same post has a recovery link.
// An authored caption, quoted URL in another reply or another embed stays.
function readerVideoBlocked(root,link){
  // prepare.html and the live reader both populate a hidden outer article
  // before committing it. Only the publisher's part of the tree can veto a
  // link. Keep deliberate hidden, advertising and already bound regions.
  const box=link.closest('.prepared-video,.youtube-inline-card,nav,aside,footer,.ads,.ad,.sponsored,.site-feedback-card,[hidden],[aria-hidden="true"]');
  return !!box&&root.contains(box);
}
// A publisher may repeat one clip in a plain link, a player and an
// embedded quote. Reuse the sources, but not a different reply's player.
// Unknown or unresolved records never prove that a clip can be replaced.
function consolidateReaderClips(root,items){
  const records=[],known=new Map(),groups=new Map();
  for(const item of items){
    const key=readerVideoTarget(item?.url)?.key;
    if(!key||key!==item.key||item.kind==='audio'){records.push(item);continue;}
    let record=known.get(key);
    if(!record){
      record={...item,urls:[]};records.push(record);known.set(key,record);
    }
    for(const url of [item.url,...(Array.isArray(item.urls)?item.urls:[])]){
      if(url&&!record.urls.includes(url))record.urls.push(url);
    }
    for(const k of ['poster','tweet_id','tweet_token','media_id']){
      if(!record[k]&&item[k])record[k]=item[k];
    }
  }
  if(!known.size)return records;
  for(const card of root.querySelectorAll('.prepared-video[data-video-key]')){
    const key=card.dataset.videoKey;
    if(!known.has(key)||!card.querySelector('.prepared-video-play'))continue;
    const owner=readerMediaOwner(card)||root;
    if(!groups.has(owner))groups.set(owner,new Map());
    const players=groups.get(owner),first=players.get(key);
    if(!first){players.set(key,card);continue;}
    const button=first.querySelector('.prepared-video-play');
    const img=card.querySelector('.prepared-video-play img');
    if(img&&!button.querySelector('img'))button.prepend(img);
    const source=card.querySelector('a.prepared-video-source');
    if(source&&!first.querySelector('a.prepared-video-source'))first.append(source);
    if(card.dataset.requiredMedia==='1')first.dataset.requiredMedia='1';
    card.remove();
  }
  return records;
}
// WebKit moves old block players just outside the paragraph during
// HTML parsing. Only restore the generated card if the very last link
// in that paragraph was expanded from exactly the same source.
function restoreParagraphClips(root){
  for(const card of root.querySelectorAll('p + div.prepared-video[data-video-key]')){
    if(readerMediaOwner(card)||!card.querySelector('.prepared-video-play'))continue;
    const p=card.previousElementSibling;
    const source=card.querySelector('a.prepared-video-source[href]');
    const links=p.querySelectorAll('a[href]');
    const link=links[links.length-1],owner=link&&readerMediaOwner(link);
    if(!source||!link||!owner||!p.contains(owner)||link.dataset.videoExpanded!=='1'||
       readerVideoTarget(link.href)?.key!==card.dataset.videoKey||
       readerVideoTarget(source.href)?.key!==card.dataset.videoKey)continue;
    const rest=root.ownerDocument.createRange();
    rest.setStartAfter(link);rest.setEnd(p,p.childNodes.length);
    const tail=rest.cloneContents();
    // A partial Range clones the post wrapper too. Check the identity
    // of the last original unit rather than testing for a cloned one.
    const units=p.querySelectorAll('[data-reader-head],[data-reader-post]');
    if((units.length&&units[units.length-1]!==owner)||tail.textContent.trim()||
       tail.querySelector('img,video,.prepared-video'))continue;
    const span=card.ownerDocument.createElement('span');
    span.className='prepared-video';span.dataset.videoKey=card.dataset.videoKey;
    if(card.dataset.requiredMedia==='1')span.dataset.requiredMedia='1';
    span.append(...card.childNodes);link.after(span);card.remove();
  }
}
// WebKit can return 0 for a paused inline player after a long scroll,
// without seeking, replacing the element, or clearing its played ranges.
// Observe only paused clips. No polling, reload, autoplay or persistent state.
function preserveReaderPause(video){
  if(video.tagName!=='VIDEO')return;
  let block=video;
  while(block.parentElement&&!block.parentElement.matches('#content,.content'))block=block.parentElement;
  if(block.parentElement&&!block.classList.contains('site-feedback-section'))
    block.classList.add('reader-photo-block');
  let position=0,source='',timer=0;
  const forget=()=>{
    clearTimeout(timer);
    window.removeEventListener('scroll',onScroll);
    position=0;source='';
  };
  const repair=()=>{
    if(!video.isConnected||!video.paused||video.ended||video.error||video.seeking||
       video.currentSrc!==source||video.currentTime>0||video.readyState<2||
       !Number.isFinite(video.duration)||position>=video.duration)return;
    const played=video.played;
    for(let i=0;i<played.length;i++){
      if(played.start(i)>position||played.end(i)+.05<position)continue;
      const target=position;
      forget();
      // A user seek fires seeking and discards the old checkpoint.
      // seeked will remember the new position, including an intentional 0.
      try{video.currentTime=target}catch{}
      return;
    }
  };
  const onScroll=()=>{
    if(!video.isConnected)return forget();
    clearTimeout(timer);timer=setTimeout(repair,110);
  };
  const remember=()=>{
    forget();
    if(!video.paused||video.ended||video.seeking||video.error||!video.currentSrc||
       !(video.currentTime>.04)||!video.isConnected)return;
    position=video.currentTime;source=video.currentSrc;
    window.addEventListener('scroll',onScroll,{passive:true});
  };
  for(const event of ['play','seeking','emptied','ended','error','abort'])
    video.addEventListener(event,forget);
  video.addEventListener('pause',remember);
  video.addEventListener('seeked',remember);
}

// These two publishers put a square still with a play glyph immediately
// after the MP4. A normal photo in the same reply is not a movie poster.
function readerHasPlayGlyph(image){
  if(image.naturalWidth<180||image.naturalWidth!==image.naturalHeight)return false;
  try{
    const canvas=image.ownerDocument.createElement('canvas');
    canvas.width=canvas.height=100;
    const ctx=canvas.getContext('2d');
    ctx.drawImage(image,0,0,100,100);
    const pixels=ctx.getImageData(36,36,28,28).data;
    let light=0,triangle=0,dark=0,disc=0;
    for(let r=0;r<28;r++)for(let c=0;c<28;c++){
      const x=c-13.5,y=Math.abs(r-13.5),p=(r*28+c)*4;
      if(x>=-3&&y<(8.5-x)/2-1){
        triangle++;
        if(Math.min(pixels[p],pixels[p+1],pixels[p+2],pixels[p+3])>218)light++;
      }else if(x*x+y*y<=110.25&&(x<=-5||y>(10.5-x)/2+1)){
        disc++;
        if(pixels[p+3]>245&&Math.max(pixels[p],pixels[p+1],pixels[p+2])<163)dark++;
      }
    }
    return light>=triangle*.95&&dark>=disc*.92;
  }catch{return false;}
}

function pairReaderClip(card,record,article){
  if(!record||record.kind==='audio'||record.poster||record.directOnly||
     !card.querySelector(':scope > .prepared-video-play')||card.querySelector('img,video'))return;
  let host;
  try{host=new URL(article.url||article.original_url).hostname.replace(/^www\./,'');}catch{return;}
  if(host!=='negisoku.com'&&host!=='inutomo11.com')return;
  if(record.url&&!/^https:\/\/(?:video\.twimg\.com|i\.imgur\.com)\/[^?#]+\.mp4(?:[?#]|$)/i.test(record.url))return;
  const owner=readerMediaOwner(card);
  if(owner?.matches('.site-feedback-card'))return;
  if(!owner){
    // Some posts end just before the publisher's own movie link and still.
    // Keep these siblings in place. Never move them into a guessed reply.
    const link=card.previousElementSibling;
    if(card.closest('blockquote,aside,nav,.site-feedback-section,[data-reader-post]')||
       !link?.matches('a[data-direct-video-preserve="1"]')||
       readerVideoTarget(link.href)?.key!==card.dataset.videoKey)return;
  }
  const after=()=>{
    let node=card.nextSibling;
    while(node?.nodeType===3&&!node.textContent.trim())node=node.nextSibling;
    return node?.nodeType===1?node:null;
  };
  const photo=after();
  const image=photo?.matches('img')?photo:
    photo?.matches('a')&&!photo.textContent.trim()&&photo.children.length===1?photo.querySelector(':scope > img'):null;
  if(!image||readerMediaOwner(image)!==owner||image.dataset.preparedGif||
     !/^\/prepared\/assets\/[0-9a-f]{64}\.jpe?g$/i.test(readerPhotoSource(image)))return;
  const expected=readerPhotoSource(image);
  // The first load can be a placeholder or a mobile preview. A later
  // load on the same element can expose the real bitmap. Never attach
  // a button to a different source, a moved image, or an active player.
  let paired=false,observed;
  function pair(){
    if(paired||card.closest('.reader-clip-preview'))return true;
    if(after()!==photo||!photo.contains(image)||readerPhotoSource(image)!==expected||
       readerMediaOwner(card)!==readerMediaOwner(image)||
       !card.querySelector(':scope > .prepared-video-play')||!readerHasPlayGlyph(image))return false;
    paired=true;
    image.removeEventListener('load',ready);
    observed?.disconnect();
    const shell=card.ownerDocument.createElement('span');
    shell.className='reader-clip-preview';
    // Share reserveReaderPhoto's responsive size without measuring the
    // layout, overriding a small image or pinning it to one orientation.
    if(image.dataset.preparedSize && image.style.getPropertyPriority('width')==='important'){
      shell.style.width=image.style.width;
    }
    card.before(shell);
    shell.append(card,photo);
    return true;
  }
  function ready(){
    if(pair()||!image.naturalWidth||typeof image.decode!=='function')return;
    image.decode().then(()=>{
      if(!pair())requestAnimationFrame(pair);
    },()=>{});
  }
  image.addEventListener('load',ready);
  if(image.complete&&image.naturalWidth)ready();
  // WebKit can defer decoding until the article is on screen.
  if(!paired&&image.isConnected&&typeof IntersectionObserver==='function'){
    observed=new IntersectionObserver(entries=>{
      if(!entries.some(entry=>entry.isIntersecting))return;
      observed.disconnect();
      ready();
    });
    observed.observe(image);
  }
}

function bindReaderVideos(root,article){
  restoreParagraphClips(root);
  const bindings=new WeakMap(),byKey=new Map(),clips=new Map(),players=new Map();
  const post='[data-reader-post],.site-feedback-card,.x-static-card,.instagram-static-card';
  function register(record){
    if(!record?.key)return;
    byKey.set(record.key,record);
    for(const media of [record.url,...(Array.isArray(record.urls)?record.urls:[])]){
      const target=readerVideoTarget(media);
      if(target)clips.set(target.key,record);
    }
  }
  function bind(card,record){
    if(!record)return;
    bindings.set(card,record);
    if(!players.has(record.key))players.set(record.key,[]);
    players.get(record.key).push(card);
  }
  for(const record of consolidateReaderClips(root,article.videos||[]))register(record);
  for(const card of root.querySelectorAll('.prepared-video[data-video-key]')){
    let record=byKey.get(card.dataset.videoKey);
    if(!record&&card.dataset.directSource){
      const src=readerVideoTarget(card.dataset.directSource);
      if(src&&src.href===card.dataset.videoKey){
        record={url:src.href,key:src.href,directOnly:true};register(record);
      }
    }
    bind(card,record);
  }
  for(const a of root.querySelectorAll('a[href]')){
    if(readerVideoBlocked(root,a))continue;
    const media=readerVideoTarget(a.href);
    if(!media||a.nextElementSibling?.matches('video.direct-video-preview'))continue;
    let record=clips.get(media.key)||byKey.get(media.key);
    if(!record){
      record={key:media.href,url:media.href,directOnly:true};
      register(record);
    }
    const scope=readerMediaOwner(a);
    const here=a.closest(post);
    const candidates=(players.get(record.key)||[]).filter(card=>scope===readerMediaOwner(card));
    let card=candidates.find(card=>card.closest(post)===here)||candidates[0];
    if(!card){
      card=document.createElement(a.closest('p')?'span':'div');card.className='prepared-video';card.dataset.videoKey=record.key;
      if(record.directOnly)card.dataset.directSource=media.href;
      const button=document.createElement('button');button.type='button';button.className='prepared-video-play';
      const label=document.createElement('span');label.textContent='▶ 動画を再生';
      button.append(label);card.append(button);a.after(card);bind(card,record);
    }
    if(a.childElementCount||a.matches('[data-reader-post],.keep-source,[data-reader-meta]'))continue;
    const label=a.textContent.trim();
    const prefix=label.replace(/(?:…|\.{3})+$/,'');
    const literal=readerVideoTarget(label);
    if((literal?.key===media.key||prefix!==label&&prefix.length>=16&&
         (media.href.startsWith(prefix)||a.href.startsWith(prefix)))&&card.closest(post)===here&&
         readerVideoTarget(record.url)?.href===media.href){
      a.hidden=true;a.classList.add('reader-repeated-video-url');
    }
  }
  for(const card of root.querySelectorAll('.prepared-video[data-video-key]')){
    pairReaderClip(card,bindings.get(card),article);
  }
  return bindings;
}

// The local tutorial screenshot can name a retailer in the filename
// or accessibility text. The preparation worker may already proxy its URL.
// Leave other signals (banner, PR, affiliate, links, etc.) for both cleaners.
function articlePhotoEvidence(img,key,base,prepared=false){
  if(!/amazon|amzn|rakuten|楽天|アマゾン/i.test(key) ||
     !img.closest('figure') || img.closest('a[href]'))return key;
  try{
    if(new URL(base,location.href).hostname.toLowerCase().replace(/^www\./,'')!=='iphone-mania.jp')return key;
    const raw=img.getAttribute('data-src')||img.getAttribute('src');
    let origin=new URL(raw,location.href);
    // Before cleanup the mobile viewer has already switched to a
    // thumbnail. Require the local route and its single source to agree
    // with the stored full-size path. Never accept an arbitrary redirect.
    if(prepared && origin.origin===location.origin && origin.pathname==='/api/mobile-image'){
      const paths=origin.searchParams.getAll('src');
      if(paths.length!==1||paths[0]!==img.dataset.originalSrc||
         !/^\/prepared\/assets\/[0-9a-f]{64}\.(?:jpe?g|png|webp|avif)$/i.test(paths[0]))return key;
      origin=new URL(paths[0],location.href);
    }
    // A saved photo has a content-addressed path, not the original URL.
    // Restrict this exception to a captioned figure in the final viewer.
    if(prepared && origin.origin===location.origin && /^\/prepared\/assets\/[0-9a-f]{64}\.(?:jpe?g|png|webp|avif)$/i.test(origin.pathname) &&
       img.closest('figure').querySelector('figcaption')?.textContent.trim())
      return key.replace(/amazon|amzn|rakuten|楽天|アマゾン/ig,'');
    if(origin.origin===location.origin && origin.pathname==='/api/proxy')
      origin=new URL(origin.searchParams.get('url'));
    if(origin.hostname==='iphone-mania.jp' && origin.pathname.startsWith('/wp-content/uploads/'))
      return key.replace(/amazon|amzn|rakuten|楽天|アマゾン/ig,'');
  }catch{}
  return key;
}

// Generated cards are block elements. A paragraph enclosing one can exist
// in a live DOM but closes before the card on the next innerHTML assignment.
// Repair only the balanced, browser-serialized wrappers. This runs before
// sealing new snapshots and in memory when opening an old, verified cache.
function readerMediaMarkup(html){
  if(typeof html!=='string'||!html.includes('<p')||
     !/(?:x-static-card|x-fallback-card|youtube-inline-card|prepared-video)/.test(html))return html;
  // Accept only normalized tag syntax. Ignore quoted attribute contents and
  // comments. Never substitute inside raw text, templates or foreign markup.
  const tag=/<(\/?)([a-z][\w.:-]*)(?:\s+[^\s"'<>\/=]+="[^"]*")*\s*>/y;
  const paragraphs=[],change=[];
  let pos=0;
  while((pos=html.indexOf('<',pos))!==-1){
    if(html.startsWith('<!--',pos)){
      const end=html.indexOf('-->',pos+4);
      if(end<0)return html;
      pos=end+3;continue;
    }
    tag.lastIndex=pos;
    const match=tag.exec(html);
    if(!match||/^(?:script|style|template|textarea|title|noscript|xmp|plaintext|iframe|noembed|noframes|svg|math)$/.test(match[2]))return html;
    if(match[2]==='p'){
      if(!match[1])paragraphs.push({start:pos+1,block:false});
      else{
        const open=paragraphs.pop();
        if(!open)return html;
        if(open.block){
          change.push(open.start,pos+2);
          if(paragraphs.length)paragraphs[paragraphs.length-1].block=true;
        }
      }
    }else if(paragraphs.length&&!match[1]&&match[2]==='div'&&
       /\sclass="(?:x-static-card|x-fallback-card|youtube-inline-card|prepared-video)(?:\s|")/.test(match[0])){
      paragraphs[paragraphs.length-1].block=true;
    }
    pos=tag.lastIndex;
  }
  if(paragraphs.length||!change.length)return html;
  let start=0;const parts=[];
  for(const index of change.sort((a,b)=>a-b)){
    parts.push(html.slice(start,index),'div');start=index+1;
  }
  parts.push(html.slice(start));
  return parts.join('');
}

// Restrict responsive labels to simple editorial comparison tables. One-row
// publisher layout tables and multi-level, illustrated or interactive tables
// keep their original reading order and scrolling.
function labelReaderTables(root){
  for(const table of root.querySelectorAll('figure > table')){
    if(table.closest('pre,blockquote,td,th,.site-feedback-card')||
       table.querySelector('img,video,iframe,audio,table,button,select,input,pre,caption,tfoot,[colspan],[rowspan]'))continue;
    const rows=table.rows;
    if(rows.length<2||rows.length>100)continue;
    const cells=Array.from(rows[0].cells);
    if(cells.length<2||cells.length>8||cells.some(c=>c.querySelector('a')||
       !(c.tagName==='TH'||c.querySelector('strong,b,mark'))))continue;
    const labels=cells.map(c=>c.textContent.trim().replace(/\s+/g,' '));
    if(labels.some(s=>!s||s.length>32)||new Set(labels).size!==labels.length||
       !Array.from(rows).every(r=>r.cells.length===labels.length))continue;
    table.parentElement.classList.add('reader-table-frame');
    table.classList.add('reader-table');
    table.classList.toggle('reader-wide-table',cells.length>=4);
    rows[0].classList.add('reader-table-head');
    for(let i=1;i<rows.length;i++)
      for(let j=0;j<cells.length;j++){
        const cell=rows[i].cells[j];
        cell.dataset.readerLabel=labels[j];
        // Keep mixed text, emphasis and links together as one grid item.
        if(!cell.querySelector(':scope > .reader-table-value')){
          const value=cell.ownerDocument.createElement('span');
          value.className='reader-table-value';
          value.append(...cell.childNodes);
          cell.append(value);
        }
      }
  }
}

// Content-addressed copy of the verified 503-byte Imgur removal image.
// Never make a decision from the host, a file extension or dimensions.
const removedReaderAsset='/prepared/assets/9b5936f4006146e4e1e9025b474c02863c0b5614132ad40db4b925a10e8bfbb9.';
function removedReaderImage(value){
  return typeof value==='string' && value.startsWith(removedReaderAsset);
}
// The local asset proxy is scoped to one preparation session. A saved
// failure link must remain usable after the reader changes devices or ports.
function readerFailedPhotoURL(raw){
  if(!raw)return '';
  try{
    let u=new URL(raw,location.href);
    const local=v=>v.origin===location.origin||['127.0.0.1','localhost','[::1]'].includes(v.hostname);
    if(local(u)&&u.pathname==='/api/proxy')u=new URL(u.searchParams.get('url')||'');
    return !local(u)&&/^https?:$/.test(u.protocol)&&!u.username&&!u.password?u.href:'';
  }catch{return '';}
}
function readerPosterUnavailable(button){
  // Keep one keyboard/tap target. An image URL nested inside the play
  // button can steal a tap and navigate away from the article.
  button.setAttribute('aria-label','YouTube動画を再生（サムネイル取得不可）');
  const note=button.ownerDocument.createElement('span');
  note.className='prepared-image-fallback';
  note.textContent='サムネイル取得不可';
  return note;
}
// Clean only the verified legacy slots, in the detached rendering copy.
// The same title art in a review or a reader comment is not an advert.
const readerRankingBanner='/prepared/assets/34c5c046e1865f84d6a20dbee33e89eacabfcabc07afb4077268c62ca5ed0325.jpg';
function isReaderRankingThumb(path,article){
  if(path!==readerRankingBanner)return false;
  try{return /^(?:www\.)?itaishinja\.com$/i.test(new URL(article).hostname);}catch{return false;}
}
function repairStoredPublisherPromos(root){
  const book='/prepared/assets/f8a0742354ac1fe1b041fb1cb2fb918838685819321010e1671753d1ca1e3541.jpg';
  const banner=readerRankingBanner;
  const broken='https://itaishinja.com/archives/%3Ca%20target=';
  const reserved='blockquote,pre,code,.site-feedback-card,.comment-body,[itemprop="comment"]';
  for(const photo of root.querySelectorAll('.jin-reaction-fallback-aa > img[src="'+book+'"][alt="やる夫AA"]')){
    if(photo.closest(reserved))continue;
    const group=photo.parentNode;
    photo.remove();
    if(!group.childElementCount&&!group.textContent.trim())group.remove();
  }
  for(const a of root.querySelectorAll('[data-reader-post] a[href="'+broken+'"]')){
    if(a.closest(reserved)||a.textContent||a.childNodes.length>1)continue;
    const sep=a.nextSibling,failed=sep?.nextSibling,end=failed?.nextSibling;
    if(sep?.nodeType!==3||sep.data!=='">'||!failed?.matches?.('a.prepared-image-fallback')||
       failed.getAttribute('href')!==broken||failed.childElementCount||
       failed.textContent!=='画像を取得できません（元画像を開く）'||
       end?.nodeType!==3||!end.data.startsWith('">'))continue;
    const img=a.firstChild;
    if(img&&!img.matches?.('img[src]'))continue;
    if(!img)a.replaceWith(root.ownerDocument.createTextNode('元記事に画像URLがありません'));
    else if(img.getAttribute('src')===banner)a.remove();
    else a.replaceWith(img);
    sep.remove();failed.remove();end.deleteData(0,2);
  }
}
function repairStoredImageNotices(root){
  repairStoredPublisherPromos(root);
  for(const note of root.querySelectorAll('.youtube-inline-thumb a.prepared-image-fallback')){
    note.replaceWith(readerPosterUnavailable(note.closest('.youtube-inline-thumb')));
  }
  for(const a of root.querySelectorAll('a.prepared-image-fallback[href]')){
    const url=readerFailedPhotoURL(a.getAttribute('href'));
    if(url)a.setAttribute('href',url);
    else a.removeAttribute('href');
  }
  // Old caches are immutable. Keep both surrounding links and all text,
  // and prefer a usable animation if the missing item is only a poster.
  for(const img of root.querySelectorAll('img[src^="'+removedReaderAsset+'"],img[data-prepared-gif^="'+removedReaderAsset+'"]')){
    const gif=img.dataset.preparedGif;
    const src=img.getAttribute('src');
    if(removedReaderImage(src) && /^\/prepared\/assets\/[a-f0-9]{64}\.(?:gif|webp|png)$/.test(gif||'') && !removedReaderImage(gif)){
      img.setAttribute('src',gif);
      img.dataset.preparedPoster=gif;
      continue;
    }
    const note=root.ownerDocument.createElement('span');
    note.className='prepared-image-fallback';
    if(removedReaderImage(gif) && src && !removedReaderImage(src)){
      delete img.dataset.preparedGif;
      delete img.dataset.gifClickMode;
      note.textContent='配信元にアニメーションがありません';
      img.after(note);
    }else{
      note.textContent='配信元に画像がありません';
      img.replaceWith(note);
    }
  }
}
