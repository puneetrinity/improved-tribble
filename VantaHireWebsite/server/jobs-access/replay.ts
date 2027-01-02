// Replay protection for POST /api/internal/jobs-readiness kept in Flow's own
// database. The application role has no access to the table: its only path
// is the SECURITY DEFINER function, which records a nonce exactly once.
export const JOBS_READINESS_TABLES=['jobs_readiness_nonces'] as const;
export const JOBS_READINESS_FUNCTIONS=['flow_jobs_readiness_nonce_claim(text)'] as const;
export const REPLAY_MODES=['issuer','both','local'] as const;
export type ReplayMode=typeof REPLAY_MODES[number];
export type NonceClaim=(nonce:string)=>Promise<boolean>;
type ReplayClient={query(text:string,values?:unknown[]):Promise<{rows:unknown[]}>;release(destroy?:boolean|Error):void};
/** A connection pool. The claim needs one connection for three statements, so the limits below apply to the claim itself. */
export type ReplayPool={connect():Promise<ReplayClient>};
export const CLAIM_LIMITS={acquireMs:1000,statementMs:2000,totalMs:3000} as const;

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
 *
 * Three limits, all enforced rather than hoped for:
 *  - waiting for a connection: `acquireMs`; a connection that arrives later is handed straight back.
 *  - the database's own statement limit, set on the transaction BEFORE the claim runs (one set inside
 *    the function would not apply to the statement that called it): `statementMs`. Waiting on another
 *    transaction's lock is limited to one second by the function itself, which does take effect there.
 *  - everything together, counted from before the connection is asked for: `totalMs`. Time spent
 *    waiting for a connection is taken off what the claim may use. Past it the connection is destroyed, not returned, so nothing of
 *    this claim is left running on a connection someone else will use.
 */
export function nonceClaim(pool:ReplayPool,limits:{acquireMs:number;statementMs:number;totalMs:number}=CLAIM_LIMITS):NonceClaim{
 for(const v of Object.values(limits))if(!Number.isSafeInteger(v)||v<1)throw Error('invalid_claim_limits');
 return async nonce=>{
  // The overall limit starts here, before a connection is even asked for.
  const started=Date.now(),left=()=>limits.totalMs-(Date.now()-started);
  let waiting:ReturnType<typeof setTimeout>|undefined,overall:ReturnType<typeof setTimeout>|undefined;
  // Waiting for a connection may use its own limit or the whole overall limit, whichever is shorter.
  const acquireMs=Math.min(limits.acquireMs,limits.totalMs);
  const refusal=limits.totalMs<=limits.acquireMs?'replay_claim_timeout':'replay_claim_no_connection';
  const asked=pool.connect();
  let client:ReplayClient;
  try{
   client=await Promise.race([asked,new Promise<never>((_r,reject)=>{waiting=setTimeout(()=>reject(Error(refusal)),acquireMs);})]);
  }catch(error){
   // Whatever arrives after we stopped waiting goes straight back to the pool.
   asked.then(late=>late.release(),()=>undefined);
   throw error;
  }finally{if(waiting)clearTimeout(waiting);}
  // The claim gets only what the wait left over.
  const remaining=left();
  if(remaining<1){client.release();throw Error('replay_claim_timeout');}
  let broken=true;
  try{
   const work=(async()=>{
    await client.query(`BEGIN; SET LOCAL statement_timeout=${Math.min(limits.statementMs,remaining)}`);
    const result=await client.query('SELECT public.flow_jobs_readiness_nonce_claim($1) AS result',[nonce]);
    if(result.rows.length!==1)throw Error('invalid_result');
    const value=(result.rows[0] as {result?:unknown}).result;
    if(typeof value!=='boolean')throw Error('invalid_result');
    await client.query('COMMIT');
    return value;
   })();
   // If the deadline wins, the work is abandoned; its eventual rejection must not go unhandled.
   work.catch(()=>undefined);
   const value=await Promise.race([work,new Promise<never>((_r,reject)=>{overall=setTimeout(()=>reject(Error('replay_claim_timeout')),remaining);})]);
   broken=false;
   return value;
  }finally{
   if(overall)clearTimeout(overall);
   // Any failure leaves the transaction state unknown: destroy the connection instead of reusing it.
   client.release(broken);
  }
 };
}
