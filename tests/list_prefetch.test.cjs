// Validate the actual index code with controlled timers, storage and transport.
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ui=fs.existsSync(path.resolve(__dirname,'../web/index.js'))?'../web':'../RPiMatome/WebUI';
const src=fs.readFileSync(path.resolve(__dirname,ui,'index.js'),'utf8');
const begin=src.indexOf("const MOBILE_READY_CACHE_INDEX"),end=src.indexOf('\n}',src.indexOf('function prefetchMobileReadyArticles('))+2;
const signature=src.match(/const renderKey = ([^\n]+);/);
assert(begin>0&&end>begin&&signature);
const key=Function('items','filter','query','currentPage','return '+signature[1]);
const make=i=>({link:'https://news.test/archives/'+i+'.html',title:'ニュース '+i,source:'news',time:'12:00',timestamp:10000,thumb:'',revision:'r1',ready:true});
function bench(){
  const waits=[],sent=[],reads=new Set(),storage=new Map();
  const calls={reads:0,fetches:0};
  const sessionStorage={getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
  const env={archivePolicy:null,document:{hidden:false},performance,window:{},sessionStorage,
    isMobileLayout:()=>true,readSet:()=>{calls.reads++;return new Set(reads);},
    setTimeout:fn=>{waits.push(fn);return waits.length;},clearTimeout:()=>{},
    fetchLiveJSON:async api=>{
      calls.fetches++;const query=new URL(api,'http://localhost').searchParams;
      const url=query.get('url'),revision=query.get('rev');
      sent.push([url,revision]);
      return {article:{url,revision,html:'<p>本文</p>'}};
    }};
  vm.createContext(env);
  vm.runInContext(src.slice(begin,end)+'\nthis.keys=mobileReadyCacheKey;this.idx=MOBILE_READY_CACHE_INDEX;this.pending=mobileReadyPending;',env);
  async function drain(){while(waits.length){waits.shift()();await new Promise(resolve=>setImmediate(resolve));}}
  return {env,calls,storage,reads,waits,sent,drain};
}
const cases=[];
function test(label,fn){cases.push([label,fn]);}
test('list identity includes changed ready generation, headline and source',()=>{
  const row=make(10), value=key([row],'','q',1);
  for(const [field,next]of Object.entries({link:make(3).link,title:'更新',source:'next',time:'15:01',timestamp:333,thumb:'/next',revision:'r2',ready:false}))
    assert.notEqual(key([{...row,[field]:next}],'','q',1),value,field);
  assert.equal(key([{...row}],'','q',1),value);
});
test('500 ready rows, 3000 reads, one snapshot and only four new articles',async()=>{
  const b=bench(),items=Array.from({length:500},(_,i)=>make(i));
  for(let i=-2504;i<496;i++)b.reads.add(make(i).link);
  const ms=[];
  for(let i=0;i<7;i++){
    const start=performance.now();b.env.prefetchMobileReadyArticles(items);
    b.waits.shift()(); // include the idle selection work, exclude the network
    ms.push(performance.now()-start);await b.drain();
  }
  console.log('MEASURE selection',JSON.stringify({rounds:ms.length,readSnapshots:b.calls.reads,medianMs:ms.sort((a,b)=>a-b)[3],requests:b.sent.length}));
  assert.equal(b.calls.reads,7);
  assert.deepEqual(b.sent.map(x=>x[0]),items.slice(496).map(x=>x.link));
});
test('obsolete idle callbacks cannot issue requests for a replaced list',async()=>{
  const b=bench();
  b.env.prefetchMobileReadyArticles([make(1),make(2)]);b.env.prefetchMobileReadyArticles([make(3)]);await b.drain();
  assert.deepEqual(b.sent,[[make(3).link,'r1']]);
});
test('an update between staggered requests suppresses obsolete work',async()=>{
  const b=bench();
  b.env.prefetchMobileReadyArticles([make(1),make(2)]);
  b.waits.shift()();b.env.prefetchMobileReadyArticles([]);await b.drain();
  assert.equal(b.sent.length,0);
});
test('hidden mobile page and wide tablet do not warm invisible articles',async()=>{
  const b=bench();
  b.env.prefetchMobileReadyArticles([make(1)]);b.env.document.hidden=true;await b.drain();
  b.env.document.hidden=false;b.env.isMobileLayout=()=>false;b.env.prefetchMobileReadyArticles([make(2)]);await b.drain();
  assert.equal(b.sent.length,0);
});
test('duplicate URLs leave room for four different articles in stable order',async()=>{
  const b=bench();
  b.env.prefetchMobileReadyArticles([null,{ready:false},make(0),make(0),make(1),make(2),make(3),make(4)]);await b.drain();
  assert.deepEqual(b.sent.map(x=>x[0]),[0,1,2,3].map(i=>make(i).link));
});
test('cache never trusts unrelated keys from a corrupted index',()=>{
  const b=bench();
  b.storage.set('matome_read_v02','user data');
  b.storage.set(b.env.idx,JSON.stringify(['x','x','y','z','a','b','matome_read_v02']));
  b.env.rememberMobileReadyCache(make(1).link,'r1','body');
  assert.equal(b.storage.get('matome_read_v02'),'user data');
  assert.deepEqual(JSON.parse(b.storage.get(b.env.idx)),[b.env.keys(make(1).link,'r1')]);
});
test('a malformed index never leaves untracked cache files',()=>{
  const b=bench();b.storage.set(b.env.idx,'not JSON');
  b.env.rememberMobileReadyCache(make(2).link,'r1','body');
  const k=b.env.keys(make(2).link,'r1');
  assert.equal(b.storage.get(k),'body');
  assert.deepEqual(JSON.parse(b.storage.get(b.env.idx)),[k]);
});
test('when the index write fails the new data is rolled back',()=>{
  const b=bench(),write=b.env.sessionStorage.setItem;
  b.env.sessionStorage.setItem=(k,v)=>{if(k===b.env.idx)throw Error('quota');write(k,v)};
  b.env.rememberMobileReadyCache(make(1).link,'r1','body');
  assert.equal(b.storage.size,0);
});
test('six-entry cache evicts only its own articles and limits oversized bodies',()=>{
  const b=bench();
  for(let i=0;i<16;i++)b.env.rememberMobileReadyCache(make(i).link,'r1','body');
  b.env.rememberMobileReadyCache(make(17).link,'r1','x'.repeat(900001));
  assert.equal(b.storage.size,7);
  assert.equal(b.storage.get(b.env.keys(make(15).link,'r1')),'body');
  assert.equal(b.storage.has(b.env.keys(make(9).link,'r1')),false);
});
test('in-flight gestures share a request, release the slot and reuse the saved revision',async()=>{
  const b=bench(),r=make(1);
  const a=b.env.prefetchOneMobileReady(r),z=b.env.prefetchOneMobileReady(r);
  assert.equal(a,z);assert.ok(await a);assert.ok(await b.env.prefetchOneMobileReady(r));
  assert.equal(b.sent.length,1);assert.equal(b.env.pending.size,0);
  assert.ok(await b.env.prefetchOneMobileReady({...r,revision:'r2'}));assert.equal(b.sent.length,2);
});
test('no cached cross-article or stale revision responses',async()=>{
  const b=bench(),r=make(1);
  for(const bad of [{url:make(4).link,revision:r.revision},{url:r.link,revision:'other'}]){
    b.env.fetchLiveJSON=async()=>({article:{...bad,html:'<p>本文</p>'}});
    assert.equal(await b.env.prefetchOneMobileReady(r),false);assert.equal(b.storage.size,0);
  }
  assert.equal(b.env.pending.size,0);
});
(async()=>{
 let n=0;
 for(const [name,fn]of cases){
   try{await fn();console.log('PASS',name);n++}catch(e){console.log('FAIL',name,e.message.split('\n')[0]);process.exitCode=1}
 }
 assert.equal(cases.length,12);console.log('CHECKS',n,'/',cases.length);
})();
