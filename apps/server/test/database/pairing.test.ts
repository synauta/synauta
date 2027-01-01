// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import {testSoftware} from './software.js';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { RoomStore } from '../../src/store.js';
import { RunnerStore } from '../../src/runner-store.js';
import { PairingStore } from '../../src/pairing-store.js';
import { applyMigrations } from '../../src/database.js';
import { createDeviceRequest, pollDeviceRequest, DEVICE_REQUEST_LIMIT } from '../../src/device-requests.js';
import { DeviceRequestCreate } from '@synauta/contracts';
import { startSetup, claimSetup, pollSetup, loadSetup } from '../../../../packages/acp/dist/setup.js';
import { loadAcpConfig } from '../../../../packages/acp/dist/config.js';
import { chatCapabilities } from './fixtures.js';

const url=process.env.TEST_DATABASE_URL;
if(!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname))throw new Error('Dedicated TEST_DATABASE_URL required');
const pool=new pg.Pool({connectionString:url,max:12});
let store:RoomStore, runners:RunnerStore, pairings:PairingStore;
const origin='http://localhost';
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
const auth=(token:string)=>new Request(origin,{headers:{authorization:'Bearer '+token}});
beforeAll(async()=>{await applyMigrations(pool);});
beforeEach(async()=>{const row=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES('Pairing test',$1) RETURNING id",[randomUUID()])).rows[0]!;store=new RoomStore(pool,row.id);runners=new RunnerStore(store);pairings=new PairingStore(runners);});
afterAll(async()=>{await pool.end();});
// A computer runs `synauta connect URL`: it asks with the hash of the credential it generated.
async function ask(extra:{deviceName?:string;agents?:{localId:string;name:string;kind:'custom'|'claude'|'codex'|'hermes'|'grok'}[];previousAgent?:string|null}={}) {
  const token=randomBytes(32).toString('hex');
  const input=DeviceRequestCreate.parse({credentialHash:digest(token),deviceName:'Test computer',agents:[{localId:randomUUID(),name:'Existing agent',kind:'custom'}],...extra});
  const created=await createDeviceRequest(pool,input);
  return {created,token,input};
}
async function approve(id:string, fingerprint:string, reconnects:string|null=null) {
  const current=await pairings.getDevice(id);
  const opened=current.status==='waiting'?await pairings.openDevice(id,false):current;
  return pairings.approveDevice(id,fingerprint,reconnects,opened.approvalExpiresAt ?? undefined);
}
it('creates an expiring request bound to the computer credential, without the credential (1a, 6a, 6b)',async()=>{
  const {created,token,input}=await ask();
  expect(Date.parse(created.expiresAt)-Date.now()).toBeGreaterThan(23*3600000); expect((await pairings.getDevice(created.id)).approvalExpiresAt).toBeNull();
  expect(created.fingerprint).toBe(input.credentialHash.slice(0,16).toUpperCase().match(/.{4}/g)!.join('-'));
  expect(JSON.stringify((await pool.query('SELECT * FROM device_requests WHERE id=$1',[created.id])).rows)).not.toContain(token);
  expect(JSON.stringify(await pairings.getDevice(created.id))).not.toContain(token);
  expect(await pollDeviceRequest(pool,created.id,token)).toEqual({status:'waiting',runnerId:null,registrations:[]});
  // Another computer, or the hash instead of the credential, gets nothing.
  await expect(pollDeviceRequest(pool,created.id,'c'.repeat(64))).rejects.toMatchObject({code:'unauthorized'});
  await expect(pollDeviceRequest(pool,created.id,input.credentialHash)).rejects.toMatchObject({code:'unauthorized'});
  // The same computer asking again (a lost reply) gets the same request; the same credential cannot ask for anything else.
  expect((await createDeviceRequest(pool,input)).id).toBe(created.id);
  await expect(createDeviceRequest(pool,{...input,deviceName:'Another computer'})).rejects.toMatchObject({code:'credential_already_used'});
  await expect(createDeviceRequest(pool,{...input,previousAgent:randomUUID()})).rejects.toMatchObject({code:'credential_already_used'});
  const approved=await approve(created.id,created.fingerprint);
  const polled=await pollDeviceRequest(pool,created.id,token);
  expect(polled).toMatchObject({status:'approved',runnerId:approved.pairingId?expect.any(String):null});
  expect(JSON.stringify(polled)).not.toContain(token);
  expect(JSON.stringify((await pool.query('SELECT * FROM agent_pairings WHERE id=$1',[created.id])).rows)).not.toContain(token);
  expect(await runners.authenticate(auth(token))).toBe(polled.runnerId);
  expect(JSON.stringify(await runners.list())).not.toContain(token);
  // A connected credential cannot start another request.
  await expect(createDeviceRequest(pool,{...input,deviceName:'Copy'})).rejects.toMatchObject({code:'credential_already_used'});
});
it('admits new computers at capacity while keeping active polls, approvals and retries (1b)',async()=>{
  const active=await ask(), opened=await ask();
  await pool.query("UPDATE device_requests SET created_at=now()-interval '2 hours' WHERE id IN ($1,$2)",[active.created.id,opened.created.id]);
  await pollDeviceRequest(pool,active.created.id,active.token);
  await pairings.openDevice(opened.created.id,false);
  const count=async()=>Number((await pool.query("SELECT count(*) FROM device_requests WHERE runner_id IS NULL AND status='waiting' AND expires_at>now()")).rows[0].count);
  await pool.query(`INSERT INTO device_requests(credential_hash,device_name,agents,expires_at)
    SELECT md5(random()::text)||md5(random()::text),'Flood',$1::jsonb,now()+interval '24 hours'
    FROM generate_series(1,$2)`,[JSON.stringify(active.input.agents),DEVICE_REQUEST_LIMIT-await count()]);
  try {
    expect(await createDeviceRequest(pool,active.input)).toEqual(active.created);
    const arrivals=await Promise.all([ask(),ask()]);
    expect(await count()).toBe(DEVICE_REQUEST_LIMIT);
    for(const {created} of [active,opened,...arrivals])
      expect((await pairings.getDevice(created.id)).status).toBe('waiting');
    await pairings.openDevice(active.created.id,false);
  } finally {
    await pool.query("DELETE FROM device_requests WHERE device_name='Flood'");
  }
});
it('replaces abandoned add-agent requests and keeps all five when actively polled',async()=>{
  const computer=await ask();
  await approve(computer.created.id,computer.created.fingerprint);
  const {runnerId}=await pollDeviceRequest(pool,computer.created.id,computer.token);
  const add=()=>pairings.requestAgents(runnerId!,[{localId:randomUUID(),name:'Extra',kind:'custom'}]);
  const abandoned=await Promise.all(Array.from({length:5},add));
  const active=await add();
  await pairings.pollAgents(runnerId!,active.id);
  const arrivals=[];
  for(let i=0;i<4;i++){
    const request=await add();
    await pairings.pollAgents(runnerId!,request.id);
    arrivals.push(request);
  }
  const stored=async()=>Number((await pool.query('SELECT count(*) FROM device_requests WHERE runner_id=$1',[runnerId])).rows[0].count);
  expect(await stored()).toBe(5);
  for(const request of abandoned)
    await expect(pairings.getDevice(request.id)).rejects.toMatchObject({code:'device_request_not_found'});
  await expect(add()).rejects.toMatchObject({code:'rate_limited',status:429});
  await pool.query("UPDATE device_requests SET last_polled_at=now()-interval '2 minutes' WHERE id=$1",[arrivals[0]!.id]);
  await add();
  expect(await stored()).toBe(5);
  expect((await pairings.openDevice(active.id,false)).status).toBe('waiting');
});
it('registers exactly once under concurrent and repeated approvals, bound to the fingerprint (4a, 4c)',async()=>{
  const {created,token,input}=await ask();
  await expect(approve(created.id,'0000-0000-0000-0000')).rejects.toMatchObject({code:'fingerprint_mismatch'});
  const values=await Promise.all(Array.from({length:4},()=>approve(created.id,created.fingerprint)));
  expect(values.every(v=>v.status==='approved')).toBe(true);
  expect(await runners.list()).toHaveLength(1);expect(await store.listModels()).toHaveLength(1);
  const first=await pollDeviceRequest(pool,created.id,token),again=await pollDeviceRequest(pool,created.id,token);
  expect(again).toEqual(first);expect(first.registrations[0]?.localId).toBe(input.agents[0]!.localId);
  await expect(pairings.rejectDevice(created.id)).rejects.toMatchObject({code:'pairing_already_approved'});
});
it('rejects expired and denied requests and serializes deny against approve (1c, 2b, 4d)',async()=>{
  const expired=await ask();
  await pool.query("UPDATE device_requests SET expires_at=now()-interval '1 second' WHERE id=$1",[expired.created.id]);
  expect((await pollDeviceRequest(pool,expired.created.id,expired.token)).status).toBe('expired');
  expect((await pairings.getDevice(expired.created.id)).status).toBe('expired');
  await expect(approve(expired.created.id,expired.created.fingerprint)).rejects.toMatchObject({code:'device_request_not_pending'});
  const denied=await ask();
  expect((await pairings.rejectDevice(denied.created.id)).status).toBe('rejected');
  expect((await pollDeviceRequest(pool,denied.created.id,denied.token)).status).toBe('rejected');
  await expect(approve(denied.created.id,denied.created.fingerprint)).rejects.toMatchObject({code:'device_request_not_pending'});
  const raced=await ask();
  await Promise.allSettled([approve(raced.created.id,raced.created.fingerprint),pairings.rejectDevice(raced.created.id)]);
  const state=await pairings.getDevice(raced.created.id);expect(['approved','rejected']).toContain(state.status);
  expect((await runners.list()).length).toBe(state.status==='approved'?1:0);
});
it('recovers an approval for 24 hours and never reactivates a disconnected or rotated connection (4d, 4e)',async()=>{
  const p=await ask();await approve(p.created.id,p.created.fingerprint);
  await pool.query("UPDATE device_requests SET expires_at=now()-interval '1 hour' WHERE id=$1",[p.created.id]);
  const polled=await pollDeviceRequest(pool,p.created.id,p.token);expect(polled.status).toBe('approved');
  await runners.rotate(polled.runnerId!);expect((await pollDeviceRequest(pool,p.created.id,p.token)).status).toBe('disconnected');
  await runners.revoke(polled.runnerId!);expect((await pollDeviceRequest(pool,p.created.id,p.token))).toEqual({status:'disconnected',runnerId:null,registrations:[]});
  expect((await runners.list())[0]!.status).toBe('revoked');
  await pool.query("UPDATE device_requests SET expires_at=now()-interval '25 hours' WHERE id=$1",[p.created.id]);
  await expect(pollDeviceRequest(pool,p.created.id,p.token)).rejects.toMatchObject({code:'unauthorized'});
});
it('isolates an approved request to its owner (4b)',async()=>{
  const p=await ask();
  const other=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES('Other pairing test',$1) RETURNING id",[randomUUID()])).rows[0]!;
  const isolated=new PairingStore(new RunnerStore(new RoomStore(pool,other.id)));
  await approve(p.created.id,p.created.fingerprint);
  await expect(isolated.getDevice(p.created.id)).rejects.toMatchObject({code:'device_request_not_found'});
  await expect(isolated.approveDevice(p.created.id,p.created.fingerprint)).rejects.toMatchObject({code:'device_request_not_found'});
  await expect(isolated.rejectDevice(p.created.id)).rejects.toMatchObject({code:'device_request_not_found'});
});
it.each(['custom','hermes','grok'] as const)('recovers lost responses and connects a %s agent with private local settings (4e, 6c)',async kind=>{
  const root=await mkdtemp(join(tmpdir(),'synauta-pairing-'));
  try {
    // The connector's two calls, answered as the server answers them before any workspace owns the request.
    let loseCreate=true;
    const fetcher:typeof fetch=async(input,init)=>{
      const body=JSON.parse(String(init?.body));
      if(String(input).endsWith('/v1/device-requests')){const result=await createDeviceRequest(pool,DeviceRequestCreate.parse(body));if(loseCreate){loseCreate=false;throw new Error('Synthetic lost response');}return Response.json(result);}
      const token=new Headers(init?.headers).get('authorization')!.slice(7);
      return Response.json(await pollDeviceRequest(pool,body.id,token));
    };
    const localId=randomUUID();
    const directory=await startSetup(origin,'Existing computer',[{name:'Existing agent',kind,config:{instanceId:localId,command:process.execPath,args:[],cwd:root}}],root);
    await expect(claimSetup(directory,fetcher)).rejects.toThrow('Resume');
    // Resuming asks again with the same credential and gets the same request back.
    const claim=await claimSetup(directory,fetcher);
    const {pending}=await loadSetup(directory);
    expect((await pool.query('SELECT count(*)::int AS n FROM device_requests WHERE credential_hash=$1',[pending.claim.credentialHash])).rows[0].n).toBe(1);
    expect((await pollSetup(directory,fetcher)).status).toBe('waiting');
    await approve(claim.id,claim.fingerprint);
    // The terminal stopped while waiting; it resumes after the request's deadline and still finds the approval.
    await pool.query("UPDATE device_requests SET expires_at=now()-interval '1 hour' WHERE id=$1",[claim.id]);
    const first=await pollSetup(directory,fetcher);const again=await pollSetup(directory,fetcher);expect(first.file).toBe(again.file);
    expect((await stat(join(directory,'credential'))).mode & 0o077).toBe(0);
    expect((await stat(first.file!)).mode & 0o077).toBe(0);
    const config=loadAcpConfig(first.file!);expect(config.agents[0]).toMatchObject({command:process.execPath,args:[],cwd:root});
    const token=(await readFile(config.connection.credentialFile,'utf8')).trim();const id=await runners.authenticate(auth(token));
    await runners.register(id,{protocol:'v1', software:testSoftware,features:['execution-timing'],instances:[{id:config.agents[0]!.instanceId,capabilities:chatCapabilities}],repositoryBindings:[]});
    expect((await store.listModels())[0]!.available).toBe(true);
    const room=await store.createRoom({title:'Paired agent room'});await store.addParticipant(room.id,{modelId:config.agents[0]!.instanceId,handle:'agent',displayName:'Existing agent',position:0});
    await store.postMessage(room.id,'@agent Hello','setup-test');const work=await runners.claim(id,randomUUID());expect(work.work?.instance.id).toBe(config.agents[0]!.instanceId);
  } finally {await rm(root,{recursive:true,force:true});}
});
it('reconnects a disconnected computer, keeping its identity and the agents rooms use (3a, 3b, 4b)',async()=>{
  const agents=[{localId:randomUUID(),name:'m-claude',kind:'claude' as const},{localId:randomUUID(),name:'m-hermes',kind:'hermes' as const}];
  const p=await ask({deviceName:'Studio',agents});
  expect((await pairings.getDevice(p.created.id)).reconnectable).toEqual([]);
  await approve(p.created.id,p.created.fingerprint);
  const approved=await pollDeviceRequest(pool,p.created.id,p.token);
  const runnerId=approved.runnerId!;const [claude,hermes]=approved.registrations;
  await store.updateModel(claude!.id,{name:'Reviewer'});await runners.rename(runnerId,'Studio Mac');
  // An active computer cannot be taken over.
  const early=await ask({deviceName:'Studio',previousAgent:claude!.id});
  expect(await pairings.getDevice(early.created.id)).toMatchObject({reconnects:null,reconnectable:[]});
  await expect(approve(early.created.id,early.created.fingerprint,runnerId)).rejects.toMatchObject({code:'connection_not_disconnected'});
  await runners.revoke(runnerId);
  // The computer's hint is resolved in the owner's workspace and preselected; the owner may still choose a new computer.
  const again=await ask({deviceName:'Studio',previousAgent:claude!.id,agents:[{localId:randomUUID(),name:'m-claude',kind:'claude'},{localId:randomUUID(),name:'m-codex',kind:'codex'}]});
  const seen=await pairings.getDevice(again.created.id);
  expect(seen).toMatchObject({reconnects:{id:runnerId,name:'Studio Mac'},reconnectable:[{id:runnerId,name:'Studio Mac'}]});
  const unhinted=await ask({deviceName:'Elsewhere'});
  expect(await pairings.getDevice(unhinted.created.id)).toMatchObject({reconnects:null,reconnectable:[{id:runnerId,name:'Studio Mac'}]});
  // A wrong fingerprint or another owner's computer is refused.
  await expect(approve(again.created.id,'0000-0000-0000-0000',runnerId)).rejects.toMatchObject({code:'fingerprint_mismatch'});
  const other=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES('Other reconnect test',$1) RETURNING id",[randomUUID()])).rows[0]!;
  const foreign=new PairingStore(new RunnerStore(new RoomStore(pool,other.id)));
  await expect(foreign.approveDevice(again.created.id,again.created.fingerprint,runnerId)).rejects.toMatchObject({code:'device_request_not_found'});
  const result=await approve(again.created.id,again.created.fingerprint,runnerId);
  expect(result).toMatchObject({status:'approved',reconnects:{id:runnerId,name:'Studio Mac'}});
  // Approving again (a replay) changes nothing.
  expect(await approve(again.created.id,again.created.fingerprint,null)).toMatchObject({status:'approved',reconnects:{id:runnerId}});
  const polled=await pollDeviceRequest(pool,again.created.id,again.token);
  expect(polled.runnerId).toBe(runnerId);expect(polled.registrations[0]!.id).toBe(claude!.id);expect(polled.registrations[1]!.id).not.toBe(hermes!.id);
  expect(await runners.authenticate(auth(again.token))).toBe(runnerId);
  await expect(runners.authenticate(auth(p.token))).rejects.toMatchObject({code:'unauthorized'});
  expect((await pollDeviceRequest(pool,p.created.id,p.token)).status).toBe('disconnected');
  const listed=await runners.list();expect(listed).toHaveLength(1);expect(listed[0]).toMatchObject({name:'Studio Mac',status:'active'});
  const models=await store.listModels();
  expect(models.find(m=>m.id===claude!.id)).toMatchObject({name:'Reviewer',enabled:true});
  expect(models.find(m=>m.id===hermes!.id)?.enabled).toBe(false);
  // A second request for the same computer, now active again, cannot take it over twice.
  await expect(approve(early.created.id,early.created.fingerprint,runnerId)).rejects.toMatchObject({code:'connection_not_disconnected'});
});
it('a removed computer cannot be reconnected (4b)',async()=>{
  const p=await ask();await approve(p.created.id,p.created.fingerprint);
  const {runnerId}=await pollDeviceRequest(pool,p.created.id,p.token);
  await runners.revoke(runnerId!);await runners.remove(runnerId!);
  const again=await ask();
  expect((await pairings.getDevice(again.created.id)).reconnectable).toEqual([]);
  await expect(approve(again.created.id,again.created.fingerprint,runnerId)).rejects.toMatchObject({code:'connection_not_disconnected'});
});
it('keeps an agent added to the computer later when it reconnects, with its place in rooms (3a)',async()=>{
  const p=await ask({deviceName:'Studio',agents:[{localId:randomUUID(),name:'studio-claude',kind:'claude'}]});
  await approve(p.created.id,p.created.fingerprint);
  const {runnerId,registrations:[claude]}=await pollDeviceRequest(pool,p.created.id,p.token);
  // The connected computer adds Codex; the owner approves it.
  const added=await pairings.requestAgents(runnerId!,[{localId:randomUUID(),name:'studio-codex',kind:'codex'}]);
  await approve(added.id,added.fingerprint);
  const codex=(await pairings.pollAgents(runnerId!,added.id)).registrations[0]!;
  const room=await store.createRoom({title:'Studio room'});
  await store.addParticipant(room.id,{modelId:codex.id,handle:'codex',displayName:'studio-codex',position:0});
  await runners.revoke(runnerId!);
  const again=await ask({deviceName:'Studio',previousAgent:claude!.id,agents:[{localId:randomUUID(),name:'studio-claude',kind:'claude'},{localId:randomUUID(),name:'studio-codex',kind:'codex'}]});
  await approve(again.created.id,again.created.fingerprint,runnerId);
  const polled=await pollDeviceRequest(pool,again.created.id,again.token);
  expect(polled.runnerId).toBe(runnerId);
  expect(polled.registrations.map(r=>r.id)).toEqual([claude!.id,codex.id]);
  const models=await store.listModels();
  expect(models.filter(m=>m.executionTarget==='runner:'+runnerId).map(m=>[m.id,m.enabled]).sort()).toEqual([[claude!.id,true],[codex.id,true]].sort());
  // The room's Codex receives work through the reconnected computer.
  const id=await runners.authenticate(auth(again.token));
  await runners.register(id,{protocol:'v1', software:testSoftware,features:['execution-timing'],instances:polled.registrations.map(r=>({id:r.id,capabilities:chatCapabilities})),repositoryBindings:[]});
  await store.postMessage(room.id,'@codex Hello','reconnect-test');
  expect((await runners.claim(id,randomUUID())).work?.instance.id).toBe(codex.id);
});

it('starts one ten-minute window on open, keeps polling across expiry and fences stale approvals', async () => {
  const {created: {id, fingerprint}, token} = await ask();
  await pool.query("UPDATE device_requests SET created_at=now()-interval '2 hours' WHERE id=$1", [id]);
  expect((await pairings.getDevice(id)).approvalExpiresAt).toBeNull();
  const open = (renew = false) => pairings.openDevice(id, renew);
  const [first, second] = await Promise.all([open(), open()]);
  expect(first.approvalExpiresAt).toEqual(second.approvalExpiresAt);
  expect(Date.parse(first.approvalExpiresAt!) - Date.now()).toBeGreaterThan(590000);
  await pool.query("UPDATE device_requests SET approval_expires_at=now()-interval '1 second' WHERE id=$1", [id]);
  expect(await open()).toMatchObject({status:'expired',fingerprint:''});
  expect((await pollDeviceRequest(pool,id,token)).status).toBe('waiting');
  await expect(pairings.approveDevice(id,fingerprint,null,first.approvalExpiresAt!)).rejects.toMatchObject({code:'device_request_not_pending'});
  const [fresh, duplicate] = await Promise.all([open(true), open(true)]);
  expect(fresh.approvalExpiresAt).toEqual(duplicate.approvalExpiresAt);
  await expect(pairings.approveDevice(id,fingerprint,null,first.approvalExpiresAt!)).rejects.toMatchObject({code:'open_current_approval'});
  await pairings.approveDevice(id,fingerprint,null,fresh.approvalExpiresAt!);
  await expect(open(true)).rejects.toMatchObject({code:'device_request_not_pending'});
});

it('keeps each saved Hermes profile on its room identity after display names change',async()=>{
  const first = await ask({agents:['studio-hermes','studio-hermes-2'].map(name=>({name,kind:'hermes',localId:randomUUID()}))});
  await approve(first.created.id,first.created.fingerprint);
  const {runnerId,registrations} = await pollDeviceRequest(pool,first.created.id,first.token);
  const ids = registrations.map(agent=>agent.id);
  await pool.query("UPDATE participant_templates SET name=CASE WHEN id=$1 THEN 'Writer' ELSE 'Editor' END WHERE id=ANY($2::uuid[])",[ids[0],ids]);
  await runners.revoke(runnerId!);
  const again = await ask({previousAgent:ids[0]!,agents:registrations.map(({name,kind,id})=>({name,kind,localId:id}))});
  await approve(again.created.id,again.created.fingerprint,runnerId);
  expect((await pollDeviceRequest(pool,again.created.id,again.token)).registrations.map(agent=>agent.id)).toEqual(ids);
});
