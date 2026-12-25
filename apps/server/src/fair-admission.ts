// SPDX-License-Identifier: AGPL-3.0-only
import { isSupportedAdapter } from './integrations.js';
import type {PoolClient} from 'pg';
import type {RoomStore} from './store.js';
import {RoomLimits} from '@synauta/contracts';
import {allTargetsOnlineSql,allTargetsAcceptingSql,independentTaskSql,parallelTaskSql,taskWorkItemSql} from './task-store.js';

type Row=Record<string,unknown>;
type Candidate={roomId:string;id:string;kind:'run'|'task';runnerId:string;instanceId:string;age:string;blocked:string|null;parallel:boolean;independent:boolean;workItemId:string|null};
type Member=Pick<Candidate,'roomId'|'id'|'kind'>;
/** True when the queued run's agent is connected to an active, recently seen connector. */
export const targetOnlineSql=`EXISTS (SELECT 1 FROM room_participants tp JOIN participant_templates tt ON tt.id=tp.template_id
  JOIN runners tr ON 'runner:'||tr.id::text=tt.execution_target AND tr.owner_id=$1
  WHERE tp.id=q.participant_id AND tr.status='active' AND tr.last_heartbeat>clock_timestamp()-interval '45 seconds'
    AND tr.instances @> jsonb_build_array(jsonb_build_object('id',tt.id)))`;
/** True when the queued run's agent works on an independent item in the same room, where it has one turn at a time (v0.4.4). */
export const agentOnItemSql=`EXISTS (SELECT 1 FROM room_participants bp JOIN execution_allocations be ON be.instance_id=bp.template_id AND be.room_id=q.room_id
  WHERE bp.id=q.participant_id AND be.released_at IS NULL AND be.parallel)`;
/** A metered reply held for its chain's cost limit while other agents' replies run (P5); Continue releases it. */
export const METERED_COST_HOLD='metered_cost_hold';
export const same=(a:Member,b:Member)=>a.roomId===b.roomId&&a.id===b.id&&a.kind===b.kind;

