// Replay protection for POST /api/internal/jobs-readiness kept in Flow's own
// database. The application role has no access to the table: its only path
// is the SECURITY DEFINER function, which records a nonce exactly once.
export const JOBS_READINESS_TABLES=['jobs_readiness_nonces'] as const;
export const JOBS_READINESS_FUNCTIONS=['flow_jobs_readiness_nonce_claim(text)'] as const;
export const REPLAY_MODES=['issuer','both','local'] as const;
export type ReplayMode=typeof REPLAY_MODES[number];
export type NonceClaim=(nonce:string)=>Promise<boolean>;
type ReplayDb={query(text:string,values?:unknown[]):Promise<{rows:unknown[]}>};

/** Unset or empty keeps today's behaviour. Anything unrecognised is refused. */
export function replayMode(value:string|undefined):ReplayMode{
 if(value===undefined||value==='')return 'issuer';
 if(!(REPLAY_MODES as readonly string[]).includes(value))throw Error('invalid_replay_mode');
 return value as ReplayMode;
}

/**
 * True only when this call recorded the nonce. A duplicate is false; a database
 * error, an unexpected answer or no answer within the deadline rejects, so the
 * caller fails closed. There is no retry and no fallback.
 */
export function nonceClaim(db:ReplayDb,timeoutMs=3000):NonceClaim{
 return async nonce=>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
   const result=await Promise.race([
    db.query('SELECT public.flow_jobs_readiness_nonce_claim($1) AS result',[nonce]),
    new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(Error('replay_claim_timeout')),timeoutMs);}),
   ]);
   if(result.rows.length!==1)throw Error('invalid_result');
   const value=(result.rows[0] as {result?:unknown}).result;
   if(typeof value!=='boolean')throw Error('invalid_result');
   return value;
  }finally{if(timer)clearTimeout(timer);}
 };
}
