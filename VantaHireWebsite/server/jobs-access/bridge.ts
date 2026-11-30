import {createHmac,timingSafeEqual,randomBytes} from 'node:crypto';
import {request,Agent} from 'node:https';
import {readFileSync} from 'node:fs';
import {createSecureContext} from 'node:tls';
import type {Socket} from 'node:net';
export function signature(key:string,path:string,stamp:string,body:string,audience:string,nonce:string){
 if(Buffer.byteLength(key)<32)throw Error('bridge_key_required');
 if(!/^https:\/\/[^/]+$/.test(audience)||!/^[a-f0-9]{48}$/.test(nonce))throw Error('invalid_bridge_target');
 return createHmac('sha256',key).update(['POST',audience,path,stamp,nonce,body].join('\n')).digest('hex');
}
export function authenticate(key:string,path:string,stamp:unknown,body:string,mac:unknown,audience:string,nonce:unknown,now=Date.now()){
 if(typeof stamp!=='string'||!/^\d{13}$/.test(stamp)||Math.abs(now-Number(stamp))>30000||typeof mac!=='string'||!/^[0-9a-f]{64}$/.test(mac))throw Error('invalid_bridge');
 if(typeof nonce!=='string'||!timingSafeEqual(Buffer.from(mac,'hex'),Buffer.from(signature(key,path,stamp,body,audience,nonce),'hex')))throw Error('invalid_bridge');
}
let connection:{root:URL;key:string;agent:Agent}|undefined;
// Initialize once when enabled; certificate rotation requires a service restart.
export function closeIssuerBridge(){connection?.agent.destroy();connection=undefined;}
export function initializeIssuerBridge(){
 if(connection)return connection;
 const base=process.env.JOBS_MCP_BRIDGE_URL,key=process.env.JOBS_MCP_BRIDGE_KEY;
 if(!base||!key||Buffer.byteLength(key)<32)throw Error('issuer_unavailable');
 const root=new URL(base);
 if(root.protocol!=='https:'||root.username||root.password||root.pathname!=='/'||root.search||root.hash)throw Error('invalid_issuer');
 const material=(name:string)=>{
  const file=process.env[`JOBS_MCP_BRIDGE_${name}_FILE`],pem=process.env[`JOBS_MCP_BRIDGE_${name}_PEM`];
  if(Boolean(file)===Boolean(pem))throw Error('bridge_mtls_required');
  const bytes=file?readFileSync(file):Buffer.from(pem!);
  if(bytes.length>65536||!bytes.length)throw Error('bridge_mtls_required');return bytes;
 };
 const tls={cert:material('CERT'),key:material('KEY'),ca:material('CA'),rejectUnauthorized:true};
 createSecureContext(tls); // Caller isolates configuration failures to jobs routes.
 const agent=new Agent({...tls,keepAlive:true,maxSockets:16,maxFreeSockets:8,timeout:10000});
 // Registered after Agent's own free listener; shorten idle lifetime below
 // ingress keepalive. Never retry a potentially committed POST on reset.
 agent.on('free',(socket:Socket)=>socket.setTimeout(500));
 connection={root,key,agent};return connection;
}
export async function issuerCall(path:string,value:unknown){
 const timeout=path==='/internal/approve'?10000:5000;
 const {root,key,agent}=initializeIssuerBridge(),url=new URL(path,root);
 if(url.origin!==root.origin)throw Error('invalid_issuer');
 const body=JSON.stringify(value),stamp=String(Date.now()),nonce=randomBytes(24).toString('hex');if(Buffer.byteLength(body)>8192)throw Error('invalid_request');
 return new Promise<Record<string,unknown>>((resolve,reject)=>{
  const r=request(url,{method:'POST',agent,
   signal:AbortSignal.timeout(timeout),headers:{'content-type':'application/json','content-length':Buffer.byteLength(body),
    'x-jobs-time':stamp,'x-jobs-nonce':nonce,'x-jobs-signature':signature(key,path,stamp,body,root.origin,nonce)}},response=>{
   if(response.statusCode!==200){response.destroy();reject(Error('issuer_unavailable'));return;}
   let size=0;const parts:Buffer[]=[];
   response.on('data',(part:Buffer)=>{size+=part.length;if(size>8192){response.destroy();reject(Error('invalid_response'));}else parts.push(part);});
   response.on('error',()=>reject(Error('issuer_unavailable')));
   response.on('end',()=>{try{resolve(JSON.parse(Buffer.concat(parts).toString('utf8')));}catch{reject(Error('invalid_response'));}});
  });r.on('socket',socket=>socket.setTimeout(timeout));
  r.on('error',()=>reject(Error('issuer_unavailable')));r.end(body);
 });
}
