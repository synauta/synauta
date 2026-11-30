import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { MessageView, ModelView, ParticipantView, RoomLimits, RoomView, RunView } from '@synauta/contracts';
import type { Limits, LimitsInput, Message, Model, Room, RoomParticipant, Run, Chain, Mode, RoomUpdate, SeatUpdate, ReplyRequest } from '@synauta/contracts';
import { attachmentView, hydrateAttachments } from './attachments.js';
import { buildContext } from './context.js';
import type { PreparedContext } from './context.js';
import { DomainError } from './errors.js';
import { routeHuman } from './routing.js';
import { ChainState } from './chains.js';
import type { ChainStateData } from './chains.js';
import type { z } from '@hono/zod-openapi';

type Row = Record<string, unknown>;
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : String(value);
const modelView = (r: Row): Model => ModelView.parse({id: r.id, name: r.name, providerRef: r.provider_ref, model: r.model, enabled: r.enabled, imageInput: r.image_input ?? false, fileInput: r.file_input ?? false, estimatedRunCostUsd: r.estimated_run_cost_usd == null ? null : Number(r.estimated_run_cost_usd)});
const roomView = (r: Row): Room => RoomView.parse({id: r.id, title: r.title, status: r.status, paused: r.paused, mode: r.mode, limits: r.limits, createdAt: iso(r.created_at)});
const participantView = (r: Row): RoomParticipant => ParticipantView.parse({id: r.id, roomId: r.room_id, modelId: r.template_id, handle: r.handle, displayName: r.display_name, position: r.position, enabled: r.enabled});
const messageView = (r: Row): Message => MessageView.parse({id: r.id, roomId: r.room_id, seq: r.seq, authorKind: r.author_kind, author: r.author, body: r.body, replyTo: r.reply_to, runId: r.run_id, late: r.late, createdAt: iso(r.created_at)});
const runView = (r: Row): Run => RunView.parse({id: r.id, roomId: r.room_id, participantId: r.participant_id, triggerMessageId: r.trigger_message_id, chainId: r.chain_id, parentRunId: r.parent_run_id, status: r.status, contextFromSeq: r.context_from_seq, contextUptoSeq: r.context_upto_seq, usage: r.usage, metering: r.metering, errorCode: r.error_code, resultMessageId: r.result_message_id, createdAt: iso(r.created_at), startedAt: r.started_at ? iso(r.started_at) : null, finishedAt: r.finished_at ? iso(r.finished_at) : null, cancelRequested: r.cancel_requested, reservedCostUsd: r.reserved_cost_usd == null ? null : Number(r.reserved_cost_usd)});
export interface ClaimedRun { run: Run; fence: number; limits: Limits; model: Model; handle: string; context: PreparedContext; collaborative: boolean }
export interface RunOutcome { status: 'succeeded' | 'failed' | 'cancelled' | 'interrupted'; text?: string; errorCode?: string; replyRequests?: z.infer<typeof ReplyRequest>[]; usage?: {inputTokens: number | null; outputTokens: number | null; costUsd: number | null} }

