import {describe,it,expect} from 'vitest';
import {Client} from 'pg';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {mkdtempSync,readdirSync,copyFileSync,readFileSync,writeFileSync} from 'node:fs';
import {runReleaseMigration,type MigrationClient} from '../schema-control/runner';
import {provisionRuntimeRole} from '../schema-control/runtimeRole';
import {assertSchemaReady,FLOW_CRITICAL_POSTCONDITIONS,foundationPrivilegesReady,jobsReadinessPrivilegesReady,SOURCE_CATALOG_SQL} from '../schema-control/readiness';
import {SOURCE_RUNTIME_FUNCTIONS} from './source-repository';
import {FOUNDATION_TABLES,FOUNDATION_FUNCTIONS,FOUNDATION_OWNER_FUNCTIONS} from './contracts';
import {JOBS_READINESS_TABLES,JOBS_READINESS_FUNCTIONS,nonceClaim} from '../jobs-access/replay';

const socket=process.env.CANDIDATE_FOUNDATION_TEST_SOCKET;
const port=Number(process.env.CANDIDATE_FOUNDATION_TEST_PORT);
describe.skipIf(!socket)('foundation actual Flow release and runtime authority',()=>{
 it.each(['fresh','upgrade'] as const)('migrates, provisions, replays and checks the full readiness contract: %s',async(mode)=>{
  if(!socket?.startsWith('/tmp/candidate-s1-') || !Number.isInteger(port) || port<1024 || process.env.NODE_ENV!=='test')
    throw Error('disposable_only');
  const suffix=randomUUID().replaceAll('-','').slice(0,10);
  const owner=`flow_schema_control_test_owner_${suffix}`,runtime=`flow_schema_control_test_runtime_${suffix}`;
  const database=`flow_schema_control_test_${suffix}`,target=`candidate-s1-${suffix}`;
  const admin=new Client({host:socket,port,user:'ews',database:'postgres'});await admin.connect();
  try{
    const state=(await admin.query('SELECT current_database() db,current_user actor,inet_server_addr() host')).rows[0];
    expect(state).toEqual({db:'postgres',actor:'ews',host:null});
    await admin.query(`CREATE ROLE ${owner} LOGIN NOSUPERUSER NOBYPASSRLS CREATEROLE`);
    await admin.query(`CREATE DATABASE ${database} OWNER ${owner} TEMPLATE template0 ENCODING 'UTF8'`);
  } finally {await admin.end();}
  const url=(role:string)=>`postgresql://${role}:synthetic-local-only@localhost:${port}/${database}?host=${encodeURIComponent(socket)}`;
  const connect=async(role:string):Promise<MigrationClient>=>{
    const client=new Client({host:socket,port,user:role,database,connectionTimeoutMillis:2000});await client.connect();
    return {query:(text,params)=>client.query(text,params as any),end:()=>client.end()};
  };
  const migrationsDir=resolve('server/schema-migrations');
  const creds={migrateUrl:url(owner),expectedTargetId:target,environment:'development' as const,allowFreshInitialization:true};
  if(mode==='upgrade'){
    const before=mkdtempSync('/tmp/candidate-s1-flow-before-');
    for(const file of readdirSync(migrationsDir))if(!/^00(2[5-9]|3[0-4])_/.test(file))copyFileSync(resolve(migrationsDir,file),resolve(before,file));
    const lock=JSON.parse(readFileSync(resolve(before,'checksums.lock'),'utf8'));
    for(const v of ['0025','0026','0027','0028','0029','0030','0031','0032','0033','0034'])delete lock.migrations[v];writeFileSync(resolve(before,'checksums.lock'),JSON.stringify(lock));
    const previous=await runReleaseMigration({migrationsDir:before,creds,connect:()=>connect(owner)});
    expect(previous.applied).toHaveLength(25);
  }
  const first=await runReleaseMigration({migrationsDir,creds,connect:()=>connect(owner)});
  expect(first.applied).toHaveLength(mode==='fresh'?35:10);
  {const c=await connect(owner);try{console.log('source catalogue digest',mode,(await c.query(SOURCE_CATALOG_SQL,[owner,[...SOURCE_RUNTIME_FUNCTIONS]])).rows[0].digest);}finally{await c.end();}}
  await provisionRuntimeRole({migrateUrl:url(owner),runtimeUrl:url(runtime),runtimeRole:runtime,
    expectedTargetId:target,connectMigration:()=>connect(owner),connectRuntime:()=>connect(runtime)});
  const replay=await runReleaseMigration({migrationsDir,creds,connect:()=>connect(owner)});
  expect(replay.applied).toEqual([]);
  const reader=await connect(runtime);
  try{
    expect(await assertSchemaReady({pg:reader,migrationsDir,expectedTargetId:target,environment:'development',
      criticalPostconditions:FLOW_CRITICAL_POSTCONDITIONS})).toMatchObject({version:'0034',applied:35});
    expect(await foundationPrivilegesReady(reader,runtime,true)).toBe(true);
    for(const table of FOUNDATION_TABLES){
      await expect(reader.query(`SELECT * FROM public.${table}`)).rejects.toThrow();
    }
    for(const signature of FOUNDATION_FUNCTIONS) expect((await reader.query("SELECT has_function_privilege(current_user,$1,'EXECUTE') ok",[signature])).rows[0].ok).toBe(true);
    for(const signature of FOUNDATION_OWNER_FUNCTIONS) expect((await reader.query("SELECT has_function_privilege(current_user,$1,'EXECUTE') ok",[signature])).rows[0].ok).toBe(false);
    // Jobs-readiness replay store (0034): the runtime role reaches the table
    // only through the claim routine.
    expect(await jobsReadinessPrivilegesReady(reader,runtime,true)).toBe(true);
    for(const signature of JOBS_READINESS_FUNCTIONS) expect((await reader.query("SELECT has_function_privilege(current_user,$1,'EXECUTE') ok",[signature])).rows[0].ok).toBe(true);
    const fresh=()=>randomUUID().replaceAll('-','')+randomUUID().replaceAll('-','').slice(0,16);
    for(const table of JOBS_READINESS_TABLES){
      await expect(reader.query(`SELECT * FROM public.${table}`)).rejects.toMatchObject({code:'42501'});
      await expect(reader.query(`INSERT INTO public.${table}(nonce) VALUES($1)`,[fresh()])).rejects.toMatchObject({code:'42501'});
      await expect(reader.query(`UPDATE public.${table} SET seen_at=now()`)).rejects.toMatchObject({code:'42501'});
      await expect(reader.query(`DELETE FROM public.${table}`)).rejects.toMatchObject({code:'42501'});
      await expect(reader.query(`TRUNCATE public.${table}`)).rejects.toMatchObject({code:'42501'});
    }
    const claim=nonceClaim(reader as never),first=fresh();
    expect(first).toMatch(/^[a-f0-9]{48}$/);
    expect(await claim(first)).toBe(true);
    expect(await claim(first)).toBe(false);
    // Malformed values are refused by the database itself and record nothing.
    for(const bad of ['',first.slice(1),first+'0','A'.repeat(48),'g'.repeat(48),' '+first.slice(1)])
      await expect(reader.query('SELECT public.flow_jobs_readiness_nonce_claim($1) AS result',[bad])).rejects.toMatchObject({code:'22023'});
    await expect(reader.query('SELECT public.flow_jobs_readiness_nonce_claim(NULL) AS result')).rejects.toMatchObject({code:'22023'});
    // The claim is a committed row, not session state: a new connection sees it.
    const second=await connect(runtime);
    try{expect(await nonceClaim(second as never)(first)).toBe(false);}finally{await second.end();}
    // Five connections present one nonce at the same moment: exactly one is accepted.
    const contested=fresh(),racers=await Promise.all([1,2,3,4,5].map(()=>connect(runtime)));
    try{
      const answers=await Promise.all(racers.map(c=>nonceClaim(c as never)(contested)));
      expect(answers.filter(a=>a===true)).toHaveLength(1);expect(answers.filter(a=>a===false)).toHaveLength(4);
    }finally{await Promise.all(racers.map(c=>c.end()));}
    const admin2=await connect(owner);
    try{
      const rows=async()=>(await admin2.query('SELECT nonce FROM public.jobs_readiness_nonces ORDER BY nonce')).rows.map((r:any)=>r.nonce);
      expect(await rows()).toEqual([first,contested].sort());
      // Retention uses the database clock: a nonce older than ten minutes is
      // removed by a later claim; one just inside ten minutes stays.
      const expired=fresh(),recent=fresh();
      await admin2.query("INSERT INTO public.jobs_readiness_nonces(nonce,seen_at) VALUES($1,clock_timestamp()-interval '10 minutes 1 second'),($2,clock_timestamp()-interval '9 minutes')",[expired,recent]);
      expect(await claim(recent)).toBe(false);
      expect(await rows()).toEqual([first,contested,recent].sort());
      // Once removed, the expired value is new again; by then its signature's
      // timestamp is long outside the accepted thirty seconds.
      expect(await claim(expired)).toBe(true);
      expect((await admin2.query("SELECT count(*)::int n FROM public.jobs_readiness_nonces WHERE seen_at>clock_timestamp()-interval '2 minutes' AND seen_at<=clock_timestamp()")).rows[0].n).toBe(3);
      // Cleanup is bounded: one claim removes at most 100 expired rows.
      await admin2.query("INSERT INTO public.jobs_readiness_nonces(nonce,seen_at) SELECT md5(i::text)||substr(md5('x'||i::text),1,16),clock_timestamp()-interval '1 hour' FROM generate_series(1,150) i");
      expect(await claim(fresh())).toBe(true);
      expect((await admin2.query("SELECT count(*)::int n FROM public.jobs_readiness_nonces WHERE seen_at<clock_timestamp()-interval '10 minutes'")).rows[0].n).toBe(50);
      expect(await claim(fresh())).toBe(true);
      expect((await admin2.query("SELECT count(*)::int n FROM public.jobs_readiness_nonces WHERE seen_at<clock_timestamp()-interval '10 minutes'")).rows[0].n).toBe(0);
      await admin2.query('DELETE FROM public.jobs_readiness_nonces');
    }finally{await admin2.end();}
  }finally{await reader.end();}
  console.log('Retained Flow release fixture',database);
 },120000);
});
