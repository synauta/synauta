// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Routes } from './route.js';
import type { Pool, PoolClient } from 'pg';
import { z } from '@hono/zod-openapi';
import { RateLimit, type BrowserAuth } from '../browser-auth.js';
import { approval, browser, generation, resolve, scope, signedIn, transaction, type Scope, type Session } from './access.js';
import { type Audit, type Subject, type Transition } from './audit.js';
import { deny, fingerprint, requireControl, type Direct, type Peer } from './direct.js';

const secret = () => randomBytes(32).toString('hex');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const target = z.strictObject({profile: z.uuid(), tab: z.uuid(), broker: fingerprint,
  unique: z.literal(true), permitted: z.literal(true), capable: z.literal(true)});
const open = z.strictObject({action: z.literal('Open'), confirmation: fingerprint});
const first = z.strictObject({ticket: fingerprint, binding: z.string().max(4096), viewer: fingerprint});
const ok = z.literal(true);
type Details = Awaited<ReturnType<typeof resolve>>;
type Preview = {scope: Scope; session: Session; details: Details; viewer: string; confirmation: string; until: number};
type Attempt = Preview & {peer: Peer; lease: string; binding: string; ids: Subject; deadline: number};
type Socket = {relay?(ticket: string): void; close(): void; onClose(stop: () => void): void};
const identity = (a: Preview) => ({owner: a.session.owner, label: a.details.label});
const matches = (a: Preview, details: Details) => requireControl(JSON.stringify(details) === JSON.stringify(a.details));
const subject = (s: Session, t: Scope): Subject =>
  ({owner: s.owner, room: t.room, instance: t.instance, correlation: randomUUID()});

// Private control component. No registration in createApp, workspaces or the relay.
export class Authority {
  #previews = new Map<string, Preview>();
  #limits = new Map<string, RateLimit>();
  #attempts = new Map<string, Attempt>();
  #watchers = new Map<string, () => void>();
  #live = new Map<string, Attempt>();
  constructor(private readonly pool: Pool, private readonly auth: BrowserAuth,
    private readonly direct: Direct, private readonly audit: Audit, private readonly routes?: Routes) {}

