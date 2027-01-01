// SPDX-License-Identifier: AGPL-3.0-only
// v0.4: the CLI signs in by browser approval (`synauta login`) and then uses an
// access token. Only a hash of each token is stored; every request checks it,
// so revoking takes effect on the next request.
import { createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { AccessTokenView, type AccessTokenUpdate, type LoginApprove, LoginPolled, LoginRequestCreated, LoginRequestView, loginCode, type LoginRequestCreate } from '@synauta/contracts';
import type { z } from '@hono/zod-openapi';
import { DomainError } from './errors.js';
import type { Assistant } from './assistant.js';

const listeners = new Map<string, Set<()=>void>>();
export function onRevoked(id:string, close:()=>void) {
  const set=listeners.get(id) ?? new Set<()=>void>();
  listeners.set(id,set); set.add(close);
  return ()=>{ set.delete(close); if (!set.size) listeners.delete(id); };
}
export function closeStreams(id:string) { listeners.get(id)?.forEach(close=>close()); }
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const iso = (v: unknown) => v instanceof Date ? v.toISOString() : null;
const computerOf = (row: Record<string, unknown>) => row.computer ? {computer: row.computer} : {};
export const LOGIN_REQUEST_LIMIT = 500;
/** An assistant's token has its own prefix, so a server from before assistants never takes it for the owner's. */
const newToken = (scope: string) => (scope === 'assistant' ? 'syn_a_' : 'syn_') + randomBytes(32).toString('base64url');
const roomsSql = (token: string) => `(SELECT coalesce(array_agg(a.room_id::text ORDER BY a.added_at,a.room_id),'{}') FROM access_token_rooms a WHERE a.token_id=${token})`;
const LIVE = 'revoked_at IS NULL AND (expires_at IS NULL OR expires_at>now())';

export async function createLoginRequest(pool: Pool, input: z.infer<typeof LoginRequestCreate>) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('login_requests', 0))");
    await client.query("DELETE FROM login_requests WHERE status IN ('waiting','rejected') AND expires_at < now()-interval '24 hours'");
    if (Number((await client.query("SELECT count(*) FROM login_requests WHERE status='waiting' AND expires_at>now()")).rows[0].count) >= LOGIN_REQUEST_LIMIT) throw new DomainError('rate_limited', 429);
    if ((await client.query('SELECT 1 FROM login_requests WHERE secret_hash=$1', [input.secretHash])).rowCount) throw new DomainError('credential_already_used', 409);
    const row = (await client.query<{id: string; expires_at: Date}>("INSERT INTO login_requests(secret_hash,name,scope,computer,expires_at) VALUES ($1,$2,$3,$4,now()+interval '10 minutes') RETURNING id,expires_at", [input.secretHash, input.name, input.scope, input.computer ?? null])).rows[0]!;
    await client.query('COMMIT');
    return LoginRequestCreated.parse({id: row.id, code: loginCode(input.secretHash), expiresAt: row.expires_at.toISOString()});
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
}

/** Only the CLI holding the secret may ask. An approved request hands over its token exactly once. */
export async function pollLoginRequest(pool: Pool, id: string, secret: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const row = (await client.query<{status: string; owner_id: string | null; name: string; scope: string; computer: string | null; room_ids: string[]; start_plans: boolean; accept_work: boolean; create_rooms: Required<Assistant>['createRooms']; expires_at: Date}>("SELECT * FROM login_requests WHERE id=$1 AND secret_hash=$2 AND expires_at+interval '24 hours'>now() FOR UPDATE", [id, digest(secret)])).rows[0];
    if (!row) throw new DomainError('unauthorized', 401);
    let result: z.infer<typeof LoginPolled>;
    if (row.status === 'approved' && row.owner_id) {
      const token = newToken(row.scope);
      const issued = (await client.query<{id: string}>('INSERT INTO access_tokens(owner_id,name,token_hash,scope,start_plans,accept_work,computer,create_rooms) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id', [row.owner_id, row.name, digest(token), row.scope, row.start_plans, row.accept_work, row.computer, row.create_rooms])).rows[0]!;
      await client.query('INSERT INTO access_token_rooms(token_id,room_id) SELECT $1,id FROM rooms WHERE owner_id=$2 AND id=ANY($3::uuid[])', [issued.id, row.owner_id, row.room_ids]);
      await client.query("UPDATE login_requests SET status='delivered',token_id=$2 WHERE id=$1", [id, issued.id]);
      result = {status: 'approved', token};
    } else result = {status: row.status === 'waiting' && row.expires_at.getTime() <= Date.now() ? 'expired' : row.status as 'waiting' | 'rejected' | 'delivered'};
    await client.query('COMMIT');
    return LoginPolled.parse(result);
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
}

