// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import {requireRegisteredSoftware} from './runner-policy.js';
import { isSupportedAdapter, supportedSql } from './integrations.js';
import { CouncilStore } from './council-store.js';
import { ApprovalStore } from './approval-store.js';
import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { CODE_RULE, CodeView, parseCode, ROOM_RULES_MAX_LENGTH, StandingGrants, GRANT_LABELS, type GrantSettings, checkNameKey, publicText, DELEGATION_LABELS, RoomDelegation, MessageView, ModelView, ParticipantView, RoomLimits, RoomView, RunView, RunDetail } from '@synauta/contracts';
import { activityView } from './turns.js';
import { TemplateStore } from './template-store.js';
import type { RoomTemplateId, Limits, LimitsInput, Message, Model, Room, RoomParticipant, Run, Chain, PausedChain, Mode, RoomUpdate, SeatUpdate, ReplyRequest, Completion } from '@synauta/contracts';
import { attachmentView, hydrateAttachments } from './attachments.js';
import { buildContext, markRetriedAttemptNotices } from './context.js';
import type { FixedContext, PreparedContext } from './context.js';
import { DomainError } from './errors.js';
import { checkRoomCreation, roomChoices, assistant, actorOf, markedRow, stamp, visibleRooms, who } from './assistant.js';
import { routeHuman } from './routing.js';
import { ChainState } from './chains.js';
import { storedFailureReport, keepFailureReport, endSentence } from './failure-reports.js';
import { closeSteps } from './step-records.js';
import { chainExecutionSeconds, meteredCostSql, overCostLimit, tighterLimits, deadlineReason, terminalExplanation, runTiming, expiredReason } from './execution.js';
import { TaskStore } from './task-store.js';
import { WorkStore } from './work-store.js';
import {AdmissionStore, admissionLock} from './admission.js';
import {FairAdmissionStore,METERED_COST_HOLD,agentOnItemSql,same,targetOnlineSql} from './fair-admission.js';
import {cachedHandoff} from './contitext.js';

/** G6: how long a queued reply waits for an offline agent before it is skipped. */
export const OFFLINE_SKIP_MINUTES = 10;
import type { ChainStateData } from './chains.js';
import type { z } from '@hono/zod-openapi';

type Row = Record<string, unknown>;
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : String(value);
export const modelView = (r: Row): Model => ModelView.parse({id: r.id, name: r.name, kind: r.kind, adapter: r.adapter, executionTarget: r.execution_target, available: r.available ?? true, retired: r.adapter == null ? false : !isSupportedAdapter(r.adapter), providerRef: r.provider_ref, model: r.model, enabled: r.enabled, imageInput: r.image_input ?? false, fileInput: r.file_input ?? false, browser: r.browser ?? null, replyCheck: r.reply_check ?? null, billing: r.billing ?? 'unknown', estimatedHourlyUsd: r.estimated_hourly_usd == null ? null : Number(r.estimated_hourly_usd), estimatedRunCostUsd: r.estimated_run_cost_usd == null ? null : Number(r.estimated_run_cost_usd)});
const codeTaken = (error: unknown): never => { throw (error as {constraint?: string}).constraint === 'room_codes_owner_id_code_pk' ? new DomainError('room_code_taken', 409) : error; };
const roomView = (r: Row): Room => RoomView.parse({code: r.code ?? '', recordMilestones: r.record_milestones ?? null, parallelItems: r.parallel_items ?? undefined, standingGrants: r.standing_grants ?? [], checksNotRequired: r.checks_not_required ?? [], delegation: r.delegation ?? {}, id: r.id, title: r.title, repositoryBindingId: r.repository_binding_id ?? null, contitextProject: r.contitext_project ?? null, rules: r.rules ?? '', rulesTemplate: r.rules_template ?? null, rulesTemplateVersion: r.rules_template_version ?? undefined, briefingLanguage: r.briefing_language ?? 'en', decideAfterMinutes: r.decide_after_minutes === undefined ? 240 : r.decide_after_minutes, status: r.status, paused: r.paused, pinned: r.pinned ?? false, mode: r.mode, limits: r.limits, createdAt: iso(r.created_at), ...(r.last_activity_at ? {lastActivityAt: iso(r.last_activity_at)} : {})});
const participantView = (r: Row): RoomParticipant => ParticipantView.parse({id: r.id, roomId: r.room_id, modelId: r.template_id, handle: r.handle, displayName: r.display_name, position: r.position, enabled: r.enabled, available: r.available ?? true, retired: r.retired ?? false});
export const messageView = (r: Row): Message => MessageView.parse({...actorOf(r), ...r.owner_destination ? {destination: r.owner_destination} : {}, ...r.task_id ? {taskId:r.task_id,taskTitle:r.task_title} : {},id: r.id, roomId: r.room_id, seq: r.seq, authorKind: r.author_kind, author: r.author, body: r.body, replyTo: r.reply_to, runId: r.run_id, late: r.late, createdAt: iso(r.created_at)});
/** A message as agents receive it: what an assistant wrote says so in its text. */
const delivered = (r: Row) => messageView({...r, body: markedRow(r, String(r.body))});
export const runView = (r: Row): Run => RunView.parse({...runTiming(r),id: r.id, roomId: r.room_id, participantId: r.participant_id, triggerMessageId: r.trigger_message_id, chainId: r.chain_id, parentRunId: r.parent_run_id, status: r.status, contextFromSeq: r.context_from_seq, contextUptoSeq: r.context_upto_seq, usage: r.usage, metering: r.metering, errorCode: r.error_code, resultMessageId: r.result_message_id, createdAt: iso(r.created_at), startedAt: r.started_at ? iso(r.started_at) : null, finishedAt: r.finished_at ? iso(r.finished_at) : null, cancelRequested: r.cancel_requested, reservedCostUsd: r.reserved_cost_usd == null ? null : Number(r.reserved_cost_usd), failureReport: r.status === 'succeeded' ? null : storedFailureReport(r)});
export interface ClaimedRun { run: Run; fence: number; limits: Limits; model: Model; handle: string; context: PreparedContext; collaborative: boolean }
export interface RunOutcome { status: 'succeeded' | 'failed' | 'cancelled' | 'interrupted'; text?: string; errorCode?: string; replyRequests?: z.infer<typeof ReplyRequest>[]; usage?: {inputTokens: number | null; outputTokens: number | null; costUsd: number | null} }

