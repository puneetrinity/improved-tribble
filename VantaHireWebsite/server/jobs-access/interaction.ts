import {randomBytes} from 'node:crypto';
import type {Express,RequestHandler} from 'express';
import {jobsReadiness,type JobsReadinessDependencies} from './readiness';
import {authenticate,issuerCall,initializeIssuerBridge} from './bridge';
import {replayMode,type NonceClaim} from './replay';

type Account={id:number;authVersion:number;role:string;emailVerified:boolean|null};
const validId=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const escaped=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export function registerJobsInteraction(app:Express,verified:RequestHandler,csrf:RequestHandler,deps:JobsReadinessDependencies,
 enabled:()=>boolean,account:(id:number)=>Promise<Account|undefined>,claimNonce:NonceClaim,call=issuerCall){
 // Fail jobs access closed, not the entire website. Cache failed initialization
 // too: certificate rotation/recovery requires a restart, not repeated disk IO.
 let bridgeReady:boolean|undefined;
 const ready=()=>{
  if(call!==issuerCall)return true;
  if(bridgeReady!==undefined)return bridgeReady;
  try{initializeIssuerBridge();bridgeReady=true;}
  catch{bridgeReady=false;console.error('jobs_bridge_configuration_unavailable');}
  return bridgeReady;
 };
 if(enabled())ready();
 const starts=new Map<string,{until:number;count:number}>();
 const guard:RequestHandler=(_req,res,next)=>{res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');
  if(!enabled()){res.status(404).json({code:'not_found'});return;}
  if(!ready()){res.status(503).json({code:'authority_unavailable'});return;}next();};
 app.post('/api/internal/jobs-readiness',guard,async(req,res)=>{
  let stage='authentication';
  // Durations only, never account data or the nonce. Logged in `finally` so a
  // refused or failed request is timed as well.
  const timing:{authenticate_ms?:number;account_ms?:number}={};const began=Date.now();
  try{
   let nonce:unknown;
   try{
    const key=process.env.JOBS_MCP_BRIDGE_KEY;if(!key)throw Error('disabled');const raw=(req as typeof req & {rawBody?:string}).rawBody;
    const origin=process.env.JOBS_MCP_WEBSITE_URL;nonce=req.headers['x-jobs-nonce'];
    if(!origin||typeof raw!=='string'||Buffer.byteLength(raw)>8192)throw Error('invalid_request');authenticate(key,req.path,req.headers['x-jobs-time'],raw,req.headers['x-jobs-signature'],origin,nonce);
   }finally{timing.authenticate_ms=Date.now()-began;}
   // Read on every request: issuer (default) | both | local. Anything else is refused.
   stage='replay_mode';const mode=replayMode(process.env.JOBS_READINESS_REPLAY_MODE);
   stage='nonce';
   // Each store is asked at most once and must itself say yes. An error or a
   // refusal from one is never replaced by the other's answer.
   const local=async()=>{
    const asked=Date.now();
    try{return (await claimNonce(nonce as string))===true;}
    finally{console.log(JSON.stringify({event:'jobs_readiness_local_replay_timing',local_replay_ms:Date.now()-asked}));}
   };
   const issuer=async()=>{
    const asked=Date.now();
    // Duration only: how long the issuer took to answer the replay check.
    try{return (await call('/internal/readiness-replay',{nonce})).accepted===true;}
    finally{console.log(JSON.stringify({event:'jobs_readiness_replay_timing',replay_ms:Date.now()-asked}));}
   };
   // In `both`, the two are asked together so each records the nonce whatever
   // the other answers; that is what keeps a later switch in either direction safe.
   const answers=await Promise.allSettled(mode==='issuer'?[issuer()]:mode==='local'?[local()]:[local(),issuer()]);
   if(!answers.every(a=>a.status==='fulfilled'&&a.value===true))throw Error('replay');
   stage='actor';
   const a=req.body;if(!a||Object.keys(a).some(k=>!['userId','authVersion','subject'].includes(k))||!Number.isSafeInteger(a.userId)||a.userId<1||!Number.isSafeInteger(a.authVersion))throw Error('invalid_actor');
   stage='account';const looked=Date.now();let u;
   try{u=await account(a.userId);}finally{timing.account_ms=Date.now()-looked;}
   if(!u||u.role!=='candidate'||u.emailVerified!==true||u.authVersion!==a.authVersion)throw Error('account_restricted');
   // Issuer actors also carry subject. It is not a profile authority input:
   // derive the current subject through the strict owner repository instead.
   stage='profile';res.json(await jobsReadiness({userId:a.userId,authVersion:a.authVersion},deps));
  }catch{
   console.error(JSON.stringify({event:'jobs_readiness_failed',stage}));
   res.status(503).json({code:'authority_unavailable'});
  }finally{
   console.log(JSON.stringify({event:'jobs_readiness_request_timing',...timing}));
  }
 });
 app.get('/api/candidate/jobs-connect/start',guard,async(req,res)=>{
  try{
   const now=Date.now(),ip=req.ip;
   for(const [key,value] of starts)if(value.until<=now)starts.delete(key);
   if(!ip||ip.length>64||(!starts.has(ip)&&starts.size>=10000)||((starts.get(ip)?.count??0)>=30)){
    res.setHeader('Retry-After','60');res.status(429).send('Too many connection attempts. Try again in a minute.');return;
   }
   const rate=starts.get(ip)??{until:now+60000,count:0};rate.count++;starts.set(ip,rate);
   const uid=req.query.interaction;if(!validId(uid)||Object.keys(req.query).length!==1)throw Error('invalid_request');
   const info=await call('/internal/describe',{interaction:uid});if(typeof info.client_name!=='string'||info.client_name.length>200)throw Error('invalid_client');
   const nonce=randomBytes(24).toString('base64url');
   res.setHeader('Content-Security-Policy',`default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; style-src 'unsafe-inline'; img-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`);
   const client=escaped(info.client_name);
   res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect your assistant · ealana spark</title>
<style>
@font-face{font-family:'DM Sans';src:url('/fonts/dm-sans-latin.woff2') format('woff2');font-weight:100 900;font-display:swap}
@font-face{font-family:'Outfit';src:url('/fonts/outfit-latin.woff2') format('woff2');font-weight:100 900;font-display:swap}
@font-face{font-family:'Henny Penny';src:url('/fonts/henny-penny-latin.woff2') format('woff2');font-display:swap}
*{box-sizing:border-box}body{margin:0;background:#fff;color:#09090b;font:16px/1.6 'DM Sans',system-ui,sans-serif}
header{display:flex;align-items:center;padding:12px 16px;border-bottom:1px solid #e4e4e7;background:#fff}header img{height:32px;width:auto;display:block}
.pill{margin-left:10px;border-radius:6px;background:#F25C2E;color:#fff;font:400 17px/1.25 'Henny Penny',cursive;padding:2px 10px 4px}
.wrap{background:#fafafa;min-height:calc(100vh - 57px);padding:24px 16px 48px}
main{max-width:40rem;margin:0 auto;background:#fff;border:1px solid #e4e4e7;border-radius:16px;overflow:hidden}
.top{padding:28px 24px 22px;border-bottom:1px solid #e4e4e7}h1{font:600 clamp(1.4rem,5vw,1.6rem)/1.25 'Outfit',sans-serif;margin:0 0 8px;overflow-wrap:anywhere}.lede{color:#52525b;margin:0}
.body{padding:22px 24px;background:#fafafa}.eyebrow{font-size:12px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:#52525b;margin:0 0 10px;overflow-wrap:anywhere}
.group{list-style:none;margin:0 0 22px;padding:0;background:#fff;border:1px solid #e4e4e7;border-radius:12px}.group li{display:flex;gap:14px;padding:14px 16px}.group li+li{border-top:1px solid #e4e4e7}
.tile{flex:none;width:36px;height:36px;border-radius:8px;background:#FEF0EA;color:#C2410C;display:grid;place-items:center}.tile.no{background:#f4f4f5;color:#52525b}
.tile svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.group strong{display:block;font:500 16px/1.4 'Outfit',sans-serif}.group span{color:#52525b;font-size:14.5px;line-height:1.55}.note{color:#52525b;font-size:14.5px;margin:0}
.foot{padding:20px 24px 24px;border-top:1px solid #e4e4e7}#status{margin:0 0 14px;padding:12px 14px;border-radius:10px;background:#f4f4f5;font-size:15px;overflow-wrap:anywhere}#status.ok{background:#FEF0EA;color:#7c2d12}
.links{font-size:14.5px;color:#52525b;margin:0 0 16px}a{color:#09090b;text-underline-offset:3px}
.actions{display:flex;flex-wrap:wrap;gap:10px;justify-content:flex-end}
button{font:500 15px/1 'DM Sans',system-ui,sans-serif;min-height:44px;padding:0 18px;border-radius:8px;border:1px solid #d4d4d8;background:#fff;color:#09090b;cursor:pointer;transition:background-color .2s,opacity .2s}
button:hover{background:#f4f4f5}#approve{background:#14003D;border-color:#14003D;color:#f8fafc}#approve:hover{background:#24105a}button:disabled{opacity:.5;cursor:not-allowed}
a:focus-visible,button:focus-visible{outline:3px solid #F25C2E;outline-offset:3px}
@media(min-width:768px){header{padding:12px 32px}.wrap{padding:40px 32px 64px}.top{padding:36px 32px 26px}.body{padding:26px 32px}.foot{padding:22px 32px 28px}}
@media(max-width:420px){.actions button{flex:1 1 100%}}@media(prefers-reduced-motion:reduce){button{transition:none}}
</style>
<header><img src="/ealana-logo.svg" alt="ealana" width="83" height="32"><span class="pill">spark</span></header>
<div class="wrap"><main>
<div class="top"><h1>Connect ${client} to your ealana jobs</h1><p class="lede">${client} is asking to search ealana jobs for you. It gets read-only access to public job listings, nothing else. It's free.</p></div>
<div class="body">
<p class="eyebrow">What ${client} can do</p>
<ul class="group">
<li><div class="tile" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg></div><div><strong>Search jobs</strong><span>Find open jobs on ealana by role, skills and location when you ask.</span></div></li>
<li><div class="tile" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/></svg></div><div><strong>Read job details</strong><span>Open a job's full description and the link to apply.</span></div></li>
</ul>
<p class="eyebrow">What it can't do</p>
<ul class="group">
<li><div class="tile no" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0M3 3l18 18"/></svg></div><div><strong>See your profile or résumé</strong><span>Your spark profile, preferences and résumé are not shared.</span></div></li>
<li><div class="tile no" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m22 2-7 20-4-9-9-4z"/><path d="M3 3l18 18"/></svg></div><div><strong>Apply or contact anyone for you</strong><span>You stay in control. Applying still happens on the employer's page.</span></div></li>
</ul>
<p class="note">Your searches and the jobs returned go to your assistant's provider under its own privacy policy. You can disconnect at any time from <strong>Find jobs</strong> in spark; that doesn't delete the assistant's conversation history.</p>
</div>
<div class="foot">
<p id="status" role="status" aria-live="polite">Check your account before connecting.</p>
<p class="links"><a href="/candidate-auth#signin" target="_blank" rel="noopener">Sign in or create an account</a> · <a href="/candidate-setup" target="_blank" rel="noopener">Finish onboarding</a>. Come back to this tab afterwards.</p>
<div class="actions"><button id="check">Check account</button><button id="approve" disabled>Allow read-only jobs access</button></div>
</div>
<script nonce="${nonce}">
const uid=${JSON.stringify(uid)};const status=document.getElementById('status'),approve=document.getElementById('approve');
async function post(action){const c=await fetch('/api/csrf-token',{cache:'no-store'});if(!c.ok)throw Error();const {token}=await c.json();const r=await fetch('/api/candidate/jobs-connect/'+action,{method:'POST',headers:{'Content-Type':'application/json','x-csrf-token':token},body:JSON.stringify({interaction:uid})});if(!r.ok)throw Error();return r.json();}
document.getElementById('check').onclick=async()=>{approve.disabled=true;try{const r=await post('context');status.className=r.eligible?'ok':'';status.textContent='Signed in as '+r.account+'. '+(r.eligible?'Ready to connect.':'Complete onboarding, then check again.');approve.disabled=!r.eligible;}catch{status.className='';status.textContent='Sign in, finish onboarding and check again. If this request expired, restart from your assistant.';}};
approve.onclick=async()=>{approve.disabled=true;status.className='';status.textContent='Connecting…';try{const r=await post('approve');window.location.assign(r.resume);}catch{status.textContent='Connection could not complete. Restart from your assistant.';}};
</script></main></div></html>`);
  }catch{res.status(400).send('Connection unavailable or expired. Restart from your assistant.');}
 });
 for(const action of ['context','approve','connections','disconnect'] as const){
  app.post('/api/candidate/jobs-connect/'+action,guard,verified,csrf,async(req,res)=>{
   try{
    const actor={userId:req.user!.id,authVersion:req.user!.authVersion};const b=req.body;
    const expected=action==='connections'?[]:[action==='disconnect'?'grant_id':'interaction'];
    if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).length!==expected.length||expected.some(k=>!validId(b[k])))throw Error('invalid_request');
    const ready=(action==='context'||action==='approve')?await jobsReadiness(actor,deps):null;
    if(action==='approve'&&!ready?.eligible){res.status(409).json({code:'onboarding_required'});return;}
    const value=await call('/internal/'+action,{...b,actor});
    if(action==='context'){res.json({...value,eligible:ready!.eligible,account:req.user!.username});return;}
    if(action==='approve'){
     const base=process.env.JOBS_MCP_ISSUER_URL;if(!base||typeof value.resume!=='string')throw Error('invalid_response');
     const u=new URL(value.resume),root=new URL(base);if(u.origin!==root.origin||u.protocol!=='https:'||u.pathname!=='/jobs/finish/'+b.interaction||u.search||u.hash||u.username||u.password)throw Error('invalid_response');
    }
    res.json(value);
   }catch{res.status(503).json({code:'connection_unavailable'});}
  });
 }
}
