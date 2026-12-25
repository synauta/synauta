// SPDX-License-Identifier: AGPL-3.0-only
import { closeAdvice } from './advisor-history.js';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { PoolClient } from 'pg';
import { StepApprovalDecision, StepApprovalRequest, StepApprovalState, StepApprovalView, StepApprovalWait, type StepApproval } from '@synauta/contracts';
import { DomainError } from './errors.js';
import type { RunnerStore } from './runner-store.js';
import { visibleRooms } from './assistant.js';
import { withoutStep } from './assistant-policy.js';

type Row = Record<string, unknown>;
const iso = (v: unknown) => v instanceof Date ? v.toISOString() : String(v);
const columns = `s.*,r.title AS room_title,p.display_name AS agent_name`;
const joins = `step_approvals s JOIN rooms r ON r.id=s.room_id JOIN room_participants p ON p.id=s.participant_id`;
function view(row: Row): StepApproval {
  return StepApprovalView.parse({id: row.id, roomId: row.room_id, roomTitle: row.room_title, runId: row.run_id, participantId: row.participant_id,
    agentName: row.agent_name, title: row.title, detail: row.detail, options: row.options, status: row.status, optionId: row.option_id ?? null,
    createdAt: iso(row.created_at), expiresAt: iso(row.expires_at), decidedAt: row.decided_at ? iso(row.decided_at) : null});
}
/**
 * Agent step approvals answered in Synauta. The connector chose to ask here (it
 * negotiated `step-approvals`); the agent's own options are relayed unchanged, and
 * a request ends with its run: a finished, cancelled or expired run cancels it.
 */
export class StepApprovals {
  constructor(readonly runners: RunnerStore) {}
  private get ownerId() { return this.runners.store.ownerId; }
  /** Close requests whose run ended or whose time ran out. */
  private async settle(c: Pick<PoolClient, 'query'>, where: string, params: unknown[]) {
    await c.query(`UPDATE step_approvals s SET status=CASE WHEN q.status='running' AND q.cancel_requested=false THEN 'expired' ELSE 'cancelled' END,decided_at=clock_timestamp()
      FROM runs q WHERE q.id=s.run_id AND s.owner_id=$1 AND s.status='pending' AND (s.expires_at<=clock_timestamp() OR q.status<>'running' OR q.cancel_requested OR q.fencing_token<>s.fencing_token) AND ${where}`, [this.ownerId, ...params]);
  }
  async request(runnerId: string, runId: string, input: z.infer<typeof StepApprovalRequest>) {
    const row = await this.runners.transaction(async c => {
      const run = await this.runners.held(c, runnerId, runId, input.fencingToken);
      if (!(run.runner_features as string[]).includes('step-approvals')) throw new DomainError('feature_not_negotiated', 409);
      if (run.cancel_requested) throw new DomainError('stale_lease', 409);
      const prior = (await c.query<Row>('SELECT id FROM step_approvals WHERE run_id=$1 AND request_key=$2', [runId, input.requestKey])).rows[0];
      if (prior) return prior;
      // One open request per run. A new question means the connector stopped waiting
      // on the earlier one (it declined that step), so the earlier one is closed
      // instead of blocking every later step in this run.
      await c.query("UPDATE step_approvals SET status='cancelled',decided_at=clock_timestamp() WHERE run_id=$1 AND status='pending'", [runId]);
      return (await c.query<Row>(`INSERT INTO step_approvals(owner_id,room_id,run_id,participant_id,runner_id,fencing_token,request_key,title,detail,options,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`, [this.ownerId, run.room_id, runId, run.participant_id, runnerId, input.fencingToken, input.requestKey,
        input.title, input.detail, JSON.stringify(input.options), run.deadline_at])).rows[0]!;
    });
    return this.state(runnerId, runId, String(row.id), input.fencingToken);
  }
  /** The connector's poll. A stale lease answers cancelled so the agent never waits on a dead run. */
  async state(runnerId: string, runId: string, id: string, fence: number) {
    await this.settle(this.runners.store.pool, 's.id=$2', [id]);
    const row = (await this.runners.store.pool.query<Row>('SELECT s.* FROM step_approvals s WHERE s.id=$1 AND s.run_id=$2 AND s.runner_id=$3 AND s.owner_id=$4', [id, runId, runnerId, this.ownerId])).rows[0];
    if (!row) throw new DomainError('step_approval_not_found', 404);
    if (Number(row.fencing_token) !== fence) return StepApprovalState.parse({id, status: 'cancelled', optionId: null});
    return StepApprovalState.parse({id, status: row.status, optionId: row.option_id ?? null});
  }
  async pending(roomId?: string) {
    await this.settle(this.runners.store.pool, roomId ? 's.room_id=$2' : 'true', roomId ? [roomId] : []);
    const rows = (await this.runners.store.pool.query<Row>(`SELECT ${columns} FROM ${joins} WHERE s.owner_id=$1 AND s.status='pending'${roomId ? ' AND s.room_id=$2' : ''} ORDER BY s.created_at`, roomId ? [this.ownerId, roomId] : [this.ownerId])).rows;
    return rows.map(view);
  }
  async decide(id: string, optionId: string) {
    return this.runners.transaction(async c => {
      await this.settle(c, 's.id=$2', [id]);
      const row = (await c.query<Row>(`SELECT ${columns} FROM ${joins} WHERE s.id=$1 AND s.owner_id=$2 FOR UPDATE OF s`, [id, this.ownerId])).rows[0];
      if (!row) throw new DomainError('step_approval_not_found', 404);
      if (row.status !== 'pending') throw new DomainError('step_approval_closed', 409);
      if (!(row.options as {optionId: string}[]).some(option => option.optionId === optionId)) throw new DomainError('step_approval_option_unknown', 400);
      const updated = (await c.query<Row>("UPDATE step_approvals SET status='selected',option_id=$2,decided_at=clock_timestamp() WHERE id=$1 RETURNING decided_at", [id, optionId])).rows[0]!;
      const option = (row.options as {optionId: string; name: string}[]).find(item => item.optionId === optionId)!;
      await closeAdvice(c, id, option.name);
      // The room keeps a plain record of who decided what; the step's details stay private.
      await this.runners.store.append(c, String(row.room_id), 'system', 'Approval', `${String(row.agent_name)} asked: ${String(row.title).slice(0, 200)}. You answered: ${option.name}.`, {runId: String(row.run_id)});
      return view({...row, status: 'selected', option_id: optionId, decided_at: updated.decided_at});
    });
  }
}

