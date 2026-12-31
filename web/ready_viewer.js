const PREPARING = new URLSearchParams(location.search).get('worker') === '1';
function readerIsMobile() {
  if (document.documentElement.classList.contains('tablet-ui')) return false;
  return document.documentElement.classList.contains('mobile-ui') || /iPhone|iPod/i.test(navigator.userAgent||'') || (/Android/i.test(navigator.userAgent||'') && /Mobile/i.test(navigator.userAgent||'')) || innerWidth <= 860;
}
function readerFontKey() { return readerIsMobile() ? 'matome_reader_font_size_mobile_v1' : 'matome_reader_font_size_pc_v1'; }
function articleDeviceIsDark(){
  const ua=navigator.userAgent||'';
  const ipad=/iPad/i.test(ua) || (navigator.platform==='MacIntel' && navigator.maxTouchPoints>1);
  if(ipad) return true;
  try{
    if(window.parent!==window && window.parent.document){
      return window.parent.document.documentElement.classList.contains('setting-dark-mode');
    }
  }catch(e){}
  const phone=/iPhone|iPod/i.test(ua) || (/Android/i.test(ua) && /Mobile/i.test(ua));
  try{
    const saved=localStorage.getItem('matome_theme_dark_v1');
    if(saved!==null)return saved!=='0';
  }catch(e){}
  return !!phone;
}
function readerDarkKey(){ return 'matome_theme_dark_v1'; }
function applyReaderDark(){
  const on=articleDeviceIsDark();
  document.documentElement.classList.toggle('setting-dark-mode',on);
  document.documentElement.classList.toggle('setting-light-mode',!on);
  document.body?.classList.toggle('setting-dark-mode',on);
  document.body?.classList.toggle('setting-light-mode',!on);
  balanceReaderInk(document.getElementById('content'));
  return on;
}
applyReaderDark();
function clampReaderFont(v) { return Math.max(13, Math.min(41, Number(v) || 16)); }
function applyReaderFont(v, save=false) {
  const n=clampReaderFont(v);
  document.documentElement.style.setProperty('--reader-user-size', n+'px');
  document.body?.style.setProperty('--reader-user-size', n+'px');
  if (readerIsMobile()) {
    document.querySelectorAll('.content, .post-message').forEach(x => { x.style.fontSize = n+'px'; });
    updateMobileThreadMetaDisplay(n);
  }
  const el=document.getElementById('readerFontSizeInput');
  if (el) el.value=String(n);
  if (save) localStorage.setItem(readerFontKey(), String(n));
}
applyReaderFont(localStorage.getItem(readerFontKey()) || 16, false);
function readerLineKey() { return readerIsMobile() ? 'matome_reader_line_height_mobile_v1' : 'matome_reader_line_height_pc_v1'; }
function clampReaderLine(v) { const n=Number.parseFloat(v); return Math.max(1.3, Math.min(2.2, Number.isFinite(n)?n:1.6)); }
function applyReaderLine(v, save=false) {
  const n=Math.round(clampReaderLine(v)*10)/10;
  document.documentElement.style.setProperty('--reader-user-line-height', String(n));
  document.body?.style.setProperty('--reader-user-line-height', String(n));
  if(save) localStorage.setItem(readerLineKey(),String(n));
}
applyReaderLine(localStorage.getItem(readerLineKey()) || 1.6, false);
function readerMetaFontKey() { return readerIsMobile() ? 'matome_reader_meta_font_size_mobile_v1' : 'matome_reader_meta_font_size_pc_v1'; }
function clampReaderMetaFont(v) { const n=Number.parseInt(v,10); return Math.max(8,Math.min(18,Number.isFinite(n)?n:11)); }
function applyReaderMetaFont(v, save=false) {
  const n=clampReaderMetaFont(v);
  document.documentElement.style.setProperty('--reader-meta-size',n+'px');
  document.body?.style.setProperty('--reader-meta-size',n+'px');
  if(save) localStorage.setItem(readerMetaFontKey(),String(n));
  return n;
}
applyReaderMetaFont(localStorage.getItem(readerMetaFontKey()) || 11, false);
window.addEventListener('message',e=>{
  if(e.origin!==location.origin || e.data?.type!=='matome-display-settings') return;
  if(e.data.readerFont!=null) applyReaderFont(e.data.readerFont,false);
  if(e.data.readerLine!=null) applyReaderLine(e.data.readerLine,false);
  if(e.data.readerMetaFont!=null) applyReaderMetaFont(e.data.readerMetaFont,false);
  if(e.data.darkMode!=null) applyReaderDark();
});
window.addEventListener('storage',e=>{
  if(e.key===readerFontKey()) applyReaderFont(e.newValue||16,false);
  if(e.key===readerLineKey()) applyReaderLine(e.newValue||1.6,false);
  if(e.key===readerMetaFontKey()) applyReaderMetaFont(e.newValue||11,false);
  if(e.key===readerDarkKey()) applyReaderDark();
});


if ("scrollRestoration" in history) history.scrollRestoration = "manual";
const params = new URLSearchParams(location.search);
const requestedUrl = params.get("url");
const requestedRevision = params.get("rev") || "";
const siteName = params.get("site") || "";
const embedded = params.get("embedded") === "1";
if (embedded) document.body.classList.add("embedded");

const READER_SCROLL_KEY = "matomeReaderScroll:" + encodeURIComponent(requestedUrl || "");

const EXTRACT_FAIL_KEY = "matome_extract_fail_sites_v1";
const EXTRACT_FAIL_TTL = 30 * 24 * 60 * 60 * 1000;
function recordExtractFailure(url, error) {
  try {
    const host = new URL(url || requestedUrl || "").hostname || "unknown";
    const now = Date.now();
    const data = JSON.parse(localStorage.getItem(EXTRACT_FAIL_KEY) || "{}");
    for (const [h,v] of Object.entries(data)) {
      if (!v?.lastAt || now - Number(v.lastAt) > EXTRACT_FAIL_TTL) delete data[h];
    }
    const prev = data[host] || {count:0};
    data[host] = {
      count: Number(prev.count || 0) + 1,
      lastAt: now,
      reason: String(error?.message || error || "unknown").slice(0,160)
    };
    const sorted = Object.entries(data).sort((a,b)=>(b[1].lastAt||0)-(a[1].lastAt||0)).slice(0,100);
    localStorage.setItem(EXTRACT_FAIL_KEY, JSON.stringify(Object.fromEntries(sorted)));
  } catch {}
}

// Leaving the document can change the viewport and reflow earlier
// paragraphs before pagehide. Remember the visible offset, without a DOM
// walk or a storage write on scroll. A failed open has no position to save.
let visibleReaderY=null;
window.addEventListener('scroll',()=>{
  if(!PREPARING&&!document.hidden&&!articleEl.hidden&&!readerBackInFlight)
    visibleReaderY=scrollY;
},{passive:true});
function saveReaderScroll(event) {
  if (!requestedUrl||PREPARING||articleEl.hidden) return;
  if(event?.type!=='pagehide'||visibleReaderY===null)visibleReaderY=scrollY;
  try{sessionStorage.setItem(READER_SCROLL_KEY, String(visibleReaderY))}catch{}
}

// Defer only the layout of an offscreen, structured comment list. Keep the
// actual DOM, fragment links and search available from the first frame.
// Saved offsets need real heights on the first layout, including on mobile.
function sizeReaderFeedback(section){
  if(section.childElementCount<256||!window.CSS?.supports('contain-intrinsic-block-size','auto 112px'))return;
  const cards=section.querySelectorAll(':scope > .site-feedback-card').length;
  if(cards<256)return;
  let offset;
  try{offset=Number(sessionStorage.getItem(READER_SCROLL_KEY)||0)}catch{return}
  if(offset>0){
    section.style.contentVisibility='visible';
    return;
  }
  // "auto" retains the real height once the reader reaches the list.
  // Estimate two lines, the byline and card margins before that point.
  section.style.contentVisibility='auto';
  section.style.containIntrinsicBlockSize='auto '+cards*112+'px';
}

function restoreReaderScroll() {
  let y;
  try{y=Number(sessionStorage.getItem(READER_SCROLL_KEY)||0)}catch{return}
  if (!(y > 0)||!Number.isFinite(y)) return;
  const apply = () => scrollTo({top: y, behavior: "auto"});
  requestAnimationFrame(() => {
    apply();
    requestAnimationFrame(apply);
  });
  setTimeout(apply, 120);
  setTimeout(apply, 350);
}


// Keep the visible text line at the same screen position when delayed media
// loads or browser layout changes affect content above it. Never override
// the user's active scrolling, and leave page navigation/restoration alone.

function protectReaderPosition() {
  if (PREPARING || window.__matomeReaderPositionGuardStarted) return;
  window.__matomeReaderPositionGuardStarted = true;
  const header = document.getElementById('readerHeader');
  let anchor = null, frame = 0, lastUserAction = -Infinity, correction = false;
  const anchorRect = (node, offset) => {
    if (!node?.isConnected || !contentEl.contains(node) || node.nodeType !== Node.TEXT_NODE || !node.length) return null;
    const range = document.createRange();
    const from = Math.min(offset, node.length - 1);
    range.setStart(node, from);
    range.setEnd(node, from + 1);
    return range.getBoundingClientRect();
  };
  const remember = () => {
    if (window.scrollY < 40 || document.hidden) { anchor = null; return; }
    const y = Math.min(innerHeight - 24, Math.max(32, (header?.getBoundingClientRect().bottom || 0) + 55));
    if (y >= innerHeight - 12) { anchor = null; return; }
    const x = Math.min(innerWidth - 24, Math.max(24, innerWidth / 2));
    let range = document.caretRangeFromPoint?.(x, y);
    if (!range && document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(x, y);
      if (p) { range = document.createRange(); range.setStart(p.offsetNode, p.offset); range.collapse(true); }
    }
    const node = range?.startContainer;
    if (!node || node.nodeType !== Node.TEXT_NODE || !contentEl.contains(node)) { anchor = null; return; }
    const offset = Math.min(range.startOffset, Math.max(0, node.length - 1));
    const rect = anchorRect(node, offset);
    anchor = rect ? {node, offset, top:rect.top} : null;
  };
  const stabilize = () => {
    frame = 0;
    if (!anchor) { remember(); return; }
    if (document.hidden || articleEl.hidden || (lightbox && !lightbox.hidden) ||
        readerBackInFlight || performance.now() - lastUserAction < 350) { remember(); return; }
    const rect = anchorRect(anchor.node, anchor.offset);
    if (rect) {
      const delta = rect.top - anchor.top;
      if (Math.abs(delta) >= 1 && Math.abs(delta) < 400) {
        correction = true;
        window.scrollBy({top:delta, behavior:'auto'});
        correction = false;
      }
    }
    remember();
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(stabilize); };
  const userAction = () => { lastUserAction = performance.now(); requestAnimationFrame(remember); };
  for (const type of ['touchstart','touchmove','wheel','pointerdown','keydown'])
    window.addEventListener(type, userAction, {passive:true});
  window.addEventListener('scroll', () => {
    if (!correction && performance.now() - lastUserAction < 1200) requestAnimationFrame(remember);
  }, {passive:true});
  window.addEventListener('resize', userAction, {passive:true});
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(schedule).observe(contentEl);
  new MutationObserver(schedule).observe(contentEl, {
    childList:true, subtree:true, attributes:true,
    attributeFilter:['class','style','src','width','height']
  });
  contentEl.addEventListener('load', schedule, true);
  remember();
}

const loadingEl = document.getElementById("loading");
const articleEl = document.getElementById("article");
const metaEl = document.getElementById("meta");
const titleEl = document.getElementById("title");
const contentEl = document.getElementById("content");
const errorEl = document.getElementById("error");
const originalLink = document.getElementById("originalLink");
const backBtn = document.getElementById("backBtn");

const lightbox = document.getElementById("lightbox");
const lightboxImg = document.getElementById("lightboxImg");
const closeBtn = document.getElementById("closeBtn");
const readerFontSizeInput = document.getElementById("readerFontSizeInput");
readerFontSizeInput?.addEventListener("input", () => applyReaderFont(readerFontSizeInput.value, true));
readerFontSizeInput?.addEventListener("change", () => applyReaderFont(readerFontSizeInput.value, true));
document.querySelector('.reader-font-dec')?.addEventListener('click', () => applyReaderFont(clampReaderFont(readerFontSizeInput?.value) - 1, true));
document.querySelector('.reader-font-inc')?.addEventListener('click', () => applyReaderFont(clampReaderFont(readerFontSizeInput?.value) + 1, true));
if (readerIsMobile()) new MutationObserver(() => applyReaderFont(localStorage.getItem(readerFontKey()) || 16, false)).observe(document.body,{childList:true,subtree:true});



function visibleRatioInViewport(el) {
  if (!el) return 0;
  const r = el.getBoundingClientRect();
  const vw = window.innerWidth || document.documentElement.clientWidth || 0;
  const vh = window.innerHeight || document.documentElement.clientHeight || 0;
  if (!(r.width > 0 && r.height > 0 && vw > 0 && vh > 0)) return 0;
  const left = Math.max(0, r.left);
  const top = Math.max(0, r.top);
  const right = Math.min(vw, r.right);
  const bottom = Math.min(vh, r.bottom);
  const iw = Math.max(0, right - left);
  const ih = Math.max(0, bottom - top);
  return Math.max(0, Math.min(1, (iw * ih) / (r.width * r.height)));
}

// Reserve space before a lazy poster loads. Once decoded the browser
// uses the intrinsic ratio. Older snapshots still use normal sizing.
function reserveReaderPhoto(img) {
  if(img.matches('.reader-glyph,.emoji,.icon')||img.closest('.prepared-video,.youtube-inline-card'))return;
  // Avoid a relational CSS match for every mutation in a very large
  // comment list. Mark only the top-level media container while detached.
  let block=img;
  while(block.parentElement&&!block.parentElement.matches('#content,.content')){
    if(block.classList.contains('site-feedback-section'))break;
    block=block.parentElement;
  }
  if(block!==img&&!block.classList.contains('site-feedback-section'))
    block.classList.add('reader-photo-block');
  const dims=/^([1-9]\d{0,4})x([1-9]\d{0,4})$/.exec(img.dataset.preparedSize||'');
  if(!dims||Number(dims[1])>32768||Number(dims[2])>32768)return;
  img.style.setProperty('aspect-ratio','auto '+dims[1]+' / '+dims[2],'important');
  if(!img.dataset.preparedGif){
    img.style.setProperty('width','min(100%, '+dims[1]+'px)','important');
  }
}
function watchGifFullVisibility(img, setPlaying, onDisconnect) {
  const target = img?.closest?.(".prepared-gif-shell,.hover-gif-wrap") || img;
  if (!target) return {check:()=>{}, disconnect:()=>{}};
  let last = null;
  let lastOutside = null;
  let raf = 0;
  let stopped = false;
  const apply = () => {
    raf = 0;
    if (stopped) return;
    if (!target.isConnected) {disconnect();return;}
    const ratio = visibleRatioInViewport(target);
    // v0.1.150: iPhone/Safariの動的ツールバーで90%判定が外れやすいため、
    // mobileは55%見えていれば自動再生。PCは従来どおり90%。
    const threshold = readerIsMobile() ? 0.55 : 0.90;
    const next = !document.hidden && ratio >= threshold;
    const outside=ratio<0.05;
    if (next === last && outside === lastOutside) return;
    last = next;
    lastOutside=outside;
    setPlaying(next, ratio);
  };
  const schedule = () => {
    if (stopped || raf) return;
    raf = requestAnimationFrame(apply);
  };
  let io = null;
  if (typeof IntersectionObserver !== "undefined") {
    io = new IntersectionObserver(schedule, {threshold:[0,0.05,0.5,0.55,0.89,0.90,1]});
    io.observe(target);
  }
  let ro = null;
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(schedule);
    ro.observe(target);
  }
  const passive = {passive:true};
  window.addEventListener('scroll', schedule, passive);
  window.addEventListener('resize', schedule, passive);
  window.addEventListener('orientationchange', schedule, passive);
  window.addEventListener('pageshow', schedule, passive);
  // The poster is restored synchronously on hide. WebKit may suspend
  // animation frames until the page is visible again. Invalidate the cached
  // result even when the viewport ratio did not change during suspension.
  const visibility=()=>{
    last=null;
    if(raf){cancelAnimationFrame(raf);raf=0;}
    if (!target.isConnected) {disconnect();return;}
    if (document.hidden) setPlaying(false,0);
    else schedule();
  };
  document.addEventListener('visibilitychange', visibility, passive);
  img.addEventListener('load', schedule);
  const probes=[0,80,250,600,1200].map(ms=>setTimeout(schedule,ms));
  function disconnect(){
    if(stopped)return;
    stopped=true;
    probes.forEach(clearTimeout);
    if (raf) cancelAnimationFrame(raf);
    io?.disconnect();ro?.disconnect();
    window.removeEventListener('scroll', schedule, passive);
    window.removeEventListener('resize', schedule, passive);
    window.removeEventListener('orientationchange', schedule, passive);
    window.removeEventListener('pageshow', schedule, passive);
    document.removeEventListener('visibilitychange', visibility, passive);
    img.removeEventListener('load', schedule);
    onDisconnect?.();
  }
  return {check:schedule,disconnect};
}

