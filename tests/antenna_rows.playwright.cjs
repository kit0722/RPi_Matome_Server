// Run only the repository's worker code, using synthetic, non-navigable fixtures.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const item='https://itsoku.org/archives/12345.html';
const other='http://blog.livedoor.jp/kinisoku/archives/67890.html';
const owata='https://nwknews.jp/archives/54321.html';
const ant='https://news4vip.livedoor.biz/archives/88888.html';
const route='/r.php?url=YWJjZA==-prtcl-s.itsoku.org/archives/12345.html';
function tableRow(href=route,src='IT速報',site='https://itsoku.org/',time='2026/12/27 23:59'){
  return '<tr class="list_line_li"><td class="list_line_li_date">'+time+'</td>'+
    '<td class="list_line_li_articletitle"><div><a href="'+href+'">深夜の天体観測について 23:30 から</a></div></td>'+
    '<td class="list_line_li_graph"></td><td class="list_line_li_blogservice"><a href="'+site+'">'+src+'</a></td></tr>';
}
const table=body=>'<table>'+body+'</table>';
const second=tableRow('/r.php?url=dGVzdA==-prtcl-p.blog.livedoor.jp/kinisoku/archives/67890.html',
  'キニ速','http://blog.livedoor.jp/kinisoku/','2026/12/28 00:02').replace('深夜の天体観測について 23:30 から','新しい鉄道車両の運転を開始');
const group='<ul class="feed-rows feed-group"><li class="grid"><a data-one-action href="'+owata+'">産地別の果物を比較してみた</a>'+
  '<time datetime="2026-12-27T15:05:09.000Z"><span>3分前</span><span>00:05</span></time>'+
  '<div><span>哲学ニュースnwk</span><a href="/site/1">哲学ニュースnwk</a></div></li></ul>';
const card='<div class="row-item"><div class="c-time">23:57</div><div class="c-title"><div class="title-wrap">'+
  '<a href="'+ant+'" data-real="'+ant+'" data-out="/out">積雪のため休校が決定した</a>'+
  '<span class="old-flag" data-art="2026-12-20" data-pub="2026-12-27 23:57:42"></span></div>'+
  '<div class="snippet-text">追加情報 12:34 の発表</div></div><div class="c-site"><a href="/?site=1">ニュー速クオリティ</a></div></div>';
const preview='<div class="preview-btns"> 00:04 <a href="https://nwknews.jp/archives/44.html">移動して続きを読む</a> <a href="/site/1">哲学ニュースnwk</a></div>';
const at=Date.parse('2026-12-28T00:08:00+09:00');
const rss='<?xml version="1.0"?><rss><channel><item><title>深夜の天体観測について 23:30 から</title><link>'+item+
  '</link><pubDate>Sun, 27 Dec 2026 14:58:00 GMT</pubDate></item></channel></rss>';

