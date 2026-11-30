import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

interface BrowserSession { exp: number; csrf: string; nonce: string }
const COOKIE = 'synauta_session';
const MAX_AGE = 8 * 60 * 60;
const equal = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

export class BrowserAuth {
  private readonly signingKey: Buffer;
  private failedLogins = 0;
  private resetAt = 0;
  readonly secure: boolean;
  constructor(private readonly ownerToken: string, readonly origin: string) {
    const url = new URL(origin);
    if (url.origin !== origin || url.username || url.password || !['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid public origin');
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('HTTPS required for remote browser access');
    this.secure = url.protocol === 'https:';
    this.signingKey = createHmac('sha256', ownerToken).update('synauta-browser-session-v1').digest();
  }
  bearer(request: Request) { return equal(request.headers.get('authorization') ?? '', `Bearer ${this.ownerToken}`); }
  sameOrigin(request: Request) { return request.headers.get('origin') === this.origin; }
  session(request: Request): BrowserSession | null {
    const cookie = request.headers.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    if (!cookie || cookie.length > 1024) return null;
    const [payload, signature, extra] = cookie.split('.');
    if (!payload || !signature || extra || !equal(signature, createHmac('sha256', this.signingKey).update(payload).digest('base64url'))) return null;
    try {
      const data: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString());
      if (!data || typeof data !== 'object' || !('exp' in data) || !('csrf' in data) || !('nonce' in data)) return null;
      if (typeof data.exp !== 'number' || data.exp <= Date.now() || data.exp > Date.now() + MAX_AGE * 1000 + 1000 || typeof data.csrf !== 'string' || typeof data.nonce !== 'string') return null;
      return {exp: data.exp, csrf: data.csrf, nonce: data.nonce};
    } catch { return null; }
  }
  authorize(request: Request): 401 | 403 | null {
    if (this.bearer(request)) return null;
    const session = this.session(request);
    if (!session) return 401;
    const origin = request.headers.get('origin');
    if (origin && origin !== this.origin) return 403;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && (!this.sameOrigin(request) || !equal(request.headers.get('x-synauta-csrf') ?? '', session.csrf))) return 403;
    return null;
  }
  login(request: Request, token: string): {cookie: string; session: BrowserSession} | 'forbidden' | 'rate_limited' | 'unauthorized' {
    if (!this.sameOrigin(request)) return 'forbidden';
    if (Date.now() >= this.resetAt) { this.failedLogins = 0; this.resetAt = Date.now() + 60000; }
    if (this.failedLogins >= 10) return 'rate_limited';
    if (!equal(token, this.ownerToken)) { this.failedLogins++; return 'unauthorized'; }
    this.failedLogins = 0;
    const session = {exp: Date.now() + MAX_AGE * 1000, csrf: randomUUID(), nonce: randomUUID()};
    const payload = Buffer.from(JSON.stringify(session)).toString('base64url');
    const signature = createHmac('sha256', this.signingKey).update(payload).digest('base64url');
    return {cookie: this.cookie(`${payload}.${signature}`, MAX_AGE), session};
  }
  clearCookie() { return this.cookie('', 0); }
  private cookie(value: string, age: number) { return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${this.secure ? '; Secure' : ''}`; }
}