// Older archives have no frame classification. Preserve their playback
// fallback, and always give a prepared animation priority over this hint.
function readerSingleFrameGif(img,src){
  return img.dataset.preparedSingleFrame==='1' && !img.dataset.preparedGif &&
    /^\/prepared\/assets\/[a-f0-9]{64}\.gif$/i.test(src||'');
}
function directGifCandidate(img) {
  if (!img) return '';
  const values=[
    img.dataset?.preparedGif,
    img.dataset?.hoverGifSrc,
    img.dataset?.originalSrc,
    img.getAttribute?.('data-src'),
    img.getAttribute?.('data-original'),
    img.getAttribute?.('data-lazy-src'),
    img.closest?.('a[href]')?.getAttribute?.('href'),
    img.getAttribute?.('src')
  ];
  for (const raw of values) {
    const v=String(raw||'').trim();
    if(!v) continue;
    let abs=v;
    try{abs=new URL(v, requestedUrl||location.href).href;}catch{}
    if(/\.gif(?:$|[?#])/i.test(abs) || /[?&](?:format|fmt|fm|type|ext)=gif(?:&|$)/i.test(abs)) return abs;
  }
  return '';
}

function sameGifResource(a,b) {
  const norm = v => {
    try {
      const u=new URL(String(v||''), requestedUrl||location.href);
      u.hash='';
      // Only ignore our own retry/cache-buster parameters. Keep all source query params.
      u.searchParams.delete('_gif_retry');
      return u.href;
    } catch { return String(v||''); }
  };
  return !!a && !!b && norm(a)===norm(b);
}

function preparedPhoto(src){
  return /^\/prepared\/assets\/[0-9a-f]{64}\.(?:jpe?g|png|webp|gif|avif|bmp|svg)$/i.test(src||'');
}
function ensurePreparedGifPlayback(img, failedGifs) {
  if(!img) return false;
  let manualOnly=false;
  if(readerSingleFrameGif(img,img.dataset.originalSrc||img.getAttribute('src')))return false;
  if(!img.dataset.preparedGif){
    const fallback=directGifCandidate(img);
    if(!fallback) return false;
    const poster=img.getAttribute('src')||img.currentSrc||'';
    // A failed original is not part of the saved article. Keep its local
    // poster while scrolling and let the reader explicitly retry that URL.
    manualOnly=!!failedGifs?.has(fallback) && preparedPhoto(img.dataset.originalSrc);
    img.dataset.preparedGif=fallback;
    // v0.1.156: if the current <img src> is already the GIF itself, do not save
    // that same URL as a "poster". Safari may already have completed this image
    // before our load listener is attached; reassigning the identical src then
    // produces no new load event and left "GIF読み込み中…" forever.
    if(poster && !sameGifResource(poster,fallback)) img.dataset.preparedPoster=poster;
    else img.removeAttribute('data-prepared-poster');
    img.dataset.gifFallbackDetected='1';
    console.info('GIF_FALLBACK_DETECTED',JSON.stringify({url:requestedUrl,gif:fallback,same_src:sameGifResource(poster,fallback)}));
  }
  setupPreparedGifPlayback(img,manualOnly);
  return true;
}

function setupPreparedGifPlayback(img,manualOnly=false) {
  if (!img || !img.dataset.preparedGif || img.dataset.gifControllerReady === '1') return;
  img.dataset.gifControllerReady = '1';
  const gifUrl = img.dataset.preparedGif;
  const posterUrl = img.dataset.preparedPoster || img.getAttribute('src') || '';
  img.classList.add('hover-gif');
  img.title = readerIsMobile() ? '画面内に入ると自動再生・タップで再読み込み' : '画面内に90%以上表示すると自動再生・タップで再読み込み';

  let shell = img.closest('.prepared-gif-shell');
  if (!shell) {
    shell = document.createElement('span');
    shell.className = 'prepared-gif-shell';
    img.parentNode?.insertBefore(shell, img);
    shell.appendChild(img);
  }
  if(manualOnly){
    shell.classList.add('gif-manual');
    img.title='静止画を保存済み・タップでGIFを再取得';
  }
  const loading = document.createElement('span');
  loading.className = 'prepared-gif-loading';
  loading.setAttribute('aria-live','polite');
  loading.innerHTML = '<span class="prepared-gif-spinner" aria-hidden="true"></span><span class="prepared-gif-loading-text">GIF読み込み中…</span>';
  shell.appendChild(loading);
  const error = document.createElement('span');
  error.className = 'prepared-gif-error';
  error.textContent = '再生できません（タップで再試行）';
  error.setAttribute('aria-live','polite');
  shell.appendChild(error);

  let mode = 'poster';
  let manual = false;
  let loadTimer = 0;
  let slowTimer = 0;
  let retrySeq = 0;
  const loadingText = loading.querySelector('.prepared-gif-loading-text');
  const setLoadingText = text => { if (loadingText) loadingText.textContent = text; };
  const clearTimers = () => {
    if (loadTimer) { clearTimeout(loadTimer); loadTimer = 0; }
    if (slowTimer) { clearTimeout(slowTimer); slowTimer = 0; }
  };
  const setPoster = (keepError=false) => {
    clearTimers();
    mode = 'poster';
    img.classList.remove('hover-gif-playing');
    shell.classList.remove('gif-loading');
    if (!keepError) shell.classList.remove('gif-error');
    if(manualOnly)shell.classList.add('gif-manual');
    if (posterUrl && img.getAttribute('src') !== posterUrl) img.setAttribute('src', posterUrl);
  };
  const fail = () => {
    if (mode !== 'gif') return;
    clearTimers();
    mode = 'failed';
    img.classList.remove('hover-gif-playing');
    shell.classList.remove('gif-loading');
    shell.classList.add('gif-error');
    if (posterUrl && img.getAttribute('src') !== posterUrl) img.setAttribute('src', posterUrl);
  };
  const markPlaying = () => {
    if (mode !== 'gif') return;
    clearTimers();
    shell.classList.remove('gif-loading','gif-error');
    img.classList.add('hover-gif-playing');
  };
  const start = (forceRetry=false) => {
    if (!gifUrl) { fail(); return; }
    if (!forceRetry && mode === 'gif') return;
    clearTimers();
    mode = 'gif';
    setLoadingText('GIF読み込み中…');
    shell.classList.remove('gif-error');
    shell.classList.remove('gif-manual');
    shell.classList.add('gif-loading');
    img.classList.remove('hover-gif-playing');

    const current=img.currentSrc||img.getAttribute('src')||'';
    // v0.1.156: the display-time fallback can point at an <img> whose src is
    // already the exact GIF. If it has already loaded, there is nothing to wait
    // for and Safari may not dispatch another load event for the same URL.
    if (!forceRetry && sameGifResource(current,gifUrl) && img.complete && img.naturalWidth>0) {
      console.info('GIF_SAME_SRC_RECOVERED',JSON.stringify({url:requestedUrl,gif:gifUrl}));
      markPlaying();
      return;
    }

    let src = gifUrl;
    if (forceRetry) {
      retrySeq++;
      src += (src.includes('?') ? '&' : '?') + '_gif_retry=' + Date.now() + '_' + retrySeq;
    }
    img.setAttribute('src', src);
    // v0.1.157: 20 seconds is only a slow-network notice. Do NOT abort the
    // transfer here; throttled 4G and large GIFs can legitimately take longer.
    slowTimer = setTimeout(() => {
      if (mode !== 'gif') return;
      setLoadingText('GIF読み込み中（低速回線・継続中）…');
      console.info('GIF_SLOW_LOADING', JSON.stringify({url:requestedUrl,gif:gifUrl,elapsed_s:20}));
    }, 20000);
    // Keep a real final guard so a broken request cannot remain forever.
    loadTimer = setTimeout(fail, 120000);
    // Safari can paint a cached GIF before delivering load to a late listener.
    setTimeout(()=>{
      if(mode==='gif' && img.complete && img.naturalWidth>0 && sameGifResource(img.currentSrc||img.getAttribute('src')||'',src)) markPlaying();
    },250);
  };

  img.addEventListener('load', markPlaying);
  img.addEventListener('error', () => { if (mode === 'gif') fail(); });
  img.addEventListener('click', e => {
    e.preventDefault();e.stopPropagation();
    manual = true;
    // v0.1.150: 再生中扱いでもSafari側で静止している場合があるため、
    // タップは常にキャッシュバスター付きでGIFを再読込して再生を強制する。
    start(true);
  });

  watchGifFullVisibility(img, (auto, ratio) => {
    if(document.hidden){manual=false;setPoster(false);return;}
    if (ratio < 0.05) manual = false;
    if (!document.hidden && ((auto && !manualOnly) || manual)) {
      if (mode === 'poster') start(false);
    } else if (mode !== 'failed') {
      setPoster(false);
    }
  },clearTimers);
}



// v0.1.211: one return path for the header back button and right-swipe gesture.
// Keep list restoration/history handling unchanged; animate only the article page leaving.
let readerBackInFlight = false;
function animatedReaderBack(){
  if(readerBackInFlight) return;
  readerBackInFlight = true;
  saveReaderScroll();
  const goBack=()=>{
    if(history.length>1) history.back();
    else location.href='index.html';
  };
  const body=document.body;
  const reduceMotion=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if(!readerIsMobile() || window.parent!==window || !body || reduceMotion){
    goBack();
    return;
  }
  document.documentElement.classList.add('reader-back-underlay');
  body.classList.add('reader-back-animating');
  void body.offsetWidth;
  requestAnimationFrame(()=>body.classList.add('reader-back-exit'));
  window.setTimeout(goBack,230);
}
function resetReaderBackAnimation(){
  readerBackInFlight=false;
  document.documentElement.classList.remove('reader-back-underlay');
  document.body?.classList.remove('reader-back-animating','reader-back-exit');
}

backBtn.onclick = animatedReaderBack;

// v0.1.106: mobile full-width right-swipe back; lighter threshold for iPhone. Native iPhone back only starts at the left edge;
// this gesture works from the article body while avoiding controls/media and the image lightbox.
(function setupMobileSwipeBack(){
  if(!readerIsMobile() || PREPARING || window.parent!==window) return;
  let startX=0,startY=0,startAt=0,tracking=false;
  const isLightboxOpen=()=>lightbox && !lightbox.hidden;
  document.addEventListener('touchstart',e=>{
    // v0.1.150: article view accepts right-swipe back from anywhere on the page.
    // Only the enlarged-image lightbox owns its gestures and suppresses article back.
    if(e.touches.length!==1 || isLightboxOpen()) { tracking=false; return; }
    const t=e.touches[0];
    startX=t.clientX; startY=t.clientY; startAt=Date.now();
    tracking=true;
  },{passive:true});
  document.addEventListener('touchend',e=>{
    if(!tracking || isLightboxOpen()) { tracking=false; return; }
    tracking=false;
    const t=e.changedTouches?.[0]; if(!t) return;
    const dx=t.clientX-startX, dy=t.clientY-startY, dt=Date.now()-startAt;
    if(dx>=60 && Math.abs(dy)<=85 && dx>=Math.abs(dy)*1.20 && dt<=1200){
      animatedReaderBack();
    }
  },{passive:true});
})();

// v0.1.216: reader.html loads ready_viewer.js, not legacy reader.js.
// Put the compact reply metadata long-press handler on this active path so
// ID/date metadata enlarges only after an intentional hold on iPhone/iPad.
(function setupCompactMetaLongPress(){
  if(PREPARING) return;
  const selector='.mobile-thread-meta,.reply-meta,.gossip-reply-meta,.site-feedback-meta';
  const HOLD_MS=450;
  const MOVE_CANCEL_PX=10;
  let target=null,timer=0,startX=0,startY=0;
  const clear=()=>{
    if(timer){clearTimeout(timer);timer=0;}
    target?.classList.remove('meta-press-preview');
    target=null;
  };
  document.addEventListener('pointerdown',e=>{
    if(e.pointerType==='mouse'&&e.button!==0)return;
    const el=e.target?.closest?.(selector);
    if(!el||!el.closest('.content'))return;
    clear();
    target=el;startX=e.clientX;startY=e.clientY;
    timer=setTimeout(()=>{timer=0;if(target===el)el.classList.add('meta-press-preview');},HOLD_MS);
  },{passive:true});
  document.addEventListener('pointermove',e=>{
    if(!target)return;
    if(Math.abs(e.clientX-startX)>MOVE_CANCEL_PX||Math.abs(e.clientY-startY)>MOVE_CANCEL_PX)clear();
  },{passive:true});
  document.addEventListener('pointerup',clear,{passive:true});
  document.addEventListener('pointercancel',clear,{passive:true});
  window.addEventListener('blur',clear);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)clear();});
})();

if (embedded) {
  originalLink.target = "_blank";
  originalLink.rel = "noopener noreferrer";
}
function handleOriginalLinkClick(e) {
  saveReaderScroll();
  // v0.1.220: iPhone/mobile top-level article pages keep a same-origin
  // return bar around the original site.  Desktop embedded readers retain
  // the existing _blank behavior, and preparation workers are untouched.
  if (PREPARING || embedded || !readerIsMobile() || window.parent !== window) return;
  const href = originalLink?.href || "";
  if (!/^https?:\/\//i.test(href)) return;
  e.preventDefault();
  const returnUrl = location.href;
  location.href = `external.html?url=${encodeURIComponent(href)}&return=${encodeURIComponent(returnUrl)}`;
}
originalLink.addEventListener("click", handleOriginalLinkClick);
window.addEventListener("pagehide", saveReaderScroll);
// One listener per page. A retired player must never start another source
// on return from the background or keep the relay open after navigation.
const pendingPlayback=new WeakMap();
function interruptReaderPlayback(leaving){
  for(const media of contentEl.querySelectorAll('video,audio')){
    const interrupt=pendingPlayback.get(media);
    if(interrupt)interrupt();
    else if(leaving)media.pause();
  }
}
document.addEventListener('visibilitychange',()=>{
  if(document.hidden)interruptReaderPlayback(false);
});
window.addEventListener('pagehide',()=>interruptReaderPlayback(true));
window.addEventListener("pageshow", e => {
  resetReaderBackAnimation();
  if (e.persisted) restoreReaderScroll();
});

let lightboxScale=1,lightboxX=0,lightboxY=0,lightboxTouchDistance=0,lightboxStartScale=1;
let lightboxPanStartX=0,lightboxPanStartY=0,lightboxPanBaseX=0,lightboxPanBaseY=0,lightboxSuppressClickUntil=0;
let lightboxGallery=[],lightboxIndex=-1,lightboxSwipeX=null,lightboxSwipeY=null;
const lightboxFallbackBySource=new Map();
let lightboxBaseW=0,lightboxBaseH=0,lightboxMouseDragging=false,lightboxMouseStartX=0,lightboxMouseStartY=0,lightboxMouseBaseX=0,lightboxMouseBaseY=0;
const lightboxPrev=document.getElementById('lightboxPrev');
const lightboxNext=document.getElementById('lightboxNext');
const lightboxCounter=document.getElementById('lightboxCounter');
function lightboxDistance(a,b){return Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);}
function lightboxRemoteOriginal(img){
  const a=img?.closest?.('a[href]');if(!a)return '';
  let href=String(a.href||a.getAttribute('href')||'').trim();
  if(!/^https?:\/\//i.test(href))return '';
  try{
    const u=new URL(href,location.href),host=u.hostname.toLowerCase().replace(/^www\./,'');
    const path=(u.pathname+u.search).toLowerCase();
    const strongDirect=/\.(?:jpe?g|png|webp|avif|bmp)(?:$|[?#])/i.test(path) ||
      host==='pbs.twimg.com' || host==='i.imgur.com' || /\/(?:images?|photos?|media)\//i.test(u.pathname);
    if(!strongDirect || /\.(?:html?|php|aspx?|cgi)(?:$|[?#])/i.test(path))return '';
    if(host==='pbs.twimg.com' && /^\/media\//i.test(u.pathname))u.searchParams.set('name','orig');
    href=u.href;
  }catch{return '';}
  return window.MatomePi?.assetUrl?.(href)||href;
}
function lightboxImageSource(img){
  if(!img||img.dataset.preparedGif||img.dataset.gifClickMode==='1'||img.dataset.hoverGifReady==='1'||img.closest('.hover-gif-wrap,.youtube-inline-card,.prepared-video'))return '';
  // The article body intentionally uses a small WebP on iPhone.  The lightbox instead
  // prefers the image link/full source, then falls back to the locally saved original.
  const local=img.dataset.originalSrc||img.currentSrc||img.src||'';
  const remote=lightboxRemoteOriginal(img);
  if(remote&&local&&remote!==local)lightboxFallbackBySource.set(remote,local);
  return remote||local;
}
function rebuildLightboxGallery(preferred=''){
  const seen=new Set();lightboxGallery=[];lightboxFallbackBySource.clear();
  for(const img of contentEl?.querySelectorAll?.('img')||[]){
    if(img.closest('.instagram-static-card,[data-instagram-post-url]') && img.alt!=='Instagram投稿画像')continue;
    const src=lightboxImageSource(img);if(!src||seen.has(src))continue;seen.add(src);lightboxGallery.push(src);
  }
  if(preferred&&!seen.has(preferred))lightboxGallery.unshift(preferred);
  lightboxIndex=Math.max(0,lightboxGallery.indexOf(preferred));if(!lightboxGallery.length&&preferred){lightboxGallery=[preferred];lightboxIndex=0;}
}
function updateLightboxNav(){
  const many=lightboxGallery.length>1;
  if(lightboxPrev){lightboxPrev.hidden=!many;lightboxPrev.disabled=!many||lightboxIndex<=0;}
  if(lightboxNext){lightboxNext.hidden=!many;lightboxNext.disabled=!many||lightboxIndex>=lightboxGallery.length-1;}
  if(lightboxCounter){lightboxCounter.hidden=!lightboxGallery.length;lightboxCounter.textContent=lightboxGallery.length?`${lightboxIndex+1} / ${lightboxGallery.length}`:'';}
}
function clampLightboxPan(){
  const vw=Math.max(1,window.innerWidth||document.documentElement.clientWidth||1),vh=Math.max(1,window.innerHeight||document.documentElement.clientHeight||1);
  const sw=lightboxBaseW*lightboxScale,sh=lightboxBaseH*lightboxScale;
  const mx=Math.max(0,(sw-vw)/2+24),my=Math.max(0,(sh-vh)/2+24);
  lightboxX=Math.max(-mx,Math.min(mx,lightboxX));lightboxY=Math.max(-my,Math.min(my,lightboxY));
}
function applyLightboxTransform(){clampLightboxPan();lightboxImg.style.transform=`translate3d(${lightboxX}px,${lightboxY}px,0) scale(${lightboxScale})`;}
function resetLightboxTransform(){lightboxScale=1;lightboxX=0;lightboxY=0;lightboxTouchDistance=0;lightboxStartScale=1;applyLightboxTransform();}
function fitLightboxImage(){
  const nw=lightboxImg.naturalWidth||0,nh=lightboxImg.naturalHeight||0;if(!nw||!nh)return;
  const mobile=(window.innerWidth||0)<=860;const maxW=Math.max(120,(window.innerWidth||nw)-(mobile?20:84));const maxH=Math.max(120,(window.innerHeight||nh)-(mobile?28:64));
  const fit=Math.max(.05,Math.min(8,maxW/nw,maxH/nh));lightboxBaseW=Math.max(1,nw*fit);lightboxBaseH=Math.max(1,nh*fit);
  lightboxImg.style.width=`${lightboxBaseW}px`;lightboxImg.style.height=`${lightboxBaseH}px`;lightboxImg.style.maxWidth='none';lightboxImg.style.maxHeight='none';resetLightboxTransform();
}
function showLightboxIndex(i){
  if(!lightboxGallery.length)return;lightboxIndex=Math.max(0,Math.min(lightboxGallery.length-1,i));lightboxBaseW=lightboxBaseH=0;resetLightboxTransform();
  const src=lightboxGallery[lightboxIndex],fallback=lightboxFallbackBySource.get(src)||'';
  lightboxImg.onload=()=>fitLightboxImage();
  lightboxImg.onerror=()=>{if(fallback&&lightboxImg.getAttribute('src')!==fallback){lightboxImg.onerror=null;lightboxImg.src=fallback;return;}lightboxImg.onerror=null;};
  lightboxImg.src=src;updateLightboxNav();
}
function openLightbox(src){rebuildLightboxGallery(src);lightbox.hidden=false;document.body.style.overflow='hidden';showLightboxIndex(lightboxIndex);}
function closeLightbox(){lightbox.hidden=true;resetLightboxTransform();lightboxImg.onload=null;lightboxImg.onerror=null;lightboxImg.removeAttribute('src');lightboxImg.style.width='';lightboxImg.style.height='';document.body.style.overflow='';lightboxSwipeX=lightboxSwipeY=null;lightboxMouseDragging=false;}
function stepLightbox(delta){if(lightboxGallery.length<2)return;const next=lightboxIndex+delta;if(next<0||next>=lightboxGallery.length)return;showLightboxIndex(next);}
function setLightboxScale(next,cx=(window.innerWidth||0)/2,cy=(window.innerHeight||0)/2){
  const old=lightboxScale;next=Math.max(1,Math.min(6,next));if(Math.abs(next-old)<.001)return;
  const centerX=(window.innerWidth||0)/2+lightboxX,centerY=(window.innerHeight||0)/2+lightboxY;
  const localX=(cx-centerX)/old,localY=(cy-centerY)/old;lightboxScale=next;lightboxX=cx-(window.innerWidth||0)/2-localX*next;lightboxY=cy-(window.innerHeight||0)/2-localY*next;
  if(next<=1.001){lightboxScale=1;lightboxX=0;lightboxY=0;}applyLightboxTransform();
}
closeBtn.onclick=closeLightbox;
lightboxPrev?.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();stepLightbox(-1);});
lightboxNext?.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();stepLightbox(1);});
lightbox.addEventListener('wheel',e=>{if(lightbox.hidden)return;e.preventDefault();const factor=e.deltaY<0?1.18:(1/1.18);setLightboxScale(lightboxScale*factor,e.clientX,e.clientY);lightboxSuppressClickUntil=Date.now()+250;},{passive:false});
lightboxImg.addEventListener('dblclick',e=>{e.preventDefault();e.stopPropagation();if(lightboxScale>1.05)setLightboxScale(1);else setLightboxScale(2.5,e.clientX,e.clientY);lightboxSuppressClickUntil=Date.now()+300;});
lightboxImg.addEventListener('mousedown',e=>{if(e.button!==0||lightboxScale<=1)return;e.preventDefault();lightboxMouseDragging=true;lightboxMouseStartX=e.clientX;lightboxMouseStartY=e.clientY;lightboxMouseBaseX=lightboxX;lightboxMouseBaseY=lightboxY;lightboxImg.classList.add('is-panning');});
window.addEventListener('mousemove',e=>{if(!lightboxMouseDragging)return;e.preventDefault();lightboxX=lightboxMouseBaseX+(e.clientX-lightboxMouseStartX);lightboxY=lightboxMouseBaseY+(e.clientY-lightboxMouseStartY);applyLightboxTransform();lightboxSuppressClickUntil=Date.now()+250;});
window.addEventListener('mouseup',()=>{if(lightboxMouseDragging){lightboxMouseDragging=false;lightboxImg.classList.remove('is-panning');lightboxSuppressClickUntil=Date.now()+200;}});
lightbox.addEventListener('touchstart',e=>{if(lightbox.hidden)return;if(e.touches.length===2){lightboxSwipeX=lightboxSwipeY=null;lightboxTouchDistance=lightboxDistance(e.touches[0],e.touches[1]);lightboxStartScale=lightboxScale;}else if(e.touches.length===1){if(lightboxScale>1){lightboxPanStartX=e.touches[0].clientX;lightboxPanStartY=e.touches[0].clientY;lightboxPanBaseX=lightboxX;lightboxPanBaseY=lightboxY;}else{lightboxSwipeX=e.touches[0].clientX;lightboxSwipeY=e.touches[0].clientY;}}},{passive:true});
lightbox.addEventListener('touchmove',e=>{if(lightbox.hidden)return;if(e.touches.length===2&&lightboxTouchDistance>0){e.preventDefault();const d=lightboxDistance(e.touches[0],e.touches[1]);setLightboxScale(lightboxStartScale*(d/lightboxTouchDistance),(e.touches[0].clientX+e.touches[1].clientX)/2,(e.touches[0].clientY+e.touches[1].clientY)/2);lightboxSuppressClickUntil=Date.now()+450;}else if(e.touches.length===1&&lightboxScale>1){e.preventDefault();lightboxX=lightboxPanBaseX+(e.touches[0].clientX-lightboxPanStartX);lightboxY=lightboxPanBaseY+(e.touches[0].clientY-lightboxPanStartY);applyLightboxTransform();lightboxSuppressClickUntil=Date.now()+450;}},{passive:false});
lightbox.addEventListener('touchend',e=>{if(e.touches.length<2)lightboxTouchDistance=0;if(e.touches.length===0&&lightboxScale===1&&lightboxSwipeX!==null&&e.changedTouches?.length){const dx=e.changedTouches[0].clientX-lightboxSwipeX,dy=e.changedTouches[0].clientY-lightboxSwipeY;if(Math.abs(dx)>=60&&Math.abs(dx)>Math.abs(dy)*1.25){stepLightbox(dx<0?1:-1);lightboxSuppressClickUntil=Date.now()+350;}lightboxSwipeX=lightboxSwipeY=null;}else if(e.touches.length===1&&lightboxScale>1){lightboxPanStartX=e.touches[0].clientX;lightboxPanStartY=e.touches[0].clientY;lightboxPanBaseX=lightboxX;lightboxPanBaseY=lightboxY;}},{passive:true});
lightbox.addEventListener('click',e=>{if(Date.now()<lightboxSuppressClickUntil)return;if(e.target===lightbox)closeLightbox();});
window.addEventListener('resize',()=>{if(!lightbox.hidden&&lightboxImg.complete)fitLightboxImage();});
document.addEventListener('keydown',e=>{if(lightbox.hidden)return;if(e.key==='Escape')closeLightbox();else if(e.key==='ArrowLeft')stepLightbox(-1);else if(e.key==='ArrowRight')stepLightbox(1);});

function mobilePreparedCacheKey(url,rev=''){return 'matome_ready_prefetch_v147:'+encodeURIComponent(url||'')+'::'+encodeURIComponent(rev||'legacy');}
function consumePreparedPayload(){
  if(!readerIsMobile()||!requestedUrl)return null;
  try{const raw=sessionStorage.getItem(mobilePreparedCacheKey(requestedUrl,requestedRevision));return raw?JSON.parse(raw):null;}catch{return null;}
}
function markArticleReadAsync(){
  if (!requestedUrl || PREPARING) return;
  // PC uses reader.html inside the right-hand iframe and may auto-open the first article.
  // That must NOT count as read. Read state is created only by an explicit list click.
  if (window.parent !== window) return;
  // v0.1.213: top-level mobile articles become read only after the prepared body is first painted.
  // This keeps the list tap visually immediate; direct-open/bookmark uses the same safe path.
  try {
    const local=new Set(JSON.parse(localStorage.getItem('matome_read_v02')||'[]'));
    local.add(requestedUrl);
    localStorage.setItem('matome_read_v02',JSON.stringify([...local].slice(-3000)));
    localStorage.removeItem('matome_read_pending_v37');
  } catch {}
  // v0.1.218: share the read mark with PC/iPhone after first paint. This is
  // deliberately fire-and-forget so article rendering never waits for SQLite/network I/O.
  fetch('/api/read-state',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:requestedUrl}),cache:'no-store'}).catch(()=>{});
}

