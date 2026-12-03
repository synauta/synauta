// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { RoomLimits, ScheduleView, TaskView } from '@synauta/contracts';
import type { Message, ScheduleInput, TaskInput } from '@synauta/contracts';
import { attachmentView, hydrateAttachments } from './attachments.js';
import { ChainState } from './chains.js';
import { DomainError } from './errors.js';
import { latestSlot, nextSlot, previewCalendar } from './task-calendar.js';
import { messageView, runView } from './store.js';
import type { RoomStore } from './store.js';

type Row = Record<string, unknown>;
type Page = {cursor?: string | undefined; limit: number};
const iso = (v: unknown) => v instanceof Date ? v.toISOString() : String(v);
const taskView = (r: Row) => TaskView.parse({...r.request as TaskInput,id:r.id,roomId:r.room_id,scheduleId:r.schedule_id,revision:r.revision,state:r.state,reason:r.reason,active:r.active,dueAt:iso(r.due_at),startBy:iso(r.start_by),triggerMessageId:r.trigger_message_id,createdAt:iso(r.created_at),updatedAt:iso(r.updated_at)});
const scheduleView = (r: Row) => ScheduleView.parse({id:r.id,roomId:r.room_id,revision:r.revision,definition:r.definition,status:r.status,reason:r.reason,nextDueAt:r.next_due_at ? iso(r.next_due_at) : null,createdAt:iso(r.created_at)});
const idleSql = `NOT EXISTS (SELECT 1 FROM runs q WHERE q.room_id=r.id AND (q.status='running' OR (q.status='queued' AND NOT EXISTS (SELECT 1 FROM runs root WHERE root.chain_id=q.chain_id AND root.chain_state->>'status' IN ('paused','stopped')))))`;
const advertisedSql = `p.enabled AND t.enabled AND t.adapter='external-agent' AND EXISTS (SELECT 1 FROM runners runner WHERE runner.id=$3 AND runner.owner_id=$1 AND runner.status='active' AND runner.last_heartbeat>clock_timestamp()-interval '45 seconds' AND runner.instances @> jsonb_build_array(jsonb_build_object('id',t.id)))`;
const targetSql = `SELECT p.*, t.execution_target,t.id AS instance_id, (p.enabled AND t.enabled AND t.adapter='external-agent' AND runner.status='active') AS valid, (runner.last_heartbeat>now()-interval '45 seconds' AND runner.instances @> jsonb_build_array(jsonb_build_object('id',t.id))) AS online FROM room_participants p JOIN participant_templates t ON t.id=p.template_id LEFT JOIN runners runner ON 'runner:'||runner.id::text=t.execution_target WHERE p.id=$1 AND p.room_id=$2`;

