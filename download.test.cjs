const test = require('node:test'), assert = require('node:assert/strict');
const code = require('fs').readFileSync(__dirname+'/lib/index.js','utf8');
async function run(failures, ids=['1'],cfg={}, waits=[]) {
 const schema = new Proxy(()=>schema,{get:()=>schema});
 const h=Object.assign(()=>'@u',{image:b=>b.toString('base64')});
 const sharp=b=>({extend(){return this},png(){return this},async toBuffer(){if(!b.length) throw Error('invalid');return b}});
 const deps={koishi:{Schema:schema,h,$:{subtract:(a,b)=>a-b}},sharp,fs:{existsSync:()=>true},'fs/promises':{writeFile:async()=>{}}};
 const mod={}, events=[], hosts=[], account={p:10}, channel={stage:'over'};
 require('vm').runInNewContext(code,{exports:mod,require:k=>deps[k]||require(k),__dirname,Buffer,URL,fetch:async()=>({ok:true})});
 let action;
 const ctx={on(){},setTimeout(){}, model:{extend(){}},i18n:{define(){}},logger:()=>({error(){},warn(){},info(){},success(){}}),sleep:async ms=>waits.push(ms),command:name=>({alias(){return this},option(){return this},action(fn){if(name.includes('p-setu')) action=fn}}),database:{get:async t=>[t==='p_system'?account:channel],async set(t,q,v){if(t==='p_system'){events.push('charge');Object.assign(account,typeof v==='function'?v(account):v)}else Object.assign(channel,v);return {matched:1}}},http:{async get(url,opt){if(opt.responseType==='json')return {data:[{urls:{regular:'https://i.pixiv.re/a.jpg'}}]};hosts.push(new URL(url).host);if(hosts.length<=failures)throw Error('request timeout');return Buffer.from('png')}}};
 await mod.apply(ctx,{queue:{notifyQueue:false},price:2,imageDownloadTimeout:90000,proxySource:'i.pixiv.re',fallbackProxy:'i.pixiv.cat',...cfg});
 await action({options:{},session:{userId:'u',channelId:'c',text:(k,v)=>k==='.pay-price'?v.join(':'):k,send:async msg=>{if(msg.startsWith('.img-info')) return ['info'];events.push(msg==='cG5n'?'send':String(msg));return ids}}});
 return {hosts,events,p:account.p};
}
test('nested UI settings control billing and retries',async()=>{
 const cfg={basic:{price:4},retry:{retryCount:0},download:{fallbackProxies:['new.test']}};
 const result=await run(1,['1'],cfg);
 assert.deepEqual(result.hosts,['i.pixiv.re','new.test']);
 assert.equal(result.p,6);
});
test('timeouts never charge',async()=>assert.equal((await run(4)).p,10));
test('retry then fallback and charge only after send',async()=>assert.deepEqual(await run(2),{hosts:['i.pixiv.re','i.pixiv.re','i.pixiv.cat'],events:['send','charge','@u2:8'],p:8}));
test('empty receipt never charges',async()=>assert.equal((await run(0,[])).p,10));

test('ordered unique backups with delay',async()=>{
 const waits=[];
 const r=await run(2,['1'],{fallbackProxies:['b.test','B.test','c.test'],retryCount:0,retryDelay:123},waits);
 assert.deepEqual(r.hosts,['i.pixiv.re','b.test','c.test']);
 assert.deepEqual(waits,[123,123]);
});
test('disabled backups',async()=>assert.deepEqual((await run(9,[],{enableFallback:false,retryCount:0})).hosts,['i.pixiv.re']));
test('single random backup',async()=>{
 const {hosts}=await run(9,[],{rotateAllProxies:false,retryCount:0,fallbackProxies:['b.test','c.test']});
 assert.equal(hosts.length,2);assert.ok(['b.test','c.test'].includes(hosts[1]));
});