function normalizeThreadId(id){
  const v=String(id||'').trim();
  if(!v || /^(?:\?+|unknown|none|null|undefined|不明|なし|無し)$/i.test(v))return '';
  return v;
}

function makeMobileThreadMeta(num,date,time,id,tid=''){
  const meta=document.createElement('span');
  meta.className='mobile-thread-meta';
  meta.dataset.replyNum=String(num||'');
  meta.dataset.replyDate=String(date||'');
  meta.dataset.replyTime=String(time||'');
  meta.dataset.replyId=normalizeThreadId(id);
  meta.dataset.replyTid=String(tid||'').replace(/^TID\s*[:：]\s*/i,'').trim();
  return meta;
}

function mobileThreadMetaCandidates(meta){
  const num=meta.dataset.replyNum||'';
  const date=meta.dataset.replyDate||'';
  const time=meta.dataset.replyTime||'';
  const id=normalizeThreadId(meta.dataset.replyId||'');
  const tid=String(meta.dataset.replyTid||'').replace(/^TID\s*[:：]\s*/i,'').trim();
  const idPart=id?` ID:${id}`:'';
  const tidPart=tid?` TID:${tid}`:'';
  const full=`${num}:${date?` ${date}`:''}${time?` ${time}`:''}${idPart}${tidPart}`;
  const medium=`${num}:${time?` ${time}`:''}${idPart}${tidPart}`;
  const compact=id?`${num}: ID:${id}${tidPart}`:(tid?`${num}: TID:${tid}`:(time?`${num}: ${time}`:`${num}:`));
  // Always prefer the full line. Shorten only when the rendered metadata itself overflows.
  return [full,medium,compact];
}

let mobileMetaMeasureCanvas=null;
function mobileThreadMetaFits(meta,text){
  const content=meta.closest('.content');
  const viewport=(window.innerWidth||document.documentElement.clientWidth||0)-24;
  const available=Math.max(0,Math.min(content?.clientWidth||viewport,viewport));
  if(!available)return true;
  if(!mobileMetaMeasureCanvas)mobileMetaMeasureCanvas=document.createElement('canvas');
  const ctx=mobileMetaMeasureCanvas.getContext('2d');
  if(!ctx)return true;
  const style=getComputedStyle(meta);
  ctx.font=`${style.fontStyle||'normal'} ${style.fontWeight||'400'} ${style.fontSize||'11px'} ${style.fontFamily||'sans-serif'}`;
  // Small safety margin avoids clipping on Safari fractional font metrics.
  return ctx.measureText(text).width<=Math.max(0,available-4);
}

function updateMobileThreadMetaDisplay(){
  if(!readerIsMobile())return;
  for(const meta of document.querySelectorAll('.mobile-thread-meta')){
    const candidates=mobileThreadMetaCandidates(meta).filter((v,i,a)=>v&&a.indexOf(v)===i);
    let chosen=candidates[0]||'';
    for(const candidate of candidates){
      chosen=candidate;
      if(mobileThreadMetaFits(meta,candidate))break;
    }
    if(meta.textContent!==chosen)meta.textContent=chosen;
  }
}

let mobileMetaResizeTimer=0;
window.addEventListener('resize',()=>{
  clearTimeout(mobileMetaResizeTimer);
  mobileMetaResizeTimer=setTimeout(()=>updateMobileThreadMetaDisplay(),80);
},{passive:true});

function normalizeReaderTextSizing(root){
  if(!root)return;
  for(const el of root.querySelectorAll('[style],font[size]')){
    if(el.matches?.('[style]')){
      try{el.style.removeProperty('font-size');}catch{}
      if(!String(el.getAttribute('style')||'').trim())el.removeAttribute('style');
    }
    if(el.tagName==='FONT')el.removeAttribute('size');
  }
}

// v0.1.223: aggressively normalize source-site vertical spacers while preserving rich content.
// Source class CSS can leave margin/padding/min-height/height even after inline cleanup.
// Normalize only ordinary text flow. Media, AA/pre, embeds and generated cards stay protected.
function normalizeReaderArticleSpacing(root){
  if(!root)return;
  const protectedSel='pre,code,table,iframe,video,audio,picture,.hover-gif-wrap,.prepared-gif-shell,.prepared-video,.prepared-video-player,.youtube-inline-card,.x-static-card,.x-fallback-card,.x-official-embed-wrap,.instagram-static-card,.site-feedback-card';
  const mediaSel='img,picture,video,audio,source,iframe,table,pre,code,blockquote,hr,.hover-gif-wrap,.prepared-gif-shell,.prepared-video,.prepared-video-player,.youtube-inline-card,.x-static-card,.x-fallback-card,.x-official-embed-wrap,.instagram-static-card,.site-feedback-card';
  const flowSel='p,div,section,article,li,dd,dt,span,font';

  // Remove source-site vertical rhythm only from ordinary text containers.
  const ordinary=[];
  for(const el of root.querySelectorAll(flowSel)){
    if(el.closest(protectedSel))continue;
    if(el.querySelector?.(mediaSel))continue;
    ordinary.push(el);
    if(!el.classList.contains('matome-normal-flow'))el.classList.add('matome-normal-flow');
    // Avoid first-paint overhang from wide indentation inside a post.
    // Do not rewrite whitespace or apply break-all to ordinary Japanese.
    for(let node=el.firstChild;node;node=node.nextSibling){
      if(node.nodeType===3&&/\u3000{6,}/u.test(node.nodeValue)){el.classList.add('reader-text-wrap');break;}
    }
    try{
      el.style.setProperty('line-height','inherit','important');
      el.style.setProperty('margin-top','0','important');
      el.style.setProperty('margin-bottom','0','important');
      el.style.setProperty('padding-top','0','important');
      el.style.setProperty('padding-bottom','0','important');
      el.style.setProperty('min-height','0','important');
      el.style.setProperty('max-height','none','important');
      el.style.setProperty('height','auto','important');
    }catch{}
    if(!String(el.getAttribute('style')||'').trim())el.removeAttribute('style');
  }

  // Removing an empty text wrapper cannot remove a protected media node.
  // Reuse the candidates in child-first order instead of walking every
  // protected comment, card and media subtree for a second time.
  for(let i=ordinary.length-1;i>=0;i--){
    const el=ordinary[i];
    if(!String(el.textContent||'').replace(/[\u00a0\u200b\ufeff]/g,' ').trim()&&
       !el.matches('[data-reader-post],[data-reader-head]')&&
       !el.querySelector('[data-reader-post],[data-reader-head]'))el.remove();
  }

  // Only parents with a direct BR can change. Walk the child list once even
  // on old snapshots with hundreds of leading or trailing blank lines.
  const parents=new Set();
  for(const br of root.querySelectorAll('br')){
    const parent=br.parentNode;
    if(parent===root||parent.matches?.('p,div,section,article,li,dd,dt,blockquote'))parents.add(parent);
  }
  for(const parent of parents){
    if(parent.closest?.(protectedSel))continue;
    let started=false,ending=null;
    for(let node=parent.firstChild,next;node;node=next){
      next=node.nextSibling;
      if(node.nodeType===Node.TEXT_NODE&&!node.nodeValue.replace(/[\u00a0\u200b\ufeff]/g,' ').trim())continue;
      if(node.nodeType===Node.ELEMENT_NODE&&node.tagName==='BR'){
        if(!started||ending)node.remove();
        else ending=node;
      }else{
        started=true;
        ending=null;
      }
    }
    ending?.remove();
  }
}

// Japanese punctuation/AA can overhang a line even when its container fits.
// Avoid changing kinsoku rules for the rest of the article. A range walk is
// required only on the exceptional pages that actually extend the viewport.
function containReaderText(root){
  const width=document.documentElement.clientWidth;
  if(width<1||document.documentElement.scrollWidth<=width)return;
  const walk=document.createTreeWalker(root,NodeFilter.SHOW_TEXT),range=document.createRange();
  const fix=new Set();
  while(walk.nextNode()){
    const n=walk.currentNode;
    if(!n.data.trim()||n.parentElement.closest('pre,code,table,.prepared-video,button'))continue;
    range.selectNodeContents(n);
    if([...range.getClientRects()].some(b=>b.right>width||b.left < 0))
      fix.add(n.parentElement);
  }
  for(const el of fix)if(!el.classList.contains('reader-text-wrap'))el.classList.add('reader-text-wrap');
}

// An offscreen block can first be laid out after initial paint or a font
// change. Recheck only when its geometry changes; do not scan on scroll.
let pendingTextFit=0;
function scheduleTextFit(){
  if(pendingTextFit)return;
  pendingTextFit=requestAnimationFrame(()=>{
    pendingTextFit=0;
    if(contentEl.isConnected&&!articleEl.hidden)containReaderText(contentEl);
  });
}
function fitReaderAfterLayout(){
  if(!contentEl.dataset.fittingText){
    contentEl.dataset.fittingText='1';
    if(typeof ResizeObserver!=='undefined')
      new ResizeObserver(scheduleTextFit).observe(contentEl);
    contentEl.addEventListener('contentvisibilityautostatechange',event=>{
      if(!event.skipped)scheduleTextFit();
    },true);
    window.addEventListener('resize',scheduleTextFit,{passive:true});
  }
  scheduleTextFit();
}

function formatThreadHeadersForDevice(root){
  const mobile=readerIsMobile();
  const full=/(\b\d{1,5})\s*[:：]\s*[^\/\r\n]{0,180}?(\d{2,4}\/\d{1,2}\/\d{1,2}(?:\([^)]+\))?)\s*(\d{1,2}:\d{2}:\d{2}(?:\.\d+)?)?(?:\s*ID[:：]\s*([A-Za-z0-9+_./-]{4,16}))?/g;

  // PC behavior stays exactly as before.
  if(!mobile){
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    const nodes=[];while(walker.nextNode())nodes.push(walker.currentNode);
    for(const node of nodes){
      if(!node.parentElement || node.parentElement.closest('script,style,pre,code'))continue;
      const text=node.nodeValue||'';full.lastIndex=0;
      if(full.test(text)){full.lastIndex=0;node.nodeValue=text.replace(full,(_,num)=>`${num}:`);}
    }
    return;
  }

  // iPhone/mobile: normalize a complete header even when number/name/date/ID are split
  // across nested spans or links. Everything between the response number and date is
  // treated as the anonymous name field and removed.
  const header=/^\s*(\d{1,5})\s*[:：]\s*[\s\S]{0,220}?((?:\d{2}|\d{4})\/\d{1,2}\/\d{1,2}(?:\([^)]+\))?)\s*(\d{1,2}:\d{2}:\d{2}(?:\.\d+)?)?(?:\s*ID\s*[:：]\s*(?:ID\s*[:：]\s*)?([A-Za-z0-9+_./-]{2,32}))?/;

  const depth=el=>{let n=0;for(let p=el;p&&p!==root;p=p.parentElement)n++;return n;};
  const blocks=[...root.querySelectorAll('p,li,dd,dt,td,th,article,section,div')]
    .filter(el=>!el.closest('script,style,pre,code,.mobile-thread-meta'))
    .sort((a,b)=>depth(b)-depth(a));

  const textNodesOf=el=>{
    const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT,{acceptNode(node){
      if(!node.parentElement || node.parentElement.closest('script,style,pre,code,.mobile-thread-meta'))return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }});
    const arr=[];while(w.nextNode())arr.push(w.currentNode);return arr;
  };

  const replaceHeaderAcrossNodes=el=>{
    const nodes=textNodesOf(el);if(!nodes.length)return false;
    let joined='';const map=[];
    for(const node of nodes){const begin=joined.length;joined+=node.nodeValue||'';map.push([node,begin,joined.length]);}
    const m=joined.match(header);if(!m)return false;
    // Avoid rewriting a large container holding several replies when a smaller child can own it.
    const fullText=joined.trim();
    if(fullText.length>900 && el.querySelectorAll('p,li,article,section,div').length>2)return false;
    const startOffset=m.index||0,endOffset=startOffset+m[0].length;
    const locate=(offset,isEnd=false)=>{
      for(const [node,a,b] of map){
        if(offset<b || (isEnd && offset===b))return [node,Math.max(0,Math.min((node.nodeValue||'').length,offset-a))];
      }
      const node=map.at(-1)[0];return [node,(node.nodeValue||'').length];
    };
    const [sn,so]=locate(startOffset),[en,eo]=locate(endOffset,true);
    const range=document.createRange();range.setStart(sn,so);range.setEnd(en,eo);range.deleteContents();
    const meta=makeMobileThreadMeta(m[1],m[2],m[3],m[4]);
    range.insertNode(meta);
    return true;
  };

  for(const el of blocks)replaceHeaderAcrossNodes(el);

  // v0.1.62: some matome sites render reply metadata as separate sibling blocks:
  //   14: / 2026/09/23(水) / 18:29:44.54 / ID:xxxx
  // Join those pieces into the same compact metadata line before the number-only fallback runs.
  const splitNum=/^\s*(\d{1,5})\s*[:：]\s*(?:[^0-9\r\n]{0,48})?\s*$/;
  const splitDate=/^((?:\d{2}|\d{4})\/\d{1,2}\/\d{1,2}(?:\([^)]+\))?)(?:\s+(\d{1,2}:\d{2}:\d{2}(?:\.\d+)?))?(?:\s+ID\s*[:：]\s*(?:ID\s*[:：]\s*)?([A-Za-z0-9+_./-]{2,32}))?$/i;
  const splitTime=/^(\d{1,2}:\d{2}:\d{2}(?:\.\d+)?)(?:\s+ID\s*[:：]\s*(?:ID\s*[:：]\s*)?([A-Za-z0-9+_./-]{2,32}))?$/i;
  const splitId=/^(?:ID\s*[:：]\s*){1,2}([A-Za-z0-9+_./-]{2,32})$/i;
  const tidyMetaText=el=>String(el?.textContent||'').replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();
  const nextElementSiblingSkippingEmpty=el=>{
    let n=el?.nextSibling||null;
    while(n){
      if(n.nodeType===Node.TEXT_NODE){if(String(n.nodeValue||'').trim()){return null;} n=n.nextSibling;continue;}
      if(n.nodeType===Node.ELEMENT_NODE){
        if(!tidyMetaText(n) && !n.querySelector?.('img,video,iframe,table,pre')){n=n.nextSibling;continue;}
        return n;
      }
      n=n.nextSibling;
    }
    return null;
  };
  const splitStarts=[...root.querySelectorAll('p,li,dd,dt,td,th,div,span')]
    .filter(el=>el.isConnected && !el.closest('script,style,pre,code,.mobile-thread-meta') && splitNum.test(tidyMetaText(el)));
  for(const start of splitStarts){
    if(!start.isConnected || start.querySelector('.mobile-thread-meta'))continue;
    const nm=tidyMetaText(start).match(splitNum);if(!nm)continue;
    let date='',time='',id='',cur=start,consumed=[];
    for(let step=0;step<4;step++){
      const nx=nextElementSiblingSkippingEmpty(cur);if(!nx)break;
      const t=tidyMetaText(nx);
      let m=null,accepted=false;
      if(!date && (m=t.match(splitDate))){date=m[1]||'';time=m[2]||time;id=m[3]||id;accepted=true;}
      else if(!time && (m=t.match(splitTime))){time=m[1]||'';id=m[2]||id;accepted=true;}
      else if(!id && (m=t.match(splitId))){id=m[1]||'';accepted=true;}
      if(!accepted)break;
      consumed.push(nx);cur=nx;
      if(date && time && id)break;
    }
    if(!consumed.length || (!date && !time && !id))continue;
    const meta=makeMobileThreadMeta(nm[1],date,time,id);
    start.replaceWith(meta);
    for(const el of consumed)if(el.isConnected)el.remove();
  }

  // Fallback for legacy prepared cache where the whole header lives in one text node.
  // Mobile accepts both 2-digit and 4-digit years; PC behavior above remains unchanged.
  const mobileFull=/(\b\d{1,5})\s*[:：]\s*[^\/\r\n]{0,180}?((?:\d{2}|\d{4})\/\d{1,2}\/\d{1,2}(?:\([^)]+\))?)\s*(\d{1,2}:\d{2}:\d{2}(?:\.\d+)?)?(?:\s*ID\s*[:：]\s*(?:ID\s*[:：]\s*)?([A-Za-z0-9+_./-]{2,32}))?/g;
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  const nodes=[];while(walker.nextNode())nodes.push(walker.currentNode);
  for(const node of nodes){
    if(!node.parentElement || node.parentElement.closest('.mobile-thread-meta,script,style,pre,code'))continue;
    const text=node.nodeValue||'';mobileFull.lastIndex=0;
    if(mobileFull.test(text)){
      mobileFull.lastIndex=0;const frag=document.createDocumentFragment();let pos=0,m;
      while((m=mobileFull.exec(text))){
        if(m.index>pos)frag.append(document.createTextNode(text.slice(pos,m.index)));
        const meta=makeMobileThreadMeta(m[1],m[2],m[3],m[4]);frag.append(meta);pos=mobileFull.lastIndex;
      }
      if(pos<text.length)frag.append(document.createTextNode(text.slice(pos)));node.replaceWith(frag);
    }
  }

  // Some sites leave a standalone duplicate ID line after the normalized metadata,
  // e.g. `ID : ID:CLWTwReJd`. Fold it into the small metadata line instead of
  // letting it inherit the large body font. Reply number is always preserved.
  const duplicateId=/^(?:ID\s*[:：]\s*){1,2}([A-Za-z0-9+_./-]{2,32})$/i;
  for(const meta of [...root.querySelectorAll('.mobile-thread-meta')]){
    let n=meta.nextSibling,steps=0;
    while(n && steps++<4){
      if(n.nodeType===Node.TEXT_NODE){
        const raw=String(n.nodeValue||'');const t=raw.replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();
        if(!t){n=n.nextSibling;continue;}
        const m=t.match(duplicateId);
        if(m){meta.dataset.replyId=m[1];n.remove();updateMobileThreadMetaDisplay();}
        break;
      }
      if(n.nodeType===Node.ELEMENT_NODE){
        if(n.matches?.('br')){n=n.nextSibling;continue;}
        const t=String(n.textContent||'').replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();
        if(!t){n=n.nextSibling;continue;}
        const m=t.match(duplicateId);
        if(m && !n.querySelector?.('img,video,iframe,a[href]')){meta.dataset.replyId=m[1];const nx=n.nextSibling;n.remove();n=nx;updateMobileThreadMetaDisplay();continue;}
        break;
      }
      n=n.nextSibling;
    }
  }

  // v0.1.142: sources without a real thread ID may emit ID:???.
  // Treat placeholder IDs as absent metadata and remove any leftover standalone ID line.
  const placeholderIdOnly=/^(?:ID\s*[:：]\s*)+\?+$/i;
  const placeholderWalker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  const placeholderNodes=[];while(placeholderWalker.nextNode())placeholderNodes.push(placeholderWalker.currentNode);
  for(const node of placeholderNodes){
    if(!node.parentElement || node.parentElement.closest('.mobile-thread-meta,script,style,pre,code'))continue;
    const raw=String(node.nodeValue||'');
    const trimmed=raw.replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();
    if(placeholderIdOnly.test(trimmed)){node.remove();continue;}
    node.nodeValue=raw.replace(/^\s*(?:ID\s*[:：]\s*)+\?+\s*(?=(?:\r?\n|$))/i,'');
  }
  for(const el of [...root.querySelectorAll('p,div,span,li,dd,dt')]){
    if(!el.isConnected || el.closest('.mobile-thread-meta,script,style,pre,code'))continue;
    const t=String(el.textContent||'').replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();
    if(placeholderIdOnly.test(t) && !el.querySelector('img,video,iframe,a[href]'))el.remove();
  }

  // v0.1.150: Ushi32 and a few livedoor-derived pages may emit a placeholder
  // `ID:???` followed by a real `TID:...` outside the compact metadata line.
  // Keep the useful TID as compact metadata and drop the fake ID instead of
  // letting the whole tail inherit the large article-body font.
  const placeholderIdTid=/^(?:ID\s*[:：]\s*(?:\?+|unknown|none|null|undefined|不明|なし|無し)\s*)?TID\s*[:：]\s*([A-Za-z0-9+_./-]{1,64})$/i;
  const foldPlaceholderTid=(meta)=>{
    let n=meta.nextSibling,steps=0;
    while(n && steps++<6){
      if(n.nodeType===Node.TEXT_NODE){
        const t=String(n.nodeValue||'').replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();
        if(!t){n=n.nextSibling;continue;}
        const m=t.match(placeholderIdTid);
        if(m){meta.dataset.replyTid=m[1]||'';n.remove();return true;}
        return false;
      }
      if(n.nodeType===Node.ELEMENT_NODE){
        if(n.matches?.('br')){n=n.nextSibling;continue;}
        const t=String(n.textContent||'').replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();
        if(!t && !n.querySelector?.('img,video,iframe,a[href]')){n=n.nextSibling;continue;}
        const m=t.match(placeholderIdTid);
        if(m && !n.querySelector?.('img,video,iframe,a[href]')){meta.dataset.replyTid=m[1]||'';const nx=n.nextSibling;n.remove();n=nx;return true;}
        return false;
      }
      n=n.nextSibling;
    }
    return false;
  };
  let tidFolded=false;
  for(const meta of [...root.querySelectorAll('.mobile-thread-meta')]) if(foldPlaceholderTid(meta))tidFolded=true;
  if(tidFolded)updateMobileThreadMetaDisplay();

  // Very old cache can contain only the response number. Keep it visually subordinate.
  const w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);const old=[];
  while(w.nextNode())old.push(w.currentNode);
  for(const node of old){
    if(!node.parentElement || node.parentElement.closest('.mobile-thread-meta,script,style,pre,code'))continue;
    const m=(node.nodeValue||'').match(/^\s*(\d{1,5})\s*[:：](?!\d)\s*/);if(!m)continue;
    const frag=document.createDocumentFragment();
    const meta=makeMobileThreadMeta(m[1],'','','');frag.append(meta);
    frag.append(document.createTextNode((node.nodeValue||'').slice(m[0].length)));node.replaceWith(frag);
  }

  // v0.1.103: last-resort folding for old/prepared DOMs where the number was recognized
  // but date / time / ID live in separate outer siblings. This is the layout that used to
  // render `2:` at 11px while the following date/time/ID inherited the huge body font.
  // Only exact metadata-shaped blocks are consumed; ordinary reply body text is never matched.
  const metaDateOnly=/^((?:\d{2}|\d{4})\/\d{1,2}\/\d{1,2}(?:\([^)]+\))?)$/;
  const metaTimeOnly=/^(\d{1,2}:\d{2}:\d{2}(?:\.\d+)?)$/;
  const metaIdOnly=/^(?:ID\s*[:：]\s*){1,2}([A-Za-z0-9+_./-]{2,64})$/i;
  const metaCombined=/^((?:\d{2}|\d{4})\/\d{1,2}\/\d{1,2}(?:\([^)]+\))?)(?:\s+(\d{1,2}:\d{2}:\d{2}(?:\.\d+)?))?(?:\s+ID\s*[:：]\s*([A-Za-z0-9+_./-]{2,64}))?$/i;
  const metaTidy=node=>String(node?.textContent??node?.nodeValue??'').replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();
  const hasBodyMedia=node=>node?.nodeType===Node.ELEMENT_NODE && !!node.querySelector?.('img,video,iframe,table,pre,blockquote');
  const removableMetaNode=node=>{
    if(!node)return false;
    if(node.nodeType===Node.TEXT_NODE)return true;
    if(node.nodeType!==Node.ELEMENT_NODE)return false;
    return !hasBodyMedia(node);
  };
  const flowNext=(from,limitRoot)=>{
    let cur=from;
    while(cur&&cur!==limitRoot){
      let n=cur.nextSibling;
      while(n){
        if(n.nodeType===Node.TEXT_NODE && !String(n.nodeValue||'').trim()){n=n.nextSibling;continue;}
        if(n.nodeType===Node.ELEMENT_NODE && !metaTidy(n) && !hasBodyMedia(n)){n=n.nextSibling;continue;}
        return n;
      }
      cur=cur.parentNode;
    }
    return null;
  };
  const removeMetaNode=node=>{if(node?.remove)node.remove();else node?.parentNode?.removeChild(node);};
  for(const meta of [...root.querySelectorAll('.mobile-thread-meta')]){
    let anchor=meta;
    // Climb through wrappers that contain only this number/meta so outer sibling fragments are reachable.
    for(let i=0;i<4;i++){
      const p=anchor.parentElement;if(!p||p===root||p.closest('script,style,pre,code'))break;
      const t=metaTidy(p),mt=metaTidy(meta);
      if(t!==mt || hasBodyMedia(p))break;
      anchor=p;
    }
    let date=meta.dataset.replyDate||'',time=meta.dataset.replyTime||'',id=meta.dataset.replyId||'';
    let consumed=false;
    for(let step=0;step<5;step++){
      const n=flowNext(anchor,root);if(!n||!removableMetaNode(n))break;
      const t=metaTidy(n);if(!t)break;
      let m=t.match(metaCombined);
      if(m && (!date||!time||!id)){
        date=date||m[1]||'';time=time||m[2]||'';id=id||m[3]||'';removeMetaNode(n);consumed=true;continue;
      }
      if(!date && (m=t.match(metaDateOnly))){date=m[1];removeMetaNode(n);consumed=true;continue;}
      if(!time && (m=t.match(metaTimeOnly))){time=m[1];removeMetaNode(n);consumed=true;continue;}
      if(!id && (m=t.match(metaIdOnly))){id=m[1];removeMetaNode(n);consumed=true;continue;}
      // Anonymous/name field can be a separate block between number and date. Suppress it only
      // when the following visual node is unmistakably a date/time metadata fragment.
      if(!date && t.length<=80 && !/[。！？!?]{2,}/.test(t)){
        const look=flowNext(n,root),lt=metaTidy(look);
        if(look && (metaCombined.test(lt)||metaDateOnly.test(lt))){removeMetaNode(n);consumed=true;continue;}
      }
      break;
    }
    if(consumed){meta.dataset.replyDate=date;meta.dataset.replyTime=time;meta.dataset.replyId=id;}
  }
  updateMobileThreadMetaDisplay();
}



