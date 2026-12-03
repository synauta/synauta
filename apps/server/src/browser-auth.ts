// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

interface BrowserSession { exp: number; csrf: string; nonce: string; refreshExp: number; authenticatedAt: number; ownerId?: string }
const COOKIE = 'synauta_session';
const ACCESS_MS = 15 * 60 * 1000;
const REFRESH_MS = 8 * 60 * 60 * 1000;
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

// Sessions carry a server-selected owner and deliberately expire on restart;
// no session, provider secret or GitHub access token is written to PostgreSQL.
export class BrowserAuth {
  private readonly sessions = new Map<string, BrowserSession>();
  private readonly loginLimit = new RateLimit(10);
  readonly secure: boolean;
  constructor(private readonly ownerToken: string, readonly origin: string, readonly defaultOwnerId?: string) {
    const url = new URL(origin);
    if (url.origin !== origin || url.username || url.password || !['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid public origin');
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('HTTPS required for remote browser access');
    this.secure = url.protocol === 'https:';
  }
  bearer(request: Request) { return equal(request.headers.get('authorization') ?? '', `Bearer ${this.ownerToken}`); }
  owner(request: Request) { return this.bearer(request) ? this.defaultOwnerId : this.session(request)?.ownerId; }
  changed(request: Request) {
    const csrf = request.headers.get('x-synauta-csrf'), session = this.session(request, true);
    return !this.bearer(request) && !!csrf && !!session && !equal(csrf, session.csrf);
  }
  sameOrigin(request: Request) { return request.headers.get('origin') === this.origin; }
  session(request: Request, refresh = false): BrowserSession | null {
    const key = readCookie(request, COOKIE);
    if (!key || !/^[a-zA-Z0-9_-]{43}$/.test(key)) return null;
    const value = this.sessions.get(key);
    if (!value || value.refreshExp <= Date.now()) { this.sessions.delete(key); return null; }
    if (!refresh && value.exp <= Date.now()) return null;
    return value;
  }
  authorize(request: Request, ownerId?: string): 401 | 403 | null {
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
    while (this.sessions.size >= 100) this.sessions.delete(this.sessions.keys().next().value!);
    const nonce = randomBytes(32).toString('base64url');
    const session = {exp: Date.now() + ACCESS_MS, csrf: randomBytes(32).toString('base64url'), nonce, refreshExp: Date.now() + REFRESH_MS, authenticatedAt: Date.now(), ...(ownerId ? {ownerId} : {})};
    this.sessions.set(nonce, session);
    return {cookie: this.cookie(nonce, REFRESH_MS / 1000), session};
  }
  refresh(request: Request) {
    const session = this.session(request, true);
    if (!session || !this.sameOrigin(request) || !equal(request.headers.get('x-synauta-csrf') ?? '', session.csrf)) return null;
    session.exp = Math.min(Date.now() + ACCESS_MS, session.refreshExp);
    return session;
  }
  revoke(key: string | undefined) { if (key) this.sessions.delete(key); }
  logout(request: Request) { this.revoke(readCookie(request, COOKIE)); }
  clearCookie() { return this.cookie('', 0); }
  private cookie(value: string, age: number) { return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${this.secure ? '; Secure' : ''}`; }
}
