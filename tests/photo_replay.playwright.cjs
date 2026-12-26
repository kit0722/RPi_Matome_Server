// Offline. No input text, URLs, local paths or media bytes go to the log.
'use strict';
const {chromium}=require('playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const base='/Volumes/KIT-SSD/KIT-Mini/Projects/Mac-Development/';
const folder=fs.realpathSync(process.argv[2]);
assert(folder.startsWith(base));
const ui=path.resolve(__dirname,'../web');
const names=fs.readdirSync(folder).filter(n=>/^\d+\.json$/.test(n)).sort((a,b)=>parseInt(a)-parseInt(b));
assert.equal(names.length,1002);
const load=n=>{
  const f=path.join(folder,n);
  const st=fs.lstatSync(f);
  assert(st.isFile() && st.size<4_000_000);
  const d=JSON.parse(fs.readFileSync(f));
  assert(d.ok && d.article.complete && d.article.html.length);
  return d.article.html;
};
async function run(){
  const browser=await chromium.launch({headless:true,args:['--mute-audio']});
  try{
    for(const pageName of ['prepare','reader']){
      const page=await browser.newPage({serviceWorkers:'block'});
      let errors=0,foreign=0;
      page.on('pageerror',()=>errors++);
      await page.route('**/*',route=>{
        const u=new URL(route.request().url());
        if(u.origin!=='http://localhost'){foreign++;return route.abort();}
        if(/^\/[\w.-]+\.(?:html|js|css)$/.test(u.pathname)){
          const file=path.join(ui,path.basename(u.pathname));
          if(fs.existsSync(file))return route.fulfill({path:file});
        }
        return route.fulfill({status:404,json:{error:'fixture'}});
      });
      await page.goto('http://localhost/'+pageName+'.html?'+(pageName==='prepare'?'worker=1&':'')+'url=https%3A%2F%2Fexample.test%2F123');
      const counters={};
      const duration=[];
      for(let i=0;i<names.length;i+=16){
        const result=await page.evaluate(({html,pageName})=>{
          const clean=pageName==='prepare'?stripNonArticleChromeBeforePrepare:stripDisplayChrome;
          const rows=[];
          for(const fragment of html){
            const inert=document.implementation.createHTMLDocument('');
            const root=inert.createElement('article');
            inert.body.append(root);
            root.innerHTML=fragment;
            const media=[...root.querySelectorAll('img,.prepared-video,.x-static-card,.instagram-static-card')];
            const important=[...root.querySelectorAll('[data-required-media="1"],[data-required-reply="1"],[data-gossip-reply-unit],.site-feedback-card,figure[data-oj-source-featured="1"]')];
            // Only count recognizable sponsored links as expected removals.
            const commercial=media.filter(img=>{
              const link=img.closest('a[href]');
              if(!link)return false;
              try {
                const u=new URL(link.href);
                return /(^|\.)amazon\.(?:co\.jp|jp|com)$/i.test(u.hostname)&&
                  (!!u.searchParams.get('tag')||/\/ASIN\/\w{10}\/[\w-]+-\d{2}(?:\/|$)/i.test(u.pathname));
              }catch{return false;}
            });
            const t=performance.now();
            clean(root);
            const elapsed=performance.now()-t;
            const lost=media.filter(el=>!root.contains(el));
            const lostRequired=important.filter(el=>!root.contains(el));
            const empty=!root.textContent.trim()&&!root.querySelector('img,video,.prepared-video,.x-static-card,.instagram-static-card');
            rows.push({elapsed,count:1,media:media.length,removed:lost.length,
              expectedPromos:commercial.length,
              stillPresent:commercial.filter(el=>root.contains(el)).length,
              lostOther:lost.filter(el=>!commercial.includes(el)).length,changedArticles:+!!lost.length,
              protected:important.length,lostRequired:lostRequired.length,detached:+!root.isConnected,empty:+empty});
          }
          return rows;
        },{html:names.slice(i,i+16).map(load),pageName});
        for(const {elapsed,...r} of result){
          duration.push(elapsed);
          for(const k in r)counters[k]=(counters[k]||0)+r[k];
        }
      }
      await page.close();
      duration.sort((a,b)=>a-b);
      console.log(JSON.stringify({pageName,errors,foreign,...counters,p50:duration[500],p95:duration[951],max:duration.at(-1)}));
      assert.equal(counters.count,1002);
      assert(counters.media>0&&counters.protected>0);
      assert.equal(errors+foreign+counters.detached+counters.lostRequired+counters.empty+counters.lostOther+counters.stillPresent,0);
    }
  }finally{await browser.close();}
}
run().catch(e=>{console.error(e.name);process.exitCode=1;});
