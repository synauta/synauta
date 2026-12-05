// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, HandoffRequest, GovernanceSourceConfig } from '@synauta/contracts';
import { ProtocolRoomStore } from './fixtures.js';
import { GovernanceStore } from '../../src/governance-store.js';
import { CouncilStore } from '../../src/council-store.js';
import { RunnerStore } from '../../src/runner-store.js';
import { RunStreams } from '../../src/live.js';
import { applyMigrations } from '../../src/database.js';
import { createApp } from '../../src/app.js';
const url=process.env.TEST_DATABASE_URL;
if(!url||!/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname))throw new Error('Dedicated TEST_DATABASE_URL required');
const pool=new pg.Pool({connectionString:url,max:10});
const source=GovernanceSourceConfig.parse({provider:'github',repository:'example/project',branch:'main',workspace:'example-project',installationId:'12',approvedHumanIds:['17']});
let store:ProtocolRoomStore,governance:GovernanceStore,council:CouncilStore;
let files:Record<string,string>,sha:string;
beforeAll(async()=>{await applyMigrations(pool);});
beforeEach(async()=>{
  const owner=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Example',$1) RETURNING id",[randomUUID()])).rows[0]!;
  store=new ProtocolRoomStore(pool,owner.id);council=new CouncilStore(store);
  files=Object.fromEntries(['charter.yaml','roles.yaml','policies.yaml','goals/next-release.yaml'].map(name=>[name,readFileSync(`examples/governance/${name}`,'utf8')]));sha='a'.repeat(40);
  governance=new GovernanceStore(store,()=>({read:async()=>({commit:sha,mergedBy:'17',pullRequest:8,files})}));await governance.configure(source);await governance.reconcile();
});
afterAll(async()=>{await pool.end();});
async function room() {
  const room=await store.createRoom({title:'Synthetic Council',mode:'collaborative'});
  const agents=[];
  for(const role of ['planner','reviewer']){
    const model=await store.createModel({name:role,providerRef:'fixture',model:'fixture'});
    const seat=await store.addParticipant(room.id,{modelId:model.id,handle:role,displayName:role,position:agents.length});agents.push({role,participantId:seat.id});
  }
  await pool.query(`UPDATE runners SET features=features||'["governance-decisions","task-handoff"]'::jsonb WHERE owner_id=$1`,[store.ownerId]);
  return {roomId:room.id,agents};
}
const proposal={statement:'Confirm next release scope',rationale:'Owner judgment is required.',goal:'next-release',category:'governance',estimatedCostUsd:0,changesGovernance:true,dissent:['Review the deadline.']};
async function reply(decision=proposal,handoff=false){
  const claimed=await store.claim();expect(claimed).toBeTruthy();
  const connections=new RunnerStore(store,new RunStreams());
  await connections.complete(claimed!.model.executionTarget.slice(7),CompletePost.parse({runId:claimed!.run.id,fencingToken:claimed!.fence,status:'succeeded',text:'A structured decision is ready.',...(handoff?{handoffs:[HandoffRequest.parse({requestId:randomUUID(),target:'reviewer',title:'Review the decision',instructions:'Review scope and record dissent.'})]}:{}),decisions:[{requestId:randomUUID(),decision}]}));
  return claimed!;
}
async function revise(tighten=true) {
  if(tighten)files={...files,'charter.yaml':files['charter.yaml']!.replace('max_session_minutes: 20','max_session_minutes: 1')};
  sha='b'.repeat(40);await pool.query("UPDATE governance_sources SET poll_after=now()-interval '1 second' WHERE owner_id=$1",[store.ownerId]);return governance.reconcile();
}
it('creates one revision-bound task atomically and delivers decisions from the existing runner pipeline',async()=>{
  const input=await room(),key=randomUUID();const sessions=await Promise.all([council.start(input,key),council.start(input,key)]);expect(sessions[0]!.id).toBe(sessions[1]!.id);
  expect((await pool.query('SELECT id FROM tasks WHERE owner_id=$1',[store.ownerId])).rowCount).toBe(1);
  const run=await reply();expect(run.limits.maxRunSeconds).toBeLessThanOrEqual(1200);
  const decisions=await council.decisions();expect(decisions.items).toHaveLength(1);expect(decisions.items[0]).toMatchObject({level:'L2',goal:'next-release',status:'pending',classificationInput:proposal,revisionId:sessions[0]!.revisionId,runId:run.run.id});
  const outcomes=await Promise.allSettled([council.decide(decisions.items[0]!.id,'approve','Accepted'),council.decide(decisions.items[0]!.id,'reject','Declined')]);
  expect(outcomes.filter(row=>row.status==='fulfilled')).toHaveLength(1);
  expect((await pool.query('SELECT id FROM decision_actions WHERE owner_id=$1',[store.ownerId])).rowCount).toBe(1);
});
it('keeps a rejected L3 decision immutable and returns Ask in the next agenda',async()=>{
  const input=await room();await council.start(input,randomUUID());await reply();const first=(await council.decisions()).items[0]!;
  await council.decide(first.id,'ask','What changes if we defer?');await reply({...proposal,category:'production_deploy',changesGovernance:false});
  const forbidden=(await council.decisions()).items.find(row=>row.level==='L3')!;expect(forbidden.status).toBe('rejected');
  await expect(council.decide(forbidden.id,'approve','Override')).rejects.toMatchObject({code:'already_decided'});
  const next=await council.start(input,randomUUID());const agenda=(await pool.query<{agenda:{asks:unknown[]}}>('SELECT agenda FROM council_sessions WHERE id=$1',[next.id])).rows[0]!.agenda;
  expect(JSON.stringify(agenda.asks)).toContain('What changes if we defer?');
});
it('cancels governed work on tightening while leaving ordinary room work active',async()=>{
  const input=await room();const session=await council.start(input,randomUUID());const claimed=await store.claim();expect(claimed).toBeTruthy();
  const ordinary=await room();const task=await store.tasks.create(ordinary.roomId,{request:{title:'Ordinary task',instructions:'Discuss a separate topic.',participantId:ordinary.agents[0]!.participantId,expectedResult:'A response',messageIds:[],attachmentIds:[]}},randomUUID());
  expect((await revise()).revision?.commit).toBe(sha);
  expect((await pool.query('SELECT state,reason FROM tasks WHERE id=$1',[session.taskId])).rows[0]).toMatchObject({state:'cancelled',reason:'governance_tightened'});
  expect((await store.getRun(claimed!.run.id)).cancelRequested).toBe(true);
  expect((await pool.query('SELECT active FROM tasks WHERE id=$1',[task.id])).rows[0]?.active).toBe(true);
});
it('requires authenticated access and refuses enrollment of old connectors',async()=>{
  const input=await room();await pool.query("UPDATE runners SET features='[\"execution-timing\"]'::jsonb WHERE owner_id=$1",[store.ownerId]);
  await expect(council.start(input,randomUUID())).rejects.toMatchObject({code:'council_connector_upgrade_required'});
  const app=createApp({store,ownerToken:'a'.repeat(64),ready:async()=>{}});expect((await app.request('/v1/governance/decisions')).status).toBe(401);
});
it('retains governance context on handoff and stops the entire task family on tightening',async()=>{
  const input=await room();const session=await council.start(input,randomUUID());await reply(proposal,true);await reply();
  const child=await store.claim();expect(child).toBeTruthy();
  expect(await store.tasks.workContext(child!.run.chainId)).toMatchObject({governance:{sessionId:session.id,revisionId:session.revisionId},parentId:session.taskId});
  await revise();
  const tasks=(await pool.query('SELECT state,reason FROM tasks WHERE coalesce(root_task_id,id)=$1',[session.taskId])).rows;
  expect(tasks).toHaveLength(2);expect(tasks.every(t=>t.state==='cancelled'&&t.reason==='governance_tightened')).toBe(true);
  expect((await store.getRun(child!.run.id)).cancelRequested).toBe(true);
});
it('delivers owner progress and room activity in the actual Council task instructions',async()=>{
  const input=await room();await council.progress({goal:'next-release',status:'blocked',note:'Waiting for prototype acceptance.'});await store.postMessage(input.roomId,'Discuss the rollout risks.',randomUUID());
  const session=await council.start(input,randomUUID());const task=(await pool.query<{request:{instructions:string}}>('SELECT request FROM tasks WHERE id=$1',[session.taskId])).rows[0]!;
  expect(task.request.instructions).toContain('Waiting for prototype acceptance.');expect(task.request.instructions).toContain('Discuss the rollout risks.');expect(await council.progressList()).toMatchObject([{goal:'next-release',status:'blocked'}]);
});
it('holds unknown goals, refuses stale approvals, and isolates owner decision/progress data',async()=>{
  const input=await room();await council.start(input,randomUUID());await reply({...proposal,goal:'unknown-goal'});
  const invalid=(await council.decisions()).items[0]!;expect(invalid).toMatchObject({malformed:true,level:'L2',goal:'unknown-goal',classificationInput:{goal:'unknown-goal'}});
  await expect(council.decide(invalid.id,'approve','')).rejects.toMatchObject({code:'corrected_decision_required'});
  await reply();const valid=(await council.decisions()).items.find(row=>!row.malformed)!;await revise(false);
  await expect(council.decide(valid.id,'approve','')).rejects.toMatchObject({code:'governance_revision_changed'});
  const other=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Other',$1) RETURNING id",[randomUUID()])).rows[0]!;const otherCouncil=new CouncilStore(new ProtocolRoomStore(pool,other.id));
  expect((await otherCouncil.decisions()).items).toEqual([]);expect(await otherCouncil.progressList()).toEqual([]);
  await expect(otherCouncil.decide(valid.id,'reject','')).rejects.toMatchObject({code:'decision_not_found'});await expect(otherCouncil.decisions(valid.id)).rejects.toMatchObject({code:'invalid_cursor'});
});
it('rejects invitations to unassigned participants and waits after connector downgrade',async()=>{
  const input=await room(),outsider=await store.createModel({name:'Observer',providerRef:'fixture',model:'fixture'});const seat=await store.addParticipant(input.roomId,{modelId:outsider.id,handle:'observer',displayName:'Observer',position:2});
  await council.start(input,randomUUID());const first=(await store.claim())!;
  await new RunnerStore(store,new RunStreams()).complete(first.model.executionTarget.slice(7),CompletePost.parse({runId:first.run.id,fencingToken:first.fence,status:'succeeded',text:'Please review.',replyRequests:[{type:'request_reply',target:'observer',reason:'Join the Council.'}]}));
  expect((await pool.query('SELECT id FROM runs WHERE room_id=$1 AND participant_id=$2',[input.roomId,seat.id])).rowCount).toBe(0);
  expect((await pool.query("SELECT payload FROM run_events WHERE run_id=$1 AND type='reply_request_rejected'",[first.run.id])).rows).toMatchObject([{payload:{code:'council_target_not_assigned'}}]);
  await pool.query("UPDATE runners SET features=features-'governance-decisions' WHERE owner_id=$1",[store.ownerId]);expect(await store.claim()).toBeNull();
  expect((await pool.query("SELECT error_code FROM runs WHERE room_id=$1 AND status='queued'",[input.roomId])).rows).toMatchObject([{error_code:'council_connector_upgrade_required'}]);
});
it('does not retry a cancelled Council using a superseded governance revision',async()=>{
  const input=await room();const session=await council.start(input,randomUUID());await revise();
  await expect(store.tasks.action(input.roomId,session.taskId,'retry',randomUUID())).rejects.toMatchObject({code:'governance_revision_changed'});
});
