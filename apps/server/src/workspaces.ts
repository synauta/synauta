// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { OpenAPIHono } from '@hono/zod-openapi';
import { PairingClaim, PairingPoll, DeviceRequestCreate, LoginPoll, LoginRequestCreate } from '@synauta/contracts';
import { createLoginRequest, pollLoginRequest, tokenOwner } from './access.js';
import { createDeviceRequest, pollDeviceRequest } from './device-requests.js';
import { ContitextIntegration, CONTITEXT_DEFAULT_API } from './contitext.js';
import { createApp, type AppDependencies } from './app.js';
import { BrowserAuth, RateLimit } from './browser-auth.js';
import { RoomStore } from './store.js';
import { AttachmentService } from './attachments.js';
import type { AttachmentStorage } from './attachment-storage.js';
import { RunStreams } from './live.js';
import { IdentityStore } from './identity-store.js';
import { isPairingMachineRoute } from './pairing-routes.js';
import { isRunnerRoute } from './runner-routes.js';
import { DigestStore } from './digest-store.js';
import { NotificationStore } from './notification-store.js';
import { DomainError } from './errors.js';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
/** A CLI access token (v0.4), as opposed to the owner key or a connection credential. */
const ACCESS_BEARER = /^Bearer syn_[A-Za-z0-9_-]{43}$/;
const credential = (request: Request) => request.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
async function pairingBody(request: Request): Promise<unknown> {
  const reader = request.clone().body?.getReader();
  if (!reader) throw new DomainError('invalid_request');
  const parts: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const chunk = await reader.read(); if (chunk.done) break;
      size += chunk.value.length;
      if (size > 65536) throw new DomainError('request_too_large', 413);
      parts.push(chunk.value);
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
  } finally { void reader.cancel(); }
}

