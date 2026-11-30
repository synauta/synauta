import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import { createApp } from '../../src/app.js';
import type { CredentialStore, Passkey } from '../../src/owner-credentials.js';
import { BrowserAuth } from '../../src/browser-auth.js';

const origin = 'https://rooms.example.invalid';
const token = 'a'.repeat(64);
const cookie = (r: Response, name?: string) => r.headers.getSetCookie().filter(c => !name || c.startsWith(name + '=')).map(c => c.split(';')[0]).join('; ');
class MemoryKeys implements CredentialStore {
  ownerId = '11111111-1111-4111-8111-111111111111'; keys: Passkey[] = [];
  async list() { return structuredClone(this.keys); }
  async mutate<T>(fn: (keys: Passkey[]) => Promise<{keys: Passkey[]; result: T}>) { const result = await fn(structuredClone(this.keys)); this.keys = result.keys; return result.result; }
}
const body = (value?: unknown) => ({method: 'POST', headers: {origin, 'content-type': 'application/json'}, ...(value === undefined ? {} : {body: JSON.stringify(value)})});
const pair = generateKeyPairSync('ec', {namedCurve: 'prime256v1'});
const jwk = pair.publicKey.export({format: 'jwk'});
const id = randomBytes(32);
const rp = createHash('sha256').update('rooms.example.invalid').digest();
const count = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const clientData = (type: string, challenge: string, url = origin) => Buffer.from(JSON.stringify({type, challenge, origin: url, crossOrigin: false}));
function registration(challenge: string, url = origin) {
  const publicKey = isoCBOR.encode(new Map<number, number | Uint8Array>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, 'base64url')], [-3, Buffer.from(jwk.y!, 'base64url')]]));
  const length = Buffer.alloc(2); length.writeUInt16BE(id.length);
  const authData = Buffer.concat([rp, Buffer.from([0x45]), count(0), Buffer.alloc(16), length, id, publicKey]);
  const attestation = isoCBOR.encode(new Map<string, string | Uint8Array | Map<string, never>>([['fmt', 'none'], ['attStmt', new Map<string, never>()], ['authData', authData]]));
  return {id: id.toString('base64url'), rawId: id.toString('base64url'), type: 'public-key', clientExtensionResults: {}, response: {clientDataJSON: clientData('webauthn.create', challenge, url).toString('base64url'), attestationObject: Buffer.from(attestation).toString('base64url')}};
}
function assertion(challenge: string, counter = 1, uv = true, url = origin) {
  const data = clientData('webauthn.get', challenge, url);
  const authData = Buffer.concat([rp, Buffer.from([uv ? 5 : 1]), count(counter)]);
  const signature = sign('sha256', Buffer.concat([authData, createHash('sha256').update(data).digest()]), pair.privateKey);
  return {id: id.toString('base64url'), rawId: id.toString('base64url'), type: 'public-key', clientExtensionResults: {}, response: {clientDataJSON: data.toString('base64url'), authenticatorData: authData.toString('base64url'), signature: signature.toString('base64url')}};
}
async function enrolled() {
  const credentials = new MemoryKeys();
  const app = createApp({ownerToken: token, publicOrigin: origin, ready: async () => {}, credentials, loginConfig: {ownerKeyLogin: true}});
  const login = await app.request('/auth/login', body({token}));
  const session = await login.json() as {csrf: string};
  const owner = {cookie: cookie(login), origin, 'x-synauta-csrf': session.csrf, 'content-type': 'application/json'};
  const options = await app.request('/auth/passkeys/register/options', {...body({name: 'Synthetic passkey'}), headers: owner});
  const challenge = (await options.json() as {challenge: string}).challenge;
  const verified = await app.request('/auth/passkeys/register/verify', {...body(registration(challenge)), headers: {...owner, cookie: owner.cookie + '; ' + cookie(options)}});
  expect(verified.status).toBe(200);
  return {app, credentials, owner};
}
describe('passkey owner authentication with real cryptographic proofs', () => {
  it('enrolls after owner proof, logs in, updates the counter, and consumes every challenge once', async () => {
    const {app, credentials} = await enrolled();
    expect(credentials.keys).toHaveLength(1);
    const options = await app.request('/auth/passkeys/authenticate/options', body());
    const challenge = (await options.json() as {challenge: string}).challenge;
    const request = {...body(assertion(challenge)), headers: {...body().headers, cookie: cookie(options)}};
    const result = await app.request('/auth/passkeys/authenticate/verify', request);
    expect(result.status).toBe(200); expect(credentials.keys[0]!.counter).toBe(1);
    expect((await app.request('/v1/status', {headers: {cookie: cookie(result, 'synauta_session')}})).status).toBe(200);
    expect((await app.request('/auth/passkeys/authenticate/verify', request)).status).toBe(401);
  });
  it('rejects missing user verification, wrong origin, wrong challenge and a modified signature', async () => {
    const {app, credentials} = await enrolled();
    for (const kind of ['uv', 'origin', 'challenge', 'signature']) {
      const options = await app.request('/auth/passkeys/authenticate/options', body());
      const challenge = (await options.json() as {challenge: string}).challenge;
      const proof = assertion(kind === 'challenge' ? 'wrong' : challenge, 1, kind !== 'uv', kind === 'origin' ? 'https://evil.example.invalid' : origin);
      if (kind === 'signature') proof.response.signature = Buffer.alloc(64).toString('base64url');
      expect((await app.request('/auth/passkeys/authenticate/verify', {...body(proof), headers: {...body().headers, cookie: cookie(options)}})).status).toBe(401);
    }
    expect(credentials.keys[0]!.counter).toBe(0);
  });
  it('requires a recent session and CSRF before enrollment/removal', async () => {
    const {app, owner} = await enrolled();
    expect((await app.request('/auth/passkeys/register/options', body({name: 'Attacker'}))).status).toBe(401);
    expect((await app.request('/auth/passkeys/remove', {...body({id: 'unknown'}), headers: {...body().headers, cookie: owner.cookie}})).status).toBe(401);
    const now = Date.now(); const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 6 * 60000);
    try { expect((await app.request('/auth/passkeys/register/options', {...body({name: 'Old'}), headers: owner})).status).toBe(409); }
    finally { clock.mockRestore(); }
  });
});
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
it('renews only with CSRF, revokes on logout/restart, and never extends the eight-hour deadline', () => {
  const auth = new BrowserAuth(token, origin); const login = auth.issue();
  const request = new Request(origin, {headers: {cookie: login.cookie, origin, 'x-synauta-csrf': login.session.csrf}});
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60000);
  try {
    expect(auth.session(request)).toBeNull(); expect(auth.refresh(new Request(origin, {headers: {cookie: login.cookie}}))).toBeNull();
    expect(auth.refresh(request)).not.toBeNull(); expect(auth.session(request)).not.toBeNull();
    expect(new BrowserAuth(token, origin).session(request)).toBeNull();
    clock.mockReturnValue(login.session.refreshExp + 1); expect(auth.refresh(request)).toBeNull();
  } finally { clock.mockRestore(); }
  const again = auth.issue(); const req = new Request(origin, {headers: {cookie: again.cookie}}); auth.logout(req); expect(auth.session(req, true)).toBeNull();
});

