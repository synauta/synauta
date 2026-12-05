// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { createHash, randomBytes } from 'node:crypto';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { createRoute, z } from '@hono/zod-openapi';
import { getConnInfo } from '@hono/node-server/conninfo';
import { bodyLimit } from 'hono/body-limit';
import type { BrowserAuth } from './browser-auth.js';
import { equal, RateLimit, readCookie } from './browser-auth.js';
import type { LoginConfig } from './auth-config.js';
import { DomainError } from './errors.js';
import { OidcLogin, type IdentityResolver } from './oidc.js';

const LoginBody = z.strictObject({token: z.string().min(1).max(256)});
const SessionView = z.object({csrf: z.string(), expiresAt: z.number(), accountUrl: z.url().optional(),trialAccess:z.literal(true).optional()});
const jsonResponse = (schema: z.ZodType) => ({description: 'Success', content: {'application/json': {schema}}});
const rejection = {description: 'Request rejected', content: {'application/json': {schema: z.object({error: z.string()})}}};
const errors = {400: rejection, 401: rejection, 403: rejection, 404: rejection, 409: rejection, 429: rejection};
const COOKIE = 'synauta_auth_flow';
const TTL = 5 * 60 * 1000;
interface Flow { kind: 'github' | 'oidc'; expires: number; challenge: string; verifier?: string; nonce?: string; name?: string; protected: boolean; sessionNonce?: string }
const fail = () => new DomainError('authentication_failed', 401);

// Fixed upstreams, no redirects, time/size bounds, and no error-body logging.
async function githubJSON(url: string, init: RequestInit, fetcher: typeof fetch): Promise<unknown> {
  const response = await fetcher(url, {...init, redirect: 'error', signal: AbortSignal.timeout(8000)});
  if (!response.ok || !response.body) throw fail();
  const reader = response.body.getReader();
  let body = ''; let length = 0; const decoder = new TextDecoder();
  try {
    while (true) {
      const next = await reader.read(); if (next.done) break;
      length += next.value.byteLength; if (length > 16384) throw fail();
      body += decoder.decode(next.value, {stream: true});
    }
    return JSON.parse(body + decoder.decode()) as unknown;
  } finally { await reader.cancel(); }
}

