// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Assistant } from './assistant.js';

/** `id` is the SHA-256 of the cookie value; the cookie value itself is never stored. */
interface BrowserSession { id: string; exp: number; csrf: string; refreshExp: number; authenticatedAt: number; ownerId?: string; saving?: Promise<boolean> | undefined }
export type StoredSession = Omit<BrowserSession, 'exp' | 'saving'>;
/** Durable sign-ins, so a restart or deployment does not sign everyone out. */
export interface SessionPersistence {
  load(): Promise<StoredSession[]>;
  save(session: StoredSession): Promise<void>;
  remove(id: string): Promise<void>;
  exists(id: string): Promise<boolean>;
}
const COOKIE = 'synauta_session';
const ACCESS_MS = 15 * 60 * 1000;
/** A sign-in lasts 30 days from its last use, and never more than 90 days. */
const IDLE_MS = 30 * 24 * 60 * 60 * 1000;
const ABSOLUTE_MS = 90 * 24 * 60 * 60 * 1000;
const CACHE_LIMIT = 5000;
const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');
export const equal = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
export function readCookie(request: Request, name: string) {
  return request.headers.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(`${name}=`))?.slice(name.length + 1);
}
export class RateLimit {
  private count = 0;
  private resetAt = 0;
  constructor(private readonly limit: number, private readonly windowMs = 60000) {}
  allow() {
    if (Date.now() >= this.resetAt) { this.count = 0; this.resetAt = Date.now() + this.windowMs; }
    return ++this.count <= this.limit;
  }
}

