// SPDX-License-Identifier: AGPL-3.0-only
import { isSupportedAdapter } from './integrations.js';
import { deadlineReason } from './execution.js';
import {admissionLock} from './admission.js';
import {requireRegisteredSoftware, unsupportedRunner} from './runner-policy.js';
import { type GrantUseInput, RunnerSoftware, runnerCompatibility, WorkReport, publicWorkSummary, FAILURE_REPORTS_PER_RUN } from '@synauta/contracts';
import { keepFailureReport } from './failure-reports.js';
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { createHash, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import type {
  ReplyCheckReport,
  RunnerRegister,
  CompletePost,
  EventPost,
  Heartbeat,
  Model,
} from '@synauta/contracts';
import { RunnerView, RunnerWork, Capabilities, WorkFeatures, BrowserTool, connectorLimits } from '@synauta/contracts';
import type { z } from '@hono/zod-openapi';
import type { RoomStore } from './store.js';
import { hasLongTurns, mergeActivity } from './turns.js';
import { DomainError } from './errors.js';
import { markedRow } from './assistant.js';
import type { RunStreams } from './live.js';
import type { AttachmentService } from './attachments.js';
// Released connectors parse the agent strictly; send only the fields they know.
// Released connectors reject unknown instance fields: web-only fields stay out.
// What connectors receive keeps its fixed shape: released connectors reject unknown instance fields (P4, P5).
const runnerInstance = ({retired: _retired, browser: _browser, replyCheck: _replyCheck, billing: _billing, estimatedHourlyUsd: _hourly, ...instance}: Model) => instance;


type Row = Record<string, unknown>;
// Issuance can echo a personal link even before the structured result arrives.
const issuingSignIn = `EXISTS (SELECT 1 FROM task_attempts a JOIN work_turns w ON w.task_id=a.task_id
  WHERE a.chain_id=q.chain_id AND w.issue_sign_in IS NOT NULL)`;
const digest = (text: string) =>
  createHash('sha256').update(text).digest('hex');
const iso = (value: unknown) =>
  value instanceof Date ? value.toISOString() : String(value);
function view(r: Row, includeSoftware = false) {
  const report=RunnerSoftware.safeParse(r.software);
  const software=report.success ? report.data : null;
  const versionStatus=runnerCompatibility(software);
  return RunnerView.parse({
    ...(includeSoftware ? {software,versionStatus:r.awaiting_registration ? {status:'unknown',message:'Waiting for the connector to register.'} : versionStatus} : {}),
    id: r.id,
    name: r.name,
    status: r.status,
    online:
      r.status === 'active' && versionStatus.status!=='unsupported' &&
      r.last_heartbeat instanceof Date &&
      r.last_heartbeat.getTime() > Date.now() - 45000,
    lastHeartbeat: r.last_heartbeat ? iso(r.last_heartbeat) : null,
    rotatedAt: iso(r.rotated_at),
    repositoryBindings: r.repository_bindings ?? [],
    ...(r.software && Array.isArray(r.features) ? {approvals: r.features.includes('step-approvals') ? 'synauta' as const : 'computer' as const} : {}),
  });
}
export class RunnerStore {
  constructor(
    readonly store: RoomStore,
    readonly streams?: RunStreams,
    readonly files?: AttachmentService,
  ) {}
  async transaction<T>(fn: (client: PoolClient) => Promise<T>) {
    const client = await this.store.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  async authenticate(request: Request) {
    const token = request.headers
      .get('authorization')
      ?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    if (!token) throw new DomainError('unauthorized', 401);
    const row = (
      await this.store.pool.query<{ id: string }>(
        "SELECT id FROM runners WHERE owner_id=$1 AND status='active' AND (credential_hash=$2 OR (previous_hash=$2 AND previous_until>now()))",
        [this.store.ownerId, digest(token)],
      )
    ).rows[0];
    if (!row) throw new DomainError('unauthorized', 401);
    return row.id;
  }
  async list() {
    const rows=(await this.store.pool.query<Row>("SELECT *,software IS NULL AND last_heartbeat IS NULL AS awaiting_registration FROM runners WHERE owner_id=$1 AND status<>'removed' ORDER BY name,id",[this.store.ownerId])).rows;
    const holds=await this.store.admission.holds();
    return Promise.all(rows.map(async row=>({...view(row,true),acceptingWork:Boolean(row.accepting_work),capacity:await this.store.admission.capacity(row),holds:holds.filter(h=>h.runnerId===row.id)})));
  }
  async create(name: string) {
    const credential = randomBytes(32).toString('hex');
    const row = (
      await this.store.pool.query<Row>(
        'INSERT INTO runners(owner_id,name,credential_hash) VALUES ($1,$2,$3) RETURNING *',
        [this.store.ownerId, name, digest(credential)],
      )
    ).rows[0]!;
    return { runner: view(row), credential };
  }
  async rotate(id: string) {
    const credential = randomBytes(32).toString('hex');
    const row = (
      await this.store.pool.query<Row>(
        "UPDATE runners SET previous_hash=credential_hash,previous_until=now()+interval '120 seconds',credential_hash=$3,rotated_at=now() WHERE id=$1 AND owner_id=$2 AND status='active' RETURNING *",
        [id, this.store.ownerId, digest(credential)],
      )
    ).rows[0];
    if (!row) throw new DomainError('runner_not_found', 404);
    return { runner: view(row), credential };
  }
  async rename(id: string, name: string) {
    const row=(await this.store.pool.query<Row>("UPDATE runners SET name=$3 WHERE id=$1 AND owner_id=$2 AND status<>'removed' RETURNING *",[id,this.store.ownerId,name])).rows[0];
    if(!row) throw new DomainError('runner_not_found',404);
    return view(row);
  }
  // Removes a disconnected connection from the list. Its agents stay in past
  // conversations but are no longer offered for rooms.
  async remove(id: string) {
    return this.transaction(async c=>{
      const row=(await c.query<Row>('SELECT status FROM runners WHERE id=$1 AND owner_id=$2 FOR UPDATE',[id,this.store.ownerId])).rows[0];
      if(!row||row.status==='removed') throw new DomainError('runner_not_found',404);
      if(row.status!=='revoked') throw new DomainError('connection_not_disconnected',409);
      await c.query("UPDATE runners SET status='removed' WHERE id=$1",[id]);
      await c.query("UPDATE participant_templates SET enabled=false WHERE owner_id=$1 AND execution_target=$2",[this.store.ownerId,'runner:'+id]);
      return {ok:true as const};
    });
  }
  async revoke(id: string) {
    return this.store.transaction(async c => {
      // Same runner-then-room lock order as claim, closing the revoke/admit race.
      await admissionLock(c,this.store.ownerId);
      const row=(await c.query<Row>("UPDATE runners SET status='revoked',previous_hash=NULL,previous_until=NULL WHERE id=$1 AND owner_id=$2 RETURNING *",[id,this.store.ownerId])).rows[0];
      if(!row) throw new DomainError('runner_not_found',404);
      const rooms=(await c.query<{id:string}>("SELECT DISTINCT r.id FROM rooms r JOIN room_participants p ON p.room_id=r.id JOIN participant_templates t ON t.id=p.template_id WHERE r.owner_id=$1 AND t.execution_target=$2 ORDER BY r.id",[this.store.ownerId,`runner:${id}`])).rows;
      for(const {id:roomId} of rooms) {
        const room=await this.store.room(c,roomId,true);
        const runs=(await c.query<{chain_id:string}>("SELECT DISTINCT q.chain_id FROM runs q JOIN room_participants p ON p.id=q.participant_id JOIN participant_templates t ON t.id=p.template_id WHERE q.room_id=$1 AND t.execution_target=$2 AND q.status IN ('queued','running')",[roomId,`runner:${id}`])).rows;
        for(const run of runs) await this.store.stopLocked(c,run.chain_id,room,'connection_revoked');
      }
      return view(row);
    });
  }
  async refuseVersion(id:string):Promise<never> {
    // SQL NULL means never registered. JSON null records a refused report
    // without retaining its untrusted fields. Preserve leases for recovery.
    await this.store.pool.query("UPDATE runners SET software='null'::jsonb,last_heartbeat=NULL WHERE id=$1 AND owner_id=$2 AND status='active'",[id,this.store.ownerId]);
    throw unsupportedRunner();
  }
  async register(id: string, input: z.infer<typeof RunnerRegister>) {
    const compatibility = runnerCompatibility(input.software);
    if (input.protocol !== 'v1' || compatibility.status === 'unsupported') return this.refuseVersion(id);
    return this.store.transaction(async c=> {
    await admissionLock(c,this.store.ownerId);
    const previous=(await c.query<Row>("SELECT * FROM runners WHERE id=$1 AND owner_id=$2 AND status='active'",[id,this.store.ownerId])).rows[0];
    if(!previous)throw new DomainError('unauthorized',401);
    const instances = (await this.store.listModels()).filter(
      (m) => m.executionTarget === 'runner:' + id,
    );
    for (const advertised of input.instances) {
      const template = instances.find((i) => i.id === advertised.id);
      if (!template) throw new DomainError('instance_not_authorized', 403);
      const caps = Capabilities.parse(advertised.capabilities);
      if (!template.enabled || !isSupportedAdapter(template.adapter))
        throw new DomainError('instance_not_authorized', 403);
      // Capabilities describe the external agent. They do not grant repository
      // access or authorize tools; those policies remain in the agent's harness.
      void caps;
    }
    if(input.repositoryBindings.length&&!input.capacity?.mappingRevision)throw new DomainError('repository_mapping_revision_required');
    if(Boolean(input.capacity)!==(input.features??[]).includes('concurrent-execution'))throw new DomainError('capacity_negotiation_required');
    for(const binding of input.repositoryBindings) await this.store.admission.validateBinding(c,binding.id);
    if(input.capacity){
      if(input.capacity.agents.length!==input.instances.length || new Set(input.capacity.agents.map(a=>a.id)).size!==input.capacity.agents.length)throw new DomainError('invalid_capacity');
      for(const agent of input.capacity.agents){
        if(!input.instances.some(i=>i.id===agent.id) || agent.repositoryBindingIds.some(binding=>!input.repositoryBindings.some(b=>b.id===binding)))throw new DomainError('invalid_capacity');
      }
    }
    const mappings=(value:unknown)=>JSON.stringify(((value as {agents?:{id:string;repositoryBindingIds:string[]}[]}|null)?.agents??[]).map(a=>({id:a.id,bindings:[...a.repositoryBindingIds].sort()})).sort((a,b)=>a.id.localeCompare(b.id)));
    if(mappings(previous.capacity_advertisement)!==mappings(input.capacity) || (previous.capacity_advertisement as {mappingRevision?:string}|null)?.mappingRevision!==input.capacity?.mappingRevision || JSON.stringify(previous.repository_bindings)!==JSON.stringify(input.repositoryBindings)) {
      const rooms=(await c.query<{id:string}>("SELECT r.id FROM rooms r WHERE r.owner_id=$1 AND EXISTS (SELECT 1 FROM room_participants p JOIN participant_templates t ON t.id=p.template_id WHERE p.room_id=r.id AND t.execution_target=$2) ORDER BY r.id FOR UPDATE OF r",[this.store.ownerId,`runner:${id}`])).rows;
      for(const room of rooms)await this.store.room(c,room.id,true);
      const busy=(await c.query(`SELECT 1 FROM execution_allocations WHERE runner_id=$1 AND released_at IS NULL UNION ALL SELECT 1 FROM runs q JOIN room_participants p ON p.id=q.participant_id JOIN participant_templates t ON t.id=p.template_id WHERE t.execution_target=$2 AND q.status IN ('queued','running') UNION ALL SELECT 1 FROM tasks task JOIN room_participants p ON p.room_id=task.room_id AND (p.id=task.participant_id OR task.request->'participantIds' ? p.id::text) JOIN participant_templates t ON t.id=p.template_id WHERE t.execution_target=$2 AND task.active AND task.state IN ('waiting','awaiting_approval') LIMIT 1`,[id,`runner:${id}`])).rowCount;
      // First capability registration may add unbound instances, but never remap live work.
      const hasBindings=(v:unknown)=>((v as {agents?:{repositoryBindingIds:string[]}[]}|null)?.agents??[]).some(a=>a.repositoryBindingIds.length>0);
      if(busy && (hasBindings(previous.capacity_advertisement)||hasBindings(input.capacity)||(previous.repository_bindings as unknown[]).length||input.repositoryBindings.length))throw new DomainError('repository_mapping_busy',409);
    }
    for (const instance of input.instances)
      await c.query(
        // The browser tool comes only from connectors with browser-tools; others clear it, as they cannot report one.
        'UPDATE participant_templates SET image_input=$2,file_input=$3,browser=$5 WHERE id=$1 AND owner_id=$4',
        [
          instance.id,
          instance.capabilities.imageInput,
          instance.capabilities.fileInput,
          this.store.ownerId,
          (input.features ?? []).includes('browser-tools') && instance.capabilities.browser ? JSON.stringify(BrowserTool.parse(instance.capabilities.browser)) : null,
        ],
      );
    if (
      new Set(input.instances.map((i) => i.id)).size !== input.instances.length
    )
      throw new DomainError('duplicate_instance');
    const row = (
      await c.query<Row>(
        "UPDATE runners SET instances=$2,repository_bindings=$3,features=$4,software=$5,capacity_advertisement=$6,accepting_work=CASE WHEN $4::jsonb ? 'admission-readiness' THEN accepting_work ELSE true END,last_heartbeat=now() WHERE id=$1 AND status='active' RETURNING *",
        [
          id,
          JSON.stringify(input.instances),
          JSON.stringify(input.repositoryBindings),
          JSON.stringify((input.features ?? [])),
          JSON.stringify(input.software),
          JSON.stringify(input.capacity ?? null),
        ],
      )
    ).rows[0];
    if (!row) throw new DomainError('unauthorized', 401);
    return {
      ...(input.features ? {features:WorkFeatures.parse(row.features)} : {}),
      compatibility,
      runner: {...view(row, true),...(input.capacity?{capacity:await this.store.admission.capacity(row)}:{})},
      instances: instances.filter((i) =>
        input.instances.some((a) => a.id === i.id),
      ).map(runnerInstance),
    };
    });
  }
  /** Records what this connection's agents did when asked for a one-word reply, for the owner to see. */
  async reportReplies(id: string, checks: z.infer<typeof ReplyCheckReport>['checks']) {
    if (new Set(checks.map(check => check.instanceId)).size !== checks.length) throw new DomainError('duplicate_instance');
    await this.transaction(async client => {
      for (const {instanceId, result} of checks) {
        const updated = await client.query('UPDATE participant_templates SET reply_check=$4 WHERE id=$1 AND owner_id=$2 AND execution_target=$3',
          [instanceId, this.store.ownerId, `runner:${id}`, JSON.stringify({result, checkedAt: new Date().toISOString()})]);
        if (!updated.rowCount) throw new DomainError('instance_not_found', 404);
      }
    });
    return {ok: true as const};
  }
  async held(
    client: PoolClient,
    id: string,
    runId: string,
    fence: number,
    lock = true,
  ) {
    const row = (
      await client.query<Row>(
        `SELECT q.*,${issuingSignIn} AS issuing_sign_in,q.lease_expires_at>now() AS valid FROM runs q JOIN rooms r ON r.id=q.room_id WHERE q.id=$1 AND q.runner_id=$2 AND r.owner_id=$3 ${lock ? 'FOR UPDATE OF q' : ''}`,
        [runId, id, this.store.ownerId],
      )
    ).rows[0];
    // now() is fixed when the transaction starts; a request that waited for the row lock must be
    // judged by the time it got the lock, or a lease that ran out while it waited would still count.
    if (row && lock) row.valid = (await client.query<{valid: boolean}>('SELECT lease_expires_at>clock_timestamp() AS valid FROM runs WHERE id=$1', [runId])).rows[0]?.valid === true;
    if (
      !row ||
      row.status !== 'running' ||
      row.fencing_token !== fence ||
      !row.valid
    )
      throw new DomainError('stale_lease', 409);
    return row;
  }
  async control(id: string, input: z.infer<typeof Heartbeat>) {
    if (input.runnerId !== id) throw new DomainError('runner_mismatch', 403);
    if (input.software!==undefined && runnerCompatibility(input.software).status==='unsupported') return this.refuseVersion(id);
    return this.transaction(async (client) => {
      if(input.acceptingWork!==undefined) await admissionLock(client,this.store.ownerId);
      const registered=(await client.query("SELECT features,software FROM runners WHERE id=$1 AND owner_id=$2 AND status='active' FOR UPDATE",[id,this.store.ownerId])).rows[0];
      if(!registered)throw new DomainError('unauthorized',401);
      requireRegisteredSoftware(registered.software);
      if(input.acceptingWork!==undefined && !registered.features.includes('admission-readiness'))throw new DomainError('readiness_negotiation_required');
      await client.query(
        "UPDATE runners SET last_heartbeat=clock_timestamp(),software=CASE WHEN $2::jsonb IS NULL THEN software ELSE $2::jsonb END,accepting_work=coalesce($3,accepting_work) WHERE id=$1 AND status='active'",
        [id, input.software ? JSON.stringify(input.software) : null,input.acceptingWork??null],
      );
      const cancellations: string[] = [];
      // With long-turns (P3, P6): each leased run's deadline, which the owner may extend, and undelivered guidance.
      const deadlines: {runId: string; deadlineAt: string}[] = [], guidance: {id: string; runId: string; text: string}[] = [];
      const leases: {
        runId: string;
        fencingToken: number;
        expiresAt: string;
      }[] = [];
      for (const lease of input.leases) {
        let row: Row;
        try {
          row = await this.held(client, id, lease.runId, lease.fencingToken);
        } catch (error) {
          if (error instanceof DomainError && error.code === 'stale_lease') {
            cancellations.push(lease.runId);
            continue;
          }
          throw error;
        }
        const deadline = (row.deadline_at as Date).getTime();
        const timedOut = Date.now() >= deadline;
        if (timedOut && !row.cancel_requested)
          await client.query(
            "UPDATE runs SET cancel_requested=true,error_code=$2 WHERE id=$1",
            [row.id, deadlineReason(row)],
          );
        if (row.cancel_requested || timedOut)
          cancellations.push(String(row.id));
        // A stopped or timed-out task receives a bounded cancellation grace, not an endless lease.
        const expires = Math.min(Date.now() + 45000, deadline + 15000);
        const updated = (
          await client.query<Row>(
            'UPDATE runs SET lease_expires_at=$2 WHERE id=$1 RETURNING lease_expires_at',
            [row.id, new Date(expires)],
          )
        ).rows[0]!;
        leases.push({
          runId: String(row.id),
          fencingToken: lease.fencingToken,
          expiresAt: iso(updated.lease_expires_at),
        });
        if (hasLongTurns(row)) {
          deadlines.push({runId: String(row.id), deadlineAt: iso(row.deadline_at)});
          if (!row.cancel_requested && !timedOut) for (const g of (await client.query<Row>("SELECT id,text,assistant FROM run_guidance WHERE run_id=$1 AND state='pending' ORDER BY created_at,id LIMIT 16", [row.id])).rows) guidance.push({id: String(g.id), runId: String(row.id), text: markedRow(g, String(g.text))});
        }
      }
      // Older connectors reject unknown fields, so these go only to runs that negotiated long-turns.
      return { cancellations, leases, ...(deadlines.length ? {deadlines, guidance: guidance.slice(0, 32)} : {}) };
    });
  }
  async claim(id: string, requestId: string, recover = false) {
    const claim = await this.store.claim(45, { runnerId: id, requestId, ...(recover ? {recover} : {}) });
    if (!claim) return { work: null, cancellations: [] };
    const row = (
      await this.store.pool.query<Row>('SELECT * FROM runs WHERE id=$1', [
        claim.run.id,
      ])
    ).rows[0]!;
    const allocation=(await this.store.pool.query<Row>('SELECT repository_binding_id FROM execution_allocations WHERE run_id=$1',[claim.run.id])).rows[0];
    const session = (
      await this.store.pool.query<Row>(
        'SELECT * FROM native_sessions WHERE participant_id=$1 AND runner_id=$2 AND owner_id=$3',
        [claim.run.participantId, id, this.store.ownerId],
      )
    ).rows[0];
    return {
      work: RunnerWork.parse({
        ...((row.runner_features as string[]).length ? {features:row.runner_features,task:await this.store.tasks.workContext(String(row.chain_id),String(row.id),row.runner_features as string[])} : {}),
        lease: {
          runId: claim.run.id,
          fencingToken: claim.fence,
          expiresAt: iso(row.lease_expires_at),
        },
        instance: runnerInstance(claim.model),
        capabilities: row.runner_capabilities,
        roomId: claim.run.roomId,
        participantId: claim.run.participantId,
        handle: claim.handle,
        collaborative: claim.collaborative,
        deadlineAt: iso(row.deadline_at),
        ...((row.runner_features as string[]).includes('execution-timing') ? {deadlineReason:deadlineReason(row)} : {}),
        limits: connectorLimits(claim.limits),
        context: claim.context,
        nativeSession: session
          ? {
              ref: { id: session.provider_session_id },
              deliveredUptoSeq: session.delivered_upto_seq,
            }
          : null,
        repositoryBindingId: allocation?.repository_binding_id ?? null,
      }),
      cancellations: row.cancel_requested ? [claim.run.id] : [],
    };
  }
  async consumeApproval(id:string,runId:string,fence:number,approvalId:string | GrantUseInput,payloadHash?:string) {
    return this.store.transaction(async client=>{
      await client.query('SELECT owner_id FROM workspace_governance WHERE owner_id=$1 FOR SHARE',[this.store.ownerId]);
      const hint=(await client.query<Row>('SELECT q.room_id FROM runs q JOIN rooms r ON r.id=q.room_id WHERE q.id=$1 AND r.owner_id=$2',[runId,this.store.ownerId])).rows[0];
      if(!hint)throw new DomainError('stale_lease',409);
      const room = await this.store.room(client,String(hint.room_id),true);
      const row=await this.held(client,id,runId,fence);
      if(row.cancel_requested || !(row.lease_expires_at instanceof Date) || row.lease_expires_at.getTime()<=Date.now() || !(row.deadline_at instanceof Date) || row.deadline_at.getTime()<=Date.now())throw new DomainError('stale_lease',409);
      if (typeof approvalId !== 'string') return this.store.work.useGrant(client, room, row, approvalId);
      if (!payloadHash) throw new DomainError('invalid_approval', 409);
      return this.store.approvals.consume(client,row,approvalId,payloadHash);
    });
  }
  async event(id: string, input: z.infer<typeof EventPost>) {
    const accepted = await this.transaction(async (client) => {
      // Suggestions append a room message. Lock the room before the run, as completion does.
      if (input.event.type === 'turn_result' && input.event.result.suggestion) {
        await client.query(`SELECT r.id FROM rooms r JOIN runs q ON q.room_id=r.id
          WHERE q.id=$1 AND q.runner_id=$2 AND r.owner_id=$3 FOR UPDATE OF r`, [input.runId, id, this.store.ownerId]);
      }
      const row = await this.held(client, id, input.runId, input.fencingToken);
      if (Number(row.runner_event_seq) >= input.sequence) return null;
      if (input.sequence !== Number(row.runner_event_seq) + 1)
        throw new DomainError('event_gap', 409);
      await client.query('UPDATE runs SET runner_event_seq=$2 WHERE id=$1', [
        input.runId,
        input.sequence,
      ]);
      if (row.issuing_sign_in && ['delta', 'work_status', 'activity', 'tool_activity', 'failure_report'].includes(input.event.type)) return null;
      // Raw tool inputs, traces and private reasoning are not stored or broadcast.
      if(input.event.type==='work_status') {
        if(row.cancel_requested || !(row.runner_features as string[]).includes('work-status'))throw new DomainError('work_status_unavailable',409);
        const count=await client.query("SELECT count(*)::int AS n FROM run_events WHERE run_id=$1 AND type='work_status'",[input.runId]);
        // Consume the sequence but stop recording optional telemetry at the cap.
        if(count.rows[0].n>=120)return row;
        const report=WorkReport.parse({state:input.event.state,summary:publicWorkSummary(input.event.summary)});
        await client.query('UPDATE runs SET work_report=$2,work_reported_at=clock_timestamp() WHERE id=$1',[input.runId,JSON.stringify(report)]);
        await client.query("INSERT INTO run_events(run_id,type,payload) VALUES ($1,'work_status',$2)",[input.runId,JSON.stringify(report)]);
      }
      if (input.event.type === 'turn_result') {
        if (!(row.runner_features as string[]).includes('dispatch')) throw new DomainError('feature_not_negotiated', 409);
        if (row.cancel_requested || row.status !== 'running') throw new DomainError('work_turn_closed', 409);
        await this.store.work.recordResult(client, row, input.event.result);
        await client.query("INSERT INTO run_events(run_id,type,payload) VALUES ($1,'turn_result',$2)", [input.runId, JSON.stringify({type: input.event.result.type})]);
      }
      if (input.event.type === 'activity' || input.event.type === 'guidance_delivered') {
        if (!hasLongTurns(row)) throw new DomainError('feature_not_negotiated', 409);
        if (input.event.type === 'activity') {
          const {type: _type, ...update} = input.event; void _type;
          await client.query('UPDATE runs SET activity=$2 WHERE id=$1', [input.runId, JSON.stringify(mergeActivity(row.activity, update))]);
        } else await client.query("UPDATE run_guidance SET state='delivered',delivered_at=now() WHERE run_id=$1 AND id=ANY($2::uuid[]) AND state='pending'", [input.runId, input.event.ids]);
      }
      if (input.event.type === 'failure_report') {
        if (!(row.runner_features as string[]).includes('failure-reports')) throw new DomainError('feature_not_negotiated', 409);
        // Consume the sequence but stop recording at the cap, like work status.
        const count = await client.query("SELECT count(*)::int AS n FROM run_events WHERE run_id=$1 AND type='failure_report'", [input.runId]);
        if (count.rows[0].n >= FAILURE_REPORTS_PER_RUN) return row;
        if (!await keepFailureReport(client, input.runId, input.event.report)) throw new DomainError('invalid_failure_report');
        // The event log keeps the code only; the reason lives on the run.
        await client.query("INSERT INTO run_events(run_id,type,payload) VALUES ($1,'failure_report',$2)", [input.runId, JSON.stringify({code: input.event.report.code})]);
      }
      if (input.event.type === 'tool_activity')
        await client.query(
          'INSERT INTO run_events(run_id,type,payload) VALUES ($1,$2,$3)',
          [input.runId, 'tool_activity', JSON.stringify(input.event)],
        );
      return row;
    });
    if (accepted && input.event.type === 'delta')
      this.streams?.append(
        String(accepted.room_id),
        input.runId,
        input.event.text,
      );
    return this.control(id, {
      runnerId: id,
      leases: [{ runId: input.runId, fencingToken: input.fencingToken }],
    });
  }
  async settle(id:string,runId:string,fence:number) {
    await this.transaction(async c=>{
      const run=(await c.query<Row>('SELECT q.* FROM runs q JOIN rooms r ON r.id=q.room_id WHERE q.id=$1 AND q.runner_id=$2 AND r.owner_id=$3 FOR UPDATE OF q',[runId,id,this.store.ownerId])).rows[0];
      if(!run || run.fencing_token!==fence)throw new DomainError('stale_lease',409);
      if(!(run.runner_features as string[]).some(feature=>feature==='concurrent-execution'||feature==='action-approvals'))throw new DomainError('feature_not_negotiated',409);
      // Late terminal acknowledgement reconciles resources only, never publishes a late result.
      if(run.status==='running' && (run.lease_expires_at as Date).getTime()>Date.now())throw new DomainError('run_still_active',409);
      const released=await c.query("UPDATE execution_allocations SET released_at=now(),resolution='connector_quiescent_acknowledgement' WHERE run_id=$1 AND released_at IS NULL RETURNING id",[runId]);
      if(released.rowCount)await c.query("INSERT INTO run_events(run_id,type,payload) VALUES ($1,'execution_reconciled','{}')",[runId]);
    });
    return {ok:true as const};
  }
  async complete(id: string, input: z.infer<typeof CompletePost>) {
    const row = (
      await this.store.pool.query<Row>(
        `SELECT q.*,${issuingSignIn} AS issuing_sign_in FROM runs q JOIN rooms r ON r.id=q.room_id WHERE q.id=$1 AND q.runner_id=$2 AND r.owner_id=$3`,
        [input.runId, id, this.store.ownerId],
      )
    ).rows[0];
    if (!row) throw new DomainError('run_not_found', 404);
    if (row.issuing_sign_in) {
      input = {...input, text: 'See the sign-in card for the result.', replyRequests: [], attachmentIds: []};
      delete input.failure;
      delete input.handoffs;
      delete input.decisions;
    }
    if (input.failure && !(row.runner_features as string[]).includes('failure-reports')) throw new DomainError('feature_not_negotiated', 409);
    const claim = await this.store.claimed(this.store.pool, row);
    claim.fence = input.fencingToken;
    const usage = input.usage
      ? {
          inputTokens: input.usage.inputTokens ?? null,
          outputTokens: input.usage.outputTokens ?? null,
          costUsd: input.usage.costUsd ?? null,
        }
      : undefined;
    let status = input.status;
    let code = input.errorCode;
    if (
      status === 'succeeded' &&
      (input.usage?.inputTokens ?? 0) > claim.limits.maxInputTokens
    ) {
      status = 'failed';
      code = 'input_limit_exceeded';
    }
    if (
      status === 'succeeded' &&
      (input.usage?.outputTokens ?? 0) > claim.limits.maxOutputTokens
    ) {
      status = 'failed';
      code = 'output_limit_exceeded';
    }
    await this.store.finish(
      claim,
      {
        status,
        text: input.text,
        replyRequests: input.replyRequests,
        ...(code ? { errorCode: code } : {}),
        ...(usage ? { usage } : {}),
      },
      { runnerId: id, completion: input, hash: digest(JSON.stringify(input)) },
    );
    this.streams?.finish(input.runId);
    return { ok: true as const };
  }
}