export function registerAuth(app: OpenAPIHono, auth: BrowserAuth, config: LoginConfig, fetcher: typeof fetch = fetch, resolveIdentity?: IdentityResolver) {
  const oidc = config.oidc && resolveIdentity ? new OidcLogin(config.oidc, auth.origin, fetcher) : undefined;
  const sessionView = (s: {csrf: string; exp: number; ownerId?:string}) => ({csrf: s.csrf, expiresAt: s.exp,
    ...(oidc&&config.oidc?.trialAccess&&auth.defaultOwnerId&&s.ownerId===auth.defaultOwnerId?{trialAccess:true as const}:{}),
    ...(oidc && config.oidc?.accountUrl ? {accountUrl: config.oidc.accountUrl} : {})});
  const flows = new Map<string, Flow>();
  const ownerRate = new RateLimit(120);
  const peers = new Map<string, {limit: RateLimit; expires: number}>();
  function publicAllowed(peer: string, category: string) {
    for (const [key, entry] of peers) if (entry.expires <= Date.now()) peers.delete(key);
    const key = `${peer}:${category}`;
    let entry = peers.get(key);
    if (!entry) {
      if (peers.size >= 1024) peers.delete(peers.keys().next().value!);
      entry = {limit: new RateLimit(category === 'begin' ? 60 : 120), expires: Date.now() + 60000}; peers.set(key, entry);
    }
    return entry.limit.allow();
  }
  const flowCookie = (id: string, clear = false) => `${COOKIE}=${id}; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=${clear ? 0 : TTL / 1000}${auth.secure ? '; Secure' : ''}`;
  function begin(request: Request, flow: Omit<Flow, 'expires' | 'protected'>) {
    for (const [id, value] of flows) if (value.expires <= Date.now()) flows.delete(id);
    const old = readCookie(request, COOKIE); if (old) flows.delete(old);
    const previousSession = auth.session(request, true);
    const protectedFlow = !!previousSession;
    const capacity = protectedFlow ? 32 : 128;
    const group = [...flows].filter(([, value]) => value.protected === protectedFlow);
    if (group.length >= capacity) flows.delete(group[0]![0]);
    const id = randomBytes(32).toString('base64url');
    flows.set(id, {...flow, ...(previousSession ? {sessionNonce: previousSession.nonce} : {}), protected: protectedFlow, expires: Date.now() + TTL}); return flowCookie(id);
  }
  function consume(request: Request, kind: Flow['kind']) {
    const id = readCookie(request, COOKIE); const flow = id ? flows.get(id) : undefined;
    if (id) flows.delete(id);
    if (!flow || flow.kind !== kind || flow.expires <= Date.now()) throw fail();
    return flow;
  }
  app.use('/auth/*', bodyLimit({maxSize: 32768, onError: c => c.json({error: 'request_too_large'}, 413)}));
  app.use('/auth/*', async (c, next) => {
    if (auth.changed(c.req.raw)) return c.json({error: 'session_changed'}, 409);
    let peer = 'in-process';
    try { peer = getConnInfo(c).remote.address ?? peer; } catch { /* Direct app.request has no network peer. */ }
    const category = c.req.path === '/auth/methods' ? 'metadata' : c.req.path.endsWith('/options') || c.req.path.endsWith('/start') ? 'begin' : 'verify';
    const allowed = auth.session(c.req.raw, true) ? ownerRate.allow() : publicAllowed(peer, category);
    if (!allowed) { c.header('Retry-After', '60'); return c.json({error: 'rate_limited'}, 429); }
    if (c.req.method !== 'GET' && !auth.sameOrigin(c.req.raw)) return c.json({error: 'forbidden'}, 403);
    await next();
  });
  app.openapi(createRoute({method: 'get', path: '/auth/methods', responses: {...errors, 200: jsonResponse(z.object({github: z.boolean(), google: z.boolean().optional(), ownerKey: z.boolean()}))}}), c => c.json({github: !!config.github || !!oidc, ...(oidc ? {google: true} : {}), ownerKey: config.ownerKeyLogin}, 200));
  app.openapi(createRoute({method: 'post', path: '/auth/login', request: {body: {required: true, content: {'application/json': {schema: LoginBody}}}}, responses: {...errors, 200: jsonResponse(SessionView)}}), async c => {
    if (!config.ownerKeyLogin) return c.json({error: 'login_method_disabled'}, 403);
    const result = auth.login(c.req.raw, c.req.valid('json').token);
    if (typeof result === 'string') return c.json({error: result}, result === 'forbidden' ? 403 : result === 'rate_limited' ? 429 : 401);
    c.header('Set-Cookie', result.cookie); return c.json(sessionView(result.session), 200);
  });
  app.openapi(createRoute({method: 'get', path: '/auth/session', responses: {...errors, 200: jsonResponse(SessionView)}}), c => {
    // An expired access session can recover its CSRF value here, but this never
    // renews access; only a same-origin CSRF-protected POST can refresh it.
    const session = auth.session(c.req.raw, true);
    const origin = c.req.header('origin');
    if (!session || (origin && origin !== auth.origin)) return c.json({error: 'unauthorized'}, 401);
    return c.json(sessionView(session), 200);
  });
  app.openapi(createRoute({method: 'post', path: '/auth/refresh', responses: {...errors, 200: jsonResponse(SessionView)}}), c => {
    const session = auth.refresh(c.req.raw);
    return session ? c.json(sessionView(session), 200) : c.json({error: 'unauthorized'}, 401);
  });
  app.openapi(createRoute({method: 'post', path: '/auth/logout', responses: {...errors, 200: jsonResponse(z.object({ok: z.literal(true)}))}}), c => {
    if (!auth.refresh(c.req.raw)) return c.json({error: 'forbidden'}, 403);
    auth.logout(c.req.raw); c.header('Set-Cookie', auth.clearCookie()); return c.json({ok: true as const}, 200);
  });
  for (const provider of ['github', 'google'] as const) app.post(`/auth/${provider}/start`, async (c, next) => {
    if (!oidc) return next();
    const verifier = randomBytes(32).toString('base64url'), nonce = randomBytes(32).toString('base64url'), state = randomBytes(32).toString('base64url');
    const url = await oidc.start(provider, {verifier, nonce, state});
    c.header('Set-Cookie', begin(c.req.raw, {kind: 'oidc', challenge: state, verifier, nonce}));
    return c.json({url});
  });
  app.get('/auth/oidc/callback', async c => {
    c.header('Set-Cookie', flowCookie('', true));
    try {
      if (!oidc || !resolveIdentity) throw fail();
      const flow = consume(c.req.raw, 'oidc');
      if (!flow.verifier || !flow.nonce || c.req.url.length > 8192) throw fail();
      const url = new URL(`${auth.origin}/auth/oidc/callback`);
      url.search = new URL(c.req.url).search;
      const identity = await oidc.finish(url, {verifier: flow.verifier, nonce: flow.nonce, state: flow.challenge});
      const ownerId = await resolveIdentity(identity);
      // The Strict session cookie may be absent on a cross-site callback. The
      // server-held flow, not callback cookies, identifies the session to revoke.
      auth.revoke(flow.sessionNonce);
      auth.logout(c.req.raw);
      c.header('Set-Cookie', auth.issue(ownerId).cookie, {append: true});
      return c.redirect('/');
    } catch (error) { return c.redirect(error instanceof DomainError && error.code === 'access_not_granted' ? '/?login=access_required' : '/?login=failed'); }
  });
  app.post('/auth/github/start', c => {
    if (!config.github) return c.json({error: 'login_method_disabled'}, 404);
    const state = randomBytes(32).toString('base64url'); const verifier = randomBytes(32).toString('base64url');
    c.header('Set-Cookie', begin(c.req.raw, {kind: 'github', challenge: state, verifier}));
    const url = new URL('https://github.com/login/oauth/authorize');
    url.search = new URLSearchParams({client_id: config.github.clientId, redirect_uri: `${auth.origin}/auth/github/callback`, state, scope: '', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256'}).toString();
    return c.json({url: url.href});
  });
  app.get('/auth/github/callback', async c => {
    c.header('Set-Cookie', flowCookie('', true));
    try {
      if (!config.github) throw fail();
      const flow = consume(c.req.raw, 'github');
      const code = c.req.query('code'); const state = c.req.query('state');
      if (!state || !equal(state, flow.challenge) || !code || code.length > 512 || !flow.verifier) throw fail();
      const exchanged = await githubJSON('https://github.com/login/oauth/access_token', {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded', accept: 'application/json'}, body: new URLSearchParams({client_id: config.github.clientId, client_secret: config.github.clientSecret, code, redirect_uri: `${auth.origin}/auth/github/callback`, code_verifier: flow.verifier})}, fetcher);
      const token = z.object({access_token: z.string().min(1).max(4096), scope: z.string().optional()}).parse(exchanged);
      if (token.scope?.trim()) throw fail();
      const identity = await githubJSON('https://api.github.com/user', {headers: {authorization: `Bearer ${token.access_token}`, accept: 'application/vnd.github+json', 'user-agent': 'Synauta-Rooms', 'x-github-api-version': '2022-11-28'}}, fetcher);
      const user = z.object({id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)}).parse(identity);
      if (String(user.id) !== config.github.ownerId) throw fail();
      auth.revoke(flow.sessionNonce);
      auth.logout(c.req.raw);
      c.header('Set-Cookie', auth.issue().cookie, {append: true});
      return c.redirect('/');
    } catch { return c.redirect('/?login=failed'); }
  });
}
