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
import { DecisionRecordStore } from '../../src/decision-record-store.js';
import { DecisionWriterError } from '../../src/decision-writer.js';
import type { z } from '@hono/zod-openapi';
import type { DecisionSubmission } from '@synauta/contracts';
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
async function reply(decision:z.infer<typeof DecisionSubmission>=proposal,handoff=false){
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
it('links an independent reviewer to a concrete decision and freezes deterministic Markdown',async()=>{
  const input=await room();await council.start(input,randomUUID());
  await reply({...proposal,proposal:{baseCommit:sha,affectedFiles:['policies.yaml']}});
  const first=(await council.decisions()).items[0]!,records=new DecisionRecordStore(governance);
  await expect(records.export(first.id)).rejects.toMatchObject({code:'decision_not_final'});
  await reply({...proposal,statement:'Peer review',rationale:'Narrow the policy before rollout.',reviewOf:first.id});
  expect((await records.detail(first.id)).reviews).toHaveLength(1);
  await council.decide(first.id,'ask','Please narrow the policy.');
  const exports=await Promise.all([records.export(first.id),records.export(first.id)]);expect(exports[0]).toEqual(exports[1]);
  expect(exports[0]!.markdown).toContain('Narrow the policy before rollout.');expect(exports[0]!.markdown).toContain('Please narrow the policy.');
  await expect(records.publish(first.id,'')).rejects.toMatchObject({code:'decision_writer_not_configured'});
  expect((await records.detail(first.id)).writerConfigured).toBe(false);
});
it('rejects cross-session reviews and rolls back the entire decision batch without failing its reply',async()=>{
  const input=await room();await council.start(input,randomUUID());await reply();await reply();
  const first=(await council.decisions()).items.find(d=>d.statement===proposal.statement)!;
  const next=await council.start(input,randomUUID());void next;
  const claimed=(await store.claim())!;
  await new RunnerStore(store,new RunStreams()).complete(claimed.model.executionTarget.slice(7),CompletePost.parse({runId:claimed.run.id,fencingToken:claimed.fence,status:'succeeded',text:'Reply survives rejected decisions.',decisions:[{requestId:randomUUID(),decision:proposal},{requestId:randomUUID(),decision:{...proposal,reviewOf:first.id}}]}));
  expect((await pool.query('SELECT id FROM governance_decisions WHERE run_id=$1',[claimed.run.id])).rowCount).toBe(0);
  expect((await store.getRun(claimed.run.id)).status).toBe('succeeded');
});
it('refuses a review of the same registered agent even with the reviewer role',async()=>{
  const input=await room();await council.start(input,randomUUID());await reply();const run=await reply();
  const own=(await council.decisions()).items.find(d=>d.runId===run.run.id)!;
  const raw=(await pool.query('SELECT * FROM runs WHERE id=$1',[run.run.id])).rows[0]!;
  await expect(store.transaction(c=>council.recordFromRun(c,raw,[{requestId:randomUUID(),decision:{...proposal,reviewOf:own.id}}]))).rejects.toMatchObject({code:'independent_review_target_required'});
});
it('reconciles projection retries, exposes conflicts and never silently changes destination',async()=>{
  await council.start(await room(),randomUUID());await reply();const id=(await council.decisions()).items[0]!.id;await council.decide(id,'approve','Approved');
  let calls=0,fail=true;
  const records=new DecisionRecordStore(governance,()=>({destination:()=>`https://github.com/example/audit/blob/records/${id}.md`,append:async()=>{calls++;if(fail)throw new DecisionWriterError('decision_projection_conflict');}}));
  expect((await records.publish(id,`https://github.com/example/audit/blob/records/${id}.md`)).export).toMatchObject({status:'failed',lastError:'decision_projection_conflict'});fail=false;
  expect((await records.publish(id,`https://github.com/example/audit/blob/records/${id}.md`)).export?.status).toBe('sent');await records.publish(id,`https://github.com/example/audit/blob/records/${id}.md`);expect(calls).toBe(2);
  const otherDestination=new DecisionRecordStore(governance,()=>({destination:()=> 'https://github.com/example/other/blob/main/record.md',append:async()=>{throw new Error('Must not write');}}));
  await expect(otherDestination.publish(id,'https://github.com/example/other/blob/main/record.md')).rejects.toMatchObject({code:'decision_destination_changed'});
});
it('isolates decision detail, export and proposal verification from another owner',async()=>{
  await council.start(await room(),randomUUID());await reply();const id=(await council.decisions()).items[0]!.id;
  const other=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Other',$1) RETURNING id",[randomUUID()])).rows[0]!;
  const records=new DecisionRecordStore(new GovernanceStore(new ProtocolRoomStore(pool,other.id)));
  for(const action of [()=>records.detail(id),()=>records.export(id),()=>records.verifyProposal(id),()=>records.publish(id,`https://github.com/example/audit/blob/records/${id}.md`)])await expect(action()).rejects.toMatchObject({code:'decision_not_found'});
});
it('keeps approval lock order compatible with activation and peer-review completion',async()=>{
  const input=await room();await council.start(input,randomUUID());await reply();const id=(await council.decisions()).items[0]!.id;
  const activation=await pool.connect(),completion=await pool.connect();let approval:Promise<unknown>|undefined;
  try {
    await activation.query('BEGIN');await activation.query('SELECT id FROM governance_sources WHERE owner_id=$1 FOR UPDATE',[store.ownerId]);
    await completion.query('BEGIN');await completion.query("SET LOCAL lock_timeout='1s'");await completion.query('SELECT id FROM rooms WHERE id=$1 FOR UPDATE',[input.roomId]);
    approval=council.decide(id,'approve','Accepted');
    let blocked=false;
    for(let i=0;i<100&&!blocked;i++) {
      blocked=Boolean((await pool.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'SELECT active_revision_id FROM governance_sources%'")).rowCount);
      if(!blocked)await new Promise(resolve=>setTimeout(resolve,10));
    }
    expect(blocked).toBe(true);
    // Approval must not hold this decision while waiting for the source lock.
    await completion.query('SELECT id FROM governance_decisions WHERE id=$1 FOR UPDATE',[id]);
    await completion.query('COMMIT');await activation.query('COMMIT');await approval;
  }finally{await completion.query('ROLLBACK');await activation.query('ROLLBACK');completion.release();activation.release();await approval?.catch(()=>{});}
});

it('delivers every goal and full observation through immutable agenda pages rather than the short prompt',async()=>{
 const input=await room();
 for(let i=0;i<80;i++)files[`goals/extra-${i}.yaml`]=files['goals/next-release.yaml']!.replace('id: next-release',`id: extra-${i}`).replace('Ship the next usable release',`Additional release ${i}`);
 await revise(false);await council.progress({goal:'next-release',status:'at_risk',note:'Full observation '+ 'z'.repeat(3900)});
 const session=await council.start(input,randomUUID()),claimed=await store.claim();expect(claimed).toBeTruthy();
 const context=await store.tasks.workContext(claimed!.run.chainId,claimed!.run.id),pages=context!.governance!.agendaPages;
 expect(pages.length).toBeGreaterThan(1);const agenda=JSON.parse(pages.join(''));expect(agenda.goals).toHaveLength(81);expect(agenda.progress[0].note).toHaveLength(3917);
 await council.progress({goal:'next-release',status:'blocked',note:'Later observation'});expect((await store.tasks.workContext(claimed!.run.chainId,claimed!.run.id))!.governance!.agendaPages).toEqual(pages);expect(session.id).toBe(context!.governance!.sessionId);
});
it('links answers to open agenda questions and lets only the owner resolve them once without rewriting the first action',async()=>{
 const input=await room();await council.start(input,randomUUID());await reply();const asked=(await council.decisions()).items[0]!;
 await council.decide(asked.id,'ask','What evidence supports this?');await reply({...proposal,category:'planning',changesGovernance:false});
 await council.start(input,randomUUID());await reply({...proposal,answersAsk:asked.id,category:'planning',changesGovernance:false,rationale:'The synthetic acceptance fixture passed.'});
 let question=(await council.decisions()).items.find(d=>d.id===asked.id)!;expect(question.question?.text).toBe('What evidence supports this?');expect(question.answers).toHaveLength(1);expect(question.question?.resolvedAt).toBeNull();
 const otherOwner=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Other question owner',$1) RETURNING id",[randomUUID()])).rows[0]!;
 await expect(new CouncilStore(new ProtocolRoomStore(pool,otherOwner.id)).resolveQuestion(asked.id,'Forged')).rejects.toMatchObject({code:'decision_not_found'});
 const resolutions=await Promise.allSettled([council.resolveQuestion(asked.id,'Evidence reviewed.'),council.resolveQuestion(asked.id,'Duplicate')]);expect(resolutions.filter(r=>r.status==='fulfilled')).toHaveLength(1);
 question=(await council.decisions()).items.find(d=>d.id===asked.id)!;expect(question.question?.resolvedAt).toBeTruthy();expect(question.status).toBe('asked');
 expect((await pool.query('SELECT action FROM decision_actions WHERE decision_id=$1',[asked.id])).rows).toEqual([{action:'ask'}]);
 await reply({...proposal,category:'planning',changesGovernance:false});const next=await council.start(input,randomUUID());expect((await pool.query('SELECT agenda FROM council_sessions WHERE id=$1',[next.id])).rows[0].agenda.asks).toEqual([]);
});
it('applies policy-approved progress once, requires owner confirmation for done and preserves provenance',async()=>{
 const input=await room();await council.start(input,randomUUID());const note={...proposal,category:'goal_progress',changesGovernance:false,progress:{status:'at_risk' as const,note:'Synthetic acceptance is incomplete.'}};
 await reply(note);let progress=await council.progressList();expect(progress[0]).toMatchObject({status:'at_risk',note:note.progress.note,decisionId:(await council.decisions()).items[0]!.id});
 await reply({...note,progress:{status:'done',note:'Agent claims all checks passed.'}});const done=(await council.decisions()).items[0]!;expect(done).toMatchObject({level:'L2',status:'pending'});expect((await council.progressList())[0]?.status).toBe('at_risk');
 await council.decide(done.id,'approve','Owner verified the acceptance evidence.');progress=await council.progressList();expect(progress[0]).toMatchObject({status:'done',decisionId:done.id});
 await expect(council.decide(done.id,'approve','Again')).rejects.toMatchObject({code:'already_decided'});expect((await pool.query('SELECT id FROM goal_progress WHERE decision_id=$1',[done.id])).rowCount).toBe(1);
});
it('holds mismatched progress effects for correction and does not silently apply them',async()=>{
 const input=await room();await council.start(input,randomUUID());await reply({...proposal,category:'planning',changesGovernance:false,progress:{status:'done',note:'Not a progress decision.'}});
 const decision=(await council.decisions()).items[0]!;expect(decision).toMatchObject({malformed:true,level:'L2'});expect(await council.progressList()).toEqual([]);await expect(council.decide(decision.id,'approve','Override')).rejects.toMatchObject({code:'corrected_decision_required'});
});

it('keeps policy L0 progress record-only and refuses model-requested escalation to automatic effects',async()=>{
 files['policies.yaml']=files['policies.yaml']!.replace('default: L1','default: L0');await revise(false);const input=await room();await council.start(input,randomUUID());
 const note={...proposal,category:'goal_progress',changesGovernance:false,progress:{status:'on_track' as const,note:'Synthetic observation'}};
 await reply(note);expect((await council.decisions()).items[0]?.level).toBe('L0');expect(await council.progressList()).toEqual([]);
 await reply({...note,proposedLevel:'L1'});const requested=(await council.decisions()).items[0]!;expect(requested).toMatchObject({level:'L2',status:'pending'});expect(await council.progressList()).toEqual([]);
 await council.decide(requested.id,'approve','Record this observation.');expect((await council.progressList())[0]?.status).toBe('on_track');
});
it('serializes reversed cross-room question batches without deadlock',async()=>{
 const original=await room();await council.start(original,randomUUID());await reply();const a=(await council.decisions()).items[0]!;await council.decide(a.id,'ask','First evidence?');await reply();const b=(await council.decisions()).items.find(d=>d.status==='pending')!;await council.decide(b.id,'ask','Second evidence?');
 const first=await room(),second=await room();await council.start(first,randomUUID());await council.start(second,randomUUID());const runs=[(await store.claim())!,(await store.claim())!];expect(runs.every(Boolean)).toBe(true);
 const runners=new RunnerStore(store,new RunStreams());
 const results=await Promise.all(runs.map((run,index)=>runners.complete(run.model.executionTarget.slice(7),CompletePost.parse({runId:run.run.id,fencingToken:run.fence,status:'succeeded',text:'Evidence responses.',decisions:(index?[b,a]:[a,b]).map(target=>({requestId:randomUUID(),decision:{...proposal,category:'planning',changesGovernance:false,answersAsk:target.id}}))}))));
 expect(results).toHaveLength(2);const items=(await council.decisions()).items;expect(items.find(d=>d.id===a.id)?.answers).toHaveLength(2);expect(items.find(d=>d.id===b.id)?.answers).toHaveLength(2);
});
it('keeps the last progress observation when one successful turn records two updates to the same goal',async()=>{
 const input=await room();await council.start(input,randomUUID());const run=(await store.claim())!;
 await new RunnerStore(store,new RunStreams()).complete(run.model.executionTarget.slice(7),CompletePost.parse({runId:run.run.id,fencingToken:run.fence,status:'succeeded',text:'Progress corrected.',decisions:['First observation','Corrected observation'].map(note=>({requestId:randomUUID(),decision:{...proposal,category:'goal_progress',changesGovernance:false,progress:{status:'at_risk',note}}}))}));
 expect((await council.progressList())[0]?.note).toBe('Corrected observation');
});