export async function ensureOwner(pool: Pool): Promise<string> {
  const result = await pool.query<{id: string}>("INSERT INTO owners(display_name, auth_identity) VALUES ('Owner', 'bootstrap:owner') ON CONFLICT(auth_identity) DO UPDATE SET auth_identity=EXCLUDED.auth_identity RETURNING id");
  return result.rows[0]!.id;
}
export class RoomStore {
  constructor(readonly pool: Pool, readonly ownerId: string) {}
  private async transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try { await client.query('BEGIN'); const result = await fn(client); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
  private async room(client: Pool | PoolClient, id: string, lock = false): Promise<Row> {
    const result = await client.query<Row>(`SELECT * FROM rooms WHERE id=$1 AND owner_id=$2${lock ? ' FOR UPDATE' : ''}`, [id, this.ownerId]);
    if (!result.rows[0]) throw new DomainError('room_not_found', 404);
    return result.rows[0];
  }
  private async event(client: PoolClient, runId: string, type: string, payload: object = {}) {
    await client.query('INSERT INTO run_events(run_id,type,payload) VALUES ($1,$2,$3)', [runId, type, JSON.stringify(payload)]);
  }
  private async append(client: PoolClient, roomId: string, authorKind: 'human' | 'participant' | 'system', author: string, body: string, options: {replyTo?: string; runId?: string; late?: boolean; key?: string; hash?: string} = {}): Promise<Message> {
    const next = await client.query<{next_seq: number}>('UPDATE rooms SET next_seq=next_seq+1 WHERE id=$1 RETURNING next_seq', [roomId]);
    const result = await client.query<Row>('INSERT INTO messages(room_id,seq,author_kind,author,body,reply_to,run_id,late,request_key,request_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *',
      [roomId, next.rows[0]!.next_seq, authorKind, author, body, options.replyTo ?? null, options.runId ?? null, options.late ?? false, options.key ?? null, options.hash ?? null]);
    return messageView(result.rows[0]!);
  }
  private async enqueue(client: PoolClient, roomId: string, participantId: string, trigger: string, chain: string, key: string, parent: string | null = null): Promise<Run> {
    const next = await client.query<{next_run_seq: number}>('UPDATE rooms SET next_run_seq=next_run_seq+1 WHERE id=$1 RETURNING next_run_seq', [roomId]);
    const result = await client.query<Row>('INSERT INTO runs(room_id,participant_id,trigger_message_id,chain_id,parent_run_id,idempotency_key,queue_seq) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *', [roomId, participantId, trigger, chain, parent, key, next.rows[0]!.next_run_seq]);
    const run = runView(result.rows[0]!); await this.event(client, run.id, 'queued'); return run;
  }
  async createModel(input: {name: string; providerRef: string; model: string; imageInput?: boolean; fileInput?: boolean; estimatedRunCostUsd?: number | null}): Promise<Model> {
    const result = await this.pool.query<Row>('INSERT INTO participant_templates(owner_id,name,provider_ref,model,estimated_run_cost_usd,image_input,file_input) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *', [this.ownerId, input.name, input.providerRef, input.model, input.estimatedRunCostUsd ?? null, input.imageInput ?? false, input.fileInput ?? false]);
    return modelView(result.rows[0]!);
  }
  async updateModel(id: string, patch: {imageInput?: boolean | undefined; fileInput?: boolean | undefined}): Promise<Model> {
    const result = await this.pool.query<Row>('UPDATE participant_templates SET image_input=COALESCE($3,image_input),file_input=COALESCE($4,file_input) WHERE id=$1 AND owner_id=$2 RETURNING *', [id, this.ownerId, patch.imageInput ?? null, patch.fileInput ?? null]);
    if (!result.rows[0]) throw new DomainError('model_not_found', 404);
    return modelView(result.rows[0]);
  }
  async listModels(): Promise<Model[]> { return (await this.pool.query<Row>('SELECT * FROM participant_templates WHERE owner_id=$1 ORDER BY name,id', [this.ownerId])).rows.map(modelView); }
  async createRoom(input: {title: string; limits?: LimitsInput | undefined; mode?: Mode}): Promise<Room> {
    const result = await this.pool.query<Row>('INSERT INTO rooms(owner_id,title,limits,mode) VALUES ($1,$2,$3,$4) RETURNING *', [this.ownerId, input.title, JSON.stringify(RoomLimits.parse(input.limits ?? {})), input.mode ?? 'human_only']);
    return roomView(result.rows[0]!);
  }
  async listRooms(): Promise<Room[]> { return (await this.pool.query<Row>('SELECT * FROM rooms WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 100', [this.ownerId])).rows.map(roomView); }
  async getRoom(id: string): Promise<Room> { return roomView(await this.room(this.pool, id)); }
  async addParticipant(roomId: string, input: {modelId: string; handle: string; displayName: string; position: number}): Promise<RoomParticipant> {
    return this.transaction(async client => {
      const room = await this.room(client, roomId, true);
      if (room.status !== 'active') throw new DomainError('room_not_active', 409);
      const model = await client.query('SELECT id FROM participant_templates WHERE id=$1 AND owner_id=$2 AND enabled', [input.modelId, this.ownerId]);
      if (!model.rowCount) throw new DomainError('model_not_found', 404);
      const existing = await client.query<Row>('SELECT * FROM room_participants WHERE room_id=$1', [roomId]);
      if (existing.rows.some(p => p.handle === input.handle)) throw new DomainError('handle_exists', 409);
      if (existing.rows.length >= 16) throw new DomainError('participant_limit', 409);
      const result = await client.query<Row>('INSERT INTO room_participants(room_id,template_id,handle,display_name,position) VALUES ($1,$2,$3,$4,$5) RETURNING *', [roomId, input.modelId, input.handle, input.displayName, input.position]);
      return participantView(result.rows[0]!);
    });
  }
  async participants(roomId: string): Promise<RoomParticipant[]> {
    await this.room(this.pool, roomId);
    return (await this.pool.query<Row>('SELECT * FROM room_participants WHERE room_id=$1 ORDER BY position,handle', [roomId])).rows.map(participantView);
  }
  async updateRoom(id: string, patch: RoomUpdate): Promise<Room> {
    return this.transaction(async client => {
      const current = await this.room(client, id, true);
      const result = await client.query<Row>('UPDATE rooms SET title=$2,mode=$3,limits=$4,paused=$5,status=$6 WHERE id=$1 RETURNING *',
        [id, patch.title ?? current.title, patch.mode ?? current.mode, JSON.stringify(patch.limits ?? current.limits), patch.paused ?? current.paused, patch.status ?? current.status]);
      if (patch.limits) {
        const roots = await client.query<Row>("SELECT * FROM runs WHERE room_id=$1 AND chain_state->>'status' IN ('active','paused')", [id]);
        for (const row of roots.rows) {
          const root = {id: String(row.id), state: ChainState.parse(row.chain_state)};
          const prior = root.state.limits;
          const next = {...prior};
          for (const key of Object.keys(next) as (keyof Limits)[]) next[key] = Math.min(prior[key], patch.limits[key]);
          if (JSON.stringify(prior) === JSON.stringify(next)) continue;
          root.state.limits = next; await this.saveChain(client, root.id, root.state);
          await this.event(client, root.id, 'limits_tightened', {limits: next});
          const costs = await this.costs(client, String(row.chain_id));
          const running = await client.query("SELECT id FROM runs WHERE chain_id=$1 AND status='running'", [row.chain_id]);
          const exceeded = root.state.followups > next.maxFollowups || root.state.invocations > next.maxInvocations ||
            costs.spent + costs.reserved - root.state.costBase > next.maxChainCostUsd + 1e-9 || Date.now() - Date.parse(root.state.startedAt) >= next.maxChainSeconds * 1000;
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
      return participantView((await client.query<Row>('UPDATE room_participants SET display_name=$3,position=$4,enabled=$5 WHERE id=$1 AND room_id=$2 RETURNING *',
        [id, roomId, patch.displayName ?? seat.display_name, patch.position ?? seat.position, patch.enabled ?? seat.enabled])).rows[0]!);
    });
  }
  private async chain(client: PoolClient, id: string, room: Row): Promise<{id: string; state: ChainStateData}> {
    const root = (await client.query<Row>('SELECT * FROM runs WHERE chain_id=$1 AND room_id=$2 ORDER BY queue_seq LIMIT 1', [id, room.id])).rows[0];
    if (!root) throw new DomainError('chain_not_found', 404);
    let state: ChainStateData;
    if (root.chain_state) state = ChainState.parse(root.chain_state);
    else {
      state = {status: 'active', reason: null, mode: room.mode as Mode, limits: RoomLimits.parse(room.limits), startedAt: new Date().toISOString(), followups: 0, invocations: 0, costBase: 0, pending: []};
      await this.saveChain(client, String(root.id), state);
    }
    return {id: String(root.id), state};
  }
  private async saveChain(client: PoolClient, root: string, state: ChainStateData) {
    await client.query('UPDATE runs SET chain_state=$2 WHERE id=$1', [root, JSON.stringify(state)]);
  }
  private async costs(client: Pool | PoolClient, chain: string) {
    const row = (await client.query<{spent: string; reserved: string; unknown: boolean}>(`SELECT
      COALESCE(sum(COALESCE((usage->>'costUsd')::numeric,reserved_cost_usd,0)) FILTER (WHERE status<>'running'),0) AS spent,
      COALESCE(sum(COALESCE(reserved_cost_usd,0)) FILTER (WHERE status='running'),0) AS reserved,
      COALESCE(bool_or(started_at IS NOT NULL AND (usage->>'costUsd') IS NULL),false) AS unknown
      FROM runs WHERE chain_id=$1`, [chain])).rows[0]!;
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
  private async pauseChain(client: PoolClient, root: {id: string; state: ChainStateData}, roomId: string, reason: string) {
    if (root.state.status === 'stopped') return;
    if (root.state.status !== 'paused') {
      await this.append(client, roomId, 'system', 'System', `Chain paused: ${reason}. Continue explicitly grants another allowance.`, {runId: root.id});
      await this.event(client, root.id, 'chain_paused', {reason});
    }
    root.state.status = 'paused'; root.state.reason = reason;
    await this.saveChain(client, root.id, root.state);
  }
  private async stopLocked(client: PoolClient, id: string, room: Row, reason: string) {
    const root = await this.chain(client, id, room);
    if (root.state.status === 'stopped') return;
    root.state.status = 'stopped'; root.state.reason = reason; root.state.pending = [];
    await this.saveChain(client, root.id, root.state);
    await client.query("UPDATE runs SET cancel_requested=true WHERE chain_id=$1 AND status='running'", [id]);
    await this.cancelSiblings(client, id);
    await this.event(client, root.id, 'chain_stopped', {reason});
    await this.append(client, String(room.id), 'system', 'System', `Chain stopped: ${reason}. Cancellation of an in-flight provider request is best effort.`, {runId: root.id});
  }
  async stopChain(roomId: string, id: string) {
    await this.transaction(async client => { const room = await this.room(client, roomId, true); await this.stopLocked(client, id, room, 'owner_stopped'); });
  }
  async stopRun(id: string) { const run = await this.getRun(id); await this.stopChain(run.roomId, run.chainId); return this.getRun(id); }
  async cancellationRequested(claim: ClaimedRun): Promise<boolean> {
    const result = await this.pool.query<{cancel_requested: boolean}>('SELECT cancel_requested FROM runs WHERE id=$1 AND fencing_token=$2', [claim.run.id, claim.fence]);
    return result.rows[0]?.cancel_requested === true;
  }
  private async admitPending(client: PoolClient, room: Row, chainId: string, root: {id: string; state: ChainStateData}) {
    if (root.state.mode !== 'collaborative' || room.mode !== 'collaborative') { root.state.pending = []; await this.saveChain(client, root.id, root.state); return; }
    while (root.state.pending.length) {
      if (root.state.followups >= root.state.limits.maxFollowups) {
        // Finish already admitted turns before pausing the remaining requests.
        const queued = await client.query("SELECT id FROM runs WHERE chain_id=$1 AND status='queued' LIMIT 1", [chainId]);
        if (!queued.rowCount) await this.pauseChain(client, root, String(room.id), 'followup_limit');
        else await this.saveChain(client, root.id, root.state);
        return;
      }
      const pending = root.state.pending.shift()!;
      const seat = (await client.query<{id: string}>(`SELECT p.id FROM room_participants p JOIN participant_templates t ON t.id=p.template_id
        WHERE p.room_id=$1 AND p.handle=$2 AND p.enabled AND t.enabled AND t.owner_id=$3`, [room.id, pending.request.target, this.ownerId])).rows[0];
      if (!seat) { await this.event(client, pending.parentId, 'reply_request_rejected', {target: pending.request.target, code: 'participant_unavailable'}); continue; }
      const count = root.state.followups++;
      const run = await this.enqueue(client, String(room.id), seat.id, pending.triggerId, chainId, `followup:${pending.parentId}:${root.state.startedAt}:${count}`, pending.parentId);
      await this.event(client, run.id, 'reply_requested', {target: pending.request.target, reason: pending.request.reason});
    }
    await this.saveChain(client, root.id, root.state);
  }
  async continueChain(roomId: string, id: string, key: string) {
    await this.transaction(async client => {
      const room = await this.room(client, roomId, true);
      const root = await this.chain(client, id, room);
      const prior = await client.query('SELECT id FROM run_events WHERE run_id=$1 AND type=$2 AND payload->>\'requestKey\'=$3', [root.id, 'chain_continued', key]);
      if (prior.rowCount) return;
      if (room.status !== 'active' || root.state.status !== 'paused') throw new DomainError('chain_not_paused', 409);
      const costs = await this.costs(client, id);
      root.state = {...root.state, status: 'active', reason: null, followups: 0, invocations: 0, costBase: costs.spent + costs.reserved, limits: RoomLimits.parse(room.limits), startedAt: new Date().toISOString()};
      await this.admitPending(client, room, id, root);
      const queued = await client.query("SELECT id FROM runs WHERE chain_id=$1 AND status IN ('queued','running') LIMIT 1", [id]);
      if (!queued.rowCount && !root.state.pending.length) { root.state.status = 'completed'; await this.saveChain(client, root.id, root.state); }
      await this.event(client, root.id, 'chain_continued', {requestKey: key, limits: root.state.limits});
      await this.append(client, roomId, 'system', 'System', root.state.status === 'completed' ? 'Chain closed: no queued work remains. Failed calls require an explicit retry.' : 'The owner continued this chain with a new allowance.', {runId: root.id});
    });
  }
  async postMessage(roomId: string, body: string, key: string, attachmentIds: string[] = []) {
    return this.transaction(async client => {
      const room = await this.room(client, roomId, true);
      const hash = createHash('sha256').update(attachmentIds.length ? JSON.stringify({body, attachmentIds}) : body).digest('hex');
      const prior = (await client.query<Row>('SELECT * FROM messages WHERE room_id=$1 AND request_key=$2', [roomId, key])).rows[0];
      if (prior) {
        if (prior.request_hash !== hash) throw new DomainError('idempotency_conflict', 409);
        const priorRuns = (await client.query<Row>('SELECT * FROM runs WHERE trigger_message_id=$1 AND parent_run_id IS NULL ORDER BY queue_seq', [prior.id])).rows.map(runView);
        return {message: (await hydrateAttachments(client, [messageView(prior)]))[0]!, runs: priorRuns, replayed: true};
      }
      if (room.status !== 'active') throw new DomainError('room_not_active', 409);
      const seats = (await client.query<Row>('SELECT * FROM room_participants WHERE room_id=$1 ORDER BY position,handle', [roomId])).rows.map(participantView);
      const targets = routeHuman(body, seats);
      if (attachmentIds.length > 8 || new Set(attachmentIds).size !== attachmentIds.length) throw new DomainError('invalid_attachments');
      const files = attachmentIds.length ? (await client.query<Row>("SELECT * FROM attachments WHERE id=ANY($1::uuid[]) AND owner_id=$2 AND room_id=$3 AND message_id IS NULL AND state='ready' FOR UPDATE", [attachmentIds, this.ownerId, roomId])).rows : [];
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
  }
  async history(roomId: string, after = 0, limit = 100) {
    await this.room(this.pool, roomId);
    const result = (await this.pool.query<Row>('SELECT * FROM messages WHERE room_id=$1 AND seq>$2 ORDER BY seq LIMIT $3', [roomId, after, limit + 1])).rows.map(messageView);
    const messages = await hydrateAttachments(this.pool, result.slice(0, limit));
    return {messages, nextAfterSeq: messages.at(-1)?.seq ?? after, hasMore: result.length > limit};
  }
  async exportSnapshot(roomId: string) {
    return this.transaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const room = roomView(await this.room(client, roomId));
      const participants = (await client.query<Row>('SELECT * FROM room_participants WHERE room_id=$1 ORDER BY position,handle', [roomId])).rows.map(participantView);
      const messages = (await client.query<Row>('SELECT * FROM messages WHERE room_id=$1 ORDER BY seq', [roomId])).rows.map(messageView);
      const runs = (await client.query<Row>('SELECT * FROM runs WHERE room_id=$1 ORDER BY queue_seq', [roomId])).rows.map(runView);
      return {room, participants, messages: await hydrateAttachments(client, messages), runs};
    });
  }
  async listRuns(roomId: string): Promise<Run[]> { await this.room(this.pool, roomId); return (await this.pool.query<Row>('SELECT * FROM runs WHERE room_id=$1 ORDER BY queue_seq DESC LIMIT 100', [roomId])).rows.map(runView); }
  async getRun(id: string): Promise<Run> {
    const result = await this.pool.query<Row>('SELECT runs.* FROM runs JOIN rooms ON rooms.id=runs.room_id WHERE runs.id=$1 AND rooms.owner_id=$2', [id, this.ownerId]);
    if (!result.rows[0]) throw new DomainError('run_not_found', 404); return runView(result.rows[0]);
  }
  async retry(id: string, key: string): Promise<Run> {
    const original = await this.getRun(id);
    return this.transaction(async client => {
      // Retry keys are owner-scoped, so different room locks alone cannot serialize collisions.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`retry:${this.ownerId}:${key}`]);
      const room = await this.room(client, original.roomId, true);
      const prior = (await client.query<Row>('SELECT * FROM runs WHERE idempotency_key=$1', [`retry:${this.ownerId}:${key}`])).rows[0];
      if (prior) { if (prior.parent_run_id !== id) throw new DomainError('idempotency_conflict', 409); return runView(prior); }
      const current = (await client.query<Row>('SELECT * FROM runs WHERE id=$1 FOR UPDATE', [id])).rows[0]!;
      if (!['failed', 'interrupted', 'cancelled'].includes(String(current.status))) throw new DomainError('run_not_retryable', 409);
      if (room.status !== 'active') throw new DomainError('room_not_active', 409);
      // An explicit retry is a new human-authorized chain; it never replays sibling runs.
      const run = await this.enqueue(client, original.roomId, original.participantId, original.triggerMessageId, randomUUID(), `retry:${this.ownerId}:${key}`, id);
      await this.chain(client, run.chainId, room);
      return run;
    });
  }
  async claim(leaseSeconds = 30): Promise<ClaimedRun | null> {
    return this.transaction(async client => {
      const room = (await client.query<Row>(`SELECT r.* FROM rooms r WHERE r.owner_id=$1 AND r.status='active' AND NOT r.paused
        AND EXISTS (SELECT 1 FROM runs q WHERE q.room_id=r.id AND q.status='queued' AND NOT EXISTS (SELECT 1 FROM runs root WHERE root.chain_id=q.chain_id AND root.chain_state->>'status' IN ('paused','stopped')))
        AND NOT EXISTS (SELECT 1 FROM runs a WHERE a.room_id=r.id AND a.status='running')
        ORDER BY r.created_at LIMIT 1 FOR UPDATE OF r SKIP LOCKED`, [this.ownerId])).rows[0];
      if (!room) return null;
      const queued = (await client.query<Row>("SELECT q.* FROM runs q WHERE q.room_id=$1 AND q.status='queued' AND NOT EXISTS (SELECT 1 FROM runs root WHERE root.chain_id=q.chain_id AND root.chain_state->>'status' IN ('paused','stopped')) ORDER BY q.queue_seq LIMIT 1 FOR UPDATE", [room.id])).rows[0]!;
      const participant = (await client.query<Row>('SELECT * FROM room_participants WHERE id=$1', [queued.participant_id])).rows[0]!;
      const model = (await client.query<Row>('SELECT * FROM participant_templates WHERE id=$1', [participant.template_id])).rows[0]!;
      const root = await this.chain(client, String(queued.chain_id), room);
      const costs = await this.costs(client, String(queued.chain_id));
      const estimate = model.estimated_run_cost_usd == null ? null : Number(model.estimated_run_cost_usd);
      const remainingSeconds = root.state.limits.maxChainSeconds - (Date.now() - Date.parse(root.state.startedAt)) / 1000;
      const reason = remainingSeconds <= 0 ? 'chain_duration_limit' : root.state.invocations >= root.state.limits.maxInvocations ? 'invocation_limit' :
        costs.spent + costs.reserved - root.state.costBase + (estimate ?? 0) > root.state.limits.maxChainCostUsd + 1e-9 ? 'cost_limit' : null;
      if (reason) { await this.pauseChain(client, root, String(room.id), reason); return null; }
      if (!participant.enabled || !model.enabled) {
        await client.query("UPDATE runs SET status='cancelled',error_code='participant_unavailable',finished_at=now() WHERE id=$1", [queued.id]);
        await this.event(client, String(queued.id), 'cancelled', {code: 'participant_unavailable'});
        await this.cancelSiblings(client, String(queued.chain_id));
        root.state.status = 'stopped'; root.state.reason = 'participant_unavailable'; root.state.pending = []; await this.saveChain(client, root.id, root.state);
        return null;
      }
      const trigger = messageView((await client.query<Row>('SELECT * FROM messages WHERE id=$1', [queued.trigger_message_id])).rows[0]!);
      const history = (await client.query<Row>('SELECT * FROM messages WHERE room_id=$1 AND seq<=$2 ORDER BY seq DESC LIMIT 128', [room.id, room.next_seq])).rows.reverse().map(messageView);
      const limits = {...root.state.limits, maxRunSeconds: Math.max(0.01, Math.min(root.state.limits.maxRunSeconds, remainingSeconds))};
      let context: PreparedContext;
      try {
        context = buildContext(String(room.title), Number(room.next_seq), await hydrateAttachments(client, history), (await hydrateAttachments(client, [trigger]))[0]!, limits);
        context.participants = (await client.query<{handle: string}>('SELECT handle FROM room_participants WHERE room_id=$1 AND enabled ORDER BY position,handle', [room.id])).rows.map(seat => seat.handle);
        if (Buffer.byteLength(JSON.stringify(context)) > Math.min(64000, limits.maxInputTokens - 2048)) throw new DomainError('context_budget_exceeded');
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
      const result = await client.query<Row>(`UPDATE runs SET status='running',fencing_token=fencing_token+1,lease_expires_at=now()+$2*interval '1 second',context_from_seq=$3,context_upto_seq=$4,context_snapshot=$5,started_at=now(),reserved_cost_usd=$6 WHERE id=$1 RETURNING *`, [queued.id, leaseSeconds, context.fromSeq, context.uptoSeq, JSON.stringify(context), estimate]);
      await client.query('UPDATE rooms SET summary=$2,summary_upto_seq=$3 WHERE id=$1', [room.id, context.summary ? JSON.stringify(context.summary) : null, context.summary ? context.uptoSeq : null]);
      root.state.invocations++; await this.saveChain(client, root.id, root.state);
      await this.event(client, String(queued.id), 'running', {contextFromSeq: context.fromSeq, contextUptoSeq: context.uptoSeq});
      return {run: runView(result.rows[0]!), fence: Number(result.rows[0]!.fencing_token), limits, model: modelView(model), handle: String(participant.handle), context, collaborative: root.state.mode === 'collaborative' && room.mode === 'collaborative'};
    });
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
      const expiredRooms = await client.query<{id: string}>(`SELECT r.id FROM rooms r WHERE r.owner_id=$1 AND EXISTS (SELECT 1 FROM runs a WHERE a.room_id=r.id AND a.status='running' AND a.lease_expires_at<=now()) FOR UPDATE OF r SKIP LOCKED`, [this.ownerId]);
      let count = 0;
      for (const room of expiredRooms.rows) {
        const expired = await client.query<Row>("UPDATE runs SET status='interrupted',error_code='lease_expired',finished_at=now() WHERE room_id=$1 AND status='running' AND lease_expires_at<=now() RETURNING *", [room.id]);
        for (const run of expired.rows) {
          count++;
          await this.event(client, String(run.id), 'interrupted', {code: 'lease_expired'});
          await this.cancelSiblings(client, String(run.chain_id));
          const root = await this.chain(client, String(run.chain_id), await this.room(client, room.id));
          root.state.status = 'stopped'; root.state.reason = 'lease_expired'; root.state.pending = []; await this.saveChain(client, root.id, root.state);
          await this.append(client, room.id, 'system', 'System', 'Run interrupted after its lease expired. Its outcome is unknown; an explicit retry is required.', {runId: String(run.id)});
        }
      }
      return count;
    });
  }
  async finish(claim: ClaimedRun, outcome: RunOutcome): Promise<void> {
    await this.transaction(async client => {
      const room = await this.room(client, claim.run.roomId, true);
      const current = (await client.query<Row>('SELECT *,lease_expires_at>now() AS lease_valid FROM runs WHERE id=$1 FOR UPDATE', [claim.run.id])).rows[0]!;
      if (Number(current.fencing_token) !== claim.fence || current.result_message_id) return;
      const root = await this.chain(client, claim.run.chainId, room);
      if (current.cancel_requested && current.status === 'running') {
        const result = outcome.text ? await this.append(client, claim.run.roomId, 'participant', claim.handle, outcome.text, {replyTo: claim.run.triggerMessageId, runId: claim.run.id, late: true}) :
          await this.append(client, claim.run.roomId, 'system', 'System', 'Run cancelled by the owner.', {runId: claim.run.id});
        await client.query("UPDATE runs SET status='cancelled',error_code=$5,usage=$2,metering=$3,result_message_id=$4,finished_at=now(),lease_expires_at=NULL WHERE id=$1", [claim.run.id, outcome.usage ? JSON.stringify(outcome.usage) : null, outcome.usage?.costUsd != null ? 'metered' : 'unmetered', result.id, root.state.reason ?? 'owner_stopped']);
        await this.event(client, claim.run.id, outcome.text ? 'late_result' : 'cancelled');
        return;
      }
      const valid = current.status === 'running' && current.lease_valid === true;
      if (!valid) {
        if (!['running', 'interrupted'].includes(String(current.status))) return;
        if (current.status === 'running') {
          await client.query("UPDATE runs SET status='interrupted',error_code='lease_expired',finished_at=now() WHERE id=$1", [claim.run.id]);
          await this.event(client, claim.run.id, 'interrupted', {code: 'lease_expired'});
          await this.cancelSiblings(client, claim.run.chainId);
          root.state.status = 'stopped'; root.state.reason = 'lease_expired'; root.state.pending = []; await this.saveChain(client, root.id, root.state);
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
        await this.append(client, claim.run.roomId, 'system', 'System', `Run ${outcome.status}: ${outcome.errorCode ?? 'model_unavailable'}.`, {runId: claim.run.id});
      await client.query('UPDATE runs SET status=$2,usage=$3,metering=$4,error_code=$5,result_message_id=$6,finished_at=now(),lease_expires_at=NULL WHERE id=$1', [claim.run.id, outcome.status, outcome.usage ? JSON.stringify(outcome.usage) : null, outcome.usage?.costUsd != null ? 'metered' : 'unmetered', outcome.errorCode ?? null, message.id]);
      await this.event(client, claim.run.id, outcome.status, outcome.errorCode ? {code: outcome.errorCode} : {});
      if (outcome.status !== 'succeeded') { await this.cancelSiblings(client, claim.run.chainId); root.state.pending = []; }
      if (outcome.status === 'succeeded' && root.state.status === 'active' && claim.collaborative && room.mode === 'collaborative') {
        for (const request of (outcome.replyRequests ?? []).slice(0, 16)) {
          if (root.state.pending.length < 32) root.state.pending.push({request, parentId: claim.run.id, triggerId: message.id});
          else await this.event(client, claim.run.id, 'reply_request_rejected', {target: request.target, code: 'pending_limit'});
        }
        await this.admitPending(client, room, claim.run.chainId, root);
      }
      const costs = await this.costs(client, claim.run.chainId);
      if (root.state.status === 'active' && costs.spent + costs.reserved - root.state.costBase > root.state.limits.maxChainCostUsd + 1e-9) await this.pauseChain(client, root, claim.run.roomId, 'cost_overrun');
      if (root.state.status === 'active' && ['run_timeout','output_limit_exceeded','input_limit_exceeded'].includes(outcome.errorCode ?? '')) await this.pauseChain(client, root, claim.run.roomId, outcome.errorCode!);
      if (root.state.status === 'active') {
        const pending = await client.query("SELECT id FROM runs WHERE chain_id=$1 AND status IN ('queued','running') LIMIT 1", [claim.run.chainId]);
        if (!pending.rowCount) { root.state.status = 'completed'; await this.saveChain(client, root.id, root.state); }
      }
    });
  }
}
