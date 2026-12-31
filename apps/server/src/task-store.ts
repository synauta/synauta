// SPDX-License-Identifier: AGPL-3.0-only
import { upgradesFor } from './runner-policy.js';
import { supportedSql } from './integrations.js';
import { councilAgendaPages } from '@synauta/contracts';
import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { ActionApprovalRequest, ApprovalContinuation, RoomLimits, ScheduleView, TaskView, taskParticipantIds } from '@synauta/contracts';
import type { Handoff, Message, ScheduleInput, TaskInput } from '@synauta/contracts';
import { attachmentView, hydrateAttachments } from './attachments.js';
import { CouncilStore } from './council-store.js';
import { councilBudgetLock } from './council-budget.js';
import { CouncilScheduleBinding } from '@synauta/contracts';
import { ChainState } from './chains.js';
import { executionSecondsSql, meteredCostSql, overCostLimit, tighterLimits } from './execution.js';
import { DomainError } from './errors.js';
import { markedRow } from './assistant.js';
import { latestSlot, nextSlot, previewCalendar } from './task-calendar.js';
import { messageView, runView } from './store.js';
import type { RoomStore } from './store.js';

type Row = Record<string, unknown>;
type Page = {cursor?: string | undefined; limit: number};
const iso = (v: unknown) => v instanceof Date ? v.toISOString() : String(v);
const taskView = (r: Row) => TaskView.parse({...r.request as TaskInput,parentTaskId:r.parent_task_id ?? null,rootTaskId:r.root_task_id ?? r.id,depth:r.depth ?? 0,id:r.id,roomId:r.room_id,scheduleId:r.schedule_id,revision:r.revision,state:r.state,...r.upgradeConnector ? {upgradeConnector:r.upgradeConnector} : {},reason:r.reason,active:r.active,dueAt:iso(r.due_at),startBy:iso(r.start_by),triggerMessageId:r.trigger_message_id,createdAt:iso(r.created_at),updatedAt:iso(r.updated_at)});
const scheduleView = (r: Row) => ScheduleView.parse({id:r.id,roomId:r.room_id,revision:r.revision,definition:r.definition,council:r.council??null,status:r.status,reason:r.reason,nextDueAt:r.next_due_at ? iso(r.next_due_at) : null,createdAt:iso(r.created_at)});
const targetSql = `SELECT p.*, t.execution_target,t.id AS instance_id, (p.enabled AND t.enabled AND ${supportedSql('t')} AND runner.status='active') AS valid, (runner.last_heartbeat>now()-interval '45 seconds' AND runner.instances @> jsonb_build_array(jsonb_build_object('id',t.id))) AS online FROM room_participants p JOIN participant_templates t ON t.id=p.template_id LEFT JOIN runners runner ON 'runner:'||runner.id::text=t.execution_target WHERE p.id=$1 AND p.room_id=$2`;

/** Told to the agent in every turn of an item that may run beside others, and in what it hands off (v0.4.4). */
export const SIDE_BY_SIDE = 'Other items may be worked on at the same time as this one. Keep your work apart from theirs: in a repository or folder that others use, work in your own copy (your own clone or worktree, on your own branch), and do not change or clean up work that is not yours.';
/** Whether turns of independent items may run beside others in the room: not at a limit of 1, or in a repository that one turn at a time uses. */
const sharedRoomSql = (room: string) => `(${room}.parallel_items>1 AND NOT EXISTS (SELECT 1 FROM repository_bindings pb WHERE pb.id=${room}.repository_binding_id AND NOT pb.separate_copies))`;
/**
 * Whether a task is a turn of an independent plan item, or was handed off from one, except its integration (v0.4.4). A change of
 * a running plan is written and reviewed beside the work too, and a lead takes its turn beside it (C5).
 */
export const independentTaskSql = (task: string) => `EXISTS (SELECT 1 FROM tasks pt JOIN work_turns pw ON pw.task_id IN (pt.id,pt.root_task_id) LEFT JOIN work_plan_items pi ON pi.work_item_id=pw.work_item_id
  WHERE pt.id=${task} AND ((pi.independent AND pw.stage<>'finish') OR pw.stage='lead' OR EXISTS (SELECT 1 FROM work_plan_changes pc WHERE pc.work_item_id=pw.work_item_id)))`;
/** Whether it may also run beside the other turns of its room now. */
export const parallelTaskSql = (task: string) => `(${independentTaskSql(task)} AND EXISTS (SELECT 1 FROM tasks st JOIN rooms sr ON sr.id=st.room_id WHERE st.id=${task} AND ${sharedRoomSql('sr')}))`;
const idleSql = `NOT EXISTS (SELECT 1 FROM runs q WHERE q.room_id=r.id AND ((q.status='running' AND (NOT q.parallel OR NOT ${sharedRoomSql('r')})) OR (q.status='queued' AND NOT EXISTS (SELECT 1 FROM task_attempts qa WHERE qa.chain_id=q.chain_id AND ${parallelTaskSql('qa.task_id')}) AND NOT EXISTS (SELECT 1 FROM runs root WHERE root.chain_id=q.chain_id AND root.chain_state->>'status' IN ('paused','stopped')))))`;
/** The work item whose turn a task is, or was handed off from; null for any other task. */
export const taskWorkItemSql = (task: string) => `(SELECT iw.work_item_id FROM tasks it JOIN work_turns iw ON iw.task_id IN (it.id,it.root_task_id) WHERE it.id=${task} LIMIT 1)`;

// A fan-out starts only when every saved recipient is available. It then uses the
// same ordered, bounded run chain as an owner-authored @all message.
export const allTargetsOnlineSql = `NOT EXISTS (
  SELECT 1 FROM jsonb_array_elements_text(coalesce(task.request->'participantIds',jsonb_build_array(task.participant_id::text))) selected(id)
  LEFT JOIN room_participants seat ON seat.id::text=selected.id AND seat.room_id=task.room_id
  LEFT JOIN participant_templates template ON template.id=seat.template_id
  LEFT JOIN runners connection ON 'runner:'||connection.id::text=template.execution_target
  WHERE seat.enabled IS NOT TRUE OR template.enabled IS NOT TRUE OR NOT coalesce(${supportedSql('template')},false)
    OR connection.status IS DISTINCT FROM 'active' OR connection.last_heartbeat IS NULL
    OR connection.last_heartbeat<=clock_timestamp()-interval '45 seconds'
    OR NOT (connection.instances @> jsonb_build_array(jsonb_build_object('id',template.id))))`;

