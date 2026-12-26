// Common boundaries for extraction, snapshot creation and the prepared reader.
const articleParts=(()=>{
  const protectedSelector='[data-required-reply="1"],[data-required-media="1"],[data-gossip-reply-unit],'+
    '[data-x-embed-preserve="1"],.x-static-card,[data-instagram-preserve="1"],[data-instagram-post-url],'+
    '.instagram-static-card,.site-feedback-section,.site-feedback-card,figure[data-oj-source-featured="1"]';
  const media='img,picture,video,audio,iframe,svg,a[href],.youtube-inline-card,.prepared-video,.embedded-video-source';
  const slot=/(?:^|[\s_-])(?:ads?|advert|adsbygoogle|adslot|sponsored|affiliate)(?:$|[\s_-])/i;
  const affiliate=/(?:amazon\.|amzn\.|rakuten\.|dmm\.|a8\.net|valuecommerce|moshimo|linksynergy|accesstrade|rentracks|doubleclick|googlesyndication|adservice|microad|i-mobile|admatrix|adtdp|nend\.|criteo|trafficgate|affiliate)/i;
  function protectedNode(node){
    return node.closest(protectedSelector)||node.querySelector(protectedSelector);
  }
  function promotionInReply(node){
    if(!node.matches('a[href]')||!node.closest('[data-required-reply="1"]')||
       node.matches(protectedSelector)||node.querySelector(protectedSelector))return false;
    if(node.closest('.x-static-card,.instagram-static-card,.site-feedback-card,[data-required-media="1"]'))return false;
    let url;
    try{url=new URL(node.href);}catch{return false;}
    if(/(^|\.)(doubleclick\.net|googlesyndication\.com|adservice\.google\.com)$/i.test(url.hostname))return true;
    if(!/(^|\.)amazon\.(?:co\.jp|jp|com)$/i.test(url.hostname))return false;
    return !!url.searchParams.get('tag')||/\/(?:o|exec\/obidos)\/ASIN\/[a-z0-9]{10}\/[\w-]+-\d\d(?:\/|$)/i.test(url.pathname);
  }
  function remove(root,node){
    if(root===node||!root.contains(node))return;
    if(protectedNode(node)&&!promotionInReply(node))return;
    let parent=node.parentElement;
    node.remove();
    // The parent can also contain an unrelated photo, text node or source link.
    // Prune an empty wrapper only after removing the actual promotion.
    while(parent&&parent!==root&&parent.matches('a,p,figure,picture,div,span,li')&&
          !parent.firstElementChild&&!parent.textContent.trim()&&!parent.matches(protectedSelector)){
      const outer=parent.parentElement;
      parent.remove();
      parent=outer;
    }
  }
  function removeLabel(root,label){
    if(!root.contains(label)||protectedNode(label))return;
    if(label.querySelector(media)){
      // A single <div> can contain both the marker and a post image.
      for(const part of [...label.childNodes]){
        if(part.nodeType===Node.TEXT_NODE&&part.textContent.trim()===label.textContent.trim())part.remove();
      }
      return;
    }
    let next=label.nextElementSibling;
    label.remove();
    // Don't delete the range between a marker and the next numbered post.
    for(let i=0;next&&i<6;i++){
      const el=next;
      if(protectedNode(el))break;
      const value=el.textContent.trim();
      if(/^\d+\s*[:：]|名無し|ID[:：]/.test(value)||value.length>140)break;
      const meta=[el.id,el.getAttribute('class'),el.getAttribute('aria-label')].join(' ');
      const known=slot.test(meta)||(el.matches('iframe,a[href]')&&affiliate.test(el.src||el.href||''));
      if(!known&&(value||el.matches(media)||el.querySelector(media)))break;
      next=el.nextElementSibling;
      el.remove();
    }
  }
  return {protectedSelector,affiliate,removeLabel,remove};
})();