// v0.1.111: normalize reply metadata that is split across multiple DOM nodes.
// This runs for both PC and mobile and is intentionally conservative: it only
// rewrites metadata-only blocks near the start of a reply.

// v0.1.150: GOSSIP uses .ent_header for the whole reply header.  Convert it
// to the same compact number/date/ID metadata used by other 2ch-style sources.
function normalizeGossipReplyHeaders(root){
  if(!root)return 0;
  let host='';try{host=new URL(requestedUrl||location.href,location.href).hostname.toLowerCase().replace(/^www\./,'');}catch{}
  const isGossip=host==='gossip1.net'||host.endsWith('.gossip1.net');
  const clean=v=>String(v||'').replace(/\u00a0/g,' ').replace(/[ \t]+/g,' ').trim();
  const re=/^\s*(\d{1,5})\s*(?:名前\s*[：:]\s*)?.*?(?:投稿日\s*[：:]?\s*)?((?:20)?\d{2}\/\d{1,2}\/\d{1,2}(?:\([^)]{1,8}\))?)\s+(\d{1,2}:\d{2}:\d{2}(?:\.\d+)?)(?:\s+ID\s*[：:]\s*([^\s<]+))?/;
  let changed=0;
  for(const h of [...root.querySelectorAll('[data-gossip-reply-unit] .ent_header,.ent_res > .ent_header')]){
    h.classList.add('reply-meta','gossip-reply-meta');
    const t=clean(h.textContent||'');
    const m=t.match(re);
    if(!m)continue;
    const id=normalizeThreadId(m[4]||'');
    h.textContent=[`${m[1]}:`,m[2],m[3],id?`ID:${id}`:''].filter(Boolean).join(' ');
    changed++;
  }

  // v0.1.150: GOSSIP has another legacy layout where number/name/date/time/ID
  // are written directly into the reply body and split by BRs instead of .ent_header.
  // Replace only the metadata prefix; links, images and reply body remain untouched.
  if(isGossip){
    const direct=/^\s*(\d{1,5})\s*(?:[：:]?\s*)[\s\S]{0,140}?((?:20)?\d{2}\/\d{1,2}\/\d{1,2}(?:\([^)]{1,8}\))?)\s*(\d{1,2}:\d{2}:\d{2}(?:\.\d+)?)(?:\s*ID\s*[：:]\s*(\?+|[A-Za-z0-9+_./-]{2,32}))?(?=\s*(?:\n|$))/;
    const depth=el=>{let n=0;for(let p=el;p&&p!==root;p=p.parentElement)n++;return n;};
    const blocks=[...root.querySelectorAll('p,li,dd,dt,td,div,section,article')]
      .filter(el=>!el.closest('script,style,pre,code,.reply-meta,.mobile-thread-meta,.site-feedback-card'))
      .sort((a,b)=>depth(b)-depth(a));
    for(const el of blocks){
      if(!el.isConnected||el.querySelector('.reply-meta,.mobile-thread-meta'))continue;
      const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT,{acceptNode(node){
        if(!node.parentElement||node.parentElement.closest('script,style,pre,code,.reply-meta,.mobile-thread-meta,.site-feedback-card'))return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }});
      const nodes=[];while(w.nextNode())nodes.push(w.currentNode);if(!nodes.length)continue;
      let joined='';const map=[];
      for(const node of nodes){if(joined)joined+='\n';const a=joined.length;joined+=node.nodeValue||'';map.push([node,a,joined.length]);}
      const m=joined.match(direct);if(!m)continue;
      const locate=(offset)=>{
        for(const [node,a,b] of map){
          if(offset>=a&&offset<=b)return [node,Math.max(0,Math.min((node.nodeValue||'').length,offset-a))];
          if(offset<a)return [node,0];
        }
        const node=map.at(-1)[0];return [node,(node.nodeValue||'').length];
      };
      const start=m.index||0,end=start+m[0].length;
      const [sn,so]=locate(start),[en,eo]=locate(end);
      try{
        const range=document.createRange();range.setStart(sn,so);range.setEnd(en,eo);range.deleteContents();
        const meta=document.createElement('span');meta.className='reply-meta gossip-reply-meta';
        const id=normalizeThreadId(m[4]||'');
        meta.textContent=[`${m[1]}:`,m[2],m[3],id?`ID:${id}`:''].filter(Boolean).join(' ');
        range.insertNode(meta);changed++;
      }catch{}
    }
  }
  return changed;
}

function normalizeSplitReplyMeta(root){
  if(!root)return 0;
  const clean=v=>String(v||'').replace(/\u00a0/g,' ').replace(/[ \t]+/g,' ').trim();
  // RegExp.source preserves \d and \( across expression concatenation.
  const dateRe=/(?:20\d{2}\/\d{1,2}\/\d{1,2}(?:\([^)]{1,8}\))?)/.source;
  const timeRe=/(?:\d{1,2}:\d{2}:\d{2}(?:\.\d+)?)/.source;
  const idRe='(?:[A-Za-z0-9+_./-]{2,40})';
  const whole=new RegExp('^\\s*(\\d{1,5})\\s*(?:[：:]\\s*)?(?:名前[：:]\\s*)?(.{0,90}?)\\s*(?:投稿日[：:]?\\s*)?('+dateRe+')\\s*('+timeRe+')?(?:\\s*ID[：:]\\s*('+idRe+'))?\\s*$');
  const numOnly=/^\s*(\d{1,5})\s*[：:]?\s*$/;
  const nameOnly=/^\s*(?:名前[：:]\s*)?(.{1,90})\s*$/;
  const dateTime=new RegExp('^\\s*(?:投稿日[：:]?\\s*)?('+dateRe+')(?:\\s+('+timeRe+'))?\\s*$');
  const idOnly=new RegExp('^\\s*ID[：:]\\s*('+idRe+')\\s*$');
  const mediaSel='img,video,audio,iframe,table,pre,blockquote,.youtube-inline-card,.prepared-video,.x-static-card,.instagram-static-card';
  const blocks='p,li,dd,dt,div,span';
  const reserved='[data-reader-post],[data-reader-head],.reply-meta,.mobile-thread-meta,.site-feedback-card,.site-feedback-section,a,button,blockquote,pre,code,script,style,[hidden]';
  const usable=el=>el?.isConnected&&el.matches(blocks)&&!el.closest(reserved)&&
    !el.querySelector(reserved+','+mediaSel);
  const adjacent=(prev,next)=>{
    for(let n=prev.nextSibling;n&&n!==next;n=n.nextSibling){
      if(n.nodeType===1||n.nodeType===3&&n.textContent.trim())return false;
    }
    return prev.nextElementSibling===next;
  };
  const make=(num,name,date,time,id)=>{
    const el=document.createElement('div');
    el.className='reply-meta';
    const parts=[`${num}:`, clean(name).replace(/^名前[：:]\s*/,''), date, time, id?`ID:${id}`:''].filter(Boolean);
    el.textContent=parts.join(' ');
    return el;
  };
  let changed=0;
  // Case 1: all metadata is inside one small metadata-only element.
  for(const el of [...root.querySelectorAll(blocks)]){
    if(el.childElementCount>6||el.textContent.length>320||!usable(el)||el.querySelector('br')||
       (el.childElementCount>=2&&numOnly.test(clean(el.firstElementChild.textContent))))continue;
    const t=clean(el.textContent); if(!t||t.length>240)continue;
    const m=t.match(whole); if(!m||(!m[4]&&!m[5]))continue;
    // Avoid rewriting a large wrapper that merely contains a smaller matching child.
    if([...el.children].some(ch=>whole.test(clean(ch.textContent))))continue;
    const meta=make(m[1],m[2],m[3],m[4]||'',m[5]||'');
    el.replaceWith(meta); changed++;
  }
  // Case 2: number / name / date-time / ID are separate sibling elements.
  const parents=[root,...root.querySelectorAll('div,section,article,li,dd,td')];
  for(const parent of parents){
    if(parent.childElementCount<2||parent.closest(reserved))continue;
    const kids=[...parent.children];
    for(let i=0;i<kids.length;i++){
      const a=kids[i]; if(!a?.isConnected||a.textContent.length>18||!usable(a))continue;
      const nm=clean(a.textContent).match(numOnly); if(!nm)continue;
      let j=i+1,name='',date='',time='',id='',consumed=[a];
      for(;j<kids.length && j<=i+4;j++){
        const el=kids[j]; if(!usable(el)||!adjacent(kids[j-1],el))break;
        const t=clean(el.textContent); if(!t||t.length>140)break;
        let m;
        if(!date && (m=t.match(dateTime))){date=m[1];time=m[2]||'';consumed.push(el);continue;}
        if(date && !id && (m=t.match(idOnly))){id=m[1];consumed.push(el);continue;}
        if(!name && !date && !/^(?:投稿日|ID)[：:]/.test(t) && (m=t.match(nameOnly))){name=m[1];consumed.push(el);continue;}
        break;
      }
      if(!date||(!time&&!id))continue;
      const meta=make(nm[1],name,date,time,id);
      a.before(meta); for(const el of consumed)el.remove(); changed++;
    }
  }
  return changed;
}

// v0.1.111: Alfalfalfa legacy cached pages may contain recommendation cards inside
// the visual comment area. Remove only image+internal-article-link cards between
// the comment heading and the first real comment card/meta block.
function stripAlfalfalfaCommentRecommendationLeak(root){
  if(!root)return 0;
  let host='';try{host=new URL(requestedUrl||location.href).hostname.toLowerCase().replace(/^www\./,'');}catch{}
  if(host!=='alfalfalfa.com'&&!host.endsWith('.alfalfalfa.com'))return 0;
  const clean=s=>String(s||'').replace(/\s+/g,' ').trim();
  const headings=[...root.querySelectorAll('h1,h2,h3,h4,h5,h6,div,p,strong,b')].filter(el=>/^(?:アルファルファモザイクの)?コメント(?:\s*[（(]?\d+[）)]?)?$/i.test(clean(el.textContent)));
  let removed=0;
  for(const h of headings){
    let cur=h.nextElementSibling; let guard=0;
    while(cur&&guard++<40){
      if(cur.matches('.site-feedback-card,.reply-meta,.mobile-thread-meta')||cur.querySelector('.site-feedback-card,.reply-meta,.mobile-thread-meta'))break;
      const t=clean(cur.textContent);
      const links=[...cur.querySelectorAll('a[href]')]; const imgs=cur.querySelectorAll('img');
      const internal=links.some(a=>{try{const u=new URL(a.href,location.href);return /(^|\.)alfalfalfa\.com$/i.test(u.hostname)&&/\/articles\/\d+/i.test(u.pathname);}catch{return false;}});
      const looksRealComment=/(?:20\d{2}[\/.年-]\d{1,2}|ID[：:]|アルファ民)/.test(t);
      const next=cur.nextElementSibling;
      if(imgs.length&&internal&&!looksRealComment&&t.length<220){cur.remove();removed++;cur=next;continue;}
      cur=next;
    }
  }
  // Also clean the generated comment section itself if a stale cached card slipped in.
  for(const el of [...root.querySelectorAll('.site-feedback-section li,.site-feedback-section p,.site-feedback-section div')]){
    if(el.matches('.site-feedback-card,.site-feedback-meta,.site-feedback-body')||el.closest('.site-feedback-card'))continue;
    const links=[...el.querySelectorAll('a[href]')],imgs=el.querySelectorAll('img');
    const internal=links.some(a=>/alfalfalfa\.com\/articles\/\d+/i.test(a.href||''));
    if(imgs.length&&internal&&clean(el.textContent).length<220){el.remove();removed++;}
  }
  return removed;
}

