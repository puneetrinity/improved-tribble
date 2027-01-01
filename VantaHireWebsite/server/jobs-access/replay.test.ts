import test from 'node:test';import assert from 'node:assert/strict';
import {nonceClaim,replayMode} from './replay';

test('replay mode parsing: default issuer, three exact values, everything else refused',()=>{
 assert.equal(replayMode(undefined),'issuer');assert.equal(replayMode(''),'issuer');
 for(const m of ['issuer','both','local'] as const)assert.equal(replayMode(m),m);
 for(const m of ['Local','BOTH',' local','local\n','0','false','issuer|local'])assert.throws(()=>replayMode(m));
});
test('local claim asks the database function once and returns only its boolean',async()=>{
 const seen:unknown[][]=[];
 const db=(result:unknown[])=>({query:async(text:string,values?:unknown[])=>{seen.push([text,values]);return {rows:result};}});
 assert.equal(await nonceClaim(db([{result:true}]))('a'.repeat(48)),true);
 assert.deepEqual(seen,[['SELECT public.flow_jobs_readiness_nonce_claim($1) AS result',['a'.repeat(48)]]]);
 assert.equal(await nonceClaim(db([{result:false}]))('a'.repeat(48)),false);
 for(const rows of [[],[{result:true},{result:true}],[{result:'t'}],[{result:1}],[{result:null}],[{}]])
  await assert.rejects(nonceClaim(db(rows))('a'.repeat(48)),/invalid_result/);
});
test('local claim fails closed on a database error or no answer in time',async()=>{
 await assert.rejects(nonceClaim({query:async()=>{throw Error('connection refused');}})('a'.repeat(48)),/connection refused/);
 const started=Date.now();
 await assert.rejects(nonceClaim({query:()=>new Promise(()=>{})},20)('a'.repeat(48)),/replay_claim_timeout/);
 assert.equal(Date.now()-started<1000,true);
});
