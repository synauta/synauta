// SPDX-License-Identifier: AGPL-3.0-only
import { pauseStep, finishStepWait } from './step-clock.js';
import { closeAdvice, correctAdvice } from './advisor-history.js';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { PoolClient } from 'pg';
import {byRule, fingerprint, programOptions, refusal} from './step-rules.js';
import {addException, authorizationOf, authorized} from './authorization.js';
import { authorizationValue, ProjectCommand, type StepScope, stepRows, type StepFacts, type StepApprovalOptionInput, approvalDisplay, StepApprovalDecision, StepApprovalRequest, StepApprovalState, StepApprovalView, StepApprovalWait, type StepApproval } from '@synauta/contracts';
import { DomainError } from './errors.js';
import type { RunnerStore } from './runner-store.js';
import { ownerOnly, visibleRooms } from './assistant.js';
import { withoutStep } from './assistant-policy.js';
import { allows, closeSteps, lapseSteps, STEP_OVER } from './step-records.js';

type Row = Record<string, unknown>;
const iso = (v: unknown) => v instanceof Date ? v.toISOString() : String(v);
const columns = `s.*,r.title AS room_title,r.briefing_language,r.repository_binding_id,r.authorization_level,r.authorization_rows,b.name AS repository_name,p.display_name AS agent_name,i.id AS item_id,i.title AS item_title,work_code(s.room_id,i.ref) AS item_code`;
const joins = `step_approvals s JOIN rooms r ON r.id=s.room_id JOIN room_participants p ON p.id=s.participant_id LEFT JOIN repository_bindings b ON b.id=r.repository_binding_id
  LEFT JOIN LATERAL (SELECT w.work_item_id AS id,wi.title,wi.ref FROM runs q JOIN task_attempts a ON a.chain_id=q.chain_id JOIN work_turns w ON w.task_id=a.task_id JOIN work_items wi ON wi.id=w.work_item_id WHERE q.id=s.run_id LIMIT 1) i ON true`;
/** Why a request can no longer be answered, for the owner who tried. */
const CLOSED: Record<string, string> = {
  selected: 'This request was already answered. Your choice was not used.',
  lapsed: 'The agent stopped waiting before you answered, so the step was not done and nothing was allowed. If it still needs the step, it can ask you again.',
  expired: 'The time to answer ended, so the step was not done and nothing was allowed. If it still needs the step, it can ask you again.',
  cancelled: 'The turn was stopped before you answered, so the step was not done and nothing was allowed.',
};
// Store the request facts on the first option in the existing private JSON. Only the
// program's original fields are option data on the wire.
type Stored = StepApprovalOptionInput & {facts?:StepFacts; fingerprint?:string};
/**
 * The wider answers for this step: only an exact repository command that the connector placed in the item's copy of the
 * room's repository. Never a step that spends, publishes, sends, deletes or changes permissions: those are other kinds.
 */
function scopes(row: Row): StepScope[] {
  const options = row.options as Stored[], facts = options[0]?.facts, proof = facts?.proof;
  // An allowance counts only while the room's own work row is automatic: otherwise it would not stop a single question.
  if (facts?.kind !== 'command' || proof?.rule !== 'command' || !ProjectCommand.safeParse(facts.target).success || rowValue(row) !== 'automatic' ||
      proof.binding !== row.repository_binding_id || options.filter(o => o.kind === 'allow_once').length !== 1) return [];
  return proof.item === row.item_id ? ['item', 'room'] : ['room'];
}
const rowValue = (row: Row) => {
  const key = stepRows[(row.options as Stored[])[0]?.facts?.kind ?? 'unknown'];
  return key ? authorizationValue(authorizationOf(row), key) : null;
};
function view(row: Row): StepApproval {
  const options = row.options as Stored[], facts = options[0]?.facts;
  // The program's own always-allow is not offered: Synauta could neither list nor withdraw it.
  return StepApprovalView.parse({id: row.id, roomId: row.room_id, roomTitle: row.room_title, language: row.briefing_language ?? 'en', runId: row.run_id, participantId: row.participant_id,
    agentName: row.agent_name, title: row.title, detail: row.detail, options: programOptions(options).filter(o => o.kind !== 'allow_always'),
    repository: row.repository_name ?? null, allow: scopes(row), rowValue: rowValue(row),
    ...facts ? {facts,row:stepRows[facts.kind]} : {}, status: row.status, optionId: row.option_id ?? null,
    createdAt: iso(row.created_at), expiresAt: iso(row.expires_at), programExpiresAt: row.program_expires_at ? iso(row.program_expires_at) : null, decidedAt: row.decided_at ? iso(row.decided_at) : null,
    itemId: row.item_id ?? null, itemTitle: row.item_title ?? null, itemCode: row.item_code ?? null});
}
/**
 * Agent step approvals answered in Synauta. The connector chose to ask here (it
 * negotiated `step-approvals`); the agent's own options are relayed unchanged, and
 * a request that nobody answers ends as `lapsed`, `expired` or `cancelled` and can never be allowed afterwards.
 */