const IdParam = z.object({id: z.uuid()});
const RunApprovalParam = z.object({id: z.uuid(), approval: z.uuid()});
const json = (schema: z.ZodType) => ({description: 'OK', content: {'application/json': {schema}}});
const body = (schema: z.ZodType) => ({required: true as const, content: {'application/json': {schema}}});
const error = {description: 'Error', content: {'application/json': {schema: z.object({error: z.string()})}}};
const errors = {400: error, 401: error, 403: error, 404: error, 409: error};
export function registerStepApprovals(app: OpenAPIHono, approvals: StepApprovals) {
  const machine = [{runnerBearer: []}], owner = [{ownerBearer: []}, {browserSession: []}];
  app.openapi(createRoute({method: 'post', path: '/v1/runs/{id}/step-approvals', security: machine, request: {params: IdParam, body: body(StepApprovalRequest)}, responses: {...errors, 200: json(StepApprovalState)}}),
    async c => c.json(await approvals.request(await approvals.runners.authenticate(c.req.raw), c.req.valid('param').id, StepApprovalRequest.parse(await c.req.json())), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/runs/{id}/step-approvals/{approval}', security: machine, request: {params: RunApprovalParam, body: body(StepApprovalWait)}, responses: {...errors, 200: json(StepApprovalState)}}),
    async c => {const p = c.req.valid('param'); return c.json(await approvals.state(await approvals.runners.authenticate(c.req.raw), p.id, p.approval, StepApprovalWait.parse(await c.req.json()).fencingToken), 200);});
  app.openapi(createRoute({method: 'get', path: '/v1/step-approvals', security: owner, responses: {...errors, 200: json(z.array(StepApprovalView))}}), async c => {
    const rooms = visibleRooms(), waiting = await approvals.pending();
    return c.json(rooms ? waiting.filter(s => rooms.includes(s.roomId)).map(withoutStep) : waiting, 200);
  });
  app.openapi(createRoute({method: 'post', path: '/v1/step-approvals/{id}/decide', security: owner, request: {params: IdParam, body: body(StepApprovalDecision)}, responses: {...errors, 200: json(StepApprovalView)}}),
    async c => c.json(await approvals.decide(c.req.valid('param').id, StepApprovalDecision.parse(await c.req.json()).optionId), 200));
}