  #limit(owner: string, count = 20) {
    let limit = this.#limits.get(owner);
    if (!limit) {
      requireControl(this.#limits.size < 5000);
      this.#limits.set(owner, limit = new RateLimit(count, 60000));
      setTimeout(() => this.#limits.delete(owner), 60000).unref();
    }
    requireControl(limit.allow());
  }

  // POSTs are decoded only here. The room and connector cannot supply a
  // principal, a broker assertion or an owner label.
  async post(request: Request) {
    const reply = (value: unknown, status = 200) => Response.json(value, {status, headers: {'Cache-Control': 'no-store'}});
    try {
      const path = new URL(request.url).pathname;
      const s = browser(this.auth, request, path);
      const body = await request.text();
      requireControl(body.length <= 4096);
      const data = JSON.parse(body);
      if (path === '/control/revoke') {
        await this.#revoke(s, z.strictObject({lease: z.uuid()}).parse(data).lease);
        return reply(true);
      }
      if (path === '/control/card') this.#limit('card:' + s.owner, 120);
      else this.#limit(s.owner);
      if (path === '/control/audit') {
        z.strictObject({}).parse(data);
        await transaction(this.pool, c => signedIn(c, s, false));
        return reply(this.audit.forOwner(s.owner));
      }
      if (path === '/control/discard') {
        const {lease} = z.strictObject({lease: z.uuid(), action: z.literal('Discard and return')}).parse(data);
        const a = this.#live.get(lease);
        requireControl(a && a.session.owner === s.owner && a.session.session === s.session);
        await transaction(this.pool, async c => {
          matches(a, await resolve(c, s, a.scope, false));
          this.audit.check();
          requireControl((await c.query(`DELETE FROM browser_reservations WHERE owner_id=$1 AND lease=$2
            AND phase='live' AND expires>clock_timestamp()`, [s.owner, lease])).rowCount === 1);
        });
        try {
          requireControl(this.#live.has(lease));
          await a.peer.ask({type: 'discard', lease}, ok);
          this.audit.record(a.ids, 'handback');
        } finally { await this.#stop(a, 'disconnect'); }
        return reply(true);
      }
      if (path === '/control/approve') {
        const a = approval.parse(data);
        const peer = this.direct.match(a.connection, a.generation, a.fingerprint);
        requireControl(!peer.approved && peer.nonce === a.nonce && peer.until > performance.now());
        peer.approved = true;
        await peer.ask({type: 'enroll', nonce: a.nonce}, ok);
        await this.#pin(s, a.connection, peer);
        return reply(true);
      }
      if (path === '/control/remove') {
        await this.#pin(s, z.strictObject({connection: z.uuid()}).parse(data).connection);
        return reply(true);
      }
      if (path === '/control/preview') {
        const {where, viewer} = z.strictObject({where: scope, viewer: fingerprint}).parse(data);
        try {
          this.audit.check();
          const details = await transaction(this.pool, c => resolve(c, s, where, true));
          this.direct.match(where.connection, details.generation, details.fingerprint);
          const confirmation = secret();
          this.#previews.set(s.owner, {scope: where, session: s, viewer, details, confirmation, until: performance.now() + 30000});
          setTimeout(() => {
            if (this.#previews.get(s.owner)?.confirmation === confirmation) this.#previews.delete(s.owner);
          }, 30000).unref();
          return reply({confirmation, room: details.title, agent: details.agent, computer: details.computer,
            warning: 'Returning this browser can give the agent access to the signed-in account.'});
        } catch { this.audit.record(subject(s, where), 'denial'); throw deny(); }
      }
      if (path === '/control/open') {
        const {confirmation} = open.parse(data);
        const a = this.#previews.get(s.owner);
        requireControl(a && a.confirmation === confirmation && a.session.session === s.session && a.until > performance.now());
        this.#previews.delete(s.owner);
        return reply(await this.#open(a));
      }
      if (path === '/control/card') {
        const t = scope.parse(data);
        return reply(await transaction(this.pool, async c => {
          const details = await resolve(c, s, t, false);
          const row = (await c.query<{room: string; seat: string; phase: string; lease: string}>(`
            SELECT room,seat,phase,lease FROM browser_reservations WHERE owner_id=$1 AND instance=$2
            AND connection=$3 AND expires>clock_timestamp()`, [s.owner, t.instance, t.connection])).rows[0];
          if (!row) return null;
          if (row.room !== t.room || row.seat !== t.seat || row.phase !== 'live') return {busy: true};
          this.audit.check();
          return {owner: s.owner, label: details.label, lease: row.lease};
        }));
      }
      throw deny();
    } catch { return reply({error: 'unavailable'}, 403); }
  }

  async #pin(s: Session, connection: string, peer?: Peer) {
    const removed = await transaction(this.pool, async c => {
      await signedIn(c, s, true);
      const row = (await c.query<{generation: string}>(`SELECT ${generation} AS generation FROM runners r
        WHERE r.id=$1 AND r.owner_id=$2 AND ($3 OR r.status='active') FOR UPDATE`,
      [connection, s.owner, !peer])).rows[0];
      requireControl(row);
      if (peer) {
        this.audit.check();
        requireControl(peer.current() && peer.until > performance.now() && peer.generation === row.generation);
      }
      const revoked = await this.#delete(c, s.owner, connection, null);
      await c.query('DELETE FROM broker_pins WHERE owner_id=$1 AND connection=$2', [s.owner, connection]);
      if (peer) await c.query('INSERT INTO broker_pins(owner_id,connection,generation,fingerprint) VALUES($1,$2,$3,$4)',
        [s.owner, connection, row.generation, peer.pin]);
      return revoked;
    });
    this.#notify(removed);
  }
  async #delete(c: PoolClient, owner: string, connection: string | null, lease: string | null) {
    return (await c.query<Subject & {lease: string}>(`DELETE FROM browser_reservations
      WHERE owner_id=$1 AND (connection=$2 OR lease=$3) RETURNING owner_id AS owner,room,instance,correlation,lease`,
    [owner, connection, lease])).rows;
  }
  #notify(rows: (Subject & {lease: string})[]) {
    for (const {lease, ...ids} of rows) {
      const stop = this.#watchers.get(lease);
      this.#watchers.delete(lease);
      stop?.();
      try { this.audit.record(ids, 'revocation'); } catch { /* Never roll back a stop. */ }
    }
  }
  async #revoke(s: Session, lease: string) {
    const rows = await transaction(this.pool, async c => {
      await signedIn(c, s, false);
      return this.#delete(c, s.owner, null, lease);
    });
    this.#notify(rows);
  }

  async #open(a: Preview) {
    const {scope: t, session: s, details: d, viewer} = a;
    const ids = subject(s, t);
    const lease = randomUUID();
    let attempt: Attempt | undefined;
    let peer: Peer | undefined;
    try {
      this.audit.record(ids, 'open');
      matches(a, await transaction(this.pool, c => resolve(c, s, t, true)));
      peer = this.direct.match(t.connection, d.generation, d.fingerprint);
      const offer = await peer.ask({type: 'target', lease, scope: t}, target);
      requireControl(offer.broker !== viewer);
      const ticket = secret();
      const binding = JSON.stringify({protocol: 'synauta-live/1', lease, ...t, owner: s.owner,
        session: hash(s.session), generation: d.generation, pin: d.fingerprint, revision: d.revision,
        profile: offer.profile, tab: offer.tab, viewer, broker: offer.broker});
      const deadline = performance.now() + 30000;
      await transaction(this.pool, async c => {
        matches(a, await resolve(c, s, t, true));
        this.audit.check();
        await c.query('DELETE FROM browser_reservations WHERE (profile=$1 OR owner_id=$2) AND expires<=clock_timestamp()', [offer.profile, s.owner]);
        await c.query(`INSERT INTO browser_reservations(lease,profile,connection,owner_id,room,instance,seat,correlation,binding,phase,expires)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending',clock_timestamp()+interval '30 seconds')`,
        [lease, offer.profile, t.connection, s.owner, t.room, t.instance, t.seat, ids.correlation, hash(ticket + binding)]);
      });
      attempt = {...a, peer, lease, binding, ids, deadline};
      this.#attempts.set(hash(ticket), attempt);
      const pending = attempt;
      const timer = setTimeout(() => {
        if (this.#attempts.has(hash(ticket))) void this.#stop(pending, 'expiry');
      }, Math.max(0, deadline - performance.now()));
      timer.unref();
      // A pending socket never renews the grant. Detect pin changes, logout,
      // distributed revocation or an unavailable audit before the full TTL.
      let checking = false;
      const monitor = setInterval(async () => {
        if (!this.#attempts.has(hash(ticket))) { clearInterval(monitor); return; }
        if (checking) return;
        checking = true;
        try {
          await transaction(this.pool, async c => {
            matches(a, await resolve(c, s, t, true));
            this.audit.check();
            requireControl(pending.peer.current() && (await c.query(
              'SELECT lease FROM browser_reservations WHERE lease=$1 AND expires>clock_timestamp()', [lease])).rowCount);
          });
        } catch { await this.#stop(pending, 'revocation'); }
        finally { checking = false; }
      }, 1000);
      monitor.unref();
      this.#watchers.set(lease, () => {
        clearTimeout(timer);
        clearInterval(monitor);
        this.#attempts.delete(hash(ticket));
        void pending.peer.ask({type: 'stop', lease}, ok).catch(() => {});
      });
      await peer.ask({type: 'fence', binding}, ok);
      await this.#advance(attempt, 'pending', 'pending', ticket);
      return {ticket, binding};
    } catch {
      if (attempt) await this.#stop(attempt, 'denial');
      else {
        void peer?.ask({type: 'stop', lease}, ok).catch(() => {});
        this.audit.record(ids, 'denial');
      }
      throw deny();
    }
  }

  async #advance(a: Attempt, before: string, after: string, ticket: string) {
    await transaction(this.pool, async c => {
      matches(a, await resolve(c, a.session, a.scope, before !== 'live'));
      this.audit.check();
      requireControl(a.peer.current() && (before === 'live' || performance.now() < a.deadline));
      requireControl((await c.query(`UPDATE browser_reservations SET phase=$1,
        expires=CASE WHEN $1='live' THEN clock_timestamp()+interval '3 seconds' ELSE expires END
        WHERE lease=$2 AND phase=$3 AND binding=$4 AND expires>clock_timestamp()`,
      [after, a.lease, before, hash(ticket + a.binding)])).rowCount === 1);
      if (before === 'consumed') this.audit.record(a.ids, 'acquisition');
    });
  }