export class StepApprovals {
  constructor(readonly runners: RunnerStore) {}
  private get ownerId() { return this.runners.store.ownerId; }
  /** Closes requests that nobody can answer any more. Locks only rooms that have one. */
  private async settle(where = 'true', params: unknown[] = []) {
    const rooms = (await this.runners.store.pool.query<{room_id: string}>(`SELECT DISTINCT s.room_id FROM step_approvals s JOIN runs q ON q.id=s.run_id WHERE s.owner_id=$1 AND ${STEP_OVER} AND ${where}`, [this.ownerId, ...params])).rows;
    for (const {room_id: id} of rooms) await this.runners.transaction(async c => { await this.runners.store.room(c, id, true); await closeSteps(this.runners.store, c, id); });
  }
  /** Locks in the order every writer uses: the room, then the run, then its requests. */
  private async lockRoom(c: PoolClient, runId: string) {
    const row = (await c.query<{room_id: string}>('SELECT q.room_id FROM runs q JOIN rooms r ON r.id=q.room_id WHERE q.id=$1 AND r.owner_id=$2', [runId, this.ownerId])).rows[0];
    if (!row) throw new DomainError('stale_lease', 409);
    await this.runners.store.room(c, row.room_id, true);
    return row.room_id;
  }
  async request(runnerId: string, runId: string, input: z.infer<typeof StepApprovalRequest>) {
    const row = await this.runners.transaction(async c => {
      const roomId = await this.lockRoom(c, runId);
      const run = await this.runners.held(c, runnerId, runId, input.fencingToken);
      if (!(run.runner_features as string[]).includes('step-approvals')) throw new DomainError('feature_not_negotiated', 409);
      if (run.cancel_requested) throw new DomainError('stale_lease', 409);
      if ((input.facts || input.use) && !(run.runner_features as string[]).includes('step-rules')) throw new DomainError('feature_not_negotiated',409);
      const prior = (await c.query<Row>('SELECT id,options FROM step_approvals WHERE run_id=$1 AND request_key=$2', [runId, input.requestKey])).rows[0];
      const first = (prior?.options as Stored[] | undefined)?.[0];
      if (first?.fingerprint && first.fingerprint!==fingerprint(input,runId)) throw new DomainError('step_request_changed',409);
      if (prior) return prior;
      const options: Stored[] = [...input.options];
      if (input.facts) {
        const decision = await byRule(c,await this.runners.store.room(c,roomId),run,input,input.facts);
        if (decision) return {decision};
        options[0] = {...options[0]!,facts:input.facts,fingerprint:fingerprint(input,runId)};
      }
      // One open request per run. A new question means the connector stopped waiting
      // on the earlier one, so nobody answered it: it is closed instead of blocking
      // every later step in this run.
      await lapseSteps(this.runners.store, c, 's.run_id=$1', [runId]);
      const display = approvalDisplay(input.title, input.detail);
      const timing = await pauseStep(c, runId, input.requestedAt);
      return (await c.query<Row>(`INSERT INTO step_approvals(owner_id,room_id,run_id,participant_id,runner_id,fencing_token,request_key,title,detail,options,expires_at,created_at,program_expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`, [this.ownerId, run.room_id, runId, run.participant_id, runnerId, input.fencingToken, input.requestKey,
        display.title.slice(0,300), display.detail.slice(0,4000), JSON.stringify(options), timing.cutoff, timing.start, timing.program])).rows[0]!;
    });
    if (row.decision) return StepApprovalState.parse(row.decision);
    return this.state(runnerId, runId, String(row.id), input.fencingToken);
  }
  /**
   * The connector says that the agent's program no longer waits for this step. An Allow that came too late to be used is
   * withdrawn, so the room never shows a step as allowed that could not happen. A refusal stays one.
   */
  async lapse(runnerId: string, runId: string, id: string, fence: number) {
    await this.runners.transaction(async c => {
      await this.lockRoom(c, runId);
      const run = await this.runners.held(c, runnerId, runId, fence);
      if (run.cancel_requested) return;
      await lapseSteps(this.runners.store, c, 's.id=$1 AND s.run_id=$2', [id, runId]);
      const row = (await c.query<Row>(`SELECT s.*,p.display_name FROM step_approvals s JOIN room_participants p ON p.id=s.participant_id WHERE s.id=$1 AND s.run_id=$2 FOR UPDATE OF s`, [id, runId])).rows[0];
      if (!row || !allows(row)) return;
      const option = (row.options as {optionId: string; name: string}[]).find(item => item.optionId === row.option_id)!;
      await c.query("UPDATE step_approvals SET status='lapsed',option_id=NULL,decided_at=clock_timestamp() WHERE id=$1", [id]);
      await correctAdvice(c, id, `"${option.name}" was not used: it came after the agent stopped waiting, so the step was not done.`);
      await this.runners.store.append(c, String(row.room_id), 'system', 'Approval', `Your answer "${option.name}" to ${String(row.display_name)} came after the agent stopped waiting: ${String(row.title).slice(0, 200)}. It was not used, so the step was not done.`, {runId});
    });
    return this.state(runnerId, runId, id, fence);
  }
  /** The connector's poll. A stale lease answers cancelled so the agent never waits on a dead run. */
  async state(runnerId: string, runId: string, id: string, fence: number) {
    await this.settle('s.id=$2', [id]);
    const row = (await this.runners.store.pool.query<Row>('SELECT s.*,q.deadline_at,q.runner_features FROM step_approvals s JOIN runs q ON q.id=s.run_id WHERE s.id=$1 AND s.run_id=$2 AND s.runner_id=$3 AND s.owner_id=$4', [id, runId, runnerId, this.ownerId])).rows[0];
    if (!row) throw new DomainError('step_approval_not_found', 404);
    if (Number(row.fencing_token) !== fence) return StepApprovalState.parse({id, status: 'cancelled', optionId: null});
    const first = (row.options as Stored[])[0];
    if (first?.facts && allows(row)) {
      const kind = first.facts.kind;
      const denial = await this.runners.transaction(async c=>{
        const roomId = await this.lockRoom(c,runId);
        const run = await this.runners.held(c,runnerId,runId,fence);
        const key = stepRows[kind];
        if (run.cancel_requested || !(await c.query(`SELECT 1 FROM step_approvals
          WHERE id=$1 AND status='selected' AND expires_at>clock_timestamp() FOR UPDATE`,[id])).rowCount) return 'This step is no longer available.';
        if (key && await authorized(c,await this.runners.store.room(c,roomId),key)==='never') {
          await c.query("UPDATE step_approvals SET status='cancelled',option_id=NULL WHERE id=$1",[id]);
          return refusal(key);
        }
        return null;
      });
      if (denial) return StepApprovalState.parse({id,status:'cancelled',optionId:null,refusal:denial});
    }
    const timing = (row.runner_features as string[]).includes('step-clock')
      ? {deadlineAt: iso(row.deadline_at), expiresAt: iso(row.expires_at)} : {};
    return StepApprovalState.parse({...timing, id, status: row.status, optionId: row.option_id ?? null});
  }
  async pending(roomId?: string) {
    await this.settle(roomId ? 's.room_id=$2' : 'true', roomId ? [roomId] : []);
    const rows = (await this.runners.store.pool.query<Row>(`SELECT ${columns} FROM ${joins} WHERE s.owner_id=$1 AND s.status='pending' AND s.expires_at>clock_timestamp()${roomId ? ' AND s.room_id=$2' : ''} ORDER BY s.created_at`, roomId ? [this.ownerId, roomId] : [this.ownerId])).rows;
    return rows.map(view);
  }
  async decide(id: string, optionId: string, scope?: StepScope) {
    const decided = await this.runners.transaction(async c => {
      const found = (await c.query<{run_id: string}>('SELECT run_id FROM step_approvals WHERE id=$1 AND owner_id=$2', [id, this.ownerId])).rows[0];
      if (!found) throw new DomainError('step_approval_not_found', 404);
      // The run stays as it is until the answer is stored, so a turn that ends now ends before the answer or after it.
      const roomId = await this.lockRoom(c, found.run_id);
      await c.query('SELECT id FROM runs WHERE id=$1 FOR UPDATE', [found.run_id]);
      await closeSteps(this.runners.store, c, roomId);
      const row = (await c.query<Row>(`SELECT ${columns} FROM ${joins} WHERE s.id=$1 AND s.owner_id=$2 FOR UPDATE OF s`, [id, this.ownerId])).rows[0]!;
      if (row.status !== 'pending') return String(row.status);
      const chosen = (row.options as Stored[]).find(option => option.optionId === optionId);
      if (!chosen || chosen.kind === 'allow_always') throw new DomainError('step_approval_option_unknown', 400);
      if (scope && (chosen.kind !== 'allow_once' || !scopes(row).includes(scope))) throw new DomainError('step_scope_not_offered', 409,
        {message: 'Only an exact repository command can be allowed for more than this once. Spending, publishing, sending, deleting and changing permissions always ask.'});
      if (scope) ownerOnly('change what a room allows');
      const updated = (await c.query<Row>(`WITH instant AS (SELECT clock_timestamp() AS t)
        UPDATE step_approvals s SET status='selected',option_id=$2,decided_at=t FROM runs q,instant
        WHERE s.id=$1 AND q.id=s.run_id AND s.expires_at>t AND q.lease_expires_at>t RETURNING s.decided_at`, [id, optionId])).rows[0];
      if (!updated) {
        await closeSteps(this.runners.store, c, roomId);
        return 'lapsed';
      }
      await finishStepWait(c, id);
      const option = (row.options as {optionId: string; name: string}[]).find(item => item.optionId === optionId)!;
      await closeAdvice(c, id, option.name);
      const facts = (row.options as Stored[])[0]!.facts!;
      if (scope) await addException(c, await this.runners.store.room(c, roomId), {row: 'own_work', binding: facts.proof!.binding, target: facts.target, ...scope === 'item' ? {itemId: facts.proof!.item} : {}});
      const answer = scope ? `Allow ${facts.target} ${scope === 'item' ? `for ${String(row.item_code ?? 'this work item')} until it ends` : 'in this room'}` : option.name;
      // The room keeps a plain record of who decided what; the step's details stay private.
      await this.runners.store.append(c, String(row.room_id), 'system', 'Approval', `${String(row.agent_name)} asked: ${String(row.title).slice(0, 200)}. You answered: ${answer}.`, {runId: String(row.run_id)});
      return view({...row, status: 'selected', option_id: optionId, decided_at: updated.decided_at});
    });
    // Outside the transaction, so that what was closed stays closed.
    if (typeof decided === 'string') throw new DomainError('step_approval_closed', 409, {message: CLOSED[decided] ?? CLOSED.lapsed!});
    return decided;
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
    async c => {const p = c.req.valid('param'), input = StepApprovalWait.parse(await c.req.json()); return c.json(await approvals[input.lapsed ? 'lapse' : 'state'](await approvals.runners.authenticate(c.req.raw), p.id, p.approval, input.fencingToken), 200);});
  app.openapi(createRoute({method: 'get', path: '/v1/step-approvals', security: owner, responses: {...errors, 200: json(z.array(StepApprovalView))}}), async c => {
    const rooms = visibleRooms(), waiting = await approvals.pending();
    return c.json(rooms ? waiting.filter(s => rooms.includes(s.roomId)).map(withoutStep) : waiting, 200);
  });
  app.openapi(createRoute({method: 'post', path: '/v1/step-approvals/{id}/decide', security: owner, request: {params: IdParam, body: body(StepApprovalDecision)}, responses: {...errors, 200: json(StepApprovalView)}}),
    async c => { const input = StepApprovalDecision.parse(await c.req.json()); return c.json(await approvals.decide(c.req.valid('param').id, input.optionId, input.scope), 200); });
}
