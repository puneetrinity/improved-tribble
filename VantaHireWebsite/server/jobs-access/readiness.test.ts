import test from 'node:test';
import assert from 'node:assert/strict';
import {jobsReadiness,type JobsReadinessDependencies} from './readiness';

function fixture(){
 const owner={subjectId:'subject',bindingId:'binding',pendingCommands:[],hasMorePendingCommands:false};
 const person={displayName:'Example',currentLocation:{city:'City'},skills:['Python'],linkedinUrl:'https://linkedin.com/in/example'};
 const view={profileVersion:1,preferenceVersion:1,preferences:{},confirmedProfile:person,draft:person};
 let reads=0;
 const deps={owner:async()=>{reads++;return owner;},read:async()=>view} as unknown as JobsReadinessDependencies;
 return {owner,view,deps,reads:()=>reads};
}
const actor={userId:1,authVersion:3};

test('confirmed candidate is ready; public sourcing consent is not queried',async()=>{
 const f=fixture();const result=await jobsReadiness(actor,f.deps);
 assert.deepEqual(result,{subject:'subject',auth_generation:'3',eligible:true,reason:'ready'});
 assert.equal(f.reads(),2);
 assert.equal(Object.hasOwn(result,'profile'),false);
});
test('a candidate who finished onboarding without a LinkedIn link is ready',async()=>{
 for(const linkedinUrl of [null,undefined,'']){
  const f=fixture();const person={...f.view.confirmedProfile,linkedinUrl};Object.assign(f.view,{confirmedProfile:person,draft:person});
  assert.equal((await jobsReadiness(actor,f.deps)).eligible,true);
 }
});
test('an unpublished LinkedIn edit in the draft does not block a finished profile',async()=>{
 const f=fixture();f.view.draft={...f.view.draft,linkedinUrl:'https://linkedin.com/in/changed'};
 assert.equal((await jobsReadiness(actor,f.deps)).eligible,true);
});
test('an unconfirmed or incomplete profile, or missing preferences, cannot pass',async()=>{
 const person=fixture().view.confirmedProfile;
 for(const change of [()=>({profileVersion:0}),()=>({preferenceVersion:0}),()=>({preferences:null}),
   ()=>({confirmedProfile:null}),()=>({confirmedProfile:{...person,displayName:''}}),
   ()=>({confirmedProfile:{...person,currentLocation:null}}),()=>({confirmedProfile:{...person,skills:[]}})]){
  const f=fixture();Object.assign(f.view,change());
  const result=await jobsReadiness(actor,f.deps);
  assert.equal(result.eligible,false);assert.equal(result.reason,'onboarding_required');
 }
});
test('pending authority changes require onboarding',async()=>{
 for(const change of [{hasMorePendingCommands:true},{pendingCommands:[{}]}]){
  const f=fixture();Object.assign(f.owner,change);
  assert.equal((await jobsReadiness(actor,f.deps)).eligible,false);
 }
});
test('timings are logged for owner, profile read, owner, with no account data',async()=>{
 const f=fixture();const lines:string[]=[];const log=console.log;console.log=(l:string)=>{lines.push(l);};
 try{await jobsReadiness(actor,f.deps);}finally{console.log=log;}
 assert.equal(lines.length,1);const line=JSON.parse(lines[0]);
 assert.deepEqual(Object.keys(line).sort(),['event','owner_after_ms','owner_before_ms','profile_read_ms']);
 assert.equal(line.event,'jobs_readiness_timing');
 for(const k of ['owner_before_ms','profile_read_ms','owner_after_ms'])assert.equal(Number.isSafeInteger(line[k])&&line[k]>=0,true);
 assert.equal(/subject|binding|Example|linkedin/i.test(lines[0]),false);
});
test('a step that fails still logs the timings reached, and nothing else',async()=>{
 const f=fixture();f.deps.read=async()=>{throw Error('blocked');};
 const lines:string[]=[];const log=console.log;console.log=(l:string)=>{lines.push(l);};
 try{await assert.rejects(jobsReadiness(actor,f.deps));}finally{console.log=log;}
 const line=JSON.parse(lines[0]);
 assert.deepEqual(Object.keys(line).sort(),['event','owner_after_ms','owner_before_ms','profile_read_ms']);
 assert.equal(line.owner_after_ms,null);assert.equal(Number.isSafeInteger(line.profile_read_ms),true);
});
test('identity changes across Memory read fail closed',async()=>{
 const f=fixture();let n=0;
 f.deps.owner=async()=>({...f.owner,bindingId:++n===1?'before':'after'});
 await assert.rejects(jobsReadiness(actor,f.deps),/authority_unavailable/);
});
test('account/privacy or Memory outage cannot produce a ready response',async()=>{
 for(const step of ['owner','read'] as const){
  const f=fixture();f.deps[step]=async()=>{throw Error('blocked');};
  await assert.rejects(jobsReadiness(actor,f.deps));
 }
});
