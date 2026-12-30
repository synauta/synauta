// SPDX-License-Identifier: AGPL-3.0-only
import {taskWorkItemSql} from './task-store.js';
import {CapacityAdvertisement, CapacityPolicy, CapacityView, ExecutionHold, OwnedRepositoryBinding, RepositoryBinding, type ResolveHold} from '@synauta/contracts';
import type {z} from '@hono/zod-openapi';
import type {Pool, PoolClient} from 'pg';
import type {RoomStore} from './store.js';
import {DomainError} from './errors.js';
type Row=Record<string,unknown>;
export async function admissionLock(c:PoolClient,owner:string) {
  // This lock is always acquired before room/run locks, never from completion.
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`admission:${owner}`]);
}
/** Stop advice that runs beside work on this connector and queue its question again, so that work can start.
 * The session counts until its connector reports that it stopped; its late reply is not recorded. */
export async function yieldAdvice(c:PoolClient,runnerId:string) {
  const stopped=(await c.query<{job_id:string}>(`SELECT job_id FROM advice_sessions WHERE runner_id=$1 AND parallel AND ended_at IS NULL AND expires_at>now()`,[runnerId])).rows.map(r=>r.job_id);
  if(!stopped.length)return;
  // Keep the place for work: the stopped question must not take it back before work starts here.
  await c.query(`INSERT INTO advice_holds(runner_id,until) VALUES ($1,now()+interval '60 seconds')
    ON CONFLICT (runner_id) DO UPDATE SET until=EXCLUDED.until`,[runnerId]);
  await c.query(`UPDATE advisor_threads SET job_id=gen_random_uuid(),claimed=false,deadline=now()+interval '5 minutes',
    events=events || jsonb_build_array(jsonb_build_object('type','selection','at',$2::text,'participantId',participant_id,
      'text','Paused so that work could start. It starts again when the connector has room.'))
    WHERE job_id=ANY($1::uuid[]) AND NOT closed`,[stopped,new Date().toISOString()]);
}
export function effectiveCapacity(r:Row, instance:string) {
  const policy=CapacityPolicy.parse(r.capacity_policy ?? {connector:6,agents:[]});
  const advert=CapacityAdvertisement.safeParse(r.capacity_advertisement);
  const concurrent=(r.features as string[] ?? []).includes('concurrent-execution') && advert.success;
  const local=advert.success ? advert.data.agents.find(a=>a.id===instance) : undefined;
  const configured=policy.agents.find(a=>a.id===instance)?.maximum ?? 3;
  return {configured,agent:concurrent&&local ? Math.min(configured,local.maximum,local.verified) : 1,
    connector:concurrent ? Math.min(policy.connector,advert.data.connector) : 1,
    reason:!concurrent?'This connector supports one active run. Upgrade to enable concurrency.':!local||local.verified===1?'This integration is verified for one active run.':local.maximum<configured?'Limited by local connector configuration.':null,
    bindingIds:local?.repositoryBindingIds ?? []};
}
export class AdmissionStore {
  constructor(readonly store:RoomStore){}
  async bindings(c:Pool|PoolClient=this.store.pool) {
    return (await c.query('SELECT id,name,separate_copies AS "separateCopies" FROM repository_bindings WHERE owner_id=$1 ORDER BY name,id',[this.store.ownerId])).rows.map(r=>OwnedRepositoryBinding.parse(r));
  }
  async validateBinding(c:Pool|PoolClient,id:unknown) {
    if(id && !(await c.query('SELECT 1 FROM repository_bindings WHERE id=$1 AND owner_id=$2',[id,this.store.ownerId])).rowCount)throw new DomainError('repository_binding_not_found',404);
  }
  async createBinding(name:string) {
    return this.store.transaction(async c=>{
      await admissionLock(c,this.store.ownerId);
      const row=(await c.query('INSERT INTO repository_bindings(owner_id,name) VALUES ($1,$2) ON CONFLICT(owner_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id,name',[this.store.ownerId,name])).rows[0];
      return RepositoryBinding.parse(row);
    });
  }
  /** Whether agents use their own copies (v0.4.4). Turns already running keep the rule they started with. */
  async updateBinding(id:string,separateCopies:boolean) {
    return this.store.transaction(async c=>{
      await admissionLock(c,this.store.ownerId);
      const row=(await c.query('UPDATE repository_bindings SET separate_copies=$3 WHERE id=$1 AND owner_id=$2 RETURNING id,name,separate_copies AS "separateCopies"',[id,this.store.ownerId,separateCopies])).rows[0];
      if(!row)throw new DomainError('repository_binding_not_found',404);
      return OwnedRepositoryBinding.parse(row);
    });
  }
  async holds(c:Pool|PoolClient=this.store.pool,runId?:string) {
    return (await c.query(`SELECT a.*,r.title,b.name,q.status,q.lease_expires_at FROM execution_allocations a JOIN rooms r ON r.id=a.room_id JOIN runs q ON q.id=a.run_id LEFT JOIN repository_bindings b ON b.id=a.repository_binding_id WHERE a.owner_id=$1 AND a.released_at IS NULL AND ($2::uuid IS NULL OR a.run_id=$2) ORDER BY a.created_at,a.id`,[this.store.ownerId,runId??null])).rows.map(r=>ExecutionHold.parse({id:r.id,runId:r.run_id,roomId:r.room_id,roomTitle:r.title,runnerId:r.runner_id,instanceId:r.instance_id,repositoryBindingId:r.repository_binding_id,repositoryName:r.name??null,since:r.created_at.toISOString(),uncertain:r.status!=='running'||!r.lease_expires_at||r.lease_expires_at.getTime()<=Date.now()}));
  }
  async capacity(r:Row) {
    const models=(await this.store.pool.query('SELECT id,name FROM participant_templates WHERE owner_id=$1 AND execution_target=$2',[this.store.ownerId,`runner:${r.id}`])).rows;
    const usage=(await this.store.pool.query(`SELECT instance_id,count(*)::int AS count FROM execution_allocations WHERE owner_id=$1 AND runner_id=$2 AND released_at IS NULL GROUP BY instance_id`,[this.store.ownerId,r.id])).rows;
    const legacy=(await this.store.pool.query(`SELECT p.template_id AS instance_id,count(*)::int AS count FROM runs q JOIN room_participants p ON p.id=q.participant_id WHERE q.runner_id=$1 AND q.status='running' AND NOT EXISTS (SELECT 1 FROM execution_allocations a WHERE a.run_id=q.id) GROUP BY p.template_id`,[r.id])).rows;
    const active=(id?:string)=>[...usage,...legacy].filter(u=>!id||u.instance_id===id).reduce((n,u)=>n+Number(u.count),0);
    return CapacityView.parse({policy:r.capacity_policy,connector:effectiveCapacity(r,'').connector,active:active(),agents:models.map(m=>{const cap=effectiveCapacity(r,m.id);return {id:m.id,name:m.name,configured:cap.configured,effective:cap.agent,active:active(m.id),reason:cap.reason};})});
  }
  async policy(id:string,policy:z.infer<typeof CapacityPolicy>) {
    return this.store.transaction(async c=>{
      await admissionLock(c,this.store.ownerId);
      const runner=(await c.query("SELECT * FROM runners WHERE id=$1 AND owner_id=$2 AND status='active'",[id,this.store.ownerId])).rows[0];
      if(!runner)throw new DomainError('runner_not_found',404);
      if(new Set(policy.agents.map(a=>a.id)).size!==policy.agents.length)throw new DomainError('duplicate_instance');
      for(const a of policy.agents)if(!(await c.query('SELECT 1 FROM participant_templates WHERE id=$1 AND owner_id=$2 AND execution_target=$3',[a.id,this.store.ownerId,`runner:${id}`])).rowCount)throw new DomainError('instance_not_authorized',403);
      await c.query('UPDATE runners SET capacity_policy=$2 WHERE id=$1',[id,JSON.stringify(policy)]);
    });
  }
  /**
   * Why a turn cannot start now, or null. Up to the room's limit, turns of `independent` plan items run together
   * (v0.4.4). All other turns of a room run one at a time, beside them, and do not count toward that limit: a
   * conversation reply never waits for items, whichever comes first. `parallel` is false for an independent item
   * too while its room runs one turn at a time. What was started so still counts when the limit rises.
   */
  async blocked(c:PoolClient,runner:Row,instanceId:string,room:Row,{parallel=false,independent=false,workItemId=null}:{parallel?:boolean;independent?:boolean;workItemId?:string|null}={}):Promise<string|null> {
    if(runner.accepting_work===false)return 'connector_draining';
    const cap=effectiveCapacity(runner,instanceId);
    if(room.repository_binding_id){
      const binding=(await c.query('SELECT separate_copies FROM repository_bindings WHERE id=$1 AND owner_id=$2',[room.repository_binding_id,this.store.ownerId])).rows[0];
      if(!binding)return 'repository_binding_required';
      if(!cap.bindingIds.includes(String(room.repository_binding_id)))return 'repository_mapping_required';
      if((await c.query('SELECT 1 FROM execution_allocations WHERE owner_id=$1 AND repository_binding_id=$2 AND released_at IS NULL AND NOT (shared_repository AND $3)',[this.store.ownerId,room.repository_binding_id,binding.separate_copies])).rowCount)return 'waiting_for_repository';
    }
    const held=(await c.query<{parallel:boolean;instance_id:string;work_item_id:string|null}>(`SELECT held.parallel,held.instance_id,(SELECT ${taskWorkItemSql('a.task_id')} FROM task_attempts a WHERE a.chain_id=held.chain_id LIMIT 1) AS work_item_id FROM (
      SELECT e.parallel,e.instance_id,q.chain_id FROM execution_allocations e JOIN runs q ON q.id=e.run_id WHERE e.room_id=$1 AND e.released_at IS NULL
      -- Also a run whose hold the owner released before its lost lease was recovered.
      UNION ALL SELECT q.parallel,p.template_id,q.chain_id FROM runs q JOIN room_participants p ON p.id=q.participant_id WHERE q.room_id=$1 AND q.status='running' AND NOT EXISTS (SELECT 1 FROM execution_allocations a WHERE a.run_id=q.id AND a.released_at IS NULL)) held`,[room.id])).rows;
    const limit=Number(room.parallel_items);
    if(!parallel&&held.some(h=>!h.parallel||limit===1))return 'waiting_for_room';
    // One turn per item: the next one waits until the last is known to have stopped, also after a lost connection.
    if(workItemId&&held.some(h=>h.work_item_id===workItemId))return 'waiting_for_item';
    if(independent&&held.filter(h=>h.parallel).length>=limit)return 'waiting_for_parallel_place';
    // An agent has one conversation per room, so it never runs two turns in the same room.
    if(held.some(h=>h.instance_id===instanceId))return parallel?'waiting_for_agent':'agent_on_item';
    const block=await this.capacityBlock(c,runner,instanceId);
    // Work comes first: advice beside work that fills the connector is stopped and its question queued again.
    if(block==='waiting_for_connector')await yieldAdvice(c,String(runner.id));
    return block;
  }
  async capacityBlock(c:PoolClient|Pool,runner:Row,instanceId:string) {
    const cap=effectiveCapacity(runner,instanceId);
    // A live advice session counts toward the connector's limit in either order. Advice beside work (parallel) takes no
    // agent work place; queued advice holds the agent's place as work does.
    const counts=(await c.query(`SELECT count(*)::int AS connector,count(*) FILTER(WHERE instance_id=$2 AND seat)::int AS agent FROM (
      SELECT instance_id,true AS seat FROM execution_allocations WHERE runner_id=$1 AND released_at IS NULL
      UNION ALL SELECT p.template_id,true FROM runs q JOIN room_participants p ON p.id=q.participant_id WHERE q.runner_id=$1 AND q.status='running' AND NOT EXISTS (SELECT 1 FROM execution_allocations a WHERE a.run_id=q.id)
      UNION ALL SELECT template_id,NOT parallel FROM advice_sessions WHERE runner_id=$1 AND ended_at IS NULL AND expires_at>now()
    ) occupied`,[runner.id,instanceId])).rows[0];
    if(counts.agent>=cap.agent)return 'waiting_for_agent';
    if(counts.connector>=cap.connector)return 'waiting_for_connector';
    return null;
  }
  async allocate(c:PoolClient,runId:string,runnerId:string,instanceId:string,room:Row,independent=false) {
    await c.query('DELETE FROM advice_holds WHERE runner_id=$1',[runnerId]);
    await c.query('INSERT INTO execution_allocations(owner_id,run_id,room_id,runner_id,instance_id,repository_binding_id,parallel,shared_repository,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,coalesce((SELECT separate_copies FROM repository_bindings WHERE id=$6),false),clock_timestamp())',[this.store.ownerId,runId,room.id,runnerId,instanceId,room.repository_binding_id??null,independent]);
  }
  async resolve(runId:string,input:z.infer<typeof ResolveHold>) {
    await this.store.transaction(async c=>{
      await admissionLock(c,this.store.ownerId);
      const allocation=(await c.query('SELECT * FROM execution_allocations WHERE id=$1 AND run_id=$2 AND owner_id=$3',[input.holdId,runId,this.store.ownerId])).rows[0];
      if(!allocation)throw new DomainError('hold_not_found',404);
      await this.store.room(c,allocation.room_id,true);
      const run=(await c.query('SELECT * FROM runs WHERE id=$1 FOR UPDATE',[runId])).rows[0];
      if(allocation.released_at)throw new DomainError('hold_already_resolved',409);
      if(run.status==='running' && run.lease_expires_at?.getTime()>Date.now())throw new DomainError('run_still_active',409);
      // Preserve the terminal result; this action only reconciles resource ownership.
      await c.query('UPDATE execution_allocations SET released_at=now(),resolved_by=$2,resolution=$3 WHERE id=$1 AND released_at IS NULL',[allocation.id,this.store.ownerId,input.resolution]);
      await c.query("INSERT INTO run_events(run_id,type,payload) VALUES ($1,'execution_hold_resolved',$2)",[runId,JSON.stringify({holdId:allocation.id,actor:this.store.ownerId,resolution:input.resolution})]);
    });
  }
}
