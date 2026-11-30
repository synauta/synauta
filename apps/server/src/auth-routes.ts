import { createHash, randomBytes } from 'node:crypto';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { createRoute, z } from '@hono/zod-openapi';
import { getConnInfo } from '@hono/node-server/conninfo';
import { bodyLimit } from 'hono/body-limit';
import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import type { RegistrationResponseJSON, AuthenticationResponseJSON } from '@simplewebauthn/server';
import type { BrowserAuth } from './browser-auth.js';
import { equal, RateLimit, readCookie } from './browser-auth.js';
import type { LoginConfig } from './auth-config.js';
import type { CredentialStore } from './owner-credentials.js';
import { DomainError } from './errors.js';

const LoginBody = z.strictObject({token: z.string().min(1).max(256)});
const SessionView = z.object({csrf: z.string(), expiresAt: z.number()});
const jsonResponse = (schema: z.ZodType) => ({description: 'Success', content: {'application/json': {schema}}});
const rejection = {description: 'Request rejected', content: {'application/json': {schema: z.object({error: z.string()})}}};
const errors = {400: rejection, 401: rejection, 403: rejection, 404: rejection, 409: rejection, 429: rejection};
const COOKIE = 'synauta_auth_flow';
const TTL = 5 * 60 * 1000;
interface Flow { kind: 'github' | 'register' | 'authenticate'; expires: number; challenge: string; verifier?: string; nonce?: string; name?: string; protected: boolean }
const sessionView = (s: {csrf: string; exp: number}) => ({csrf: s.csrf, expiresAt: s.exp});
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

