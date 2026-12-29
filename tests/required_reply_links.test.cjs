const assert=require('node:assert/strict');
const src=require('node:fs').readFileSync(require('node:path').join(__dirname,'../web/reader.js'),'utf8');
const start=src.indexOf('function trimLinkFarmTail(');
assert(start>0);
const helper=src.indexOf('function containsArticleTail(');
assert(helper>0&&helper<start);
const run=new Function('cleanText','replySignalCount',src.slice(helper,src.indexOf('\n}',helper)+2)+'\n'+src.slice(start,src.indexOf('\n}',start)+2)+'\nreturn trimLinkFarmTail;')(s=>s.trim(),()=>0);
function block(protectedReply=false,links=0){
  return {textContent:'body'.repeat(60),matches:()=>protectedReply,querySelector:()=>null,
    querySelectorAll:s=>s==='a[href]'?Array.from({length:links},()=>({textContent:'source link'})):[],
    remove(){this.removed=true}};
}
const children=[block(),block(true,7),block(),block(false,6)];
run({children});
assert.deepEqual(children.map(x=>!!x.removed),[false,false,false,true]);
console.log('PASS multiple links in required reply preserved, trailing link directory removed');
const embeds=block(false,8);
embeds.querySelector=selector=>selector.includes('twitter-tweet');
run({children:[block(),embeds]});
assert(!embeds.removed);
for(const type of ['video','.prepared-video','[data-reader-post]','.ent_res']){
  const links=block(false,8),reply=block();
  reply.querySelector=selector=>selector.includes(type);
  run({children:[block(),links,reply]});
  assert(!links.removed&&!reply.removed,type);
}
console.log('PASS embedded posts retained');