(async()=>{
  const browser=await chromium.launch({headless:true,args:['--mute-audio']});
  try {
    const page=await browser.newPage({serviceWorkers:'block',timezoneId:'Asia/Tokyo'});
    const errors=[];
    let blocked=0,requests=0,stale=false,fixtures=new Map();
    page.on('pageerror',e=>errors.push(e.name));
    await page.route('**/*',r=>{
      const u=new URL(r.request().url());
      if(u.origin!=='http://localhost'){blocked++;console.error("blocked external request");return r.abort();}
      if(['/index.js','/index.html','/article_layout.js','/web_shim.js','/index.css'].includes(u.pathname))
        return r.fulfill({path:path.resolve(__dirname,'../web',u.pathname.slice(1))});
      const target=u.searchParams.get('url');
      if(u.pathname!=='/api/proxy'||!fixtures.has(target)){blocked++;console.error("unexpected local",u.pathname,r.request().resourceType());return r.abort();}
      requests++;
      const body=fixtures.get(target);
      return r.fulfill({status:200,body,headers:{'Content-Type':body===rss?'application/xml':'text/html; charset=UTF-8',
        'X-Upstream-URL':target,'X-RPi-Cache':stale?'STALE-HIT':'MISS'}});
    });
    await page.clock.setFixedTime(new Date(at));
    await page.addInitScript(()=>{
      if (window!==window.top) return; // Do not reseed localStorage on about:blank frame navigation.
      localStorage.setItem('matome_read_v02',JSON.stringify(['https://example.test/saved']));
      localStorage.setItem('matome_read_server_pending_v218',JSON.stringify(['https://example.test/queue']));
      sessionStorage.setItem('matomeArticleSearch','保持する検索条件');
    });
    await page.goto('http://localhost/index.html?worker=1');
    assert.equal(await page.evaluate(()=>typeof readerDisplayHeadline),'function');
    await page.evaluate(()=>{
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
    });
    const urls=await page.evaluate(()=>{
      const cfg=HIGH_UPDATE_FEEDS.find(f=>f.name==='IT速報');
      HIGH_UPDATE_FEEDS.splice(0,HIGH_UPDATE_FEEDS.length,cfg);
      return [NEW_SOKU,OWATA,MATOMEANT,HUB_2CH,cfg.url];
    });
    const body=table(tableRow()+second+tableRow());
    fixtures=new Map(urls.map((url,k)=>[url,[body,group,card+preview,'<p>empty</p>',rss][k]]));
    const badN=[
      route.replace('itsoku.org','itsoku.org.example.test'),route.replace('itsoku.org','unrelated.test@itsoku.org'),
      route.replace('12345','..'),route.replace('12345','%2e%2e%2fother'),route.replace('12345.html',''),
      route.replace('s.itsoku','p.itsoku'),route.replace('r.php','out.php'),route+'&url=extra',
      route.replace('archives','../archives'),'https://example.test'+route,'javascript:void(0)',
      'https://nwknews.jp/archives/12345.html','https://itsoku.org/','https://itsoku.org:8080/archives/12.html'
    ].map(x=>tableRow(x)).concat([
      tableRow(route,'別のブログです'),tableRow(route,'IT速報','https://itsoku.org.example.test/'),
      tableRow(route,'IT速報','https://itsoku.org/','2026/12/31 23:59'),
      tableRow(route,'IT速報','https://itsoku.org/','2026/02/30 99:61'),
      tableRow(route,'IT速報','https://itsoku.org/','2026/12/18 01:15'),
      tableRow().replace('<tr ','<tr hidden '),second.replace('/kinisoku/archives/','/yakiusoku/archives/'),
      second.replace('キニ速','日刊やきう速報'),second.replace('blog.livedoor.jp/kinisoku/"','blog.livedoor.jp/yakiusoku/"'),
      tableRow().replace('</div>','<a href="'+item+'">複数の候補がある欄</a></div>')
    ]);
    const badO=[group.replace('15:05','15:69'),group.replace('2026-12-27T15','2026-12-10T15'),
      group.replace(owata,'https://example.test/archives/54321.html'),group.replace(owata,'javascript:alert(1)'),
      group.replace('<li ','<li aria-hidden="true" '),group.replace('</time>','</time><time datetime="2026-12-27T15:04:00Z"></time>')];
    const badM=[card.replace('23:57:42','23:57:67'),card.replace('23:57:42','20:11:42'),card.replace('2026-12-27','2026-12-12'),
      card.replace('data-real="'+ant+'"','data-real="'+owata+'"'),card.replace('ニュー速クオリティ','キニ速')];
    // Malformed rows and hidden links must not fall back to a nearby preview.
    badN.push(tableRow().replace('<a href=', '<a hidden href='),
      tableRow(route,'IT速報','https://itsoku.org/','2026/12-27 23:59'),
      tableRow('https://itsoku.org/index.rdf'),tableRow().replace('<td class="list_line_li_date">','<td class="list_line_li_date" hidden>'),
      tableRow().replace('2026/12/27 23:59','2026/12/28 24:00'));
    badO.push(group.replace('T15:05:09.000Z','T15:05:09'),group.replace('T15:05:09.000Z','T15:09:09.000Z'),
      group.replace('<a data-one-action','<a aria-hidden="true" data-one-action'));
    badM.push(card.replace('data-pub="2026-12-27 23:57:42"','data-pub="2026/12/27 23:57:42"').replace('<div class="title-wrap">','<div hidden class="title-wrap">'),
      card.replace(ant,'https://news4vip.livedoor.biz/index.rdf'),card.replace('<div class="c-site">','<div hidden class="c-site">'));
    const result=await page.evaluate(({body,group,card,preview,badN,badO,badM,item})=>{
      const first=parseNewSoku(body),second=parseOwata(group),third=parseMatomeAnt(card+preview);
      const invalid=[...badN.map(x=>parseNewSoku('<table>'+x+'</table>')),
        ...badO.map(x=>parseOwata(x)),...badM.map(x=>parseMatomeAnt(x))].map(x=>x.length);
      const old='<article> 00:02 <a href="'+item+'">古い形式のページも読み取る</a> <a href="/site">IT速報</a> </article>';
      const oldTable='<table><tr><td> 2026/12/28 00:02 </td><td><a href="'+item+'">旧形式の記事の読み取り</a> </td><td><a href="/x">IT速報</a></td></tr></table>';
      return {counts:[first.length,second.length,third.length],
        rows:[...first,...second,...third].map(x=>[x.link,x.source,x.timestamp,x.timeTrust]),
        legacy:[parseNewSoku(oldTable),parseOwata(old),parseMatomeAnt(old),
          parseNewSoku(oldTable.replace('<tr>', '<tr class="list_line_li">')),
          parseOwata('<ul class="feed-rows"><li>'+old+'</li></ul>')].map(g=>g.map(x=>x.link)),
        localTime:parseOwata(group.replace('2026-12-27T15:05:09.000Z','2026-12-28T00:05:09+09:00')).map(x=>x.timestamp),
        invalid,direct:parseNewSoku(body.replaceAll('/r.php?url=YWJjZA==-prtcl-s.itsoku.org', 'https://itsoku.org')).map(x=>x.link)};
    },{body,group,card,preview,badN,badO,badM,item});
    console.log(JSON.stringify({counts:result.counts,controls:result.invalid.length,unexpected:result.invalid.flatMap((v,i)=>v?[i]:[]),legacy:result.legacy.map(g=>g.length)}));
    assert.deepEqual(result.counts,[2,1,1]);
    assert.deepEqual(result.rows,[[item,'IT速報',at-9*60000,3],[other,'キニ速',at-6*60000,3],
      [owata,'哲学ニュースnwk',at-171000,4],[ant,'ニュー速クオリティ',at-618000,2]]);
    assert.deepEqual(result.legacy,[[item],[item],[item],[item],[item]]);
    assert.deepEqual(result.localTime,[at-171000]);
    assert.deepEqual(result.direct,[item,other]);
    assert.equal(result.invalid.length,46);
    assert.deepEqual(result.invalid,result.invalid.map(()=>0));
    const full=await page.evaluate(()=>fetchFullFastSet());
    assert.deepEqual([full.coreOk,full.coreTotal,full.coreStale,full.feedOk,full.feedTotal],[3,4,0,1,1]);
    assert.deepEqual(full.items.map(x=>x.link),[owata,other,item,ant]);
    assert.equal(full.items.find(x=>x.link===item).timeTrust,10);
    stale=true;
    const retained=await page.evaluate(()=>fetchFullFastSet());
    assert.deepEqual([retained.coreOk,retained.coreStale,retained.feedOk,retained.feedStale],[0,3,0,1]);
    assert.deepEqual(retained.items,full.items);
    assert.equal(requests,10);
    assert.equal(blocked,0);
    assert.deepEqual(await page.evaluate(()=>[
      readServerPending(),[...readSet()],readServerSince(),sessionStorage.getItem('matomeArticleSearch')
    ]),[['https://example.test/queue'],['https://example.test/saved'],0,'保持する検索条件']);
    assert.deepEqual(errors,[]);
    await page.close();

    // The viewer must still upload its own pending reads and receive peer reads.
    const viewer=await browser.newPage({serviceWorkers:'block'});
    const posted=[];
    let pulls=0;
    viewer.on('pageerror',e=>errors.push(e.name));
    await viewer.addInitScript(()=>{
      if (window!==window.top) return; // Do not reseed localStorage on about:blank frame navigation.
      localStorage.setItem('matome_read_v02',JSON.stringify(['https://example.test/saved']));
      localStorage.setItem('matome_read_server_pending_v218',JSON.stringify(['https://example.test/queue']));
    });
    await viewer.route('**/*',r=>{
      const u=new URL(r.request().url());
      if(u.origin!=='http://localhost'){blocked++;return r.abort();}
      if(['/index.js','/index.html','/article_layout.js','/web_shim.js','/index.css'].includes(u.pathname))
        return r.fulfill({path:path.resolve(__dirname,'../web',u.pathname.slice(1))});
      const json={ok:true};
      if(u.pathname==='/api/read-state'){
        if(r.request().method()==='POST')posted.push(r.request().postDataJSON().urls);
        else{pulls++;Object.assign(json,{urls:['https://example.test/peer'],updated_at:1000});}
      }else if(u.pathname==='/api/ready-list')Object.assign(json,{items:[],preparation:{active_ready:0}});
      return u.pathname.startsWith('/api/')?r.fulfill({json}):r.abort();
    });
    await viewer.goto('http://localhost/index.html');
    assert.equal(await viewer.evaluate(()=>typeof readerDisplayHeadline),'function');
    await viewer.waitForFunction(()=>readServerSince()===1000,null,{timeout:6000});
    assert.deepEqual(posted,[['https://example.test/queue','https://example.test/saved']]);
    assert.ok(pulls>=1);
    assert.deepEqual(await viewer.evaluate(()=>[readServerPending(),readSet().has('https://example.test/peer')]),[[],true]);
    assert.equal(blocked,0);
    assert.deepEqual(errors,[]);
    console.log('PASS no worker read sync, normal viewer read upload and download');
    console.log('PASS three typed lists, midnight, strict site match, legacy, RSS merge and stale fallback');
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
