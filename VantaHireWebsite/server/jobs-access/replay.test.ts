import test from 'node:test';import assert from 'node:assert/strict';
import {nonceClaim,replayMode} from './replay';

test('replay mode parsing: default issuer, three exact values, everything else refused',()=>{
 assert.equal(replayMode(undefined),'issuer');assert.equal(replayMode(''),'issuer');
 for(const m of ['issuer','both','local'] as const)assert.equal(replayMode(m),m);
 for(const m of ['Local','BOTH',' local','local\n','0','false','issuer|local'])assert.throws(()=>replayMode(m));
});
const N='a'.repeat(48);
function pool(answer:(text:string)=>unknown,connectAfter=0){
 const seen:[string,unknown[]|undefined][]=[];const released:(boolean|Error|undefined)[]=[];
 const client={query:async(text:string,values?:unknown[])=>{seen.push([text,values]);return answer(text) as {rows:unknown[]};},release:(d?:boolean|Error)=>{released.push(d);}};
 return {seen,released,connect:()=>new Promise<typeof client>(r=>setTimeout(()=>r(client),connectAfter))};
}
const rows=(result:unknown[])=>(text:string)=>({rows:text.startsWith('SELECT')?result:[]});
test('the database limits are set on the transaction before the claim runs, then it commits',async()=>{
 const p=pool(rows([{result:true}]));
 assert.equal(await nonceClaim(p)(N),true);
 assert.deepEqual(p.seen,[['BEGIN; SET LOCAL statement_timeout=2000',undefined],
  ['SELECT public.flow_jobs_readiness_nonce_claim($1) AS result',[N]],['COMMIT',undefined]]);
 assert.deepEqual(p.released,[false]);
 const dup=pool(rows([{result:false}]));assert.equal(await nonceClaim(dup)(N),false);assert.deepEqual(dup.released,[false]);
});
test('an unexpected answer is refused and the connection is destroyed, not reused',async()=>{
 for(const result of [[],[{result:true},{result:true}],[{result:'t'}],[{result:1}],[{result:null}],[{}]]){
  const p=pool(rows(result));await assert.rejects(nonceClaim(p)(N),/invalid_result/);
  assert.deepEqual(p.released,[true]);assert.equal(p.seen.some(([t])=>t==='COMMIT'),false);
 }
});
test('a database error at any step refuses and destroys the connection',async()=>{
 for(const failing of ['BEGIN','SELECT','COMMIT']){
  const p=pool(text=>{if(text.startsWith(failing))throw Error('canceling statement due to statement timeout');return {rows:[{result:true}]};});
  await assert.rejects(nonceClaim(p)(N),/statement timeout/);assert.deepEqual(p.released,[true]);
 }
});
test('no connection in time refuses, and a connection that arrives late is handed back unused',async()=>{
 const p=pool(rows([{result:true}]),60);const started=Date.now();
 await assert.rejects(nonceClaim(p,{acquireMs:10,statementMs:2000,totalMs:3000})(N),/replay_claim_no_connection/);
 assert.equal(Date.now()-started<50,true);
 await new Promise(r=>setTimeout(r,80));
 assert.deepEqual(p.released,[undefined]);assert.deepEqual(p.seen,[]);
});
test('a claim that never answers is abandoned at the overall limit and its connection destroyed',async()=>{
 const p=pool(text=>text.startsWith('SELECT')?new Promise(()=>{}):{rows:[]});const started=Date.now();
 await assert.rejects(nonceClaim(p,{acquireMs:1000,statementMs:2000,totalMs:20})(N),/replay_claim_timeout/);
 assert.equal(Date.now()-started<500,true);assert.deepEqual(p.released,[true]);
});
test('the overall limit covers waiting for a connection and running the claim together',async()=>{
 // 150 ms to get a connection, then a claim that takes 400 ms, against a 300 ms overall limit.
 // Each part alone fits inside 300 ms. A limit that started only once the connection arrived would
 // end at about 450 ms; one that starts before the connection is asked for ends at about 300 ms.
 const seen:string[]=[];const released:(boolean|Error|undefined)[]=[];
 const client={query:async(text:string)=>{seen.push(text);if(text.startsWith('SELECT'))await new Promise(r=>setTimeout(r,400));return {rows:[{result:true}]};},release:(d?:boolean|Error)=>{released.push(d);}};
 const p={connect:()=>new Promise<typeof client>(r=>setTimeout(()=>r(client),150))};
 const started=Date.now();
 await assert.rejects(nonceClaim(p,{acquireMs:1000,statementMs:2000,totalMs:300})(N),/replay_claim_timeout/);
 const took=Date.now()-started;assert.equal(took>=290&&took<400,true,`took ${took} ms`);
 assert.deepEqual(released,[true]);assert.equal(seen.includes('COMMIT'),false);
});
test('a connection that takes the whole overall limit is handed back and the claim never starts',async()=>{
 const p=pool(rows([{result:true}]),300);const started=Date.now();
 await assert.rejects(nonceClaim(p,{acquireMs:1000,statementMs:2000,totalMs:100})(N),/replay_claim_timeout/);
 assert.equal(Date.now()-started<250,true);
 await new Promise(r=>setTimeout(r,350));
 assert.deepEqual(p.released,[undefined]);assert.deepEqual(p.seen,[]);
});
test('the statement limit handed to the database never exceeds the time left',async()=>{
 const p=pool(rows([{result:true}]),200);
 assert.equal(await nonceClaim(p,{acquireMs:1000,statementMs:2000,totalMs:1500})(N),true);
 const ms=Number(/statement_timeout=(\d+)/.exec(p.seen[0]![0])![1]);
 // 1500 ms overall less about 200 ms of waiting: well under the 2000 ms asked for.
 assert.equal(ms>=1&&ms<=1320,true,`statement limit ${ms}`);
});
test('nonsense limits are refused when the claim is built',()=>{
 for(const bad of [0,-1,1.5,Number.NaN])assert.throws(()=>nonceClaim(pool(rows([])),{acquireMs:bad,statementMs:1,totalMs:1}),/invalid_claim_limits/);
});