function stripGossipRecommendationDisplay(root){
  if(!root)return 0;
  let host='';try{host=new URL(requestedUrl||'').hostname.toLowerCase().replace(/^www\./,'');}catch{}
  if(!(host==='gossip1.net'||host.endsWith('.gossip1.net')))return 0;
  const clean=s=>String(s||'').replace(/\s+/g,' ').trim();
  const promoRe=/^(?:オススメ記事|おすすめ記事|おススメ記事|関連記事|関連ニュース|人気記事|こちらもおすすめ|あわせて読みたい)$/i;
  const commentRe=/^(?:Comment(?:\s*[（(]\s*\d{0,6}\s*[）)])?|コメント(?:一覧)?(?:\s*[（(]\s*\d{0,6}\s*[）)])?|この記事へのコメント)$/i;
  const protectedSel='[data-gossip-reply-unit],.ent_res,.site-feedback-section,.site-feedback-card';
  const q='h1,h2,h3,h4,h5,h6,strong,b,p,div,section,aside,span,ul,ol,table';
  const leaf=(el,re)=>{const t=clean(el.textContent);return !!t&&re.test(t)&&![...el.children].some(ch=>{const ct=clean(ch.textContent);return ct&&ct.length<t.length&&re.test(ct);});};
  const replyCount=node=>(node?.querySelectorAll?.('[data-gossip-reply-unit],.ent_res,.site-feedback-card')?.length||0)+((('\n'+String(node?.innerText||node?.textContent||'')).match(/(?:^|\n)\s*(?:>>\s*)?\d{1,5}\s*[：:](?!\d)/gm)||[]).length);
  let removed=0;
  const markers=[...root.querySelectorAll(q)].filter(el=>leaf(el,promoRe));
  const comments=[...root.querySelectorAll(q)].filter(el=>leaf(el,commentRe));
  for(const marker of markers){
    if(!marker.parentNode||marker.closest(protectedSel))continue;
    const nextComment=comments.find(c=>c.parentNode&&(marker.compareDocumentPosition(c)&Node.DOCUMENT_POSITION_FOLLOWING));
    if(nextComment){
      try{
        const r=document.createRange();r.setStartBefore(marker);r.setEndBefore(nextComment);
        const tmp=document.createElement('div');tmp.appendChild(r.cloneContents());
        if(replyCount(tmp)===0&&tmp.querySelectorAll('a[href]').length>=2){r.deleteContents();removed++;continue;}
      }catch{}
    }
    let best=null,cur=marker;
    for(let depth=0;cur&&cur!==root&&depth<7;depth++,cur=cur.parentElement){
      if(cur.matches?.(protectedSel)||cur.querySelector?.(protectedSel))break;
      const links=cur.querySelectorAll?.('a[href]')?.length||0,len=clean(cur.textContent).length;
      if(replyCount(cur)===0&&links>=2&&len<=6000)best=cur;
    }
    if(best){best.remove();removed++;}else{marker.remove();removed++;}
  }
  // Variant without a visible heading: a compact island made of GOSSIP article links only.
  for(const el of [...root.querySelectorAll('ul,ol,div,section,aside,table')]){
    if(!el.parentNode||el.matches?.(protectedSel)||el.closest?.(protectedSel)||el.querySelector?.(protectedSel))continue;
    if(replyCount(el)>0)continue;
    const internal=[...el.querySelectorAll('a[href]')].filter(a=>{try{const u=new URL(a.href,location.href);return /(^|\.)gossip1\.net$/i.test(u.hostname)&&/\/article\//i.test(u.pathname);}catch{return false;}});
    const t=clean(el.textContent);
    if(internal.length>=3&&t.length<7000){el.remove();removed++;}
  }
  return removed;
}

function stripArticleFooterJunkDisplay(root){
  const clean=s=>String(s||'').replace(/\s+/g,' ').trim();
  const mediaSel='img,video,audio,iframe,.youtube-inline-card,.prepared-video,.x-static-card,.instagram-static-card,[data-instagram-post-url]';
  const protectedGossipSel='[data-gossip-reply-unit],.site-feedback-section,.site-feedback-card,'+
    '[data-reader-post],[data-reader-head],[data-required-reply="1"],.ent_res,.ent_body_p,.t_h,.t_b,.resBody,.res-text,.res_body,.mobile-thread-meta,.reply-meta';
  const exact=/^(?:人気記事画像RSS|最新記事[（(]外部[）)]|お勧め記事[（(]外部[）)]|おすすめ記事[（(]外部[）)]|人気記事リストRSS|人気サイトヘッドライン|楽天市場|逆アクセスランキング|Amazon人気アイテム|最新コメント|カテゴリー|アーカイブ|リンク|About|Comment\s*[（(]\s*\d+\s*[）)]|コメント\s*[（(]\s*\d+\s*[）)])$/i;
  const disclosure=/(?:Amazonアソシエイト|楽天アフィリエイト|その他ASP|プロモーションを含みます|当ブログについて|広告を掲載|アフィリエイト・プログラム)/i;
  for(const el of [...root.querySelectorAll('footer,aside,nav,div,p,li,span,a')]){
    if(!el.isConnected)continue;
    if(el.matches?.(protectedGossipSel)||el.closest?.(protectedGossipSel)||el.querySelector?.(protectedGossipSel))continue;
    const t=clean(el.textContent); if(!t||t.length>1200)continue;
    if((exact.test(t)||disclosure.test(t))&&!el.querySelector(mediaSel)){ const wrap=el.closest('footer,aside,section,ul,ol')||el; if(clean(wrap.textContent).length<1800&&!wrap.querySelector(mediaSel+','+protectedGossipSel))wrap.remove();else el.remove(); }
  }
  for(const list of [...root.querySelectorAll('ul,ol')]){
    if(!list.isConnected||list.matches?.(protectedGossipSel)||list.closest?.(protectedGossipSel)||list.querySelector?.(protectedGossipSel)||list.querySelector(mediaSel))continue; const vals=[...list.querySelectorAll(':scope > li')].map(li=>clean(li.textContent)).filter(Boolean); if(!vals.length||vals.length>5)continue;
    const hasDate=vals.some(t=>/(?:20\d{2}年\d{1,2}月\d{1,2}日|20\d{2}[.\/-]\d{1,2}[.\/-]\d{1,2})/.test(t)); const hasCount=vals.some(t=>/^(?:0|\d+\s*(?:コメ|コメント)|Comment\s*[（(]?\d+[）)]?)$/i.test(t)); if(hasDate&&hasCount)list.remove();
  }
  for(const f of [...root.querySelectorAll('iframe[src]')]){ if(/(?:https?:\/\/)?(?:www\.)?(?:x|twitter)\.com\/|platform\.(?:x|twitter)\.com/i.test(f.getAttribute('src')||'')){ const w=f.closest('.x-official-embed-wrap,blockquote,div')||f; w.remove(); } }

  // v0.1.91: 既存完成キャッシュでも、本文途中・末尾に巻き込まれた回遊UIを表示時に除去する。
  // 引用元 / via / 元スレは本文として残す。
  const markerRe=/^(?:[★☆⭐🔥\s]*)?(?:NEXT\s+STORY\b|次の記事を読む(?:\s*→)?|更新一覧|RSS(?:ヘッドライン|一覧)?|おすすめ(?:記事|サイト)?(?:\d+)?|オススメ(?:記事|サイト)?(?:\d+)?|関連記事|関連ニュース|ピックアップ(?:記事)?|人気記事|人気の記事|記事人気ランキング|人気ランキング|アクセスランキング|注目記事|注目ランキング|新着記事|こちらもおすすめ|あわせて読みたい|この記事を読んだ人(?:はこちら|におすすめ)?|よく読まれている(?:記事|ニュース)?|今読まれている(?:記事|ニュース)?|話題の記事|話のタネに関する最新の話題|本日のおすすめニュース|最近の人気記事|過去\d+日(?:間)?の人気記事|厳選おすすめまとめ|他の人が読んでる記事(?:（外部）|\(外部\))?|この記事をシェアする[！!]?|その他おすすめサイト|相互RSS|人気サイトヘッドライン|サイト内ランキング|最新記事一覧|カテゴリ一覧|カテゴリー|タグ(?:一覧)?|コメントありがとうございます|コメント一覧(?:\s*[（(]?\d+[）)]?)?|最新のコメントへ(?:\s*[（(]?\d+[）)]?)?|\d+コメント|不思議ネットとは|スポンサードリンク|スポンサーリンク|PR|AD|Sponsored)(?:[:：]?\s*)$/i;
  const sourceRe=/^(?:引用元|転載元|元スレ|source|via)\s*[:：]?/i;
  const replyCount=node=>{
    const txt='\n'+String(node?.innerText||node?.textContent||'');
    const structural=(node?.querySelectorAll?.('.resHtml,.resBody,.t_h,.t_b,[data-required-reply="1"],[data-gossip-reply-unit],.site-feedback-card')?.length||0);
    const selfProtected=(node?.matches?.('[data-gossip-reply-unit],.site-feedback-card')?1:0);
    return (txt.match(/(?:^|\n)\s*(?:>>\s*)?\d{1,5}\s*[：:](?!\d)/gm)||[]).length + structural + selfProtected;
  };
  const labels=[...root.querySelectorAll('h1,h2,h3,h4,h5,h6,nav,aside,section,div,p,ul,ol,table,span,strong,b,a')].filter(el=>{
    if(!el.isConnected)return false;
    if(el.matches?.(protectedGossipSel)||el.closest?.(protectedGossipSel)||el.querySelector?.(protectedGossipSel))return false;
    const t=clean(el.textContent);if(!t||t.length>320||sourceRe.test(t)||!markerRe.test(t))return false;
    return ![...el.children].some(ch=>{const ct=clean(ch.textContent);return ct&&ct.length<t.length&&ct.length<=320&&markerRe.test(ct)&&!sourceRe.test(ct);});
  });
  for(const label of labels){
    try{
      const after=document.createRange();after.setStartBefore(label);after.setEnd(root,root.childNodes.length);
      const aft=document.createElement('div');aft.appendChild(after.cloneContents());
      if(aft.querySelector(protectedGossipSel+','+mediaSel)||replyCount(aft)>0){
        removeInlineIndex(label,requestedUrl);
        continue;
      }
      const before=document.createRange();before.setStart(root,0);before.setEndBefore(label);
      const bef=document.createElement('div');bef.appendChild(before.cloneContents());if(clean(bef.textContent).length<180&&replyCount(bef)<1)continue;
      after.deleteContents();break;
    }catch{}
  }
  // ラベル無しの大量リンク尾部も保険で切る。
  let seen=0;const children=[...root.children];
  for(let i=0;i<children.length;i++){
    const el=children[i];if(!el.isConnected)continue;
    if(el.matches?.(protectedGossipSel)||el.closest?.(protectedGossipSel)||el.querySelector?.(protectedGossipSel))continue;
    const t=clean(el.textContent);seen+=t.length;if(seen<180)continue;
    const links=el.querySelectorAll('a[href]').length;const short=[...el.querySelectorAll('a[href]')].filter(a=>{const x=clean(a.textContent);return x.length>=4&&x.length<=180;}).length;
    if(replyCount(el)>0)continue;
    if(short>=5 || (links>=7 && t.length<1800)){
      for(let j=i;j<children.length;j++)children[j].remove();break;
    }
  }

  // v0.1.91: already-completed snapshots also get provider-specific tail cleanup immediately.
  let host='';try{host=new URL(requestedUrl||'').hostname.toLowerCase().replace(/^www\./,'');}catch{}
  const cutFromText=(re)=>{
    const w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);const ns=[];while(w.nextNode())ns.push(w.currentNode);
    for(const n of ns){const raw=String(n.nodeValue||'');const m=raw.match(re);if(!m)continue;try{const r=document.createRange();r.setStart(n,Math.max(0,m.index||0));r.setEnd(root,root.childNodes.length);r.deleteContents();return true;}catch{}}
    return false;
  };
  if(host==='gossip1.net'||host.endsWith('.gossip1.net')){
    // v0.1.114: real GOSSIP replies continue after recommendation/Comment labels; never cut the tail by text.
  }
  if(host==='negisoku.com'||host.endsWith('.negisoku.com')){
    const w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);const ns=[];while(w.nextNode())ns.push(w.currentNode);
    const hit=ns.find(n=>/^\s*引用元\s*[:：]/.test(String(n.nodeValue||'')));
    if(hit){try{let block=hit.parentElement;while(block&&block!==root){const t=clean(block.textContent);if(t.length<=1200&&/引用元\s*[:：]/.test(t)&&block.querySelectorAll('a[href]').length<=3)break;block=block.parentElement;}const r=document.createRange();if(block&&block!==root)r.setStartAfter(block);else r.setStartAfter(hit);r.setEnd(root,root.childNodes.length);r.deleteContents();}catch{}}
  }
  if(host==='fesoku.net'||host.endsWith('.fesoku.net')){
    // v0.1.111: Fesoku uses a visible "Comment" section for additional reader replies.
    // Older display cleanup deleted everything from this heading onward, which removed valid replies.
    // Keep the Comment section; generic promo cleanup above still removes recommendation blocks.
  }
  if(host==='nanjpride.blog.jp'||host==='rock1963roll.livedoor.blog'||(host==='blog.livedoor.jp'&&/\/rock1963roll\//i.test(new URL(requestedUrl||'').pathname))){
    // ID:nanj_pride が別DOMに分割されても、9800: の偽レスから後ろを即削除。
    if(!cutFromText(/(?:^|[\n\r])\s*9800\s*[:：]/m)){
      const hit=[...root.querySelectorAll('div,p,li,td,section,article,span,font,b,strong')]
        .filter(el=>/^\s*9800\s*[:：]/.test(clean(el.textContent)))
        .sort((a,b)=>clean(a.textContent).length-clean(b.textContent).length)[0];
      if(hit){try{const r=document.createRange();r.setStartBefore(hit);r.setEnd(root,root.childNodes.length);r.deleteContents();}catch{}}
    }
  }
  const removePromoCluster=(markerRe)=>{
    const markers=[...root.querySelectorAll('h1,h2,h3,h4,h5,h6,strong,b,p,div,section,aside,ul,ol,table,span')].filter(el=>{
      const t=clean(el.textContent);if(!t||t.length>160||!markerRe.test(t))return false;
      return ![...el.children].some(ch=>{const ct=clean(ch.textContent);return ct&&ct.length<t.length&&markerRe.test(ct);});
    });
    for(const marker of markers){let best=null,cur=marker;for(let d=0;cur&&cur!==root&&d<6;d++,cur=cur.parentElement){const links=cur.querySelectorAll?.('a[href]')?.length||0;const len=clean(cur.textContent).length;if(replyCount(cur)===0&&links>=2&&len<=5000)best=cur;if(replyCount(cur)>0)break;}if(best){best.remove();return true;}marker.remove();return true;}return false;
  };
  if(host==='crx7601.com'||host.endsWith('.crx7601.com')){
    while(removePromoCluster(/^(?:🔥\s*)?今読まれている注目ニュース$/)){}
    cutFromText(/(?:^|[\n\r])\s*[【\[]?応援登録のお願い[】\]]?\s*(?:$|[\n\r])/m);
  }
  if(host==='kinisoku.com'||host.endsWith('.kinisoku.com')||(host==='blog.livedoor.jp'&&/\/kinisoku\//i.test(new URL(requestedUrl||'').pathname))){
    const terminalRe=/^(?:※?関連記事|キニ速の全記事一覧|この記事を読んだ方はこんな記事も読んでいます)$/;
    const markers=[...root.querySelectorAll('h1,h2,h3,h4,h5,h6,strong,b,p,div,section,aside,ul,ol,table,span')]
      .filter(el=>terminalRe.test(clean(el.textContent)))
      .sort((a,b)=>clean(a.textContent).length-clean(b.textContent).length);
    for(const marker of markers){
      try{
        const r=document.createRange();r.setStartBefore(marker);r.setEnd(root,root.childNodes.length);
        const after=document.createElement('div');after.appendChild(r.cloneContents());
        if(replyCount(after)===0){r.deleteContents();break;}
      }catch{}
      removePromoCluster(terminalRe);
    }
    while(removePromoCluster(/^(?:人気記事\s*[・／\/]\s*最新記事|人気記事・最新記事)$/)){}
  }
}

function maybeRefreshUshi32Prepared(article){
  let host='';try{host=new URL(article?.original_url||requestedUrl||'').hostname.toLowerCase().replace(/^www\./,'');}catch{}
  if(host!=='usi32.com')return false;
  if(contentEl.querySelector('.usi32-lead-image'))return false;
  const key='matome_usi32_lead_guard_v164:'+encodeURIComponent(requestedUrl||'');
  const generation=String(article?.revision||article?.ready_time||requestedRevision||'legacy');
  let already=false;try{already=sessionStorage.getItem(key)===generation;}catch{}
  if(already)return false;
  try{sessionStorage.setItem(key,generation);}catch{}
  fetch('/api/reprepare',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:requestedUrl})})
    .then(()=>pollPreparedRevision(article?.revision||article?.ready_time||requestedRevision||''))
    .catch(()=>{});
  // Keep the already-completed snapshot visible while the fixed revision is rebuilt.
  return false;
}


function pollPreparedRevision(oldRevision,onReady=null){
  const before=String(oldRevision||'');let tries=0;
  const tick=async()=>{
    if(++tries>60)return;
    try{
      const api='/api/ready-article?url='+encodeURIComponent(requestedUrl)+'&poll='+Date.now();
      const res=await fetch(api,{cache:'no-store'});const data=await res.json();
      const next=String(data?.article?.revision||'');
      if(res.ok && next && next!==before){
        try{onReady?.(next);}catch{}
        // A background reprepare must not reload the page underneath someone
        // actively reading. The fresh revision is picked up on the next open.
        if(!PREPARING && window.scrollY>80){
          console.info('READER_REVISION_DEFERRED',JSON.stringify({url:requestedUrl,revision:next}));
          return;
        }
        saveReaderScroll();
        const q=new URLSearchParams(location.search);q.set('rev',next);
        location.replace(location.pathname+'?'+q.toString());return;
      }
    }catch{}
    setTimeout(tick,1500);
  };
  setTimeout(tick,1200);
}

function maybeRefreshProviderPrepared(article){
  let host='';try{host=new URL(article?.original_url||requestedUrl||'').hostname.toLowerCase().replace(/^www\./,'');}catch{}
  const html=String(article?.html||'');
  const current=contentEl.innerHTML||'';
  const hasInstaLink=/(?:instagram\.com\/(?:p|reel|tv)\/)/i.test(html+current);
  const hasLocalInsta=[...contentEl.querySelectorAll('.instagram-static-card[data-instagram-post-id]')].some(card=>!!card.querySelector('img[alt="Instagram投稿画像"]'));
  // Rebuild only when this article actually contains an Instagram post whose local
  // prepared image is still missing.  Site name alone must never enqueue a rebuild.
  if(!(hasInstaLink&&!hasLocalInsta))return false;
  const key='matome_provider_guard_v164:'+encodeURIComponent(requestedUrl||'');
  let already=false;try{already=localStorage.getItem(key)==='1';}catch{}
  if(already)return false;
  try{localStorage.setItem(key,'1');}catch{}
  fetch('/api/reprepare',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:requestedUrl})})
    .then(()=>pollPreparedRevision(article?.revision||article?.ready_time||requestedRevision||''))
    .catch(()=>{});
  return false;
}


// v0.1.257: An X/photo fallback is usable, but not a genuinely complete reply-1 media
// snapshot. Retry just this article periodically, without evicting the old body.
// Repair legacy prepared X link cards that contain only text/t.co and no preview.
// Keep the current saved snapshot visible during one-article re-preparation.
function maybeRepairMissingXCardPreview(article) {
  const cards=[...contentEl.querySelectorAll('.x-static-card')];
  const missing=cards.some(card=>{
    if(card.querySelector('img,video,.prepared-video,.x-static-media'))return false;
    const text=String(card.textContent||'');
    return /https?:\/\/t\.co\/[A-Za-z0-9]+/i.test(text);
  });
  if(!missing)return false;
  const key='matome_x_card_image_repair_v259:'+encodeURIComponent(requestedUrl||'');
  const now=Date.now();
  let last=0;
  try{last=Number(localStorage.getItem(key)||0)}catch{}
  if(last>now-24*60*60*1000)return false;
  try{localStorage.setItem(key,String(now))}catch{}
  fetch('/api/reprepare',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({url:requestedUrl})})
    .then(response=>response.ok?pollPreparedRevision(String(article?.revision||article?.ready_time||'')):null)
    .catch(()=>{});
  return false;
}

function maybeRepairRequiredReplyMedia(article) {
  const damaged=(article?.warnings||[]).filter(w=>w?.required_reply===true&&w?.completed===false);
  if(!damaged.length)return false;
  const now=Date.now(), revision=String(article?.revision||article?.ready_time||'');
  const key='matome_reply1_media_repair_v257:'+encodeURIComponent(requestedUrl||'');
  let previous={};
  try {previous=JSON.parse(localStorage.getItem(key)||'{}')||{};}catch{}
  if(previous.revision===revision && now-Number(previous.at||0)<6*60*60*1000)return false;
  try {localStorage.setItem(key,JSON.stringify({revision,at:now}));}catch{}
  fetch('/api/reprepare',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({url:requestedUrl})})
    .then(response=>response.ok?pollPreparedRevision(revision):null)
    .catch(()=>{});
  return false;
}

// A missing reply #2+ is independent of X image repair. Count only
// forum-style reply headers, not article/site comment counters.
function matometanewsVisibleReplyCount(root) {
  if(!root)return 0;
  const raw=String(root.innerText||root.textContent||'').replace(/\u00a0/g,' ');
  const lines=(raw.match(/(?:^|\n)\s*(?:>>\s*)?\d{1,5}\s*(?:[：:](?!\d)|名前\s*[：:])/gm)||[]).length;
  const headers=root.querySelectorAll?.('.reply-meta,.mobile-thread-meta,.t_h,.resHeader')?.length||0;
  return Math.max(lines,headers);
}
// v0.1.261: A previously prepared 1000mg article may be nothing but
// the site's global YouTube slogan. Repair only this article on viewing it.
function maybeRepair1000mgArticle(article){
  let host='';try{host=new URL(article?.original_url||requestedUrl||'').hostname.toLowerCase().replace(/^www\./,'');}catch{}
  if(host!=='1000mg.jp')return false;
  const text=String(contentEl.innerText||contentEl.textContent||'');
  const media=contentEl.querySelectorAll('video,.prepared-video,.youtube-inline-card,.x-static-card,iframe,a[data-video-embed-fallback],a[href*="video.twimg.com"],a[href*="youtube.com"],a[href*="x.com/"],a[href*="twitter.com/"]').length;
  const cards=contentEl.querySelectorAll('.site-feedback-card').length;
  const title=String(article?.title||'');
  const isIntro=/1000mgはYouTubeを中心に/.test(text);
  const thin=text.replace(/\s+/g,'').length<140;
  if(!(isIntro && (thin||media===0)) && !(/[【\[]動画[】\]]/.test(title)&&media===0&&cards===0))return false;
  const key='matome_1000mg_article_repair_v261:'+encodeURIComponent(requestedUrl||'');
  const now=Date.now(),revision=String(article?.revision||article?.ready_time||'');
  let last={};
  try{last=JSON.parse(localStorage.getItem(key)||'{}')||{};}catch{}
  if(last.revision===revision&&now-Number(last.at||0)<24*60*60*1000)return false;
  try{localStorage.setItem(key,JSON.stringify({revision,at:now}));}catch{}
  fetch('/api/reprepare',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:requestedUrl})})
    .then(res=>res.ok?pollPreparedRevision(revision):null).catch(()=>{});
  return false;
}

function maybeRepairMatometanewsReplies(article){
  let host='';try{host=new URL(article?.original_url||requestedUrl||'').hostname.toLowerCase().replace(/^www\./,'');}catch{}
  if(host!=='matometanews.com')return false;
  const actual=matometanewsVisibleReplyCount(contentEl);
  const source=Number(article?.reply_stats?.source||0);
  const hasThreadLink=/(?:転載元スレッド|転送元スレッド)/.test(contentEl.textContent||'') ||
    !!contentEl.querySelector('a[href*="/test/read.cgi/"]');
  // New snapshots know exact source count; legacy snapshots can still
  // self-repair when they show only reply 1 and a forum source link.
  if(!(source>=2 && actual<source) && !(source===0 && actual<=1 && hasThreadLink))return false;
  const key='matome_matometanews_reply_repair_v260:'+encodeURIComponent(requestedUrl||'');
  const now=Date.now(),revision=String(article?.revision||article?.ready_time||'');
  let last={};
  try{last=JSON.parse(localStorage.getItem(key)||'{}')||{};}catch{}
  if(last.revision===revision && now-Number(last.at||0)<24*60*60*1000)return false;
  try{localStorage.setItem(key,JSON.stringify({revision,at:now}));}catch{}
  fetch('/api/reprepare',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({url:requestedUrl})})
    .then(res=>res.ok?pollPreparedRevision(revision):null).catch(()=>{});
  return false;
}

