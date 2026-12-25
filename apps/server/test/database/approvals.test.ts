// SPDX-License-Identifier: AGPL-3.0-only
import { AdvisorStore } from '../../src/advisor-store.js';
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { ActionApprovalRequest, CompletePost, type RemoteWork, type ApprovalRequest } from '@synauta/contracts';
import { chatCapabilities, governanceDocument, saveRevision } from './fixtures.js';
import { RoomStore } from '../../src/store.js';
import { GovernanceStore } from '../../src/governance-store.js';
import { CouncilStore } from '../../src/council-store.js';
import { RunnerStore } from '../../src/runner-store.js';
import { applyMigrations } from '../../src/database.js';
import { createApp } from '../../src/app.js';
const url=process.env.TEST_DATABASE_URL;
if(!url||!/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname))throw new Error('Dedicated TEST_DATABASE_URL required');
const pool=new pg.Pool({connectionString:url,max:12});
let store:RoomStore,runners:RunnerStore,governance:GovernanceStore,council:CouncilStore;

beforeAll(()=>applyMigrations(pool));afterAll(()=>pool.end());
beforeEach(async()=>{
  const owner=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Approval fixture',$1) RETURNING id",[randomUUID()])).rows[0]!;
  store=new RoomStore(pool,owner.id);runners=new RunnerStore(store);council=new CouncilStore(store);
  governance=new GovernanceStore(store);await governance.save(governanceDocument,null);
});
const request=()=>ActionApprovalRequest.parse({requestId:randomUUID(),decision:{statement:'Publish the approved release note',rationale:'Review the exact content before publication.',goal:'next-release',category:'governance',estimatedCostUsd:0,changesGovernance:true,dissent:[]},action:{operation:'publish.note',parameters:{repository:'example/project',title:'Release note',body:'Reviewed example content'}},continuation:'Report the outcome and continue the review.'});
async function setup(){
  const binding=await store.admission.createBinding('Synthetic checkout'),connection=await runners.create('Approval connector');
  const models=await Promise.all(['planner','reviewer'].map(name=>store.createModel({name,executionTarget:`runner:${connection.runner.id}`,providerRef:'external',model:'fixture'})));
  await runners.register(connection.runner.id,{protocol:'v1', software:testSoftware,features:['execution-timing','concurrent-execution','governance-decisions','action-approvals'],instances:models.map(m=>({id:m.id,capabilities:chatCapabilities})),repositoryBindings:[binding],capacity:{mappingRevision:randomUUID(),connector:6,agents:models.map(m=>({id:m.id,maximum:3,verified:3,repositoryBindingIds:[binding.id]}))}});
  const room=await store.createRoom({title:'Approval room',mode:'collaborative',repositoryBindingId:binding.id});
  const agents=[];for(const model of models){const p=await store.addParticipant(room.id,{modelId:model.id,handle:model.name,displayName:model.name,position:agents.length});agents.push({role:model.name,participantId:p.id});}
  const session=await council.start({roomId:room.id,agents},randomUUID());
  const work=(await runners.claim(connection.runner.id,randomUUID())).work!;expect(work).toBeTruthy();
  const finish=(w:RemoteWork,approval?:ApprovalRequest,quiescent=true)=>runners.complete(connection.runner.id,CompletePost.parse({runId:w.lease.runId,fencingToken:w.lease.fencingToken,status:'succeeded',text:approval?'The exact action awaits owner review.':'Review continued.',quiescent,...(approval?{approval}:{})}));
  const claim=async()=> (await runners.claim(connection.runner.id,randomUUID())).work;
  const consume=(w:RemoteWork,id:string,hash:string)=>runners.consumeApproval(connection.runner.id,w.lease.runId,w.lease.fencingToken,id,hash);
  return {connection,models,room,session,work,finish,claim,consume,binding};
}
it('parks without a lease or repository hold, refuses Continue, then requeues once with retained execution and exact consumption',async()=>{
  const f=await setup();await pool.query("UPDATE runs SET started_at=now()-interval '40 seconds' WHERE id=$1",[f.work.lease.runId]);
  const input=request();await f.finish(f.work,input);await f.finish(f.work,input);
  const a=(await store.approvals.list()).items[0]!;expect(a).toMatchObject({status:'pending',requesterName:'planner',taskId:f.session.taskId,category:'governance',estimatedCostUsd:0,changesGovernance:true,dissent:[]});
  const notice = (await store.history(f.room.id)).messages.find(m => m.destination?.kind === 'approval');
  expect(notice?.destination).toEqual({kind:'approval',id:a.id});
  expect((await pool.query('SELECT state,active FROM tasks WHERE id=$1',[a.taskId])).rows[0]).toEqual({state:'awaiting_approval',active:true});
  expect((await pool.query('SELECT lease_expires_at FROM runs WHERE id=$1',[f.work.lease.runId])).rows[0].lease_expires_at).toBeNull();expect(await store.admission.holds()).toHaveLength(0);
  await expect(store.continueChain(f.room.id,(await store.getRun(f.work.lease.runId)).chainId,randomUUID())).rejects.toMatchObject({code:'use_approval_inbox'});
  expect(await f.claim()).toBeNull();await store.approvals.decide(a.id,'approve','Reviewed exact parameters.');
  await Promise.all([store.approvals.resumeResolved(),new RoomStore(pool,store.ownerId).approvals.resumeResolved()]);
  expect((await pool.query('SELECT id FROM task_attempts WHERE task_id=$1',[a.taskId])).rowCount).toBe(2);
  const w=(await f.claim())!;expect(w.task?.approval).toMatchObject({approvalId:a.id,status:'approved',action:input.action,payloadHash:a.payloadHash});
  expect(w.participantId).toBe(f.work.participantId);expect(w.repositoryBindingId).toBe(f.binding.id);expect(await store.admission.holds()).toHaveLength(1);
  expect(Date.parse(w.deadlineAt)-Date.now()).toBeLessThan(1_180_000);
  await expect(f.consume(w,a.id,'b'.repeat(64))).rejects.toMatchObject({code:'approval_payload_mismatch'});
  const attempts=await Promise.allSettled([f.consume(w,a.id,a.payloadHash),f.consume(w,a.id,a.payloadHash)]);expect(attempts.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  expect((await store.approvals.detail(a.id)).consumedAt).not.toBeNull();await f.finish(w);
  const review=(await f.claim())!;expect(review.participantId).not.toBe(w.participantId);expect(review.task?.approval).toBeUndefined();
  await expect(f.consume(review,a.id,a.payloadHash)).rejects.toMatchObject({code:'approval_context_mismatch'});await f.finish(review);
  expect((await pool.query('SELECT state FROM tasks WHERE id=$1',[a.taskId])).rows[0].state).toBe('reply_received');
});
it('releases capacity for unrelated work and reacquires repository exclusion before an approved continuation',async()=>{
  const f=await setup();await f.finish(f.work,request());const a=(await store.approvals.list()).items[0]!;
  const other=await store.createRoom({title:'Another room',repositoryBindingId:f.binding.id});await store.addParticipant(other.id,{modelId:f.models[0]!.id,handle:'planner',displayName:'Planner',position:0});await store.postMessage(other.id,'@planner Separate work',randomUUID());
  const independent=(await f.claim())!;expect(independent.roomId).toBe(other.id);
  await store.approvals.decide(a.id,'approve','');await store.approvals.resumeResolved();expect(await f.claim()).toBeNull();
  expect((await store.listRuns(f.room.id)).some(r=>r.errorCode==='waiting_for_repository')).toBe(true);
  await f.finish(independent);expect((await f.claim())?.task?.approval?.approvalId).toBe(a.id);
});
it('keeps a last-turn parked task bound to its original repository and connector mapping',async()=>{
  const f=await setup();await f.finish(f.work);const last=(await f.claim())!;await f.finish(last,request());
  expect((await pool.query("SELECT id FROM runs WHERE room_id=$1 AND status IN ('queued','running')",[f.room.id])).rowCount).toBe(0);expect(await store.admission.holds()).toHaveLength(0);
  await expect(store.updateRoom(f.room.id,{repositoryBindingId:null})).rejects.toMatchObject({code:'room_busy'});
  await expect(runners.register(f.connection.runner.id,{protocol:'v1', software:testSoftware,features:['execution-timing','concurrent-execution','governance-decisions','action-approvals'],instances:f.models.map(m=>({id:m.id,capabilities:chatCapabilities})),repositoryBindings:[],capacity:{mappingRevision:randomUUID(),connector:6,agents:f.models.map(m=>({id:m.id,maximum:3,verified:3,repositoryBindingIds:[]}))}})).rejects.toMatchObject({code:'repository_mapping_busy'});
});
it('first decision wins and an expired pending request cannot be approved even before maintenance',async()=>{
  const f=await setup();await f.finish(f.work,request());const a=(await store.approvals.list()).items[0]!;
  const results=await Promise.allSettled([store.approvals.decide(a.id,'approve','yes'),store.approvals.decide(a.id,'reject','no')]);expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  expect((await pool.query("SELECT id FROM approval_events WHERE approval_id=$1 AND action IN ('approved','rejected')",[a.id])).rowCount).toBe(1);
  const g=await setup();await g.finish(g.work,request());const b=(await store.approvals.list()).items[0]!;
  await pool.query("UPDATE approval_requests SET expires_at=now()-interval '1 second' WHERE id=$1",[b.id]);
  await expect(store.approvals.decide(b.id,'approve','')).rejects.toMatchObject({code:'approval_expired'});expect((await store.approvals.detail(b.id)).status).toBe('expired');
  await store.approvals.resumeResolved();const work=(await g.claim())!;expect(work.task?.approval?.status).toBe('expired');await expect(g.consume(work,b.id,b.payloadHash)).rejects.toMatchObject({code:'approval_not_approved'});
});
it('returns expiry/rejection without granting permission, and preserves waiting time outside execution',async()=>{
  const f=await setup();await f.finish(f.work,request());const a=(await store.approvals.list()).items[0]!;
  await pool.query("UPDATE approval_requests SET created_at=now()-interval '25 hours',expires_at=now()-interval '1 hour' WHERE id=$1",[a.id]);
  await Promise.all([store.approvals.expireDue(),store.approvals.expireDue()]);await store.approvals.resumeResolved();
  const w=(await f.claim())!;expect(w.task?.approval?.status).toBe('expired');expect(Date.parse(w.deadlineAt)-Date.now()).toBeGreaterThan(1_180_000);
  const fresh=request();await f.finish(w,fresh);const next=(await store.approvals.list()).items[0]!;expect(next.id).not.toBe(a.id);
  await store.approvals.decide(next.id,'reject','Change the recipients.');await store.approvals.resumeResolved();const replan=(await f.claim())!;
  expect(replan.task?.approval).toMatchObject({status:'rejected',reason:'Change the recipients.'});await expect(f.consume(replan,next.id,next.payloadHash)).rejects.toMatchObject({code:'approval_not_approved'});
});
it('holds uncertain execution and rejects approval parking; forbidden or malformed requests do not authorize or continue',async()=>{
  const f=await setup();await f.finish(f.work,request(),false);expect((await store.approvals.list()).items).toEqual([]);expect(await store.admission.holds()).toHaveLength(1);
  expect((await pool.query("SELECT payload FROM run_events WHERE run_id=$1 AND type='approval_request_rejected'",[f.work.lease.runId])).rows[0].payload.reason).toBe('approval_requires_quiescence');
  await runners.settle(f.connection.runner.id,f.work.lease.runId,f.work.lease.fencingToken);
  const g=await setup(),input=request();input.decision.category='production_deploy';input.decision.changesGovernance=false;await g.finish(g.work,input);
  expect((await store.approvals.list()).items).toEqual([]);expect((await pool.query("SELECT payload FROM run_events WHERE run_id=$1 AND type='approval_request_rejected'",[g.work.lease.runId])).rows[0].payload.reason).toBe('action_forbidden');
});
it('requires quiescence even for a connector negotiating approvals without concurrent execution',async()=>{
  const f=await setup();
  await pool.query("UPDATE runs SET runner_features=runner_features-'concurrent-execution' WHERE id=$1",[f.work.lease.runId]);
  await f.finish(f.work,request(),false);expect((await store.approvals.list()).items).toEqual([]);expect(await store.admission.holds()).toHaveLength(1);
  await runners.settle(f.connection.runner.id,f.work.lease.runId,f.work.lease.fencingToken);expect(await store.admission.holds()).toHaveLength(0);
});
it('withdraws cancelled work and never resumes after governance changes, with owner isolation and authenticated routes',async()=>{
  const f=await setup();await f.finish(f.work,request());const a=(await store.approvals.list()).items[0]!;
  const other=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Other',$1) RETURNING id",[randomUUID()])).rows[0]!,isolated=new RoomStore(pool,other.id);
  expect((await isolated.approvals.list()).items).toEqual([]);await expect(isolated.approvals.detail(a.id)).rejects.toMatchObject({code:'approval_not_found'});await expect(isolated.approvals.decide(a.id,'approve','')).rejects.toMatchObject({code:'approval_not_found'});
  const app=createApp({store,ownerToken:'a'.repeat(64),ready:async()=>{}});expect((await app.request('/v1/governance/approvals')).status).toBe(401);
  await store.tasks.action(f.room.id,a.taskId,'cancel',randomUUID());expect((await store.approvals.detail(a.id)).status).toBe('withdrawn');await store.approvals.resumeResolved();expect(await f.claim()).toBeNull();
  const g=await setup();await g.finish(g.work,request());const b=(await store.approvals.list()).items[0]!;await store.approvals.decide(b.id,'approve','');
  await saveRevision(governance,governanceDocument);await store.approvals.resumeResolved();expect(await g.claim()).toBeNull();
  expect((await store.approvals.detail(b.id)).continuationRunId).toBeNull();
});
it('refuses stale fences, post-approval expiry and old connectors, without reusing already consumed grants',async()=>{
  const f=await setup();await f.finish(f.work,request());const a=(await store.approvals.list()).items[0]!;await store.approvals.decide(a.id,'approve','');await store.approvals.resumeResolved();
  await pool.query("UPDATE runners SET features=features-'action-approvals' WHERE id=$1",[f.connection.runner.id]);expect(await f.claim()).toBeNull();
  expect((await store.listRuns(f.room.id)).some(r=>r.errorCode==='approval_connector_upgrade_required')).toBe(true);
  await pool.query("UPDATE runners SET features=features||'[\"action-approvals\"]'::jsonb WHERE id=$1",[f.connection.runner.id]);const w=(await f.claim())!;
  await expect(runners.consumeApproval(f.connection.runner.id,w.lease.runId,w.lease.fencingToken+1,a.id,a.payloadHash)).rejects.toMatchObject({code:'stale_lease'});
  await pool.query("UPDATE approval_requests SET expires_at=now()-interval '1 second' WHERE id=$1",[a.id]);await expect(f.consume(w,a.id,a.payloadHash)).rejects.toMatchObject({code:'approval_expired'});
  expect((await store.approvals.detail(a.id)).consumedAt).toBeNull();
});

it('keeps the owner decision with the action discussion while advice is pending', async () => {
  const f = await setup();
  await f.finish(f.work, request());
  const {id, roomId} = (await store.approvals.list()).items[0]!;
  await pool.query(`UPDATE runners SET features=features||'["advisor"]'::jsonb WHERE owner_id=$1`, [store.ownerId]);
  const advice = new AdvisorStore(store);
  const target = {kind: 'action' as const, id};
  const read = () => advice.request(roomId, {op: 'read', target});
  const state = await read();
  expect(state.decisionId).toBe(id);
  const eligible = state.candidates.filter(c => !c.reason);
  expect(eligible).toHaveLength(1);
  const participantId = eligible[0]!.participantId;
  await advice.request(roomId, {op: 'select', target, decisionId: id, participantId});
  await advice.request(roomId, {op: 'ask', target, decisionId: id, participantId, question: 'What changes?'});
  await store.approvals.decide(id, 'reject', 'Wait');
  const saved = (await read()).conversations[0]!;
  expect(saved).toMatchObject({closed: true, pending: false, override: participantId});
  expect(saved.events.at(-1)).toMatchObject({type: 'decision', text: 'reject: Wait', ownerDecision: true, participantId: null});
});
