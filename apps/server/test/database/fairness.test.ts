// SPDX-License-Identifier: AGPL-3.0-only
import {testSoftware} from './software.js';
import {randomUUID} from 'node:crypto';
import {beforeAll,beforeEach,afterAll,it,expect,vi} from 'vitest';
import pg from 'pg';
import {CompletePost,TaskRequest,type RemoteWork} from '@synauta/contracts';
import {applyMigrations} from '../../src/database.js';
import {admissionLock} from '../../src/admission.js';
import {RoomStore} from '../../src/store.js';
import {RunnerStore} from '../../src/runner-store.js';
import {chatCapabilities} from './fixtures.js';
const url=process.env.TEST_DATABASE_URL;
if(!url||!/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname))throw new Error('Dedicated test database required');
const pool=new pg.Pool({connectionString:url,max:12});let store:RoomStore;
beforeAll(()=>applyMigrations(pool));afterAll(()=>pool.end());
beforeEach(async()=>{const owner=(await pool.query("INSERT INTO owners(display_name,auth_identity) VALUES ('Fairness fixture',$1) RETURNING id",[randomUUID()])).rows[0];store=new RoomStore(pool,owner.id);});
async function connection(maximum=1,binding?:{id:string;name:string}) {
  const runners=new RunnerStore(store),created=await runners.create('Fixture'),id=created.runner.id;
  const model=await store.createModel({name:'Fixture agent',providerRef:'external',model:'fixture',executionTarget:`runner:${id}`});
  await runners.register(id,{protocol:'v1', software:testSoftware,features:['execution-timing','concurrent-execution','admission-readiness'],instances:[{id:model.id,capabilities:chatCapabilities}],repositoryBindings:binding?[binding]:[],capacity:{mappingRevision:randomUUID(),connector:maximum,agents:[{id:model.id,maximum,verified:maximum,repositoryBindingIds:binding?[binding.id]:[]}]}});
  const room=async(bound=true)=>{
    const r=await store.createRoom({title:'Fair room',repositoryBindingId:bound?binding?.id??null:null});
    const seat=await store.addParticipant(r.id,{modelId:model.id,handle:'agent',displayName:'Agent',position:0});return {...r,seat};
  };
  return {id,model,room,claim:async(key=randomUUID())=>(await new RunnerStore(store).claim(id,key)).work,complete:async(w:RemoteWork)=>new RunnerStore(store).complete(id,CompletePost.parse({runId:w.lease.runId,fencingToken:w.lease.fencingToken,status:'succeeded',text:'Fixture result',quiescent:true}))};
}
const age=(n:number)=>new Date(Date.UTC(2026,0,1,0,0,n));
async function ordinary(roomId:string,n:number) {
  const result=await store.postMessage(roomId,'@agent Ordinary request',randomUUID());
  await pool.query('UPDATE runs SET created_at=$2 WHERE trigger_message_id=$1',[result.message.id,age(n)]);return result.message.id;
}
async function task(room:{id:string;seat:{id:string}},n:number){
  const t=await store.tasks.create(room.id,{request:TaskRequest.parse({participantId:room.seat.id,title:'Due request',instructions:'Report once'})},randomUUID());
  await pool.query("UPDATE tasks SET due_at=$2,start_by=clock_timestamp()+interval '1 day' WHERE id=$1",[t.id,age(n)]);return t;
}
const round=async()=> (await pool.query('SELECT * FROM admission_rounds WHERE owner_id=$1',[store.ownerId])).rows[0];
it('compares original request ages rather than room creation or request type',async()=>{
  const a=await connection(),oldRoom=await a.room(),newRoom=await a.room();
  await ordinary(oldRoom.id,20);const t=await task(newRoom,10);
  const first=(await a.claim())!;expect(first.roomId).toBe(newRoom.id);expect(first.task?.id).toBe(t.id);await a.complete(first);
  expect((await a.claim())?.roomId).toBe(oldRoom.id);
});
it('preserves ordinary FIFO while an earlier due task precedes the later ordinary head and its recipients remain ordered',async()=>{
  const a=await connection(),r=await a.room(),peer=await store.addParticipant(r.id,{modelId:a.model.id,handle:'peer',displayName:'Peer',position:1});
  const first=await ordinary(r.id,20),second=await ordinary(r.id,10);
  const t=await store.tasks.create(r.id,{request:TaskRequest.parse({participantId:r.seat.id,participantIds:[r.seat.id,peer.id],title:'Earlier due fan-out',instructions:'Report once'})},randomUUID());
  await pool.query("UPDATE tasks SET due_at=$2,start_by=clock_timestamp()+interval '1 day' WHERE id=$1",[t.id,age(5)]);
  const one=(await a.claim())!;expect(one.participantId).toBe(r.seat.id);expect(one.task?.id).toBe(t.id);await a.complete(one);
  const two=(await a.claim())!;expect(two.participantId).toBe(peer.id);expect(two.task?.id).toBe(t.id);await a.complete(two);
  const three=(await a.claim())!;expect(three.context.triggerMessageId).toBe(first);await a.complete(three);expect((await a.claim())?.context.triggerMessageId).toBe(second);
});
it('persists one turn per room across restart and idempotent competing claims',async()=>{
  const a=await connection(),r=await a.room(),s=await a.room();await ordinary(r.id,1);await ordinary(r.id,2);await ordinary(s.id,30);
  const key=randomUUID(),first=(await a.claim(key))!;expect((await a.claim(key))?.lease).toEqual(first.lease);const state=await round();expect(state.pending).toHaveLength(1);await a.complete(first);
  store=new RoomStore(pool,store.ownerId);
  const second=(await a.claim())!;expect(second.roomId).toBe(s.id);expect((await round()).round).toBe(state.round);await a.complete(second);
  expect((await a.claim())?.roomId).toBe(r.id);expect((await round()).round).toBe(state.round+1);
});
it('admits a newly eligible room only in the next round while retaining its original age',async()=>{
  const a=await connection(),r=await a.room(),s=await a.room(),newcomer=await a.room();await ordinary(r.id,10);await ordinary(r.id,11);await ordinary(s.id,20);
  const first=(await a.claim())!;await a.complete(first);await task(newcomer,1);
  const second=(await a.claim())!;expect(second.roomId).toBe(s.id);await a.complete(second);
  expect((await a.claim())?.roomId).toBe(newcomer.id);
});
it('does not let sustained manual work starve due tasks or sustained due tasks starve ordinary work',async()=>{
  const a=await connection(),manual=await a.room(),scheduled=await a.room();
  await ordinary(manual.id,1);await ordinary(manual.id,2);await task(scheduled,10);await task(scheduled,11);
  const seen:string[]=[];
  for(let i=0;i<8;i++){
    const w=(await a.claim())!;seen.push(w.roomId);await a.complete(w);
    if(w.roomId===manual.id)await ordinary(manual.id,3+i);else await task(scheduled,12+i);
  }
  for(let i=0;i<8;i+=2)expect(new Set(seen.slice(i,i+2))).toEqual(new Set([manual.id,scheduled.id]));
});
it('skips held repositories without reserving resources and resumes their unserved turn after release',async()=>{
  const binding=await store.admission.createBinding('Shared fixture'),a=await connection(3,binding),r=await a.room(),s=await a.room(),free=await a.room(false);
  await ordinary(r.id,1);await ordinary(s.id,2);await ordinary(free.id,3);await ordinary(free.id,4);
  const one=(await a.claim())!,two=(await a.claim())!;expect(two.roomId).toBe(free.id);expect(await a.claim()).toBeNull();
  expect((await store.listRuns(s.id))[0]?.errorCode).toBe('waiting_for_repository');await a.complete(one);
  expect((await a.claim())?.roomId).toBe(s.id);expect(await store.admission.holds()).toHaveLength(2);
});
it('shares round progress between connectors and isolates it between owners',async()=>{
  const a=await connection(),b=await connection(),r=await a.room(),s=await b.room();await ordinary(r.id,1);await ordinary(r.id,2);await ordinary(s.id,10);
  const first=(await a.claim())!;await a.complete(first);expect(await a.claim()).toBeNull();expect((await store.listRuns(r.id)).find(q=>q.status==='queued')?.errorCode).toBe('waiting_for_fair_turn');
  const second=(await b.claim())!;expect(second.roomId).toBe(s.id);expect((await a.claim())?.roomId).toBe(r.id);
  const other=(await pool.query("INSERT INTO owners(display_name,auth_identity) VALUES ('Other fixture',$1) RETURNING id",[randomUUID()])).rows[0];
  const isolated=new RoomStore(pool,other.id);expect(await isolated.claim(30,{runnerId:a.id,requestId:randomUUID()})).toBeNull();expect((await pool.query('SELECT * FROM admission_rounds WHERE owner_id=$1',[other.id])).rowCount).toBe(0);
});
it('keeps other connectors working while an online connector drains, then restores its original priority',async()=>{
  const a=await connection(3),b=await connection(3),busy=await b.room(),waiting=await b.room(),free=await a.room();
  await ordinary(busy.id,0);const running=(await b.claim())!;
  await ordinary(free.id,1);await ordinary(free.id,2);await ordinary(free.id,3);await task(waiting,10);
  const first=(await a.claim())!;await a.complete(first);expect(await a.claim()).toBeNull();
  const runners=new RunnerStore(store);
  await runners.control(b.id,{runnerId:b.id,leases:[],acceptingWork:false});
  await runners.control(b.id,{runnerId:b.id,leases:[{runId:running.lease.runId,fencingToken:running.lease.fencingToken}]});
  expect((await runners.list()).find(r=>r.id===b.id)).toMatchObject({online:true,acceptingWork:false});
  expect((await store.tasks.list(waiting.id,'tasks',{limit:20})).items[0]).toMatchObject({reason:'connector_draining'});
  const second=(await a.claim())!;expect(second.roomId).toBe(free.id);expect(await b.claim()).toBeNull();await a.complete(second);
  await runners.control(b.id,{runnerId:b.id,leases:[],acceptingWork:true});
  const third=(await a.claim())!;await a.complete(third);expect((await b.claim())?.roomId).toBe(waiting.id);
});
it('ignores future due work and expired start windows without spending a round turn',async()=>{
  const a=await connection(),r=await a.room();const future=await task(r,1),expired=await task(r,2);
  await pool.query("UPDATE tasks SET due_at=clock_timestamp()+interval '1 day',start_by=clock_timestamp()+interval '2 days' WHERE id=$1",[future.id]);
  await pool.query('UPDATE tasks SET start_by=now() WHERE id=$1',[expired.id]);expect(await a.claim()).toBeNull();expect(await store.listRuns(r.id)).toHaveLength(0);expect((await round()).round).toBe(0);
  await pool.query('UPDATE tasks SET due_at=$2 WHERE id=$1',[future.id,age(1)]);expect((await a.claim())?.task?.id).toBe(future.id);
});
it('uses stable room and request IDs to break identical age ties',async()=>{
  const a=await connection(),r=await a.room(),s=await a.room();await ordinary(r.id,1);await ordinary(s.id,1);
  const expected=[r.id,s.id].sort();const first=(await a.claim())!;expect(first.roomId).toBe(expected[0]);await a.complete(first);expect((await a.claim())?.roomId).toBe(expected[1]);
  const fresh=await a.room(),t1=await task(fresh,2),t2=await task(fresh,2);const active=(await store.admission.holds())[0]!;
  await new RunnerStore(store).complete(a.id,CompletePost.parse({runId:active.runId,fencingToken:1,status:'succeeded',text:'Done',quiescent:true}));
  expect((await a.claim())?.task?.id).toBe([t1.id,t2.id].sort()[0]);
});
it('rolls back round progress with an allocation failure',async()=>{
  const a=await connection(),r=await a.room(),s=await a.room();await ordinary(r.id,1);await ordinary(s.id,2);
  const spy=vi.spyOn(store.admission,'allocate').mockRejectedValueOnce(new Error('Synthetic transaction failure'));
  await expect(a.claim()).rejects.toThrow('Synthetic transaction failure');spy.mockRestore();expect(await round()).toBeUndefined();expect(await store.admission.holds()).toHaveLength(0);
  expect((await a.claim())?.roomId).toBe(r.id);
});
it('reports actual start and delay independently of execution allowance',async()=>{
  const a=await connection(),r=await a.room(),t=await task(r,1);const w=(await a.claim())!;
  const detail=await store.tasks.detail(r.id,t.id,{limit:50});expect(detail.attempts[0]!.startedAt).toBeTruthy();expect(detail.attempts[0]!.startDelaySeconds).toBeGreaterThan(86400);
  expect(Date.parse(w.deadlineAt!)-Date.parse(detail.attempts[0]!.startedAt!)).toBeGreaterThan(3590000);
});

