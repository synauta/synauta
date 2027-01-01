// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { BrowserAuth, type SessionPersistence, type StoredSession } from '../../src/browser-auth.js';
const origin = 'https://rooms.example.invalid';
const token = 'a'.repeat(64);
const cookie = (r: Response, name?: string) => r.headers.getSetCookie().filter(c => !name || c.startsWith(name + '=')).map(c => c.split(';')[0]).join('; ');
const body = (value?: unknown) => ({method: 'POST', headers: {origin, 'content-type': 'application/json'}, ...(value === undefined ? {} : {body: JSON.stringify(value)})});
describe('GitHub OAuth owner boundary', () => {
  function setup(ownerId = 123, scope = '') {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({access_token: 'synthetic-github-token', scope})).mockResolvedValueOnce(Response.json({id: ownerId, login: 'example-owner'}));
    const app = createApp({ownerToken: token, publicOrigin: origin, ready: async () => {}, loginConfig: {ownerKeyLogin: false, github: {clientId: 'example-client', clientSecret: 'synthetic-secret-for-tests', ownerId: '123'}}, authFetch: fetcher});
    return {app, fetcher};
  }
  it('binds state to the browser, uses PKCE, restricts numeric owner ID, and rejects replay', async () => {
    const {app, fetcher} = setup();
    const start = await app.request('/auth/github/start', body()); const url = new URL((await start.json() as {url: string}).url);
    expect(url.searchParams.get('scope')).toBe(''); expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    const path = `/auth/github/callback?code=synthetic-code&state=${url.searchParams.get('state')}`;
    expect((await app.request(path)).headers.get('location')).toBe('/?login=failed'); expect(fetcher).not.toHaveBeenCalled();
    const result = await app.request(path, {headers: {cookie: cookie(start)}});
    expect(result.headers.get('location')).toBe('/'); expect(cookie(result, 'synauta_session')).toBeTruthy();
    const payload = fetcher.mock.calls[0]![1]!.body as URLSearchParams;
    expect(createHash('sha256').update(payload.get('code_verifier')!).digest('base64url')).toBe(url.searchParams.get('code_challenge'));
    expect(JSON.stringify(await (await app.request('/auth/session', {headers: {cookie: cookie(result, 'synauta_session')}})).json())).not.toContain('synthetic');
    expect((await app.request(path, {headers: {cookie: cookie(start)}})).headers.get('location')).toBe('/?login=failed'); expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('rejects another GitHub account, elevated token scope, wrong state and expired flows', async () => {
    for (const kind of ['owner', 'scope', 'state', 'expired']) {
      const {app} = setup(kind === 'owner' ? 456 : 123, kind === 'scope' ? 'repo' : '');
      const start = await app.request('/auth/github/start', body()); const url = new URL((await start.json() as {url: string}).url);
      const state = kind === 'state' ? 'incorrect' : url.searchParams.get('state');
      const clock = kind === 'expired' ? vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60000) : null;
      try {
        const result = await app.request(`/auth/github/callback?code=synthetic-code&state=${state}`, {headers: {cookie: cookie(start)}});
        expect(result.headers.get('location')).toBe('/?login=failed'); expect(cookie(result, 'synauta_session')).toBe('');
      } finally { clock?.mockRestore(); }
    }
  });
  it('disables remote owner-key login by default and bounds unauthenticated API requests', async () => {
    const app = createApp({ownerToken: token, publicOrigin: origin, ready: async () => {}});
    expect((await app.request('/auth/login', body({token}))).status).toBe(403);
    for (let i = 0; i < 60; i++) expect((await app.request('/v1/status')).status).toBe(401);
    expect((await app.request('/v1/status')).status).toBe(429);
    expect((await app.request('/v1/status', {headers: {authorization: `Bearer ${token}`}})).status).toBe(200);
  });
});
it('renews only with CSRF, slides a 30-day sign-in up to 90 days, and revokes on logout', async () => {
  const auth = new BrowserAuth(token, origin); const login = auth.issue();
  const request = new Request(origin, {headers: {cookie: login.cookie, origin, 'x-synauta-csrf': login.session.csrf}});
  const start = Date.now(), day = 24 * 60 * 60 * 1000;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start + 16 * 60000);
  try {
    expect(auth.session(request)).toBeNull(); expect(await auth.refresh(new Request(origin, {headers: {cookie: login.cookie}}))).toBeNull();
    expect(await auth.refresh(request)).not.toBeNull(); expect(auth.session(request)).not.toBeNull();
    // Without persistence a new process does not know the sign-in.
    expect(new BrowserAuth(token, origin).session(request)).toBeNull();
    // Used every 20 days, the sign-in stays valid until its 90-day limit.
    for (const at of [20, 40, 60, 80]) { clock.mockReturnValue(start + at * day); expect(await auth.refresh(request)).not.toBeNull(); }
    clock.mockReturnValue(start + 90 * day + 1); expect(await auth.refresh(request)).toBeNull();
  } finally { clock.mockRestore(); }
  const idle = auth.issue(), idleRequest = new Request(origin, {headers: {cookie: idle.cookie, origin, 'x-synauta-csrf': idle.session.csrf}});
  const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * 24 * 60 * 60 * 1000);
  try { expect(await auth.refresh(idleRequest)).toBeNull(); } finally { later.mockRestore(); }
  const again = auth.issue(); const req = new Request(origin, {headers: {cookie: again.cookie}}); auth.logout(req); expect(auth.session(req, true)).toBeNull();
});