export const allTargetsAcceptingSql = `NOT EXISTS (
  SELECT 1 FROM jsonb_array_elements_text(coalesce(task.request->'participantIds',jsonb_build_array(task.participant_id::text))) selected(id)
  JOIN room_participants seat ON seat.id::text=selected.id AND seat.room_id=task.room_id
  JOIN participant_templates template ON template.id=seat.template_id
  JOIN runners connection ON 'runner:'||connection.id::text=template.execution_target
  WHERE NOT connection.accepting_work)`;

/** Uses RoomStore's room locks, transcript, enqueue, chain and fencing pipeline. */
export class TaskStore {
  constructor(readonly store: RoomStore) {}
  private familyLimits(root:Row,room:Row) {
    const original=RoomLimits.parse(root.work_limits ?? room.limits),current=RoomLimits.parse(room.limits);
    return {...original,maxInvocations:Math.min(original.maxInvocations,current.maxInvocations),maxChainSeconds:Math.min(original.maxChainSeconds,current.maxChainSeconds),maxChainCostUsd:tighterLimits({c:original.maxChainCostUsd},{c:current.maxChainCostUsd}).c,maxFollowups:Math.min(original.maxFollowups,current.maxFollowups)};
  }
  async workContext(chainId: string,runId?:string,features:string[]=[]) {
    const work=features.includes('dispatch')?await this.store.work.context(chainId,features):undefined;
    const t=(await this.store.pool.query<Row>('SELECT t.* FROM tasks t JOIN task_attempts a ON a.task_id=t.id WHERE a.chain_id=$1 AND t.owner_id=$2',[chainId,this.store.ownerId])).rows[0];
    const council=t ? (await this.store.pool.query<{id:string;revision_id:string;agenda:unknown}>('SELECT id,revision_id,agenda FROM council_sessions WHERE task_id=$1 AND owner_id=$2',[t.root_task_id ?? t.id,this.store.ownerId])).rows[0] : undefined;
    const row=t&&runId ? (await this.store.pool.query<Row>('SELECT * FROM approval_requests WHERE id=$1 AND owner_id=$2 AND continuation_run_id=$3',[t.approval_id,this.store.ownerId,runId])).rows[0]:undefined;
    const request=row?ActionApprovalRequest.parse(row.request):undefined;
    const approval=row&&request?ApprovalContinuation.parse({approvalId:row.id,status:row.status,payloadHash:row.payload_hash,action:request.action,expiresAt:iso(row.expires_at),reason:row.reason,instructions:request.continuation}):undefined;
    return t ? {...(work?{work}:{}),...(approval?{approval}:{}),...(council ? {governance:{sessionId:council.id,revisionId:council.revision_id,agendaPages:councilAgendaPages(council.agenda)}} : {}),id:String(t.id),rootId:String(t.root_task_id ?? t.id),parentId:t.parent_task_id?String(t.parent_task_id):null,title:(t.request as TaskInput).title,depth:Number(t.depth)} : null;
  }
  /** The room lock serializes the entire task family, including all retry attempts. */
  async familyBudget(c: PoolClient, chainId: string, estimate=0) {
    const task=(await c.query<Row>('SELECT t.* FROM tasks t JOIN task_attempts a ON a.task_id=t.id WHERE a.chain_id=$1',[chainId])).rows[0];
    if(!task)return {reason:null,remainingSeconds:Infinity};
    return this.taskBudget(c,task,estimate);
  }
  private async taskBudget(c:PoolClient,task:Row,estimate=0) {
    const root=await this.task(c,String(task.room_id),String(task.root_task_id ?? task.id));
    const room=await this.store.room(c,String(task.room_id));const limits=this.familyLimits(root,room);
    const totals=(await c.query<{count:string;seconds:string;cost:string}>(`SELECT count(*) FILTER (WHERE q.started_at IS NOT NULL)::text AS count,
      coalesce(sum(${executionSecondsSql('q')}) FILTER (WHERE q.started_at IS NOT NULL),0)::text AS seconds,
      coalesce(sum(${meteredCostSql('q')}),0)::text AS cost
      FROM runs q JOIN task_attempts a ON a.chain_id=q.chain_id JOIN tasks t ON t.id=a.task_id WHERE coalesce(t.root_task_id,t.id)=$1`,[root.id])).rows[0]!;
    const remainingSeconds=limits.maxChainSeconds-Number(totals.seconds);
    const reason=Number(totals.count)>=limits.maxInvocations?'task_family_invocation_limit':remainingSeconds<=0?'task_family_duration_limit':overCostLimit(Number(totals.cost)+estimate,limits.maxChainCostUsd)?'task_family_cost_limit':null;
    return {reason,remainingSeconds};
  }
  async handoffs(c: PoolClient, run: Row, requests: Handoff[], sourceMessageId: string, outputIds: string[]) {
    const roomId=String(run.room_id),room=await this.store.room(c,roomId);
    const parent=(await c.query<Row>('SELECT t.* FROM tasks t JOIN task_attempts a ON a.task_id=t.id WHERE a.chain_id=$1',[run.chain_id])).rows[0];
    for(const request of requests) {
      let code:string|null=null;
      const source=(await c.query<Row>('SELECT * FROM room_participants WHERE id=$1',[run.participant_id])).rows[0];
      const target=(await c.query<Row>('SELECT * FROM room_participants WHERE room_id=$1 AND handle=$2',[roomId,request.target])).rows[0];
      if(!(run.runner_features as string[]).includes('task-handoff'))code='handoff_unsupported';
      else if(run.chain_accepting===false)code='source_chain_not_active';
      else if(!parent || !parent.active || parent.state==='cancelled')code='task_not_active';
      else if(room.status!=='active' || room.mode!=='collaborative')code='handoff_not_collaborative';
      else if(!target || !source?.enabled || target.id===run.participant_id)code='handoff_target_unavailable';
      let child:Row|undefined;
      if(!code && parent && target) {
        const root=await this.task(c,roomId,String(parent.root_task_id ?? parent.id));
        const council=(await c.query<{agents:{participantId:string}[]}>('SELECT agents FROM council_sessions WHERE task_id=$1 AND owner_id=$2',[root.id,this.store.ownerId])).rows[0];
        if(council && !council.agents.some(agent=>agent.participantId===target.id))code='council_target_not_assigned';
        const limits=this.familyLimits(root,room);
        const count=Number((await c.query<{count:string}>('SELECT count(*) FROM tasks WHERE coalesce(root_task_id,id)=$1',[root.id])).rows[0]!.count);
        if(code){ /* Preserve the Council role boundary before creating a child. */ }
        else if(Number(parent.depth)>=4 || count>=Math.min(8,limits.maxFollowups+1))code='handoff_limit';
        else if((await this.familyBudget(c,String(run.chain_id))).reason)code='task_family_allowance_exhausted';
        else {
          const {requestId: _key,target: _target,...body}=request;void _key;void _target;
          const input:TaskInput={...body,participantId:String(target.id),messageIds:[...new Set([...request.messageIds,sourceMessageId])],attachmentIds:[...new Set([...request.attachmentIds,...outputIds])]};
          if(input.messageIds.length>8 || input.attachmentIds.length>8)code='handoff_reference_limit';
          else {
            try {await this.validate(c,roomId,input);} catch(error) {if(error instanceof DomainError)code=error.code;else throw error;}
            if(!code) {
              const now=(await c.query<{at:Date}>('SELECT clock_timestamp() AS at')).rows[0]!.at;
              child=await this.newTask(c,roomId,input,now,new Date(+now+86400000),null,'waiting',null,{task:parent,runId:String(run.id),key:request.requestId});
            }
          }
        }
      }
      const detail={requestId:request.requestId,sourceRunId:run.id,target:request.target,childTaskId:child?.id ?? null,reason:code};
      if(parent) {
        await this.event(c,code?'handoff_rejected':'handoff_created',parent,null,detail);
        if(code)await c.query('UPDATE tasks SET handoff_failed=true WHERE id=$1',[parent.id]);
      }
      await this.store.append(c,roomId,'system','Task handoff',code?`Task handoff to @${request.target} was rejected: ${code}.`:`Task handed to @${request.target}: ${request.title}.`,{replyTo:sourceMessageId,runId:String(run.id)});
    }
  }
  async cancelTree(c:PoolClient,room:Row,id:string,reason="owner_cancelled") {
    const descendants=(await c.query<Row>(`WITH RECURSIVE branch AS (SELECT * FROM tasks WHERE id=$1 AND room_id=$2 UNION ALL SELECT t.* FROM tasks t JOIN branch b ON t.parent_task_id=b.id) SELECT * FROM branch WHERE active ORDER BY depth DESC`,[id,room.id])).rows;
    for(const task of descendants) {
      const attempts=(await c.query<{chain_id:string}>('SELECT chain_id FROM task_attempts WHERE task_id=$1',[task.id])).rows;
      for(const attempt of attempts)await this.store.stopLocked(c,attempt.chain_id,room,reason==='owner_cancelled'?'task_cancelled':reason);
      const running=Boolean((await c.query("SELECT 1 FROM runs q JOIN task_attempts a ON a.chain_id=q.chain_id WHERE a.task_id=$1 AND q.status='running'",[task.id])).rowCount);
      const childActive=Boolean((await c.query('SELECT 1 FROM tasks WHERE parent_task_id=$1 AND active',[task.id])).rowCount);
      const active=running||childActive;await this.change(c,task,'cancelled',reason==='owner_cancelled' && active?'cancellation_pending':reason,active);
    }
  }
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
  private async targets(c: PoolClient, roomId: string, request: TaskInput) {
    return Promise.all(taskParticipantIds(request).map(id=>this.target(c,roomId,id)));
  }
  private async validate(c: PoolClient, roomId: string, request: TaskInput) {
    const ids=taskParticipantIds(request);
    if(ids[0]!==request.participantId || new Set(ids).size!==ids.length || ids.length>16) throw new DomainError('invalid_task_participants');
    if ((await this.targets(c,roomId,request)).some(target=>!target?.valid)) throw new DomainError('task_target_unavailable',409);
    if (request.messageIds.length && (await c.query('SELECT id FROM messages WHERE room_id=$1 AND id=ANY($2::uuid[])',[roomId,request.messageIds])).rowCount!==request.messageIds.length) throw new DomainError('task_reference_unavailable',409);
    if (request.attachmentIds.length && (await c.query("SELECT id FROM attachments WHERE owner_id=$1 AND room_id=$2 AND message_id IS NOT NULL AND state='ready' AND id=ANY($3::uuid[])",[this.store.ownerId,roomId,request.attachmentIds])).rowCount!==request.attachmentIds.length) throw new DomainError('task_reference_unavailable',409);
  }
  private async command<T>(roomId: string, key: string, input: unknown, fn: (c: PoolClient, room: Row)=>Promise<T>): Promise<T> {
    const hash=createHash('sha256').update(JSON.stringify({roomId,input})).digest('hex');
    return this.store.transaction(async c=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`task-command:${this.store.ownerId}:${key}`]);
      await councilBudgetLock(c,this.store.ownerId);
      await c.query('SELECT id FROM workspace_governance WHERE owner_id=$1 FOR SHARE',[this.store.ownerId]);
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
  private async newTask(c: PoolClient, roomId: string, request: TaskInput, due: Date, startBy: Date, schedule: Row | null, state='waiting', reason: string | null=null, parent?: {task:Row;runId:string;key:string}) {
    const refs=(await c.query<Row>('SELECT * FROM messages WHERE room_id=$1 AND id=ANY($2::uuid[]) ORDER BY seq',[roomId,request.messageIds])).rows;
    const seats=await this.targets(c,roomId,request);
    const body=[`Task: ${request.title}`,`Requested participants: ${seats.map(seat=>String(seat?.display_name ?? 'Unavailable participant')).join(', ')} · Due: ${due.toISOString()} · ${schedule ? `Schedule ${schedule.id}, revision ${schedule.revision}` : 'Manual request'}`,request.instructions,seats.length>1?'Each selected participant is already scheduled to reply once in the saved order. Do not invite them again merely to deliver this same request.':'',request.expectedResult ? `Expected result: ${request.expectedResult}` : '',...refs.map(m=>`Reference #${m.seq} (${m.author}; excerpt, up to 500 characters):\n${markedRow(m,String(m.body).slice(0,500))}`)].filter(Boolean).join('\n\n');
    const trigger=await this.store.append(c,roomId,'system','Task',body);
    const row=(await c.query<Row>('INSERT INTO tasks(owner_id,room_id,participant_id,schedule_id,revision,request,state,reason,active,due_at,start_by,trigger_message_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *',[this.store.ownerId,roomId,request.participantId,schedule?.id ?? null,schedule?.revision ?? null,JSON.stringify(request),state,reason,state==='waiting',due,startBy,trigger.id])).rows[0]!;
    const room=await this.store.room(c,roomId);
    await c.query('UPDATE tasks SET parent_task_id=$2,root_task_id=$3,source_run_id=$4,handoff_key=$5,depth=$6,work_limits=$7 WHERE id=$1',[row.id,parent?.task.id ?? null,parent?.task.root_task_id ?? parent?.task.id ?? null,parent?.runId ?? null,parent?.key ?? null,parent?Number(parent.task.depth)+1:0,JSON.stringify(RoomLimits.parse(room.limits))]);
    const updated=await this.task(c,roomId,String(row.id));await this.event(c,state,updated,null,{dueAt:due.toISOString(),reason});return updated;
  }
  async create(roomId: string, input: {request?: TaskInput | undefined; scheduleId?: string | undefined}, key: string) {
    return this.command(roomId,key,{op:'create-task',input},async(c,room)=>{
      if(room.status!=='active') throw new DomainError('room_not_active',409);
      const schedule=input.scheduleId ? await this.schedule(c,roomId,input.scheduleId) : null;
      if(schedule?.status==='archived') throw new DomainError('schedule_archived',409);
      if(schedule?.council) {
        const council=new CouncilStore(this.store),binding=await council.validateSchedule(c,schedule);
        if((await c.query('SELECT 1 FROM tasks WHERE schedule_id=$1 AND active',[schedule.id])).rowCount)throw new DomainError('schedule_task_active',409);
        const now=(await c.query<{at:Date}>('SELECT clock_timestamp() AS at')).rows[0]!.at;
        const session=await council.startLocked(c,{roomId,agents:binding.agents},`manual-schedule:${key}`,{schedule,due:now,startBy:new Date(+now+86400000)});
        return taskView(await this.task(c,roomId,session.taskId));
      }
      const request=input.request ?? (schedule!.definition as ScheduleInput).request;
      await this.validate(c,roomId,request);
      if(schedule && (await c.query('SELECT id FROM tasks WHERE schedule_id=$1 AND active',[schedule.id])).rowCount) throw new DomainError('schedule_task_active',409);
      const now=(await c.query<{at:Date}>('SELECT clock_timestamp() AS at')).rows[0]!.at;return taskView(await this.newTask(c,roomId,request,now,new Date(+now+86400000),schedule));
    });
  }
  /** Council uses the same task/lease pipeline, atomically with its revision record. */
  async createCouncilTask(c:PoolClient,roomId:string,request:TaskInput,seconds:number,cost:number,scheduled?:{schedule:Row;due:Date;startBy:Date}) {
    const room=await this.store.room(c,roomId,true);
    if(room.status!=='active'||(!scheduled&&room.paused))throw new DomainError('room_not_active',409);
    await this.validate(c,roomId,request);
    const now=(await c.query<{at:Date}>('SELECT clock_timestamp() AS at')).rows[0]!.at;
    const task=await this.newTask(c,roomId,request,scheduled?.due??now,scheduled?.startBy??new Date(+now+86400000),scheduled?.schedule??null);
    const limits=RoomLimits.parse(room.limits);
    await c.query('UPDATE tasks SET work_limits=$2 WHERE id=$1',[task.id,JSON.stringify({...limits,maxRunSeconds:Math.min(limits.maxRunSeconds,seconds),maxChainSeconds:Math.min(limits.maxChainSeconds,seconds),maxChainCostUsd:tighterLimits({c:limits.maxChainCostUsd},{c:cost}).c})]);
    return taskView(task);
  }
  async saveSchedule(roomId: string, id: string | null, definition: ScheduleInput, key: string) {
    return this.command(roomId,key,{op:'save-schedule',id,definition},async(c,room)=>{
      if(room.status!=='active') throw new DomainError('room_not_active',409);
      await this.validate(c,roomId,definition.request);
      const now=(await c.query<{at:Date}>('SELECT clock_timestamp() AS at')).rows[0]!.at;previewCalendar(definition.calendar,now);
      let row: Row;
      if(id) {
        const prior=await this.schedule(c,roomId,id);
        if(prior.council)throw new DomainError('use_council_schedule',409);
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
        if(row.council)await new CouncilStore(this.store).validateSchedule(c,row);
        await this.validate(c,roomId,(row.definition as ScheduleInput).request);
        due=nextSlot((row.definition as ScheduleInput).calendar,(await c.query<{at:Date}>('SELECT clock_timestamp() AS at')).rows[0]!.at)?.dueAt ?? null;
        if(!due) throw new DomainError('schedule_time_in_past');
      } else await this.cancelPending(c,id,`schedule_${action==='pause'?'paused':'archived'}`);
      const updated=(await c.query<Row>('UPDATE task_schedules SET status=$2,reason=$3,next_due_at=$4,council=$5 WHERE id=$1 RETURNING *',[id,action==='resume'?'active':action==='pause'?'paused':'archived',action==='resume'?null:'owner_action',due,row.council?JSON.stringify({...CouncilScheduleBinding.parse(row.council),...(due?{eligibleFrom:due.toISOString()}:{})}):null])).rows[0]!;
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
        // A work turn's task and the tasks it handed off belong to the work item: rerunning one alone would bypass the item's limits and state.
        if(await this.workItemOf(c,id))throw new DomainError('work_turn_task_retry',409);
        const governed=(await c.query<{revision_id:string;active_revision_id:string}>('SELECT s.revision_id,g.active_revision_id FROM council_sessions s JOIN workspace_governance g ON g.owner_id=s.owner_id WHERE s.task_id=$1 AND s.owner_id=$2',[row.root_task_id ?? row.id,this.store.ownerId])).rows[0];
        if(!governed&&row.schedule_id&&(await c.query('SELECT 1 FROM task_schedules WHERE id=$1 AND council IS NOT NULL',[row.schedule_id])).rowCount)throw new DomainError('start_council_again',409);
        if(governed && governed.revision_id!==governed.active_revision_id)throw new DomainError('governance_revision_changed',409);
        if((await c.query('SELECT 1 FROM tasks WHERE parent_task_id=$1',[id])).rowCount)throw new DomainError('retry_child_or_create_task',409);
        const ancestors=(await c.query<Row>(`WITH RECURSIVE lineage AS (SELECT t.* FROM tasks t WHERE t.id=$1 UNION ALL SELECT p.* FROM tasks p JOIN lineage child ON child.parent_task_id=p.id) SELECT * FROM lineage WHERE id<>$1`,[id])).rows;
        if(ancestors.some(t=>['completed','cancelled'].includes(String(t.state))))throw new DomainError('task_family_closed',409);
        const familyRoot=ancestors.find(t=>!t.parent_task_id) ?? row;
        if(familyRoot.schedule_id && (await c.query('SELECT 1 FROM tasks WHERE schedule_id=$1 AND active AND id<>$2',[familyRoot.schedule_id,familyRoot.id])).rowCount)throw new DomainError('schedule_task_active',409);
        await this.validate(c,roomId,row.request as TaskInput);
        for(const parent of ancestors)await this.change(c,parent,'running','waiting_for_child',true);
        if(row.schedule_id && (await c.query('SELECT id FROM tasks WHERE schedule_id=$1 AND active AND id<>$2',[row.schedule_id,id])).rowCount) throw new DomainError('schedule_task_active',409);
        await c.query("UPDATE tasks SET state='waiting',active=true,handoff_failed=false,reason=NULL,due_at=now(),start_by=now()+interval '24 hours',updated_at=now() WHERE id=$1",[id]);
        if(governed)await new CouncilStore(this.store).checkRetryBudget(c,String(row.root_task_id??row.id));
        await this.event(c,'retry_requested',row,null,{warning:'Prior external actions may already have happened.'});
      } else {
        if(!row.active) throw new DomainError('task_not_active',409);
        await this.cancelTree(c,room,id);
      }
      return taskView(await this.task(c,roomId,id));
    });
  }
  /** The work item whose turn this task is, or whose turn handed it off; null for ordinary tasks. */
  private async workItemOf(c: PoolClient, id: string): Promise<string|null> {
    const row=(await c.query<{id:string}>(`WITH RECURSIVE lineage AS (SELECT id,parent_task_id FROM tasks WHERE id=$1 UNION SELECT p.id,p.parent_task_id FROM tasks p JOIN lineage l ON l.parent_task_id=p.id)
      SELECT w.work_item_id AS id FROM work_turns w JOIN lineage l ON l.id=w.task_id LIMIT 1`,[id])).rows[0];
    return row ? String(row.id) : null;
  }
  /** Caller must hold the room lock. Reconcile every exit from execution, including failures. */
  async reconcile(c: PoolClient, roomId: string, at?: Date) {
    const now=at ?? (await c.query<{at:Date}>('SELECT clock_timestamp() AS at')).rows[0]!.at;
    const room=await this.store.room(c,roomId);
    const schedules=(await c.query<Row>("SELECT * FROM task_schedules WHERE room_id=$1 AND status='active'",[roomId])).rows;
    for(const s of schedules) {
      const invalid=(await this.targets(c,roomId,(s.definition as ScheduleInput).request)).some(target=>!target?.valid);
      if(room.status==='archived' || invalid) {
        const reason=invalid?'task_target_unavailable':'room_archived';
        await c.query("UPDATE task_schedules SET status='paused',reason=$2,next_due_at=NULL WHERE id=$1",[s.id,reason]);
        await this.cancelPending(c,s.id,reason,invalid?'needs_attention':'cancelled');await this.event(c,'schedule_paused',null,s.id,{reason});
      }
    }
    const rows=(await c.query<Row>("SELECT * FROM tasks t WHERE room_id=$1 AND (active OR (state IN ('running','needs_attention','reply_received') AND EXISTS (SELECT 1 FROM tasks child WHERE child.parent_task_id=t.id))) ORDER BY depth DESC",[roomId])).rows;
    for(const row of rows) {
      if(row.state==='awaiting_approval') {
        const parked=(await c.query("SELECT 1 FROM runs q JOIN task_attempts a ON a.chain_id=q.chain_id WHERE a.task_id=$1 AND q.chain_state->>'status'='paused' AND q.chain_state->>'reason'='approval_pending'",[row.id])).rowCount;
        const invalid=(await this.targets(c,roomId,row.request as TaskInput)).some(target=>!target?.valid);
        if(room.status==='archived'||!parked||invalid){
          const reason=room.status==='archived'?'room_archived':invalid?'task_target_unavailable':'approval_task_closed';
          await this.store.approvals.withdrawTask(c,String(row.id),reason);
          for(const chain of (await c.query<{chain_id:string}>('SELECT chain_id FROM task_attempts WHERE task_id=$1',[row.id])).rows)await this.store.stopLocked(c,chain.chain_id,room,reason);
          await this.change(c,row,'needs_attention',reason,false);
        }
        continue;
      }
      if(row.state==='waiting') {
        const budget=await this.taskBudget(c,row);
        if(budget.reason)await this.change(c,row,'needs_attention',budget.reason,false);
        else if(room.status==='archived') await this.change(c,row,'cancelled','room_archived',false);
        else if((await this.targets(c,roomId,row.request as TaskInput)).some(target=>!target?.valid)) await this.change(c,row,'needs_attention','task_target_unavailable',false);
        else if(+new Date(iso(row.start_by))<=+now) await this.change(c,row,'missed','start_window_expired',false);
        continue;
      }
      const runs=(await c.query<Row>('SELECT q.* FROM runs q JOIN task_attempts a ON a.chain_id=q.chain_id WHERE a.task_id=$1 ORDER BY q.queue_seq',[row.id])).rows;
      const children=(await c.query<Row>('SELECT * FROM tasks WHERE parent_task_id=$1',[row.id])).rows;
      const childActive=children.some(t=>t.active);
      const childFailure=children.some(t=>!t.active&&!['reply_received','completed'].includes(String(t.state)));
      const active=childActive || runs.some(r=>['running','queued'].includes(String(r.status))) || runs.some(r=>r.chain_state && (ChainState.parse(r.chain_state).pending.length>0 || ChainState.parse(r.chain_state).status==='paused'));
      const paused=runs.some(r=>r.chain_state && ChainState.parse(r.chain_state).status==='paused');
      if(row.state==='cancelled') {await this.change(c,row,'cancelled',row.reason==='governance_tightened'?'governance_tightened':active?'cancellation_pending':'owner_cancelled',active);continue;}
      // Earlier attempts remain visible but only the latest chain decides this attempt's result.
      const lastChain=runs.at(-1)?.chain_id, latest=runs.filter(r=>r.chain_id===lastChain);
      if(paused && active) await this.change(c,row,'needs_attention','chain_paused',true);
      else if(active) await this.change(c,row,'running',childActive?'waiting_for_child':null,true);
      else if(childFailure || row.handoff_failed) await this.change(c,row,'needs_attention',row.handoff_failed?'handoff_rejected':'child_needs_attention',false);
      else if(latest.length && latest.every(r=>r.status==='succeeded') && !latest.some(r=>r.chain_state && ChainState.parse(r.chain_state).status==='stopped')) await this.change(c,row,'reply_received',null,false);
      else {const state=latest.find(r=>r.chain_state)?.chain_state;const familyReason=state?ChainState.parse(state).reason:null;await this.change(c,row,'needs_attention',familyReason?.startsWith('task_family_')?familyReason:String(latest.find(r=>r.status!=='succeeded')?.error_code ?? 'execution_stopped'),false);}
    }    // Work items move on once their turn's task has settled.
    await this.store.work.advance(c,roomId);
  }
  /** A work item turn: one participant, started now. Caller holds the room lock. */
  async createTurnTask(c: PoolClient, roomId: string, request: TaskInput) {
    await this.validate(c,roomId,request);
    const now=(await c.query<{at:Date}>('SELECT clock_timestamp() AS at')).rows[0]!.at;
    return this.newTask(c,roomId,request,now,new Date(+now+86400000),null);
  }
  /** Bounded catch-up: at most one occurrence and one missed-range event per schedule. */
  async tick(at?: Date) {
    await this.store.work.rules.tick();
    const now=at ?? (await this.store.pool.query<{at:Date}>('SELECT clock_timestamp() AS at')).rows[0]!.at;
    const ids=(await this.store.pool.query<{id:string}>(`SELECT r.id FROM rooms r WHERE r.owner_id=$1 AND (EXISTS (SELECT 1 FROM task_schedules s WHERE s.room_id=r.id AND s.status='active' AND s.next_due_at<=$2) OR EXISTS (SELECT 1 FROM tasks t WHERE t.room_id=r.id AND t.active AND t.state='waiting' AND t.start_by<=$2)) ORDER BY r.id LIMIT 100`,[this.store.ownerId,now])).rows;
    for(const {id} of ids) await this.store.transaction(async c=>{
      await councilBudgetLock(c,this.store.ownerId);
      await c.query('SELECT id FROM workspace_governance WHERE owner_id=$1 FOR SHARE',[this.store.ownerId]);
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
        // An agent at work on an independent item is busy, although the room is free for others (v0.4.4).
        const ready=(await c.query(`SELECT id FROM rooms r WHERE r.id=$1 AND r.status='active' AND NOT r.paused AND ${idleSql}
          AND NOT EXISTS (SELECT 1 FROM runs busy JOIN room_participants seat ON seat.id=busy.participant_id JOIN room_participants wanted ON wanted.template_id=seat.template_id
            WHERE busy.room_id=r.id AND busy.status='running' AND wanted.id=ANY($2::uuid[]))`,[id,taskParticipantIds(def.request)])).rowCount && (await this.targets(c,id,def.request)).every(target=>target?.valid&&target.online);
        const state=slot.skipped?'skipped':+now>=+startBy?'missed':overlap?'skipped':def.unavailable==='skip'&&!ready?'skipped':'waiting';
        const reason=slot.skipped?'nonexistent_local_time':state==='missed'?'start_window_expired':overlap?'previous_task_active':state==='skipped'?'unavailable_at_due':null;
        let task:Row;
        if(s.council&&state==='waiting') {
          await c.query('SAVEPOINT council_occurrence');
          try {
            const binding=CouncilScheduleBinding.parse(s.council);
            const session=await new CouncilStore(this.store).startLocked(c,{roomId:id,agents:binding.agents},`schedule:${s.id}:${slot.dueAt.toISOString()}`,{schedule:s,due:slot.dueAt,startBy});
            task=await this.task(c,id,session.taskId);
          } catch(error) {
            if(!(error instanceof DomainError))throw error;
            await c.query('ROLLBACK TO SAVEPOINT council_occurrence');
            task=await this.newTask(c,id,def.request,slot.dueAt,startBy,s,'needs_attention',error.code);
            if(error.code!=='council_monthly_budget_exhausted') {
              await c.query("UPDATE task_schedules SET status='paused',reason=$2,next_due_at=NULL WHERE id=$1",[s.id,error.code]);
              await this.event(c,'schedule_paused',null,s.id,{reason:error.code});
            }
          }
        } else task=await this.newTask(c,id,def.request,slot.dueAt,startBy,s,state,reason);
        await c.query('INSERT INTO schedule_occurrences(schedule_id,revision,local_key,due_at,task_id) VALUES ($1,$2,$3,$4,$5)',[s.id,s.revision,slot.key,slot.dueAt,task.id]);
        if(overlap) await this.event(c,'overlap',task,null,{previousTaskId:overlap.id,dueAt:slot.dueAt.toISOString()});
      }
    });
  }
  /** Materialize only the waiting task selected by fair admission, under its room lock. */
  async admit(c: PoolClient, runnerId: string, id:string, taskId:string) {
    await this.store.room(c,id,true);await this.reconcile(c,id);
    const task=(await c.query<Row>(`SELECT task.* FROM tasks task JOIN room_participants p ON p.id=task.participant_id JOIN participant_templates t ON t.id=p.template_id
      WHERE task.id=$1 AND task.room_id=$2 AND task.state='waiting' AND task.active AND task.start_by>clock_timestamp() AND task.due_at<=clock_timestamp()
        AND t.execution_target=$3 AND ${allTargetsOnlineSql} AND ${allTargetsAcceptingSql}`,[taskId,id,`runner:${runnerId}`])).rows[0];
    if(!task) return null;
    const targets=await this.targets(c,id,task.request as TaskInput);if(targets.some(target=>!target?.valid || !target.online)) return null;
    await c.query('SAVEPOINT task_admission');
    const original=(await c.query<Row>('SELECT * FROM messages WHERE id=$1',[task.trigger_message_id])).rows[0]!;
    // A turn of the item itself is told in its work context.
    const apart=(await c.query(`SELECT 1 FROM tasks task WHERE task.id=$1 AND ${parallelTaskSql('task.id')} AND NOT EXISTS (SELECT 1 FROM work_turns w WHERE w.task_id=task.id)`,[task.id])).rowCount ? `${SIDE_BY_SIDE}\n\n` : '';
    const trigger=await this.store.append(c,id,'system','Task delivery',`Task attempt requested for ${iso(task.due_at)}. Start before ${iso(task.start_by)}.\n\n${apart}${String(original.body)}`,{replyTo:String(task.trigger_message_id)});
    const chain=randomUUID();
    const runs=[];
    for(const participantId of taskParticipantIds(task.request as TaskInput)) runs.push(await this.store.enqueue(c,id,participantId,trigger.id,chain,`task:${task.id}:${chain}:${participantId}`));
    const run=runs[0]!;
    await c.query('INSERT INTO task_attempts(task_id,chain_id,root_run_id,due_at) VALUES ($1,$2,$3,$4)',[task.id,chain,run.id,task.due_at]);
    await this.change(c,task,'running',null,true);return run.id;
  }
  async deferUnsupportedAdmission(c:PoolClient,chainId:string,reason='runner_upgrade_required') {
    const attempt=(await c.query<{task_id:string}>('SELECT task_id FROM task_attempts WHERE chain_id=$1',[chainId])).rows[0]!;
    await c.query('ROLLBACK TO SAVEPOINT task_admission');
    const row=(await c.query<Row>('SELECT * FROM tasks WHERE id=$1',[attempt.task_id])).rows[0]!;
    await this.change(c,row,'waiting',reason,true);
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
  private async page(c: PoolClient, table: 'tasks'|'task_schedules'|'task_events', column: 'room_id'|'task_id'|'schedule_id', id: string, q: Page, where = '') {
    let cursor: Row | undefined;
    if(q.cursor) {cursor=(await c.query<Row>(`SELECT * FROM ${table} WHERE id=$1 AND ${column}=$2`,[q.cursor,id])).rows[0];if(!cursor) throw new DomainError('invalid_cursor');}
    const rows=(await c.query<Row>(`SELECT * FROM ${table} WHERE ${column}=$1${where} AND ($2::timestamptz IS NULL OR (created_at,id)<($2,$3::uuid)) ORDER BY created_at DESC,id DESC LIMIT $4`,[id,cursor?.created_at ?? null,cursor?.id ?? null,q.limit+1])).rows;
    return {rows:rows.slice(0,q.limit),nextCursor:rows.length>q.limit ? String(rows[q.limit-1]!.id) : null};
  }
  /** Why each of these waiting tasks has not started. */
  async waitReasons(c: Pick<PoolClient,'query'>, waiting: unknown[]) {
    return waiting.length ? (await c.query<{id:string;reason:string}>(`SELECT task.id, CASE
      WHEN NOT (${allTargetsOnlineSql}) THEN 'agent_offline'
      WHEN NOT (${allTargetsAcceptingSql}) THEN 'connector_draining'
      WHEN r.paused THEN 'room_paused'
      WHEN task.reason='runner_upgrade_required' AND NOT (coalesce(runner.features,'[]'::jsonb) ? 'execution-timing') AND ((r.limits->>'maxRunSeconds')::numeric>600 OR (r.limits->>'maxChainSeconds')::numeric>3600) THEN 'runner_upgrade_required'
      WHEN task.reason IN ('waiting_for_fair_turn','waiting_for_plan_time') THEN task.reason WHEN NOT (${idleSql}) AND NOT (r.parallel_items>1 AND ${independentTaskSql('task.id')}) THEN 'room_busy' WHEN task.reason IN ('waiting_for_parallel_place','waiting_for_item','agent_on_item','waiting_for_repository','repository_binding_required','repository_mapping_required','waiting_for_agent','waiting_for_connector','waiting_for_room') THEN task.reason ELSE 'waiting_for_agent_claim' END AS reason
      FROM tasks task JOIN rooms r ON r.id=task.room_id JOIN room_participants p ON p.id=task.participant_id JOIN participant_templates t ON t.id=p.template_id LEFT JOIN runners runner ON 'runner:'||runner.id::text=t.execution_target
      WHERE task.id=ANY($1::uuid[]) AND task.owner_id=$2`,[waiting,this.store.ownerId])).rows : [];
  }
  private async explainMany(c: PoolClient, rows: Row[]) {
    const reasons=await this.waitReasons(c,rows.filter(r=>r.state==='waiting').map(r=>r.id));
    const targets = (row: Row) => row.state === 'waiting' ? taskParticipantIds(row.request as TaskInput) : [];
    const upgrades = await upgradesFor(c, this.store.ownerId, rows.flatMap(targets));
    return rows.map(row => {
      const upgradeConnector = targets(row).map(id => upgrades.get(id)).find(Boolean);
      return taskView({...row, upgradeConnector, reason: upgradeConnector ? 'runner_upgrade_required' : reasons.find(r => r.id === row.id)?.reason ?? row.reason});
    });
  }
  async cards(roomId: string) {
    const page=await this.list(roomId,'tasks',{limit:100},{workTurns:true});
    return page.items.map(item=>{const t=TaskView.parse(item);return {id:t.id,title:t.title,participantId:t.participantId,participantIds:t.participantIds,triggerMessageId:t.triggerMessageId,state:t.state,reason:t.reason,upgradeConnector:t.upgradeConnector,dueAt:t.dueAt,startBy:t.startBy,scheduleId:t.scheduleId};});
  }
  /**
   * A room's tasks or schedules, newest first. The room's task list leaves out the turns of work items and what they
   * hand off: those are shown with their work item. The conversation's task cards ask for them too.
   */
  async list(roomId: string, kind: 'tasks'|'schedules', q: Page, {workTurns = false}: {workTurns?: boolean} = {}) {
    const where=kind==='tasks'&&!workTurns ? ' AND NOT EXISTS (SELECT 1 FROM work_turns w WHERE w.task_id IN (tasks.id,tasks.root_task_id))' : '';
    return this.store.transaction(async c=>{await this.store.room(c,roomId);const p=await this.page(c,kind==='tasks'?'tasks':'task_schedules','room_id',roomId,q,where);return {items:kind==='tasks'?await this.explainMany(c,p.rows):p.rows.map(scheduleView),nextCursor:p.nextCursor};});
  }
  async detail(roomId: string, id: string, q: Page & {runCursor?: string | undefined}) {
    return this.store.transaction(async c=>{
      await this.store.room(c,roomId);const task=await this.task(c,roomId,id);const page=await this.page(c,'task_events','task_id',id,q);
      let cursor: Row | undefined;
      if(q.runCursor) {cursor=(await c.query<Row>('SELECT q.* FROM runs q JOIN task_attempts a ON a.chain_id=q.chain_id WHERE q.id=$1 AND a.task_id=$2',[q.runCursor,id])).rows[0];if(!cursor)throw new DomainError('invalid_cursor');}
      const found=(await c.query<Row>('SELECT q.* FROM runs q JOIN task_attempts a ON a.chain_id=q.chain_id WHERE a.task_id=$1 AND ($2::integer IS NULL OR q.queue_seq<$2) ORDER BY q.queue_seq DESC LIMIT 51',[id,cursor?.queue_seq ?? null])).rows;
      const runs=found.slice(0,50);
      const attempts=(await c.query<Row>('SELECT a.*,(SELECT min(q.started_at) FROM runs q WHERE q.chain_id=a.chain_id) AS started_at FROM task_attempts a WHERE task_id=$1 AND chain_id=ANY($2::uuid[]) ORDER BY created_at DESC,id DESC',[id,[...new Set(runs.map(r=>r.chain_id))]])).rows;
      const messages=(await c.query<Row>('SELECT * FROM messages WHERE id=ANY($1::uuid[]) ORDER BY seq',[runs.map(r=>r.result_message_id).filter(Boolean)])).rows;
      const children=(await c.query<Row>('SELECT * FROM tasks WHERE parent_task_id=$1 ORDER BY created_at,id',[id])).rows;
      const parent=task.parent_task_id ? await this.task(c,roomId,String(task.parent_task_id)) : null;
      return {workItemId:await this.workItemOf(c,id),task:(await this.explainMany(c,[task]))[0]!,children:await this.explainMany(c,children),parent:parent?taskView(parent):null,attempts:attempts.map(a=>({id:String(a.id),taskId:id,chainId:String(a.chain_id),createdAt:iso(a.created_at),dueAt:a.due_at?iso(a.due_at):null,startedAt:a.started_at?iso(a.started_at):null,startDelaySeconds:a.started_at&&a.due_at?Math.max(0,(new Date(iso(a.started_at)).getTime()-new Date(iso(a.due_at)).getTime())/1000):null,runs:runs.filter(r=>r.chain_id===a.chain_id).reverse().map(runView)})),messages:await hydrateAttachments(c,messages.map(messageView)),events:page.rows.map(e=>({id:String(e.id),type:String(e.type),detail:e.detail as Record<string,unknown>,createdAt:iso(e.created_at)})),nextEventCursor:page.nextCursor,nextRunCursor:found.length>50 ? String(runs.at(-1)!.id) : null};
    });
  }
  async history(roomId: string, id: string, q: Page) {
    return this.store.transaction(async c=>{await this.store.room(c,roomId);await this.schedule(c,roomId,id);const page=await this.page(c,'task_events','schedule_id',id,q);return {items:page.rows.map(e=>({id:String(e.id),type:String(e.type),dueAt:(e.detail as {dueAt?:string}).dueAt ?? null,taskId:e.task_id ? String(e.task_id) : null,detail:e.detail as Record<string,unknown>,createdAt:iso(e.created_at)})),nextCursor:page.nextCursor};});
  }
}
