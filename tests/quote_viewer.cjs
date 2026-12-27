// Reuse the phone-sized viewer exercised by jin_books. Only local fixtures are routed.
'use strict';
const {devices}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
module.exports=async function display(browser,source,title,html,expected,markers){
  const phone=process.argv.includes('--iphone');
  const web=path.resolve(__dirname,phone?'../RPiMatome/WebUI':'../web');
  const page=await browser.newPage({...devices['iPhone 13'],serviceWorkers:'block'});
  page.setDefaultTimeout(6000);
  try{
    let articles=0;
    const fetched=new Set(),faults=[];
    const filenames=new Set(expected);
    assert.equal(filenames.size,expected.length);
    const pic=Buffer.from(await page.evaluate(()=>{
      const c=document.createElement('canvas');c.width=196;c.height=140;
      const g=c.getContext('2d');g.fillStyle='#42657c';g.fillRect(0,0,196,140);
      return c.toDataURL().split(',')[1];
    }),'base64');
    page.on('pageerror',e=>faults.push(e.name));
    await page.route('**/*',r=>{
      const u=new URL(r.request().url());
      if(u.origin!=='http://matome.local')return r.abort();
      if(u.pathname==='/api/ready-article'){
        articles++;
        return r.fulfill({json:{ok:true,article:{url:source,revision:'r1',complete:true,title,html}}});
      }
      const key=u.pathname==='/api/mobile-image'?u.searchParams.get('src'):u.pathname;
      if(filenames.has(key)){
        fetched.add(key);
        return r.fulfill({contentType:'image/png',body:pic});
      }
      if(u.pathname.startsWith('/api/'))return r.fulfill({json:{ok:true}});
      if(/^\/[\w.-]+\.(?:html|js|css)$/.test(u.pathname)){
        const f=path.join(web,path.basename(u.pathname));
        if(fs.existsSync(f))return r.fulfill({path:f});
      }
      return r.abort();
    });
    await page.goto('http://matome.local/reader.html?url='+encodeURIComponent(source)+'&rev=r1');
    const root=page.locator('#article #content');
    await root.waitFor({state:'visible'});
    const images=root.locator('img');
    const text=await root.textContent();
    let at=-1;
    for(const marker of markers){
      const here=text.indexOf(marker,at+1);
      assert.ok(here>at,'missing/out of order '+marker);
      assert.equal(text.indexOf(marker,here+1),-1,'duplicate '+marker);
      at=here;
    }
    assert.equal(await images.count(),expected.length);
    for(let i=0;i<expected.length;i++){
      const target=images.nth(i);
      // Lazy images can shift after decode, so measure after centering again.
      await target.evaluate(async img=>{
        img.scrollIntoView({block:'center'});
        await img.decode();
        img.scrollIntoView({block:'center'});
      });
      assert.equal(await target.evaluate(img=>{
        const r=img.getBoundingClientRect();
        return img.naturalWidth>1 && r.width>1 && r.height>1 && r.left>=-1 && r.right<=innerWidth+1 && r.bottom>0 && r.top<innerHeight;
      }),true);
    }
    assert.equal(await root.locator('script,iframe,a[href*="amazon"],.prepared-image-fallback').count(),0);
    assert.equal(articles,1);
    assert.deepEqual(fetched,filenames);
    assert.deepEqual(faults,[]);
    console.log('VIEW',phone?'iphone':'server',markers.length,'text',fetched.size,'images');
  }finally{await page.close();}
};