export function registerAuth(app: OpenAPIHono, auth: BrowserAuth, config: LoginConfig, credentials?: CredentialStore, fetcher: typeof fetch = fetch) {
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
    const protectedFlow = !!auth.session(request);
    const capacity = protectedFlow ? 32 : 128;
    const group = [...flows].filter(([, value]) => value.protected === protectedFlow);
    if (group.length >= capacity) flows.delete(group[0]![0]);
    const id = randomBytes(32).toString('base64url');
    flows.set(id, {...flow, protected: protectedFlow, expires: Date.now() + TTL}); return flowCookie(id);
  }
  function consume(request: Request, kind: Flow['kind']) {
    const id = readCookie(request, COOKIE); const flow = id ? flows.get(id) : undefined;
    if (id) flows.delete(id);
    if (!flow || flow.kind !== kind || flow.expires <= Date.now()) throw fail();
    return flow;
  }
  function recent(request: Request) {
    const session = auth.session(request);
    if (!session || auth.authorize(request)) throw new DomainError('unauthorized', 401);
    if (Date.now() - session.authenticatedAt > TTL) throw new DomainError('sign_in_again', 409);
    return session;
  }
  app.use('/auth/*', bodyLimit({maxSize: 32768, onError: c => c.json({error: 'request_too_large'}, 413)}));
  app.use('/auth/*', async (c, next) => {
    let peer = 'in-process';
    try { peer = getConnInfo(c).remote.address ?? peer; } catch { /* Direct app.request has no network peer. */ }
    const category = c.req.path === '/auth/methods' ? 'metadata' : c.req.path.endsWith('/options') || c.req.path.endsWith('/start') ? 'begin' : 'verify';
    const allowed = auth.session(c.req.raw, true) ? ownerRate.allow() : publicAllowed(peer, category);
    if (!allowed) { c.header('Retry-After', '60'); return c.json({error: 'rate_limited'}, 429); }
    if (c.req.method !== 'GET' && !auth.sameOrigin(c.req.raw)) return c.json({error: 'forbidden'}, 403);
    await next();
  });
  app.openapi(createRoute({method: 'get', path: '/auth/methods', responses: {...errors, 200: jsonResponse(z.object({passkey: z.boolean(), github: z.boolean(), ownerKey: z.boolean()}))}}), c => c.json({passkey: !!credentials, github: !!config.github, ownerKey: config.ownerKeyLogin}, 200));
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
      c.header('Set-Cookie', auth.issue().cookie, {append: true});
      return c.redirect('/');
    } catch { return c.redirect('/?login=failed'); }
  });
  if (!credentials) return;
  const rpID = new URL(auth.origin).hostname;
  app.get('/auth/passkeys', async c => {
    const denied = auth.authorize(c.req.raw); if (denied) return c.json({error: 'unauthorized'}, denied);
    return c.json((await credentials.list()).map(key => ({id: key.id, name: key.name, createdAt: key.createdAt})));
  });
  app.post('/auth/passkeys/register/options', async c => {
    const session = recent(c.req.raw);
    const body = z.strictObject({name: z.string().trim().min(1).max(100)}).safeParse(await c.req.json());
    if (!body.success) return c.json({error: 'invalid_request'}, 400);
    const keys = await credentials.list();
    if (keys.length >= 16) return c.json({error: 'passkey_limit'}, 409);
    const options = await generateRegistrationOptions({rpName: 'Synauta Rooms', rpID, userName: 'Owner', userID: new TextEncoder().encode(credentials.ownerId), attestationType: 'none', authenticatorSelection: {residentKey: 'required', userVerification: 'required'}, excludeCredentials: keys.map(k => ({id: k.id}))});
    c.header('Set-Cookie', begin(c.req.raw, {kind: 'register', challenge: options.challenge, nonce: session.nonce, name: body.data.name}));
    return c.json(options);
  });
  app.post('/auth/passkeys/register/verify', async c => {
    const session = recent(c.req.raw); const flow = consume(c.req.raw, 'register');
    if (flow.nonce !== session.nonce || !flow.name) throw fail();
    const response = await c.req.json<RegistrationResponseJSON>();
    try {
      const result = await verifyRegistrationResponse({response, expectedChallenge: flow.challenge, expectedOrigin: auth.origin, expectedRPID: rpID, requireUserVerification: true});
      if (!result.verified || !result.registrationInfo) throw fail();
      const key = result.registrationInfo.credential;
      await credentials.mutate(async keys => {
        if (keys.length >= 16 || keys.some(k => k.id === key.id)) throw new DomainError('passkey_conflict', 409);
        return {keys: [...keys, {id: key.id, publicKey: Buffer.from(key.publicKey).toString('base64url'), counter: key.counter, name: flow.name!, createdAt: new Date().toISOString()}], result: undefined};
      });
    } catch { throw fail(); }
    c.header('Set-Cookie', flowCookie('', true)); return c.json({ok: true});
  });
  app.post('/auth/passkeys/authenticate/options', async c => {
    const options = await generateAuthenticationOptions({rpID, userVerification: 'required'});
    c.header('Set-Cookie', begin(c.req.raw, {kind: 'authenticate', challenge: options.challenge})); return c.json(options);
  });
  app.post('/auth/passkeys/authenticate/verify', async c => {
    const flow = consume(c.req.raw, 'authenticate');
    const response = await c.req.json<AuthenticationResponseJSON>();
    try {
      await credentials.mutate(async keys => {
        const key = keys.find(k => k.id === response.id); if (!key) throw fail();
        const expectedUser = Buffer.from(credentials.ownerId).toString('base64url');
        if (response.response.userHandle && response.response.userHandle !== expectedUser) throw fail();
        const result = await verifyAuthenticationResponse({response, expectedChallenge: flow.challenge, expectedOrigin: auth.origin, expectedRPID: rpID, requireUserVerification: true, credential: {id: key.id, publicKey: new Uint8Array(Buffer.from(key.publicKey, 'base64url')), counter: key.counter}});
        if (!result.verified) throw fail();
        key.counter = result.authenticationInfo.newCounter;
        return {keys, result: undefined};
      });
    } catch { throw fail(); }
    const login = auth.issue(); c.header('Set-Cookie', flowCookie('', true)); c.header('Set-Cookie', login.cookie, {append: true});
    return c.json(sessionView(login.session));
  });
  app.post('/auth/passkeys/remove', async c => {
    recent(c.req.raw);
    const body = z.strictObject({id: z.string().min(1).max(2048)}).safeParse(await c.req.json());
    if (!body.success) return c.json({error: 'invalid_request'}, 400);
    await credentials.mutate(async keys => {
      const next = keys.filter(k => k.id !== body.data.id);
      if (!next.length && !config.github && !config.ownerKeyLogin) throw new DomainError('last_login_method', 409);
      return {keys: next, result: undefined};
    });
    return c.json({ok: true});
  });
}