// v0.1.71: older snapshots may contain reply marker 1 but lose the actual reply-1 payload
// (Imgur / Instagram / X / video / quote / URL).  Detect only that narrow symptom and queue
// this one article for rebuild; never rebuild the whole 500-item set.
function maybeRefreshMissingFirstReply(article){
  const clean=s=>String(s||'').replace(/\s+/g,' ').trim();
  const els=[...contentEl.querySelectorAll('p,div,section,li,td,dd,dt,blockquote,span,font')];
  const markerInfo=(el)=>{
    const t=clean(el.textContent);let m=t.match(/^(?:>>\s*)?(\d{1,5})\s*[：:](?!\d)/);
    if(m)return Number(m[1]);m=t.match(/^(?:>>\s*)?(\d{1,5})\s*$/);return m?Number(m[1]):null;
  };
  const markers=els.filter(el=>{const n=markerInfo(el);if(n==null)return false;return ![...el.children].some(ch=>markerInfo(ch)!=null);});
  const first=markers.find(el=>markerInfo(el)===1)||null;
  const second=markers.find(el=>markerInfo(el)===2)||null;
  let suspicious=false;
  if(!first){
    // Old cached articles can start at reply 2 with reply 1 missing entirely.
    // Only call for repair if a numbered thread (2,3) is actually present.
    if(!second||!markers.some(el=>markerInfo(el)===3 && !!(second.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_FOLLOWING)))return false;
    suspicious=true;
  }else{
    const i=markers.indexOf(first);
    const next=markers.slice(i+1).find(el=>markerInfo(el)===2 && !!(first.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_FOLLOWING));
    if(!next)return false;
    let text='',media=0;
    try{
      const r=document.createRange();r.setStartBefore(first);r.setEndBefore(next);const frag=r.cloneContents();
      text=clean(frag.textContent).replace(/^(?:>>\s*)?1\s*[：:]?\s*/,'').trim();
      media=frag.querySelectorAll('img,picture,video,audio,iframe,blockquote,a[href],.prepared-video,.youtube-inline-card,.x-static-card,.instagram-static-card,[data-instagram-post-url]').length;
    }catch{return false;}
    const title=String(article?.title||'');
    suspicious=media===0 && (text.length<=4 || (/[【\[]?(?:画像|動画)[】\]]?/i.test(title) && text.length<=16));
  }
  if(!suspicious)return false;
  const key='matome_reply1_guard_v169:'+encodeURIComponent(requestedUrl||'');
  const generation=String(article?.revision||article?.ready_time||requestedRevision||'legacy');
  let already=false;try{already=sessionStorage.getItem(key)===generation;}catch{}
  if(already)return false;
  try{sessionStorage.setItem(key,generation);}catch{}
  fetch('/api/reprepare',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:requestedUrl})})
    .then(()=>pollPreparedRevision(article?.revision||article?.ready_time||requestedRevision||''))
    .catch(()=>{});
  return false;
}

function maybeRefreshLateSiteComments(article){
  let u=null,host='';try{u=new URL(article?.original_url||requestedUrl||'');host=u.hostname.toLowerCase().replace(/^www\./,'');}catch{}
  const vipper=host==='news23vip.livedoor.blog'||(host==='blog.livedoor.jp'&&/\/news23vip\//i.test(u?.pathname||''));
  const target=(host==='alfalfalfa.com'||host.endsWith('.alfalfalfa.com')||host==='gossip1.net'||host.endsWith('.gossip1.net')||vipper);
  if(!target)return false;
  // アルファ/GOSSIP/VIPPERな俺は公開後に読者コメントが増える。完成時点で0件/少数でも成功扱いのため、
  // 新しい記事を実際に開いた時だけ一定間隔で現在HTMLを取り直す。本文表示は待たせない。
  const now=Date.now();
  const sourceTime=Number(article?.source_time||0);
  // Prepared snapshots use epoch milliseconds; tolerate older second timestamps.
  const sourceMs=sourceTime>0&&sourceTime<1e11?sourceTime*1000:sourceTime;
  const age=sourceMs?now-sourceMs:0;
  if(age && age<4*60*1000)return false;
  if(age && age>72*60*60*1000)return false;
  const key='matome_late_comments_v198:'+host+':'+encodeURIComponent(requestedUrl||'');
  let last=0;try{last=Number(localStorage.getItem(key)||0);}catch{}
  if(last && now-last<30*60*1000)return false;
  try{localStorage.setItem(key,String(now));}catch{}
  fetch('/api/reprepare',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:requestedUrl})})
    .then(()=>pollPreparedRevision(article?.revision||article?.ready_time||requestedRevision||''))
    .catch(()=>{});
  return false;
}

function alfalfaDisplayReplyCount(root){
  if(!root)return 0;
  let strict=0;
  const nums=new Set();
  try{
    const probe=root.cloneNode(true);
    for(const el of probe.querySelectorAll('.site-feedback-section,#ld_blog_article_comment_entries,#comment,#comments,.comment-list,.comments'))el.remove();
    // v0.1.144: related cards can contain numeric text. Remove them before establishing
    // the reply-integrity baseline, or a successful cleanup is mistaken for lost replies.
    stripAlfalfalfaLegacyRelatedDisplay(probe);
    // Alfalfalfa's current DOM puts reply numbers as plain text separated only by <br>.
    // innerText on detached/inert DOM does not reliably preserve those line breaks, so
    // materialize BRs as newline text nodes before counting.
    for(const br of [...probe.querySelectorAll('br')])br.replaceWith(document.createTextNode('\n'));
    const t=String(probe.textContent||'').replace(/\r/g,'\n');
    strict=(t.match(/(?:^|\n)\s*(?:>>\s*)?\d{1,5}(?:\s*[：:](?!\d)|\s+名前\s*[：:])/gm)||[]).length;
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
  }catch{}
  return Math.max(strict,nums.size);
}

function maybeFallbackThinPrepared(article){
  let u=null,host='';try{u=new URL(article?.original_url||requestedUrl||'');host=u.hostname.toLowerCase().replace(/^www\./,'');}catch{}
  const alf=host==='alfalfalfa.com'||host.endsWith('.alfalfalfa.com');
  const kono=host==='konoyubitomare.jp';
  const world=host==='world-fusigi.net';
  const vipper=host==='news23vip.livedoor.blog'||(host==='blog.livedoor.jp'&&/\/news23vip\//i.test(u?.pathname||''));
  // Avoid forcing layout on every article just to check four site templates.
  if(!alf&&!kono&&!world&&!vipper)return false;
  const rawText=String(contentEl.innerText||contentEl.textContent||'');
  const t=rawText.replace(/\s+/g,' ').trim();
  const numbered=alf?alfalfaDisplayReplyCount(contentEl):(rawText.match(/(?:^|\n)\s*\d{1,5}\s*[：:](?!\d)/gm)||[]).length;
  const media=contentEl.querySelector('img,video,.prepared-video,.youtube-inline-card,.x-static-card,.instagram-static-card,[data-instagram-post-url]');
  const navNoise=/(?:人気サイトヘッドライン|楽天市場|Amazon人気アイテム|livedoor\s*Blog|最新コメント|アーカイブ)/i.test(t);
  const suspicious=(alf && (numbered<2 || (t.length<350 && !media))) ||
    (kono && (navNoise || (t.length<220 && !media))) ||
    (world && (/(?:本日のおすすめニュース|アクセスランキング|不思議ネットとは)/.test(t.slice(0,500)) || (numbered<2 && t.length<260))) ||
    (vipper && t.length<180 && numbered<2 && !media);
  if(!suspicious)return false;
  const guardKey='matome_reprepare_guard_v223:'+encodeURIComponent(requestedUrl||'');
  const generation=String(article?.revision||article?.ready_time||requestedRevision||'legacy');
  let already=false;try{already=sessionStorage.getItem(guardKey)===generation;}catch{}
  if(!already){
    try{sessionStorage.setItem(guardKey,generation);}catch{}
    fetch('/api/reprepare',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:requestedUrl})}).catch(()=>{});
  }
  if(!already)pollPreparedRevision(article?.revision||article?.ready_time||requestedRevision||'');
  // Never throw a completed article back into the slow live extractor.
  // Show the old completed snapshot now and replace it only after a new revision is ready.
  return false;
}
function canonicalDisplayMediaKey(raw=''){
  let u=String(raw||'').trim();if(!u)return '';
  try{const x=new URL(u,location.href);const h=x.hostname.toLowerCase().replace(/^www\./,'');
    if(h==='i.imgur.com'||h==='imgur.com'){const parts=x.pathname.split('/').filter(Boolean);let id=parts.pop()||'';id=id.replace(/\.(?:jpe?g|png|gif|webp|avif)$/i,'');if(id)return 'imgur:'+id.toLowerCase();}
    x.hash='';for(const k of ['width','height','w','h','name'])x.searchParams.delete(k);return x.toString();
  }catch{return u;}
}
function dedupePreparedMediaDisplay(root){
  if(!root)return;
  const scopes=new WeakMap();
  const scoped=readerMediaKeys(scopes);
  dedupeReaderStatuses(root,scoped);
  const iseen=new Set();
  const iPreferred=[...root.querySelectorAll('.instagram-static-card')];
  const iOthers=[...root.querySelectorAll('[data-instagram-post-id],[data-instagram-post-url],blockquote.instagram-media')].filter(el=>!iPreferred.includes(el));
  for(const card of [...iPreferred,...iOthers]){
    const raw=card.dataset?.instagramPostUrl||card.getAttribute?.('data-instgrm-permalink')||card.querySelector?.('a[href*="instagram.com/"]')?.href||'';const id=card.dataset?.instagramPostId||(((raw.match(/\/(?:p|reel|tv)\/([^/]+)/i)||[])[1]))||'';
    if(!id)continue;const ref=scoped(card,id);if(iseen.has(ref)){card.remove();continue;}iseen.add(ref);
  }
  retainReaderPhotos(root,canonicalDisplayMediaKey,scoped);
  collapseAdjacentPosters(root);
  pruneReaderImgurLinks(root,canonicalDisplayMediaKey,scoped);
}

function stripNews4vipQualityDisplay(root){
  let host='';try{host=new URL(requestedUrl||'').hostname.toLowerCase().replace(/^www\./,'');}catch{}
  if(host!=='news4vip.livedoor.biz')return;
  const c=x=>String(x||'').replace(/\s+/g,' ').trim();
  const replyRe=/^(?:>>\s*)?\d{1,5}(?:\s*[：:](?!\d)|\s+名前\s*[：:])/;
  const sourceLabel=/^(?:引用元|元スレ|転載元)\s*[:：]/;
  const sourceUrl=/(?:https?:\/\/)?(?:[^\s/]+\.)?(?:5ch\.net|5ch\.io|2ch\.net|bbspink\.com|open2ch\.net)\/test\/read\.cgi\//i;
  const leadMetaExact=[
    /^人気記事(?:\s*[（(]\s*画像付\s*[）)])?$/i,
    /^20\d{2}年\d{1,2}月\d{1,2}日(?:\s+\d{1,2}:\d{2})?$/,
    /^コメント\s*[（(]?\s*\d*\s*[）)]?$/i,
  ];
  const isReply=el=>!!el&&replyRe.test(c(el.textContent));
  const all=[...root.querySelectorAll('div,p,li,span,font,b,strong,small,td')];
  const firstReply=all.find(el=>isReply(el) && ![...el.children].some(ch=>isReply(ch))) || all.find(isReply) || null;
  const beforeFirst=node=>{
    if(!firstReply||!node)return true;
    if(node===firstReply||node.contains?.(firstReply))return false;
    return !!(node.compareDocumentPosition(firstReply)&Node.DOCUMENT_POSITION_FOLLOWING);
  };

  const walker=document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT);
  const remove=[];
  while(walker.nextNode()){
    const node=walker.currentNode;
    if(!beforeFirst(node))continue;
    if(node.nodeType===Node.TEXT_NODE){
      let raw=String(node.nodeValue||'');
      const lines=raw.split(/(\r?\n)/);let changed=false;
      for(let i=0;i<lines.length;i+=2){const t=c(lines[i]);if(t&&leadMetaExact.some(re=>re.test(t))){lines[i]='';changed=true;}}
      if(changed)node.nodeValue=lines.join('');
      continue;
    }
    const el=node,t=c(el.textContent);
    if(!t||el.querySelector?.('img,picture,video,iframe,blockquote'))continue;
    if(leadMetaExact.some(re=>re.test(t)))remove.push(el);
  }
  remove.sort((a,b)=>b.querySelectorAll('*').length-a.querySelectorAll('*').length);
  for(const el of remove)if(el.isConnected&&!el.contains(firstReply))el.remove();

  const parents=[root,...root.querySelectorAll('p,div,li,blockquote,td')];
  for(const parent of parents){
    if(!parent.isConnected)continue;
    const kids=[...parent.childNodes],segs=[];let seg=[];
    const flush=(br=null)=>{if(seg.length||br)segs.push({nodes:seg,br});seg=[];};
    for(const n of kids){if(n.nodeType===Node.ELEMENT_NODE&&n.tagName==='BR')flush(n);else seg.push(n);}flush(null);
    for(let i=0;i<segs.length;i++){
      const s=segs[i],text=c(s.nodes.map(n=>n.textContent||'').join(' ')),hrefs=[];
      for(const n of s.nodes){if(n.nodeType===Node.ELEMENT_NODE){if(n.matches?.('a[href]'))hrefs.push(n.href||n.getAttribute('href')||'');for(const a of n.querySelectorAll?.('a[href]')||[])hrefs.push(a.href||a.getAttribute('href')||'');}}
      if(!sourceLabel.test(text)||(!sourceUrl.test(text)&&!hrefs.some(h=>sourceUrl.test(h))))continue;
      for(const n of s.nodes)n.remove();s.br?.remove();
      const nx=segs[i+1];if(nx){const nt=c(nx.nodes.map(n=>n.textContent||'').join(' '));if(/^\d{1,4}\)$/.test(nt)&&!replyRe.test(nt)){for(const n of nx.nodes)n.remove();nx.br?.remove();}}
    }
  }
  for(const el of [...root.querySelectorAll('p,div,li,blockquote')]){
    if(!el.isConnected)continue;const t=c(el.textContent);if(!sourceLabel.test(t))continue;
    const hrefs=[...el.querySelectorAll('a[href]')].map(a=>a.href||a.getAttribute('href')||'');
    if((sourceUrl.test(t)||hrefs.some(h=>sourceUrl.test(h)))&&!isReply(el))el.remove();
  }

  const replies=[...root.querySelectorAll('div,p,li,span,font,td')].filter(el=>isReply(el)&&![...el.children].some(ch=>isReply(ch)));
  const last=replies[replies.length-1]||null;
  if(last){
    const after=node=>node!==last&&!node.contains?.(last)&&!!(last.compareDocumentPosition(node)&Node.DOCUMENT_POSITION_FOLLOWING);
    const tail=[...root.querySelectorAll('a,button,span,div,p,li,ul,ol,nav,small,b,strong')].filter(after);
    for(const el of tail){
      if(!el.isConnected||el.querySelector('img,picture,video,iframe,blockquote'))continue;
      const t=c(el.textContent);
      const nav=/^(?:B!|Check|前の記事|このBlogのトップへ|次の記事|トップへ戻る|はてなブックマーク)$/i.test(t)
        || /^(?:前の記事\s*[|｜]?\s*)?(?:このBlogのトップへ)(?:\s*[|｜]?\s*次の記事)?$/i.test(t)
        || /^(?:[・･\.\s]*)$/.test(t);
      if(nav)el.remove();
    }
  }
}


function stripItsokuLeadMetaDisplay(root){
  let host='';try{host=new URL(requestedUrl||'').hostname.toLowerCase().replace(/^www\./,'');}catch{}
  if(host!=='itsoku.org'&&!host.endsWith('.itsoku.org'))return;
  const c=x=>String(x||'').replace(/\s+/g,' ').trim();
  const replyRe=/^(?:>>\s*)?\d{1,5}(?:\s*[：:](?!\d)|\s+名前\s*[：:])/;
  const all=[...root.querySelectorAll('div,p,li,span,font,b,strong,small,td')];
  const firstReply=all.find(el=>replyRe.test(c(el.textContent))&&![...el.children].some(ch=>replyRe.test(c(ch.textContent)))) || all.find(el=>replyRe.test(c(el.textContent))) || null;
  const beforeFirst=node=>!firstReply || (node!==firstReply&&!node.contains?.(firstReply)&&!!(node.compareDocumentPosition(firstReply)&Node.DOCUMENT_POSITION_FOLLOWING));
  const dateRe=/^20\d{2}年\d{1,2}月\d{1,2}日\s+\d{1,2}:\d{2}$/;
  const commentsRe=/^\d+\s+Comments?$/i;
  const labelRe=/^(?:カテゴリ|タグ)\s*[:：]\s*$/;
  const blockRe=/^(?:カテゴリ|タグ)\s*[:：]\s*[^\n]{1,100}$/;
  for(const el of [...root.querySelectorAll('div,p,li,span,small,section,dl,dt,dd')].filter(beforeFirst)){
    if(!el.isConnected||el.querySelector('img,picture,video,iframe,blockquote'))continue;
    const t=c(el.textContent);if(!t)continue;
    if(dateRe.test(t)||commentsRe.test(t)||blockRe.test(t)){el.remove();continue;}
    if(labelRe.test(t)){
      const next=el.nextElementSibling;el.remove();
      if(next&&beforeFirst(next)&&!next.querySelector('img,picture,video,iframe,blockquote')){
        const nt=c(next.textContent);if(nt&&nt.length<=100&&!replyRe.test(nt)&&!dateRe.test(nt)&&!commentsRe.test(nt)&&!labelRe.test(nt))next.remove();
      }
    }
  }
}

