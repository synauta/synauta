// SPDX-License-Identifier: AGPL-3.0-only
// v0.4: the CLI signs in by browser approval (`synauta login`) and then uses an
// access token. Only a hash of each token is stored; every request checks it,
// so revoking takes effect on the next request.
import { createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { AccessTokenView, LoginPolled, LoginRequestCreated, LoginRequestView, loginCode, type LoginRequestCreate } from '@synauta/contracts';
import type { z } from '@hono/zod-openapi';
import { DomainError } from './errors.js';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const iso = (v: unknown) => v instanceof Date ? v.toISOString() : null;
export const LOGIN_REQUEST_LIMIT = 500;
const newToken = () => 'syn_' + randomBytes(32).toString('base64url');

export async function createLoginRequest(pool: Pool, input: z.infer<typeof LoginRequestCreate>) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('login_requests', 0))");
    await client.query("DELETE FROM login_requests WHERE status IN ('waiting','rejected') AND expires_at < now()-interval '24 hours'");
    if (Number((await client.query("SELECT count(*) FROM login_requests WHERE status='waiting' AND expires_at>now()")).rows[0].count) >= LOGIN_REQUEST_LIMIT) throw new DomainError('rate_limited', 429);
    if ((await client.query('SELECT 1 FROM login_requests WHERE secret_hash=$1', [input.secretHash])).rowCount) throw new DomainError('credential_already_used', 409);
    const row = (await client.query<{id: string; expires_at: Date}>("INSERT INTO login_requests(secret_hash,name,expires_at) VALUES ($1,$2,now()+interval '10 minutes') RETURNING id,expires_at", [input.secretHash, input.name])).rows[0]!;
    await client.query('COMMIT');
    return LoginRequestCreated.parse({id: row.id, code: loginCode(input.secretHash), expiresAt: row.expires_at.toISOString()});
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
}

/** Only the CLI holding the secret may ask. An approved request hands over its token exactly once. */
export async function pollLoginRequest(pool: Pool, id: string, secret: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const row = (await client.query<{status: string; owner_id: string | null; name: string; expires_at: Date}>("SELECT * FROM login_requests WHERE id=$1 AND secret_hash=$2 AND expires_at+interval '24 hours'>now() FOR UPDATE", [id, digest(secret)])).rows[0];
    if (!row) throw new DomainError('unauthorized', 401);
    let result: z.infer<typeof LoginPolled>;
    if (row.status === 'approved' && row.owner_id) {
      const token = newToken();
      const issued = (await client.query<{id: string}>('INSERT INTO access_tokens(owner_id,name,token_hash) VALUES ($1,$2,$3) RETURNING id', [row.owner_id, row.name, digest(token)])).rows[0]!;
      await client.query("UPDATE login_requests SET status='delivered',token_id=$2 WHERE id=$1", [id, issued.id]);
      result = {status: 'approved', token};
    } else result = {status: row.status === 'waiting' && row.expires_at.getTime() <= Date.now() ? 'expired' : row.status as 'waiting' | 'rejected' | 'delivered'};
    await client.query('COMMIT');
    return LoginPolled.parse(result);
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
}

/** The workspace a valid, unrevoked, unexpired token belongs to. */
export async function tokenOwner(pool: Pool, token: string) {
  const row = (await pool.query<{id: string; owner_id: string}>('SELECT id,owner_id FROM access_tokens WHERE token_hash=$1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>now())', [digest(token)])).rows[0];
  if (!row) return null;
  await pool.query("UPDATE access_tokens SET last_used_at=now() WHERE id=$1 AND (last_used_at IS NULL OR last_used_at<now()-interval '1 minute')", [row.id]);
  return {ownerId: row.owner_id, tokenId: row.id};
}

/** The owner's side: approve sign-ins, list, issue and revoke tokens. */
export class AccessStore {
  constructor(private readonly pool: Pool, readonly ownerId: string) {}
  private loginView(row: Record<string, unknown>) {
    const expired = row.status === 'waiting' && (row.expires_at as Date).getTime() <= Date.now();
    return LoginRequestView.parse({id: row.id, name: row.name, code: loginCode(String(row.secret_hash)), status: expired ? 'expired' : row.status, expiresAt: iso(row.expires_at), createdAt: iso(row.created_at)});
  }
  async login(id: string) {
    const row = (await this.pool.query("SELECT * FROM login_requests WHERE id=$1 AND (owner_id IS NULL OR owner_id=$2) AND expires_at+interval '24 hours'>now()", [id, this.ownerId])).rows[0];
    if (!row) throw new DomainError('login_request_not_found', 404);
    return this.loginView(row);
  }
  async decide(id: string, approve: boolean, code = '') {
    const row = (await this.pool.query("SELECT * FROM login_requests WHERE id=$1 AND status='waiting' AND expires_at>now() AND owner_id IS NULL", [id])).rows[0];
    if (!row) throw new DomainError('login_request_not_waiting', 409);
    // The person checks that the browser shows the code the terminal shows.
    if (approve && code.replace(/[\s-]/g, '').toUpperCase() !== loginCode(String(row.secret_hash)).replace('-', '')) throw new DomainError('code_mismatch', 409);
    const updated = (await this.pool.query("UPDATE login_requests SET status=$2,owner_id=$3 WHERE id=$1 AND status='waiting' RETURNING *", [id, approve ? 'approved' : 'rejected', this.ownerId])).rows[0];
    if (!updated) throw new DomainError('login_request_not_waiting', 409);
    return this.loginView(updated);
  }
  private view(row: Record<string, unknown>, current?: string) {
    return AccessTokenView.parse({id: row.id, name: row.name, scope: row.scope, createdAt: iso(row.created_at), lastUsedAt: iso(row.last_used_at), expiresAt: iso(row.expires_at), current: row.id === current});
  }
  async list(current?: string) {
    return (await this.pool.query("SELECT * FROM access_tokens WHERE owner_id=$1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>now()) ORDER BY created_at DESC LIMIT 200", [this.ownerId])).rows.map(r => this.view(r, current));
  }
  async create(name: string, days: number | null) {
    if (Number((await this.pool.query('SELECT count(*) FROM access_tokens WHERE owner_id=$1 AND revoked_at IS NULL', [this.ownerId])).rows[0].count) >= 200) throw new DomainError('too_many_tokens', 409);
    const secret = newToken();
    const row = (await this.pool.query("INSERT INTO access_tokens(owner_id,name,token_hash,expires_at) VALUES ($1,$2,$3,CASE WHEN $4::int IS NULL THEN NULL ELSE now()+make_interval(days => $4::int) END) RETURNING *", [this.ownerId, name, digest(secret), days])).rows[0]!;
    return {token: this.view(row), secret};
  }
  async revoke(id: string) {
    if (!(await this.pool.query('UPDATE access_tokens SET revoked_at=now() WHERE id=$1 AND owner_id=$2 AND revoked_at IS NULL', [id, this.ownerId])).rowCount) throw new DomainError('access_token_not_found', 404);
  }
}