export async function ensureOwner(pool: Pool): Promise<string> {
  const result = await pool.query<{id: string}>("INSERT INTO owners(display_name, auth_identity) VALUES ('Owner', 'bootstrap:owner') ON CONFLICT(auth_identity) DO UPDATE SET auth_identity=EXCLUDED.auth_identity RETURNING id");
  return result.rows[0]!.id;
}
/** What a pause means and where its limit is set, for the room notice. */
const PAUSE_HINT: Record<string, (limits: Limits) => string> = {
  followup_limit: limits => `The agents have asked each other for ${limits.maxFollowups} replies in this chain, the room's limit (Agent follow-ups in the room's limits).`,
  followup_time_limit: limits => `This chain started more than ${limits.maxChainMinutes} minutes ago, the room's time limit for agent follow-ups (Follow-up window in the room's limits).`,
  cost_limit: limits => `The metered agents' cost in this chain would pass $${limits.maxChainCostUsd}, the room's cost limit.`,
  cost_overrun: limits => `The metered agents' cost in this chain passed $${limits.maxChainCostUsd}, the room's cost limit.`,
  invocation_limit: limits => `This chain reached ${limits.maxInvocations} replies, the room's limit (Total reply requests).`,
};
export class RoomStore {
  readonly templates = new TemplateStore(this);
  readonly approvals = new ApprovalStore(this);
  readonly tasks = new TaskStore(this);
  readonly work = new WorkStore(this);
  readonly admission = new AdmissionStore(this);
  readonly fairAdmission = new FairAdmissionStore(this);
  private readonly lockedRooms = new WeakMap<PoolClient, Set<string>>();
  /** False when this deployment has no Contitext integration: new rooms then get no default project. */
  contitextDefaults = true;
  prefetchHandoff?: (project: string, fresh: boolean) => Promise<void> | undefined;
  refreshProject(room: Row, fresh = false) {
    if (typeof room.contitext_project === 'string' && room.contitext_project.includes('/'))
      return this.prefetchHandoff?.(room.contitext_project, fresh);
  }
  resolveLegacyProjects?: () => Promise<void>;
  constructor(readonly pool: Pool, readonly ownerId: string) {}
  async transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try { await client.query('BEGIN'); this.lockedRooms.set(client,new Set()); const result = await fn(client); for (const id of this.lockedRooms.get(client) ?? []) await this.tasks.reconcile(client,id); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { this.lockedRooms.delete(client); client.release(); }
  }
  async room(client: Pool | PoolClient, id: string, lock = false): Promise<Row> {
    const result = await client.query<Row>(`SELECT * FROM rooms WHERE id=$1 AND owner_id=$2${lock ? ' FOR UPDATE' : ''}`, [id, this.ownerId]);
    if (!result.rows[0]) throw new DomainError('room_not_found', 404);
    if (lock) this.lockedRooms.get(client as PoolClient)?.add(id);
    return result.rows[0];
  }
  private async event(client: PoolClient, runId: string, type: string, payload: object = {}) {
    await client.query<{id: string}>('INSERT INTO run_events(run_id,type,payload) VALUES ($1,$2,$3) RETURNING id', [runId, type, JSON.stringify(payload)]);
  }
  /** The assistants that wrote text of this work item or plan, or of the plan the item belongs to. */
  async assistantText(client: Pick<PoolClient, 'query'>, about: Message['destination']) {
    if (about?.kind !== 'plan' && about?.kind !== 'item') return null;
    return (await client.query<{names: string | null}>(`WITH plan AS (SELECT p.id,p.assistant FROM work_plans p WHERE CASE WHEN $2 THEN p.id=$1 ELSE p.id IN (SELECT plan_id FROM work_plan_items WHERE work_item_id=$1)
        OR p."references"->'planningItemIds' ? $1::text OR p.id::text=(SELECT "references"->'lead'->>'planId' FROM work_items WHERE id=$1) END)
      SELECT string_agg(DISTINCT name,', ') AS names FROM (SELECT "references"->>'by' AS name FROM work_items WHERE id=$1 UNION ALL SELECT assistant->>'text' FROM plan
        UNION ALL SELECT i.assistant->>'text' FROM work_plan_items i JOIN plan ON plan.id=i.plan_id) t`, [about.id, about.kind === 'plan'])).rows[0]!.names;
  }
  async append(client: PoolClient, roomId: string, authorKind: 'human' | 'participant' | 'system', author: string, body: string, options: {destination?: Message['destination']; about?: Message['destination']; replyTo?: string; runId?: string; late?: boolean; key?: string; hash?: string} = {}): Promise<Message> {
    const next = await client.query<{next_seq: number}>('UPDATE rooms SET next_seq=next_seq+1 WHERE id=$1 RETURNING next_seq', [roomId]);
    // The owner's own messages are written only by an explicit request, so an assistant's request is the author here.
    const by = authorKind === 'human' ? assistant() : undefined;
    const repeats = by ? null : await this.assistantText(client, options.about ?? options.destination);
    const result = await client.query<Row>('INSERT INTO messages(room_id,seq,author_kind,author,body,reply_to,run_id,late,request_key,request_hash,destination,assistant) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *',
      [roomId, next.rows[0]!.next_seq, authorKind, by ? `${by.name} for ${author}` : author, body, options.replyTo ?? null, options.runId ?? null, options.late ?? false, options.key ?? null, options.hash ?? null, options.destination ?? null, by ? stamp() : repeats ? JSON.stringify({repeats}) : null]);
    return messageView(result.rows[0]!);
  }
  async enqueue(client: PoolClient, roomId: string, participantId: string, trigger: string, chain: string, key: string, parent: string | null = null): Promise<Run> {
    const next = await client.query<{next_run_seq: number}>('UPDATE rooms SET next_run_seq=next_run_seq+1 WHERE id=$1 RETURNING next_run_seq', [roomId]);
    const result = await client.query<Row>('INSERT INTO runs(room_id,participant_id,trigger_message_id,chain_id,parent_run_id,idempotency_key,queue_seq) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *', [roomId, participantId, trigger, chain, parent, key, next.rows[0]!.next_run_seq]);
    const run = runView(result.rows[0]!); await this.event(client, run.id, 'queued'); return run;
  }
  async createModel(input: {kind?: string; adapter?: string; executionTarget?: string; name: string; providerRef: string; model: string; imageInput?: boolean; fileInput?: boolean; estimatedRunCostUsd?: number | null; billing?: Model['billing']; estimatedHourlyUsd?: number | null}): Promise<Model> {
    const target = input.executionTarget ?? '';
    const kind = input.kind ?? 'agent'; const adapter = input.adapter ?? 'external-agent';
    if (kind !== 'agent' || adapter !== 'external-agent' || !/^runner:[0-9a-f-]{36}$/.test(target)) throw new DomainError('invalid_instance');
    if (target !== 'server' && !(await this.pool.query("SELECT id FROM runners WHERE id=$1 AND owner_id=$2 AND status='active'", [target.slice(7), this.ownerId])).rowCount) throw new DomainError('runner_not_found', 404);
    // An agent priced per run or per hour is metered unless the owner says otherwise (P5).
    const billing = input.billing ?? (input.estimatedRunCostUsd != null || input.estimatedHourlyUsd != null ? 'metered' : 'unknown');
    const result = await this.pool.query<Row>('INSERT INTO participant_templates(owner_id,name,provider_ref,model,estimated_run_cost_usd,image_input,file_input,kind,adapter,execution_target,billing,estimated_hourly_usd) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *', [this.ownerId, input.name, input.providerRef, input.model, input.estimatedRunCostUsd ?? null, input.imageInput ?? false, input.fileInput ?? false, kind, adapter, target, billing, input.estimatedHourlyUsd ?? null]);
    return modelView(result.rows[0]!);
  }
  async updateModel(id: string, patch: {imageInput?: boolean | undefined; fileInput?: boolean | undefined; name?: string | undefined; enabled?: boolean | undefined; billing?: Model['billing'] | undefined; estimatedHourlyUsd?: number | null | undefined}): Promise<Model> {
    return this.transaction(async client => {
      const before = (await client.query<{name: string}>('SELECT name FROM participant_templates WHERE id=$1 AND owner_id=$2 FOR UPDATE', [id, this.ownerId])).rows[0];
      if (!before) throw new DomainError('model_not_found', 404);
      // Billing applies to runs that start from now on (P5); an hourly estimate is kept only for a metered agent.
      const result = await client.query<Row>(`UPDATE participant_templates SET image_input=COALESCE($3,image_input),file_input=COALESCE($4,file_input),name=COALESCE($5,name),enabled=COALESCE($6,enabled),
        billing=COALESCE($7,billing),estimated_hourly_usd=CASE WHEN COALESCE($7,billing)<>'metered' THEN NULL WHEN $8::boolean THEN $9::numeric ELSE estimated_hourly_usd END WHERE id=$1 AND owner_id=$2 RETURNING *`,
        [id, this.ownerId, patch.imageInput ?? null, patch.fileInput ?? null, patch.name ?? null, patch.enabled ?? null, patch.billing ?? null, patch.estimatedHourlyUsd !== undefined, patch.estimatedHourlyUsd ?? null]);
      // Rooms show the agent under the library name unless the room chose its own.
      if (patch.name) await client.query('UPDATE room_participants SET display_name=$3 WHERE template_id=$1 AND display_name=$2', [id, before.name, patch.name]);
      return modelView(result.rows[0]!);
    });
  }
  async listModels(): Promise<Model[]> { return (await this.pool.query<Row>(`SELECT t.*, (t.enabled AND ${supportedSql('t')} AND EXISTS (SELECT 1 FROM runners r WHERE 'runner:'||r.id::text=t.execution_target AND r.status='active' AND r.last_heartbeat>now()-interval '45 seconds' AND r.instances @> jsonb_build_array(jsonb_build_object('id',t.id)))) AS available FROM participant_templates t WHERE owner_id=$1 ORDER BY name,id`, [this.ownerId])).rows.map(modelView); }
  async roomOptions() {
    const grant = roomChoices();
    const agents = (await this.pool.query<{id:string;name:string}>(`
      SELECT id,name FROM participant_templates t WHERE owner_id=$1 AND enabled AND ${supportedSql('t')}
        AND ($2::uuid[] IS NULL OR id=ANY($2)) ORDER BY name,id`,[this.ownerId,grant?.agentIds ?? null])).rows;
    const templates = (await this.templates.list(false)).map(({id,name,scope,version}) => ({id,name,scope,version}));
    const repositories = (await this.admission.bindings()).map(({id,name}) => ({id,name}));
    return {agents,templates,repositories};
  }
  async createRoom(input: {agentIds?: string[] | undefined; code?: string | undefined; standingGrants?: GrantSettings[] | undefined; checksNotRequired?: string[] | undefined; delegation?: Room['delegation']; repositoryBindingId?: string | null; title: string; limits?: LimitsInput | undefined; mode?: Mode; contitextProject?: string | null | undefined; rules?: string | undefined; rulesTemplateVersion?: number | undefined; rulesTemplate?: RoomTemplateId | null | undefined; briefingLanguage?: string | undefined; decideAfterMinutes?: number | null | undefined; parallelItems?: number | undefined}): Promise<Room> {
    checkRoomCreation(input);
    const by = assistant();
    if (by && input.contitextProject === undefined) input = {...input,contitextProject:null};
    await this.admission.validateBinding(this.pool,input.repositoryBindingId);
    // Without an explicit choice a new room uses the workspace's default Contitext project, if any.
    const room = await this.transaction(async client => {
      const link = input.contitextProject || (input.contitextProject === undefined && this.contitextDefaults)
        ? (await client.query<{connection_id:string; default_project:string|null}>(
          'SELECT connection_id,default_project FROM contitext_links WHERE owner_id=$1 FOR SHARE',[this.ownerId])).rows[0] : undefined;
      const project = input.contitextProject === undefined ? link?.default_project ?? null : input.contitextProject;
      if (input.contitextProject && !input.contitextProject.includes('/')) throw new DomainError('contitext_choice_required',409);
      if (project && !link) throw new DomainError('contitext_not_linked',409);
      const template = await this.templates.choose(client,input.rulesTemplate,input.rulesTemplateVersion);
      const result = await client.query<Row>(`INSERT INTO rooms(owner_id,title,limits,mode,repository_binding_id,
        contitext_project,contitext_connection,record_milestones,rules,rules_template,briefing_language,delegation,checks_not_required,code,rules_template_version)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`, [
        this.ownerId,input.title,JSON.stringify(RoomLimits.parse(input.limits ?? {})),input.mode ?? 'human_only',input.repositoryBindingId ?? null,
        project,project ? link?.connection_id : null,project ? true : null,input.rules ?? template?.rules ?? '',template?.id ?? null,
        input.briefingLanguage ?? 'en',input.delegation ?? null,JSON.stringify(input.checksNotRequired ?? []),input.code ?? '',template?.version ?? null]).catch(codeTaken);
      if (input.decideAfterMinutes !== undefined) result.rows[0]!.decide_after_minutes = (await client.query<Row>('UPDATE rooms SET decide_after_minutes=$2 WHERE id=$1 RETURNING decide_after_minutes', [result.rows[0]!.id, input.decideAfterMinutes])).rows[0]!.decide_after_minutes;
      if (input.parallelItems !== undefined) result.rows[0]!.parallel_items = (await client.query<Row>('UPDATE rooms SET parallel_items=$2 WHERE id=$1 RETURNING parallel_items', [result.rows[0]!.id, input.parallelItems])).rows[0]!.parallel_items;
      const created = result.rows[0]!;
      if (input.standingGrants?.length) created.standing_grants = await this.saveGrants(client, created, input.standingGrants);
      for (const id of input.agentIds ?? []) await this.insertParticipant(client,String(created.id),{modelId:id});
      if (by) {
        await client.query('INSERT INTO access_token_rooms(token_id,room_id) VALUES ($1,$2)',[by.id,created.id]);
        await this.append(client,String(created.id),'system','Room settings',`Room created by ${who()}.`);
      }
      await this.policyHistory(client, {}, created);
      return roomView(created);
    });
    if (room.contitextProject && !room.contitextProject.includes('/')) void this.resolveLegacyProjects?.();
    return room;
  }
  private async saveGrants(client: PoolClient, room: Row, scopes: GrantSettings[]) {
    const previous = StandingGrants.parse(room.standing_grants ?? []);
    const grants = scopes.map(scope => {
      const same = previous.find(g => g.repository === scope.repository && g.base === scope.base &&
        g.actions.length === scope.actions.length && g.actions.every(a => scope.actions.includes(a)));
      return same ?? {...scope, revision: randomUUID()};
    });
    await client.query('UPDATE rooms SET standing_grants=$2 WHERE id=$1', [room.id, JSON.stringify(grants)]);
    return grants;
  }
  private async policyHistory(client: PoolClient, prior: Row, current: Row) {
    const before = RoomDelegation.parse(prior.delegation ?? {}), after = RoomDelegation.parse(current.delegation ?? {});
    const changes = (Object.keys(after) as (keyof typeof after)[]).filter(key => before[key] !== after[key])
      .map(key => `${DELEGATION_LABELS[key]} switched ${after[key] ? 'on' : 'off'}.`);
    const oldGrants = StandingGrants.parse(prior.standing_grants ?? []), grants = StandingGrants.parse(current.standing_grants ?? []);
    for (const [verb, list, other] of [['Revoked', oldGrants, grants], ['Granted', grants, oldGrants]] as const) {
      for (const grant of list) {
        const actions = grant.actions.filter(a => !other.some(g => g.repository === grant.repository && g.actions.includes(a)));
        if (actions.length) changes.push(`${verb} standing approval for ${grant.repository} → next: ${actions.map(a => GRANT_LABELS[a]).join(', ')}.`);
      }
    }
    const oldNames = (prior.checks_not_required ?? []) as string[], names = (current.checks_not_required ?? []) as string[];
    const difference = (a: string[], b: string[]) => a.filter(n => !b.some(other => checkNameKey(other) === checkNameKey(n)))
      .map(n => publicText(n, 200)).join(', ');
    const added = difference(names, oldNames), removed = difference(oldNames, names);
    if (added) changes.push(`Checks made optional for the room: ${added}.`);
    if (removed) changes.push(`Room exemptions removed: ${removed}. Plan and item exemptions still apply.`);
    if (changes.length) await this.append(client, String(current.id), 'system', 'Room settings', changes.join(' '));
  }
  // Pinned rooms first, then the rooms with the most recent message.
  async listRooms(): Promise<Room[]> { return (await this.pool.query<Row>('SELECT r.*, coalesce((SELECT max(m.created_at) FROM messages m WHERE m.room_id=r.id), r.created_at) AS last_activity_at FROM rooms r WHERE owner_id=$1 AND ($2::uuid[] IS NULL OR r.id=ANY($2)) ORDER BY pinned DESC, last_activity_at DESC LIMIT 100', [this.ownerId, visibleRooms()])).rows.map(roomView); }
  /** What a code stands for. An unknown code and one the caller may not see get the same answer. */
  async findCode(text: string) {
    const parsed = parseCode(text), missing = () => new DomainError('code_not_found', 404);
    if (!parsed) throw missing();
    const room = (await this.pool.query<Row>(`SELECT r.id,r.code,r.title FROM room_codes c JOIN rooms r ON r.id=c.room_id
      WHERE c.owner_id=$1 AND c.code=$2 AND ($3::uuid[] IS NULL OR r.id=ANY($3))`, [this.ownerId, parsed.room, visibleRooms()])).rows[0];
    if (!room) throw missing();
    const found = {roomId: room.id, planId: null, planItemId: null, itemId: null};
    if (!parsed.ref) return CodeView.parse({...found, kind: 'room', code: room.code, title: room.title});
    const code = `${room.code}-${parsed.ref}`;
    if (parsed.ref.startsWith('P')) {
      const plan = (await this.pool.query<Row>('SELECT id,title FROM work_plans WHERE room_id=$1 AND ref=$2', [room.id, parsed.ref])).rows[0];
      if (!plan) throw missing();
      return CodeView.parse({...found, kind: 'plan', code, title: plan.title, planId: plan.id});
    }
    const planned = (await this.pool.query<Row>(`SELECT i.id,i.plan_id,i.work_item_id,i.spec->>'title' AS title FROM work_plan_items i
      JOIN work_plans p ON p.id=i.plan_id WHERE p.room_id=$1 AND i.ref=$2`, [room.id, parsed.ref])).rows[0];
    // An item that ran again has several work items: the plan points to the current one.
    const item = planned?.work_item_id ? null : (await this.pool.query<Row>('SELECT id,title FROM work_items WHERE room_id=$1 AND ref=$2 ORDER BY created_at DESC LIMIT 1', [room.id, parsed.ref])).rows[0];
    if (!planned && !item) throw missing();
    return CodeView.parse({...found, kind: 'item', code, title: planned?.title ?? item!.title, planId: planned?.plan_id ?? null, planItemId: planned?.id ?? null, itemId: planned?.work_item_id ?? item?.id ?? null});
  }
  async getRoom(id: string): Promise<Room> { return roomView(await this.room(this.pool, id)); }
  async addParticipant(roomId: string, input: {agentName: string} | {agentId: string} | {modelId: string; handle: string; displayName: string; position: number}): Promise<RoomParticipant> {
    return this.transaction(async client => {
      const room = await this.room(client, roomId, true);
      if (room.status !== 'active') throw new DomainError('room_not_active', 409);
      if ('agentName' in input) {
        const matches = await client.query<{id:string}>('SELECT id FROM participant_templates WHERE owner_id=$1 AND name=$2 AND enabled FOR SHARE',[this.ownerId,input.agentName]);
        if (matches.rows.length !== 1) throw new DomainError('agent_name_unavailable',409);
        return this.insertParticipant(client,roomId,{modelId:matches.rows[0]!.id});
      }
      return this.insertParticipant(client,roomId,'agentId' in input ? {modelId:input.agentId} : input);
    });
  }
  private async insertParticipant(client: PoolClient, roomId: string, input: {modelId: string; handle?: string; displayName?: string; position?: number}) {
    const model = (await client.query<{name:string; adapter:string}>(
      'SELECT name,adapter FROM participant_templates WHERE id=$1 AND owner_id=$2 AND enabled FOR SHARE',
      [input.modelId,this.ownerId])).rows[0];
    if (!model) throw new DomainError('model_not_found',404);
    if (!isSupportedAdapter(model.adapter)) throw new DomainError('integration_retired',409);
    const seats = (await client.query<{handle:string}>('SELECT handle FROM room_participants WHERE room_id=$1',[roomId])).rows;
    if (seats.some(p => p.handle === input.handle)) throw new DomainError('handle_exists',409);
    if (seats.length >= 16) throw new DomainError('participant_limit',409);
    let handle = input.handle;
    if (!handle) {
      const slug = model.name.toLowerCase().replace(/[^a-z0-9_-]+/g,'-').slice(0,28);
      const base = /^[a-z]/.test(slug) && slug !== 'all' ? slug : 'agent';
      handle = base;
      for (let i=2; seats.some(s => s.handle === handle); i++) handle = base + '-' + i;
    }
    const result = await client.query<Row>('INSERT INTO room_participants(room_id,template_id,handle,display_name,position) VALUES ($1,$2,$3,$4,$5) RETURNING *',
      [roomId,input.modelId,handle,input.displayName ?? model.name,input.position ?? seats.length]);
    return participantView(result.rows[0]!);
  }
  async participants(roomId: string): Promise<RoomParticipant[]> {
    await this.room(this.pool, roomId);
    return (await this.pool.query<Row>(`SELECT p.*, (p.enabled AND t.enabled AND ${supportedSql('t')}) AS enabled, NOT ${supportedSql('t')} AS retired, (t.enabled AND ${supportedSql('t')} AND EXISTS (SELECT 1 FROM runners r WHERE 'runner:'||r.id::text=t.execution_target AND r.status='active' AND r.last_heartbeat>now()-interval '45 seconds' AND r.instances @> jsonb_build_array(jsonb_build_object('id',t.id)))) AS available FROM room_participants p JOIN participant_templates t ON t.id=p.template_id WHERE room_id=$1 ORDER BY position,handle`, [roomId])).rows.map(participantView);
  }
  async updateRoom(id: string, patch: RoomUpdate): Promise<Room> {
    return this.transaction(async client => {
      await admissionLock(client,this.ownerId);
      const current = await this.room(client, id, true);
      await this.admission.validateBinding(client,patch.repositoryBindingId);
      if (patch.contitextProject !== undefined) {
        const project = patch.contitextProject;
        if (project && !project.includes('/')) throw new DomainError('contitext_choice_required',409);
        const connection = project ? (await client.query('SELECT connection_id FROM contitext_links WHERE owner_id=$1', [this.ownerId])).rows[0]?.connection_id : null;
        if (project && !connection) throw new DomainError('contitext_not_linked',409);
        if (project !== current.contitext_project || connection !== current.contitext_connection) {
          // Clarifying a legacy name or reconnecting the same project is not consent.
          const same = project && (project === current.contitext_project || project.split('/')[1] === current.contitext_project);
          const enabled = same ? current.record_milestones : project ? true : null;
          await client.query(`UPDATE rooms SET contitext_project=$2,contitext_connection=$3,contitext_binding=gen_random_uuid(),
            record_milestones=$4 WHERE id=$1`, [id,project,connection,enabled]);
        }
      }
      if (patch.recordMilestones !== undefined) {
        const changed = await client.query(`UPDATE rooms SET record_milestones=$2 WHERE id=$1
          AND contitext_project IS NOT NULL AND (NOT $2 OR (position('/' in contitext_project)>0 AND EXISTS
            (SELECT 1 FROM contitext_links WHERE connection_id=rooms.contitext_connection)))`, [id,patch.recordMilestones]);
        if (!changed.rowCount) throw new DomainError('contitext_choice_required',409);
      }
      if (patch.code !== undefined && patch.code !== current.code) await client.query('UPDATE rooms SET code=$2 WHERE id=$1', [id, patch.code]).catch(codeTaken);
      if (patch.pinned !== undefined) await client.query('UPDATE rooms SET pinned=$2 WHERE id=$1', [id, patch.pinned]);
      if (patch.rules !== undefined) await client.query('UPDATE rooms SET rules=$2 WHERE id=$1', [id, patch.rules]);
      if (patch.rulesTemplateVersion !== undefined && patch.rulesTemplate === undefined) throw new DomainError('template_required');
      if (patch.rulesTemplate !== undefined && patch.rulesTemplate !== current.rules_template) {
        const template = await this.templates.choose(client,patch.rulesTemplate,patch.rulesTemplateVersion);
        await client.query('UPDATE rooms SET rules_template=$2,rules_template_version=$3,rules=coalesce($4,rules) WHERE id=$1',
          [id,patch.rulesTemplate,template?.version ?? null,patch.rules ?? template?.rules]);
      } else if (patch.rulesTemplateVersion !== undefined && patch.rulesTemplateVersion !== current.rules_template_version) {
        throw new DomainError('template_changed',409);
      }
      if (patch.briefingLanguage !== undefined) await client.query('UPDATE rooms SET briefing_language=$2 WHERE id=$1', [id, patch.briefingLanguage]);
      if (patch.checksNotRequired !== undefined) await client.query('UPDATE rooms SET checks_not_required=$2 WHERE id=$1', [id, JSON.stringify(patch.checksNotRequired)]);
      if (patch.standingGrants) await this.saveGrants(client, current, patch.standingGrants);
      if (patch.delegation !== undefined) await client.query('UPDATE rooms SET delegation=$2 WHERE id=$1', [id, patch.delegation]);
      if (patch.parallelItems !== undefined) await client.query('UPDATE rooms SET parallel_items=$2 WHERE id=$1', [id, patch.parallelItems]);
      if (patch.decideAfterMinutes !== undefined) await client.query('UPDATE rooms SET decide_after_minutes=$2 WHERE id=$1', [id, patch.decideAfterMinutes]);
      const result = await client.query<Row>('UPDATE rooms SET title=$2,mode=$3,limits=$4,paused=$5,status=$6,repository_binding_id=$7 WHERE id=$1 RETURNING *',
        [id, patch.title ?? current.title, patch.mode ?? current.mode, JSON.stringify(patch.limits ?? current.limits), patch.paused ?? current.paused, patch.status ?? current.status, patch.repositoryBindingId === undefined ? current.repository_binding_id : patch.repositoryBindingId]);
      if (patch.standingGrants || patch.delegation || patch.checksNotRequired) await this.policyHistory(client, current, result.rows[0]!);
      if (patch.repositoryBindingId !== undefined && patch.repositoryBindingId !== current.repository_binding_id) {
        const active = await client.query("SELECT id FROM runs WHERE room_id=$1 AND status IN ('running','queued')", [id]);
        if (active.rowCount || (await client.query('SELECT 1 FROM execution_allocations WHERE room_id=$1 AND released_at IS NULL',[id])).rowCount || (await client.query("SELECT 1 FROM tasks WHERE room_id=$1 AND active AND state IN ('waiting','running','awaiting_approval')",[id])).rowCount) throw new DomainError('room_busy', 409);
        await client.query('DELETE FROM native_sessions WHERE room_id=$1', [id]);
      }
      // Saving the room's settings sends its limits too: only a change tightens running chains. Work item turns run
      // within their item's limits, not the room's conversation limits, so the room's limits never stop them.
      const sorted = (v: unknown) => JSON.stringify(Object.entries(RoomLimits.parse(v)).sort(([a], [b]) => a.localeCompare(b)));
      if (patch.limits && sorted(patch.limits) !== sorted(current.limits)) {
        const roots = await client.query<Row>(`SELECT * FROM runs r WHERE r.room_id=$1 AND r.chain_state->>'status' IN ('active','paused')
          AND NOT EXISTS (SELECT 1 FROM task_attempts a JOIN work_turns w ON w.task_id=a.task_id WHERE a.chain_id=r.chain_id)`, [id]);
        for (const row of roots.rows) {
          const root = {id: String(row.id), state: ChainState.parse(row.chain_state)};
          const prior = root.state.limits;
          const next = tighterLimits(prior, patch.limits);
          if (JSON.stringify(prior) === JSON.stringify(next)) continue;
          root.state.limits = next; await this.saveChain(client, root.id, root.state);
          await this.event(client, root.id, 'limits_tightened', {limits: next});
          const costs = await this.costs(client, String(row.chain_id));
          const running = await client.query("SELECT id FROM runs WHERE chain_id=$1 AND status='running'", [row.chain_id]);
          const exceeded = root.state.followups > next.maxFollowups || root.state.invocations > next.maxInvocations ||
            overCostLimit(costs.spent + costs.reserved - root.state.costBase, next.maxChainCostUsd) || await chainExecutionSeconds(client, String(row.chain_id)) - root.state.executionBase >= next.maxChainSeconds;
          // Already dispatched requests cannot renegotiate provider token caps or
          // deadlines. Cancel conservatively when those execution limits narrow.
          const dispatchBoundsNarrowed = running.rowCount && (next.maxInputTokens < prior.maxInputTokens || next.maxOutputTokens < prior.maxOutputTokens || next.maxRunSeconds < prior.maxRunSeconds || next.maxChainSeconds < prior.maxChainSeconds);
          if (exceeded || dispatchBoundsNarrowed) await this.stopLocked(client, String(row.chain_id), current, 'limits_tightened');
        }
      }
      if (patch.status === 'archived') {
        const chains = await client.query<{chain_id: string}>("SELECT DISTINCT chain_id FROM runs WHERE room_id=$1 AND status IN ('queued','running')", [id]);
        for (const chain of chains.rows) await this.stopLocked(client, chain.chain_id, current, 'room_archived');
      }
      return roomView(result.rows[0]!);
    });
  }
  async updateParticipant(roomId: string, id: string, patch: SeatUpdate): Promise<RoomParticipant> {
    return this.transaction(async client => {
      await this.room(client, roomId, true);
      const seat = (await client.query<Row>('SELECT * FROM room_participants WHERE id=$1 AND room_id=$2', [id, roomId])).rows[0];
      if (!seat) throw new DomainError('participant_not_found', 404);
      if (patch.enabled && !(await client.query(`SELECT id FROM participant_templates t WHERE id=$1 AND enabled AND ${supportedSql('t')}`,[seat.template_id])).rowCount) throw new DomainError('integration_retired',409);
      return participantView((await client.query<Row>('UPDATE room_participants SET display_name=$3,position=$4,enabled=$5 WHERE id=$1 AND room_id=$2 RETURNING *',
        [id, roomId, patch.displayName ?? seat.display_name, patch.position ?? seat.position, patch.enabled ?? seat.enabled])).rows[0]!);
    });
  }
  private async chain(client: PoolClient, id: string, room: Row): Promise<{id: string; state: ChainStateData}> {
    const root = (await client.query<Row>('SELECT * FROM runs WHERE chain_id=$1 AND room_id=$2 ORDER BY queue_seq LIMIT 1', [id, room.id])).rows[0];
    if (!root) throw new DomainError('chain_not_found', 404);
    let state: ChainStateData;
    if (root.chain_state) {
      state = ChainState.parse(root.chain_state);
      if (!Object.hasOwn(root.chain_state,'executionBase')) {
        // Legacy Continue already recorded its allowance start. Preserve it
        // instead of charging execution from earlier allowances after upgrade.
        state.executionBase=await chainExecutionSeconds(client,id,state.startedAt);
        await this.saveChain(client,String(root.id),state);
      }
    }
    else {
      // A work turn runs under its task's limits (P3): the item's turn limit and time left, not the room's reply limit.
      const turn = (await client.query<Row>('SELECT t.work_limits FROM tasks t JOIN task_attempts a ON a.task_id=t.id JOIN work_turns w ON w.task_id=t.id WHERE a.chain_id=$1', [id])).rows[0];
      state = {status: 'active', reason: null, mode: room.mode as Mode, limits: RoomLimits.parse(turn?.work_limits ?? room.limits), startedAt: new Date().toISOString(), followups: 0, invocations: 0, costBase: 0, executionBase: 0, pending: []};
      await this.saveChain(client, String(root.id), state);
    }
    return {id: String(root.id), state};
  }
  private async saveChain(client: PoolClient, root: string, state: ChainStateData) {
    await client.query('UPDATE runs SET chain_state=$2 WHERE id=$1', [root, JSON.stringify(state)]);
  }
  private async costs(client: Pool | PoolClient, chain: string) {
    // Cost limits count metered agents only (P5): reported cost, else the estimate; a running hourly-priced
    // run counts its time so far.
    const row = (await client.query<{spent: string; reserved: string; unknown: boolean}>(`SELECT
      COALESCE(sum(${meteredCostSql('q')}) FILTER (WHERE status<>'running'),0) AS spent,
      COALESCE(sum(${meteredCostSql('q')}) FILTER (WHERE status='running'),0) AS reserved,
      COALESCE(bool_or(started_at IS NOT NULL AND (usage->>'costUsd') IS NULL),false) AS unknown
      FROM runs q WHERE chain_id=$1`, [chain])).rows[0]!;
    return {spent: Number(row.spent), reserved: Number(row.reserved), unknown: row.unknown};
  }
  async listChains(roomId: string): Promise<Chain[]> {
    await this.room(this.pool, roomId);
    const roots = (await this.pool.query<Row>('SELECT * FROM runs WHERE room_id=$1 AND chain_state IS NOT NULL ORDER BY queue_seq DESC LIMIT 100', [roomId])).rows;
    return Promise.all(roots.map(async root => {
      const state = ChainState.parse(root.chain_state);
      const costs = await this.costs(this.pool, String(root.chain_id));
      return {id: String(root.chain_id), roomId, status: state.status, reason: state.reason, followups: state.followups, invocations: state.invocations,
        spentUsd: Math.max(0, costs.spent - state.costBase), reservedUsd: costs.reserved, unknownCost: costs.unknown, limits: state.limits, startedAt: state.startedAt};
    }));
  }
  /** Conversations at a limit in every active room. An action to approve and a work item's turns have waits of their own. */
  async pausedChains(): Promise<PausedChain[]> {
    const roots = (await this.pool.query<Row>(`SELECT r.*,(SELECT max(e.created_at) FROM run_events e WHERE e.run_id=r.id AND e.type='chain_paused') AS paused_at
      FROM runs r JOIN rooms m ON m.id=r.room_id WHERE m.owner_id=$1 AND m.status='active' AND r.chain_state->>'status'='paused' AND r.chain_state->>'reason' IS DISTINCT FROM 'approval_pending'
        AND NOT EXISTS (SELECT 1 FROM task_attempts a JOIN work_turns w ON w.task_id=a.task_id WHERE a.chain_id=r.chain_id)
      ORDER BY paused_at,r.id LIMIT 200`, [this.ownerId])).rows;
    return roots.map(root => {
      const state = ChainState.parse(root.chain_state), reason = state.reason ?? 'limit';
      return {id: String(root.chain_id), pauseId: state.pauseId ?? String(root.chain_id), roomId: String(root.room_id), reason, explanation: PAUSE_HINT[reason]?.(state.limits) ?? `The conversation stopped at a limit: ${reason.replaceAll('_', ' ')}.`,
        followups: state.followups, invocations: state.invocations, pausedAt: root.paused_at ? iso(root.paused_at) : state.startedAt};
    });
  }
  private async pauseChain(client: PoolClient, root: {id: string; state: ChainStateData}, roomId: string, reason: string) {
    if (root.state.status === 'stopped') return;
    if (root.state.status !== 'paused') {
      await this.append(client, roomId, 'system', 'System', `Chain paused: ${reason}.${PAUSE_HINT[reason] ? ' ' + PAUSE_HINT[reason]!(root.state.limits) : ''} Continue explicitly grants another allowance.`, {runId: root.id});
      await this.event(client, root.id, 'chain_paused', {reason});
      root.state.pauseId = randomUUID();
    }
    root.state.status = 'paused'; root.state.reason = reason;
    await this.saveChain(client, root.id, root.state);
  }
  /**
   * A chain whose only waiting replies are metered ones held for its cost limit pauses for the owner (P5), so
   * Continue can release them. Called whenever another reply ends or leaves the queue.
   */
  private async settleHolds(client: PoolClient, chainId: string, root: {id: string; state: ChainStateData}, roomId: string) {
    if (root.state.status !== 'active') return;
    const rows = (await client.query<{status: string; error_code: string | null}>("SELECT status,error_code FROM runs WHERE chain_id=$1 AND status IN ('queued','running')", [chainId])).rows;
    if (!rows.length || !rows.every(r => r.status === 'queued' && r.error_code === METERED_COST_HOLD)) return;
    const costs = await this.costs(client, chainId);
    await this.pauseChain(client, root, roomId, overCostLimit(costs.spent + costs.reserved - root.state.costBase, root.state.limits.maxChainCostUsd) ? 'cost_overrun' : 'cost_limit');
  }
  async stopLocked(client: PoolClient, id: string, room: Row, reason: string) {
    const root = await this.chain(client, id, room);
    if (root.state.status === 'stopped') return;
    const approvalTask=(await client.query<{task_id:string}>('SELECT task_id FROM task_attempts WHERE chain_id=$1',[id])).rows[0];
    if(approvalTask)await this.approvals.withdrawTask(client,approvalTask.task_id,reason);
    const running=(await client.query<Row>("SELECT * FROM runs WHERE chain_id=$1 AND status='running' FOR UPDATE",[id])).rows[0];
    // The first established cause wins, even if no heartbeat has observed an
    // elapsed deadline yet. Stop must not turn a timeout into an owner action.
    if(running?.error_code)reason=String(running.error_code);
    else if(running?.deadline_at instanceof Date && running.deadline_at.getTime()<=Date.now())reason=deadlineReason(running);
    root.state.status = 'stopped'; root.state.reason = reason; root.state.pending = [];
    await this.saveChain(client, root.id, root.state);
    await client.query("UPDATE runs SET cancel_requested=true,error_code=COALESCE(error_code,$2),deadline_at=CASE WHEN runner_id IS NOT NULL THEN LEAST(deadline_at,now()) ELSE deadline_at END WHERE chain_id=$1 AND status='running'", [id, reason]);
    if (running?.step_paused_at) await closeSteps(this, client, String(room.id), 's.run_id=$2', [running.id]);
    await this.cancelSiblings(client, id);
    await this.event(client, root.id, 'chain_stopped', {reason});
    await this.append(client, String(room.id), 'system', 'System', `Chain stopped: ${reason}${reason === 'owner_stopped' && assistant() ? `, by ${who()}` : ''}. The external agent receives a cancellation request; stopping its own work is its responsibility.`, {runId: root.id});
  }
  /** `pause` names the pause that a card showed. Without it the owner stops the conversation whatever it does now. */
  async stopChain(roomId: string, id: string, pause?: string) {
    await this.transaction(async client => {
      const room = await this.room(client, roomId, true);
      if (pause) this.samePause((await this.chain(client, id, room)).state, id, pause);
      await this.stopLocked(client, id, room, 'owner_stopped');
    });
  }
  /** Refuses an answer to a pause that is over, also when the conversation has paused again. Pauses from before they had ids use the chain's. */
  private samePause(state: ChainStateData, id: string, pause: string) {
    if (state.status !== 'paused' || state.reason === 'approval_pending' || (state.pauseId ?? id) !== pause) throw new DomainError('decision_closed_or_changed', 409);
  }
  async stopRun(id: string) { const run = await this.getRun(id); await this.stopChain(run.roomId, run.chainId); return this.getRun(id); }
  async cancellationRequested(claim: ClaimedRun): Promise<boolean> {
    const result = await this.pool.query<{cancel_requested: boolean}>('SELECT cancel_requested FROM runs WHERE id=$1 AND fencing_token=$2', [claim.run.id, claim.fence]);
    return result.rows[0]?.cancel_requested === true;
  }
  private async admitPending(client: PoolClient, room: Row, chainId: string, root: {id: string; state: ChainStateData}) {
    if (root.state.mode !== 'collaborative' || room.mode !== 'collaborative') { root.state.pending = []; await this.saveChain(client, root.id, root.state); return; }
    while (root.state.pending.length) {
      // Follow-ups are limited by count and by time since the chain started or was last continued (P5).
      const counted = root.state.followups >= root.state.limits.maxFollowups;
      if (counted || Date.now() - Date.parse(root.state.startedAt) >= root.state.limits.maxChainMinutes * 60000) {
        // Finish already admitted turns before pausing the remaining requests.
        const queued = await client.query("SELECT id FROM runs WHERE chain_id=$1 AND status='queued' LIMIT 1", [chainId]);
        if (!queued.rowCount) await this.pauseChain(client, root, String(room.id), counted ? 'followup_limit' : 'followup_time_limit');
        else await this.saveChain(client, root.id, root.state);
        return;
      }
      const pending = root.state.pending.shift()!;
      const seat = (await client.query<{id: string}>(`SELECT p.id FROM room_participants p JOIN participant_templates t ON t.id=p.template_id
        WHERE p.room_id=$1 AND p.handle=$2 AND p.enabled AND t.enabled AND ${supportedSql('t')} AND t.owner_id=$3`, [room.id, pending.request.target, this.ownerId])).rows[0];
      if (!seat) { await this.event(client, pending.parentId, 'reply_request_rejected', {target: pending.request.target, code: 'participant_unavailable'}); continue; }
      const council=(await client.query<{agents:{participantId:string}[]}>('SELECT s.agents FROM council_sessions s JOIN tasks t ON coalesce(t.root_task_id,t.id)=s.task_id JOIN task_attempts a ON a.task_id=t.id WHERE a.chain_id=$1 AND s.owner_id=$2',[chainId,this.ownerId])).rows[0];
      if(council && !council.agents.some(agent=>agent.participantId===seat.id)){await this.event(client,pending.parentId,'reply_request_rejected',{target:pending.request.target,code:'council_target_not_assigned'});continue;}
      const count = root.state.followups++;
      const source = (await client.query<{handle: string}>(`SELECT p.handle FROM runs r JOIN room_participants p ON p.id=r.participant_id
        WHERE r.id=$1 AND r.room_id=$2`, [pending.parentId, room.id])).rows[0]!;
      // The tool's reason may be absent from the public reply. Keep it visible
      // in room history and pin it as the invited participant's trigger.
      const invitation = await this.append(client, String(room.id), 'system', 'System',
        `Participant @${source.handle} requested a reply from @${pending.request.target}:\n\n${pending.request.reason}`,
        {replyTo: pending.triggerId, runId: pending.parentId});
      const run = await this.enqueue(client, String(room.id), seat.id, invitation.id, chainId, `followup:${pending.parentId}:${root.state.startedAt}:${count}`, pending.parentId);
      await this.event(client, run.id, 'reply_requested', {target: pending.request.target, reason: pending.request.reason});
    }
    await this.saveChain(client, root.id, root.state);
  }
  async continueChain(roomId: string, id: string, key: string, pause?: string) {
    await this.transaction(async client => {
      const room = await this.room(client, roomId, true);
      const root = await this.chain(client, id, room);
      const prior = await client.query('SELECT id FROM run_events WHERE run_id=$1 AND type=$2 AND payload->>\'requestKey\'=$3', [root.id, 'chain_continued', key]);
      if (prior.rowCount) return;
      if (pause) this.samePause(root.state, id, pause);
      if (room.status !== 'active' || root.state.status !== 'paused') throw new DomainError('chain_not_paused', 409);
      if(root.state.reason==='approval_pending')throw new DomainError('use_approval_inbox',409);
      const costs = await this.costs(client, id);
      // Metered replies held for the cost limit wait no longer: the chain has a new allowance.
      await client.query("UPDATE runs SET error_code=NULL WHERE chain_id=$1 AND status='queued' AND error_code=$2", [id, METERED_COST_HOLD]);
      root.state = {...root.state, status: 'active', reason: null, pauseId: undefined, followups: 0, invocations: 0, costBase: costs.spent + costs.reserved, executionBase: await chainExecutionSeconds(client, id), limits: RoomLimits.parse(room.limits), startedAt: new Date().toISOString()};
      await this.admitPending(client, room, id, root);
      const queued = await client.query("SELECT id FROM runs WHERE chain_id=$1 AND status IN ('queued','running') LIMIT 1", [id]);
      if (!queued.rowCount && !root.state.pending.length) { root.state.status = 'completed'; await this.saveChain(client, root.id, root.state); }
      await this.event(client, root.id, 'chain_continued', {requestKey: key, limits: root.state.limits});
      await this.append(client, roomId, 'system', 'System', root.state.status === 'completed' ? 'Chain closed: no queued work remains. Failed calls require an explicit retry.' : 'The owner continued this chain with a new allowance.', {runId: root.id});
    });
  }
  async postMessage(roomId: string, body: string, key: string, attachmentIds: string[] = []) {
    let legacyProject = false;
    const result = await this.transaction(async client => {
      const room = await this.room(client, roomId, true);
      legacyProject = Boolean(room.contitext_project && !String(room.contitext_project).includes('/'));
      const hash = createHash('sha256').update(attachmentIds.length ? JSON.stringify({body, attachmentIds}) : body).digest('hex');
      const prior = (await client.query<Row>('SELECT * FROM messages WHERE room_id=$1 AND request_key=$2', [roomId, key])).rows[0];
      if (prior) {
        if (prior.request_hash !== hash) throw new DomainError('idempotency_conflict', 409);
        const priorRuns = (await client.query<Row>('SELECT * FROM runs WHERE trigger_message_id=$1 AND parent_run_id IS NULL ORDER BY queue_seq', [prior.id])).rows.map(runView);
        return {message: (await hydrateAttachments(client, [messageView(prior)]))[0]!, runs: priorRuns, replayed: true};
      }
      if (room.status !== 'active') throw new DomainError('room_not_active', 409);
      const seats = (await client.query<Row>(`SELECT p.*, (p.enabled AND t.enabled AND ${supportedSql('t')}) AS enabled, NOT ${supportedSql('t')} AS retired, (t.enabled AND ${supportedSql('t')} AND EXISTS (SELECT 1 FROM runners r WHERE 'runner:'||r.id::text=t.execution_target AND r.status='active' AND r.last_heartbeat>now()-interval '45 seconds' AND r.instances @> jsonb_build_array(jsonb_build_object('id',t.id)))) AS available FROM room_participants p JOIN participant_templates t ON t.id=p.template_id WHERE room_id=$1 ORDER BY position,handle`, [roomId])).rows.map(participantView);
      const targets = routeHuman(body, seats);
      if (attachmentIds.length > 8 || new Set(attachmentIds).size !== attachmentIds.length) throw new DomainError('invalid_attachments');
      const files = attachmentIds.length ? (await client.query<Row>("SELECT * FROM attachments WHERE id=ANY($1::uuid[]) AND owner_id=$2 AND room_id=$3 AND message_id IS NULL AND state='ready' AND direction='in' AND run_id IS NULL AND assistant IS NOT DISTINCT FROM $4::jsonb FOR UPDATE", [attachmentIds, this.ownerId, roomId, stamp()])).rows : [];
      if (files.length !== attachmentIds.length) throw new DomainError('attachment_unavailable', 409);
      if (files.some(file => Number(file.size) > RoomLimits.parse(room.limits).maxAttachmentMb * 1024 * 1024)) throw new DomainError('attachment_too_large', 413);
      const message = await this.append(client, roomId, 'human', 'Owner', body, {key, hash});
      if (files.length) {
        await client.query('UPDATE attachments SET message_id=$2 WHERE id=ANY($1::uuid[])', [attachmentIds, message.id]);
        message.attachments = files.map(file => attachmentView({...file, message_id: message.id})).sort((a,b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
      }
      const chainId = randomUUID();
      const queued: Run[] = [];
      for (const participant of targets) queued.push(await this.enqueue(client, roomId, participant.id, message.id, chainId, `${message.id}:${participant.id}`));
      if (queued.length) await this.chain(client, chainId, room);
      return {message, runs: queued, replayed: false};
    });
    if (legacyProject) void this.resolveLegacyProjects?.();
    return result;
  }
  /** The sequence of the newest message; a cheap change check for live streams. */
  async latestSeq(roomId: string) {
    return Number((await this.pool.query<{next_seq: number}>('SELECT next_seq FROM rooms WHERE id=$1 AND owner_id=$2', [roomId, this.ownerId])).rows[0]?.next_seq ?? 0);
  }
  async history(roomId: string, after = 0, limit = 100, before?: number) {
    await this.room(this.pool, roomId);
    // Backwards pages take the `limit` messages just before `before`, still returned oldest first.
    const page = before === undefined ? 'seq>$2 ORDER BY seq' : 'seq<$2 ORDER BY seq DESC';
    // Only the owner's history receives navigation metadata. Connector transcripts keep their wire shape.
    const result = (await this.pool.query<Row>(`SELECT m.*, m.destination AS owner_destination, task.id AS task_id,task.request->>'title' AS task_title FROM
      (SELECT * FROM messages WHERE room_id=$1 AND ${page} LIMIT $3) m
      LEFT JOIN LATERAL (SELECT t.id,t.request FROM tasks t WHERE t.room_id=m.room_id AND
        (t.trigger_message_id=m.id OR EXISTS (SELECT 1 FROM task_attempts a JOIN runs r ON r.chain_id=a.chain_id WHERE a.task_id=t.id AND (r.id=m.run_id OR r.trigger_message_id=m.id))) LIMIT 1) task ON true
      ORDER BY m.seq`, [roomId, before ?? after, limit + 1])).rows.map(messageView);
    const messages = await hydrateAttachments(this.pool, before === undefined ? result.slice(0, limit) : result.slice(-limit));
    return {messages, nextAfterSeq: messages.at(-1)?.seq ?? after, hasMore: result.length > limit};
  }
  async exportSnapshot(roomId: string) {
    return this.transaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const room = roomView(await this.room(client, roomId));
      const participants = (await client.query<Row>(`SELECT p.*, (p.enabled AND t.enabled AND ${supportedSql('t')}) AS enabled, NOT ${supportedSql('t')} AS retired, (t.enabled AND ${supportedSql('t')} AND EXISTS (SELECT 1 FROM runners r WHERE 'runner:'||r.id::text=t.execution_target AND r.status='active' AND r.last_heartbeat>now()-interval '45 seconds' AND r.instances @> jsonb_build_array(jsonb_build_object('id',t.id)))) AS available FROM room_participants p JOIN participant_templates t ON t.id=p.template_id WHERE room_id=$1 ORDER BY position,handle`, [roomId])).rows.map(participantView);
      const messages = (await client.query<Row>('SELECT * FROM messages WHERE room_id=$1 ORDER BY seq', [roomId])).rows.map(messageView);
      const runs = (await client.query<Row>('SELECT * FROM runs WHERE room_id=$1 ORDER BY queue_seq', [roomId])).rows.map(runView);
      return {room, participants, messages: await hydrateAttachments(client, messages), runs};
    });
  }
  async listRuns(roomId: string): Promise<Run[]> {
    await this.room(this.pool, roomId);
    // The waiting reason for an offline agent is derived here, so it shows even
    // when that agent's connector never polls again.
    return (await this.pool.query<Row>(`SELECT q.*, CASE WHEN q.status='queued' AND NOT ${targetOnlineSql.replaceAll('$1','$2')} THEN 'agent_offline' WHEN q.status='queued' AND ${agentOnItemSql} THEN 'agent_on_item' ELSE q.error_code END AS error_code
      FROM runs q WHERE q.room_id=$1 ORDER BY q.queue_seq DESC LIMIT 100`, [roomId, this.ownerId])).rows.map(runView);
  }
  /**
   * Skip queued replies whose agent has been offline for longer than the window.
   * The room is told who was skipped; nothing retries automatically on reconnect.
   */
  async skipOffline(windowMinutes = OFFLINE_SKIP_MINUTES): Promise<number> {
    return this.transaction(async client => {
      await admissionLock(client, this.ownerId);
      const stale = (await client.query<Row>(`SELECT q.id, q.room_id, q.chain_id, p.handle FROM runs q JOIN rooms r ON r.id=q.room_id JOIN room_participants p ON p.id=q.participant_id
        WHERE r.owner_id=$1 AND q.status='queued' AND q.created_at<clock_timestamp()-make_interval(mins=>$2)
          AND NOT EXISTS (SELECT 1 FROM task_attempts a WHERE a.chain_id=q.chain_id)
          AND NOT EXISTS (SELECT 1 FROM room_participants tp JOIN participant_templates tt ON tt.id=tp.template_id
            JOIN runners tr ON 'runner:'||tr.id::text=tt.execution_target AND tr.owner_id=$1
            WHERE tp.id=q.participant_id AND tr.status='active' AND tr.last_heartbeat>clock_timestamp()-make_interval(mins=>$2)
              AND tr.instances @> jsonb_build_array(jsonb_build_object('id',tt.id)))
        ORDER BY q.queue_seq LIMIT 100`, [this.ownerId, windowMinutes])).rows;
      for (const run of stale) {
        const room = await this.room(client, String(run.room_id), true);
        const changed = await client.query("UPDATE runs SET status='cancelled',error_code='agent_offline',finished_at=now() WHERE id=$1 AND status='queued'", [run.id]);
        if (!changed.rowCount) continue;
        await this.event(client, String(run.id), 'cancelled', {code: 'agent_offline'});
        await this.append(client, String(run.room_id), 'system', 'System', `@${String(run.handle)} has been offline for more than ${windowMinutes} minutes, so its queued reply was skipped. Ask again when it is back.`, {runId: String(run.id)});
        const root = await this.chain(client, String(run.chain_id), room);
        await this.settleHolds(client, String(run.chain_id), root, String(run.room_id));
        if (root.state.status === 'active' && !root.state.pending.length && !(await client.query("SELECT 1 FROM runs WHERE chain_id=$1 AND status IN ('queued','running') LIMIT 1", [run.chain_id])).rowCount) {
          root.state.status = 'completed'; await this.saveChain(client, root.id, root.state);
        }
      }
      return stale.length;
    });
  }
  async getRun(id: string): Promise<Run> {
    const result = await this.pool.query<Row>('SELECT runs.* FROM runs JOIN rooms ON rooms.id=runs.room_id WHERE runs.id=$1 AND rooms.owner_id=$2', [id, this.ownerId]);
    if (!result.rows[0]) throw new DomainError('run_not_found', 404); return runView(result.rows[0]);
  }
  /** A run with the agent's steps (P6). */
  async getRunDetail(id: string) {
    const result = await this.pool.query<Row>('SELECT runs.* FROM runs JOIN rooms ON rooms.id=runs.room_id WHERE runs.id=$1 AND rooms.owner_id=$2', [id, this.ownerId]);
    if (!result.rows[0]) throw new DomainError('run_not_found', 404);
    return RunDetail.parse({...runView(result.rows[0]), activity: activityView(result.rows[0].activity)});
  }
  async retry(id: string, key: string): Promise<Run> {
    const original = await this.getRun(id);
    return this.transaction(async client => {
      // Retry keys are owner-scoped, so different room locks alone cannot serialize collisions.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`retry:${this.ownerId}:${key}`]);
      const room = await this.room(client, original.roomId, true);
      const prior = (await client.query<Row>('SELECT * FROM runs WHERE idempotency_key=$1', [`retry:${this.ownerId}:${key}`])).rows[0];
      if (prior) { if (prior.parent_run_id !== id) throw new DomainError('idempotency_conflict', 409); return runView(prior); }
      if ((await client.query('SELECT 1 FROM task_attempts WHERE chain_id=$1',[original.chainId])).rowCount) throw new DomainError('use_task_retry',409);
      const current = (await client.query<Row>('SELECT * FROM runs WHERE id=$1 FOR UPDATE', [id])).rows[0]!;
      if (!['failed', 'interrupted', 'cancelled'].includes(String(current.status))) throw new DomainError('run_not_retryable', 409);
      // One retry per run: a second click must not ask the agent again. Retry the newer run if that one also fails.
      if ((await client.query('SELECT 1 FROM runs WHERE parent_run_id=$1 AND idempotency_key LIKE $2', [id, 'retry:%'])).rowCount) throw new DomainError('already_retried', 409);
      if (room.status !== 'active') throw new DomainError('room_not_active', 409);
      if (!(await client.query(`SELECT p.id FROM room_participants p JOIN participant_templates t ON t.id=p.template_id WHERE p.id=$1 AND p.enabled AND t.enabled AND ${supportedSql('t')}`,[original.participantId])).rowCount) throw new DomainError('participant_unavailable',409);
      // An explicit retry is a new human-authorized chain; it never replays sibling runs.
      const run = await this.enqueue(client, original.roomId, original.participantId, original.triggerMessageId, randomUUID(), `retry:${this.ownerId}:${key}`, id);
      await this.chain(client, run.chainId, room);
      return run;
    });
  }
  async claim(leaseSeconds = 30, remote?: {runnerId: string; requestId: string; recover?: boolean}): Promise<ClaimedRun | null> {
    if (!remote) return null;
    let handoff: Promise<void> | undefined;
    const attempt = () => this.transaction(async client => {
      await admissionLock(client,this.ownerId);
      const runner=(await client.query<Row>("SELECT * FROM runners WHERE id=$1 AND owner_id=$2 AND status='active' FOR SHARE",[remote.runnerId,this.ownerId])).rows[0];
      if(!runner)return null;
      requireRegisteredSoftware(runner.software);
      const prior = (await client.query<Row>('SELECT * FROM runs WHERE runner_id=$1 AND claim_request_id=$2', [remote.runnerId, remote.requestId])).rows[0];
      if (prior) return prior.status === 'running' && (prior.lease_expires_at as Date).getTime()>Date.now() ? this.claimed(client, prior) : null;
      // A connector recovering an interrupted claim learns whether that claim got a run;
      // it must not be handed work queued since, which it would only fail.
      if (remote.recover) return null;
      const visited=new Set<string>();
      for(;;) {
      const candidate=await this.fairAdmission.next(client,remote.runnerId,visited);
      if(!candidate)return null;
      visited.add(candidate.id);
      const room=await this.room(client,candidate.roomId,true);
      if (!handoff && (runner.features as string[]).includes('contitext-project')) {
        handoff = this.refreshProject(room);
        if (handoff) return null;
      }
      // Concurrent message/task mutations use the room lock. Re-read the selected
      // head after acquiring it instead of dispatching a stale round snapshot.
      const current=(await this.fairAdmission.candidates(client,candidate.roomId)).find(v=>!v.blocked&&same(v,candidate));
      if(!current)continue;
      const independent=current.independent;
      const admittedTask=candidate.kind==='task';
      const runId=admittedTask?await this.tasks.admit(client,remote.runnerId,candidate.roomId,candidate.id):candidate.id;
      if(!runId)continue;
      const queued=(await client.query<Row>("SELECT * FROM runs WHERE id=$1 AND status='queued' FOR UPDATE",[runId])).rows[0];
      if(!queued)continue;
      const participant = (await client.query<Row>('SELECT * FROM room_participants WHERE id=$1', [queued.participant_id])).rows[0]!;
      const model = (await client.query<Row>('SELECT * FROM participant_templates WHERE id=$1', [participant.template_id])).rows[0]!;
      if (!isSupportedAdapter(model.adapter) || model.execution_target !== `runner:${remote.runnerId}`) {if(admittedTask)await client.query('ROLLBACK TO SAVEPOINT task_admission');return null;}
      if (!participant.enabled || !model.enabled) {
        const root=await this.chain(client,String(queued.chain_id),room);
        await client.query("UPDATE runs SET status='cancelled',error_code='participant_unavailable',finished_at=now() WHERE id=$1", [queued.id]);
        await this.event(client, String(queued.id), 'cancelled', {code: 'participant_unavailable'});
        await this.cancelSiblings(client, String(queued.chain_id));
        root.state.status = 'stopped'; root.state.reason = 'participant_unavailable'; root.state.pending = []; await this.saveChain(client, root.id, root.state);
        continue;
      }
      if (!(await client.query("SELECT 1 FROM runners WHERE id=$1 AND owner_id=$2 AND status='active' AND last_heartbeat>clock_timestamp()-interval '45 seconds' AND instances @> jsonb_build_array(jsonb_build_object('id',$3::text))",[remote.runnerId,this.ownerId,model.id])).rowCount) {if(admittedTask)await client.query('ROLLBACK TO SAVEPOINT task_admission');return null;}
      const blocked=await this.admission.blocked(client,runner,String(model.id),room,current);
      if(blocked){
        if(admittedTask)await this.tasks.deferUnsupportedAdmission(client,String(queued.chain_id),blocked);
        else if(queued.error_code!==blocked){await client.query('UPDATE runs SET error_code=$2 WHERE id=$1',[queued.id,blocked]);await this.event(client,String(queued.id),'waiting',{code:blocked});}
        continue;
      }
      const root = await this.chain(client, String(queued.chain_id), room);
      if(!(runner.features as string[]).includes('action-approvals') && (await client.query('SELECT 1 FROM approval_requests WHERE continuation_run_id=$1',[queued.id])).rowCount){
        await client.query("UPDATE runs SET error_code='approval_connector_upgrade_required' WHERE id=$1",[queued.id]);continue;
      }
      const governed=Boolean((await client.query('SELECT 1 FROM council_sessions s JOIN tasks t ON coalesce(t.root_task_id,t.id)=s.task_id JOIN task_attempts a ON a.task_id=t.id WHERE a.chain_id=$1 AND s.owner_id=$2',[queued.chain_id,this.ownerId])).rowCount);
      if(governed && !(runner.features as string[]).includes('governance-decisions')){
        if(admittedTask)await this.tasks.deferUnsupportedAdmission(client,String(queued.chain_id),'council_connector_upgrade_required');
        else if(queued.error_code!=='council_connector_upgrade_required'){await client.query("UPDATE runs SET error_code='council_connector_upgrade_required' WHERE id=$1",[queued.id]);await this.event(client,String(queued.id),'waiting',{code:'council_connector_upgrade_required'});}
        continue;
      }
      const supported = (await client.query<{features:string[]}>('SELECT features FROM runners WHERE id=$1',[remote.runnerId])).rows[0]!.features.includes('execution-timing');
      if (!supported && (root.state.limits.maxRunSeconds > 600 || root.state.limits.maxChainSeconds > 3600)) {
        if(admittedTask) await this.tasks.deferUnsupportedAdmission(client,String(queued.chain_id));
        else if (queued.error_code !== 'runner_upgrade_required') {
          await client.query("UPDATE runs SET error_code='runner_upgrade_required' WHERE id=$1",[queued.id]);
          await this.event(client,String(queued.id),'waiting',{code:'runner_upgrade_required'});
        }
        return null;
      }
      const costs = await this.costs(client, String(queued.chain_id));
      // Only a metered agent's estimate is reserved and counted against cost limits (P5).
      const metered = model.billing === 'metered';
      const estimate = !metered || model.estimated_run_cost_usd == null ? null : Number(model.estimated_run_cost_usd);
      const family=await this.tasks.familyBudget(client,String(queued.chain_id),estimate ?? 0);
      // A cost limit holds only a metered agent's run (P5).
      if(family.reason==='task_family_cost_limit'&&!metered)family.reason=null;
      if(family.reason){await this.stopLocked(client,String(queued.chain_id),room,family.reason);return null;}
      // A plan's items share its time allowance (P5): a turn queued earlier gets what is left now, after the plan's
      // other running turns. It waits while they hold all of it, and ends to wait for the plan when none is left,
      // or when its agent is metered and the plan's cost limit is used up.
      const plan=await this.work.planClaim(client,String(queued.chain_id),String(queued.id),metered);
      if(plan&&'wait' in plan){if(admittedTask)await client.query('ROLLBACK TO SAVEPOINT task_admission');continue;}
      if(plan&&'usedUp' in plan){await this.work.planUsedUp(client,room,String(queued.chain_id),plan.usedUp);continue;}
      const remainingSeconds = Math.min(family.remainingSeconds,plan?.seconds ?? Infinity,root.state.limits.maxChainSeconds - Math.max(0, await chainExecutionSeconds(client, String(queued.chain_id)) - root.state.executionBase));
      const chainCost = costs.spent + costs.reserved - root.state.costBase;
      // The chain's cost limit holds only a metered agent's run (P5): other agents' replies go on after an overrun.
      const reason = remainingSeconds <= 0 ? 'chain_duration_limit' : root.state.invocations >= root.state.limits.maxInvocations ? 'invocation_limit' :
        !metered ? null : overCostLimit(chainCost, root.state.limits.maxChainCostUsd) ? 'cost_overrun' :
        overCostLimit(chainCost + (estimate ?? 0), root.state.limits.maxChainCostUsd, estimate == null) ? 'cost_limit' : null;
      // A metered reply over the cost limit waits on its own while replies of other agents in the chain can still
      // run: it leaves the queue until the owner continues the chain. The chain pauses once nothing else is left.
      if ((reason === 'cost_overrun' || reason === 'cost_limit') && !admittedTask && (await client.query(`SELECT 1 FROM runs q JOIN room_participants p ON p.id=q.participant_id
          JOIN participant_templates t ON t.id=p.template_id WHERE q.chain_id=$1 AND q.id<>$2 AND q.status='queued' AND t.billing<>'metered'`, [queued.chain_id, queued.id])).rowCount) {
        await client.query("UPDATE runs SET error_code=$2 WHERE id=$1", [queued.id, METERED_COST_HOLD]);
        await this.event(client, String(queued.id), 'waiting', {code: METERED_COST_HOLD, reason});
        continue;
      }
      if (reason) { await this.pauseChain(client, root, String(room.id), reason); return null; }
      const trigger = delivered((await client.query<Row>('SELECT * FROM messages WHERE id=$1', [queued.trigger_message_id])).rows[0]!);
      // Only an explicit owner retry (and the retries before it) marks earlier attempts' notices.
      const retried = String(queued.idempotency_key ?? '').startsWith('retry:') && queued.parent_run_id ? new Set((await client.query<{id: string}>(`WITH RECURSIVE attempts(id,parent,key) AS (
          SELECT id,parent_run_id,idempotency_key FROM runs WHERE id=$1
          UNION ALL SELECT r.id,r.parent_run_id,r.idempotency_key FROM runs r JOIN attempts a ON r.id=a.parent WHERE a.key LIKE 'retry:%')
        SELECT id FROM attempts WHERE id<>$1`, [queued.id])).rows.map(row => String(row.id))) : new Set<string>();
      const history = markRetriedAttemptNotices((await client.query<Row>('SELECT * FROM messages WHERE room_id=$1 AND seq<=$2 ORDER BY seq DESC LIMIT 128', [room.id, room.next_seq])).rows.reverse().map(delivered), retried, trigger.seq);
      const limits = {...root.state.limits, maxRunSeconds: Math.max(0.01, Math.min(root.state.limits.maxRunSeconds, remainingSeconds))};
      let context: PreparedContext;
      try {
        const fixed: FixedContext = {participants: (await client.query<{handle: string}>('SELECT handle FROM room_participants WHERE room_id=$1 AND enabled ORDER BY position,handle', [room.id])).rows.map(seat => seat.handle)};
        if (room.contitext_project && String(room.contitext_project).includes('/') && (runner.features as string[]).includes('contitext-project')) {
          const handoff = cachedHandoff(this.ownerId, String(room.contitext_project));
          fixed.contitext = {
            ...((runner.features as string[]).includes('contitext-recording') ? {recording: room.record_milestones === true} : {}),
            project: String(room.contitext_project), handoff: handoff ? [handoff.summary, handoff.nextAction ? `Next: ${handoff.nextAction}` : null].filter(Boolean).join('\n').slice(0, 4000) || null : null};
        }
        // Older connectors reject unknown context fields, so rules go only to those that announced room-rules.
        // How the room names its work goes with them: every agent then uses the same codes, in chat and in work.
        if ((runner.features as string[]).includes('room-rules')) {
          const rules = String(room.rules ?? ''), both = [rules, Number(room.next_ref) > 1 || Number(room.next_plan_ref) > 1 ? CODE_RULE : ''].filter(Boolean).join('\n\n');
          if (both) fixed.rules = both.length > ROOM_RULES_MAX_LENGTH ? rules : both;
        }
        // The builder reserves these fields before choosing history, so they always fit with the trigger.
        context = buildContext(String(room.title), Number(room.next_seq), await hydrateAttachments(client, history), await this.tasks.attachReferences(client,(await hydrateAttachments(client, [trigger]))[0]!), limits, fixed);
      }
      catch (error) {
        const code = error instanceof DomainError ? error.code : 'context_unavailable';
        await client.query("UPDATE runs SET status='failed',error_code=$2,finished_at=now() WHERE id=$1", [queued.id, code]);
        await this.event(client, String(queued.id), 'failed', {code});
        await this.cancelSiblings(client, String(queued.chain_id));
        root.state.status = 'stopped'; root.state.reason = code; root.state.pending = []; await this.saveChain(client, root.id, root.state);
        await this.append(client, String(room.id), 'system', 'System', `Run failed: ${code}.`, {runId: String(queued.id)});
        return null;
      }
      const expiredTask=(await client.query<{id:string}>("SELECT t.id FROM tasks t JOIN task_attempts a ON a.task_id=t.id WHERE a.root_run_id=$1 AND t.start_by<=clock_timestamp()",[queued.id])).rows[0];
      if(expiredTask) {
        await this.cancelSiblings(client,String(queued.chain_id));
        await client.query("UPDATE runs SET status='cancelled',error_code='start_window_expired',finished_at=now() WHERE id=$1",[queued.id]);
        await client.query("UPDATE tasks SET state='missed',reason='start_window_expired',active=false,updated_at=now() WHERE id=$1",[expiredTask.id]);
        await client.query("INSERT INTO task_events(task_id,type,detail) VALUES ($1,'missed','{\"reason\":\"start_window_expired\"}')",[expiredTask.id]);
        root.state.status='stopped';root.state.reason='start_window_expired';await this.saveChain(client,root.id,root.state);return null;
      }
      await client.query('UPDATE runs SET parallel=$2 WHERE id=$1 AND parallel<>$2', [queued.id, independent]);
      const result = await client.query<Row>(`UPDATE runs SET status='running',error_code=NULL,failure_report=NULL,failure_reported_at=NULL,deadline_reason=$11,fencing_token=fencing_token+1,lease_expires_at=clock_timestamp()+$2*interval '1 second',context_from_seq=$3,context_upto_seq=$4,context_snapshot=$5,started_at=clock_timestamp(),reserved_cost_usd=$6,billing=$12,hourly_usd=$13,runner_id=$7,claim_request_id=$8,deadline_at=$9,runner_features=(SELECT features FROM runners WHERE id=$7),runner_capabilities=(SELECT item->'capabilities' FROM runners r,jsonb_array_elements(r.instances) item WHERE r.id=$7 AND item->>'id'=$10) WHERE id=$1 RETURNING *`, [queued.id, leaseSeconds, context.fromSeq, context.uptoSeq, JSON.stringify(context), estimate, remote?.runnerId ?? null, remote?.requestId ?? null, new Date(Date.now()+limits.maxRunSeconds*1000),String(model.id),remainingSeconds <= root.state.limits.maxRunSeconds ? (family.remainingSeconds <= remainingSeconds ? 'task_family_duration_limit' : 'chain_duration_limit') : 'run_timeout', model.billing ?? 'unknown', metered ? model.estimated_hourly_usd ?? null : null]);
      await this.admission.allocate(client,String(queued.id),remote.runnerId,String(model.id),room,independent);
      await this.fairAdmission.dispatched(client,current);
      await client.query('UPDATE rooms SET summary=$2,summary_upto_seq=$3 WHERE id=$1', [room.id, context.summary ? JSON.stringify(context.summary) : null, context.summary ? context.uptoSeq : null]);
      root.state.invocations++; await this.saveChain(client, root.id, root.state);
      await this.event(client, String(queued.id), 'running', {contextFromSeq: context.fromSeq, contextUptoSeq: context.uptoSeq});
      return {run: runView(result.rows[0]!), fence: Number(result.rows[0]!.fencing_token), limits, model: modelView(model), handle: String(participant.handle), context, collaborative: root.state.mode === 'collaborative' && room.mode === 'collaborative'};
      }
    });
    const result = await attempt();
    if (!handoff) return result;
    // No room or admission lock, lease or execution clock while the read runs.
    // Select again in case the work changed or another connector claimed it.
    await handoff;
    return attempt();
  }
  async claimed(client: Pool | PoolClient, row: Row): Promise<ClaimedRun> {
    const room = await this.room(client, String(row.room_id));
    const model = (await client.query<Row>('SELECT t.*,p.handle FROM room_participants p JOIN participant_templates t ON t.id=p.template_id WHERE p.id=$1', [row.participant_id])).rows[0]!;
    const root = (await client.query<Row>('SELECT chain_state FROM runs WHERE chain_id=$1 AND chain_state IS NOT NULL', [row.chain_id])).rows[0]!;
    const state = ChainState.parse(root.chain_state);
    return {run: runView(row), fence: Number(row.fencing_token), limits: {...state.limits, maxRunSeconds: row.deadline_at && row.started_at ? Math.max(0.01, Math.min(state.limits.maxRunSeconds, ((row.deadline_at as Date).getTime()-(row.started_at as Date).getTime())/1000)) : state.limits.maxRunSeconds}, model: modelView(model), handle: String(model.handle), context: row.context_snapshot as PreparedContext, collaborative: state.mode === 'collaborative' && room.mode === 'collaborative'};
  }
  async renew(claim: ClaimedRun, leaseSeconds = 30): Promise<boolean> {
    const result = await this.pool.query("UPDATE runs SET lease_expires_at=now()+$3*interval '1 second' WHERE id=$1 AND fencing_token=$2 AND status='running' AND lease_expires_at>now()", [claim.run.id, claim.fence, leaseSeconds]);
    return result.rowCount === 1;
  }
  private async cancelSiblings(client: PoolClient, chain: string) {
    const result = await client.query<{id: string}>("UPDATE runs SET status='cancelled',error_code='chain_blocked',finished_at=now() WHERE chain_id=$1 AND status='queued' RETURNING id", [chain]);
    for (const row of result.rows) await this.event(client, row.id, 'cancelled', {code: 'chain_blocked'});
  }
  async recoverExpired(): Promise<number> {
    return this.transaction(async client => {
      await admissionLock(client,this.ownerId);
      const expiredRooms = await client.query<{id: string}>(`SELECT r.id FROM rooms r WHERE r.owner_id=$1 AND EXISTS (SELECT 1 FROM runs a WHERE a.room_id=r.id AND a.status='running' AND a.lease_expires_at<=now()) FOR UPDATE OF r SKIP LOCKED`, [this.ownerId]);
      let count = 0;
      for (const room of expiredRooms.rows) {
        await this.room(client,room.id,true);
        const expired = await client.query<Row>("SELECT * FROM runs WHERE room_id=$1 AND status='running' AND lease_expires_at<=now() FOR UPDATE", [room.id]);
        for (const run of expired.rows) {
          count++;
          const code=expiredReason(run);
          // An in-flight pre-D2 run may not yet have an allocation. Preserve it on upgrade.
          if(run.runner_id)await client.query(`INSERT INTO execution_allocations(owner_id,run_id,room_id,runner_id,instance_id,repository_binding_id,parallel,shared_repository,created_at)
            SELECT r.owner_id,q.id,r.id,q.runner_id,p.template_id,b.id,q.parallel,coalesce(b.separate_copies,false),coalesce(q.started_at,q.created_at) FROM runs q JOIN rooms r ON r.id=q.room_id JOIN room_participants p ON p.id=q.participant_id LEFT JOIN repository_bindings b ON b.id=r.repository_binding_id AND b.owner_id=r.owner_id WHERE q.id=$1 ON CONFLICT(run_id) DO NOTHING`,[run.id]);
          await client.query("UPDATE runs SET status='interrupted',error_code=$2,finished_at=now() WHERE id=$1",[run.id,code]);
          if (run.step_paused_at) await closeSteps(this, client, room.id, 's.run_id=$2', [run.id]);
          await client.query('DELETE FROM native_sessions WHERE participant_id=$1', [run.participant_id]);
          const report = storedFailureReport(run);
          await this.event(client, String(run.id), 'interrupted', {code, ...(report ? {failureCode: report.code} : {})});
          await this.cancelSiblings(client, String(run.chain_id));
          const root = await this.chain(client, String(run.chain_id), await this.room(client, room.id));
          root.state.status = 'stopped'; root.state.reason = code; root.state.pending = []; await this.saveChain(client, root.id, root.state);
          await this.append(client, room.id, 'system', 'System', `${code==='lease_expired'?'Connection lease expired.':terminalExplanation(code)}${endSentence(code, report)} No terminal acknowledgement was received. The external agent outcome is unknown; check it before an explicit retry.`, {runId: String(run.id)});
        }
      }
      return count;
    });
  }
  async finish(claim: ClaimedRun, outcome: RunOutcome, remote?: {runnerId: string; completion: Completion; hash: string}): Promise<void> {
    await this.transaction(async client => {
      const room = await this.room(client, claim.run.roomId, true);
      const current = (await client.query<Row>('SELECT * FROM runs WHERE id=$1 FOR UPDATE', [claim.run.id])).rows[0]!;
      // Judged after the row lock, by the current time: a completion that waited for the lock while
      // the lease ran out is late, as is any report it carries.
      current.lease_valid = (await client.query<{valid: boolean}>('SELECT lease_expires_at>clock_timestamp() AS valid FROM runs WHERE id=$1', [claim.run.id])).rows[0]?.valid === true;
      if (current.status === 'running' && !current.cancel_requested && current.deadline_at && Date.now() >= (current.deadline_at as Date).getTime()) {
        outcome = {...outcome,status:'failed',errorCode:deadlineReason(current)};
      }
      if (remote) {
        if (current.runner_id !== remote.runnerId || Number(current.fencing_token) !== claim.fence) throw new DomainError('stale_lease', 409);
        if (current.completion_hash) { if (current.completion_hash !== remote.hash) throw new DomainError('completion_conflict',409); return; }
        if (current.status !== 'running' || current.lease_valid !== true) throw new DomainError('stale_lease',409);
        if (outcome.status === 'succeeded' && (!outcome.text || outcome.text.length > 65536)) throw new DomainError('invalid_result');
        await client.query('UPDATE runs SET completion_hash=$2 WHERE id=$1', [claim.run.id, remote.hash]);
        // The completion's own report is the latest; it replaces one sent earlier as an event.
        if (outcome.status !== 'succeeded' && remote.completion.failure && (current.runner_features as string[]).includes('failure-reports') && await keepFailureReport(client, claim.run.id, remote.completion.failure)) {
          const kept = (await client.query<Row>('SELECT failure_report,failure_reported_at FROM runs WHERE id=$1', [claim.run.id])).rows[0]!;
          Object.assign(current, kept);
        }
        if(!(current.runner_features as string[]).some(feature=>feature==='concurrent-execution'||feature==='action-approvals') || remote.completion.quiescent===true)
          await client.query("UPDATE execution_allocations SET released_at=now(),resolution='connector_terminal_acknowledgement' WHERE run_id=$1 AND released_at IS NULL",[claim.run.id]);
        const ids = remote.completion.attachmentIds;
        if (ids.length !== new Set(ids).size || (ids.length && (await client.query("SELECT id FROM attachments WHERE id=ANY($1::uuid[]) AND run_id=$2 AND state='ready' AND direction='out' AND message_id IS NULL AND owner_id=$3", [ids, claim.run.id, this.ownerId])).rowCount !== ids.length)) throw new DomainError('invalid_run_files');
        const prior = (await client.query<Row>('SELECT * FROM native_sessions WHERE participant_id=$1 AND runner_id=$2', [claim.run.participantId, remote.runnerId])).rows[0];
        if (remote.completion.resumed && (!prior || remote.completion.nativeSession?.id !== prior.provider_session_id)) throw new DomainError('invalid_native_session');
        if (outcome.status === 'succeeded' && !current.cancel_requested && remote.completion.nativeSession) {
          if (prior && !remote.completion.resumed) await this.append(client, claim.run.roomId, 'system', 'System', 'The participant started a new native session and rebuilt its room context.', {runId: claim.run.id});
          if (remote.completion.resumed) await client.query('UPDATE runs SET context_from_seq=$2 WHERE id=$1', [claim.run.id, Math.min(Number(prior!.delivered_upto_seq)+1, claim.context.uptoSeq)]);
          await client.query('INSERT INTO native_sessions(participant_id,room_id,owner_id,runner_id,provider_session_id,delivered_upto_seq) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(participant_id) DO UPDATE SET runner_id=EXCLUDED.runner_id,provider_session_id=EXCLUDED.provider_session_id,delivered_upto_seq=EXCLUDED.delivered_upto_seq', [claim.run.participantId,claim.run.roomId,this.ownerId,remote.runnerId,remote.completion.nativeSession.id,claim.context.uptoSeq]);
        } else await client.query('DELETE FROM native_sessions WHERE participant_id=$1', [claim.run.participantId]);
      }
      if (Number(current.fencing_token) !== claim.fence || current.result_message_id) return;
      const root = await this.chain(client, claim.run.chainId, room);
      if (current.cancel_requested && current.status === 'running') {
        const code = String(current.error_code ?? root.state.reason ?? 'server_cancelled');
        const timedOut = ['run_timeout','chain_duration_limit','task_family_duration_limit'].includes(code);
        const result = outcome.text ? await this.append(client, claim.run.roomId, 'participant', claim.handle, outcome.text, {replyTo: claim.run.triggerMessageId, runId: claim.run.id, late: true}) :
          await this.append(client, claim.run.roomId, 'system', 'System', terminalExplanation(code), {runId: claim.run.id});
        await client.query("UPDATE runs SET status=$6,error_code=$5,usage=$2,metering=$3,result_message_id=$4,finished_at=now(),lease_expires_at=NULL WHERE id=$1", [claim.run.id, outcome.usage ? JSON.stringify(outcome.usage) : null, outcome.usage?.costUsd != null ? 'metered' : 'unmetered', result.id, code, timedOut ? 'failed' : 'cancelled']);
        if (current.step_paused_at) await closeSteps(this, client, claim.run.roomId, 's.run_id=$2', [claim.run.id]);
        await this.event(client, claim.run.id, outcome.text ? 'late_result' : timedOut ? 'failed' : 'cancelled', {code});
        await this.cancelSiblings(client,claim.run.chainId);
        root.state.pending=[];
        if(timedOut)await this.pauseChain(client,root,claim.run.roomId,code);
        return;
      }
      const valid = current.status === 'running' && current.lease_valid === true;
      if (!valid) {
        if (!['running', 'interrupted'].includes(String(current.status))) return;
        if (current.status === 'running') {
          const code=expiredReason(current);
          await client.query("UPDATE runs SET status='interrupted',error_code=$2,finished_at=now() WHERE id=$1", [claim.run.id,code]);
          if (current.step_paused_at) await closeSteps(this, client, claim.run.roomId, 's.run_id=$2', [claim.run.id]);
          await this.event(client, claim.run.id, 'interrupted', {code});
          await this.cancelSiblings(client, claim.run.chainId);
          root.state.status = 'stopped'; root.state.reason = code; root.state.pending = []; await this.saveChain(client, root.id, root.state);
        }
        if (outcome.text) {
          const late = await this.append(client, claim.run.roomId, 'participant', claim.handle, outcome.text, {replyTo: claim.run.triggerMessageId, runId: claim.run.id, late: true});
          await client.query('UPDATE runs SET result_message_id=$2,usage=$3,metering=$4 WHERE id=$1', [claim.run.id, late.id, outcome.usage ? JSON.stringify(outcome.usage) : null, outcome.usage?.costUsd != null ? 'metered' : 'unmetered']);
          await this.event(client, claim.run.id, 'late_result');
        }
        return;
      }
      const message = outcome.status === 'succeeded' && outcome.text ?
        await this.append(client, claim.run.roomId, 'participant', claim.handle, outcome.text, {replyTo: claim.run.triggerMessageId, runId: claim.run.id}) :
        await this.append(client, claim.run.roomId, 'system', 'System', terminalExplanation(outcome.errorCode ?? 'model_unavailable') + (remote ? endSentence(outcome.errorCode, storedFailureReport(current)) : ''), {runId: claim.run.id});
      if (outcome.status==='succeeded' && remote?.completion.attachmentIds.length) await client.query('UPDATE attachments SET message_id=$2 WHERE id=ANY($1::uuid[]) AND run_id=$3 AND message_id IS NULL', [remote.completion.attachmentIds, message.id, claim.run.id]);
      await client.query('UPDATE runs SET status=$2,usage=$3,metering=$4,error_code=$5,result_message_id=$6,finished_at=now(),lease_expires_at=NULL WHERE id=$1', [claim.run.id, outcome.status, outcome.usage ? JSON.stringify(outcome.usage) : null, outcome.usage?.costUsd != null ? 'metered' : 'unmetered', outcome.errorCode ?? null, message.id]);
      if (current.step_paused_at) await closeSteps(this, client, claim.run.roomId, 's.run_id=$2', [claim.run.id]);
      // A reply in a room proves the agent works again after a failed check.
      if (outcome.status === 'succeeded') await client.query("UPDATE participant_templates SET reply_check=NULL WHERE id=$1 AND reply_check->>'result'<>'replied'", [claim.model.id]);
      if(outcome.status==='succeeded'&&remote?.completion.attachmentIds.length) {
        await client.query("INSERT INTO task_events(task_id,type,detail) SELECT a.task_id,'artifacts_published',$2::jsonb FROM task_attempts a WHERE a.chain_id=$1",[claim.run.chainId,JSON.stringify({runId:claim.run.id,messageId:message.id,attachmentIds:remote.completion.attachmentIds})]);
      }
      await this.event(client, claim.run.id, outcome.status, {...(outcome.errorCode ? {code: outcome.errorCode} : {}), ...(outcome.status !== 'succeeded' && storedFailureReport(current) ? {failureCode: storedFailureReport(current)!.code} : {})});
      if(remote?.completion.approval && outcome.status==='succeeded' && root.state.status==='active') {
        await client.query('SAVEPOINT action_approval');
        try {
          if(remote.completion.quiescent!==true || (await client.query('SELECT 1 FROM execution_allocations WHERE run_id=$1 AND released_at IS NULL',[claim.run.id])).rowCount)throw new DomainError('approval_requires_quiescence',409);
          await this.approvals.requestFromRun(client,current,remote.completion.approval);
          await client.query('RELEASE SAVEPOINT action_approval');
          root.state.status='paused';root.state.reason='approval_pending';
          await this.saveChain(client,root.id,root.state);
        } catch(error) {
          if(!(error instanceof DomainError))throw error;
          await client.query('ROLLBACK TO SAVEPOINT action_approval');await client.query('RELEASE SAVEPOINT action_approval');
          await this.event(client,claim.run.id,'approval_request_rejected',{reason:error.code});
          await this.append(client,claim.run.roomId,'system','Approval',`Approval request rejected: ${error.code}. No action was authorized.`,{runId:claim.run.id});
          // Invalid or uncertain parking must not silently continue the workflow.
          await this.stopLocked(client,claim.run.chainId,room,'approval_request_rejected');
          root.state.status='stopped';root.state.reason='approval_request_rejected';root.state.pending=[];
        }
      }
      if (outcome.status !== 'succeeded') { await this.cancelSiblings(client, claim.run.chainId); root.state.pending = []; }
      if (outcome.status === 'succeeded' && root.state.status === 'active' && claim.collaborative && room.mode === 'collaborative') {
        for (const request of (outcome.replyRequests ?? []).slice(0, 16)) {
          if (root.state.pending.length < 32) root.state.pending.push({request, parentId: claim.run.id, triggerId: message.id});
          else await this.event(client, claim.run.id, 'reply_request_rejected', {target: request.target, code: 'pending_limit'});
        }
        await this.admitPending(client, room, claim.run.chainId, root);
      }
      if(remote?.completion.handoffs?.length && outcome.status==='succeeded' && root.state.status!=='stopped') await this.tasks.handoffs(client,{...current,chain_accepting:root.state.status==='active'&&claim.collaborative},remote.completion.handoffs,message.id,remote.completion.attachmentIds);
      if(remote?.completion.decisions?.length && outcome.status==='succeeded' && root.state.status!=='stopped') {
        await client.query('SAVEPOINT council_decisions');
        try {await new CouncilStore(this).recordFromRun(client,current,remote.completion.decisions);await client.query('RELEASE SAVEPOINT council_decisions');}
        catch(error){if(!(error instanceof DomainError))throw error;await client.query('ROLLBACK TO SAVEPOINT council_decisions');await client.query('RELEASE SAVEPOINT council_decisions');await this.event(client,claim.run.id,'governance_decision_rejected',{reason:error.code});}
      }
      const costs = await this.costs(client, claim.run.chainId);
      // After an overrun the chain pauses at once when only metered agents' runs wait in it; a reply of another
      // agent still runs, and a metered run pauses the chain when it would start (P5).
      if (root.state.status === 'active' && overCostLimit(costs.spent + costs.reserved - root.state.costBase, root.state.limits.maxChainCostUsd)) {
        const waiting = (await client.query<{id: string; metered: boolean}>("SELECT q.id,t.billing='metered' AS metered FROM runs q JOIN room_participants p ON p.id=q.participant_id JOIN participant_templates t ON t.id=p.template_id WHERE q.chain_id=$1 AND q.status='queued'", [claim.run.chainId])).rows;
        if (waiting.length && waiting.every(w => w.metered)) await this.pauseChain(client, root, claim.run.roomId, 'cost_overrun');
        // Other agents' replies go first, whichever connector asks first: the metered ones wait for Continue.
        else for (const w of waiting.filter(w => w.metered)) {
          await client.query('UPDATE runs SET error_code=$2 WHERE id=$1', [w.id, METERED_COST_HOLD]);
          await this.event(client, w.id, 'waiting', {code: METERED_COST_HOLD, reason: 'cost_overrun'});
        }
      }
      if (root.state.status === 'active' && ['run_timeout','chain_duration_limit','task_family_duration_limit','output_limit_exceeded','input_limit_exceeded'].includes(outcome.errorCode ?? '')) await this.pauseChain(client, root, claim.run.roomId, outcome.errorCode!);
      await this.settleHolds(client, claim.run.chainId, root, claim.run.roomId);
      if (root.state.status === 'active') {
        const pending = await client.query("SELECT id FROM runs WHERE chain_id=$1 AND status IN ('queued','running') LIMIT 1", [claim.run.chainId]);
        if (!pending.rowCount) { root.state.status = 'completed'; await this.saveChain(client, root.id, root.state); }
      }
    });
  }
}