it('restores saved sign-ins after a restart and ends one removed from storage', async () => {
  const saved = new Map<string, StoredSession>();
  const persistence: SessionPersistence = {load: async () => [...saved.values()], save: async s => { saved.set(s.id, s); }, remove: async id => { saved.delete(id); }, exists: async id => saved.has(id)};
  const first = new BrowserAuth(token, origin); await first.attach(persistence);
  const login = first.issue('owner-a'); await Promise.resolve();
  expect(login.cookie).toContain('Max-Age=2592000');
  expect([...saved.values()][0]).not.toHaveProperty('exp'); expect(JSON.stringify([...saved.values()])).not.toContain(login.cookie.split(';')[0]!.split('=')[1]);
  const request = new Request(origin, {headers: {cookie: login.cookie, origin, 'x-synauta-csrf': login.session.csrf}});
  const restarted = new BrowserAuth(token, origin); await restarted.attach(persistence);
  // A restored sign-in must renew (checked against storage) before use.
  expect(restarted.session(request)).toBeNull();
  const renewed = await restarted.refresh(request);
  expect(renewed?.session.ownerId).toBe('owner-a'); expect(renewed?.cookie).toContain('Max-Age='); expect(restarted.session(request)).not.toBeNull();
  saved.clear();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60000);
  try { expect(await restarted.refresh(request)).toBeNull(); expect(restarted.session(request, true)).toBeNull(); } finally { clock.mockRestore(); }
});

it('keeps a new sign-in whose save is slow or failed instead of ending it', async () => {
  const saved = new Map<string, StoredSession>(); let release!: () => void; let fail = true;
  const persistence: SessionPersistence = {load: async () => [], remove: async id => { saved.delete(id); }, exists: async id => saved.has(id),
    save: async s => { if (fail) { fail = false; await new Promise<void>(resolve => { release = resolve; }); throw new Error('database unavailable'); } saved.set(s.id, s); }};
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const auth = new BrowserAuth(token, origin); await auth.attach(persistence);
    const login = auth.issue('owner-a');
    const request = new Request(origin, {headers: {cookie: login.cookie, origin, 'x-synauta-csrf': login.session.csrf}});
    const refreshing = auth.refresh(request); release();
    expect((await refreshing)?.session.ownerId).toBe('owner-a');
    await Promise.resolve(); await Promise.resolve();
    expect(saved.has(login.session.id)).toBe(true);
    expect(await auth.refresh(request)).not.toBeNull();
  } finally { errors.mockRestore(); }
});

it('removes passkey endpoints and advertises only configured login methods', async () => {
  const app = createApp({ownerToken: token, publicOrigin: origin, ready: async () => {}, loginConfig: {ownerKeyLogin: true}});
  expect(await (await app.request('/auth/methods')).json()).toEqual({github: false, ownerKey: true});
  for (const path of ['/auth/passkeys','/auth/passkeys/register/options','/auth/passkeys/authenticate/options']) {
    expect((await app.request(path, path.endsWith('options') ? body() : undefined)).status).toBe(404);
  }
});
