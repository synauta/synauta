// SPDX-License-Identifier: AGPL-3.0-only
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll,beforeAll,beforeEach,expect,it } from 'vitest';
import pg from 'pg';
import { CompletePost,HandoffRequest,RunnerWork,ScheduleDefinition,TaskRequest,type RemoteWork,type Handoff } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ProtocolRoomStore,chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';

const url=process.env.TEST_DATABASE_URL;
if(!url||!/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname))throw new Error('Dedicated TEST_DATABASE_URL required');
const pool=new pg.Pool({connectionString:url,max:8});let store:ProtocolRoomStore;let runners:RunnerStore;
beforeAll(()=>applyMigrations(pool));afterAll(()=>pool.end());
beforeEach(async()=>{const o=await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Handoff test',$1) RETURNING id",[randomUUID()]);store=new ProtocolRoomStore(pool,o.rows[0]!.id);runners=new RunnerStore(store);});
async function setup(limits:Record<string,number>={}) {
  const room=await store.createRoom({title:'Synthetic handoff room',mode:'collaborative',limits});
  const a=await store.createModel({name:'A',providerRef:'mock',model:'a'}),b=await store.createModel({name:'B',providerRef:'mock',model:'b'});
  const alpha=await store.addParticipant(room.id,{modelId:a.id,handle:'alpha',displayName:'Alpha',position:0}),beta=await store.addParticipant(room.id,{modelId:b.id,handle:'beta',displayName:'Beta',position:1});
  for(const m of [a,b])await runners.register(m.executionTarget.slice(7),{protocol:'v1', software:testSoftware,features:['task-handoff','execution-timing'],instances:[{id:m.id,capabilities:chatCapabilities}],repositoryBindings:[]});
  const request=TaskRequest.parse({title:'Create a proposal',instructions:'Prepare a synthetic proposal and request review.',participantId:alpha.id});
  return {room,a,b,alpha,beta,request};
}
const handoff=(target='beta'):Handoff=>HandoffRequest.parse({requestId:randomUUID(),target,title:'Review proposal',instructions:'Review the synthetic proposal.',expectedResult:'A review report'});
const claim=async (id:string)=>(await runners.claim(id.slice(7),randomUUID())).work!;
const finish=async (w:RemoteWork,handoffs?:Handoff[])=>{const data=CompletePost.parse({runId:w.lease.runId,fencingToken:w.lease.fencingToken,status:'succeeded',text:'Synthetic work result',...(handoffs?{handoffs}:{})});return runners.complete(w.instance.executionTarget.slice(7),data);};
const detail=(room:string,id:string)=>store.tasks.detail(room,id,{limit:50});
it('negotiates optional work features without changing legacy claim payloads',async()=>{
  const {room,a,request}=await setup({maxRunSeconds:600,maxChainSeconds:3600});await runners.register(a.executionTarget.slice(7),{protocol:'v1', software:testSoftware,instances:[{id:a.id,capabilities:chatCapabilities}],repositoryBindings:[]});
  await store.tasks.create(room.id,{request},randomUUID());const w=await claim(a.executionTarget);
  expect(w).not.toHaveProperty('features');expect(w).not.toHaveProperty('task');expect(RunnerWork.omit({features:true,task:true}).parse(w)).toEqual(w);
  await finish(w,[handoff()]);expect((await store.tasks.list(room.id,'tasks',{limit:50})).items).toHaveLength(1);
});
it('commits one same-room child with its source reply and keeps the parent active until the child reply',async()=>{
  const {room,a,b,request}=await setup();const parent=await store.tasks.create(room.id,{request},randomUUID());const w=await claim(a.executionTarget);expect(w.task?.id).toBe(parent.id);
  const h=handoff();await finish(w,[h]);await finish(w,[h]);
  const p=await detail(room.id,parent.id);expect(p.task).toMatchObject({state:'running',reason:'waiting_for_child',active:true});expect(p.children).toHaveLength(1);const child=p.children[0]!;
  expect(child).toMatchObject({parentTaskId:parent.id,rootTaskId:parent.id,depth:1});expect(child.messageIds).toHaveLength(1);
  const cw=await claim(b.executionTarget);expect(cw.task?.parentId).toBe(parent.id);expect(JSON.stringify(cw.context)).toContain('Synthetic work result');await finish(cw);
  expect((await detail(room.id,parent.id)).task).toMatchObject({state:'reply_received',active:false});
  await store.tasks.action(room.id,parent.id,'complete',randomUUID());await expect(store.tasks.action(room.id,child.id,'retry',randomUUID())).rejects.toMatchObject({code:'task_family_closed'});
});
it('rejects cross-room/self targets and mode changes visibly without creating child work',async()=>{
  const {room,a,request}=await setup();const parent=await store.tasks.create(room.id,{request},randomUUID());const w=await claim(a.executionTarget);await store.updateRoom(room.id,{mode:'human_only'});await finish(w,[handoff('alpha'),handoff('not-here')]);
  const p=await detail(room.id,parent.id);expect(p.children).toHaveLength(0);expect(p.task.state).toBe('needs_attention');expect(p.events.filter(e=>e.type==='handoff_rejected')).toHaveLength(2);
});
it('cancelled or expired turns cannot delegate, and parent cancellation cancels waiting descendants',async()=>{
  const {room,a,request}=await setup();const first=await store.tasks.create(room.id,{request},randomUUID());const w=await claim(a.executionTarget);await store.tasks.action(room.id,first.id,'cancel',randomUUID());await finish(w,[handoff()]);expect((await detail(room.id,first.id)).children).toHaveLength(0);
  const second=await store.tasks.create(room.id,{request},randomUUID());const w2=await claim(a.executionTarget);await finish(w2,[handoff()]);await store.tasks.action(room.id,second.id,'cancel',randomUUID());const p=await detail(room.id,second.id);expect(p.task.state).toBe('cancelled');expect(p.children[0]!.state).toBe('cancelled');
  const third=await store.tasks.create(room.id,{request},randomUUID());const w3=await claim(a.executionTarget);await pool.query("UPDATE runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1",[w3.lease.runId]);await expect(finish(w3,[handoff()])).rejects.toMatchObject({code:'stale_lease'});expect((await detail(room.id,third.id)).children).toHaveLength(0);
});
it('retains cumulative invocation limits across child retries and prevents duplicate parent delegation',async()=>{
  const {room,a,b,request}=await setup({maxInvocations:2});const p=await store.tasks.create(room.id,{request},randomUUID());await finish(await claim(a.executionTarget),[handoff()]);const child=(await detail(room.id,p.id)).children[0]!;await finish(await claim(b.executionTarget));
  await expect(store.tasks.action(room.id,p.id,'retry',randomUUID())).rejects.toMatchObject({code:'retry_child_or_create_task'});
  await store.tasks.action(room.id,child.id,'retry',randomUUID());expect(await claim(b.executionTarget)).toBeNull();expect((await detail(room.id,child.id)).task).toMatchObject({state:'needs_attention',active:false});expect((await detail(room.id,p.id)).task.active).toBe(false);
});
it('reacquires the root schedule slot for descendant retry and rejects overlap with a newer cycle',async()=>{
  const {room,a,b,request}=await setup();const s=await store.tasks.saveSchedule(room.id,null,ScheduleDefinition.parse({request,calendar:{kind:'daily',timezone:'UTC',time:'09:00'}}),randomUUID());const root=await store.tasks.create(room.id,{scheduleId:s.id},randomUUID());await finish(await claim(a.executionTarget),[handoff()]);const child=(await detail(room.id,root.id)).children[0]!;await finish(await claim(b.executionTarget));
  const next=await store.tasks.create(room.id,{scheduleId:s.id},randomUUID());await expect(store.tasks.action(room.id,child.id,'retry',randomUUID())).rejects.toMatchObject({code:'schedule_task_active'});await store.tasks.action(room.id,next.id,'cancel',randomUUID());
  await store.tasks.action(room.id,child.id,'retry',randomUUID());expect((await detail(room.id,root.id)).task.active).toBe(true);await expect(store.tasks.create(room.id,{scheduleId:s.id},randomUUID())).rejects.toMatchObject({code:'schedule_task_active'});
});
it('limits family breadth and depth without replenishing allowance by creating children',async()=>{
  const {room,a,b,request}=await setup({maxFollowups:2});const root=await store.tasks.create(room.id,{request},randomUUID());await finish(await claim(a.executionTarget),[handoff(),handoff(),handoff()]);const p=await detail(room.id,root.id);expect(p.children).toHaveLength(2);expect(p.events.some(e=>e.type==='handoff_rejected'&&e.detail.reason==='handoff_limit')).toBe(true);
  await finish(await claim(b.executionTarget),[handoff('alpha')]);expect((await detail(room.id,p.children[0]!.id)).children).toHaveLength(0);
});
it('never resets the active-time allowance when a child waits offline',async()=>{
  const {room,a,b,request}=await setup({maxChainSeconds:2});const root=await store.tasks.create(room.id,{request},randomUUID());const w=await claim(a.executionTarget);await finish(w,[handoff()]);await pool.query("UPDATE runs SET started_at=finished_at-interval '3 seconds' WHERE id=$1",[w.lease.runId]);expect(await claim(b.executionTarget)).toBeNull();const p=await detail(room.id,root.id);expect(p.children[0]!.state).toBe('needs_attention');expect(p.task.active).toBe(false);
});

it('retains completed run estimates across child chains and narrows current room limits',async()=>{
  const {room,a,b,request}=await setup({maxChainCostUsd:1});
  await pool.query("UPDATE participant_templates SET estimated_run_cost_usd=0.6,billing='metered' WHERE id=ANY($1::uuid[])",[[a.id,b.id]]);
  const root=await store.tasks.create(room.id,{request},randomUUID());await finish(await claim(a.executionTarget),[handoff()]);
  expect(await claim(b.executionTarget)).toBeNull();expect((await detail(room.id,root.id)).children[0]!.reason).toBe('task_family_cost_limit');
  const next=await setup({maxInvocations:4,maxFollowups:4});const task=await store.tasks.create(next.room.id,{request:next.request},randomUUID());await finish(await claim(next.a.executionTarget),[handoff()]);
  await store.updateRoom(next.room.id,{limits:{...next.room.limits,maxInvocations:1,maxFollowups:0}});
  expect(await claim(next.b.executionTarget)).toBeNull();expect((await detail(next.room.id,task.id)).children[0]!.reason).toBe('task_family_invocation_limit');
});

it('holds a cancelled root schedule slot until its running descendant stops',async()=>{
 const {room,a,b,request}=await setup();const schedule=await store.tasks.saveSchedule(room.id,null,ScheduleDefinition.parse({request,calendar:{kind:'daily',timezone:'UTC',time:'09:00'}}),randomUUID());const parent=await store.tasks.create(room.id,{scheduleId:schedule.id},randomUUID());
 await finish(await claim(a.executionTarget),[handoff()]);const child=await claim(b.executionTarget);
 await store.tasks.action(room.id,parent.id,'cancel',randomUUID());expect((await detail(room.id,parent.id)).task).toMatchObject({state:'cancelled',reason:'cancellation_pending',active:true});
 await expect(store.tasks.create(room.id,{scheduleId:schedule.id},randomUUID())).rejects.toMatchObject({code:'schedule_task_active'});
 await runners.complete(b.executionTarget.slice(7),CompletePost.parse({runId:child.lease.runId,fencingToken:child.lease.fencingToken,status:'cancelled'}));expect((await detail(room.id,parent.id)).task.active).toBe(false);
 expect((await store.tasks.create(room.id,{scheduleId:schedule.id},randomUUID())).active).toBe(true);
});