  // Crash leftovers have no resumable socket or grant. All reads and
  // transitions also enforce the deadline independently of this sweep.
  async sweep() {
    const rows = (await this.pool.query<Subject>(`DELETE FROM browser_reservations
      WHERE expires<=clock_timestamp() RETURNING owner_id AS owner,room,instance,correlation`)).rows;
    for (const row of rows) this.audit.record(row, 'expiry');
  }

  // The upgrade handler owns this closure. Never accept identity or a socket
  // handle in the first message. No data frames are handled on this channel.
  upgrade(request: Request, socket: Socket) {
    const s = browser(this.auth, request, '/control/viewer', true);
    this.#limit('socket:' + s.owner, 40);
    let closed = false, used = false;
    let active: Attempt | undefined;
    socket.onClose(() => {
      closed = true;
      if (active) void this.#stop(active, 'disconnect');
    });
    return async (message: unknown) => {
      try {
        requireControl(!closed && !used);
        used = true;
        const {ticket, binding, viewer} = first.parse(message);
        const a = this.#attempts.get(hash(ticket));
        requireControl(a && a.binding === binding && a.viewer === viewer && a.session.session === s.session &&
          a.session.owner === s.owner && this.auth.session(request)?.id === s.session);
        await this.#advance(a, 'pending', 'consumed', ticket);
        active = a;
        requireControl(!closed);
        if (this.routes) {
          const pending = this.#watchers.get(a.lease);
          requireControl(pending && socket.relay);
          const release = await this.routes.issue(a.scope.connection, a.details.generation, value => {
            requireControl(!closed && this.#watchers.get(a.lease) === pending);
            socket.relay!(value);
          });
          if (closed || this.#watchers.get(a.lease) !== pending) { release(); throw deny(); }
          this.#watchers.set(a.lease, () => {
            pending();
            socket.close();
            try { release(); } catch { /* Relay loss must not interrupt revocation. */ }
          });
        }
        await a.peer.ask({type: 'prove', lease: a.lease, binding}, ok);
        requireControl(!closed);
        await this.#advance(a, 'consumed', 'live', ticket);
        requireControl(!closed && this.#watchers.has(a.lease));
        this.#attempts.delete(hash(ticket));
        const stop = this.#watchers.get(a.lease)!;
        let running = false;
        const tick = async () => {
          if (running || closed) return;
          running = true;
          try {
            const challenge = await a.peer.ask({type: 'challenge', lease: a.lease}, z.union([z.uuid(), z.literal('expired')]));
            if (challenge === 'expired') { await this.#stop(a, 'expiry'); return; }
            requireControl(!closed && this.auth.session(request)?.id === s.session);
            await this.#advance(a, 'live', 'live', ticket);
            requireControl(!closed);
            await a.peer.ask({type: 'authorize', lease: a.lease, challenge, identity: identity(a)}, ok);
          } catch { await this.#stop(a, 'revocation'); }
          finally { running = false; }
        };
        const interval = setInterval(() => void tick(), 1000);
        this.#live.set(a.lease, a);
        this.#watchers.set(a.lease, () => {
          this.#live.delete(a.lease);
          clearInterval(interval);
          stop();
          if (!this.routes) socket.close();
        });
        await tick();
        requireControl(this.#watchers.has(a.lease));
        return {lease: a.lease};
      } catch {
        if (active) await this.#stop(active, 'disconnect');
        socket.close();
        throw deny();
      }
    };
  }

  async #stop(a: Attempt, why: Transition) {
    const stop = this.#watchers.get(a.lease);
    this.#watchers.delete(a.lease);
    stop?.();
    try {
      const result = await this.pool.query('DELETE FROM browser_reservations WHERE lease=$1', [a.lease]);
      if (result.rowCount) this.audit.record(a.ids, why);
    } catch { /* Local stop first. Database TTL and broker deadlines are independent. */ }
  }
}
