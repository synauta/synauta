// SPDX-License-Identifier: AGPL-3.0-only
import type { Pool, PoolClient } from 'pg';
import { z } from '@hono/zod-openapi';
import type { BrowserAuth } from '../browser-auth.js';
import { deny, requireControl, fingerprint } from './direct.js';

export const scope = z.strictObject({
  room: z.uuid(), seat: z.uuid(), instance: z.uuid(), connection: z.uuid(), question: z.uuid().nullable()
});
export type Scope = z.infer<typeof scope>;
export type Session = {owner: string; session: string; tag: string; authenticatedAt: number; exp: number};
export const approval = z.strictObject({
  action: z.literal('Approve'), connection: z.uuid(), generation: z.string().regex(/^\d{1,20}$/),
  fingerprint, nonce: z.uuid()
});

export function browser(auth: BrowserAuth, request: Request, path: string, upgrade = false): Session {
  const session = auth.session(request);
  requireControl(auth.secure && request.url === auth.origin + path && auth.sameOrigin(request) &&
    request.method === (upgrade ? 'GET' : 'POST') && !request.headers.has('authorization') &&
    !auth.tokenId(request) && !auth.authorize(request) && session?.ownerId);
  requireControl(upgrade ? request.headers.get('upgrade')?.toLowerCase() === 'websocket'
    : request.headers.get('content-type') === 'application/json');
  return {owner: session.ownerId, session: session.id, tag: auth.keyTag,
    authenticatedAt: session.authenticatedAt, exp: session.exp};
}

export async function transaction<T>(pool: Pool, action: (c: PoolClient) => Promise<T>) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SET LOCAL statement_timeout = '1500ms'");
    const result = await action(c);
    await c.query('COMMIT');
    return result;
  } catch {
    await c.query('ROLLBACK');
    throw deny();
  } finally { c.release(); }
}

// The server's clock sets authenticated_at and the database's clock checks it.
// Allow for a database clock that is slightly behind, or a new sign-in is refused.
export async function signedIn(c: PoolClient, s: Session, fresh: boolean) {
  requireControl(s.exp > Date.now() && (await c.query(`SELECT id FROM browser_sessions
    WHERE owner_id=$1 AND id=$2 AND key_tag=$3 AND expires_at>clock_timestamp()
    AND authenticated_at=to_timestamp($4::double precision/1000)
    AND authenticated_at<=clock_timestamp()+interval '5 seconds'
    AND (NOT $5 OR authenticated_at>clock_timestamp()-interval '5 minutes') FOR SHARE`,
  [s.owner, s.session, s.tag, s.authenticatedAt, fresh])).rowCount);
}

// Use the server's rotation timestamp at full PostgreSQL precision. A connection
// takeover reuses the runner id but changes this generation.
export const generation = '(extract(epoch from r.rotated_at)*1000000)::bigint::text';
export async function resolve(c: PoolClient, s: Session, t: Scope, fresh: boolean) {
  await signedIn(c, s, fresh);
  const row = (await c.query<{generation: string; fingerprint: string; revision: string;
    label: string; title: string; agent: string; computer: string}>(`
    SELECT b.generation,b.fingerprint,b.revision,o.display_name AS label,
      m.title,p.display_name AS agent,r.name AS computer
    FROM owners o JOIN rooms m ON m.owner_id=o.id JOIN room_participants p ON p.room_id=m.id
    JOIN participant_templates t ON t.id=p.template_id AND t.owner_id=o.id
    JOIN runners r ON t.execution_target='runner:'||r.id::text AND r.owner_id=o.id
    JOIN broker_pins b ON b.connection=r.id AND b.owner_id=o.id AND b.generation=${generation}
    WHERE o.id=$1 AND m.id=$2 AND p.id=$3 AND t.id=$4 AND r.id=$5 AND m.status='active'
      AND NOT m.paused AND p.enabled AND t.enabled AND t.kind='agent' AND t.adapter='external-agent'
      AND r.status='active' AND r.last_heartbeat>clock_timestamp()-interval '45 seconds'
      AND (SELECT count(*) FROM jsonb_array_elements(r.instances) a WHERE a->>'id'=t.id::text)=1
    FOR SHARE`, [s.owner, t.room, t.seat, t.instance, t.connection])).rows[0];
  requireControl(row);
  if (t.question) requireControl((await c.query(`SELECT w.id FROM work_turns w JOIN work_items i ON i.id=w.work_item_id
    WHERE w.id=$1 AND w.participant_id=$2 AND w.state='done' AND w.result->>'type'='question'
      AND i.owner_id=$3 AND i.room_id=$4 AND i.state='waiting_for_you' AND i.pending->>'kind'='question'
      AND w.id=(SELECT id FROM work_turns WHERE work_item_id=i.id ORDER BY created_at DESC,id DESC LIMIT 1)
    FOR SHARE`, [t.question, t.seat, s.owner, t.room])).rowCount);
  return row;
}