/** A credential selects one owner before entering the existing scoped routes. */
export function createWorkspaces(input: Omit<AppDependencies, 'store' | 'attachments' | 'contitext'> & {
  pool: Pool; bootstrapOwner: string; storage: AttachmentStorage;
  /** Contitext API base; null turns the optional integration off. */
  contitextApiUrl?: string | null | undefined;
  /** Stored files per workspace, uploads and agent files together. Default 2 GB. */
  storageLimitBytes?: number | undefined;
}) {
  const {pool, bootstrapOwner, storage} = input;
  const origin = input.publicOrigin ?? 'http://localhost';
  // Only a remote (HTTPS) deployment can receive Contitext's sign-in redirect.
  const contitext = input.contitextApiUrl === null || !origin.startsWith('https://') ? undefined
    : new ContitextIntegration(pool, origin, input.ownerToken, input.contitextApiUrl ?? CONTITEXT_DEFAULT_API);
  const deps = {...input, ...(contitext ? {contitext} : {})};
  const auth = deps.browserAuth ?? new BrowserAuth(deps.ownerToken, origin, bootstrapOwner);
  const identities = deps.loginConfig?.oidc ? new IdentityStore(pool, deps.loginConfig.oidc, bootstrapOwner) : undefined;
  const publicApp = createApp({...deps, browserAuth: auth, ...(identities ? {resolveIdentity: identity => identities.resolve(identity)} : {})});
  const contexts = new Map<string, {app: ReturnType<typeof createApp>; store: RoomStore; attachments: AttachmentService}>();
  function context(ownerId: string) {
    let found = contexts.get(ownerId);
    if (!found) {
      const store = new RoomStore(pool, ownerId), attachments = new AttachmentService(pool, ownerId, storage, input.storageLimitBytes);
      store.contitextDefaults = Boolean(contitext);
      // Active spaces remain resident so upload locks, SSE limits and transient
      // drafts cannot be reset by cache eviction. Enrollment is operator-bounded.
      if (contexts.size >= 1000) throw new DomainError('workspace_capacity', 503);
      found = {store, attachments, app: createApp({...deps, store, attachments, browserAuth: auth, streams: new RunStreams(), registerLogin: false})};
      contexts.set(ownerId, found);
    }
    return found;
  }
  const app = new OpenAPIHono();
  const machineRate = new RateLimit(2400), pairingRate = new RateLimit(120), rejected = new RateLimit(120);
  app.all('*', async c => {
    if (!c.req.path.startsWith('/v1/')) return publicApp.fetch(c.req.raw, c.env);
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff'); c.header('Referrer-Policy', 'no-referrer');
    try {
      let ownerId: string | undefined;
      if (c.req.method === 'POST' && (c.req.path === '/v1/login-requests' || c.req.path === '/v1/login-requests/poll')) {
        // A CLI asking to sign in belongs to no workspace until an owner approves it.
        if (!pairingRate.allow()) throw new DomainError('rate_limited', 429);
        if (c.req.header('origin') && c.req.header('origin') !== origin) throw new DomainError('forbidden', 403);
        const body = await pairingBody(c.req.raw);
        if (c.req.path === '/v1/login-requests') {
          const input = LoginRequestCreate.safeParse(body); if (!input.success) throw new DomainError('invalid_request');
          return c.json(await createLoginRequest(pool, input.data), 200);
        }
        const input = LoginPoll.safeParse(body), secret = credential(c.req.raw);
        if (!input.success || !secret) throw new DomainError('unauthorized', 401);
        return c.json(await pollLoginRequest(pool, input.data.id, secret), 200);
      }
      if (c.req.method === 'POST' && (c.req.path === '/v1/device-requests' || c.req.path === '/v1/device-requests/poll')) {
        // A computer asking to connect belongs to no workspace until an owner approves it.
        if (!pairingRate.allow()) throw new DomainError('rate_limited', 429);
        if (c.req.header('origin') && c.req.header('origin') !== origin) throw new DomainError('forbidden', 403);
        const body = await pairingBody(c.req.raw);
        if (c.req.path === '/v1/device-requests') {
          const input = DeviceRequestCreate.safeParse(body); if (!input.success) throw new DomainError('invalid_request');
          return c.json(await createDeviceRequest(pool, input.data), 200);
        }
        const input = PairingPoll.safeParse(body), token = credential(c.req.raw);
        if (!input.success || !token) throw new DomainError('unauthorized', 401);
        const result = await pollDeviceRequest(pool, input.data.id, token);
        if (!('ownerId' in result)) return c.json(result, 200);
        // Approved: the request is now a pairing in that owner's workspace, with the same id.
        return context(result.ownerId).app.fetch(new Request(new URL('/v1/agent-pairings/poll', c.req.url), {method: 'POST', headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'}, body: JSON.stringify({id: input.data.id})}), c.env);
      }
      if (isPairingMachineRoute(c.req.method, c.req.path)) {
        if (!pairingRate.allow()) throw new DomainError('rate_limited', 429);
        if (c.req.header('origin') && c.req.header('origin') !== origin) throw new DomainError('forbidden', 403);
        const body = await pairingBody(c.req.raw);
        if (c.req.path.endsWith('/claim')) {
          const input = PairingClaim.safeParse(body); if (!input.success) throw new DomainError('invalid_request');
          const matches = (await pool.query<{owner_id: string}>('SELECT owner_id FROM agent_pairings WHERE code_hash=$1 LIMIT 2', [digest(input.data.code)])).rows;
          if (matches.length === 1) ownerId = matches[0]!.owner_id;
        } else {
          const input = PairingPoll.safeParse(body), token = credential(c.req.raw);
          if (!input.success || !token) throw new DomainError('unauthorized', 401);
          ownerId = (await pool.query<{owner_id: string}>('SELECT owner_id FROM agent_pairings WHERE id=$1 AND credential_hash=$2', [input.data.id, digest(token)])).rows[0]?.owner_id;
        }
      } else if (isRunnerRoute(c.req.method, c.req.path)) {
        if (!machineRate.allow()) throw new DomainError('rate_limited', 429);
        const token = credential(c.req.raw);
        if (!token) throw new DomainError('unauthorized', 401);
        const matches = (await pool.query<{owner_id: string}>("SELECT owner_id FROM runners WHERE status='active' AND (credential_hash=$1 OR (previous_hash=$1 AND previous_until>now()))", [digest(token)])).rows;
        if (matches.length === 1) ownerId = matches[0]!.owner_id;
      } else if (ACCESS_BEARER.test(c.req.header('authorization') ?? '')) {
        // A CLI access token: checked against the database on every request.
        if (!machineRate.allow()) throw new DomainError('rate_limited', 429);
        const found = await tokenOwner(pool, c.req.header('authorization')!.slice(7));
        if (!found) throw new DomainError('unauthorized', 401);
        // Tokens and sign-in approvals are managed in a signed-in browser only; a token may end itself.
        const selfRevoke = c.req.method === 'DELETE' && c.req.path === '/v1/access-tokens/current';
        if (!selfRevoke && (c.req.path.startsWith('/v1/access-tokens') || /^\/v1\/login-requests\//.test(c.req.path))) throw new DomainError('browser_required', 403);
        auth.grantToken(c.req.raw, found.ownerId, found.tokenId);
        ownerId = found.ownerId;
      } else {
        if (auth.changed(c.req.raw)) throw new DomainError('session_changed', 409);
        const denied = auth.authorize(c.req.raw);
        if (denied) throw new DomainError(denied === 401 ? 'unauthorized' : 'forbidden', denied);
        ownerId = auth.owner(c.req.raw);
      }
      if (!ownerId) throw new DomainError('unauthorized', 401);
      return context(ownerId).app.fetch(c.req.raw, c.env);
    } catch (error) {
      if (!rejected.allow()) return c.json({error: 'rate_limited'}, 429);
      if (error instanceof DomainError) return c.json({error: error.code}, error.status);
      return c.json({error: error instanceof SyntaxError ? 'invalid_request' : 'internal_error'}, error instanceof SyntaxError ? 400 : 500);
    }
  });
  return {app, auth,
    /** Restore browser sign-ins saved before a restart. */
    async restoreSessions() {
      await pool.query('DELETE FROM browser_sessions WHERE expires_at<=now() OR key_tag<>$1', [auth.keyTag]);
      await auth.attach({
        load: async () => (await pool.query<{id: string; owner_id: string | null; csrf: string; authenticated_at: Date; expires_at: Date}>('SELECT * FROM browser_sessions WHERE expires_at>now() ORDER BY expires_at DESC LIMIT 5000')).rows
          .map(row => ({id: row.id, csrf: row.csrf, authenticatedAt: row.authenticated_at.getTime(), refreshExp: row.expires_at.getTime(), ...(row.owner_id ? {ownerId: row.owner_id} : {})})),
        save: async session => { await pool.query(`INSERT INTO browser_sessions(id,owner_id,csrf,authenticated_at,expires_at,key_tag) VALUES ($1,$2,$3,$4,$5,$6)
          ON CONFLICT (id) DO UPDATE SET expires_at=EXCLUDED.expires_at`, [session.id, session.ownerId ?? null, session.csrf, new Date(session.authenticatedAt), new Date(session.refreshExp), auth.keyTag]); },
        remove: async id => { await pool.query('DELETE FROM browser_sessions WHERE id=$1', [id]); },
        exists: async id => Boolean((await pool.query('SELECT 1 FROM browser_sessions WHERE id=$1 AND expires_at>now()', [id])).rowCount),
      });
    },
    async recover() {
      for (const row of (await pool.query<{id: string}>('SELECT id FROM owners ORDER BY id')).rows) {
        await new AttachmentService(pool, row.id, storage).recover();
      }
    },
    async deliverNotifications() {
      for(const owner of (await pool.query<{id:string}>('SELECT id FROM owners ORDER BY id')).rows) {
        try {const store=new RoomStore(pool,owner.id),notifications=new NotificationStore(store,deps.notificationFactory);await new DigestStore(store,notifications).build();await notifications.approvals();}
        catch {console.error('Governance reporting unavailable; room scheduling remains independent');}
      }
      const rows=(await pool.query<{owner_id:string}>("SELECT DISTINCT owner_id FROM notification_deliveries WHERE (status='pending' AND next_attempt_at<=clock_timestamp()) OR (status='sending' AND lease_until<=clock_timestamp()) ORDER BY owner_id LIMIT 20")).rows;
      // External delivery is separate from task admission and bounded to four
      // concurrent requests, so an email timeout cannot delay another room.
      for(let i=0;i<rows.length;i+=4)await Promise.all(rows.slice(i,i+4).map(row=>new NotificationStore(new RoomStore(pool,row.owner_id),deps.notificationFactory).deliverOne()));
    },
    async maintain() {
      // Query durable owners, not signed-in contexts: schedules survive logout
      // and restart and also run before the first browser request.
      const rows = (await pool.query<{id: string}>('SELECT id FROM owners ORDER BY id')).rows;
      // P10: only owners with a decision past its room's time take defaults, found in one query.
      const due = new Set((await pool.query<{id: string}>(`SELECT w.owner_id AS id FROM work_items w JOIN rooms r ON r.id=w.room_id
          WHERE w.state='waiting_for_you' AND NOT w.paused AND r.decide_after_minutes IS NOT NULL AND w.pending->>'kind' IN ('approve_plan','turn_failed')
            AND w.updated_at <= now() - make_interval(mins => r.decide_after_minutes)
        UNION SELECT r.owner_id FROM work_plans p JOIN rooms r ON r.id=p.room_id WHERE p.state='paused' AND p.autonomy='milestones'
          AND p.briefing->>'reason'='plan_milestone' AND r.decide_after_minutes IS NOT NULL AND p.paused_at <= now() - make_interval(mins => r.decide_after_minutes)`)).rows.map(r => r.id));
      let failed = false;
      for (const row of rows) {
        try { const store = new RoomStore(pool, row.id); await store.recoverExpired(); await store.skipOffline(); await store.approvals.expireDue(); await store.approvals.resumeResolved(); await store.tasks.tick(); if (due.has(row.id)) { await store.work.takeDefaults(); await store.work.plans.takeDefaults(); } }
        catch { failed = true; }
      }
      if (failed) throw new Error('Workspace maintenance unavailable');
    }
  };
}
