// SPDX-License-Identifier: AGPL-3.0-only
// A computer asks to connect with `synauta connect URL`. Until a signed-in owner
// opens it, the request belongs to no workspace, so these two calls run before
// any workspace is chosen. Approval happens in the owner's workspace (PairingStore).
import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { DeviceRequestCreated, PairingPolled, type DeviceRequestCreate } from '@synauta/contracts';
import type { z } from '@hono/zod-openapi';
import { DomainError } from './errors.js';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const fingerprint = (value: string) => value.slice(0, 16).toUpperCase().match(/.{4}/g)!.join('-');
/** Anonymous waiting requests across the whole server; a flood of them cannot grow the table without bound. */
export const DEVICE_REQUEST_LIMIT = 500;

// Call under the creation lock for this pool (anonymous or one connection).
// Only reclaim space under pressure. The connector polls every two seconds.
export async function reserveRequestSlot(client: PoolClient, runnerId: string | null) {
  const limit = runnerId === null ? DEVICE_REQUEST_LIMIT : 5;
  const waiting = `runner_id IS NOT DISTINCT FROM $1::uuid AND status='waiting' AND expires_at>now()`;
  const count = await client.query(`SELECT count(*) FROM device_requests WHERE ${waiting}`, [runnerId]);
  if (Number(count.rows[0].count) < limit) return;
  const removed = await client.query(`DELETE FROM device_requests WHERE id=(
    SELECT id FROM device_requests WHERE ${waiting}
      AND (approval_expires_at IS NULL OR approval_expires_at<=now())
      AND (last_polled_at IS NULL OR last_polled_at<now()-interval '1 minute')
    ORDER BY coalesce(last_polled_at,created_at),id LIMIT 1 FOR UPDATE
  )`, [runnerId]);
  if (!removed.rowCount) throw new DomainError('rate_limited', 429);
}

// Record authenticated activity without writing on every poll or extending the deadline.
export async function recordRequestPoll(pool: Pool, id: string) {
  await pool.query(`UPDATE device_requests SET last_polled_at=now()
    WHERE id=$1 AND status='waiting' AND expires_at>now()
      AND (last_polled_at IS NULL OR last_polled_at<now()-interval '15 seconds')`, [id]);
}

export async function createDeviceRequest(pool: Pool, input: z.infer<typeof DeviceRequestCreate>) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('device_requests', 0))");
    await client.query("DELETE FROM device_requests WHERE status<>'approved' AND expires_at < now()-interval '24 hours'");
    // The same computer asking again after a lost response gets the same request back.
    const same = (await client.query<{id: string; expires_at: Date}>('SELECT id,expires_at FROM device_requests WHERE credential_hash=$1 AND runner_id IS NULL AND device_name=$2 AND agents=$3::jsonb AND previous_agent IS NOT DISTINCT FROM $4', [input.credentialHash, input.deviceName, JSON.stringify(input.agents), input.previousAgent])).rows[0];
    if (same) {
      await client.query('COMMIT');
      return DeviceRequestCreated.parse({id: same.id, expiresAt: same.expires_at.toISOString(), fingerprint: fingerprint(input.credentialHash)});
    }
    const reused = await client.query('SELECT 1 FROM runners WHERE credential_hash=$1 OR previous_hash=$1 UNION ALL SELECT 1 FROM agent_pairings WHERE credential_hash=$1 UNION ALL SELECT 1 FROM device_requests WHERE credential_hash=$1', [input.credentialHash]);
    if (reused.rowCount) throw new DomainError('credential_already_used', 409);
    await reserveRequestSlot(client, null);
    const row = (await client.query<{id: string; expires_at: Date}>("INSERT INTO device_requests(credential_hash,device_name,agents,previous_agent,expires_at) VALUES($1,$2,$3,$4,now()+interval '24 hours') RETURNING id,expires_at",
      [input.credentialHash, input.deviceName, JSON.stringify(input.agents), input.previousAgent])).rows[0]!;
    await client.query('COMMIT');
    return DeviceRequestCreated.parse({id: row.id, expiresAt: row.expires_at.toISOString(), fingerprint: fingerprint(input.credentialHash)});
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
}

/**
 * The state of a request, asked by the computer that made it: only the holder of
 * the credential whose hash the request carries gets an answer. An approved
 * request answers with its connection for 24 hours after its deadline, so an
 * interrupted terminal can recover it; a connection since disconnected or given
 * another credential reports `disconnected` and is never reactivated by this.
 */
export async function pollDeviceRequest(pool: Pool, id: string, token: string): Promise<z.infer<typeof PairingPolled>> {
  const hash = digest(token);
  const row = (await pool.query<{status: string; expires_at: Date; runner_id: string | null; registrations: unknown; runner_status: string | null; runner_hash: string | null}>(
    `SELECT d.status,d.expires_at,p.runner_id,p.registrations,r.status AS runner_status,r.credential_hash AS runner_hash
       FROM device_requests d LEFT JOIN agent_pairings p ON p.id=d.id AND p.owner_id=d.owner_id AND p.credential_hash=d.credential_hash LEFT JOIN runners r ON r.id=p.runner_id
      WHERE d.id=$1 AND d.credential_hash=$2 AND d.runner_id IS NULL AND d.expires_at+interval '24 hours'>now()`, [id, hash])).rows[0];
  if (!row) throw new DomainError('unauthorized', 401);
  if (row.status === 'approved' && row.runner_id) {
    if (row.runner_status !== 'active' || row.runner_hash !== hash) return PairingPolled.parse({status: 'disconnected', runnerId: null, registrations: []});
    return PairingPolled.parse({status: 'approved', runnerId: row.runner_id, registrations: row.registrations});
  }
  const status = row.status === 'waiting' && row.expires_at.getTime() <= Date.now() ? 'expired' : row.status === 'rejected' ? 'rejected' : 'waiting';
  if (status === 'waiting') await recordRequestPoll(pool, id);
  return PairingPolled.parse({status, runnerId: null, registrations: []});
}
