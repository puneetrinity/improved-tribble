import type { SparkStorageRead } from '../../shared/candidate-spark-v3';

export type JobsActor = {userId:number;authVersion:number};
export type JobsOwner = {subjectId:string;bindingId:string;pendingCommands:unknown[];hasMorePendingCommands:boolean};
export type JobsReadinessDependencies = {
 owner:(actor:JobsActor)=>Promise<JobsOwner>;
 read:(subjectId:string,bindingId:string)=>Promise<SparkStorageRead>;
};

/** Internal authority result only; never return a profile through MCP.
 * owner() performs the existing fresh account/privacy check both before and
 * after Memory. Recruiter-publication consent is deliberately not an input.
 */
export async function jobsReadiness(actor:JobsActor,deps:JobsReadinessDependencies){
 if(!Number.isSafeInteger(actor.userId)||actor.userId<1||!Number.isSafeInteger(actor.authVersion)||actor.authVersion<0)
  throw Error('authority_unavailable');
 // Durations only: which of the three steps is slow. No account or profile data.
 const ms:(number|null)[]=[null,null,null];let step=0,at=Date.now();
 const timed=async<T>(work:Promise<T>)=>{const value=await work;const now=Date.now();ms[step++]=now-at;at=now;return value;};
 let before:JobsOwner,profile:SparkStorageRead,after:JobsOwner;
 try{
  before=await timed(deps.owner(actor));
  profile=await timed(deps.read(before.subjectId,before.bindingId));
  after=await timed(deps.owner(actor));
 }catch(error){
  if(ms[step]===null)ms[step]=Date.now()-at;
  throw error;
 }finally{
  console.log(JSON.stringify({event:'jobs_readiness_timing',owner_before_ms:ms[0],profile_read_ms:ms[1],owner_after_ms:ms[2]}));
 }
 if(before.subjectId!==after.subjectId||before.bindingId!==after.bindingId)throw Error('authority_unavailable');
 // Finished onboarding: a confirmed profile with a name, a city and skills, saved preferences, and
 // nothing waiting to be confirmed. A LinkedIn link is optional in onboarding, so it is not asked for here.
 const confirmed=profile.confirmedProfile;
 const complete=profile.profileVersion>0&&profile.preferenceVersion>0&&profile.preferences!==null
  &&confirmed!==null&&!!confirmed.displayName&&confirmed.currentLocation!==null&&confirmed.skills.length>0
  &&after.pendingCommands.length===0&&!after.hasMorePendingCommands;
 return {subject:after.subjectId,auth_generation:String(actor.authVersion),eligible:complete,
  reason:complete?'ready':'onboarding_required'};
}