it('isolates owner refresh/logout and enrollment capacity from anonymous traffic', async () => {
  const credentials = new MemoryKeys();
  const app = createApp({ownerToken: token, publicOrigin: origin, ready: async () => {}, credentials, loginConfig: {ownerKeyLogin: true}});
  const login = await app.request('/auth/login', body({token}));
  const {csrf} = await login.json() as {csrf: string};
  const owner = {...body().headers, cookie: cookie(login), 'x-synauta-csrf': csrf};
  const options = await app.request('/auth/passkeys/register/options', {...body({name: 'Reserved enrollment'}), headers: owner});
  const {challenge} = await options.json() as {challenge: string};
  for (let i = 0; i < 121; i++) await app.request('/auth/methods');
  expect((await app.request('/auth/refresh', {method: 'POST', headers: owner})).status).toBe(200);
  const now = Date.now(); const clock = vi.spyOn(Date, 'now');
  try {
    for (let minute = 0; minute < 3; minute++) {
      clock.mockReturnValue(now + minute * 61000);
      for (let i = 0; i < 60; i++) expect((await app.request('/auth/passkeys/authenticate/options', body())).status).toBe(200);
      expect((await app.request('/auth/passkeys/authenticate/options', {...body(), headers: {...body().headers, 'x-forwarded-for': '192.0.2.99'}})).status).toBe(429);
    }
    const finish = await app.request('/auth/passkeys/register/verify', {...body(registration(challenge)), headers: {...owner, cookie: owner.cookie + '; ' + cookie(options)}});
    expect(finish.status).toBe(200);
    expect((await app.request('/auth/logout', {method: 'POST', headers: owner})).status).toBe(200);
    expect((await app.request('/v1/status', {headers: owner})).status).toBe(401);
  } finally { clock.mockRestore(); }
});
