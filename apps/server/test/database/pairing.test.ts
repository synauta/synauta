// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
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
import { createApp } from '../../src/app.js';
import { startSetup, claimSetup, pollSetup } from '../../../../packages/acp/dist/setup.js';
import { loadAcpConfig } from '../../../../packages/acp/dist/config.js';
import { chatCapabilities } from './fixtures.js';

const url=process.env.TEST_DATABASE_URL;
if(!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname))throw new Error('Dedicated TEST_DATABASE_URL required');
const pool=new pg.Pool({connectionString:url,max:12});
let store:RoomStore, runners:RunnerStore, pairings:PairingStore;
const ownerToken='b'.repeat(64), origin='http://localhost';
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
const auth=(token:string)=>new Request(origin,{headers:{authorization:'Bearer '+token}});
beforeAll(async()=>{await applyMigrations(pool);});
beforeEach(async()=>{const row=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES('Pairing test',$1) RETURNING id",[randomUUID()])).rows[0]!;store=new RoomStore(pool,row.id);runners=new RunnerStore(store);pairings=new PairingStore(runners);});
afterAll(async()=>{await pool.end();});
async function proposal() {
  const created=await pairings.create(null), token=randomBytes(32).toString('hex');
  const input={code:created.code,credentialHash:digest(token),deviceName:'Test computer',agents:[{localId:randomUUID(),name:'Existing agent',kind:'custom' as const}]};
  return {created,token,input};
}
it('claims immutably and registers exactly once under concurrent approvals and retries',async()=>{
  const {created,token,input}=await proposal();
  const claims=await Promise.all([pairings.claim(input),pairings.claim(input)]);expect(claims[0]).toEqual(claims[1]);
  await expect(pairings.claim({...input,deviceName:'Changed'})).rejects.toMatchObject({code:'pairing_already_claimed'});
  await expect(pairings.approve(created.id,'0000-0000-0000-0000')).rejects.toMatchObject({code:'fingerprint_mismatch'});
  const values=await Promise.all(Array.from({length:4},()=>pairings.approve(created.id,claims[0]!.fingerprint)));
  expect(new Set(values.map(v=>v.runnerId)).size).toBe(1);expect(await runners.list()).toHaveLength(1);expect(await store.listModels()).toHaveLength(1);
  const polled=await pairings.poll(created.id,auth(token));expect(polled.status).toBe('approved');expect(polled.registrations[0]?.localId).toBe(input.agents[0]!.localId);
  expect(await runners.authenticate(auth(token))).toBe(values[0]!.runnerId);
  await expect(pairings.poll(created.id,auth('c'.repeat(64)))).rejects.toMatchObject({code:'unauthorized'});
  expect(JSON.stringify(await pairings.get(created.id))).not.toContain(token);
  const second=await pairings.create(null);await expect(pairings.claim({...input,code:second.code})).rejects.toMatchObject({code:'credential_already_used'});
});
it('fences concurrent claimants, rejects expiry and rejection, and serializes reject/approve',async()=>{
  const {created,input}=await proposal();
  const race=await Promise.allSettled([pairings.claim(input),pairings.claim({...input,credentialHash:digest('different')})]);
  expect(race.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  const pending=await pairings.get(created.id);
  await pairings.reject(created.id);await pairings.reject(created.id);
  await expect(pairings.approve(created.id,pending.fingerprint!)).rejects.toMatchObject({code:'pairing_not_pending'});
  const exp=await proposal();const claimed=await pairings.claim(exp.input);
  await pool.query("UPDATE agent_pairings SET expires_at=now()-interval '1 second' WHERE id=$1",[exp.created.id]);
  expect((await pairings.poll(exp.created.id,auth(exp.token))).status).toBe('expired');
  await expect(pairings.approve(exp.created.id,claimed.fingerprint)).rejects.toMatchObject({code:'pairing_not_pending'});
  await expect(pairings.claim(exp.input)).rejects.toMatchObject({code:'pairing_expired'});
  const last=await proposal();const c=await pairings.claim(last.input);
  await Promise.allSettled([pairings.approve(last.created.id,c.fingerprint),pairings.reject(last.created.id)]);
  const state=await pairings.get(last.created.id);expect(['approved','rejected']).toContain(state.status);
  expect((await runners.list()).length).toBe(state.status==='approved'?1:0);
});
it('retains approval recovery for 24 hours and refuses revoked or rotated connections',async()=>{
  const p=await proposal();const c=await pairings.claim(p.input);const approved=await pairings.approve(p.created.id,c.fingerprint);
  await pool.query("UPDATE agent_pairings SET expires_at=now()-interval '1 hour' WHERE id=$1",[p.created.id]);
  expect((await pairings.poll(p.created.id,auth(p.token))).status).toBe('approved');
  await runners.rotate(approved.runnerId!);expect((await pairings.poll(p.created.id,auth(p.token))).status).toBe('disconnected');
  await runners.revoke(approved.runnerId!);expect((await pairings.get(p.created.id)).status).toBe('disconnected');
  await pool.query("UPDATE agent_pairings SET expires_at=now()-interval '25 hours' WHERE id=$1",[p.created.id]);
  await expect(pairings.poll(p.created.id,auth(p.token))).rejects.toMatchObject({code:'unauthorized'});
});
it('isolates owner pairings and limits pending allocations',async()=>{
  const p=await proposal();const other=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES('Other pairing test',$1) RETURNING id",[randomUUID()])).rows[0]!;
  const isolated=new PairingStore(new RunnerStore(new RoomStore(pool,other.id)));
  await expect(isolated.get(p.created.id)).rejects.toMatchObject({code:'pairing_not_found'});
  await expect(isolated.claim(p.input)).rejects.toMatchObject({code:'pairing_not_found'});
  const room=await store.createRoom({title:'Owned'});await expect(isolated.create(room.id)).rejects.toMatchObject({code:'room_not_found'});
  const allocations=await Promise.allSettled(Array.from({length:22},()=>pairings.create(null)));
  expect(allocations.filter(r=>r.status==='fulfilled')).toHaveLength(19);
});
it('requires owner auth and CSRF for approval; machine exceptions are exact and rate limited',async()=>{
  const app=createApp({ownerToken,ready:async()=>{},store,publicOrigin:origin});
  const p=await proposal();const c=await pairings.claim(p.input);
  const post=(path:string,body:object,headers:Record<string,string>={})=>app.request(path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
  expect((await post('/v1/agent-pairings',{},{})).status).toBe(401);
  expect((await post(`/v1/agent-pairings/${p.created.id}/approve`,{fingerprint:c.fingerprint},{authorization:'Bearer '+p.token})).status).toBe(401);
  const login=await post('/auth/login',{token:ownerToken},{origin});const csrf=(await login.json()).csrf as string;const cookie=login.headers.get('set-cookie')!.split(';')[0]!;
  expect((await post(`/v1/agent-pairings/${p.created.id}/approve`,{fingerprint:c.fingerprint},{origin,cookie})).status).toBe(403);
  expect((await post(`/v1/agent-pairings/${p.created.id}/approve`,{fingerprint:c.fingerprint},{origin,cookie,'x-synauta-csrf':csrf})).status).toBe(200);
  expect((await app.request('/v1/agent-pairings/claim')).status).toBe(401);
  expect((await post('/v1/agent-pairings/claim/extra',p.input)).status).toBe(401);
  expect((await post('/v1/agent-pairings/claim',p.input,{origin:'https://other.example'})).status).toBe(403);
  expect((await post('/v1/agent-pairings/claim',{...p.input,command:'untrusted'})).status).toBe(400);
  const responses=[];for(let n=0;n<31;n++)responses.push((await post('/v1/agent-pairings/claim',p.input)).status);
  expect(responses.at(-1)).toBe(429);
});
it.each(['custom','hermes'] as const)('recovers lost responses and connects a paired %s agent with private local settings',async kind=>{
  const root=await mkdtemp(join(tmpdir(),'synauta-pairing-'));
  try {
    const app=createApp({ownerToken,ready:async()=>{},store,publicOrigin:origin});
    let loseClaim=true;
    const fetcher:typeof fetch=async(input,init)=>{const result=await app.request(String(input),init);if(String(input).endsWith('/claim')&&loseClaim){loseClaim=false;throw new Error('Synthetic lost response');}return result;};
    const p=await pairings.create(null), localId=randomUUID();
    const directory=await startSetup(origin,p.code,'Existing computer',[{name:'Existing agent',kind,config:{instanceId:localId,command:process.execPath,args:[],cwd:root}}],root);
    await expect(claimSetup(directory,fetcher)).rejects.toThrow('Resume');
    // The browser can approve even when the terminal lost the initial response.
    const waiting=await pairings.get(p.id);await pairings.approve(p.id,waiting.fingerprint!);
    await pool.query("UPDATE agent_pairings SET expires_at=now()-interval '1 hour' WHERE id=$1",[p.id]);
    const claim=await claimSetup(directory,fetcher);expect(claim.id).toBe(p.id);
    const approved=await pairings.approve(p.id,claim.fingerprint);
    expect(approved.registrations[0]!.kind).toBe(kind);
    const first=await pollSetup(directory,fetcher);const again=await pollSetup(directory,fetcher);expect(first.file).toBe(again.file);
    expect((await stat(join(directory,'credential'))).mode & 0o077).toBe(0);
    expect((await stat(first.file!)).mode & 0o077).toBe(0);
    const config=loadAcpConfig(first.file!);expect(config.agents[0]).toMatchObject({command:process.execPath,args:[],cwd:root,instanceId:approved.registrations[0]!.id});
    const token=(await readFile(config.connection.credentialFile,'utf8')).trim();const id=await runners.authenticate(auth(token));
    await runners.register(id,{protocol:'v1',features:['execution-timing'],instances:[{id:config.agents[0]!.instanceId,capabilities:chatCapabilities}],repositoryBindings:[]});
    expect((await store.listModels())[0]!.available).toBe(true);
    const room=await store.createRoom({title:'Paired agent room'});await store.addParticipant(room.id,{modelId:config.agents[0]!.instanceId,handle:'agent',displayName:'Existing agent',position:0});
    await store.postMessage(room.id,'@agent Hello','setup-test');const work=await runners.claim(id,randomUUID());expect(work.work?.instance.id).toBe(config.agents[0]!.instanceId);
  } finally {await rm(root,{recursive:true,force:true});}
});
it('reconnects a disconnected connection, keeping its identity and the agents rooms use',async()=>{
  const created=await pairings.create(null),token=randomBytes(32).toString('hex');
  const agents=[{localId:randomUUID(),name:'m-claude',kind:'claude' as const},{localId:randomUUID(),name:'m-hermes',kind:'hermes' as const}];
  const first=await pairings.claim({code:created.code,credentialHash:digest(token),deviceName:'Studio',agents});
  const approved=await pairings.approve(created.id,first.fingerprint);
  const runnerId=approved.runnerId!;const [claude,hermes]=approved.registrations;
  await store.updateModel(claude!.id,{name:'Reviewer'});await runners.rename(runnerId,'Studio Mac');
  await expect(pairings.create(null,runnerId)).rejects.toMatchObject({code:'connection_not_disconnected'});
  await runners.revoke(runnerId);
  const again=await pairings.create(null,runnerId),next=randomBytes(32).toString('hex');
  const claimed=await pairings.claim({code:again.code,credentialHash:digest(next),deviceName:'Studio',agents:[{localId:randomUUID(),name:'m-claude',kind:'claude'},{localId:randomUUID(),name:'m-codex',kind:'codex'}]});
  expect((await pairings.get(again.id)).replaces).toEqual({id:runnerId,name:'Studio Mac'});
  const result=await pairings.approve(again.id,claimed.fingerprint);
  expect(result.runnerId).toBe(runnerId);expect(result.registrations[0]!.id).toBe(claude!.id);expect(result.registrations[1]!.id).not.toBe(hermes!.id);
  expect(await runners.authenticate(auth(next))).toBe(runnerId);
  await expect(runners.authenticate(auth(token))).rejects.toMatchObject({code:'unauthorized'});
  const listed=await runners.list();expect(listed).toHaveLength(1);expect(listed[0]).toMatchObject({name:'Studio Mac',status:'active'});
  const models=await store.listModels();
  expect(models.find(m=>m.id===claude!.id)).toMatchObject({name:'Reviewer',enabled:true});
  expect(models.find(m=>m.id===hermes!.id)?.enabled).toBe(false);
});
it('renames agents in rooms that use the library name and removes only disconnected connections',async()=>{
  const {created,input}=await proposal();const c=await pairings.claim(input);const approved=await pairings.approve(created.id,c.fingerprint);
  const agent=approved.registrations[0]!;const room=await store.createRoom({title:'Room'});
  await store.addParticipant(room.id,{modelId:agent.id,handle:'agent',displayName:'Existing agent',position:0});
  await store.updateModel(agent.id,{name:'Builder'});
  expect((await pool.query('SELECT display_name FROM room_participants WHERE room_id=$1',[room.id])).rows[0]?.display_name).toBe('Builder');
  await expect(runners.remove(approved.runnerId!)).rejects.toMatchObject({code:'connection_not_disconnected'});
  await runners.revoke(approved.runnerId!);await runners.remove(approved.runnerId!);
  expect(await runners.list()).toHaveLength(0);
  expect((await store.listModels()).find(m=>m.id===agent.id)?.enabled).toBe(false);
  await expect(runners.rename(approved.runnerId!,'x')).rejects.toMatchObject({code:'runner_not_found'});
  await expect(pairings.create(null,approved.runnerId!)).rejects.toMatchObject({code:'connection_not_disconnected'});
});
