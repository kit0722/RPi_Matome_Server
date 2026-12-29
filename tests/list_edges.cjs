'use strict';
// Run only in the existing offline list fixture. Use a two-line, Japanese
// headline so measuring the button's box alone cannot pass this check.
const assert=require('node:assert/strict');
module.exports=async(page,phone,screenshot=async()=>{},desktop=false)=>{
  const sizes=desktop?[860,610]:phone?[390,320,430]:[834,1024,744];
  // Selecting a read article intentionally removes it in the app's default
  // mode. Keep it visible for the contrast measurement in this private page.
  if(!phone)await page.evaluate(()=>{
    if(hideReadArticles.checked)hideReadArticles.click();
    if(hideReadArticlesEnabled())throw Error('fixture needs read rows');
  });
  const records=[];
  for(const width of sizes){
    await page.setViewportSize({width,height:phone?(width===320?523:664):(width===1024?768:1194)});
    // The tablet handler opens the right frame even below 860px.
    // Check actual targeting, not just the presence of an iframe.
    if(!phone){
      const nth=width===834?1:width===1024?2:3;
      const item=page.locator('#list .item').nth(nth);
      const link=await item.getAttribute('data-link');
      await item.locator('.article-title').click();
      await page.waitForFunction(link=>readerFrame.dataset.link===link&&
        new URL(readerFrame.src).searchParams.get('url')===link &&
        readerFrame.contentDocument?.readyState==='complete' &&
        readerFrame.contentDocument?.URL===readerFrame.src &&
        !readerFrame.closest('.right-pane').classList.contains('reader-loading'),link,{timeout:4000});
      await page.waitForFunction(link=>readerFrame.contentDocument?.getElementById('content')?.innerText
        .includes('総点検の本文 '+link.split('/').pop()),link,{timeout:4500});
      const details=await page.evaluate(()=>{
        const d=readerFrame.contentDocument;
        return {error:d.getElementById('error')?.innerText?.slice(0,75),vis:!d.getElementById('article')?.hidden};
      });
      assert.equal(details.error,'');
      assert.ok(details.vis);
      const frame=await page.evaluate(async()=>{
        const content=readerFrame.contentDocument.getElementById('content');
        // Same calculation as the reader integrity test, with inherited backgrounds.
        const contrast=el=>{
          const gray=s=>s.match(/\d+/g).slice(0,3).map(v=>v/255)
            .map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
            .reduce((n,x,i)=>n+x*[.2126,.7152,.0722][i],0);
          const css=node=>node.ownerDocument.defaultView.getComputedStyle(node);
          const a=gray(css(el).color);
          let bg=css(el).backgroundColor;
          while(el.parentElement && bg==='rgba(0, 0, 0, 0)'){
            el=el.parentElement;
            bg=css(el).backgroundColor;
          }
          const b=gray(bg);
          return +((Math.max(a,b)+.05)/(Math.min(a,b)+.05)).toFixed(3);
        };
        const selected=document.querySelector('#list .item.selected .article-title');
        const selectedContrast=selected?contrast(selected):null;
        const linkContrast=contrast(content.ownerDocument.getElementById('originalLink'));
        const sizeContrast=contrast(content.ownerDocument.querySelector('#readerHeader .reader-font-size-control span'));
        const text=content.lastElementChild;
        text.textContent='春の散歩と図書館の帰り道に見た花や町並み。'.repeat(150);
        const tab=document.getElementById('ikioiTab').getBoundingClientRect();
        const box=readerFrame.getBoundingClientRect(),left=leftPaneEl.getBoundingClientRect();
        const top=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);
        const range=readerFrame.contentDocument.createRange();
        range.selectNodeContents(text);
        let adjacent=0,overlap=0;
        for(const rect of range.getClientRects()){
          const y=box.top+(rect.top+rect.bottom)/2;
          if(y<=tab.top+2 || y>=tab.bottom-2)continue;
          adjacent++;
          if(rect.right+box.left>tab.left+1)overlap++;
        }
        const toggle=document.getElementById('settingsShowIkioi');
        toggle.click();
        const off=readerFrame.getBoundingClientRect().width;
        toggle.click();
        const doc=readerFrame.contentDocument,view=doc.defaultView;
        const body=content.getBoundingClientRect(),inset=view.innerWidth-body.right;
        const edgeGap=innerWidth-box.right;
        const tabHit=document.getElementById('ikioiTab').contains(
          document.elementFromPoint(tab.left+tab.width/2,tab.top+tab.height/2));
        view.scrollTo(0,doc.documentElement.scrollHeight);
        await new Promise(r=>setTimeout(r,120));
        const last=Array.from(range.getClientRects()).at(-1);
        const finalY=last.bottom+box.top,firstY=last.top+box.top;
        const readable=view.scrollY>180 && firstY>=box.top && finalY<=box.bottom+1 &&
          (firstY>tab.bottom || finalY<tab.top || last.right+box.left<=tab.left);
        view.scrollTo(0,0);
        return {adjacent,overlap,linkContrast,sizeContrast,selectedContrast,off,tab:tab.width,
          readable,edgeGap,inset,leftInset:body.left,tabHit,overflow:doc.documentElement.scrollWidth-view.innerWidth,
          restored:Math.round(readerFrame.getBoundingClientRect().width),width:innerWidth,left:Math.round(left.width),right:Math.round(box.width),
          height:Math.round(box.height),beside:box.left>=left.right && box.right<=innerWidth+1,
          top:top?.id||top?.tagName,visible:top===readerFrame && readerEmpty.hidden};
      });
      console.log('selected article',JSON.stringify(frame));
      await screenshot('selected-'+width);
      assert.ok(link && frame.visible && frame.beside && frame.left>255 &&
                frame.right>=310 && frame.height>=300);
      assert.ok(frame.linkContrast>=4.5 && frame.sizeContrast>=4.5 && frame.selectedContrast>=4.5);
      assert.ok(frame.adjacent>0 && frame.overlap>0 && frame.restored===frame.right &&
                Math.round(frame.off)===frame.right && Math.abs(frame.edgeGap)<=1);
      assert.ok(frame.tabHit && frame.readable && frame.overflow<=1 &&
                Math.abs(frame.inset-frame.leftInset)<=1 && frame.inset<=18);
    }
    for(const size of [16,24,32]){
      const sample=await page.evaluate(async({size,phone,desktop})=>{
        const pause=ms=>new Promise(r=>setTimeout(r,ms));
        applyUserFontSize(size,false);
        const title=()=>document.querySelector('#list .article-title');
        const extent=()=>Math.round(title().getBoundingClientRect().width);
        const toggle=document.getElementById('settingsShowIkioi');
        const tab=document.getElementById('ikioiTab');
        if(!toggle.checked)throw Error('missing visible tab');
        const shown=extent(),button=tab.getBoundingClientRect();
        toggle.click();
        const hidden=extent(),off=!toggle.checked && tab.getClientRects().length===0;
        toggle.click();
        const restored=extent();
        const readings=[];
        for(const step of [0,184,485]){
          const rows=document.querySelectorAll('#list .article-title');
          if(rows.length!==100)throw Error('incomplete list');
          // Keep the actual title element, type size, CSS and hit testing.
          rows.forEach(el=>{el.textContent='記事'+el.closest('.item').dataset.link.split('/').pop()+'　地元の図書館で展示中の日本の鉄道模型について話そう。休日の散歩や公園で写真を撮った話'+(desktop?'　桜の咲く頃には商店街を巡るイベントも予定されているそうです。':'')});
          if(phone)window.scrollTo(0,step);
          else leftPaneEl.scrollTop=step;
          await pause(120);
          const box=tab.getBoundingClientRect();
          const active=tab.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2));
          let lines=0,hits=0,overlap=0;
          for(const el of rows){
            const item=el.getBoundingClientRect();
            if(item.bottom<=box.top || item.top>=box.bottom || item.width<=0)continue;
            const range=document.createRange();
            range.selectNodeContents(el);
            for(const rect of range.getClientRects()){
              const y=(rect.top+rect.bottom)/2;
              if(y>=item.bottom||y<item.top||y>=box.bottom-2||y<box.top+2)continue;
              lines++;
              const left=Math.max(rect.left,box.left),right=Math.min(rect.right,item.right,box.right);
              if(right-left>1){
                overlap++;
                if(tab.contains(document.elementFromPoint((left+right)/2,y)))hits++;
              }
            }
          }
          readings.push({active,lines,overlap,hits,offset:Math.round(Math.max(scrollY,leftPaneEl.scrollTop))});
        }
        if(phone)window.scrollTo(0,document.documentElement.scrollHeight);
        else leftPaneEl.scrollTop=leftPaneEl.scrollHeight;
        await pause(120);
        const last=Array.from(document.querySelectorAll('#list .article-title')).at(-1).getBoundingClientRect();
        const finalTab=tab.getBoundingClientRect();
        const endReadable=last.top>=0 && last.bottom<=innerHeight+1 &&
           (last.bottom<finalTab.top || last.top>finalTab.bottom || last.right<=finalTab.left);
        const noOverflow=document.documentElement.scrollWidth<=innerWidth+1;
        if(phone)window.scrollTo(0,0);
        else leftPaneEl.scrollTop=0;
        return {width:innerWidth,endReadable,noOverflow,size,font:parseFloat(getComputedStyle(title()).fontSize),
          tab:button.width,shown,hidden,off,restored,readings};
      },{size,phone,desktop});
      if(size===16&&width===sizes[0])await screenshot('edge-'+width);
      records.push(sample);
    }
  }
  if(!phone){
    const dates=[];
    for(const id of ['8901','8902','8903']){
      const uri=new URL('/reader.html',page.url());
      uri.searchParams.set('url','https://example.test/'+id);
      await page.goto(uri.href);
      await page.waitForFunction(id=>!document.getElementById('article').hidden &&
        document.getElementById('content').innerText.includes('総点検の本文 '+id),id,{timeout:4000});
      const published=await page.locator('#meta').innerText();
      assert.ok(await page.locator('#error').isHidden());
      dates.push(published.includes('公開 '));
    }
    assert.deepEqual(dates,[false,false,true]);
    console.log('date if available',JSON.stringify(dates));
  }
  console.log('edge '+(desktop?'narrow':phone?'phone':'tablet'),JSON.stringify(records));
  assert.equal(records.length,sizes.length*3);
  for(const [index,r] of records.entries()){
    assert.equal(r.width,sizes[Math.floor(index/3)]);
    assert.ok(r.off && r.tab>=36 && r.shown>0 && r.restored===r.shown);
    if(phone){
      assert.equal(r.font,r.size);
      assert.ok(r.shown>=r.width-(desktop?32:22));
      assert.ok(r.readings.some(q=>q.overlap>0 && q.hits>0));
    }
    assert.equal(r.hidden,r.shown);
    assert.ok(r.endReadable && r.noOverflow);
    assert.equal(r.readings.length,3);
    assert.ok(r.readings.some(q=>q.lines>0) && r.readings[2].offset>180);
    for(const q of r.readings){
      assert.ok(q.active && q.hits===q.overlap);
      if(!phone)assert.equal(q.overlap,0);
    }
  }
};
