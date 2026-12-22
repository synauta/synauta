// SPDX-License-Identifier: AGPL-3.0-only
import {testSoftware} from './software.js';
import {randomUUID} from 'node:crypto';
import {afterAll,beforeAll,beforeEach,expect,it} from 'vitest';
import pg from 'pg';
import {CompletePost,EventPost,RoomLimits,TaskRequest,type RemoteWork} from '@synauta/contracts';
import {DEFAULT_ROOM_LIMITS} from '@synauta/contracts/defaults';
import {applyMigrations} from '../../src/database.js';
import {RoomStore} from '../../src/store.js';
import {RunnerStore} from '../../src/runner-store.js';
import {chainExecutionSeconds} from '../../src/execution.js';
import {chatCapabilities} from './fixtures.js';

const url=process.env.TEST_DATABASE_URL;
if(!url||!/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname))throw new Error('Dedicated TEST_DATABASE_URL required');
const pool=new pg.Pool({connectionString:url,max:6});
let store:RoomStore,runners:RunnerStore;
beforeAll(()=>applyMigrations(pool));afterAll(()=>pool.end());
beforeEach(async()=>{const owner=(await pool.query("INSERT INTO owners(display_name,auth_identity) VALUES ('Execution fixture',$1) RETURNING id",[randomUUID()])).rows[0];store=new RoomStore(pool,owner.id);runners=new RunnerStore(store);});
async function setup(limits:Record<string,number>={},modern=true) {
  const connection=await runners.create('Synthetic connector'),id=connection.runner.id;
  const model=await store.createModel({name:'Synthetic agent',kind:'agent',adapter:'external-agent',providerRef:'local',model:'fixture',executionTarget:`runner:${id}`});
  const register=(supported:boolean)=>runners.register(id,{protocol:'v1', software:testSoftware,...(supported?{features:['execution-timing' as const]}:{}),instances:[{id:model.id,capabilities:chatCapabilities}],repositoryBindings:[]});
  await register(modern);
  const room=await store.createRoom({title:'Execution fixture',limits});
  const seat=await store.addParticipant(room.id,{modelId:model.id,handle:'agent',displayName:'Agent',position:0});
  const post=()=>store.postMessage(room.id,'@agent Report synthetic status',randomUUID());
  const claim=async()=> (await runners.claim(id,randomUUID())).work;
  const complete=async(work:RemoteWork,status:'succeeded'|'failed'|'cancelled'='succeeded',errorCode?:string)=>runners.complete(id,CompletePost.parse({runId:work.lease.runId,fencingToken:work.lease.fencingToken,status,text:status==='succeeded'?'Synthetic result':'',errorCode}));
  return {id,room,seat,model,register,post,claim,complete};
}
it('keeps existing limits explicit and validates 24-hour boundaries',()=>{
  expect(DEFAULT_ROOM_LIMITS).toMatchObject({maxRunSeconds:3600,maxChainSeconds:14400});
  expect(RoomLimits.parse({...DEFAULT_ROOM_LIMITS,maxRunSeconds:86400,maxChainSeconds:86400}).maxRunSeconds).toBe(86400);
  for(const key of ['maxRunSeconds','maxChainSeconds'])expect(RoomLimits.safeParse({...DEFAULT_ROOM_LIMITS,[key]:86401}).success).toBe(false);
});
it('does not charge queue time or gaps between replies; claim replay keeps the deadline',async()=>{
  const x=await setup({maxRunSeconds:120,maxChainSeconds:180});
  const message=await store.postMessage(x.room.id,'@agent Report',randomUUID());
  await pool.query("UPDATE runs SET created_at=now()-interval '2 days',chain_state=jsonb_set(chain_state,'{startedAt}',to_jsonb($2::text)) WHERE id=$1",[message.runs[0]!.id,new Date(Date.now()-172800000).toISOString()]);
  const key=randomUUID(),w=(await runners.claim(x.id,key)).work!;
  expect(w.limits.maxRunSeconds).toBe(120);expect(w.deadlineReason).toBe('run_timeout');
  expect((await runners.claim(x.id,key)).work?.deadlineAt).toBe(w.deadlineAt);
  await x.complete(w);
  await pool.query("UPDATE runs SET started_at=now()-interval '1 day 30 seconds',finished_at=now()-interval '1 day' WHERE id=$1",[w.lease.runId]);
  // Queue another participant in the same chain without starting a new allowance.
  await pool.query("INSERT INTO runs(room_id,participant_id,trigger_message_id,chain_id,idempotency_key,queue_seq) SELECT room_id,participant_id,trigger_message_id,chain_id,$2,queue_seq+1 FROM runs WHERE id=$1",[w.lease.runId,randomUUID()]);
  await pool.query("UPDATE runs SET chain_state=jsonb_set(chain_state,'{status}','\"active\"') WHERE id=$1",[w.lease.runId]);
  const next=(await x.claim())!;expect(next.limits.maxRunSeconds).toBe(120);
  const view=await store.getRun(w.lease.runId);expect(view.executionSeconds).toBeCloseTo(30,1);expect(view.waitingSeconds).toBeGreaterThan(86000);
});
it('uses cumulative execution as the workflow deadline and preserves its terminal reason',async()=>{
  const x=await setup({maxRunSeconds:120,maxChainSeconds:180});await x.post();const first=(await x.claim())!;await x.complete(first);
  await pool.query("UPDATE runs SET started_at=now()-interval '160 seconds',finished_at=now() WHERE id=$1",[first.lease.runId]);
  await pool.query("INSERT INTO runs(room_id,participant_id,trigger_message_id,chain_id,idempotency_key,queue_seq) SELECT room_id,participant_id,trigger_message_id,chain_id,$2,queue_seq+1 FROM runs WHERE id=$1",[first.lease.runId,randomUUID()]);
  await pool.query("UPDATE runs SET chain_state=jsonb_set(chain_state,'{status}','\"active\"') WHERE id=$1",[first.lease.runId]);
  const next=(await x.claim())!;expect(next.limits.maxRunSeconds).toBeCloseTo(20,0);expect(next.deadlineReason).toBe('chain_duration_limit');
  await pool.query("UPDATE runs SET deadline_at=now()-interval '1 millisecond' WHERE id=$1",[next.lease.runId]);
  await x.complete(next,'cancelled','runner_cancelled');
  expect(await store.getRun(next.lease.runId)).toMatchObject({status:'failed',errorCode:'chain_duration_limit'});
  await store.continueChain(x.room.id,(await store.getRun(next.lease.runId)).chainId,randomUUID());
  const state=(await pool.query('SELECT chain_state FROM runs WHERE id=$1',[first.lease.runId])).rows[0].chain_state;
  expect(state.executionBase).toBeGreaterThanOrEqual(159);
});
it('preserves the last legacy Continue boundary when upgrading a chain without an execution baseline',async()=>{
  const x=await setup({maxRunSeconds:120,maxChainSeconds:180});await x.post();const first=(await x.claim())!;await x.complete(first);
  await pool.query("UPDATE runs SET started_at=now()-interval '400 seconds',finished_at=now()-interval '100 seconds',chain_state=jsonb_set(jsonb_set(chain_state-'executionBase','{status}','\"active\"'),'{startedAt}',to_jsonb($2::text)) WHERE id=$1",[first.lease.runId,new Date(Date.now()-60000).toISOString()]);
  await pool.query("INSERT INTO runs(room_id,participant_id,trigger_message_id,chain_id,idempotency_key,queue_seq) SELECT room_id,participant_id,trigger_message_id,chain_id,$2,queue_seq+1 FROM runs WHERE id=$1",[first.lease.runId,randomUUID()]);
  const next=(await x.claim())!;expect(next.limits.maxRunSeconds).toBe(120);
  const baseline=Number((await pool.query('SELECT chain_state FROM runs WHERE id=$1',[first.lease.runId])).rows[0].chain_state.executionBase);expect(baseline).toBeCloseTo(300,0);
  await x.complete(next);
  expect(Number((await pool.query('SELECT chain_state FROM runs WHERE id=$1',[first.lease.runId])).rows[0].chain_state.executionBase)).toBe(baseline);
});
it('does not replace an owner stop with a generic connector cancellation or timeout',async()=>{
  const x=await setup();await x.post();const w=(await x.claim())!;await store.stopRun(w.lease.runId);
  await runners.control(x.id,{runnerId:x.id,leases:[{runId:w.lease.runId,fencingToken:w.lease.fencingToken}]});
  await x.complete(w,'cancelled','runner_cancelled');
  expect(await store.getRun(w.lease.runId)).toMatchObject({status:'cancelled',errorCode:'owner_stopped'});
});
it('preserves an already elapsed deadline when Stop wins the race with heartbeat',async()=>{
  const x=await setup();await x.post();const w=(await x.claim())!;
  await pool.query("UPDATE runs SET deadline_at=now()-interval '1 millisecond' WHERE id=$1",[w.lease.runId]);
  await store.stopRun(w.lease.runId);await x.complete(w,'cancelled','runner_cancelled');
  expect(await store.getRun(w.lease.runId)).toMatchObject({status:'failed',errorCode:'run_timeout'});
  expect((await store.listChains(x.room.id))[0]?.reason).toBe('run_timeout');
});
it('caps lost-connection accounting at the lease instead of the later recovery sweep',async()=>{
  const x=await setup();await x.post();const w=(await x.claim())!;
  await pool.query("UPDATE runs SET started_at=now()-interval '120 seconds',lease_expires_at=now()-interval '60 seconds' WHERE id=$1",[w.lease.runId]);
  const run=await store.getRun(w.lease.runId);expect(run.executionSeconds).toBeCloseTo(60,1);
  expect(await chainExecutionSeconds(pool,run.chainId)).toBeCloseTo(60,1);
  await store.recoverExpired();expect(await chainExecutionSeconds(pool,run.chainId)).toBeCloseTo(60,1);
});
it('counts in-session ACP permission waits and preserves consumed time when limits increase',async()=>{
  const x=await setup({maxRunSeconds:120,maxChainSeconds:180});
  await runners.register(x.id,{protocol:'v1', software:testSoftware,features:['execution-timing','work-status'],instances:[{id:x.model.id,capabilities:chatCapabilities}],repositoryBindings:[]});
  await x.post();const w=(await x.claim())!;
  await pool.query("UPDATE runs SET started_at=now()-interval '12 seconds' WHERE id=$1",[w.lease.runId]);
  await runners.event(x.id,EventPost.parse({runId:w.lease.runId,fencingToken:w.lease.fencingToken,sequence:1,event:{type:'work_status',state:'awaiting_permission',summary:'Awaiting an in-session permission choice'}}));
  const before=await store.getRun(w.lease.runId);expect(before.executionSeconds).toBeGreaterThanOrEqual(12);
  await store.updateRoom(x.room.id,{limits:{...x.room.limits,maxRunSeconds:3600,maxChainSeconds:14400}});
  expect((await store.getRun(w.lease.runId)).executionSeconds).toBeGreaterThanOrEqual(before.executionSeconds!);
  expect((await store.listChains(x.room.id))[0]?.limits.maxChainSeconds).toBe(180);
  await store.updateRoom(x.room.id,{limits:{...x.room.limits,maxChainSeconds:10}});await x.complete(w,'cancelled','server_cancelled');
  expect(await store.getRun(w.lease.runId)).toMatchObject({status:'cancelled',errorCode:'limits_tightened'});
});
it.each(['owner_stopped','run_timeout'] as const)('retains %s when no terminal acknowledgement arrives',async(code)=>{
  const x=await setup();await x.post();const w=(await x.claim())!;
  if(code==='owner_stopped')await store.stopRun(w.lease.runId);
  else await pool.query("UPDATE runs SET deadline_at=now()-interval '3 seconds' WHERE id=$1",[w.lease.runId]);
  await pool.query("UPDATE runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1",[w.lease.runId]);
  await store.recoverExpired();
  expect(await store.getRun(w.lease.runId)).toMatchObject({status:'interrupted',errorCode:code});
  expect((await store.history(x.room.id)).messages.at(-1)?.body).toContain('outcome is unknown');
});
it('keeps heartbeat-triggered workflow exhaustion distinct from an owner cancellation',async()=>{
  const x=await setup({maxRunSeconds:120,maxChainSeconds:60});await x.post();const w=(await x.claim())!;
  expect(w.deadlineReason).toBe('chain_duration_limit');
  await pool.query("UPDATE runs SET deadline_at=now()-interval '1 millisecond' WHERE id=$1",[w.lease.runId]);
  const control=await runners.control(x.id,{runnerId:x.id,leases:[{runId:w.lease.runId,fencingToken:w.lease.fencingToken}]});
  expect(control.cancellations).toContain(w.lease.runId);
  await x.complete(w,'cancelled','server_cancelled');
  expect(await store.getRun(w.lease.runId)).toMatchObject({status:'failed',errorCode:'chain_duration_limit'});
});
it('keeps long work queued for legacy connectors, then admits after capability negotiation',async()=>{
  const x=await setup({},false);const m=await x.post();expect(await x.claim()).toBeNull();
  expect(await store.getRun(m.runs[0]!.id)).toMatchObject({status:'queued',startedAt:null,errorCode:'runner_upgrade_required',executionSeconds:0});
  await x.register(true);expect((await x.claim())?.limits.maxRunSeconds).toBe(3600);
  const legacy=await setup({maxRunSeconds:600,maxChainSeconds:3600},false);await legacy.post();const w=(await legacy.claim())!;expect(w).not.toHaveProperty('deadlineReason');expect(w).not.toHaveProperty('features');
});
it('does not replenish a scheduled task family execution budget on retry',async()=>{
  const x=await setup({maxRunSeconds:120,maxChainSeconds:180});
  const task=await store.tasks.create(x.room.id,{request:TaskRequest.parse({title:'Synthetic task',instructions:'Report',participantId:x.seat.id})},randomUUID());
  const w=(await x.claim())!;await x.complete(w);
  await pool.query("UPDATE runs SET started_at=now()-interval '200 seconds',finished_at=now() WHERE id=$1",[w.lease.runId]);
  await store.tasks.action(x.room.id,task.id,'retry',randomUUID());expect(await x.claim()).toBeNull();
  expect((await store.tasks.detail(x.room.id,task.id,{limit:50})).task.reason).toContain('duration');
});
it('keeps an unsupported scheduled task outside execution and expires its start window',async()=>{
  const x=await setup({},false);
  const task=await store.tasks.create(x.room.id,{request:TaskRequest.parse({title:'Synthetic task',instructions:'Report',participantId:x.seat.id})},randomUUID());
  expect(await x.claim()).toBeNull();expect(await x.claim()).toBeNull();
  const detail=await store.tasks.detail(x.room.id,task.id,{limit:50});
  expect(detail.task).toMatchObject({state:'waiting',reason:'runner_upgrade_required',active:true});expect(detail.attempts).toHaveLength(0);
  expect(await store.listRuns(x.room.id)).toHaveLength(0);
  await pool.query("UPDATE tasks SET start_by=now()-interval '1 second' WHERE id=$1",[task.id]);await store.tasks.tick();
  expect((await store.tasks.detail(x.room.id,task.id,{limit:50})).task).toMatchObject({state:'missed',reason:'start_window_expired',active:false});
});
