// SPDX-License-Identifier: AGPL-3.0-only
import {testSoftware} from './software.js';
import {randomUUID} from 'node:crypto';
import {beforeAll,beforeEach,afterAll,it,expect} from 'vitest';
import pg from 'pg';
import {CompletePost,type RemoteWork,TaskRequest} from '@synauta/contracts';
import {applyMigrations} from '../../src/database.js';
import {RoomStore} from '../../src/store.js';
import {RunnerStore} from '../../src/runner-store.js';
import {chatCapabilities} from './fixtures.js';
const url=process.env.TEST_DATABASE_URL;
if(!url||!/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname))throw new Error('Dedicated test database required');
const pool=new pg.Pool({connectionString:url,max:12});
let store:RoomStore,runners:RunnerStore;
beforeAll(()=>applyMigrations(pool));afterAll(()=>pool.end());
beforeEach(async()=>{const owner=(await pool.query("INSERT INTO owners(display_name,auth_identity) VALUES ('Concurrency fixture',$1) RETURNING id",[randomUUID()])).rows[0];store=new RoomStore(pool,owner.id);runners=new RunnerStore(store);});
async function agent(binding?:{id:string;name:string},verified=3){
  const connector=await runners.create('Fixture connection'),id=connector.runner.id;
  const model=await store.createModel({name:'Fixture agent',executionTarget:`runner:${id}`,providerRef:'external',model:'fixture'});
  const registration={protocol:'v1', software:testSoftware,features:['execution-timing','concurrent-execution'] as ('execution-timing'|'concurrent-execution')[],instances:[{id:model.id,capabilities:chatCapabilities}],repositoryBindings:binding?[binding]:[],capacity:{mappingRevision:randomUUID(),connector:6,agents:[{id:model.id,maximum:3,verified,repositoryBindingIds:binding?[binding.id]:[]}]}};
  await runners.register(id,registration);
  const room=async(repository:string|null|undefined=binding?.id)=>{
    const r=await store.createRoom({title:'Concurrent fixture',repositoryBindingId:repository??null});
    const seat=await store.addParticipant(r.id,{modelId:model.id,handle:'agent',displayName:'Agent',position:0});
    return {...r,seat};
  };
  return {id,model,room,registration,claim:async(requestId=randomUUID())=>(await runners.claim(id,requestId)).work,complete:async(w:RemoteWork,quiescent=true)=>runners.complete(id,CompletePost.parse({runId:w.lease.runId,fencingToken:w.lease.fencingToken,status:'succeeded',text:'Fixture result',quiescent}))};
}
const post=(id:string)=>store.postMessage(id,'@agent Work',randomUUID());
it('atomically admits three independent rooms, queues the fourth, and replays one claim without allocating again',async()=>{
  const a=await agent();const rooms=await Promise.all(Array.from({length:4},()=>a.room()));await Promise.all(rooms.map(r=>post(r.id)));
  const claims=await Promise.all(Array.from({length:4},()=>a.claim()));const active=claims.filter(w=>w!==null);expect(active).toHaveLength(3);
  expect(new Set(active.map(w=>w.lease.runId)).size).toBe(3);expect(await store.admission.holds()).toHaveLength(3);
  const waiting=(await Promise.all(rooms.map(r=>store.listRuns(r.id)))).flat().find(r=>r.status==='queued');expect(waiting?.errorCode).toBe('waiting_for_agent');
  await a.complete(active[0]!);const key=randomUUID(),next=await a.claim(key);expect(next).not.toBeNull();expect((await a.claim(key))?.lease).toEqual(next!.lease);expect(await store.admission.holds()).toHaveLength(3);
  await store.admission.policy(a.id,{connector:6,agents:[{id:a.model.id,maximum:1}]});await a.complete(active[1]!);
  await post(rooms[0]!.id);expect(await a.claim()).toBeNull();expect((await runners.list())[0]?.capacity?.agents[0]).toMatchObject({configured:1,effective:1,active:2});
});
it('limits unverified integrations to one and preserves FIFO inside a room',async()=>{
  const a=await agent(undefined,1),r=await a.room(),other=await a.room();await post(r.id);await post(r.id);await post(other.id);
  const first=(await a.claim())!;expect(await a.claim()).toBeNull();expect((await runners.list())[0]?.capacity?.agents[0]?.effective).toBe(1);
  await a.complete(first);const rotated=(await a.claim())!;expect(rotated.roomId).toBe(other.id);await a.complete(rotated);expect((await a.claim())?.roomId).toBe(r.id);
});
it('serializes shared repositories across agents and connections and lets unrelated rooms progress',async()=>{
  const binding=await store.admission.createBinding('Shared checkout'),a=await agent(binding),b=await agent(binding);
  const ra=await a.room(),rb=await b.room(),unrelated=await b.room(null);await post(ra.id);await post(rb.id);await post(unrelated.id);
  const first=(await a.claim())!;const independent=(await b.claim())!;expect(independent.roomId).toBe(unrelated.id);
  expect((await store.listRuns(rb.id))[0]?.errorCode).toBe('waiting_for_repository');expect(first.repositoryBindingId).toBe(binding.id);
  await expect(store.updateRoom(ra.id,{repositoryBindingId:null})).rejects.toThrow('room_busy');
  await expect(runners.register(a.id,{...a.registration,repositoryBindings:[],capacity:{...a.registration.capacity,agents:[{...a.registration.capacity.agents[0]!,repositoryBindingIds:[]}]}})).rejects.toThrow('repository_mapping_busy');
  await a.complete(first);expect((await b.claim())?.roomId).toBe(rb.id);
});
it('keeps uncertain work locked after lease expiry and resolves the exact hold with owner audit',async()=>{
  const binding=await store.admission.createBinding('Held checkout'),a=await agent(binding),b=await agent(binding),r1=await a.room(),r2=await b.room();await post(r1.id);await post(r2.id);
  const w=(await a.claim())!;await pool.query("UPDATE runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1",[w.lease.runId]);await store.recoverExpired();expect(await b.claim()).toBeNull();
  const hold=(await store.admission.holds())[0]!;expect(hold).toMatchObject({uncertain:true,roomId:r1.id,repositoryBindingId:binding.id,runId:w.lease.runId});
  await expect(store.admission.resolve(w.lease.runId,{holdId:randomUUID(),confirmedStopped:true,resolution:'Checked'})).rejects.toThrow('hold_not_found');
  await store.admission.resolve(w.lease.runId,{holdId:hold.id,confirmedStopped:true,resolution:'Confirmed stopped and checked checkout'});const next=(await b.claim())!;
  await expect(store.admission.resolve(w.lease.runId,{holdId:hold.id,confirmedStopped:true,resolution:'Repeated confirmation'})).rejects.toThrow('hold_already_resolved');expect((await store.admission.holds())[0]?.runId).toBe(next.lease.runId);
  const audit=(await pool.query('SELECT * FROM execution_allocations WHERE id=$1',[hold.id])).rows[0];expect(audit.resolved_by).toBe(store.ownerId);expect(audit.released_at).toBeInstanceOf(Date);
});
it('retains capacity after an uncertain completion and accepts fenced late quiescence without replaying a result',async()=>{
  const a=await agent(undefined,1),r=await a.room();await post(r.id);const w=(await a.claim())!;await a.complete(w,false);await post(r.id);expect(await a.claim()).toBeNull();
  await expect(runners.settle(a.id,w.lease.runId,2)).rejects.toThrow('stale_lease');await runners.settle(a.id,w.lease.runId,1);await runners.settle(a.id,w.lease.runId,1);expect(await a.claim()).not.toBeNull();
  expect((await pool.query("SELECT id FROM messages WHERE run_id=$1 AND author_kind='participant'",[w.lease.runId])).rowCount).toBe(1);
});
it('validates owner bindings, rejects unknown local mappings and keeps waiting tasks outside the room queue',async()=>{
  await expect(store.createRoom({title:'Invalid binding',repositoryBindingId:randomUUID()})).rejects.toThrow('repository_binding_not_found');
  const binding=await store.admission.createBinding('Owner binding'),a=await agent(binding),r=await a.room(),waiting=await a.room();await post(r.id);await a.claim();
  await store.tasks.create(waiting.id,{request:TaskRequest.parse({participantId:waiting.seat.id,title:'Scheduled work',instructions:'Run when available'})},randomUUID());
  expect(await a.claim()).toBeNull();expect(await store.listRuns(waiting.id)).toHaveLength(0);expect((await store.tasks.cards(waiting.id))[0]?.reason).toBe('waiting_for_repository');
});
it('enforces the total connector limit across multiple registered agents without partially reserving a blocked run',async()=>{
  const a=await agent();const models=[a.model];
  for(let n=0;n<2;n++)models.push(await store.createModel({name:`Fixture ${n}`,executionTarget:`runner:${a.id}`,providerRef:'external',model:'fixture'}));
  await runners.register(a.id,{...a.registration,instances:models.map(m=>({id:m.id,capabilities:chatCapabilities})),capacity:{connector:6,agents:models.map(m=>({id:m.id,maximum:3,verified:3,repositoryBindingIds:[]}))}});
  for(const [index,model] of models.entries())for(let n=0;n<(index===2?1:3);n++){
    const room=await store.createRoom({title:'Connector capacity fixture'});await store.addParticipant(room.id,{modelId:model.id,handle:'agent',displayName:model.name,position:0});await post(room.id);
  }
  const claims=await Promise.all(Array.from({length:8},()=>a.claim()));expect(claims.filter(Boolean)).toHaveLength(6);expect(await store.admission.holds()).toHaveLength(6);
  expect((await runners.list())[0]?.capacity).toMatchObject({active:6,connector:6});
  await a.complete(claims.find(w=>w!==null)!);expect((await a.claim())?.instance.id).toBe(models[2]!.id);
});
it('does not let another owner resolve a hold or use its binding, and rejects releasing live work',async()=>{
  const binding=await store.admission.createBinding('Private binding'),a=await agent(binding),room=await a.room();await post(room.id);const w=(await a.claim())!,hold=(await store.admission.holds())[0]!;
  const other=(await pool.query("INSERT INTO owners(display_name,auth_identity) VALUES ('Other owner',$1) RETURNING id",[randomUUID()])).rows[0],otherStore=new RoomStore(pool,other.id);
  expect(await otherStore.admission.holds()).toHaveLength(0);
  await expect(otherStore.admission.validateBinding(pool,binding.id)).rejects.toThrow('repository_binding_not_found');
  await expect(otherStore.admission.resolve(w.lease.runId,{holdId:hold.id,confirmedStopped:true,resolution:'Not authorized'})).rejects.toThrow('hold_not_found');
  await expect(store.admission.resolve(w.lease.runId,{holdId:hold.id,confirmedStopped:true,resolution:'Still executing'})).rejects.toThrow('run_still_active');
});
it('retains a pre-upgrade active run when it expires without a D2 allocation',async()=>{
  const a=await agent(),room=await a.room();await post(room.id);const w=(await a.claim())!;
  await pool.query('DELETE FROM execution_allocations WHERE run_id=$1',[w.lease.runId]);await pool.query("UPDATE runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1",[w.lease.runId]);
  await store.recoverExpired();expect((await store.admission.holds())[0]).toMatchObject({runId:w.lease.runId,uncertain:true});
});
it('rejects a private path revision change while work is queued or held, then accepts it when drained',async()=>{
  const binding=await store.admission.createBinding('Stable checkout identity'),a=await agent(binding),room=await a.room();await post(room.id);
  const changed={...a.registration,capacity:{...a.registration.capacity,mappingRevision:randomUUID()}};
  await expect(runners.register(a.id,changed)).rejects.toThrow('repository_mapping_busy');
  const w=(await a.claim())!;await expect(runners.register(a.id,changed)).rejects.toThrow('repository_mapping_busy');
  await a.complete(w);await runners.register(a.id,changed);
  expect((await pool.query('SELECT capacity_advertisement FROM runners WHERE id=$1',[a.id])).rows[0].capacity_advertisement.mappingRevision).toBe(changed.capacity.mappingRevision);
});