/** The workspace a valid, unrevoked, unexpired token belongs to. */
export async function tokenOwner(pool: Pool, token: string, resource?: string) {
  const match = resource ? `id IN (SELECT g.id FROM mcp_grants g JOIN mcp_clients c ON c.id=g.client_id WHERE g.access_hash=$1 AND g.access_until>now() AND c.resource=$2) AND scope='assistant'` : 'token_hash=$1';
  const row = (await pool.query<{id: string; owner_id: string; name: string; scope: string; start_plans: boolean; accept_work: boolean; create_rooms: Required<Assistant>['createRooms']; rooms: string[]}>(`SELECT *,${roomsSql('access_tokens.id')} AS rooms FROM access_tokens WHERE ${match} AND ${LIVE}`, resource ? [digest(token),resource] : [digest(token)])).rows[0];
  if (!row) return null;
  await pool.query("UPDATE access_tokens SET last_used_at=now() WHERE id=$1 AND (last_used_at IS NULL OR last_used_at<now()-interval '1 minute')", [row.id]);
  // The name goes into text for agents and rooms: one line, without the quotes put around it.
  const assistant: Assistant | undefined = row.scope === 'manage' ? undefined
    : {id: row.id, name: row.name.replace(/["\p{C}\s]+/gu, ' ').trim() || 'assistant', startPlans: row.start_plans, acceptWork: row.accept_work, createRooms: row.create_rooms, rooms: row.rooms};
  return {ownerId: row.owner_id, tokenId: row.id, assistant};
}
export async function mcpLive(pool:Pool,id:string,token:string) {
  return Boolean((await pool.query(`SELECT 1 FROM mcp_grants g JOIN access_tokens a USING(id)
    WHERE g.id=$1 AND g.access_hash=$2 AND g.access_until>now() AND a.revoked_at IS NULL AND a.expires_at>now()`,[id,digest(token)])).rowCount);
}
/** Whether an open stream of this token may go on: the token is live and, for an assistant, the room still its own. */
export async function tokenSees(pool: Pool, tokenId: string, roomId: string) {
  return Boolean((await pool.query(`SELECT 1 FROM access_tokens t WHERE id=$1 AND ${LIVE} AND (scope='manage' OR EXISTS (SELECT 1 FROM access_token_rooms a WHERE a.token_id=t.id AND a.room_id=$2))`, [tokenId, roomId])).rowCount);
}

/** The owner's side: approve sign-ins, list, issue and revoke tokens. */
export class AccessStore {
  constructor(private readonly pool: Pool, readonly ownerId: string) {}
  private loginView(row: Record<string, unknown>) {
    const expired = row.status === 'waiting' && (row.expires_at as Date).getTime() <= Date.now();
    return LoginRequestView.parse({id: row.id, name: row.name, code: loginCode(String(row.secret_hash)), status: expired ? 'expired' : row.status, ...row.scope === 'assistant' ? {scope: 'assistant', ...computerOf(row)} : {}, expiresAt: iso(row.expires_at), createdAt: iso(row.created_at)});
  }
  async login(id: string) {
    const row = (await this.pool.query("SELECT * FROM login_requests WHERE id=$1 AND (owner_id IS NULL OR owner_id=$2) AND expires_at+interval '24 hours'>now()", [id, this.ownerId])).rows[0];
    if (!row) throw new DomainError('login_request_not_found', 404);
    return this.loginView(row);
  }
  async decide(id: string, approve: boolean, code = '', assistant: Omit<z.infer<typeof LoginApprove>, 'code'> = {}) {
    const row = (await this.pool.query("SELECT * FROM login_requests WHERE id=$1 AND status='waiting' AND expires_at>now() AND owner_id IS NULL", [id])).rows[0];
    if (!row) throw new DomainError('login_request_not_waiting', 409);
    // The person checks that the browser shows the code the terminal shows.
    if (approve && code.replace(/[\s-]/g, '').toUpperCase() !== loginCode(String(row.secret_hash)).replace('-', '')) throw new DomainError('code_mismatch', 409);
    // An assistant gets the rooms and permissions chosen here. A page that does not know assistants names none, and
    // is refused rather than giving one the owner's whole access; another sign-in takes none.
    const chosen = Object.values(assistant).some(v => v !== undefined);
    if (approve && row.scope === 'assistant' && !assistant.rooms?.length && !assistant.createRooms) throw new DomainError('assistant_rooms_required', 409, {message: 'This sign-in is for an assistant. Choose a room or turn on Create rooms.'});
    if (approve && row.scope !== 'assistant' && chosen) throw new DomainError('not_an_assistant', 409);
    if (approve) await this.ownRooms(assistant.rooms ?? []);
    const updated = (await this.pool.query("UPDATE login_requests SET status=$2,owner_id=$3,room_ids=$4,start_plans=$5,accept_work=$6,create_rooms=$7 WHERE id=$1 AND status='waiting' RETURNING *",
      [id, approve ? 'approved' : 'rejected', this.ownerId, JSON.stringify(assistant.rooms ?? []), assistant.startPlans ?? false, assistant.acceptWork ?? false, assistant.createRooms ?? null])).rows[0];
    if (!updated) throw new DomainError('login_request_not_waiting', 409);
    return this.loginView(updated);
  }
  async ownRooms(ids: string[]) {
    if (ids.length && (await this.pool.query('SELECT 1 FROM rooms WHERE owner_id=$1 AND id=ANY($2::uuid[])', [this.ownerId, ids])).rowCount !== ids.length) throw new DomainError('room_not_found', 404);
  }
  private view(row: Record<string, unknown>, current?: string) {
    return AccessTokenView.parse({id: row.id, name: row.name, scope: row.scope, ...row.scope === 'assistant' ? {...computerOf(row), rooms: row.rooms, startPlans: row.start_plans, acceptWork: row.accept_work, createRooms: row.create_rooms} : {}, createdAt: iso(row.created_at), lastUsedAt: iso(row.last_used_at), expiresAt: iso(row.expires_at), current: row.id === current});
  }
  async list(current?: string) {
    return (await this.pool.query(`SELECT *,${roomsSql('access_tokens.id')} AS rooms FROM access_tokens WHERE owner_id=$1 AND ${LIVE} ORDER BY created_at DESC LIMIT 200`, [this.ownerId])).rows.map(r => this.view(r, current));
  }
  async create(name: string, days: number | null) {
    if (Number((await this.pool.query('SELECT count(*) FROM access_tokens WHERE owner_id=$1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>now())', [this.ownerId])).rows[0].count) >= 200) throw new DomainError('too_many_tokens', 409);
    const secret = newToken('manage');
    const row = (await this.pool.query("INSERT INTO access_tokens(owner_id,name,token_hash,expires_at) VALUES ($1,$2,$3,CASE WHEN $4::int IS NULL THEN NULL ELSE now()+make_interval(days => $4::int) END) RETURNING *", [this.ownerId, name, digest(secret), days])).rows[0]!;
    return {token: this.view(row), secret};
  }
  /** Changes an assistant's rooms and permissions; its next request sees them. */
  async update(id: string, change: z.infer<typeof AccessTokenUpdate>) {
    await this.ownRooms(change.rooms ?? []);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const found = await client.query(`UPDATE access_tokens SET start_plans=coalesce($3,start_plans),accept_work=coalesce($4,accept_work),create_rooms=CASE WHEN $5 THEN $6::jsonb ELSE create_rooms END WHERE id=$1 AND owner_id=$2 AND scope='assistant' AND ${LIVE}`, [id, this.ownerId, change.startPlans ?? null, change.acceptWork ?? null, change.createRooms !== undefined, change.createRooms ?? null]);
      if (!found.rowCount) throw new DomainError('access_token_not_found', 404);
      if (change.rooms) {
        await client.query('DELETE FROM access_token_rooms WHERE token_id=$1 AND NOT (room_id=ANY($2::uuid[]))', [id, change.rooms]);
        await client.query('INSERT INTO access_token_rooms(token_id,room_id) SELECT $1,unnest($2::uuid[]) ON CONFLICT DO NOTHING', [id, change.rooms]);
      }
      const row = (await client.query(`SELECT *,${roomsSql('access_tokens.id')} AS rooms FROM access_tokens WHERE id=$1`, [id])).rows[0];
      await client.query('COMMIT');
      return this.view(row);
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  }
  async revoke(id: string) {
    if (!(await this.pool.query('UPDATE access_tokens SET revoked_at=now() WHERE id=$1 AND owner_id=$2 AND revoked_at IS NULL', [id, this.ownerId])).rowCount) throw new DomainError('access_token_not_found', 404);
    closeStreams(id);
  }
}
