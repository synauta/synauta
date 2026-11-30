import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { MessageView, ModelView, ParticipantView, RoomLimits, RoomView, RunView } from '@synauta/contracts';
import type { Limits, Message, Model, Room, RoomParticipant, Run } from '@synauta/contracts';
import { buildContext } from './context.js';
import type { PreparedContext } from './context.js';
import { DomainError } from './errors.js';
import { routeHuman } from './routing.js';

type Row = Record<string, unknown>;
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : String(value);
const modelView = (r: Row): Model => ModelView.parse({id: r.id, name: r.name, providerRef: r.provider_ref, model: r.model, enabled: r.enabled});
const roomView = (r: Row): Room => RoomView.parse({id: r.id, title: r.title, status: r.status, mode: r.mode, limits: r.limits, createdAt: iso(r.created_at)});
const participantView = (r: Row): RoomParticipant => ParticipantView.parse({id: r.id, roomId: r.room_id, modelId: r.template_id, handle: r.handle, displayName: r.display_name, position: r.position, enabled: r.enabled});
const messageView = (r: Row): Message => MessageView.parse({id: r.id, roomId: r.room_id, seq: r.seq, authorKind: r.author_kind, author: r.author, body: r.body, replyTo: r.reply_to, runId: r.run_id, late: r.late, createdAt: iso(r.created_at)});
const runView = (r: Row): Run => RunView.parse({id: r.id, roomId: r.room_id, participantId: r.participant_id, triggerMessageId: r.trigger_message_id, chainId: r.chain_id, parentRunId: r.parent_run_id, status: r.status, contextFromSeq: r.context_from_seq, contextUptoSeq: r.context_upto_seq, usage: r.usage, metering: r.metering, errorCode: r.error_code, resultMessageId: r.result_message_id, createdAt: iso(r.created_at)});
export interface ClaimedRun { run: Run; fence: number; limits: Limits; model: Model; handle: string; context: PreparedContext }
export interface RunOutcome { status: 'succeeded' | 'failed' | 'cancelled' | 'interrupted'; text?: string; errorCode?: string; usage?: {inputTokens: number | null; outputTokens: number | null; costUsd: number | null} }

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
  async createModel(input: {name: string; providerRef: string; model: string}): Promise<Model> {
    const result = await this.pool.query<Row>('INSERT INTO participant_templates(owner_id,name,provider_ref,model) VALUES ($1,$2,$3,$4) RETURNING *', [this.ownerId, input.name, input.providerRef, input.model]);
    return modelView(result.rows[0]!);
  }
  async listModels(): Promise<Model[]> { return (await this.pool.query<Row>('SELECT * FROM participant_templates WHERE owner_id=$1 ORDER BY name,id', [this.ownerId])).rows.map(modelView); }
  async createRoom(input: {title: string; limits?: Limits | undefined}): Promise<Room> {
    const result = await this.pool.query<Row>('INSERT INTO rooms(owner_id,title,limits) VALUES ($1,$2,$3) RETURNING *', [this.ownerId, input.title, JSON.stringify(input.limits ?? RoomLimits.parse({}))]);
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
  async postMessage(roomId: string, body: string, key: string) {
    return this.transaction(async client => {
      const room = await this.room(client, roomId, true);
      const hash = createHash('sha256').update(body).digest('hex');
      const prior = (await client.query<Row>('SELECT * FROM messages WHERE room_id=$1 AND request_key=$2', [roomId, key])).rows[0];
      if (prior) {
        if (prior.request_hash !== hash) throw new DomainError('idempotency_conflict', 409);
        const priorRuns = (await client.query<Row>('SELECT * FROM runs WHERE trigger_message_id=$1 AND parent_run_id IS NULL ORDER BY queue_seq', [prior.id])).rows.map(runView);
        return {message: messageView(prior), runs: priorRuns, replayed: true};
      }
      if (room.status !== 'active') throw new DomainError('room_not_active', 409);
      const seats = (await client.query<Row>('SELECT * FROM room_participants WHERE room_id=$1 ORDER BY position,handle', [roomId])).rows.map(participantView);
      const targets = routeHuman(body, seats);
      const message = await this.append(client, roomId, 'human', 'Owner', body, {key, hash});
      const chainId = randomUUID();
      const queued: Run[] = [];
      for (const participant of targets) queued.push(await this.enqueue(client, roomId, participant.id, message.id, chainId, `${message.id}:${participant.id}`));
      return {message, runs: queued, replayed: false};
    });
  }
  async history(roomId: string, after = 0, limit = 100) {
    await this.room(this.pool, roomId);
    const result = (await this.pool.query<Row>('SELECT * FROM messages WHERE room_id=$1 AND seq>$2 ORDER BY seq LIMIT $3', [roomId, after, limit + 1])).rows.map(messageView);
    const messages = result.slice(0, limit);
    return {messages, nextAfterSeq: messages.at(-1)?.seq ?? after, hasMore: result.length > limit};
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
      return this.enqueue(client, original.roomId, original.participantId, original.triggerMessageId, randomUUID(), `retry:${this.ownerId}:${key}`, id);
    });
  }
  async claim(leaseSeconds = 30): Promise<ClaimedRun | null> {
    return this.transaction(async client => {
      const room = (await client.query<Row>(`SELECT r.* FROM rooms r WHERE r.owner_id=$1 AND r.status='active'
        AND EXISTS (SELECT 1 FROM runs q WHERE q.room_id=r.id AND q.status='queued')
        AND NOT EXISTS (SELECT 1 FROM runs a WHERE a.room_id=r.id AND a.status='running')
        ORDER BY r.created_at LIMIT 1 FOR UPDATE OF r SKIP LOCKED`, [this.ownerId])).rows[0];
      if (!room) return null;
      const queued = (await client.query<Row>("SELECT * FROM runs WHERE room_id=$1 AND status='queued' ORDER BY queue_seq LIMIT 1 FOR UPDATE", [room.id])).rows[0]!;
      const participant = (await client.query<Row>('SELECT * FROM room_participants WHERE id=$1', [queued.participant_id])).rows[0]!;
      const model = (await client.query<Row>('SELECT * FROM participant_templates WHERE id=$1', [participant.template_id])).rows[0]!;
      const trigger = messageView((await client.query<Row>('SELECT * FROM messages WHERE id=$1', [queued.trigger_message_id])).rows[0]!);
      const history = (await client.query<Row>('SELECT * FROM messages WHERE room_id=$1 AND seq<=$2 ORDER BY seq DESC LIMIT 128', [room.id, room.next_seq])).rows.reverse().map(messageView);
      const limits = RoomLimits.parse(room.limits);
      let context: PreparedContext;
      try { context = buildContext(String(room.title), Number(room.next_seq), history, trigger, limits); }
      catch (error) {
        const code = error instanceof DomainError ? error.code : 'context_unavailable';
        await client.query("UPDATE runs SET status='failed',error_code=$2,finished_at=now() WHERE id=$1", [queued.id, code]);
        await this.event(client, String(queued.id), 'failed', {code});
        await this.cancelSiblings(client, String(queued.chain_id));
        await this.append(client, String(room.id), 'system', 'System', `Run failed: ${code}.`, {runId: String(queued.id)});
        return null;
      }
      const result = await client.query<Row>(`UPDATE runs SET status='running',fencing_token=fencing_token+1,lease_expires_at=now()+$2*interval '1 second',context_from_seq=$3,context_upto_seq=$4,context_snapshot=$5 WHERE id=$1 RETURNING *`, [queued.id, leaseSeconds, context.fromSeq, context.uptoSeq, JSON.stringify(context)]);
      await client.query('UPDATE rooms SET summary=$2,summary_upto_seq=$3 WHERE id=$1', [room.id, context.summary ? JSON.stringify(context.summary) : null, context.summary ? context.uptoSeq : null]);
      await this.event(client, String(queued.id), 'running', {contextFromSeq: context.fromSeq, contextUptoSeq: context.uptoSeq});
      return {run: runView(result.rows[0]!), fence: Number(result.rows[0]!.fencing_token), limits, model: modelView(model), handle: String(participant.handle), context};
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
          await this.append(client, room.id, 'system', 'System', 'Run interrupted after its lease expired. Its outcome is unknown; an explicit retry is required.', {runId: String(run.id)});
        }
      }
      return count;
    });
  }
  async finish(claim: ClaimedRun, outcome: RunOutcome): Promise<void> {
    await this.transaction(async client => {
      await this.room(client, claim.run.roomId, true);
      const current = (await client.query<Row>('SELECT *,lease_expires_at>now() AS lease_valid FROM runs WHERE id=$1 FOR UPDATE', [claim.run.id])).rows[0]!;
      if (Number(current.fencing_token) !== claim.fence || current.result_message_id) return;
      const valid = current.status === 'running' && current.lease_valid === true;
      if (!valid) {
        if (!['running', 'interrupted'].includes(String(current.status))) return;
        if (current.status === 'running') {
          await client.query("UPDATE runs SET status='interrupted',error_code='lease_expired',finished_at=now() WHERE id=$1", [claim.run.id]);
          await this.event(client, claim.run.id, 'interrupted', {code: 'lease_expired'});
          await this.cancelSiblings(client, claim.run.chainId);
        }
        if (outcome.text) {
          const late = await this.append(client, claim.run.roomId, 'participant', claim.handle, outcome.text, {replyTo: claim.run.triggerMessageId, runId: claim.run.id, late: true});
          await client.query('UPDATE runs SET result_message_id=$2,usage=$3 WHERE id=$1', [claim.run.id, late.id, outcome.usage ? JSON.stringify(outcome.usage) : null]);
          await this.event(client, claim.run.id, 'late_result');
        }
        return;
      }
      const message = outcome.status === 'succeeded' && outcome.text ?
        await this.append(client, claim.run.roomId, 'participant', claim.handle, outcome.text, {replyTo: claim.run.triggerMessageId, runId: claim.run.id}) :
        await this.append(client, claim.run.roomId, 'system', 'System', `Run ${outcome.status}: ${outcome.errorCode ?? 'model_unavailable'}.`, {runId: claim.run.id});
      await client.query('UPDATE runs SET status=$2,usage=$3,metering=$4,error_code=$5,result_message_id=$6,finished_at=now(),lease_expires_at=NULL WHERE id=$1', [claim.run.id, outcome.status, outcome.usage ? JSON.stringify(outcome.usage) : null, outcome.usage?.costUsd != null ? 'metered' : 'unmetered', outcome.errorCode ?? null, message.id]);
      await this.event(client, claim.run.id, outcome.status, outcome.errorCode ? {code: outcome.errorCode} : {});
      if (outcome.status !== 'succeeded') await this.cancelSiblings(client, claim.run.chainId);
      // Participant prose is stored only. Routing is exclusively in postMessage().
    });
  }
}
