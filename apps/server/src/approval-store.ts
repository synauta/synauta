// SPDX-License-Identifier: AGPL-3.0-only
import { closeAdvice } from './advisor-history.js';
import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { ActionApprovalRequest, ApprovalView, ApprovalPage, GovernanceBundle, canonicalActionJson, canonicalApprovalJson, type ApprovalRequest } from '@synauta/contracts';
import type { RoomStore } from './store.js';
import { classifyDecision } from './governance-policy.js';
import { DomainError } from './errors.js';
import { ChainState } from './chains.js';
type Row=Record<string,unknown>;
const iso=(v:unknown)=>v instanceof Date?v.toISOString():String(v);
export const actionHash=(request:ApprovalRequest['action'])=>createHash('sha256').update(canonicalActionJson(request)).digest('hex');
function view(row:Row) {
  const request=ActionApprovalRequest.parse(row.request);
  return ApprovalView.parse({id:row.id,roomId:row.room_id,taskId:row.task_id,rootTaskId:row.root_task_id,requesterId:row.requester_id,sourceRunId:row.source_run_id,revisionId:row.revision_id,
    requesterName:row.requester_name,summary:request.decision.statement,rationale:request.decision.rationale,goal:request.decision.goal,rule:row.rule,action:request.action,payloadHash:row.payload_hash,
    category:request.decision.category,estimatedCostUsd:request.decision.estimatedCostUsd,changesGovernance:request.decision.changesGovernance,dissent:request.decision.dissent,
    urgency:row.urgency,status:row.status,createdAt:iso(row.created_at),expiresAt:iso(row.expires_at),decidedAt:row.decided_at?iso(row.decided_at):null,reason:row.reason,consumedAt:row.consumed_at?iso(row.consumed_at):null,resumedAt:row.resumed_at?iso(row.resumed_at):null,continuationRunId:row.continuation_run_id??null});
}
/** Every mutation is owner-scoped. Callers lock source -> room -> approval where needed. */
export class ApprovalStore {
  constructor(readonly store:RoomStore){}
  private async get(c:Pick<PoolClient,'query'>,id:string,lock=false) {
    const row=(await c.query<Row>(`SELECT * FROM approval_requests WHERE id=$1 AND owner_id=$2${lock?' FOR UPDATE':''}`,[id,this.store.ownerId])).rows[0];
    if(!row)throw new DomainError('approval_not_found',404);return row;
  }
  private async audit(c:PoolClient,row:Row,action:string,kind:'owner'|'agent'|'system',actor:string,channel:'web'|'runner'|'system',detail:object={}) {
    await c.query('INSERT INTO approval_events(approval_id,owner_id,action,actor_kind,actor_id,channel,detail) VALUES ($1,$2,$3,$4,$5,$6,$7)',[row.id,this.store.ownerId,action,kind,actor,channel,JSON.stringify(detail)]);
  }
  private async expireLocked(c:PoolClient,row:Row) {
    const updated=(await c.query<Row>("UPDATE approval_requests SET status='expired',decided_at=clock_timestamp(),reason='approval_expired' WHERE id=$1 AND owner_id=$2 AND status='pending' AND expires_at<=clock_timestamp() RETURNING *",[row.id,this.store.ownerId])).rows[0];
    if(updated){await this.audit(c,updated,'expired','system','scheduler','system');return updated;}return row;
  }
  /** Only invoked at a successful, quiescent, fenced turn boundary with its room lock held. */
  async requestFromRun(c:PoolClient,run:Row,input:ApprovalRequest) {
    const request=ActionApprovalRequest.parse(input),hash=createHash('sha256').update(canonicalApprovalJson(request)).digest('hex');
    const prior=(await c.query<Row>('SELECT * FROM approval_requests WHERE owner_id=$1 AND source_run_id=$2 AND request_key=$3',[this.store.ownerId,run.id,request.requestId])).rows[0];
    if(prior){if(prior.request_hash!==hash)throw new DomainError('approval_idempotency_conflict',409);return view(prior);}
    if(!(run.runner_features as string[]).includes('action-approvals'))throw new DomainError('approval_connector_upgrade_required',409);
    const context=(await c.query<Row>(`SELECT t.id AS task_id,coalesce(t.root_task_id,t.id) AS root_task_id,t.state,t.active,s.revision_id,s.agents,r.snapshot,p.template_id,p.display_name,g.active_revision_id
      FROM task_attempts a JOIN tasks t ON t.id=a.task_id JOIN council_sessions s ON s.task_id=coalesce(t.root_task_id,t.id) AND s.owner_id=t.owner_id
      JOIN governance_revisions r ON r.id=s.revision_id JOIN workspace_governance g ON g.owner_id=t.owner_id JOIN room_participants p ON p.id=$2 AND p.room_id=t.room_id
      WHERE a.chain_id=$1 AND t.owner_id=$3 AND t.room_id=$4`,[run.chain_id,run.participant_id,this.store.ownerId,run.room_id])).rows[0];
    if(!context || !context.active || context.state==='cancelled')throw new DomainError('approval_task_unavailable',409);
    if(context.revision_id!==context.active_revision_id)throw new DomainError('governance_revision_changed',409);
    const snapshot=GovernanceBundle.parse(context.snapshot),mapping=(context.agents as {participantId:string;role:string}[]).find(a=>a.participantId===run.participant_id),role=snapshot.roles.agents.find(r=>r.id===mapping?.role);
    if(!role?.roles.some(r=>r==='propose'||r==='review') || role.goals.length&&!role.goals.includes(request.decision.goal))throw new DomainError('governance_role_unavailable',409);
    const classified=classifyDecision(snapshot,request.decision);
    if(classified.malformed)throw new DomainError('corrected_decision_required',409);
    if(classified.level==='L3')throw new DomainError('action_forbidden',409);
    if(classified.level!=='L2')throw new DomainError('action_approval_not_required',409);
    if((await c.query("SELECT 1 FROM approval_requests WHERE task_id=$1 AND resumed_at IS NULL AND status<>'withdrawn'",[context.task_id])).rowCount)throw new DomainError('task_already_awaiting_approval',409);
    const row=(await c.query<Row>(`INSERT INTO approval_requests(owner_id,room_id,task_id,root_task_id,requester_id,participant_id,source_run_id,revision_id,request_key,request_hash,request,payload_hash,rule,urgency,expires_at,requester_name)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,clock_timestamp()+$15*interval '1 second',$16) RETURNING *`,[this.store.ownerId,run.room_id,context.task_id,context.root_task_id,context.template_id,run.participant_id,run.id,context.revision_id,request.requestId,hash,JSON.stringify(request),actionHash(request.action),classified.rule,request.urgency,request.expiresInSeconds,context.display_name])).rows[0]!;
    await this.audit(c,row,'requested','agent',String(context.template_id),'runner',{runId:run.id,payloadHash:row.payload_hash});
    await c.query("UPDATE tasks SET state='awaiting_approval',reason='approval_pending',approval_id=$2,updated_at=now() WHERE id=$1",[context.task_id,row.id]);
    await c.query("INSERT INTO task_events(task_id,type,detail) VALUES ($1,'awaiting_approval',$2)",[context.task_id,JSON.stringify({approvalId:row.id,sourceRunId:run.id})]);
    await this.store.append(c,String(run.room_id),'system','Approval',`Approval requested\n${request.decision.statement.slice(0,300)}\n[Review this action](#approval=${row.id}) in the Inbox. No action is authorized while waiting.`,{runId:String(run.id), destination:{kind:'approval', id:String(row.id)}});
    return view(row);
  }
  async detail(id:string) {return view(await this.get(this.store.pool,id));}
  async list(cursor?:string,history=false) {
    const before=cursor?await this.get(this.store.pool,cursor):undefined;
    const rows=(await this.store.pool.query<Row>(`SELECT * FROM approval_requests WHERE owner_id=$1 AND ($5 OR status='pending') AND ($2::int IS NULL OR (CASE WHEN urgency='urgent' THEN 0 ELSE 1 END,expires_at,id)>($2,$3::timestamptz,$4::uuid)) ORDER BY CASE WHEN urgency='urgent' THEN 0 ELSE 1 END,expires_at,id LIMIT 51`,[this.store.ownerId,before?(before.urgency==='urgent'?0:1):null,before?.expires_at??null,before?.id??null,history])).rows;
    return ApprovalPage.parse({items:rows.slice(0,50).map(view),nextCursor:rows.length>50?rows[49]!.id:null});
  }
  async decide(id:string,action:'approve'|'reject',reason:string) {
    const result=await this.store.transaction(async c=>{
      const source=(await c.query<Row>('SELECT active_revision_id FROM workspace_governance WHERE owner_id=$1 FOR SHARE',[this.store.ownerId])).rows[0];
      const hint=await this.get(c,id);await this.store.room(c,String(hint.room_id),true);
      const row=await this.expireLocked(c,await this.get(c,id,true));
      if(row.status!=='pending')return {error:row.status==='expired'?'approval_expired':'already_decided'} as const;
      if(action==='approve' && source?.active_revision_id!==row.revision_id)throw new DomainError('governance_revision_changed',409);
      const task=(await c.query<Row>('SELECT active,state FROM tasks WHERE id=$1 AND owner_id=$2',[row.task_id,this.store.ownerId])).rows[0];
      if(!task?.active || task.state==='cancelled')throw new DomainError('approval_task_unavailable',409);
      await closeAdvice(c, id, action, reason);
      const updated=(await c.query<Row>('UPDATE approval_requests SET status=$3,reason=$4,decided_at=clock_timestamp() WHERE id=$1 AND owner_id=$2 RETURNING *',[id,this.store.ownerId,action==='approve'?'approved':'rejected',reason])).rows[0]!;
      await this.audit(c,updated,action==='approve'?'approved':'rejected','owner',this.store.ownerId,'web',{reason});return {approval:view(updated)} as const;
    });
    if('error' in result)throw new DomainError(result.error,409);return result.approval;
  }
  /** The runner API authenticates and fences the current run before calling this method. */
  async consume(c:PoolClient,run:Row,id:string,payloadHash:string) {
    const row=await this.get(c,id,true),seat=(await c.query<Row>('SELECT template_id FROM room_participants WHERE id=$1',[run.participant_id])).rows[0];
    const task=(await c.query<Row>('SELECT t.* FROM tasks t JOIN task_attempts a ON a.task_id=t.id WHERE a.chain_id=$1 AND t.owner_id=$2',[run.chain_id,this.store.ownerId])).rows[0];
    if(!task || row.room_id!==run.room_id || row.requester_id!==seat?.template_id || row.task_id!==task.id || task.approval_id!==row.id || row.continuation_run_id!==run.id || !task.active || task.state==='cancelled' || !(run.runner_features as string[]).includes('action-approvals'))throw new DomainError('approval_context_mismatch',409);
    if(row.status!=='approved')throw new DomainError('approval_not_approved',409);
    if(row.payload_hash!==payloadHash)throw new DomainError('approval_payload_mismatch',409);
    if(row.consumed_at)throw new DomainError('approval_already_consumed',409);
    const current=(await c.query<Row>('SELECT active_revision_id FROM workspace_governance WHERE owner_id=$1',[this.store.ownerId])).rows[0];
    if(current?.active_revision_id!==row.revision_id)throw new DomainError('governance_revision_changed',409);
    const updated=(await c.query<Row>('UPDATE approval_requests SET consumed_at=clock_timestamp(),consumed_run_id=$3,consumed_fence=$4 WHERE id=$1 AND owner_id=$2 AND expires_at>clock_timestamp() AND consumed_at IS NULL RETURNING *',[id,this.store.ownerId,run.id,run.fencing_token])).rows[0];
    if(!updated)throw new DomainError('approval_expired',409);
    await this.audit(c,updated,'consumed','agent',String(row.requester_id),'runner',{runId:run.id,fence:run.fencing_token,payloadHash});return {ok:true as const};
  }
  async withdrawTask(c:PoolClient,taskId:string,reason:string) {
    const rows=(await c.query<Row>("UPDATE approval_requests SET status='withdrawn',reason=$3,decided_at=clock_timestamp() WHERE task_id=$1 AND owner_id=$2 AND status='pending' RETURNING *",[taskId,this.store.ownerId,reason])).rows;
    for(const row of rows)await this.audit(c,row,'withdrawn','system','task','system',{reason});
  }
  async expireDue() {
    const rows=(await this.store.pool.query<Row>("SELECT id,room_id FROM approval_requests WHERE owner_id=$1 AND status='pending' AND expires_at<=clock_timestamp() ORDER BY expires_at,id LIMIT 100",[this.store.ownerId])).rows;
    for(const row of rows)await this.store.transaction(async c=>{await this.store.room(c,String(row.room_id),true);await this.expireLocked(c,await this.get(c,String(row.id),true));});
  }
  /** Durable continuation: duplicate workers/restarts cannot enqueue it twice. */
  async resumeResolved() {
    const candidates=(await this.store.pool.query<Row>("SELECT id FROM approval_requests WHERE owner_id=$1 AND status IN ('approved','rejected','expired') AND resumed_at IS NULL ORDER BY decided_at,id LIMIT 100",[this.store.ownerId])).rows;
    for(const candidate of candidates)await this.store.transaction(async c=>{
      const source=(await c.query<Row>('SELECT active_revision_id FROM workspace_governance WHERE owner_id=$1 FOR SHARE',[this.store.ownerId])).rows[0];
      const hint=await this.get(c,String(candidate.id)),room=await this.store.room(c,String(hint.room_id),true),row=await this.get(c,String(candidate.id),true);
      if(row.resumed_at || row.status==='pending'||row.status==='withdrawn')return;
      const task=(await c.query<Row>('SELECT * FROM tasks WHERE id=$1 AND owner_id=$2',[row.task_id,this.store.ownerId])).rows[0]!;
      const previous=(await c.query<Row>('SELECT root.* FROM runs root JOIN runs origin ON origin.chain_id=root.chain_id WHERE origin.id=$1 AND root.chain_state IS NOT NULL',[row.source_run_id])).rows[0]!;
      const state=ChainState.parse(previous.chain_state);
      let blocked=!task.active||task.state!=='awaiting_approval'||state.status!=='paused'||state.reason!=='approval_pending'?'approval_task_closed':source?.active_revision_id!==row.revision_id?'governance_revision_changed':room.status!=='active'?'room_archived':null;
      if(!blocked)blocked=(await this.store.tasks.familyBudget(c,String(previous.chain_id))).reason;
      if(blocked){
        await this.store.stopLocked(c,String(previous.chain_id),room,blocked);
        if(task.active)await c.query("UPDATE tasks SET state='needs_attention',active=false,reason=$2,updated_at=now() WHERE id=$1",[task.id,blocked]);
        await c.query('UPDATE approval_requests SET resumed_at=clock_timestamp() WHERE id=$1',[row.id]);
        await this.audit(c,row,'resumed','system','dispatcher','system',{queued:false,reason:blocked});return;
      }
      const waiting=(await c.query<Row>("SELECT * FROM runs WHERE chain_id=$1 AND status='queued' ORDER BY queue_seq",[previous.chain_id])).rows;
      // Old turns were never dispatched. Recreate them after the requester in a
      // fresh attempt; the task family's existing execution/cost totals remain.
      await c.query("UPDATE runs SET status='cancelled',error_code='approval_continuation',finished_at=clock_timestamp() WHERE chain_id=$1 AND status='queued'",[previous.chain_id]);
      await c.query('UPDATE runs SET chain_state=$2 WHERE id=$1',[previous.id,JSON.stringify({...state,status:'stopped',reason:'approval_continuation',pending:[]})]);
      const request=ActionApprovalRequest.parse(row.request),chain=randomUUID();
      const trigger=await this.store.append(c,String(row.room_id),'system','Approval outcome',`Approval ${row.id} · ${row.status}\n${row.reason??''}\n${request.continuation}\nCheck the structured approval outcome and consume the exact unexpired payload before any approved external action. Rejected or expired requests grant no permission.`,{runId:String(row.source_run_id)});
      const first=await this.store.enqueue(c,String(row.room_id),String(row.participant_id),trigger.id,chain,`approval:${row.id}:requester`,String(row.source_run_id));
      await c.query('UPDATE runs SET chain_state=$2 WHERE id=$1',[first.id,JSON.stringify({...state,status:'active',reason:null,startedAt:new Date().toISOString(),invocations:0,costBase:0,executionBase:0})]);
      for(const next of waiting)await this.store.enqueue(c,String(row.room_id),String(next.participant_id),String(next.trigger_message_id),chain,`approval:${row.id}:${next.id}`,next.parent_run_id?String(next.parent_run_id):null);
      await c.query('INSERT INTO task_attempts(task_id,chain_id,root_run_id,due_at) VALUES ($1,$2,$3,clock_timestamp())',[task.id,chain,first.id]);
      await c.query("UPDATE tasks SET state='running',reason=NULL,start_by=clock_timestamp()+interval '24 hours',updated_at=now() WHERE id=$1",[task.id]);
      await c.query('UPDATE approval_requests SET resumed_at=clock_timestamp(),continuation_run_id=$2 WHERE id=$1',[row.id,first.id]);
      await this.audit(c,row,'resumed','system','dispatcher','system',{queued:true,runId:first.id,chainId:chain});
      await c.query("INSERT INTO task_events(task_id,type,detail) VALUES ($1,'approval_continuation',$2)",[task.id,JSON.stringify({approvalId:row.id,runId:first.id,status:row.status})]);
    });
  }
}
