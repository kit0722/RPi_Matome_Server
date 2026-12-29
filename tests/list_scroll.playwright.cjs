// Local browser only. Exercise the Pi's own index, pager and mobile/desktop scroll hosts.
const {chromium,devices}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
(async()=>{
  const browser=await chromium.launch({headless:true,args:['--mute-audio']});
  const failures=[];
  try{
    const items=Array.from({length:500},(_,i)=>({
      title:'総点検の記事 '+(1600-i),source:'ニュー速クオリティ',
      link:'https://example.test/'+(1600-i),ready:true,timestamp:1730000000000-i*1000,
      ready_time:1730000000000-i*1000,source_time:1730000000000-i*1000
    }));
    for(const name of ['iPhone 13','iPad Pro 11','Desktop Chrome']){
      const narrow=name==='Desktop Chrome', phone=name==='iPhone 13';
      const page=await browser.newPage({...devices[name],locale:'ja-JP'});
      if(narrow)await page.setViewportSize({width:860,height:664});
      const screenshot=async key=>{
        if(!process.env.KIT_WEB_EVIDENCE)return;
        const suffix=phone?'phone':narrow?'narrow':'tablet';
        await page.screenshot({path:path.join(process.env.KIT_WEB_EVIDENCE,'pi-'+suffix+'-'+key+'.png'),
                               animations:'disabled',scale:'css'});
      };
      const errors=[];
      page.on('pageerror',e=>errors.push(e.message));
      await page.route('**/*',r=>{
        const u=new URL(r.request().url());
        if(u.origin!=='http://localhost')return r.abort();
        if(['/index.js','/index.html','/web_shim.js','/index.css','/reader.html','/reader.css',
            '/article_parts.js','/article_layout.js','/ready_viewer.js'].includes(u.pathname))
          return r.fulfill({path:path.join(__dirname,'../web',path.basename(u.pathname))});
        const json={ok:true};
        if(u.pathname==='/api/ready-list')Object.assign(json,{items,preparation:{active_ready:500}});
        if(u.pathname==='/api/read-state')json.urls=[];
        if(u.pathname==='/api/ready-article'){
          const url=u.searchParams.get('url'),id=/^https:\/\/example\.test\/(\d+)$/.exec(url||'')?.[1];
          if(!id)return r.fulfill({status:404,json:{ok:false}});
          json.article={url,revision:'rev-'+id,title:'総点検の記事 '+id,complete:true,
            ...(id==='8902'?{ready_time:'invalid'}:id==='8903'?{ready_time:1730000000000}:{}),
            html:'<p>総点検の本文 '+id+'</p><p>保存した記事と見出しを照合します。</p>'};
        }
        if(u.pathname==='/api/beta-cache-presence')json.verified=json.bodyOnly=[];
        if(!u.pathname.startsWith('/api/'))return r.abort();
        return r.fulfill({json});
      });
      await page.goto('http://localhost/index.html');
      await page.waitForFunction(()=>allItems.length===500 && listEl.querySelectorAll('.item').length===100,null,{timeout:8000});
      if(narrow){
        await require('./list_edges.cjs')(page,true,screenshot,true);
        assert.deepEqual(errors,[]);
        await page.close();
        continue;
      }
      const result=await page.evaluate(async()=>{
        const offset=()=>Math.round(Math.max(window.scrollY,leftPaneEl.scrollTop));
        const pause=ms=>new Promise(r=>setTimeout(r,ms));
        const results=[];
        for(const index of [2,1]){
          (index===2?nextBtn:prevBtn).click();
          const initial=offset();
          await pause(index===2?40:110);
          const item=listEl.querySelectorAll('.item')[53];
          item.dispatchEvent(new Event('touchmove',{bubbles:true}));
          item.scrollIntoView({block:'center',behavior:'instant'});
          const first=offset();
          await pause(470);
          const r=item.getBoundingClientRect();
          results.push({index,page:currentPage,link:item.dataset.link,visible:item.isConnected&&r.top>0&&r.bottom<innerHeight,
                        initial,first,last:offset()});
        }
        nextBtn.click();
        await pause(340);
        return {results,at:currentPage,offset:offset(),count:filteredArticleItems().length};
      });
      console.log(name,JSON.stringify(result));
      assert.deepEqual(errors,[]);
      assert.equal(result.offset,0);
      assert.equal(result.at,2);
      assert.equal(result.count,500);
      assert.equal(result.results.length,2);
      for(const row of result.results){
        assert.equal(row.index,row.page);
        assert.equal(row.link,'https://example.test/'+(1600-(row.index-1)*100-53));
        if(!row.visible||row.initial>1||row.first<350||Math.abs(row.last-row.first)>3)
          failures.push([name,row.index]);
      }
      await require('./list_edges.cjs')(page,phone,screenshot);
      assert.deepEqual(errors,[]);
      await page.close();
    }
    assert.deepEqual(failures,[]);
    console.log('PASS Pi pager, delayed reset and intentional scroll on phone and tablet');
  } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
