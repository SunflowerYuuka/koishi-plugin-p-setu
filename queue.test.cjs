const test=require('node:test'), assert=require('node:assert/strict');
const code=require('fs').readFileSync(__dirname+'/lib/index.js','utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function setup(queue={}) {
 const schema=new Proxy(()=>schema,{get:()=>schema}), mod={}, commands={}, tips=[], calls=[], timers=[];
 const deps={koishi:{Schema:schema,h:()=> '@'},sharp:()=>{},fs:{existsSync:()=>true}};
 require('vm').runInNewContext(code,{exports:mod,require:k=>deps[k]||require(k),__dirname,URL});
 let release,dispose;
 const gate=new Promise(r=>release=r);
 const ctx={on(k,fn){if(k==='dispose')dispose=fn},setTimeout(fn,ms){const t={fn,ms};timers.push(t);return ()=>t.cancelled=true},model:{extend(){}},logger:()=>({warn(){},error(){}}),i18n:{define(){}},command(name){let keys=[name.split(' ')[0].split('/').pop()];return {alias(...a){keys.push(...a);return this},option(){return this},action(f){keys.forEach(k=>commands[k]=f)}}},database:{get:async()=>[{p:1000}],set:async()=>{}},http:{async get(url){calls.push(new URL(url).searchParams.get('tag'));if(calls.length===1){await gate;throw Error('timeout')}return {data:[]}}}};
 await mod.apply(ctx,{adminUsers:['admin'],outputLogs:false,queue:{taskInterval:0,...queue}});
 const run=(cmd,id)=>commands[cmd]({options:{},session:{userId:id,channelId:'group'+id,text:k=>k,send:async m=>tips.push(String(m))}},id);
 return {run,release,calls,tips,timers,dispose};
}
test('cross-channel FIFO, status, duplicate and failure recovery',async()=>{
 const {run,calls,release,tips}=await setup();const a=run('p-setu','alice');await tick();const b=run('p-setu','bob');await tick();
 assert.deepEqual(calls,['alice']);assert.match(await run('涩图队列','bob'),/第 ?1/);assert.ok(tips.some(t=>t.includes('排队')));assert.match(await run('p-setu','bob'),/上限|已有/);
 release();await Promise.all([a,b]);assert.deepEqual(calls,['alice','bob']);
});
test('pause, capacity, cancel, clear, resume and permissions',async()=>{
 const {run,calls}=await setup({maxQueueSize:1});assert.match(await run('暂停涩图队列','u'),/管理/);await run('暂停涩图队列','admin');
 const a=run('p-setu','a');await tick();assert.match(await run('p-setu','b'),/满/);await run('取消排队','a');await a;
 const b=run('p-setu','b');await tick();await run('清空涩图队列','admin');await b;await run('恢复涩图队列','admin');assert.deepEqual(calls,[]);
});
test('waiting timeout and disposal never start requests',async()=>{
 const {run,timers,calls,dispose}=await setup();await run('暂停涩图队列','admin');const a=run('p-setu','a');await tick();timers.find(t=>t.ms===600000).fn();assert.match(await a,/超时/);const b=run('p-setu','b');await tick();dispose();await b;assert.deepEqual(calls,[]);
});