// Sessions carry a server-selected owner. With persistence attached, only a
// hash of each cookie is written to PostgreSQL; provider secrets and GitHub
// access tokens never are. A restored session must renew (and is checked
// against the database) before its first use.
export class BrowserAuth {
  private readonly sessions = new Map<string, BrowserSession>();
  /** Requests the router authenticated with a CLI access token. Only server code can add to it; no header can. */
  private readonly tokens = new WeakMap<Request, {ownerId: string; tokenId: string; assistant?: Assistant | undefined}>();
  grantToken(request: Request, ownerId: string, tokenId: string, assistant?: Assistant) { this.tokens.set(request, {ownerId, tokenId, assistant}); }
  tokenId(request: Request) { return this.tokens.get(request)?.tokenId; }
  /** The assistant whose token this request used (v0.4.4). */
  assistant(request: Request) { return this.tokens.get(request)?.assistant; }
  private persistence: SessionPersistence | undefined;
  private readonly loginLimit = new RateLimit(10);
  readonly secure: boolean;
  constructor(private readonly ownerToken: string, readonly origin: string, readonly defaultOwnerId?: string) {
    const url = new URL(origin);
    if (url.origin !== origin || url.username || url.password || !['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid public origin');
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('HTTPS required for remote browser access');
    this.secure = url.protocol === 'https:';
  }
  bearer(request: Request) { return equal(request.headers.get('authorization') ?? '', `Bearer ${this.ownerToken}`); }
  owner(request: Request) { return this.tokens.get(request)?.ownerId ?? (this.bearer(request) ? this.defaultOwnerId : this.session(request)?.ownerId); }
  changed(request: Request) {
    const csrf = request.headers.get('x-synauta-csrf'), session = this.session(request, true);
    return !this.tokens.has(request) && !this.bearer(request) && !!csrf && !!session && !equal(csrf, session.csrf);
  }
  sameOrigin(request: Request) { return request.headers.get('origin') === this.origin; }
  /** Identifies the owner key without revealing it; saved sign-ins from another key are discarded. */
  get keyTag() { return createHash('sha256').update('synauta-session:' + this.ownerToken).digest('hex').slice(0, 32); }
  async attach(persistence: SessionPersistence) {
    this.persistence = persistence;
    for (const stored of await persistence.load()) if (stored.refreshExp > Date.now() && this.sessions.size < CACHE_LIMIT) this.sessions.set(stored.id, {...stored, exp: 0});
  }
  session(request: Request, refresh = false): BrowserSession | null {
    const key = readCookie(request, COOKIE);
    if (!key || !/^[a-zA-Z0-9_-]{43}$/.test(key)) return null;
    const id = hashKey(key), value = this.sessions.get(id);
    if (!value || value.refreshExp <= Date.now()) { this.revoke(id); return null; }
    if (!refresh && value.exp <= Date.now()) return null;
    return value;
  }
  authorize(request: Request, ownerId?: string): 401 | 403 | null {
    const token = this.tokens.get(request);
    if (token) return ownerId && ownerId !== token.ownerId ? 403 : null;
    if (this.bearer(request)) return ownerId && ownerId !== this.defaultOwnerId ? 403 : null;
    const session = this.session(request);
    if (!session) return 401;
    if (ownerId && session.ownerId !== ownerId) return 403;
    const origin = request.headers.get('origin');
    if (origin && origin !== this.origin) return 403;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && (!this.sameOrigin(request) || !equal(request.headers.get('x-synauta-csrf') ?? '', session.csrf))) return 403;
    return null;
  }
  login(request: Request, token: string) {
    if (!this.sameOrigin(request)) return 'forbidden' as const;
    if (!this.loginLimit.allow()) return 'rate_limited' as const;
    if (!equal(token, this.ownerToken)) return 'unauthorized' as const;
    this.logout(request);
    return this.issue();
  }
  issue(ownerId = this.defaultOwnerId) {
    for (const [key, value] of this.sessions) if (value.refreshExp <= Date.now()) this.sessions.delete(key);
    while (this.sessions.size >= CACHE_LIMIT) this.sessions.delete(this.sessions.keys().next().value!);
    const key = randomBytes(32).toString('base64url'), now = Date.now();
    const session: BrowserSession = {id: hashKey(key), exp: now + ACCESS_MS, csrf: randomBytes(32).toString('base64url'), refreshExp: now + IDLE_MS, authenticatedAt: now, ...(ownerId ? {ownerId} : {})};
    this.sessions.set(session.id, session);
    this.persist(session);
    return {cookie: this.cookie(key, IDLE_MS / 1000), session};
  }
  /** Renew access and slide the sign-in; a session removed from the database ends here. */
  async refresh(request: Request): Promise<{session: BrowserSession; cookie: string} | null> {
    const session = this.session(request, true), key = readCookie(request, COOKIE);
    if (!session || !key || !this.sameOrigin(request) || !equal(request.headers.get('x-synauta-csrf') ?? '', session.csrf)) return null;
    // A sign-in issued here may still be on its way to the database (or its write
    // failed): wait for it, and write it again if needed, rather than ending it.
    if (session.saving && !(await session.saving)) this.persist(session);
    else if (this.persistence && !session.saving && !(await this.persistence.exists(session.id).catch(() => true))) { this.sessions.delete(session.id); return null; }
    const now = Date.now(), refreshExp = Math.min(now + IDLE_MS, session.authenticatedAt + ABSOLUTE_MS);
    // Write the slid expiry at most hourly.
    if (refreshExp - session.refreshExp > 60 * 60 * 1000) { session.refreshExp = refreshExp; void this.persistence?.save(this.stored(session)).catch(() => {}); }
    session.exp = Math.min(now + ACCESS_MS, session.refreshExp);
    return {session, cookie: this.cookie(key, Math.max(0, Math.floor((session.refreshExp - now) / 1000)))};
  }
  /** Revoke by session id (the cookie hash). */
  revoke(id: string | undefined) { if (id) { this.sessions.delete(id); void this.persistence?.remove(id).catch(() => {}); } }
  logout(request: Request) { const key = readCookie(request, COOKIE); if (key) this.revoke(hashKey(key)); }
  clearCookie() { return this.cookie('', 0); }
  private persist(session: BrowserSession) {
    if (!this.persistence) return;
    session.saving = this.persistence.save(this.stored(session)).then(() => { session.saving = undefined; return true; },
      () => { console.error('Sign-in could not be saved yet; retrying on next use'); return false; });
  }
  private stored({exp: _exp, saving: _saving, ...rest}: BrowserSession): StoredSession { return rest; }
  private cookie(value: string, age: number) { return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${this.secure ? '; Secure' : ''}`; }
}
