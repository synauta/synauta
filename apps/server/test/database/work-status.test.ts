// SPDX-License-Identifier: AGPL-3.0-only
import {testSoftware} from './software.js';
import {randomUUID} from 'node:crypto';
import {afterAll,beforeAll,beforeEach,expect,it} from 'vitest';
import pg from 'pg';
import {CompletePost,EventPost,TaskRequest} from '@synauta/contracts';
import {applyMigrations} from '../../src/database.js';
import {ProtocolRoomStore,chatCapabilities} from './fixtures.js';
import {RunnerStore} from '../../src/runner-store.js';
import {workStatus} from '../../src/work-status.js';
const url=process.env.TEST_DATABASE_URL;
if(!url||!/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname))throw new Error('Dedicated TEST_DATABASE_URL required');
const pool=new pg.Pool({connectionString:url,max:6});let store:ProtocolRoomStore,runners:RunnerStore;
beforeAll(()=>applyMigrations(pool));afterAll(()=>pool.end());
beforeEach(async()=>{const o=await pool.query("INSERT INTO owners(display_name,auth_identity) VALUES ('Work status test',$1) RETURNING id",[randomUUID()]);store=new ProtocolRoomStore(pool,o.rows[0].id);runners=new RunnerStore(store);});
async function setup(supported=true) {
 const room=await store.createRoom({title:'Status fixture',mode:'human_only',limits:{maxRunSeconds:600,maxChainSeconds:3600}}),model=await store.createModel({name:'Agent',providerRef:'mock',model:'a'}),runner=model.executionTarget.slice(7);
 const seat=await store.addParticipant(room.id,{modelId:model.id,handle:'agent',displayName:'Agent',position:0});
 await runners.register(runner,{protocol:'v1', software:testSoftware,...(supported?{features:['work-status' as const]}:{}),instances:[{id:model.id,capabilities:chatCapabilities}],repositoryBindings:[]});
 const task=await store.tasks.create(room.id,{request:TaskRequest.parse({title:'Work',instructions:'Test progress',participantId:seat.id})},randomUUID());const work=(await runners.claim(runner,randomUUID())).work!;
 const report=(sequence:number,summary='Waiting for owner input',fence=work.lease.fencingToken)=>runners.event(runner,EventPost.parse({runId:work.lease.runId,fencingToken:fence,sequence,event:{type:'work_status',state:'blocked',summary}}));
 return {room,runner,task,work,report};
}
it('stores explicit public reports separately from task state and heartbeat, with receipt freshness',async()=>{
 const {room,work,task,report}=await setup();await report(1,'Inspect '+['','Users','example','private.txt'].join('/')+' token=fixture-secret sk-fixture123456');await report(1,'Ignored replay');
 let [status]=await workStatus(store,room.id);expect(status).toMatchObject({taskId:task.id,supported:true,active:true,report:{state:'blocked',stale:false}});expect(status!.report!.summary).not.toMatch(/example|fixture/);
 expect((await store.tasks.detail(room.id,task.id,{limit:50})).task.state).toBe('running');
 await pool.query("UPDATE runs SET work_reported_at=now()-interval '2 minutes' WHERE id=$1",[work.lease.runId]);[status]=await workStatus(store,room.id);expect(status!.report!.stale).toBe(true);expect(status!.active).toBe(true);
});
it('rejects unsupported, stale, out-of-order, cancelled and terminal reports',async()=>{
 const legacy=await setup(false);await expect(legacy.report(1)).rejects.toMatchObject({code:'work_status_unavailable'});
 const x=await setup();await expect(x.report(1,'Stale fence',999)).rejects.toMatchObject({code:'stale_lease'});await expect(x.report(2)).rejects.toMatchObject({code:'event_gap'});await x.report(1);
 await store.stopRun(x.work.lease.runId);await expect(x.report(2)).rejects.toMatchObject({code:'work_status_unavailable'});
 const y=await setup();await runners.complete(y.runner,CompletePost.parse({runId:y.work.lease.runId,fencingToken:y.work.lease.fencingToken,status:'succeeded',text:'Done'}));await expect(y.report(1)).rejects.toMatchObject({code:'stale_lease'});
});
it('does not expose another owner room status',async()=>{const x=await setup();const other=new ProtocolRoomStore(pool,randomUUID());await expect(workStatus(other,x.room.id)).rejects.toMatchObject({code:'room_not_found'});});

it('keeps the running report ahead of newer queued work and accepts reply events after report cap',async()=>{
 const x=await setup();await x.report(1);await store.postMessage(x.room.id,'@agent Another request',randomUUID());
 expect((await workStatus(store,x.room.id))[0]!.runId).toBe(x.work.lease.runId);
 for(let sequence=2;sequence<=121;sequence++)await x.report(sequence);
 await runners.event(x.runner,EventPost.parse({runId:x.work.lease.runId,fencingToken:x.work.lease.fencingToken,sequence:122,event:{type:'delta',text:'Final reply still streams'}}));
 expect((await pool.query("SELECT count(*)::int AS n FROM run_events WHERE run_id=$1 AND type='work_status'",[x.work.lease.runId])).rows[0].n).toBe(120);
});

it('marks queued runs on a refused connector without changing the active run', async () => {
  const {room, runner, work} = await setup();
  const queued = await store.postMessage(room.id, '@agent Another request', randomUUID());
  await expect(runners.refuseVersion(runner)).rejects.toMatchObject({code:'runner_unsupported'});
  const statuses = await workStatus(store, room.id);
  expect(statuses.find(s => s.runId === work.lease.runId)?.upgradeConnector).toBeUndefined();
  expect(statuses.find(s => s.runId === queued.runs[0]!.id)?.upgradeConnector).toBe('Synthetic external connection');
});