it('preserves the original attempt due time and delay after an explicit retry',async()=>{
  const a=await connection(),r=await a.room(),t=await task(r,1),first=(await a.claim())!;await a.complete(first);
  const before=(await store.tasks.detail(r.id,t.id,{limit:50})).attempts[0]!;
  await store.tasks.action(r.id,t.id,'retry',randomUUID());const second=(await a.claim())!;await a.complete(second);
  const after=await store.tasks.detail(r.id,t.id,{limit:50});const old=after.attempts.find(v=>v.id===before.id)!;
  expect(old.dueAt).toBe(before.dueAt);expect(old.startDelaySeconds).toBe(before.startDelaySeconds);expect(after.attempts[0]!.startDelaySeconds).toBeLessThan(5);
});
it('retires a disabled executable head rather than blocking the room forever',async()=>{
  const a=await connection(),r=await a.room();await ordinary(r.id,1);await store.updateParticipant(r.id,r.seat.id,{enabled:false});
  expect(await a.claim()).toBeNull();expect((await store.listRuns(r.id))[0]?.status).toBe('cancelled');
  await store.updateParticipant(r.id,r.seat.id,{enabled:true});await ordinary(r.id,2);expect(await a.claim()).not.toBeNull();
});

it('excludes time waiting for the admission transaction lock from execution and lease timing',async()=>{
  const a=await connection(),r=await a.room();await ordinary(r.id,1);const lock=await pool.connect();let pending:Promise<RemoteWork|null>|undefined;
  try {
    await lock.query('BEGIN');await admissionLock(lock,store.ownerId);pending=a.claim();
    await expect.poll(async()=>Number((await pool.query("SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND NOT granted")).rows[0].count)).toBeGreaterThan(0);
    const released=(await lock.query('SELECT clock_timestamp() AS at')).rows[0].at as Date;await lock.query('COMMIT');
    const w=(await pending)!;const run=await store.getRun(w.lease.runId);
    expect(Date.parse(run.startedAt!)).toBeGreaterThanOrEqual(released.getTime());
    expect(Date.parse(w.deadlineAt!)-Date.parse(run.startedAt!)).toBeGreaterThan(3590000);
    expect(Date.parse(w.lease.expiresAt)-Date.parse(run.startedAt!)).toBeGreaterThan(29000);
  } finally {await lock.query('ROLLBACK');lock.release();await pending;}
});
it('skips a pending room that becomes offline and retains its age when it returns',async()=>{
  const a=await connection(),b=await connection(),r=await a.room(),s=await b.room();await ordinary(r.id,1);await ordinary(r.id,2);await ordinary(s.id,3);
  const first=(await a.claim())!;await a.complete(first);await pool.query("UPDATE runners SET last_heartbeat=now()-interval '1 hour' WHERE id=$1",[b.id]);
  const next=(await a.claim())!;expect(next.roomId).toBe(r.id);await a.complete(next);
  await pool.query('UPDATE runners SET last_heartbeat=now() WHERE id=$1',[b.id]);expect((await b.claim())?.roomId).toBe(s.id);
});
it('lets an online agent answer while an earlier agent in the room is offline (G6)',async()=>{
  const a=await connection(),b=await connection(),r=await a.room();
  await store.addParticipant(r.id,{modelId:b.model.id,handle:'beta',displayName:'Beta',position:1});
  await pool.query("UPDATE runners SET last_heartbeat=now()-interval '1 hour' WHERE id=$1",[a.id]);
  const offline=await ordinary(r.id,1);
  const online=await store.postMessage(r.id,'@beta Online request',randomUUID());
  expect((await store.listRuns(r.id)).find(run=>run.triggerMessageId===offline)?.errorCode).toBe('agent_offline');
  const work=(await b.claim())!;expect(work.context.triggerMessageId).toBe(online.message.id);await b.complete(work);
  // Back online before the window: the waiting reply keeps its place and runs.
  await pool.query('UPDATE runners SET last_heartbeat=now() WHERE id=$1',[a.id]);
  expect(await store.skipOffline()).toBe(0);
  expect((await a.claim())?.context.triggerMessageId).toBe(offline);
});
it('skips a reply whose agent stays offline past the window and tells the room (G6)',async()=>{
  const a=await connection(),b=await connection(),r=await a.room();
  await store.addParticipant(r.id,{modelId:b.model.id,handle:'beta',displayName:'Beta',position:1});
  await pool.query("UPDATE runners SET last_heartbeat=now()-interval '1 hour' WHERE id=$1",[a.id]);
  const offline=await ordinary(r.id,1);
  expect(await store.skipOffline()).toBe(1);
  const run=(await store.listRuns(r.id)).find(v=>v.triggerMessageId===offline)!;
  expect(run).toMatchObject({status:'cancelled',errorCode:'agent_offline'});
  expect((await store.history(r.id)).messages.at(-1)?.body).toContain('@agent has been offline');
  expect((await store.listChains(r.id))[0]?.status).toBe('completed');
  await pool.query('UPDATE runners SET last_heartbeat=now() WHERE id=$1',[a.id]);
  expect(await a.claim()).toBeNull();
});
it('skips a reply whose agent left an online connection (G6)',async()=>{
  const a=await connection(),b=await connection(),r=await a.room();
  await store.addParticipant(r.id,{modelId:b.model.id,handle:'beta',displayName:'Beta',position:1});
  // The connection stays online but no longer carries this agent.
  await pool.query("UPDATE runners SET instances='[]'::jsonb WHERE id=$1",[a.id]);
  const offline=await ordinary(r.id,1);
  expect((await store.listRuns(r.id)).find(run=>run.triggerMessageId===offline)?.errorCode).toBe('agent_offline');
  expect(await store.skipOffline()).toBe(1);
  expect((await store.listRuns(r.id)).find(v=>v.triggerMessageId===offline)?.status).toBe('cancelled');
});
