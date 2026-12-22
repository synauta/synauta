// SPDX-License-Identifier: AGPL-3.0-only
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll,beforeAll,beforeEach,describe,expect,it,vi } from 'vitest';
import pg from 'pg';
import { CompletePost,ScheduleDefinition,TaskRequest } from '@synauta/contracts';
import type { Schedule, TaskInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { createApp } from '../../src/app.js';
import { ProtocolRoomStore } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';
import { RunStreams } from '../../src/live.js';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {AttachmentService} from '../../src/attachments.js';
import {LocalAttachmentStorage} from '../../src/attachment-storage.js';
import {AcpExecutor} from '../../../../packages/acp/dist/adapter.js';

const url=process.env.TEST_DATABASE_URL;
if(!url||!/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname))throw new Error('Dedicated TEST_DATABASE_URL required');
const pool=new pg.Pool({connectionString:url,max:12});let store:ProtocolRoomStore;
beforeAll(()=>applyMigrations(pool));afterAll(()=>pool.end());
beforeEach(async()=>{const o=await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Task test',$1) RETURNING id",[randomUUID()]);store=new ProtocolRoomStore(pool,o.rows[0]!.id);});
async function setup() {
  const room=await store.createRoom({title:'Synthetic task room',mode:'collaborative'});
  const a=await store.createModel({name:'Synthetic A',providerRef:'mock',model:'a'}),b=await store.createModel({name:'Synthetic B',providerRef:'mock',model:'b'});
  const alpha=await store.addParticipant(room.id,{modelId:a.id,handle:'alpha',displayName:'Alpha',position:0}),beta=await store.addParticipant(room.id,{modelId:b.id,handle:'beta',displayName:'Beta',position:1});
  const request=TaskRequest.parse({title:'Review a synthetic proposal',instructions:'Review the proposal using your existing permissions.',expectedResult:'A short report',participantId:alpha.id});return {room,alpha,beta,a,b,request};
}
async function scheduled(roomId:string,request:TaskInput,unavailable:'wait'|'skip'='wait') {return store.tasks.saveSchedule(roomId,null,ScheduleDefinition.parse({request,calendar:{kind:'once',timezone:'UTC',localDateTime:new Date(Date.now()+86400000).toISOString().slice(0,16)},unavailable}),randomUUID());}
async function makeDue(s:Schedule,age=120,kind:'once'|'daily'='once') {
  const at=new Date(Date.now()-age*1000);at.setUTCSeconds(0,0);
  const def={...s.definition,calendar:kind==='once'?{kind,timezone:'UTC',localDateTime:at.toISOString().slice(0,16),offsetChoice:'reject'}:{kind,timezone:'UTC',time:at.toISOString().slice(11,16)}};
  await pool.query('UPDATE task_schedules SET definition=$2,next_due_at=$3 WHERE id=$1',[s.id,JSON.stringify(def),at]);return at;
}
async function detail(roomId:string,id:string){return store.tasks.detail(roomId,id,{limit:50});}
async function list(roomId:string){return (await store.tasks.list(roomId,'tasks',{limit:50})).items;}

describe('durable room tasks and scheduling',()=>{
  it('keeps offline tasks outside the run FIFO, persists after restart, and starts budgets on admission',async()=>{
    const {room,request,a}=await setup();await pool.query("UPDATE runners SET last_heartbeat=now()-interval '1 hour' WHERE id=$1",[a.executionTarget.slice(7)]);
    const task=await store.tasks.create(room.id,{request},randomUUID());expect(Date.parse(task.startBy)-Date.parse(task.dueAt)).toBe(86400000);expect(await store.listRuns(room.id)).toHaveLength(0);expect(await store.claim()).toBeNull();
    store=new ProtocolRoomStore(pool,store.ownerId);await pool.query('UPDATE runners SET last_heartbeat=now() WHERE id=$1',[a.executionTarget.slice(7)]);
    const claim=(await store.claim())!;expect(claim.run.triggerMessageId).not.toBe(task.triggerMessageId);expect(claim.context.messages.find(m=>m.id===claim.run.triggerMessageId)?.body).toContain(request.instructions);expect(Date.now()-Date.parse((await store.listChains(room.id))[0]!.startedAt)).toBeLessThan(2000);
    await store.finish(claim,{status:'succeeded',text:'Synthetic report'});expect((await detail(room.id,task.id)).task).toMatchObject({state:'reply_received',active:false});
    await store.tasks.action(room.id,task.id,'complete',randomUUID());expect((await detail(room.id,task.id)).task.state).toBe('completed');await expect(store.tasks.action(room.id,task.id,'retry',randomUUID())).rejects.toMatchObject({code:'task_not_retryable'});
  });
  it('deduplicates owner mutations across races and rejects reused keys for different bodies or rooms',async()=>{
    const {room,request}=await setup();const key=randomUUID();const t=await Promise.all([store.tasks.create(room.id,{request},key),store.tasks.create(room.id,{request},key)]);expect(t[0]!.id).toBe(t[1]!.id);expect(await list(room.id)).toHaveLength(1);
    await expect(store.tasks.create(room.id,{request:{...request,title:'Changed'}},key)).rejects.toMatchObject({code:'idempotency_conflict'});
    const other=await setup();await expect(store.tasks.create(other.room.id,{request:other.request},key)).rejects.toMatchObject({code:'idempotency_conflict'});
  });
  it('lets a due task for an online agent pass an offline agent\'s head, which keeps its place (G6)',async()=>{
    const {room,request,b}=await setup();await store.postMessage(room.id,'@beta Existing head',randomUUID());await pool.query("UPDATE runners SET last_heartbeat=now()-interval '1 hour' WHERE id=$1",[b.executionTarget.slice(7)]);await store.tasks.create(room.id,{request},randomUUID());const online=(await store.claim())!;expect(online.handle).toBe('alpha');await store.finish(online,{status:'succeeded',text:'Task completed'});
    await pool.query('UPDATE runners SET last_heartbeat=now() WHERE id=$1',[b.executionTarget.slice(7)]);const first=(await store.claim())!;expect(first.handle).toBe('beta');expect(first.context.messages.at(-1)?.body ?? '').not.toBe('');
  });
  it('admits at most one task for a room and runner under concurrent claims',async()=>{
    const {room,request,a}=await setup();await store.tasks.create(room.id,{request},randomUUID());await store.tasks.create(room.id,{request},randomUUID());const results=await Promise.all(Array.from({length:6},()=>store.claim(30,{runnerId:a.executionTarget.slice(7),requestId:randomUUID()})));expect(results.filter(Boolean)).toHaveLength(1);expect(await store.listRuns(room.id)).toHaveLength(1);
  });
  it('expires exactly at the start-by boundary and rechecks deadlines at claim',async()=>{
    const {room,request}=await setup();const t=await store.tasks.create(room.id,{request},randomUUID());const deadline=new Date(t.startBy);await store.tasks.tick(deadline);expect((await detail(room.id,t.id)).task.state).toBe('missed');expect(await store.listRuns(room.id)).toHaveLength(0);
    const other=await store.tasks.create(room.id,{request},randomUUID());await pool.query("UPDATE tasks SET start_by=clock_timestamp()-interval '1 millisecond' WHERE id=$1",[other.id]);expect(await store.claim()).toBeNull();await store.tasks.tick();expect((await detail(room.id,other.id)).task.state).toBe('missed');
  });
  it('deduplicates due scans and uses the original due time for offline windows',async()=>{
    const {room,request,a}=await setup();await pool.query("UPDATE runners SET last_heartbeat=now()-interval '1 hour' WHERE id=$1",[a.executionTarget.slice(7)]);const s=await scheduled(room.id,request);const due=await makeDue(s,3600);await Promise.all([store.tasks.tick(),store.tasks.tick()]);const ts=await list(room.id);expect(ts).toHaveLength(1);expect(ts[0]).toMatchObject({state:'waiting',dueAt:due.toISOString(),startBy:new Date(+due+86400000).toISOString()});expect(await store.listRuns(room.id)).toHaveLength(0);
  });
  it('skips immediately when unavailable and does not extend the absolute skip window after downtime',async()=>{
    const {room,request}=await setup();await store.updateRoom(room.id,{paused:true});const s=await scheduled(room.id,request,'skip');await makeDue(s,0);await store.tasks.tick();expect((await list(room.id))[0]).toMatchObject({state:'skipped',reason:'unavailable_at_due'});
    const s2=await scheduled(room.id,request,'skip');await makeDue(s2,120);await store.tasks.tick();expect((await list(room.id)).some(t=>'state' in t&&t.state==='missed')).toBe(true);
  });
  it('recovers only the latest occurrence and records a bounded missed range',async()=>{
    const {room,request}=await setup();const s=await scheduled(room.id,request);await makeDue(s,120,'daily');await pool.query("UPDATE task_schedules SET next_due_at=now()-interval '10 years' WHERE id=$1",[s.id]);await store.tasks.tick();expect(await list(room.id)).toHaveLength(1);const history=await store.tasks.history(room.id,s.id,{limit:50});expect(history.items.filter(e=>e.type==='missed_range')).toHaveLength(1);expect(history.items.length).toBeLessThan(6);
  });
  it('serializes Run now, retry and recurring occurrences in one active slot',async()=>{
    const {room,request}=await setup();const s=await scheduled(room.id,request);const t=await store.tasks.create(room.id,{scheduleId:s.id},randomUUID());await expect(store.tasks.create(room.id,{scheduleId:s.id},randomUUID())).rejects.toMatchObject({code:'schedule_task_active'});await makeDue(s);await store.tasks.tick();expect((await list(room.id)).find(x=>x.id!==t.id)).toMatchObject({state:'skipped',reason:'previous_task_active'});
    await store.tasks.action(room.id,t.id,'cancel',randomUUID());const next=await store.tasks.create(room.id,{scheduleId:s.id},randomUUID());await expect(store.tasks.action(room.id,t.id,'retry',randomUUID())).rejects.toMatchObject({code:'schedule_task_active'});await store.tasks.action(room.id,next.id,'cancel',randomUUID());await store.tasks.action(room.id,t.id,'retry',randomUUID());expect((await detail(room.id,t.id)).task.state).toBe('waiting');
  });
  it('expires older waiting work before admitting a new due occurrence',async()=>{
    const {room,request}=await setup();const s=await scheduled(room.id,request);const t=await store.tasks.create(room.id,{scheduleId:s.id},randomUUID());await pool.query("UPDATE tasks SET start_by=now()-interval '1 second' WHERE id=$1",[t.id]);await makeDue(s);await store.tasks.tick();expect((await detail(room.id,t.id)).task.state).toBe('missed');expect((await list(room.id)).find(x=>x.id!==t.id)).toMatchObject({state:'waiting'});
  });
  it('pauses schedules without cancelling active execution and resumes only future occurrences',async()=>{
    const {room,request}=await setup();const s=await scheduled(room.id,request);const t=await store.tasks.create(room.id,{scheduleId:s.id},randomUUID());const claim=(await store.claim())!;await store.tasks.scheduleAction(room.id,s.id,'pause',randomUUID());expect((await store.getRun(claim.run.id)).cancelRequested).toBe(false);await store.finish(claim,{status:'succeeded',text:'Finished while schedule paused'});expect((await detail(room.id,t.id)).task.state).toBe('reply_received');const resumed=await store.tasks.scheduleAction(room.id,s.id,'resume',randomUUID());expect(Date.parse(resumed.nextDueAt!)).toBeGreaterThan(Date.now());expect(await list(room.id)).toHaveLength(1);
    const waiting=await store.tasks.create(room.id,{scheduleId:s.id},randomUUID());await store.tasks.scheduleAction(room.id,s.id,'pause',randomUUID());expect((await detail(room.id,waiting.id)).task.state).toBe('cancelled');
  });
  it('edits future revisions while preserving running instructions and cancelling never-started requests',async()=>{
    const {room,request}=await setup();const s=await scheduled(room.id,request);const t=await store.tasks.create(room.id,{scheduleId:s.id},randomUUID());await store.tasks.saveSchedule(room.id,s.id,{...s.definition,request:{...request,title:'New title'}},randomUUID());expect((await detail(room.id,t.id)).task).toMatchObject({state:'cancelled',title:request.title,revision:1});const t2=await store.tasks.create(room.id,{scheduleId:s.id},randomUUID());const claim=(await store.claim())!;await store.tasks.saveSchedule(room.id,s.id,{...s.definition,request:{...request,title:'Third title'}},randomUUID());expect((await detail(room.id,t2.id)).task).toMatchObject({state:'running',title:'New title',revision:2});expect(claim.context.messages.some(m=>m.body.includes('New title'))).toBe(true);
  });
  it('marks a task only after its entire collaboration chain settles',async()=>{
    const {room,request}=await setup();const t=await store.tasks.create(room.id,{request},randomUUID());const first=(await store.claim())!;await store.finish(first,{status:'succeeded',text:'First report',replyRequests:[{type:'request_reply',target:'beta',reason:'Review report'}]});expect((await detail(room.id,t.id)).task).toMatchObject({state:'running',active:true});await expect(store.tasks.action(room.id,t.id,'complete',randomUUID())).rejects.toMatchObject({code:'task_not_acceptible'});const second=(await store.claim())!;await store.finish(second,{status:'failed',errorCode:'synthetic_failure'});expect((await detail(room.id,t.id)).task).toMatchObject({state:'needs_attention',active:false});expect((await detail(room.id,t.id)).messages.some(m=>m.body==='First report')).toBe(true);await expect(store.retry(second.run.id,randomUUID())).rejects.toMatchObject({code:'use_task_retry'});
  });
  it('keeps paused chains active until explicitly stopped, then permits an acknowledged retry',async()=>{
    const {room,request}=await setup();await store.updateRoom(room.id,{limits:{...room.limits,maxFollowups:0}});const t=await store.tasks.create(room.id,{request},randomUUID());const claim=(await store.claim())!;await store.finish(claim,{status:'succeeded',text:'Partial',replyRequests:[{type:'request_reply',target:'beta',reason:'Need review'}]});expect((await detail(room.id,t.id)).task).toMatchObject({state:'needs_attention',active:true});await expect(store.tasks.action(room.id,t.id,'retry',randomUUID())).rejects.toMatchObject({code:'task_not_retryable'});await store.stopChain(room.id,claim.run.chainId);await store.tasks.action(room.id,t.id,'retry',randomUUID());expect((await detail(room.id,t.id)).task.state).toBe('waiting');
  });
  it('keeps cancellation pending until the old execution settles and never auto-retries uncertainty',async()=>{
    const {room,request}=await setup();const t=await store.tasks.create(room.id,{request},randomUUID());const claim=(await store.claim())!;await store.tasks.action(room.id,t.id,'cancel',randomUUID());expect((await detail(room.id,t.id)).task).toMatchObject({state:'cancelled',active:true});await expect(store.tasks.action(room.id,t.id,'retry',randomUUID())).rejects.toMatchObject({code:'task_not_retryable'});await pool.query("UPDATE runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1",[claim.run.id]);await store.recoverExpired();expect((await detail(room.id,t.id)).task).toMatchObject({state:'cancelled',active:false});expect(await store.claim()).toBeNull();await store.finish(claim,{status:'succeeded',text:'Late report'});expect((await detail(room.id,t.id)).task.state).toBe('cancelled');
  });
  it('pauses invalid targets and archived rooms, without resuming automatically',async()=>{
    const {room,request,alpha}=await setup();const s=await scheduled(room.id,request);const t=await store.tasks.create(room.id,{scheduleId:s.id},randomUUID());await store.updateParticipant(room.id,alpha.id,{enabled:false});expect((await detail(room.id,t.id)).task).toMatchObject({state:'needs_attention',active:false});expect((await store.tasks.list(room.id,'schedules',{limit:50})).items[0]).toMatchObject({status:'paused'});await store.updateParticipant(room.id,alpha.id,{enabled:true});await store.tasks.scheduleAction(room.id,s.id,'resume',randomUUID());const pending=await store.tasks.create(room.id,{scheduleId:s.id},randomUUID());await store.updateRoom(room.id,{status:'archived'});expect((await detail(room.id,pending.id)).task.state).toBe('cancelled');await store.updateRoom(room.id,{status:'active'});expect((await store.tasks.list(room.id,'schedules',{limit:50})).items[0]).toMatchObject({status:'paused'});
  });
  it('serializes connection revocation with admission and invalidates pending scheduled requests',async()=>{
    const {room,request,a}=await setup();const s=await scheduled(room.id,request);const t=await store.tasks.create(room.id,{scheduleId:s.id},randomUUID());await new RunnerStore(store,new RunStreams()).revoke(a.executionTarget.slice(7));expect(await store.claim()).toBeNull();expect((await detail(room.id,t.id)).task).toMatchObject({state:'needs_attention',active:false});expect((await store.tasks.list(room.id,'schedules',{limit:50})).items[0]).toMatchObject({status:'paused'});
  });
  it('validates shared references and cursor ownership, and enforces authenticated API access',async()=>{
    const {room,request}=await setup(),other=await setup();const msg=await store.postMessage(other.room.id,'Other room note',randomUUID());await expect(store.tasks.create(room.id,{request:{...request,messageIds:[msg.message.id]}},randomUUID())).rejects.toMatchObject({code:'task_reference_unavailable'});const own=await store.postMessage(room.id,'Important decision',randomUUID());const t=await store.tasks.create(room.id,{request:{...request,messageIds:[own.message.id]}},randomUUID());expect((await store.claim())!.context.messages.some(m=>m.body.includes('Reference #'))).toBe(true);await expect(store.tasks.list(other.room.id,'tasks',{limit:2,cursor:t.id})).rejects.toMatchObject({code:'invalid_cursor'});
    const token='t'.repeat(64),app=createApp({store,ownerToken:token,ready:async()=>{}});expect((await app.request(`/v1/rooms/${room.id}/tasks`)).status).toBe(401);expect((await app.request(`/v1/rooms/${room.id}/tasks`,{headers:{authorization:`Bearer ${token}`}})).status).toBe(200);
    const alien=new ProtocolRoomStore(pool,randomUUID());await expect(alien.tasks.detail(room.id,t.id,{limit:25})).rejects.toMatchObject({code:'room_not_found'});
  });
});

it('delivers delayed and retried attachment requests through the unchanged 0.1 ACP executor after newer messages',async()=>{
  const {room,request,a}=await setup();const root=await mkdtemp(join(tmpdir(),'synauta-task-acp-'));
  const runnerId=a.executionTarget.slice(7),events=join(root,'events.jsonl');
  const executor=new AcpExecutor({connection:{server:'http://127.0.0.1:18790',credentialFile:join(root,'unused'),stateDirectory:join(root,'state'),instances:[{id:a.id}]},agents:[{instanceId:a.id,command:process.execPath,args:[fileURLToPath(new URL('../../../../packages/acp/test/fixture.mjs',import.meta.url)),events],cwd:root}]},async()=>({outcome:{outcome:'cancelled'}}));
  try {
    await executor.start();const files=new AttachmentService(pool,store.ownerId,new LocalAttachmentStorage(join(root,'files')));const connections=new RunnerStore(store,new RunStreams(),files);
    await connections.register(runnerId,{protocol:'v1', software:testSoftware,features:['execution-timing'],instances:[{id:a.id,capabilities:executor.capabilities(a.id)}],repositoryBindings:[]});
    const bytes=Buffer.from('Synthetic scheduled attachment');const file=await files.upload(room.id,'proposal.txt',bytes.length,new ReadableStream({start(c){c.enqueue(bytes);c.close();}}));
    await store.postMessage(room.id,'Shared attachment',randomUUID(),[file.id]);
    await store.postMessage(room.id,'@alpha An earlier ordinary request',randomUUID());
    const task=await store.tasks.create(room.id,{request:{...request,attachmentIds:[file.id]}},randomUUID());
    await store.postMessage(room.id,'A newer context note',randomUUID());
    let lastSeq=0;
    for(let turn=0;turn<3;turn++) {
      if(turn===2)await store.tasks.action(room.id,task.id,'retry',randomUUID());
      const work=(await connections.claim(runnerId,randomUUID())).work!;
      const trigger=work.context.messages.find(m=>m.id===work.context.triggerMessageId)!;expect(trigger.seq).toBeGreaterThan(lastSeq);
      if(turn>0){expect(trigger.body).toContain(request.instructions);expect(trigger.attachments.map(f=>f.id)).toContain(file.id);}
      const downloaded:string[]=[];
      const output=await executor.execute(work,new AbortController().signal,async()=>{},async id=>{downloaded.push(id);return (await files.bytes(id)).bytes;});
      expect(downloaded).toContain(file.id);
      await connections.complete(runnerId,CompletePost.parse({runId:work.lease.runId,fencingToken:work.lease.fencingToken,status:'succeeded',text:output.text}));lastSeq=work.context.uptoSeq;
    }
    const records=(await readFile(events,'utf8')).trim().split('\n').map(line=>JSON.parse(line) as {type:string;input?:string});expect(records.filter(r=>r.type==='session')).toHaveLength(1);expect(records.filter(r=>r.type==='prompt').every(r=>String(r.input).includes('Synthetic scheduled attachment'))).toBe(true);
  }finally{await executor.close();await rm(root,{recursive:true,force:true});}
});
it('rolls back provisional task admission when runner freshness expires before claim',async()=>{
  const {room,request,a}=await setup();const task=await store.tasks.create(room.id,{request},randomUUID());
  await pool.query("UPDATE runners SET last_heartbeat=clock_timestamp()-interval '44 seconds' WHERE id=$1",[a.executionTarget.slice(7)]);
  const original=store.tasks.admit.bind(store.tasks);const spy=vi.spyOn(store.tasks,'admit').mockImplementation(async(c,id,roomId,taskId)=>{const found=await original(c,id,roomId,taskId);if(found)await c.query('SELECT pg_sleep(1.2)');return found;});
  try{expect(await store.claim(30,{runnerId:a.executionTarget.slice(7),requestId:randomUUID()})).toBeNull();}finally{spy.mockRestore();}
  expect(await store.listRuns(room.id)).toHaveLength(0);expect((await detail(room.id,task.id)).task).toMatchObject({state:'waiting',active:true});expect((await store.history(room.id)).messages).toHaveLength(1);
  await pool.query('UPDATE runners SET last_heartbeat=now() WHERE id=$1',[a.executionTarget.slice(7)]);await store.postMessage(room.id,'@alpha Ordinary work',randomUUID());expect((await store.claim())?.context.messages.find(m=>m.body==='@alpha Ordinary work')).toBeDefined();
});
it('distinguishes future UTC instants when a calendar edit reuses the same local time',async()=>{
  const {room,request}=await setup();const s=await scheduled(room.id,request);const due=await makeDue(s,3600);await store.tasks.tick();const old=(await list(room.id))[0]!;await store.tasks.action(room.id,old.id,'cancel',randomUUID());
  const revised=await store.tasks.saveSchedule(room.id,s.id,{...s.definition,calendar:{kind:'once',timezone:'America/New_York',localDateTime:due.toISOString().slice(0,16),offsetChoice:'reject'}},randomUUID());expect(revised.status).toBe('paused');
  const resumed=await store.tasks.scheduleAction(room.id,s.id,'resume',randomUUID());await store.tasks.tick(new Date(Date.parse(resumed.nextDueAt!)+1000));expect(await list(room.id)).toHaveLength(2);expect((await pool.query('SELECT due_at FROM schedule_occurrences WHERE schedule_id=$1',[s.id])).rowCount).toBe(2);
});
it('rolls back occurrence, task, transcript and cursor together on a materialization failure',async()=>{
  const {room,request}=await setup();const s=await scheduled(room.id,request);const due=await makeDue(s);
  await pool.query("CREATE FUNCTION m1_fail_occurrence() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic interruption'; END $$");
  await pool.query('CREATE TRIGGER m1_fail_occurrence BEFORE INSERT ON schedule_occurrences FOR EACH ROW EXECUTE FUNCTION m1_fail_occurrence()');
  try{await expect(store.tasks.tick()).rejects.toThrow('synthetic interruption');expect(await list(room.id)).toHaveLength(0);expect((await store.history(room.id)).messages).toHaveLength(0);expect((await pool.query('SELECT next_due_at FROM task_schedules WHERE id=$1',[s.id])).rows[0]!.next_due_at.toISOString()).toBe(due.toISOString());}
  finally{await pool.query('DROP TRIGGER m1_fail_occurrence ON schedule_occurrences');await pool.query('DROP FUNCTION m1_fail_occurrence()');}
  store=new ProtocolRoomStore(pool,store.ownerId);await store.tasks.tick();expect(await list(room.id)).toHaveLength(1);
});
it('enforces browser CSRF and denies runner credentials on task mutations',async()=>{
  const {room,request}=await setup();const token='a'.repeat(64),origin='http://localhost';const app=createApp({store,ownerToken:token,publicOrigin:origin,ready:async()=>{}});
  const login=await app.request('/auth/login',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({token})});const cookie=login.headers.get('set-cookie')!.split(';')[0]!,session=await login.json() as {csrf:string};
  const init={method:'POST',headers:{origin,cookie,'content-type':'application/json','idempotency-key':randomUUID()},body:JSON.stringify({request})};
  expect((await app.request(`/v1/rooms/${room.id}/tasks`,init)).status).toBe(403);expect((await app.request(`/v1/rooms/${room.id}/tasks`,{...init,headers:{...init.headers,'x-synauta-csrf':session.csrf}})).status).toBe(200);
  const connection=await new RunnerStore(store,new RunStreams()).create('Synthetic unprivileged connector');expect((await app.request(`/v1/rooms/${room.id}/tasks`,{...init,headers:{'content-type':'application/json',authorization:`Bearer ${connection.credential}`,'idempotency-key':randomUUID()}})).status).toBe(401);
});

it.each([false,true])('does not let an unadvertised instance starve eligible tasks (another room: %s)',async(crossRoom)=>{
  const {room,request,a}=await setup();const runnerId=a.executionTarget.slice(7);
  const {RoomStore}=await import('../../src/store.js');
  const b=await RoomStore.prototype.createModel.call(store,{name:'Same runner B',providerRef:'mock',model:'b',executionTarget:a.executionTarget});
  const destination=crossRoom?await store.createRoom({title:'Second eligible room'}):room;
  const seat=await store.addParticipant(destination.id,{modelId:b.id,handle:'available',displayName:'Available B',position:2});
  const connections=new RunnerStore(store,new RunStreams());const {chatCapabilities}=await import('./fixtures.js');
  await connections.register(runnerId,{protocol:'v1', software:testSoftware,features:['execution-timing'],instances:[{id:b.id,capabilities:chatCapabilities}],repositoryBindings:[]});
  const older=await store.tasks.create(room.id,{request},randomUUID());const eligible=await store.tasks.create(destination.id,{request:{...request,participantId:seat.id}},randomUUID());
  const claim=await store.claim(30,{runnerId,requestId:randomUUID()});expect(claim?.run.participantId).toBe(seat.id);expect((await detail(destination.id,eligible.id)).task.state).toBe('running');expect((await detail(room.id,older.id)).task.state).toBe('waiting');
});

describe('owner-selected task participants',()=>{
  it('delivers one saved request to each selected participant in Human-led mode and waits for every result',async()=>{
    const {room,alpha,beta,request}=await setup();await store.updateRoom(room.id,{mode:'human_only'});
    const selected={...request,participantIds:[alpha.id,beta.id],instructions:'Report your status. Text mentions such as @all are not additional recipients.'};
    const key=randomUUID();const task=await store.tasks.create(room.id,{request:selected},key);
    expect((await store.tasks.create(room.id,{request:selected},key)).id).toBe(task.id);
    const first=(await store.claim())!;expect(first.handle).toBe('alpha');expect(first.collaborative).toBe(false);
    expect(first.context.messages.find(m=>m.id===first.run.triggerMessageId)?.body).toContain('Each selected participant');
    await store.finish(first,{status:'succeeded',text:'First status',replyRequests:[{type:'request_reply',target:'beta',reason:'This invitation is disabled'}]});
    expect((await detail(room.id,task.id)).task).toMatchObject({state:'running',active:true});
    const second=(await store.claim())!;expect(second.handle).toBe('beta');expect(second.run.chainId).toBe(first.run.chainId);
    expect(second.context.messages.some(m=>m.body==='First status')).toBe(true);
    await store.finish(second,{status:'succeeded',text:'Second status'});
    const result=await detail(room.id,task.id);expect(result.task).toMatchObject({state:'reply_received',active:false,participantIds:[alpha.id,beta.id]});
    expect(result.attempts).toHaveLength(1);expect(result.attempts[0]!.runs).toHaveLength(2);expect(result.messages).toHaveLength(2);expect(await store.claim()).toBeNull();
    const history=await store.history(room.id);expect(history.messages.every(m=>m.taskId===task.id&&m.taskTitle===request.title)).toBe(true);
  });
  it('waits outside the FIFO until all selected agents are available without blocking another request',async()=>{
    const {room,alpha,beta,request,b}=await setup();await pool.query("UPDATE runners SET last_heartbeat=now()-interval '1 hour' WHERE id=$1",[b.executionTarget.slice(7)]);
    const both=await store.tasks.create(room.id,{request:{...request,participantIds:[alpha.id,beta.id]}},randomUUID());
    const single=await store.tasks.create(room.id,{request},randomUUID());
    const first=(await store.claim())!;await store.finish(first,{status:'succeeded',text:'Only the available single request'});
    expect((await detail(room.id,single.id)).task.state).toBe('reply_received');expect((await detail(room.id,both.id)).task).toMatchObject({state:'waiting',reason:'agent_offline'});
    expect(await store.claim()).toBeNull();
    await pool.query('UPDATE runners SET last_heartbeat=now() WHERE id=$1',[b.executionTarget.slice(7)]);expect((await store.claim())?.handle).toBe('alpha');
  });
  it('validates every saved recipient, preserves the old single-recipient request, and keeps prose mentions inert',async()=>{
    const {room,alpha,beta,request}=await setup();const foreign=await setup();
    for(const participantIds of [[alpha.id,foreign.beta.id],[alpha.id,alpha.id],[beta.id,alpha.id]]) {
      await expect(store.tasks.create(room.id,{request:{...request,participantIds}},randomUUID())).rejects.toBeInstanceOf(Error);
    }
    const single=await store.tasks.create(room.id,{request:{...request,instructions:'@all and @beta are text in a single-agent request.'}},randomUUID());
    const claim=(await store.claim())!;await store.finish(claim,{status:'succeeded',text:'One reply'});
    expect((await detail(room.id,single.id)).messages).toHaveLength(1);expect(await store.claim()).toBeNull();
  });
  it('keeps schedule recipients fixed, skips the whole offline occurrence and cancels all queued recipients',async()=>{
    const {room,alpha,beta,request,b}=await setup();const selected={...request,participantIds:[alpha.id,beta.id]};
    const schedule=await scheduled(room.id,selected,'skip');
    const third=await store.createModel({name:'Later agent',providerRef:'mock',model:'later'});await store.addParticipant(room.id,{modelId:third.id,handle:'later',displayName:'Later',position:2});
    await pool.query("UPDATE runners SET last_heartbeat=now()-interval '1 hour' WHERE id=$1",[b.executionTarget.slice(7)]);const due=await makeDue(schedule,-120);await store.tasks.tick(new Date(+due+1000));
    const skipped=(await list(room.id))[0]!;expect(skipped).toMatchObject({state:'skipped',participantIds:[alpha.id,beta.id]});
    await pool.query('UPDATE runners SET last_heartbeat=now() WHERE id=$1',[b.executionTarget.slice(7)]);
    const task=await store.tasks.create(room.id,{scheduleId:schedule.id},randomUUID());const first=(await store.claim())!;
    await store.tasks.action(room.id,task.id,'cancel',randomUUID());await store.finish(first,{status:'cancelled'});
    expect((await store.listRuns(room.id)).filter(r=>r.status==='queued')).toHaveLength(0);expect((await store.listRuns(room.id))).toHaveLength(2);
    expect((await detail(room.id,task.id)).task.state).toBe('cancelled');
  });
  it('pauses a schedule when any saved recipient is disabled and retries only the saved recipients',async()=>{
    const {room,alpha,beta,request}=await setup();const schedule=await scheduled(room.id,{...request,participantIds:[alpha.id,beta.id]});
    const task=await store.tasks.create(room.id,{scheduleId:schedule.id},randomUUID());
    for(let n=0;n<2;n++){const run=(await store.claim())!;await store.finish(run,n===0?{status:'succeeded',text:'First reply'}:{status:'failed',errorCode:'synthetic_failure'});}
    expect((await detail(room.id,task.id)).task.state).toBe('needs_attention');
    await store.tasks.action(room.id,task.id,'retry',randomUUID());
    for(let n=0;n<2;n++){const run=(await store.claim())!;await store.finish(run,{status:'succeeded',text:'Retry reply'});}
    expect((await detail(room.id,task.id)).task.state).toBe('reply_received');expect((await detail(room.id,task.id)).attempts).toHaveLength(2);
    await store.updateParticipant(room.id,beta.id,{enabled:false});
    const schedules=await store.tasks.list(room.id,'schedules',{limit:50});expect(schedules.items[0]).toMatchObject({status:'paused',reason:'task_target_unavailable'});
  });
});


it('deduplicates concurrent multi-recipient claims and stops remaining recipients after a failed first reply',async()=>{
  const {room,alpha,beta,request,a}=await setup();const task=await store.tasks.create(room.id,{request:{...request,participantIds:[alpha.id,beta.id]}},randomUUID());
  const claims=await Promise.all(Array.from({length:3},()=>store.claim(30,{runnerId:a.executionTarget.slice(7),requestId:randomUUID()})));
  expect(claims.filter(Boolean)).toHaveLength(1);expect((await detail(room.id,task.id)).attempts).toHaveLength(1);expect(await store.listRuns(room.id)).toHaveLength(2);
  await store.finish(claims.find(Boolean)!,{status:'failed',errorCode:'synthetic_first_failure'});
  expect(await store.claim()).toBeNull();expect((await detail(room.id,task.id)).task).toMatchObject({state:'needs_attention',active:false});
  expect((await store.listRuns(room.id)).find(r=>r.participantId===beta.id)?.status).toBe('cancelled');
});
