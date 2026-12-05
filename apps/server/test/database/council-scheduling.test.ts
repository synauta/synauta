// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { GovernanceSourceConfig, CompletePost, TaskView, type RemoteWork } from '@synauta/contracts';
import { chatCapabilities } from './fixtures.js';
import { RoomStore } from '../../src/store.js';
import { GovernanceStore } from '../../src/governance-store.js';
import { CouncilStore } from '../../src/council-store.js';
import { RunnerStore } from '../../src/runner-store.js';
import { applyMigrations } from '../../src/database.js';
import { nextSlot } from '../../src/task-calendar.js';
import { createApp } from '../../src/app.js';
const url=process.env.TEST_DATABASE_URL;
if(!url||!/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname))throw new Error('Dedicated TEST_DATABASE_URL required');
const pool=new pg.Pool({connectionString:url,max:12});
let store:RoomStore,runners:RunnerStore,governance:GovernanceStore,council:CouncilStore;
let files:Record<string,string>,sha:string;
beforeAll(()=>applyMigrations(pool));afterAll(()=>pool.end());
beforeEach(async()=>{
 const owner=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Council scheduling fixture',$1) RETURNING id",[randomUUID()])).rows[0]!;
 store=new RoomStore(pool,owner.id);runners=new RunnerStore(store);council=new CouncilStore(store);
 files=Object.fromEntries(['charter.yaml','roles.yaml','policies.yaml','goals/next-release.yaml'].map(name=>[name,readFileSync(`examples/governance/${name}`,'utf8')]));sha='a'.repeat(40);
 governance=new GovernanceStore(store,()=>({read:async()=>({commit:sha,mergedBy:'17',pullRequest:8,files})}));
 await governance.configure(GovernanceSourceConfig.parse({provider:'github',repository:'example/project',branch:'main',workspace:'example-project',installationId:'12',approvedHumanIds:['17']}));await governance.reconcile();
});
async function revise(){sha=randomUUID().replaceAll('-','').padEnd(40,'a');await pool.query("UPDATE governance_sources SET poll_after=now()-interval '1 second' WHERE owner_id=$1",[store.ownerId]);await governance.reconcile();return (await governance.overview()).revision!;}
async function setup(){
 const connection=await runners.create('Council scheduling connector');
 const models=await Promise.all(['planner','reviewer'].map(name=>store.createModel({name,executionTarget:`runner:${connection.runner.id}`,providerRef:'external',model:'fixture'})));
 await runners.register(connection.runner.id,{protocol:'v1',repositoryBindings:[],features:['execution-timing','governance-decisions'],instances:models.map(m=>({id:m.id,capabilities:chatCapabilities}))});
 const room=await store.createRoom({title:'Daily Council',mode:'collaborative'}),agents=[];
 for(const m of models){const p=await store.addParticipant(room.id,{modelId:m.id,handle:m.name,displayName:m.name,position:agents.length});agents.push({role:m.name,participantId:p.id});}
 const input={roomId:room.id,agents},revision=(await governance.overview()).revision!;
 const enable=(unavailable:'wait'|'skip'='wait')=>council.configureSchedule({...input,revisionId:revision.id,unavailable},randomUUID());
 const finish=(w:RemoteWork,cost?:number)=>runners.complete(connection.runner.id,CompletePost.parse({runId:w.lease.runId,fencingToken:w.lease.fencingToken,status:'succeeded',text:'Synthetic report.',...(cost===undefined?{}:{usage:{costUsd:cost}})}));
 return {room,connection,models,input,enable,revision,finish};
}
async function due(id:string,now=new Date()){
 // Fixed past UTC occurrence, with the same verified daily local rule.
 const s=await council.scheduleStatus();const slot=nextSlot(s!.definition.calendar,new Date(+now-86400001))!;
 await pool.query('UPDATE task_schedules SET next_due_at=$2 WHERE id=$1',[id,slot.dueAt]);return slot.dueAt;
}
it('is opt-in, owner scoped and idempotent, and dispatches a fresh governed task once across workers',async()=>{
 const f=await setup();expect(await council.scheduleStatus()).toBeNull();await store.tasks.tick();expect((await store.tasks.list(f.room.id,'tasks',{limit:25})).items).toHaveLength(0);
 const key=randomUUID(),input={...f.input,revisionId:f.revision.id,unavailable:'wait' as const};
 const [s,t]=await Promise.all([council.configureSchedule(input,key),council.configureSchedule(input,key)]);expect(s.id).toBe(t.id);expect(s.council?.agents).toEqual(f.input.agents);
 await expect(council.configureSchedule({...input,unavailable:'skip'},key)).rejects.toMatchObject({code:'idempotency_conflict'});
 await due(s.id);await Promise.all([store.tasks.tick(),new RoomStore(pool,store.ownerId).tasks.tick()]);
 const sessions=(await pool.query('SELECT * FROM council_sessions WHERE owner_id=$1',[store.ownerId])).rows;expect(sessions).toHaveLength(1);expect(sessions[0].revision_id).toBe(f.revision.id);
 expect((await pool.query('SELECT * FROM schedule_occurrences WHERE schedule_id=$1',[s.id])).rowCount).toBe(1);
 const work=(await runners.claim(f.connection.runner.id,randomUUID())).work!;expect(work.task?.governance?.sessionId).toBe(sessions[0].id);expect(JSON.stringify(work)).toContain(f.revision.commit);
 const app=createApp({store,ownerToken:'a'.repeat(64),ready:async()=>{}});expect((await app.request('/v1/council/schedule')).status).toBe(401);
 const other=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Other',$1) RETURNING id",[randomUUID()])).rows[0]!,foreign=new CouncilStore(new RoomStore(pool,other.id));expect(await foreign.scheduleStatus()).toBeNull();await expect(foreign.configureSchedule(input,randomUUID())).rejects.toMatchObject({code:'governance_not_active'});
});
it('uses current governance, pauses a changed calendar, and prevents ordinary edits or retrying an ungoverned failed occurrence',async()=>{
 const f=await setup(),s=await f.enable();files['charter.yaml']=files['charter.yaml']!.replace('useful, reliable','useful, dependable');const revision=await revise();await due(s.id);await store.tasks.tick();
 expect((await pool.query('SELECT revision_id FROM council_sessions WHERE owner_id=$1',[store.ownerId])).rows[0].revision_id).toBe(revision.id);
 await expect(store.tasks.saveSchedule(f.room.id,s.id,s.definition,randomUUID())).rejects.toMatchObject({code:'use_council_schedule'});
 const task=(await store.tasks.list(f.room.id,'tasks',{limit:25})).items[0]!;await store.tasks.action(f.room.id,task.id,'cancel',randomUUID());
 files['charter.yaml']=files['charter.yaml']!.replace('0 6 * * *','0 7 * * *');await revise();const next=nextSlot(s.definition.calendar,new Date())!.dueAt;await store.tasks.tick(next);
 expect((await council.scheduleStatus())?.reason).toBe('council_schedule_changed_review_required');
 const failed=(await store.tasks.list(f.room.id,'tasks',{limit:25})).items.map(t=>TaskView.parse(t)).find(t=>t.state==='needs_attention')!;expect(failed).toBeTruthy();
 await expect(store.tasks.action(f.room.id,failed.id,'retry',randomUUID())).rejects.toMatchObject({code:'start_council_again'});
 await expect(store.tasks.scheduleAction(f.room.id,s.id,'resume',randomUUID())).rejects.toMatchObject({code:'council_schedule_changed_review_required'});
});
it('preserves pause, offline wait/skip, overlap and bounded catch-up semantics',async()=>{
 const f=await setup(),s=await f.enable();await store.tasks.scheduleAction(f.room.id,s.id,'pause',randomUUID());await store.tasks.tick(new Date(Date.now()+86400000));expect((await store.tasks.list(f.room.id,'tasks',{limit:25})).items).toHaveLength(0);
 await store.tasks.scheduleAction(f.room.id,s.id,'resume',randomUUID());await pool.query("UPDATE runners SET last_heartbeat=now()-interval '2 hours' WHERE id=$1",[f.connection.runner.id]);await due(s.id);await store.tasks.tick();
 const waiting=(await store.tasks.list(f.room.id,'tasks',{limit:25})).items[0]!;expect(TaskView.parse(waiting).state).toBe('waiting');expect(await runners.claim(f.connection.runner.id,randomUUID())).toMatchObject({work:null});
 // A second due occurrence sees the first family still active.
 const current=await council.scheduleStatus(),next=new Date(current!.nextDueAt!);await pool.query('UPDATE tasks SET start_by=$2 WHERE id=$1',[waiting.id,new Date(+next+86400000)]);await store.tasks.tick(next);
 expect((await store.tasks.list(f.room.id,'tasks',{limit:25})).items.some(t=>t.reason==='previous_task_active')).toBe(true);
 await store.tasks.action(f.room.id,waiting.id,'cancel',randomUUID());await store.tasks.scheduleAction(f.room.id,s.id,'archive',randomUUID());const skip=await f.enable('skip');await pool.query("UPDATE runners SET last_heartbeat=now()-interval '2 hours' WHERE id=$1",[f.connection.runner.id]);await store.tasks.tick(new Date(skip.nextDueAt!));expect((await store.tasks.list(f.room.id,'tasks',{limit:25})).items.some(t=>t.reason==='unavailable_at_due')).toBe(true);
 await pool.query("UPDATE task_schedules SET next_due_at=now()-interval '30 days' WHERE id=$1",[skip.id]);await store.tasks.tick();expect((await pool.query("SELECT id FROM task_events WHERE schedule_id=$1 AND type='missed_range'",[skip.id])).rowCount).toBe(1);
});
it('serializes monthly reservations, preserves unknown cost and releases unused fully reported allocation',async()=>{
 files['charter.yaml']=files['charter.yaml']!.replace('monthly_usd: 60','monthly_usd: 3');await revise();const f=await setup();
 const attempts=await Promise.allSettled([council.start(f.input,randomUUID()),council.start(f.input,randomUUID())]);expect(attempts.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect((attempts.find(r=>r.status==='rejected') as PromiseRejectedResult).reason.code).toBe('council_monthly_budget_exhausted');
 expect(await council.budget()).toMatchObject({allocatedUsd:3,reportedUsd:0,remainingUsd:0,activeSessions:1});
 const w=(await runners.claim(f.connection.runner.id,randomUUID())).work!;await f.finish(w,0.25);const review=(await runners.claim(f.connection.runner.id,randomUUID())).work!;await f.finish(review,0.25);
 expect(await council.budget()).toMatchObject({allocatedUsd:0.5,reportedUsd:0.5,unknownRuns:0,activeSessions:0});
 // A smaller reservation fits, but retrying the old closed family must re-reserve.
 files['charter.yaml']=files['charter.yaml']!.replace('max_session_cost_usd: 3','max_session_cost_usd: 2');await revise();await council.start(f.input,randomUUID());
 const unknown=(await runners.claim(f.connection.runner.id,randomUUID())).work!;await f.finish(unknown);const last=(await runners.claim(f.connection.runner.id,randomUUID())).work!;await f.finish(last);
 expect(await council.budget()).toMatchObject({reportedUsd:0.5,allocatedUsd:2.5,unknownRuns:2,remainingUsd:0.5});await expect(council.start(f.input,randomUUID())).rejects.toMatchObject({code:'council_monthly_budget_exhausted'});
});
it('budget exhaustion records one visible occurrence without disabling future days or spending through Run now',async()=>{
 files['charter.yaml']=files['charter.yaml']!.replace('monthly_usd: 60','monthly_usd: 3');await revise();const f=await setup(),s=await f.enable();await council.start(f.input,randomUUID());await due(s.id);await store.tasks.tick();
 expect((await store.tasks.list(f.room.id,'tasks',{limit:25})).items.some(t=>t.reason==='council_monthly_budget_exhausted')).toBe(true);expect((await council.scheduleStatus())?.status).toBe('active');
 await expect(store.tasks.create(f.room.id,{scheduleId:s.id},randomUUID())).rejects.toMatchObject({code:'council_monthly_budget_exhausted'});
 expect((await pool.query('SELECT * FROM council_sessions WHERE owner_id=$1',[store.ownerId])).rowCount).toBe(1);
});
it('uses the shared DST rules and reports UTC monthly allocation without treating unknown cost as free',async()=>{
 const f=await setup();const calendar=council.calendar({...f.revision.snapshot,charter:{...f.revision.snapshot.charter,council:{...f.revision.snapshot.charter.council,schedule:'30 2 * * *'}}});
 expect(nextSlot(calendar,new Date('2027-03-14T05:00:00Z'))?.skipped).toBe(true);
 const fall={...calendar,time:'01:30'};const first=nextSlot(fall,new Date('2027-11-07T04:00:00Z'))!;expect(first.dueAt.toISOString()).toBe('2027-11-07T05:30:00.000Z');expect(nextSlot(fall,first.dueAt)?.dueAt.toISOString()).toBe('2027-11-08T06:30:00.000Z');
 const session=await council.start(f.input,randomUUID());await pool.query("UPDATE council_sessions SET created_at=(date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')-interval '1 second' WHERE id=$1",[session.id]);expect(await council.budget()).toMatchObject({sessions:0,allocatedUsd:0,timezone:'UTC'});
});

it('re-reserves a closed family before retry and rolls back if later Council work has used its allowance',async()=>{
 files['charter.yaml']=files['charter.yaml']!.replace('monthly_usd: 60','monthly_usd: 3.5');await revise();const f=await setup(),first=await council.start(f.input,randomUUID());
 await f.finish((await runners.claim(f.connection.runner.id,randomUUID())).work!,0.25);await f.finish((await runners.claim(f.connection.runner.id,randomUUID())).work!,0.25);
 await council.start(f.input,randomUUID());
 await expect(store.tasks.action(f.room.id,first.taskId,'retry',randomUUID())).rejects.toMatchObject({code:'council_monthly_budget_exhausted'});
 expect((await pool.query('SELECT active FROM tasks WHERE id=$1',[first.taskId])).rows[0].active).toBe(false);
});

it('attributes admission and the reservation to the same post-lock instant across a UTC month boundary',async()=>{
 const f=await setup(),postLock=new Date('2027-02-01T00:00:01Z');
 const session=await store.transaction(async c=>{
   // Simulate a transaction that waited across midnight: transaction now() stays
   // in its original month, while the post-lock admission clock has advanced.
   const delayed=new Proxy(c,{get(target,key){if(key==='query')return (sql:string,values?:unknown[])=>sql==='SELECT clock_timestamp() AS at'?Promise.resolve({rows:[{at:postLock}]}):target.query(sql,values);return Reflect.get(target,key);}});
   return council.startLocked(delayed,f.input,randomUUID());
 });
 expect(session.createdAt).toBe(postLock.toISOString());
 expect((await pool.query('SELECT created_at FROM council_sessions WHERE id=$1',[session.id])).rows[0].created_at.toISOString()).toBe(postLock.toISOString());
});