/** Uses RoomStore's room locks, transcript, enqueue, chain and fencing pipeline. */
export class TaskStore {
  constructor(readonly store: RoomStore) {}
  private async event(c: PoolClient, type: string, task: Row | null, scheduleId: unknown, detail: object = {}) {
    await c.query('INSERT INTO task_events(task_id,schedule_id,type,detail) VALUES ($1,$2,$3,$4)',[task?.id ?? null,scheduleId ?? task?.schedule_id ?? null,type,JSON.stringify(detail)]);
  }
  private async change(c: PoolClient, row: Row, state: string, reason: string | null, active: boolean) {
    if (row.state===state && row.reason===reason && row.active===active) return;
    await c.query('UPDATE tasks SET state=$2,reason=$3,active=$4,updated_at=now() WHERE id=$1',[row.id,state,reason,active]);
    await this.event(c,state,row,null,{reason});
  }
  private async target(c: PoolClient, roomId: string, participantId: string) {
    return (await c.query<Row>(targetSql,[participantId,roomId])).rows[0];
  }
  private async validate(c: PoolClient, roomId: string, request: TaskInput) {
    if (!(await this.target(c,roomId,request.participantId))?.valid) throw new DomainError('task_target_unavailable',409);
    if (request.messageIds.length && (await c.query('SELECT id FROM messages WHERE room_id=$1 AND id=ANY($2::uuid[])',[roomId,request.messageIds])).rowCount!==request.messageIds.length) throw new DomainError('task_reference_unavailable',409);
    if (request.attachmentIds.length && (await c.query("SELECT id FROM attachments WHERE owner_id=$1 AND room_id=$2 AND message_id IS NOT NULL AND state='ready' AND id=ANY($3::uuid[])",[this.store.ownerId,roomId,request.attachmentIds])).rowCount!==request.attachmentIds.length) throw new DomainError('task_reference_unavailable',409);
  }
  private async command<T>(roomId: string, key: string, input: unknown, fn: (c: PoolClient, room: Row)=>Promise<T>): Promise<T> {
    const hash=createHash('sha256').update(JSON.stringify({roomId,input})).digest('hex');
    return this.store.transaction(async c=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`task-command:${this.store.ownerId}:${key}`]);
      const room=await this.store.room(c,roomId,true);
      const prior=(await c.query<Row>('SELECT * FROM task_commands WHERE owner_id=$1 AND request_key=$2',[this.store.ownerId,key])).rows[0];
      if (prior) {if(prior.request_hash!==hash) throw new DomainError('idempotency_conflict',409);return prior.result as T;}
      await this.reconcile(c,roomId);
      const result=await fn(c,room);
      await c.query('INSERT INTO task_commands(owner_id,request_key,request_hash,result) VALUES ($1,$2,$3,$4)',[this.store.ownerId,key,hash,JSON.stringify(result)]);
      return result;
    });
  }
  private async schedule(c: PoolClient, roomId: string, id: string) {
    const row=(await c.query<Row>('SELECT * FROM task_schedules WHERE id=$1 AND room_id=$2 AND owner_id=$3',[id,roomId,this.store.ownerId])).rows[0];
    if(!row) throw new DomainError('schedule_not_found',404);return row;
  }
  private async task(c: PoolClient, roomId: string, id: string) {
    const row=(await c.query<Row>('SELECT * FROM tasks WHERE id=$1 AND room_id=$2 AND owner_id=$3',[id,roomId,this.store.ownerId])).rows[0];
    if(!row) throw new DomainError('task_not_found',404);return row;
  }
  private async newTask(c: PoolClient, roomId: string, request: TaskInput, due: Date, startBy: Date, schedule: Row | null, state='waiting', reason: string | null=null) {
    const refs=(await c.query<Row>('SELECT * FROM messages WHERE room_id=$1 AND id=ANY($2::uuid[]) ORDER BY seq',[roomId,request.messageIds])).rows;
    const seat=await this.target(c,roomId,request.participantId);
    const body=[`Task: ${request.title}`,`Requested participant: ${String(seat?.display_name ?? 'Unavailable participant')} · Due: ${due.toISOString()} · ${schedule ? `Schedule ${schedule.id}, revision ${schedule.revision}` : 'Manual request'}`,request.instructions,request.expectedResult ? `Expected result: ${request.expectedResult}` : '',...refs.map(m=>`Reference #${m.seq} (${m.author}; excerpt, up to 500 characters):\n${String(m.body).slice(0,500)}`)].filter(Boolean).join('\n\n');
    const trigger=await this.store.append(c,roomId,'system','Task',body);
    const row=(await c.query<Row>('INSERT INTO tasks(owner_id,room_id,participant_id,schedule_id,revision,request,state,reason,active,due_at,start_by,trigger_message_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *',[this.store.ownerId,roomId,request.participantId,schedule?.id ?? null,schedule?.revision ?? null,JSON.stringify(request),state,reason,state==='waiting',due,startBy,trigger.id])).rows[0]!;
    await this.event(c,state,row,null,{dueAt:due.toISOString(),reason});return row;
  }
  async create(roomId: string, input: {request?: TaskInput | undefined; scheduleId?: string | undefined}, key: string) {
    return this.command(roomId,key,{op:'create-task',input},async(c,room)=>{
      if(room.status!=='active') throw new DomainError('room_not_active',409);
      const schedule=input.scheduleId ? await this.schedule(c,roomId,input.scheduleId) : null;
      if(schedule?.status==='archived') throw new DomainError('schedule_archived',409);
      const request=input.request ?? (schedule!.definition as ScheduleInput).request;
      await this.validate(c,roomId,request);
      if(schedule && (await c.query('SELECT id FROM tasks WHERE schedule_id=$1 AND active',[schedule.id])).rowCount) throw new DomainError('schedule_task_active',409);
      const now=(await c.query<{at:Date}>('SELECT clock_timestamp() AS at')).rows[0]!.at;return taskView(await this.newTask(c,roomId,request,now,new Date(+now+86400000),schedule));
    });
  }
  async saveSchedule(roomId: string, id: string | null, definition: ScheduleInput, key: string) {
    return this.command(roomId,key,{op:'save-schedule',id,definition},async(c,room)=>{
      if(room.status!=='active') throw new DomainError('room_not_active',409);
      await this.validate(c,roomId,definition.request);
      const now=(await c.query<{at:Date}>('SELECT clock_timestamp() AS at')).rows[0]!.at;previewCalendar(definition.calendar,now);
      let row: Row;
      if(id) {
        const prior=await this.schedule(c,roomId,id);
        if(prior.status==='archived') throw new DomainError('schedule_archived',409);
        await this.cancelPending(c,id,'schedule_edited');
        row=(await c.query<Row>("UPDATE task_schedules SET participant_id=$2,revision=revision+1,definition=$3,next_due_at=$4,status=CASE WHEN status='finished' THEN 'paused' ELSE status END WHERE id=$1 RETURNING *",[id,definition.request.participantId,JSON.stringify(definition),nextSlot(definition.calendar,now)!.dueAt])).rows[0]!;
      } else row=(await c.query<Row>('INSERT INTO task_schedules(owner_id,room_id,participant_id,definition,next_due_at) VALUES ($1,$2,$3,$4,$5) RETURNING *',[this.store.ownerId,roomId,definition.request.participantId,JSON.stringify(definition),nextSlot(definition.calendar,now)!.dueAt])).rows[0]!;
      await c.query('INSERT INTO schedule_revisions(schedule_id,revision,definition) VALUES ($1,$2,$3)',[row.id,row.revision,JSON.stringify(definition)]);
      await this.event(c,id ? 'schedule_edited' : 'schedule_created',null,row.id,{revision:row.revision,definition});return scheduleView(row);
    });
  }
  private async cancelPending(c: PoolClient, id: unknown, reason: string, state='cancelled') {
    const pending=(await c.query<Row>("SELECT * FROM tasks WHERE schedule_id=$1 AND state='waiting' AND active",[id])).rows;
    for(const task of pending) await this.change(c,task,state,reason,false);
  }
  async scheduleAction(roomId: string, id: string, action: 'pause'|'resume'|'archive', key: string) {
    return this.command(roomId,key,{op:'schedule-action',id,action},async(c,room)=>{
      const row=await this.schedule(c,roomId,id);
      if(row.status==='archived') throw new DomainError('schedule_archived',409);
      let due: Date | null=null;
      if(action==='resume') {
        if(room.status!=='active') throw new DomainError('room_not_active',409);
        await this.validate(c,roomId,(row.definition as ScheduleInput).request);
        due=nextSlot((row.definition as ScheduleInput).calendar,(await c.query<{at:Date}>('SELECT clock_timestamp() AS at')).rows[0]!.at)?.dueAt ?? null;
        if(!due) throw new DomainError('schedule_time_in_past');
      } else await this.cancelPending(c,id,`schedule_${action==='pause'?'paused':'archived'}`);
      const updated=(await c.query<Row>('UPDATE task_schedules SET status=$2,reason=$3,next_due_at=$4 WHERE id=$1 RETURNING *',[id,action==='resume'?'active':action==='pause'?'paused':'archived',action==='resume'?null:'owner_action',due])).rows[0]!;
      await this.event(c,`schedule_${action}`,null,id);return scheduleView(updated);
    });
  }
  async action(roomId: string, id: string, action: 'complete'|'retry'|'cancel', key: string) {
    return this.command(roomId,key,{op:'task-action',id,action},async(c,room)=>{
      const row=await this.task(c,roomId,id);
      if(action==='complete') {
        if(row.active || !['reply_received','needs_attention'].includes(String(row.state))) throw new DomainError('task_not_acceptible',409);
        await this.change(c,row,'completed',null,false);
      } else if(action==='retry') {
        if(row.active || !['reply_received','needs_attention','missed','skipped','cancelled'].includes(String(row.state))) throw new DomainError('task_not_retryable',409);
        if(room.status!=='active') throw new DomainError('room_not_active',409);
        await this.validate(c,roomId,row.request as TaskInput);
        if(row.schedule_id && (await c.query('SELECT id FROM tasks WHERE schedule_id=$1 AND active AND id<>$2',[row.schedule_id,id])).rowCount) throw new DomainError('schedule_task_active',409);
        await c.query("UPDATE tasks SET state='waiting',active=true,reason=NULL,due_at=now(),start_by=now()+interval '24 hours',updated_at=now() WHERE id=$1",[id]);
        await this.event(c,'retry_requested',row,null,{warning:'Prior external actions may already have happened.'});
      } else {
        if(!row.active) throw new DomainError('task_not_active',409);
        const attempts=(await c.query<{chain_id:string}>('SELECT chain_id FROM task_attempts WHERE task_id=$1',[id])).rows;
        for(const attempt of attempts) await this.store.stopLocked(c,attempt.chain_id,room,'task_cancelled');
        const running=Boolean((await c.query("SELECT 1 FROM runs q JOIN task_attempts a ON a.chain_id=q.chain_id WHERE a.task_id=$1 AND q.status='running'",[id])).rowCount);
        await this.change(c,row,'cancelled',running?'cancellation_pending':'owner_cancelled',running);
      }
      return taskView(await this.task(c,roomId,id));
    });
  }
  /** Caller must hold the room lock. Reconcile every exit from execution, including failures. */
  async reconcile(c: PoolClient, roomId: string, at?: Date) {
    const now=at ?? (await c.query<{at:Date}>('SELECT clock_timestamp() AS at')).rows[0]!.at;
    const room=await this.store.room(c,roomId);
    const schedules=(await c.query<Row>("SELECT * FROM task_schedules WHERE room_id=$1 AND status='active'",[roomId])).rows;
    for(const s of schedules) {
      const invalid=!(await this.target(c,roomId,String(s.participant_id)))?.valid;
      if(room.status==='archived' || invalid) {
        const reason=invalid?'task_target_unavailable':'room_archived';
        await c.query("UPDATE task_schedules SET status='paused',reason=$2,next_due_at=NULL WHERE id=$1",[s.id,reason]);
        await this.cancelPending(c,s.id,reason,invalid?'needs_attention':'cancelled');await this.event(c,'schedule_paused',null,s.id,{reason});
      }
    }
    const rows=(await c.query<Row>('SELECT * FROM tasks WHERE room_id=$1 AND active',[roomId])).rows;
    for(const row of rows) {
      if(row.state==='waiting') {
        if(room.status==='archived') await this.change(c,row,'cancelled','room_archived',false);
        else if(!(await this.target(c,roomId,String(row.participant_id)))?.valid) await this.change(c,row,'needs_attention','task_target_unavailable',false);
        else if(+new Date(iso(row.start_by))<=+now) await this.change(c,row,'missed','start_window_expired',false);
        continue;
      }
      const runs=(await c.query<Row>('SELECT q.* FROM runs q JOIN task_attempts a ON a.chain_id=q.chain_id WHERE a.task_id=$1 ORDER BY q.queue_seq',[row.id])).rows;
      const active=runs.some(r=>['running','queued'].includes(String(r.status))) || runs.some(r=>r.chain_state && (ChainState.parse(r.chain_state).pending.length>0 || ChainState.parse(r.chain_state).status==='paused'));
      const paused=runs.some(r=>r.chain_state && ChainState.parse(r.chain_state).status==='paused');
      if(row.state==='cancelled') {await this.change(c,row,'cancelled',active?'cancellation_pending':'owner_cancelled',active);continue;}
      // Earlier attempts remain visible but only the latest chain decides this attempt's result.
      const lastChain=runs.at(-1)?.chain_id, latest=runs.filter(r=>r.chain_id===lastChain);
      if(paused && active) await this.change(c,row,'needs_attention','chain_paused',true);
      else if(active) await this.change(c,row,'running',null,true);
      else if(latest.length && latest.every(r=>r.status==='succeeded') && !latest.some(r=>r.chain_state && ChainState.parse(r.chain_state).status==='stopped')) await this.change(c,row,'reply_received',null,false);
      else await this.change(c,row,'needs_attention',String(latest.find(r=>r.status!=='succeeded')?.error_code ?? 'execution_stopped'),false);
    }
  }
  /** Bounded catch-up: at most one occurrence and one missed-range event per schedule. */
  async tick(at?: Date) {
    const now=at ?? (await this.store.pool.query<{at:Date}>('SELECT clock_timestamp() AS at')).rows[0]!.at;
    const ids=(await this.store.pool.query<{id:string}>(`SELECT r.id FROM rooms r WHERE r.owner_id=$1 AND (EXISTS (SELECT 1 FROM task_schedules s WHERE s.room_id=r.id AND s.status='active' AND s.next_due_at<=$2) OR EXISTS (SELECT 1 FROM tasks t WHERE t.room_id=r.id AND t.active AND t.state='waiting' AND t.start_by<=$2)) ORDER BY r.id LIMIT 100`,[this.store.ownerId,now])).rows;
    for(const {id} of ids) await this.store.transaction(async c=>{
      await this.store.room(c,id,true);await this.reconcile(c,id,now);
      const due=(await c.query<Row>("SELECT * FROM task_schedules WHERE room_id=$1 AND status='active' AND next_due_at<=$2 ORDER BY next_due_at,id",[id,now])).rows;
      for(const s of due) {
        const def=s.definition as ScheduleInput, slot=latestSlot(def.calendar,now);
        if(!slot || +slot.dueAt<+new Date(iso(s.next_due_at))) continue;
        if(+slot.dueAt>+new Date(iso(s.next_due_at))) await this.event(c,'missed_range',null,s.id,{from:iso(s.next_due_at),before:slot.dueAt.toISOString(),reason:'scheduler_downtime'});
        const next=nextSlot(def.calendar,now);
        await c.query('UPDATE task_schedules SET next_due_at=$2,status=$3 WHERE id=$1',[s.id,next?.dueAt ?? null,next?'active':'finished']);
        if((await c.query('SELECT 1 FROM schedule_occurrences WHERE schedule_id=$1 AND due_at=$2',[s.id,slot.dueAt])).rowCount) continue;
        const startBy=new Date(+slot.dueAt+(def.unavailable==='wait'?86400000:60000));
        const overlap=(await c.query<Row>('SELECT id FROM tasks WHERE schedule_id=$1 AND active',[s.id])).rows[0];
        const ready=(await c.query(`SELECT id FROM rooms r WHERE r.id=$1 AND r.status='active' AND NOT r.paused AND ${idleSql}`,[id])).rowCount && (await this.target(c,id,def.request.participantId))?.online;
        const state=slot.skipped?'skipped':+now>=+startBy?'missed':overlap?'skipped':def.unavailable==='skip'&&!ready?'skipped':'waiting';
        const reason=slot.skipped?'nonexistent_local_time':state==='missed'?'start_window_expired':overlap?'previous_task_active':state==='skipped'?'unavailable_at_due':null;
        const task=await this.newTask(c,id,def.request,slot.dueAt,startBy,s,state,reason);
        await c.query('INSERT INTO schedule_occurrences(schedule_id,revision,local_key,due_at,task_id) VALUES ($1,$2,$3,$4,$5)',[s.id,s.revision,slot.key,slot.dueAt,task.id]);
        if(overlap) await this.event(c,'overlap',task,null,{previousTaskId:overlap.id,dueAt:slot.dueAt.toISOString()});
      }
    });
  }
  /** Fallback admission only: existing runnable FIFO heads always take precedence. */
  async admit(c: PoolClient, runnerId: string) {
    const room=(await c.query<Row>(`SELECT r.* FROM rooms r WHERE r.owner_id=$1 AND r.status='active' AND NOT r.paused AND ${idleSql} AND EXISTS (SELECT 1 FROM tasks task JOIN room_participants p ON p.id=task.participant_id JOIN participant_templates t ON t.id=p.template_id WHERE task.room_id=r.id AND task.state='waiting' AND task.active AND task.start_by>clock_timestamp() AND task.due_at<=clock_timestamp() AND t.execution_target=$2 AND ${advertisedSql}) ORDER BY r.created_at LIMIT 1 FOR UPDATE OF r SKIP LOCKED`,[this.store.ownerId,`runner:${runnerId}`,runnerId])).rows[0];
    if(!room) return null;
    const id=String(room.id);await this.store.room(c,id,true);await this.reconcile(c,id);
    if(!(await c.query(`SELECT id FROM rooms r WHERE r.id=$1 AND NOT r.paused AND r.status='active' AND ${idleSql}`,[id])).rowCount) return null;
    const task=(await c.query<Row>(`SELECT task.* FROM tasks task JOIN room_participants p ON p.id=task.participant_id JOIN participant_templates t ON t.id=p.template_id WHERE task.room_id=$1 AND task.state='waiting' AND task.active AND task.start_by>clock_timestamp() AND task.due_at<=clock_timestamp() AND t.execution_target=$2 AND ${advertisedSql.replace('runner.owner_id=$1','runner.owner_id=$4')} ORDER BY task.due_at,task.created_at,task.id LIMIT 1`,[id,`runner:${runnerId}`,runnerId,this.store.ownerId])).rows[0];
    if(!task) return null;
    const target=await this.target(c,id,String(task.participant_id));if(!target?.valid || !target.online) return null;
    await c.query('SAVEPOINT task_admission');
    const original=(await c.query<Row>('SELECT * FROM messages WHERE id=$1',[task.trigger_message_id])).rows[0]!;
    const trigger=await this.store.append(c,id,'system','Task delivery',`Task attempt requested for ${iso(task.due_at)}. Start before ${iso(task.start_by)}.\n\n${String(original.body)}`,{replyTo:String(task.trigger_message_id)});
    const chain=randomUUID();const run=await this.store.enqueue(c,id,String(task.participant_id),trigger.id,chain,`task:${task.id}:${chain}`);
    await c.query('INSERT INTO task_attempts(task_id,chain_id,root_run_id) VALUES ($1,$2,$3)',[task.id,chain,run.id]);
    await this.change(c,task,'running',null,true);return this.store.room(c,id);
  }
  async attachReferences(c: PoolClient, trigger: Message): Promise<Message> {
    const task=(await c.query<Row>('SELECT t.request FROM tasks t JOIN task_attempts a ON a.task_id=t.id JOIN runs q ON q.id=a.root_run_id WHERE q.trigger_message_id=$1',[trigger.id])).rows[0];
    if(!task) return trigger;
    const ids=(task.request as TaskInput).attachmentIds;
    const files=(await c.query<Row>("SELECT * FROM attachments WHERE id=ANY($1::uuid[]) AND room_id=$2 AND owner_id=$3 AND state='ready' AND message_id IS NOT NULL",[ids,trigger.roomId,this.store.ownerId])).rows;
    if(files.length!==ids.length) throw new DomainError('task_reference_unavailable',409);
    const room=await this.store.room(c,trigger.roomId);
    if(files.some(file=>Number(file.size)>RoomLimits.parse(room.limits).maxAttachmentMb*1024*1024))throw new DomainError('attachment_too_large',413);
    return {...trigger,attachments:files.map(attachmentView)};
  }
  private async page(c: PoolClient, table: 'tasks'|'task_schedules'|'task_events', column: 'room_id'|'task_id'|'schedule_id', id: string, q: Page) {
    let cursor: Row | undefined;
    if(q.cursor) {cursor=(await c.query<Row>(`SELECT * FROM ${table} WHERE id=$1 AND ${column}=$2`,[q.cursor,id])).rows[0];if(!cursor) throw new DomainError('invalid_cursor');}
    const rows=(await c.query<Row>(`SELECT * FROM ${table} WHERE ${column}=$1 AND ($2::timestamptz IS NULL OR (created_at,id)<($2,$3::uuid)) ORDER BY created_at DESC,id DESC LIMIT $4`,[id,cursor?.created_at ?? null,cursor?.id ?? null,q.limit+1])).rows;
    return {rows:rows.slice(0,q.limit),nextCursor:rows.length>q.limit ? String(rows[q.limit-1]!.id) : null};
  }
  private async explainMany(c: PoolClient, rows: Row[]) {
    const waiting=rows.filter(r=>r.state==='waiting').map(r=>r.id);
    const reasons=waiting.length ? (await c.query<{id:string;reason:string}>(`SELECT task.id, CASE
      WHEN runner.status IS DISTINCT FROM 'active' OR runner.last_heartbeat IS NULL OR runner.last_heartbeat<=clock_timestamp()-interval '45 seconds' OR NOT (runner.instances @> jsonb_build_array(jsonb_build_object('id',t.id))) THEN 'agent_offline'
      WHEN r.paused THEN 'room_paused' WHEN NOT (${idleSql}) THEN 'room_busy' ELSE 'waiting_for_agent_claim' END AS reason
      FROM tasks task JOIN rooms r ON r.id=task.room_id JOIN room_participants p ON p.id=task.participant_id JOIN participant_templates t ON t.id=p.template_id LEFT JOIN runners runner ON 'runner:'||runner.id::text=t.execution_target
      WHERE task.id=ANY($1::uuid[]) AND task.owner_id=$2`,[waiting,this.store.ownerId])).rows : [];
    return rows.map(row=>taskView({...row,reason:reasons.find(r=>r.id===row.id)?.reason ?? row.reason}));
  }
  async cards(roomId: string) {
    const page=await this.list(roomId,'tasks',{limit:100});
    return page.items.map(item=>{const t=TaskView.parse(item);return {id:t.id,title:t.title,participantId:t.participantId,triggerMessageId:t.triggerMessageId,state:t.state,reason:t.reason,dueAt:t.dueAt,startBy:t.startBy,scheduleId:t.scheduleId};});
  }
  async list(roomId: string, kind: 'tasks'|'schedules', q: Page) {
    return this.store.transaction(async c=>{await this.store.room(c,roomId);const p=await this.page(c,kind==='tasks'?'tasks':'task_schedules','room_id',roomId,q);return {items:kind==='tasks'?await this.explainMany(c,p.rows):p.rows.map(scheduleView),nextCursor:p.nextCursor};});
  }
  async detail(roomId: string, id: string, q: Page & {runCursor?: string | undefined}) {
    return this.store.transaction(async c=>{
      await this.store.room(c,roomId);const task=await this.task(c,roomId,id);const page=await this.page(c,'task_events','task_id',id,q);
      let cursor: Row | undefined;
      if(q.runCursor) {cursor=(await c.query<Row>('SELECT q.* FROM runs q JOIN task_attempts a ON a.chain_id=q.chain_id WHERE q.id=$1 AND a.task_id=$2',[q.runCursor,id])).rows[0];if(!cursor)throw new DomainError('invalid_cursor');}
      const found=(await c.query<Row>('SELECT q.* FROM runs q JOIN task_attempts a ON a.chain_id=q.chain_id WHERE a.task_id=$1 AND ($2::integer IS NULL OR q.queue_seq<$2) ORDER BY q.queue_seq DESC LIMIT 51',[id,cursor?.queue_seq ?? null])).rows;
      const runs=found.slice(0,50);
      const attempts=(await c.query<Row>('SELECT * FROM task_attempts WHERE task_id=$1 AND chain_id=ANY($2::uuid[]) ORDER BY created_at DESC,id DESC',[id,[...new Set(runs.map(r=>r.chain_id))]])).rows;
      const messages=(await c.query<Row>('SELECT * FROM messages WHERE id=ANY($1::uuid[]) ORDER BY seq',[runs.map(r=>r.result_message_id).filter(Boolean)])).rows;
      return {task:(await this.explainMany(c,[task]))[0]!,attempts:attempts.map(a=>({id:String(a.id),taskId:id,chainId:String(a.chain_id),createdAt:iso(a.created_at),runs:runs.filter(r=>r.chain_id===a.chain_id).map(runView)})),messages:await hydrateAttachments(c,messages.map(messageView)),events:page.rows.map(e=>({id:String(e.id),type:String(e.type),detail:e.detail as Record<string,unknown>,createdAt:iso(e.created_at)})),nextEventCursor:page.nextCursor,nextRunCursor:found.length>50 ? String(runs.at(-1)!.id) : null};
    });
  }
  async history(roomId: string, id: string, q: Page) {
    return this.store.transaction(async c=>{await this.store.room(c,roomId);await this.schedule(c,roomId,id);const page=await this.page(c,'task_events','schedule_id',id,q);return {items:page.rows.map(e=>({id:String(e.id),type:String(e.type),dueAt:(e.detail as {dueAt?:string}).dueAt ?? null,taskId:e.task_id ? String(e.task_id) : null,detail:e.detail as Record<string,unknown>,createdAt:iso(e.created_at)})),nextCursor:page.nextCursor};});
  }
}