function stripDisplayChrome(root,base=requestedUrl){
  stripRestoredOffers(root);
  const clean=s=>String(s||'').replace(/\s+/g,' ').trim();
  const mediaSel='img,video,audio,iframe,.youtube-inline-card,.prepared-video,.x-static-card,.instagram-static-card,[data-instagram-post-url]';
  const protectedContentSel=articleParts.protectedSelector;
  const {affiliate}=articleParts;
  const early=[...root.querySelectorAll('nav,div,p,ul,ol,li,span')].slice(0,120);
  for (const el of early) {
    if (!el.isConnected) continue;
    if(el.matches?.(protectedContentSel)||el.closest?.(protectedContentSel)||el.querySelector?.(protectedContentSel))continue;
    if(el.closest('[data-reader-post],[data-reader-head],[data-required-reply="1"],.ent_res,.ent_body_p,.t_h,.t_b,.resBody,.res-text,.res_body,.mobile-thread-meta,.reply-meta')||el.querySelector('[data-reader-post],[data-reader-head]'))continue;
    const t=clean(el.textContent);
    if (!t || t.length>420) continue;
    if (/^\d+\s*(?:コメ|コメント)$/.test(t) && !el.querySelector(mediaSel)) { el.remove(); continue; }
    if (/^(?:Date|Category)\s*[:：]?/i.test(t) && t.length<100 && !el.querySelector(mediaSel)) { el.remove(); continue; }
    const as=el.querySelectorAll(':scope > a[href],:scope > span > a[href]');
    if (as.length>=2 && /(?:>|›|»|＞)/.test(t) && !el.querySelector(mediaSel)) { el.remove(); continue; }
    if (/^(?:スポンサーリンク|スポンサードリンク|広告|PR)$/i.test(t)) {
      articleParts.removeLabel(root,el);
    }
  }
  for(const a of [...root.querySelectorAll('a[href]')]){
    if(affiliate.test(a.href||'')&&!isReaderStoreCitation(a))articleParts.remove(root,a);
  }
  // Remove standalone promotional image cards that survive without a plain sponsor label.
  for (const img of [...root.querySelectorAll('img')]) {
    if(img.closest?.(protectedContentSel))continue;
    const a=img.closest('a[href]');
    const wrap=img.closest('figure,p,li,div') || img;
    const meta=clean(`${img.alt||''} ${img.title||''} ${a?.textContent||''} ${wrap.getAttribute?.('class')||''} ${wrap.getAttribute?.('id')||''}`);
    const href=a?.href||''; const src=img.currentSrc||img.src||'';
    // A post can contain a screenshot discussing a sale or an advert.
    // Treat alt text alone as insufficient evidence inside a numbered post.
    if(img.closest('[data-reader-post]')&&!affiliate.test(href)&&!affiliate.test(src)&&
       (!a||/\.(?:png|jpe?g|gif|webp|avif)(?:[?#]|$)/i.test(href)))continue;
    const evidence=typeof articlePhotoEvidence==='function'?articlePhotoEvidence(img,meta,base,true):meta;
    const promo=affiliate.test(href)||affiliate.test(src)||/(?:スポンサー|広告|Amazon|楽天|商品を購入|セール|ad[-_ ]?banner|affiliate|promo)/i.test(evidence)||/(?:^|[\s【[(（])PR(?:$|[\s】\])）:：])/i.test(evidence);
    if (!promo) continue;
    articleParts.remove(root,img);
  }
  for (const box of [...root.querySelectorAll('ul,ol')]) if (!box.matches?.(protectedContentSel)&&!box.closest?.(protectedContentSel)&&!box.querySelector?.(protectedContentSel)&&!clean(box.textContent) && !box.querySelector(mediaSel)) box.remove();
}


function stripAlfalfalfaLegacyRelatedDisplay(root){
  if(!root)return 0;
  let host='';try{host=new URL(requestedUrl||location.href).hostname.toLowerCase().replace(/^www\./,'');}catch{}
  if(host!=='alfalfalfa.com'&&!host.endsWith('.alfalfalfa.com'))return 0;
  const clean=s=>String(s||'').replace(/\s+/g,' ').trim();
  const relatedRe=/^関連記事(?:一覧)?\s*[：:]?$/i;
  const cardSel='a,li,ul,ol,figure,nav,aside,[class*="related"],[id*="related"],[class*="recommend"],[id*="recommend"],[class*="ranking"],[id*="ranking"]';
  const isReplyBoundary=node=>{
    if(!node)return false;
    if(node.nodeType===Node.TEXT_NODE){
      const raw=String(node.nodeValue||'').replace(/\u00a0/g,' ').trim();
      if(!/^\d{1,5}$/.test(raw))return false;
      const p=node.parentElement;
      if(p?.closest?.(cardSel))return false;
      return true;
    }
    if(node.nodeType!==Node.ELEMENT_NODE)return false;
    if(node.closest?.(cardSel))return false;
    const t=clean(node.textContent||'');
    if(!/^\d{1,5}\s*(?:[：:](?!\d)|$)/.test(t) || /^(?:20\d{2})\b/.test(t))return false;
    if(node.querySelector?.('a,img,video,iframe'))return false;
    return ![...node.children||[]].some(ch=>/^\d{1,5}\s*(?:[：:](?!\d)|$)/.test(clean(ch.textContent||'')));
  };
  const markerStarts=[];
  const doc=root.ownerDocument||document;
  const mw=doc.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  let m;
  while((m=mw.nextNode())){
    if(!relatedRe.test(clean(m.nodeValue)))continue;
    let start=m;
    let p=m.parentElement;
    while(p && p!==root && relatedRe.test(clean(p.textContent)) && !p.querySelector('a,img,video,iframe')){
      start=p;p=p.parentElement;
    }
    if(!markerStarts.some(x=>x===start || (x.contains&&x.contains(start))))markerStarts.push(start);
  }
  // Legacy caches can wrap the heading in an element whose text is exact, with no
  // standalone marker text node left after browser normalization.
  for(const el of [...root.querySelectorAll('h1,h2,h3,h4,h5,h6,div,p,span,strong,b')]){
    if(!relatedRe.test(clean(el.textContent)))continue;
    if(el.querySelector('a,img,video,iframe'))continue;
    if(markerStarts.some(x=>x===el || (x.contains&&x.contains(el)) || (el.contains&&el.contains(x))))continue;
    markerStarts.push(el);
  }
  const findFollowingReplyBoundary=marker=>{
    const walker=doc.createTreeWalker(root,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT);
    let n;
    while((n=walker.nextNode())){
      if(n===marker || (marker.contains&&marker.contains(n)))continue;
      let follows=false;try{follows=!!(marker.compareDocumentPosition(n)&Node.DOCUMENT_POSITION_FOLLOWING);}catch{}
      if(follows && isReplyBoundary(n))return n;
    }
    return null;
  };
  let removed=0;
  for(const marker of markerStarts){
    // v0.1.146: accept markers inside detached clones too; root containment is the
    // meaningful condition, not attachment to the live document.
    if(!marker || (marker!==root && !root.contains(marker)))continue;
    const next=findFollowingReplyBoundary(marker);
    if(next){
      try{
        const r=doc.createRange();
        r.setStartBefore(marker);r.setEndBefore(next);r.deleteContents();removed++;
        continue;
      }catch{}
    }
    const el=marker.nodeType===Node.ELEMENT_NODE?marker:marker.parentElement;
    const local=el?.closest?.('ul,ol,section,aside,[class*="related"],[id*="related"],[class*="recommend"],[id*="recommend"]')||el||marker;
    if(local?.remove){local.remove();removed++;}
  }
  return removed;
}

function maybeRefreshSiteProfileNow(article){
  let u=null,host='';try{u=new URL(article?.original_url||requestedUrl||'');host=u.hostname.toLowerCase().replace(/^www\./,'');}catch{}
  const vipper=host==='news23vip.livedoor.blog'||(host==='blog.livedoor.jp'&&/\/news23vip\//i.test(u?.pathname||''));
  const target=host==='alfalfalfa.com'||host.endsWith('.alfalfalfa.com')||host==='gossip1.net'||host.endsWith('.gossip1.net')||vipper;
  if(!target)return false;
  // v0.1.104: one forced rebuild per article/device for semantic comment profiles,
  // including VIPPERな俺. This also covers old articles outside the 72h late-comment window.
  const key='matome_site_profile_v213:'+encodeURIComponent(requestedUrl||'');
  const pendingKey=key+':pending';
  let done=false,pending=0;try{done=localStorage.getItem(key)==='1';pending=Number(localStorage.getItem(pendingKey)||0);}catch{}
  if(done)return false;
  if(pending && Date.now()-pending<10*60*1000)return false;
  try{localStorage.setItem(pendingKey,String(Date.now()));}catch{}
  fetch('/api/reprepare',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:requestedUrl})})
    .then(res=>{if(!res.ok)throw new Error('reprepare failed');pollPreparedRevision(article?.revision||article?.ready_time||requestedRevision||'',()=>{try{localStorage.setItem(key,'1');localStorage.removeItem(pendingKey);}catch{}});})
    .catch(()=>{try{localStorage.removeItem(pendingKey);}catch{}});
  return true;
}

function hydrateInstagramLiveEmbeds(root){
  if(!root)return;
  for(const card of root.querySelectorAll('[data-instagram-post-url]')){
    if(card.querySelector('img,iframe.instagram-live-embed'))continue;
    const raw=String(card.dataset.instagramPostUrl||'').trim();
    let canonical='',kind='p';
    try{
      const u=new URL(raw,location.href),h=u.hostname.toLowerCase().replace(/^www\./,'');
      const m=u.pathname.match(/^\/(p|reel|tv)\/([A-Za-z0-9_-]+)/i);
      if((h==='instagram.com'||h.endsWith('.instagram.com'))&&m){kind=m[1].toLowerCase();canonical=`https://www.instagram.com/${kind}/${m[2]}/`;}
    }catch{}
    if(!canonical)continue;
    if(!card.classList.contains('instagram-static-card'))card.classList.add('instagram-static-card');
    const frame=document.createElement('iframe');
    frame.className='instagram-live-embed';
    frame.src=canonical+'embed/';
    frame.title='Instagram投稿';
    frame.loading='lazy';frame.scrolling='no';frame.setAttribute('allowtransparency','true');
    frame.referrerPolicy='strict-origin-when-cross-origin';
    frame.allow='autoplay; clipboard-write; encrypted-media; picture-in-picture; web-share';
    const fallback=card.querySelector('.instagram-static-fallback');
    if(fallback)fallback.replaceWith(frame);else card.prepend(frame);
  }
}



// v0.1.125: 2chコピペ保存道場は旧Livedoor系の固定幅・小文字レイアウトを本文HTMLに残すことがある。
// 表示時だけ元サイトのレイアウト指定を無効化し、レス先頭情報を小さいメタ行へ分離する。
function normalize2chCopipeDisplay(root, pageUrl=''){
  if(!root)return 0;
  let host='';try{host=new URL(pageUrl||location.href,location.href).hostname.toLowerCase().replace(/^www\./,'');}catch{}
  if(host!=='2chcopipe.com')return 0;
  root.classList.add('site-2chcopipe');
  root.dataset.site2chcopipe='1';

  const structural='div,p,section,article,main,table,tbody,thead,tfoot,tr,td,th,ul,ol,li,dl,dt,dd,font,span,small,big';
  for(const el of root.querySelectorAll(structural)){
    if(el.closest('.x-static-card,.x-fallback-card,.instagram-static-card,.youtube-inline-card,.prepared-video,.site-feedback-card'))continue;
    const st=el.style;
    if(!st)continue;
    for(const prop of ['font-size','line-height','width','min-width','max-width','margin-left','margin-right','left','right','float']){
      try{st.removeProperty(prop);}catch{}
    }
    el.removeAttribute('width');
  }

  const clean=v=>String(v||'').replace(/\u00a0/g,' ').replace(/[ \t]+/g,' ').trim();
  const metaRe=/^\s*(\d{1,5})\s*(?:名前\s*[：:]\s*)?(.{0,100}?)\s*(?:投稿日\s*[：:]?\s*)?(20\d{2}\/\d{1,2}\/\d{1,2}(?:\([^)]{1,8}\))?)\s+(\d{1,2}:\d{2}:\d{2}(?:\.\d+)?)\s*(?:ID\s*[：:]\s*([A-Za-z0-9+_./-]{2,60}))?\s*$/;
  const makeMeta=m=>{
    const el=document.createElement('div');el.className='reply-meta copipe-reply-meta';
    el.textContent=[`${m[1]}:`,clean(m[2]).replace(/^名前\s*[：:]\s*/,''),m[3],m[4],m[5]?`ID:${m[5]}`:''].filter(Boolean).join(' ');
    return el;
  };
  let changed=0;

  // Metadata may be a standalone element.
  for(const el of [...root.querySelectorAll('p,li,dd,dt,div,span,font,td')]){
    if(!el.isConnected||el.closest('.reply-meta,.site-feedback-card,.x-static-card,.instagram-static-card,.youtube-inline-card,.prepared-video,script,style,pre,code'))continue;
    if(el.querySelector('img,video,iframe,table,blockquote'))continue;
    const t=clean(el.textContent);if(!t||t.length>260)continue;
    const m=t.match(metaRe);if(!m)continue;
    if([...el.children].some(ch=>metaRe.test(clean(ch.textContent))))continue;
    el.replaceWith(makeMeta(m));changed++;
  }

  // Older pages often put metadata/body in one element separated only by <br>.
  // Replace metadata-only BR segments in-place so media/X cards keep their DOM position.
  for(const parent of [root,...root.querySelectorAll('p,div,li,dd,td,section')]){
    if(!parent.isConnected||parent.closest('.site-feedback-card,.x-static-card,.instagram-static-card,.youtube-inline-card,.prepared-video,script,style,pre,code'))continue;
    if(![...parent.childNodes].some(n=>n.nodeType===Node.ELEMENT_NODE&&n.tagName==='BR'))continue;
    const kids=[...parent.childNodes];let seg=[];
    const flush=(br)=>{
      if(!seg.length){seg=[];return;}
      const text=clean(seg.map(n=>n.textContent||'').join(' '));const m=text.match(metaRe);
      if(m){
        const meta=makeMeta(m);seg[0].before(meta);for(const n of seg)n.remove();if(br)br.remove();changed++;
      }
      seg=[];
    };
    for(const n of kids){if(n.nodeType===Node.ELEMENT_NODE&&n.tagName==='BR')flush(n);else seg.push(n);}flush(null);
  }
  return changed;
}

/* Viewing only attaches light interactions; extraction and media analysis are already finished. */
// Bound the entire JSON read, including response-body delivery. iOS may
// suspend an outstanding fetch across device lock; never hold UI guards forever.
const liveRequests = new Set();
async function fetchLiveJSON(url, options={}, timeout=12000) {
  const controller=new AbortController();
  liveRequests.add(controller);
  let timer;
  try {
    return await Promise.race([
      (async()=>{
        const response=await fetch(url,{...options,cache:'no-store',signal:controller.signal});
        if(!response.ok){const error=new Error('HTTP '+response.status);error.status=response.status;throw error;}
        return await response.json();
      })(),
      new Promise((_,reject)=>{
        controller.signal.addEventListener('abort',()=>reject(new Error('通信を再試行してください')),{once:true});
        timer=setTimeout(()=>controller.abort(),timeout);
      })
    ]);
  } finally {clearTimeout(timer);liveRequests.delete(controller);}
}
document.addEventListener('visibilitychange',()=>{
  if(document.hidden)for(const controller of liveRequests)controller.abort();
});

async function fetchPreparedArticleWithRetry(api) {
  let lastError=null;
  for(let attempt=0;attempt<2;attempt++){
    if(attempt){
      // Lease renewal is best effort. Never await an unbounded request before retry.
      void fetchLiveJSON('/api/ready-lease?url='+encodeURIComponent(requestedUrl),{},3000).catch(()=>{});
      await new Promise(resolve=>setTimeout(resolve,120));
    }
    try{
      const data=await fetchLiveJSON(api,{},7000);
      if(await readerCheckedPayload(data,requestedUrl,requestedRevision))return data;
      lastError=new Error('この記事の本文を取得できません');
    }catch(e){lastError=e;}
  }
  throw lastError || new Error('通信が復帰してから再試行してください。');
}

async function loadPreparedArticle() {
  let data=consumePreparedPayload();
  if (!(await readerCheckedPayload(data,requestedUrl,requestedRevision,true))) {
    const api='/api/ready-article?url='+encodeURIComponent(requestedUrl)+(requestedRevision?'&rev='+encodeURIComponent(requestedRevision):'');
    data=await fetchPreparedArticleWithRetry(api);
  }
  const article=data.article;
  const mobileImageProfile=data.mobile_image || {enabled:false,max_width:720,quality:55};
  const displayedTitle=readerDisplayHeadline(params.get("title"),article.title,siteName,requestedUrl,article.original_url);
  titleEl.textContent=displayedTitle;document.title=displayedTitle;
  originalLink.href=article.original_url || requestedUrl;
  metaEl.replaceChildren();
  if (siteName) { const src=document.createElement('span'); src.className='reader-source-badge'; src.textContent=siteName; metaEl.append(src); }
  if(article.ready_time!=null && Number.isFinite(new Date(article.ready_time).getTime())){
    const tm=document.createElement('span'); tm.textContent='公開 '+new Intl.DateTimeFormat('ja-JP',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(article.ready_time)); metaEl.append(tm);
  }
  // Build in an inert template first.  Browser engines cannot start fetching original images
  // before mobile URLs/loading hints are installed, which avoids wasted data and speeds first paint.
  const template=document.createElement('template');template.innerHTML=readerMediaMarkup(article.html);
  repairStoredImageNotices(template.content);
  restoreInnerProductText(template.content,article.original_url||requestedUrl,article.html);
  removeRepeatedReaderLead(template.content,article.original_url||requestedUrl,article.title);
  removeStoredShareLabel(template.content,article.original_url||requestedUrl,article.title);
  removeLegacyForumCopies(template.content,article);
  if(typeof cleanStoredArticleLinks==='function')cleanStoredArticleLinks(template.content,article.original_url||requestedUrl);
  // Existing cached snapshots may include a publisher's preload, CSS or tracking
  // pixel background. Filter before attaching even when reading offline.
  for(const el of template.content.querySelectorAll('base,link,meta,script,style,object,embed'))el.remove();
  for(const el of template.content.querySelectorAll('[srcdoc],[ping],[background],[style]')){
    el.removeAttribute('srcdoc');el.removeAttribute('ping');el.removeAttribute('background');
    if(/url\s*\(/i.test(el.getAttribute('style')||''))el.removeAttribute('style');
  }
  // Earlier captures include the site logo even when there is no direct
  // main > article > section chain. Require its two independent labels.
  if(/^https?:\/\/(?:www\.)?crx7601\.com\//i.test(article.original_url||requestedUrl)){
    for(const logo of template.content.querySelectorAll('header a[aria-label="おーるじゃんる トップページ"]')){
      if(!logo.closest('article,[data-reader-post],.site-feedback-section')&&
         logo.querySelector('img[alt="おーるじゃんる"]')&&!logo.textContent.trim())logo.remove();
    }
  }
  // Prepared reader feedback is already text-only. Keep it outside legacy
  // footer/header heuristics until they finish, including host-specific restores.
  const feedback=template.content.querySelector('.site-feedback-section[data-reader-feedback="1"]');
  if(feedback && article.comment_stats?.kind==='structured')feedback.remove();
  const typedHeaders=!!template.content.querySelector('[data-reader-head][data-reader-number]');
  let preIndex=0;
  for(const img of template.content.querySelectorAll('img')){
    reserveReaderPhoto(img);
    img.decoding='async';img.loading=(preIndex++<2?'eager':'lazy');
    if(img.closest('.youtube-inline-card,.prepared-video'))continue;
    if(!img.dataset.preparedGif){
      const original=img.getAttribute('src')||'';img.dataset.originalSrc=original;
      if(readerIsMobile()&&mobileImageProfile.enabled&&/^\/prepared\/assets\//.test(original)){
        img.setAttribute('src','/api/mobile-image?src='+encodeURIComponent(original)+'&w='+encodeURIComponent(mobileImageProfile.max_width)+'&q='+encodeURIComponent(mobileImageProfile.quality));
      }
    }
  }
  contentEl.replaceChildren(template.content.cloneNode(true));
  // Save real 1000mg WordPress comments before any generic display cleanup.
  let saved1000mgComments=null,saved1000mgCommentCount=0;
  try{
    const h=new URL(requestedUrl||article.original_url||'').hostname.toLowerCase().replace(/^www\./,'');
    if(h==='1000mg.jp'){
      const section=contentEl.querySelector('.site-feedback-section[data-site1000mg-comments="1"]');
      saved1000mgCommentCount=section?.querySelectorAll('.site-feedback-card').length||0;
      if(saved1000mgCommentCount>0)saved1000mgComments=section.cloneNode(true);
    }
  }catch{}
  // Protect all already-stored MatometaNews forum replies before generic
  // display cleanup (which otherwise can prune reply blocks).
  let matometaDisplayBackup=null,matometaDisplayCount=0;
  try{
    const host=new URL(requestedUrl||article.original_url||'').hostname.toLowerCase().replace(/^www\./,'');
    if(host==='matometanews.com'){
      matometaDisplayCount=matometanewsVisibleReplyCount(contentEl);
      if(matometaDisplayCount>=2)matometaDisplayBackup=contentEl.cloneNode(true);
    }
  }catch{}
  // v0.1.138: capture Esuteru prepared comments BEFORE the very first display normalizer.
  // v0.1.138 backed them up after normalize2chCopipeDisplay(), so articles that were
  // collapsed from hundreds/thousands of prepared cards to one card could only restore
  // that already-collapsed one-card copy. Keep the untouched prepared section first.
  let esuteruDisplayBackup=null;
  let esuteruDisplayBefore=0;
  try{
    const eh=new URL(requestedUrl||article.original_url||'').hostname.toLowerCase().replace(/^www\./,'');
    if(eh==='blog.esuteru.com'||eh.endsWith('.blog.esuteru.com')){
      esuteruDisplayBefore=contentEl.querySelectorAll('.site-feedback-card').length;
      const sec=contentEl.querySelector('.site-feedback-section');
      if(sec && esuteruDisplayBefore>0) esuteruDisplayBackup=sec.cloneNode(true);
    }
  }catch{}
  if(!typedHeaders)normalize2chCopipeDisplay(contentEl, requestedUrl||article.original_url||'');
  try{
    const eh=new URL(requestedUrl||article.original_url||'').hostname.toLowerCase().replace(/^www\./,'');
    if(eh==='blog.esuteru.com'||eh.endsWith('.blog.esuteru.com')){
      console.info('ESUTERU_DISPLAY_INITIAL',JSON.stringify({url:requestedUrl,before:esuteruDisplayBefore,after:contentEl.querySelectorAll('.site-feedback-card').length}));
    }
  }catch{}

  // v0.1.125: keep an untouched copy of prepared GOSSIP content before any display-only cleanup.
  // Some legacy GOSSIP layouts survive preparation correctly but are over-pruned only at display time.
  // Restore only when cleanup reduced protected replies/comments, so already-correct articles are unchanged.
  let gossipDisplayBackup=null;
  let gossipDisplayBefore={body:0,comments:0};
  try{
    const gh=new URL(requestedUrl||article.original_url||'').hostname.toLowerCase().replace(/^www\./,'');
    if(gh==='gossip1.net'||gh.endsWith('.gossip1.net')){
      const gossipPromoRemovedBeforeBackup=stripGossipRecommendationDisplay(contentEl);
      if(gossipPromoRemovedBeforeBackup)console.info('GOSSIP_PROMO_CLEAR',JSON.stringify({url:requestedUrl,removed:gossipPromoRemovedBeforeBackup,stage:'before-backup'}));
      gossipDisplayBefore={
        body:contentEl.querySelectorAll('[data-gossip-reply-unit]').length,
        comments:contentEl.querySelectorAll('.site-feedback-card').length
      };
      if(gossipDisplayBefore.body||gossipDisplayBefore.comments)gossipDisplayBackup=contentEl.cloneNode(true);
    }
  }catch{}
  // v0.1.141: Alfalfalfa standalone-number replies can be valid prepared content.
  // Preserve the untouched snapshot and restore it if display-only cleanup drops reply signals.
  let alfalfaDisplayBackup=null;
  let alfalfaDisplayBefore=0;
  try{
    const ah=new URL(requestedUrl||article.original_url||'').hostname.toLowerCase().replace(/^www\./,'');
    if(ah==='alfalfalfa.com'||ah.endsWith('.alfalfalfa.com')){
      // v0.1.146: clear Alfalfalfa's in-body related-article island BEFORE the
      // integrity backup is captured.  Previously cleanup removed it, then the
      // guard restored an older backup containing the same related cards.
      const relatedRemovedBeforeBackup=stripAlfalfalfaLegacyRelatedDisplay(contentEl);
      alfalfaDisplayBefore=alfalfaDisplayReplyCount(contentEl);
      if(alfalfaDisplayBefore>0)alfalfaDisplayBackup=contentEl.cloneNode(true);
      if(relatedRemovedBeforeBackup)console.info('ALFALFA_RELATED_CLEAR',JSON.stringify({url:requestedUrl,removed:relatedRemovedBeforeBackup,stage:'before-backup'}));
    }
  }catch{}
  // First-paint fast path: the snapshot is already validated.  Reveal it before
  // display-only cleanup/header normalization so the user never stares at "読み込み中…".
  // Normalize in the same task as the first reveal: do not paint the raw snapshot
  // and then remove spacers/comments one frame later (which shifts the reader).
  loadingEl.hidden=true;articleEl.hidden=false;
  applyReaderFont(localStorage.getItem(readerFontKey())||16,false);
  fetch('/api/ready-lease?url='+encodeURIComponent(requestedUrl),{cache:'no-store'}).catch(()=>{});
  removePublisherNavigation(contentEl,requestedUrl);
  stripDisplayChrome(contentEl);
  stripNews4vipQualityDisplay(contentEl);
  stripItsokuLeadMetaDisplay(contentEl);
  stripArticleFooterJunkDisplay(contentEl);
  stripGossipRecommendationDisplay(contentEl);
  stripAlfalfalfaLegacyRelatedDisplay(contentEl);
  stripAlfalfalfaCommentRecommendationLeak(contentEl);
  try{
    const ah=new URL(requestedUrl||article.original_url||'').hostname.toLowerCase().replace(/^www\./,'');
    if(ah==='alfalfalfa.com'||ah.endsWith('.alfalfalfa.com')){
      let after=alfalfaDisplayReplyCount(contentEl);
      let restored=false;
      if(alfalfaDisplayBackup && after<alfalfaDisplayBefore){
        contentEl.replaceChildren(...[...alfalfaDisplayBackup.childNodes].map(n=>n.cloneNode(true)));
        after=alfalfaDisplayReplyCount(contentEl); restored=true;
      }
      console.info('ALFALFA_DISPLAY',JSON.stringify({url:requestedUrl,before:alfalfaDisplayBefore,after,restored}));
    }
  }catch{}
  try{
    const h=new URL(requestedUrl||'').hostname.toLowerCase().replace(/^www\./,'');
    if(h==='gossip1.net'||h.endsWith('.gossip1.net')){
      let bodyCount=contentEl.querySelectorAll('[data-gossip-reply-unit]').length;
      let commentCount=contentEl.querySelectorAll('.site-feedback-card').length;
      let restored=false;
      if(gossipDisplayBackup && (bodyCount<gossipDisplayBefore.body || commentCount<gossipDisplayBefore.comments)){
        contentEl.replaceChildren(...[...gossipDisplayBackup.childNodes].map(n=>n.cloneNode(true)));
        bodyCount=contentEl.querySelectorAll('[data-gossip-reply-unit]').length;
        commentCount=contentEl.querySelectorAll('.site-feedback-card').length;
        restored=true;
      }
      console.info('GOSSIP_DISPLAY',JSON.stringify({url:requestedUrl,before_body:gossipDisplayBefore.body,before_comments:gossipDisplayBefore.comments,body:bodyCount,comments:commentCount,restored}));
    }
  }catch{}
  try{
    const eh=new URL(requestedUrl||article.original_url||'').hostname.toLowerCase().replace(/^www\./,'');
    if(eh==='blog.esuteru.com'||eh.endsWith('.blog.esuteru.com')){
      let after=contentEl.querySelectorAll('.site-feedback-card').length;
      let restored=false;
      if(esuteruDisplayBackup && after<esuteruDisplayBefore){
        contentEl.querySelectorAll('.site-feedback-section').forEach(el=>el.remove());
        contentEl.append(esuteruDisplayBackup.cloneNode(true));
        after=contentEl.querySelectorAll('.site-feedback-card').length;
        restored=true;
      }
      console.info('ESUTERU_DISPLAY',JSON.stringify({url:requestedUrl,before:esuteruDisplayBefore,after,restored}));
    }
  }catch{}
  if(!typedHeaders)normalize2chCopipeDisplay(contentEl, requestedUrl||article.original_url||'');
  dedupePreparedMediaDisplay(contentEl);
  normalizeReaderTextSizing(contentEl);
  normalizeReaderArticleSpacing(contentEl);
  // The older regular expressions fold names or dates into the number.
  // Keep the verified publisher text for structurally identified headers.
  if(!typedHeaders){
    formatThreadHeadersForDevice(contentEl);
    normalizeGossipReplyHeaders(contentEl);
    normalizeSplitReplyMeta(contentEl);
  }
  normalizeReaderTextSizing(contentEl);
  // v0.1.141: final Alfalfalfa integrity guard after all generic display normalization.
  try{
    const ah=new URL(requestedUrl||article.original_url||'').hostname.toLowerCase().replace(/^www\./,'');
    if((ah==='alfalfalfa.com'||ah.endsWith('.alfalfalfa.com')) && alfalfaDisplayBackup && alfalfaDisplayBefore>0){
      let finalCount=alfalfaDisplayReplyCount(contentEl);
      let finalRestored=false;
      if(finalCount<alfalfaDisplayBefore){
        contentEl.replaceChildren(...[...alfalfaDisplayBackup.childNodes].map(n=>n.cloneNode(true)));
        finalCount=alfalfaDisplayReplyCount(contentEl); finalRestored=true;
      }
      console.info('ALFALFA_DISPLAY_FINAL',JSON.stringify({url:requestedUrl,before:alfalfaDisplayBefore,final:finalCount,restored:finalRestored}));
    }
  }catch{}
  // v0.1.138: final Esuteru integrity guard. Some generic display normalizers run
  // after the first restore and can collapse a large prepared comment section to
  // one/few cards. Re-check only after all generic cleanup/normalization above,
  // and restore the untouched prepared section if the protected card count fell.
  try{
    const eh=new URL(requestedUrl||article.original_url||'').hostname.toLowerCase().replace(/^www\./,'');
    if((eh==='blog.esuteru.com'||eh.endsWith('.blog.esuteru.com')) && esuteruDisplayBackup && esuteruDisplayBefore>0){
      let finalCount=contentEl.querySelectorAll('.site-feedback-card').length;
      let finalRestored=false;
      if(finalCount<esuteruDisplayBefore){
        contentEl.querySelectorAll('.site-feedback-section').forEach(el=>el.remove());
        contentEl.append(esuteruDisplayBackup.cloneNode(true));
        finalCount=contentEl.querySelectorAll('.site-feedback-card').length;
        finalRestored=true;
      }
      console.info('ESUTERU_DISPLAY_FINAL',JSON.stringify({url:requestedUrl,before:esuteruDisplayBefore,final:finalCount,restored:finalRestored}));
    }
  }catch{}
  // v0.1.138: render Esuteru comments from structured snapshot data after all HTML cleanup.
  try{
    const eh=new URL(requestedUrl||article.original_url||'').hostname.toLowerCase().replace(/^www\./,'');
    if((eh==='blog.esuteru.com'||eh.endsWith('.blog.esuteru.com')) && Array.isArray(article.site_feedback) && article.site_feedback.length){
      contentEl.querySelectorAll('.site-feedback-section').forEach(el=>el.remove());
      const section=document.createElement('section');section.className='site-feedback-section';
      const heading=document.createElement('div');heading.className='site-feedback-heading';
      const expected=Number(article.comment_stats?.expected||article.site_feedback.length||0);
      heading.textContent=expected?`コメント (${expected})`:'コメント';section.append(heading);
      for(const item of article.site_feedback){
        const card=document.createElement('div');card.className='site-feedback-card';
        if(item?.number)card.dataset.commentNumber=String(item.number);
        if(item?.meta){const meta=document.createElement('div');meta.className='site-feedback-meta';meta.textContent=String(item.meta);card.append(meta);}
        const body=document.createElement('div');body.className='site-feedback-body';body.textContent=String(item?.body||'');card.append(body);section.append(card);
      }
      section.dataset.extractedComments=String(article.site_feedback.length);
      contentEl.append(section);
      console.info('ESUTERU_STRUCTURED_DISPLAY',JSON.stringify({url:requestedUrl,records:article.site_feedback.length,rendered:section.querySelectorAll('.site-feedback-card').length}));
    }
  }catch{}
  // Restore complete saved forum replies if normalization deleted any of them.
  if(matometaDisplayBackup && matometanewsVisibleReplyCount(contentEl)<matometaDisplayCount){
    contentEl.replaceChildren(...[...matometaDisplayBackup.childNodes].map(n=>n.cloneNode(true)));
    console.info('MATOMETA_DISPLAY_RESTORED',JSON.stringify({
      url:requestedUrl,stored:matometaDisplayCount,final:matometanewsVisibleReplyCount(contentEl)}));
  }
  if(saved1000mgComments && saved1000mgCommentCount>contentEl.querySelectorAll('.site-feedback-section[data-site1000mg-comments="1"] .site-feedback-card').length){
    contentEl.querySelectorAll('.site-feedback-section[data-site1000mg-comments="1"]').forEach(el=>el.remove());
    contentEl.append(saved1000mgComments.cloneNode(true));
  }
  if(feedback && article.comment_stats?.kind==='structured'){
    for(const old of contentEl.querySelectorAll('.site-feedback-section[data-reader-feedback="1"]'))old.remove();
    if(!PREPARING)sizeReaderFeedback(feedback);
    contentEl.append(feedback);
  }
  describeUnreadableComments(contentEl,article.original_url||requestedUrl);
  // Final pass also covers content restored by integrity guards and structured comments appended above.
  normalizeReaderTextSizing(contentEl);
  normalizeReaderArticleSpacing(contentEl);
  formatPreparedReplies(contentEl);
  fitReaderAfterLayout();
  balanceReaderInk(contentEl);
  restoreReaderScroll();
  markArticleReadAsync();
  // Scroll restoration schedules its last correction at 350ms. Start guarding
  // subsequent media reflows only after that deliberate navigation step ends.
  if (!PREPARING) setTimeout(protectReaderPosition, 460);
  if(maybeRefreshUshi32Prepared(article))return;
  maybeRefreshMissingFirstReply(article);
  maybeRepair1000mgArticle(article);
  maybeRepairMatometanewsReplies(article);
  maybeRepairRequiredReplyMedia(article);
  maybeRepairMissingXCardPreview(article);
  maybeRefreshProviderPrepared(article);
  maybeRefreshSiteProfileNow(article);
  maybeRefreshLateSiteComments(article);
  if(maybeFallbackThinPrepared(article))return;
  for (const card of contentEl.querySelectorAll('.youtube-inline-card[data-youtube-id]')) {
    card.querySelector('button')?.addEventListener('click',()=>{
      const id=card.dataset.youtubeId;
      const frame=document.createElement('iframe');frame.className='youtube-inline-frame';
      frame.src=`https://www.youtube-nocookie.com/embed/${id}?autoplay=1&mute=1&rel=0&enablejsapi=1`;
      frame.title='YouTube動画';frame.allow='autoplay; encrypted-media; picture-in-picture; fullscreen';frame.allowFullscreen=true;
      const fallback=document.createElement('a');
      fallback.className='youtube-open-fallback';
      fallback.href=`https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
      fallback.target='_blank';fallback.rel='noopener noreferrer';
      fallback.textContent='YouTubeで再生';
      card.replaceChildren(frame,fallback);
    },{once:true});
  }
  // Only X needs resolution. One observer covers the article, including
  // repeated cards, without starting a request for every clip on first paint.
  const warmable=record=>!record?.directOnly && (record?.tweet_id || /^twimg:/.test(record?.key||''));
  const warmedKeys=new Set();
  const warmVideoCard=(card,record)=>{
    const key=card.dataset.videoKey;
    if(!key||!warmable(record)||!card.isConnected||document.hidden||warmedKeys.has(key))return;
    warmedKeys.add(key);
    const controller=new AbortController();
    const cancel=()=>controller.abort();
    const deadline=setTimeout(cancel,10000);
    window.addEventListener('pagehide',cancel,{once:true});
    fetch('/api/video-warm?article='+encodeURIComponent(requestedUrl)+'&key='+encodeURIComponent(key),
      {cache:'no-store',signal:controller.signal}).catch(()=>{}).finally(()=>{
        clearTimeout(deadline);
        window.removeEventListener('pagehide',cancel);
      });
  };
  const nearbyVideos=new WeakMap();
  let videoObserver;
  const httpVideoCandidates=(record)=>{
    const out=[];
    for(const raw of [record?.url,...(record?.urls||[])]) {
      const u=String(raw||'').trim();
      try{
        const location=new URL(u);
        if(location.username||location.password||!/^https?:$/.test(location.protocol))continue;
        const candidate=typeof readerVideoTarget==='function'?(readerVideoTarget(u)?.href||u):u;
        if(!out.includes(candidate))out.push(candidate);
      }catch{}
    }
    return out;
  };
  // Cached Pi viewer shells from before the shared card binder can still
  // load this viewer. Keep their native, no-preload recovery path until
  // the companion script is refreshed, without running both handlers.
  const bindings=typeof bindReaderVideos==='function'?bindReaderVideos(contentEl,article):null;
  if(!bindings){
    const directPlayers=new Set();
    const preparedKeys=new Set([...contentEl.querySelectorAll('.prepared-video[data-video-key]')].map(e=>e.dataset.videoKey));
    for(const a of [...contentEl.querySelectorAll('a[href]')]){
      const href=String(a.href||a.getAttribute('href')||'');
      if(!/^https?:\/\//i.test(href)||!/\.(?:mp4|webm|m4v)(?:$|[?#])/i.test(href))continue;
      if(a.closest('.prepared-video')||directPlayers.has(href)||a.nextElementSibling?.matches?.('video.direct-video-preview'))continue;
      const record=(article.videos||[]).find(x=>(x.urls||[]).includes(href)||x.url===href);
      if(record?.key && preparedKeys.has(record.key))continue;
      const v=document.createElement('video');v.className='direct-video-preview';
      v.controls=true;v.muted=true;v.defaultMuted=true;v.preload='none';v.setAttribute('playsinline','');v.playsInline=true;
      const key=record?.key||'';
      v.src=key?('/api/video-stream?article='+encodeURIComponent(requestedUrl)+'&key='+encodeURIComponent(key)+'&retry='+Date.now()):href;
      a.insertAdjacentElement('afterend',v);
      directPlayers.add(href);
    }
  }
  for(const card of contentEl.querySelectorAll('.prepared-video[data-video-key]')) {
    const record=bindings?bindings.get(card):(article.videos||[]).find(v=>v.key===card.dataset.videoKey);
    // Saved articles may predate fallback links. Restore from video metadata.
    const storedVideoUrl=httpVideoCandidates(record)[0] || '';
    const tweetId=String(record?.tweet_id||'');
    const sourceUrl=storedVideoUrl || (/^\d{6,}$/.test(tweetId)?'https://x.com/i/status/'+encodeURIComponent(tweetId):'');
    let sourceLink=card.querySelector('a.prepared-video-source');
    if(!sourceLink && sourceUrl){
      sourceLink=Array.from(card.querySelectorAll('a[href]')).find(a=>a.href===sourceUrl);
      if(sourceLink)sourceLink.classList.add('prepared-video-source');
    }
    if(!sourceLink && /^https?:\/\//i.test(sourceUrl)) {
      sourceLink=document.createElement('a');sourceLink.className='prepared-video-source';
      sourceLink.href=sourceUrl;sourceLink.target='_blank';sourceLink.rel='noopener noreferrer';
      sourceLink.textContent=storedVideoUrl?'動画URLを開く':'Xで動画を見る';card.append(sourceLink);
    }
    const start=(preferProxy=false)=>{
      if(!record?.directOnly)warmVideoCard(card,record);
      const video=document.createElement(record?.kind==='audio'?'audio':'video');
      video.className='prepared-video-player';
      video.controls=true;video.muted=true;video.defaultMuted=true;video.preload='metadata';video.setAttribute('playsinline','');video.playsInline=true;
      if(record?.poster)video.poster=record.poster;
      const pair=card.parentElement;
      if(pair?.classList.contains('reader-clip-preview')){
        const still=pair.querySelector('img');
        if(still){
          // Use exactly this frame once. The source and retry stay with the player.
          video.poster=still.currentSrc||still.src;
          pair.replaceWith(card);
        }
      }
      const proxy='/api/video-stream?article='+encodeURIComponent(requestedUrl)+'&key='+encodeURIComponent(card.dataset.videoKey)+'&retry='+Date.now();
      const direct=httpVideoCandidates(record);
      const isXVideo=!!record?.tweet_id || /^twimg:/.test(record?.key||'') || direct.some(u=>{try{return new URL(u).hostname==='video.twimg.com';}catch{return false;}});
      const sources=record?.directOnly ? direct :
        (preferProxy || isXVideo ? [proxy,...direct] : [...direct,proxy]);
      let candidateIndex=0;
      let settled=false;let timer=0;let sourceGeneration=0;
      const loading=document.createElement('div');loading.className='prepared-video-loading';loading.innerHTML='<span class="prepared-video-spinner" aria-hidden="true"></span><span>動画読み込み中…</span>';
      const retry=document.createElement('button');retry.type='button';retry.className='prepared-video-retry';retry.textContent='再生できませんでした。再試行';retry.hidden=true;
      retry.onclick=()=>start(true);
      const setLoading=(on)=>{loading.hidden=!on;};
      let retired=false;
      const stopAttempt=()=>{
        if(retired)return;
        retired=true;
        clearTimeout(timer);
        pendingPlayback.delete(video);
        ++sourceGeneration;
        video.pause();
        video.removeAttribute('src');
        video.load();
        setLoading(false);retry.hidden=false;
      };
      const markProgress=()=>{
        if(retired||settled||!video.isConnected||video.currentTime<=0.04)return;
        settled=true;
        clearTimeout(timer);
        pendingPlayback.delete(video);
        retry.hidden=true;setLoading(false);
      };
      const armTimeout=(generation)=>{
        clearTimeout(timer);timer=setTimeout(()=>{
          if(generation!==sourceGeneration||settled||retired)return;
          if(!video.isConnected||document.hidden){stopAttempt();return;}
          // Metadata alone is not proof of playable media. Require actual playback progress.
          if(video.currentTime>0.04){markProgress();return;}
          fallback();
        },8000);
      };
      const setSource=(src)=>{
        if(!src||document.hidden||!video.isConnected){stopAttempt();return;}
        settled=false;retry.hidden=true;setLoading(true);
        pendingPlayback.set(video,stopAttempt);
        const generation=++sourceGeneration;
        video.src=src;video.load();armTimeout(generation);
        video.play().catch(error=>{
          if(generation!==sourceGeneration||retired||settled)return;
          // A rejected autoplay request requires a fresh user gesture, not a new download.
          if(error?.name==='NotAllowedError')stopAttempt();
        });
      };
      const fallback=()=>{
        if(retired)return;
        clearTimeout(timer);
        if(!video.isConnected||document.hidden){stopAttempt();return;}
        if(++candidateIndex<sources.length){setSource(sources[candidateIndex]);return;}
        stopAttempt();
      };
      video.addEventListener('playing',markProgress);
      video.addEventListener('timeupdate',markProgress);
      video.addEventListener('canplay',()=>{if(!video.paused)markProgress();});
      video.addEventListener('error',fallback);
      // Repeated stalled events must not move the initial playback deadline.
      card.replaceChildren(video,loading,retry,...(sourceLink?[sourceLink]:[]));
      if(typeof preserveReaderPause==='function')preserveReaderPause(video);
      setSource(sources[candidateIndex]);
    };
    card.querySelector('button')?.addEventListener('click',()=>start(false),{once:true});
    if(warmable(record) && 'IntersectionObserver' in window){
      nearbyVideos.set(card,record);
      if(!videoObserver)videoObserver=new IntersectionObserver((entries,observer)=>{
        for(const {target,isIntersecting} of entries){
          if(!isIntersecting)continue;
          observer.unobserve(target);
          warmVideoCard(target,nearbyVideos.get(target));
        }
      },{rootMargin:'240px 0px'});
      videoObserver.observe(card);
    }
  }
  // Match the complete failed URL, including its query. Never suppress a
  // different variant or a real prepared GIF from the local archive.
  const failedGifs=new Set();
  if(Array.isArray(article.warnings)){
    for(const warning of article.warnings){
      if(warning?.media_type!=='gif'||warning.completed!==false)continue;
      const url=readerFailedPhotoURL(warning.failed_url);
      if(url)failedGifs.add(url);
    }
  }
  let imageIndex=0;
  for (const img of contentEl.querySelectorAll('img')) {
    img.decoding='async';
    if(img.classList.contains('reader-glyph')){img.loading='lazy';continue;}
    img.loading=(imageIndex++ < 2 ? 'eager' : 'lazy');
    if (img.closest('.youtube-inline-card,.prepared-video')) continue;
    if (ensurePreparedGifPlayback(img,failedGifs)) {
      // prepared GIF or display-time GIF fallback: setup already completed.
    } else {
      const original=img.dataset.originalSrc||img.getAttribute('src')||img.src;
      img.dataset.originalSrc=original;
      if(readerIsMobile()&&mobileImageProfile.enabled&&/^\/prepared\/assets\//.test(original)){
        const mobile='/api/mobile-image?src='+encodeURIComponent(original)+'&w='+encodeURIComponent(mobileImageProfile.max_width)+'&q='+encodeURIComponent(mobileImageProfile.quality);
        if(img.getAttribute('src')!==mobile)img.setAttribute('src',mobile);
        img.onerror=()=>{if(img.getAttribute('src')!==original){img.onerror=null;img.setAttribute('src',original);}};
      }
      // When an image is linked to video, let the actual media hyperlink work.
      const anchor=img.closest?.('a[href]');
      const videoHref=String(anchor?.href||anchor?.getAttribute?.('href')||'');
      if(/^https?:\/\//i.test(videoHref)&&/\.(?:mp4|webm|m4v|m3u8)(?:$|[?#])/i.test(videoHref)) {
        img.onclick=null;
      }else {
        img.onclick=e=>{e.preventDefault();openLightbox(original);};
      }
    }
  }
  // Keep lazy media of the currently open article safe if it moves outside the latest 500.
  setInterval(()=>{if(!document.hidden)fetch('/api/ready-lease?url='+encodeURIComponent(requestedUrl),{cache:'no-store'}).catch(()=>{});},60000);
}

contentEl.addEventListener('click', e=>{
  const a=e.target.closest?.('a[href]');
  const href=String(a?.href||a?.getAttribute?.('href')||'');
  // Do not steal taps intended for the source video's real hyperlink.
  if(/^https?:\/\//i.test(href)&&/\.(?:mp4|webm|m4v|m3u8)(?:$|[?#])/i.test(href))return;
  const img=a?.querySelector('img');
  if (!img) return;
  if (img.dataset.preparedGif) return;
  e.preventDefault();e.stopPropagation();
  openLightbox(img.dataset.originalSrc || img.currentSrc || img.src);
},true);
loadPreparedArticle().catch(e=>{
  loadingEl.hidden=true;errorEl.hidden=false;errorEl.textContent=String(e.message||e);
  originalLink.href=requestedUrl || '#';
  const retry=document.createElement('button');
  retry.type='button';retry.textContent='記事を再読み込み';
  retry.addEventListener('click',()=>location.reload());
  errorEl.append(document.createElement('br'),retry);
});


