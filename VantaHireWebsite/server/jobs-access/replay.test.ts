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
 assert.deepEqual(p.seen,[['BEGIN; SET LOCAL statement_timeout=2000; SET LOCAL lock_timeout=1000',undefined],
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
 await assert.rejects(nonceClaim(p,{acquireMs:10,statementMs:2000,lockMs:1000,totalMs:3000})(N),/replay_claim_no_connection/);
 assert.equal(Date.now()-started<50,true);
 await new Promise(r=>setTimeout(r,80));
 assert.deepEqual(p.released,[undefined]);assert.deepEqual(p.seen,[]);
});
test('a claim that never answers is abandoned at the overall limit and its connection destroyed',async()=>{
 const p=pool(text=>text.startsWith('SELECT')?new Promise(()=>{}):{rows:[]});const started=Date.now();
 await assert.rejects(nonceClaim(p,{acquireMs:1000,statementMs:2000,lockMs:1000,totalMs:20})(N),/replay_claim_timeout/);
 assert.equal(Date.now()-started<500,true);assert.deepEqual(p.released,[true]);
});
test('nonsense limits are refused when the claim is built',()=>{
 for(const bad of [0,-1,1.5,Number.NaN])assert.throws(()=>nonceClaim(pool(rows([])),{acquireMs:bad,statementMs:1,lockMs:1,totalMs:1}),/invalid_claim_limits/);
});