/** Called under the owner admission lock. Room mutations retain their own locks. */
export class FairAdmissionStore {
  constructor(readonly store:RoomStore){}
  async candidates(c:PoolClient,roomId?:string):Promise<Candidate[]> {
    // A turn of an independent plan item is a lane of its own (v0.4.4): it neither waits for
    // the room's other turns nor holds them back. The rest of the room has one head.
    // Ordinary FIFO is one lane. Each admitted task has its own ordered lane so
    // all of its selected recipients retain the original due-time priority.
    const rows=(await c.query<Row>(`WITH queued AS (
      SELECT q.*,a.task_id,${parallelTaskSql('a.task_id')} AS side_by_side,coalesce(a.due_at,task.due_at) AS due_at,
        row_number() OVER (PARTITION BY q.room_id,coalesce(a.task_id::text,'ordinary') ORDER BY q.queue_seq) AS lane
      FROM runs q JOIN rooms r ON r.id=q.room_id
      LEFT JOIN task_attempts a ON a.chain_id=q.chain_id LEFT JOIN tasks task ON task.id=a.task_id
      WHERE r.owner_id=$1 AND ($2::uuid IS NULL OR r.id=$2) AND q.status='queued'
        AND NOT EXISTS (SELECT 1 FROM runs root WHERE root.chain_id=q.chain_id AND root.chain_state->>'status' IN ('paused','stopped'))
        AND q.error_code IS DISTINCT FROM '${METERED_COST_HOLD}'
        -- G6: a reply for an offline agent keeps its place for that agent but
        -- no longer holds back online agents in the same room.
        AND ${targetOnlineSql}
        -- The same for a reply of an agent that is at work on an independent item.
        -- A task's recipients keep their saved order, so there the later ones wait.
        AND (a.task_id IS NOT NULL OR NOT ${agentOnItemSql})
    ), requests AS (
      SELECT q.room_id,q.id,'run' AS kind,q.participant_id,coalesce(q.due_at,q.created_at) AS age,(SELECT root.chain_state->'limits' FROM runs root WHERE root.chain_id=q.chain_id AND root.chain_state IS NOT NULL LIMIT 1) AS limits,q.side_by_side,q.chain_id,q.task_id FROM queued q WHERE lane=1
      UNION ALL
      SELECT task.room_id,task.id,'task',task.participant_id,task.due_at,NULL::jsonb,${parallelTaskSql('task.id')},NULL::uuid,task.id FROM tasks task
      WHERE task.owner_id=$1 AND ($2::uuid IS NULL OR task.room_id=$2) AND task.state='waiting' AND task.active
        AND task.due_at<=clock_timestamp() AND task.start_by>clock_timestamp() AND ${allTargetsOnlineSql} AND ${allTargetsAcceptingSql}
    ) SELECT request.*,${taskWorkItemSql('request.task_id')} AS work_item_id,${independentTaskSql('request.task_id')} AS independent,t.billing,to_jsonb(r) AS room,to_jsonb(connection) AS runner,t.id AS instance_id,t.execution_target,p.enabled AS seat_enabled,t.enabled AS model_enabled,t.adapter,
      connection.status='active' AND connection.last_heartbeat>clock_timestamp()-interval '45 seconds'
        AND connection.instances @> jsonb_build_array(jsonb_build_object('id',t.id)) AS online,
      to_char(request.age AT TIME ZONE 'UTC','YYYYMMDDHH24MISS.US') AS priority
    FROM requests request JOIN rooms r ON r.id=request.room_id JOIN room_participants p ON p.id=request.participant_id
    JOIN participant_templates t ON t.id=p.template_id LEFT JOIN runners connection ON 'runner:'||connection.id::text=t.execution_target AND connection.owner_id=$1
    WHERE r.status='active' AND NOT r.paused AND NOT EXISTS (SELECT 1 FROM runs active WHERE active.room_id=r.id AND active.status='running'
      AND CASE WHEN request.side_by_side THEN active.chain_id=request.chain_id ELSE NOT active.parallel OR r.parallel_items=1 END)
    ORDER BY request.age,r.id,request.id`,[this.store.ownerId,roomId??null])).rows;
    const result:Candidate[]=[];
    const chosen=new Set<string>();
    for(const row of rows){
      const room=row.room as Row,runner=row.runner as Row|null,id=String(row.room_id);
      const workItemId=row.work_item_id?String(row.work_item_id):null;
      const independent=row.independent===true,parallel=row.side_by_side===true,lane=parallel?`${id}:${String(row.id)}`:id;
      if(chosen.has(lane))continue;
      let blocked=!runner||!row.online?'agent_offline':null;
      const disabled=!row.seat_enabled||!row.model_enabled;
      if(disabled||!isSupportedAdapter(row.adapter))blocked='participant_unavailable';
      // Let the locked claim path retire an executable head disabled by its owner.
      if(row.kind==='run'&&runner&&disabled)blocked=null;
      if(!blocked&&!disabled&&row.kind==='run'&&!(runner!.features as string[]).includes('action-approvals')&&(await c.query('SELECT 1 FROM approval_requests WHERE continuation_run_id=$1',[row.id])).rowCount)blocked='approval_connector_upgrade_required';
      if(!blocked&&!disabled&&!(runner!.features as string[]).includes('governance-decisions')){
        const governed=await c.query(`SELECT 1 FROM council_sessions s JOIN tasks t ON coalesce(t.root_task_id,t.id)=s.task_id
          WHERE s.owner_id=$1 AND (($2='task' AND t.id=$3) OR ($2='run' AND EXISTS(SELECT 1 FROM task_attempts a JOIN runs q ON q.chain_id=a.chain_id WHERE a.task_id=t.id AND q.id=$3)))`,[this.store.ownerId,row.kind,row.id]);
        if(governed.rowCount)blocked='council_connector_upgrade_required';
      }
      if(!blocked&&!disabled&&!((runner!.features as string[]).includes('execution-timing'))){
        const limits=RoomLimits.parse(row.limits??room.limits);
        if(limits.maxRunSeconds>600||limits.maxChainSeconds>3600)blocked='runner_upgrade_required';
      }
      if(!blocked&&!disabled)blocked=await this.store.admission.blocked(c,runner!,String(row.instance_id),room,{parallel,independent,workItemId});
      if(!blocked&&!disabled&&workItemId&&await this.store.work.plans.timeHeld(c,workItemId,row.kind==='run'?String(row.id):null,row.billing==='metered'))blocked='waiting_for_plan_time';
      // A blocked waiting task stays outside the queue. A blocked executable head
      // still prevents later work in this room from overtaking it, unless it waits
      // for its plan's time or for an agent at work on an independent item: that can
      // take hours, and concerns only that plan or task.
      result.push({roomId:id,id:String(row.id),kind:row.kind as 'run'|'task',runnerId:runner?String(runner.id):'',instanceId:String(row.instance_id),age:String(row.priority),blocked,parallel,independent,workItemId});
      if(!blocked||row.kind==='run'&&blocked!=='waiting_for_plan_time'&&blocked!=='agent_on_item')chosen.add(lane);
    }
    return result;
  }
  async next(c:PoolClient,runnerId:string,excluded:ReadonlySet<string>) {
    const all=await this.candidates(c);
    const eligible=all.filter(v=>!v.blocked&&!excluded.has(v.id));
    await c.query('INSERT INTO admission_rounds(owner_id) VALUES ($1) ON CONFLICT DO NOTHING',[this.store.ownerId]);
    const state=(await c.query<{pending:Member[]}>('SELECT pending FROM admission_rounds WHERE owner_id=$1',[this.store.ownerId])).rows[0]!;
    let pending=state.pending.map(member=>eligible.find(candidate=>same(member,candidate))).filter((v):v is Candidate=>Boolean(v));
    if(!pending.length&&eligible.length){
      // Snapshot once per round. Newly eligible rooms keep their age but join the
      // next round; no capacity is held for a currently unavailable member.
      pending=eligible;
      await c.query('UPDATE admission_rounds SET round=round+1,pending=$2 WHERE owner_id=$1',[this.store.ownerId,JSON.stringify(pending.map(({roomId,id,kind,parallel,runnerId})=>({roomId,id,kind,parallel,runnerId})))]);
    }
    const selected=pending.find(candidate=>candidate.runnerId===runnerId)??null;
    for(const candidate of all.filter(v=>v.runnerId===runnerId&&v.id!==selected?.id)){
      const reason=candidate.blocked??'waiting_for_fair_turn';
      await this.store.room(c,candidate.roomId,true);
      if(candidate.kind==='task')await c.query("UPDATE tasks SET reason=$2 WHERE id=$1 AND state='waiting' AND active",[candidate.id,reason]);
      else {
        const changed=await c.query("UPDATE runs SET error_code=$2 WHERE id=$1 AND status='queued' AND error_code IS DISTINCT FROM $2 RETURNING id",[candidate.id,reason]);
        if(changed.rowCount)await c.query("INSERT INTO run_events(run_id,type,payload) VALUES ($1,'waiting',$2)",[candidate.id,JSON.stringify({code:reason})]);
      }
    }
    return selected;
  }
  /**
   * Ends a room's part in the round on this connector, so a room with many independent items takes one turn there
   * before the other rooms have theirs. Its items on other connectors keep their part: they compete with nobody
   * here, and replies could otherwise overtake them forever. The room's ordinary turns are one lane everywhere.
   */
  async dispatched(c:PoolClient,candidate:Candidate) {
    await c.query(`UPDATE admission_rounds SET pending=(SELECT coalesce(jsonb_agg(member),'[]'::jsonb) FROM jsonb_array_elements(pending) member
      WHERE member->>'id'<>$2 AND (member->>'roomId'<>$3 OR (member->>'runnerId' IS DISTINCT FROM $4 AND ($5 OR coalesce((member->>'parallel')::boolean,false))))) WHERE owner_id=$1`,
      [this.store.ownerId,candidate.id,candidate.roomId,candidate.runnerId,candidate.parallel]);
  }
}
