// SPDX-License-Identifier: AGPL-3.0-only
import { generateKeyPairSync, sign, randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { BrowserAuth } from '../../src/browser-auth.js';
import type { OidcConfig } from '../../src/auth-config.js';

const origin = 'https://rooms.example.invalid', issuer = 'https://auth.example.invalid/realms/rooms';
const keys = generateKeyPairSync('rsa', {modulusLength: 2048});
const config: OidcConfig = {issuer, clientId: 'synauta-web', clientSecret: 'synthetic-client-secret', bootstrapSubject: 'owner-sub', accessRole: 'synauta-user', maxWorkspaces: 100, providers: {github: 'github', google: 'google'}};
const cookies = (r: Response, name = 'synauta_auth_flow') => r.headers.getSetCookie().filter(s => s.startsWith(name + '=')).map(s => s.split(';')[0]).join('; ');
const post = {method: 'POST', headers: {origin}};
function fixture(overrides: Record<string, unknown> = {}, badSignature = false) {
  let nonce = '';
  const resolver = vi.fn(async () => randomUUID());
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/.well-known/openid-configuration')) return Response.json({issuer, authorization_endpoint: issuer + '/auth', token_endpoint: issuer + '/token', jwks_uri: issuer + '/certs', response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256']});
    if (url.endsWith('/certs')) return Response.json({keys: [{...keys.publicKey.export({format: 'jwk'}), alg: 'RS256', use: 'sig', kid: 'test'}]});
    if (url.endsWith('/token')) {
      expect(String(init?.body)).toContain('code_verifier=');
      const now = Math.floor(Date.now() / 1000);
      const payload = {iss: issuer, sub: 'user-sub', aud: config.clientId, iat: now, exp: now + 300, nonce, name: 'Synthetic user', resource_access: {[config.clientId]: {roles: ['synauta-user']}}, ...overrides};
      const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const message = `${part({alg: 'RS256', kid: 'test'})}.${part(payload)}`;
      const signature = sign('RSA-SHA256', Buffer.from(message), keys.privateKey).toString('base64url');
      return Response.json({access_token: 'synthetic-access', token_type: 'Bearer', expires_in: 300, id_token: `${message}.${badSignature ? 'bad' : signature}`});
    }
    throw new Error('Unexpected synthetic endpoint');
  });
  const auth = new BrowserAuth('a'.repeat(64), origin, 'legacy');
  const app = createApp({ownerToken: 'a'.repeat(64), publicOrigin: origin, browserAuth: auth, ready: async () => {}, loginConfig: {ownerKeyLogin: false, oidc: config}, resolveIdentity: resolver, authFetch: fetcher});
  async function start(provider = 'google', sessionCookie = '') {
    const response = await app.request(`/auth/${provider}/start`, {...post, headers: {...post.headers, cookie: sessionCookie}});
    expect(response.status).toBe(200);
    const url = new URL((await response.json() as {url: string}).url); nonce = url.searchParams.get('nonce')!;
    return {response, url, path: `/auth/oidc/callback?code=synthetic-code&state=${url.searchParams.get('state')}`};
  }
  return {app, auth, resolver, fetcher, start};
}

it('offers both providers and validates a signed OIDC identity before issuing a scoped session', async () => {
  const {app, start, resolver} = fixture();
  expect(await (await app.request('/auth/methods')).json()).toEqual({github: true, google: true, ownerKey: false});
  for (const provider of ['github', 'google']) {
    const {response, url, path} = await start(provider);
    expect(url.searchParams.get('kc_idp_hint')).toBe(provider);
    expect(url.searchParams.get('redirect_uri')).toBe(origin + '/auth/oidc/callback');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    const result = await app.request(path, {headers: {cookie: cookies(response)}});
    expect(result.headers.get('location')).toBe('/');
    expect(cookies(result, 'synauta_session')).toBeTruthy();
    expect((await app.request(path, {headers: {cookie: cookies(response)}})).headers.get('location')).toBe('/?login=failed');
  }
  expect(resolver).toHaveBeenCalledTimes(2);
  expect(resolver).toHaveBeenCalledWith({issuer, subject: 'user-sub', name: 'Synthetic user'});
});

it('rejects missing browser binding, wrong state, nonce, issuer, audience, expiry and signature', async () => {
  const variations = [{kind: 'cookie'}, {kind: 'state'}, {nonce: 'other'}, {iss: 'https://other.invalid'}, {aud: 'another-client'}, {exp: 1}, {signature: 'invalid'}];
  for (const variation of variations) {
    const {app, start, resolver} = fixture(variation, 'signature' in variation);
    const {response, path} = await start();
    const result = await app.request(variation.kind === 'state' ? path.replace(/state=.*/, 'state=wrong') : path, {headers: {cookie: variation.kind === 'cookie' ? '' : cookies(response)}});
    expect(result.headers.get('location')).toBe('/?login=failed');
    expect(resolver).not.toHaveBeenCalled();
    expect(cookies(result, 'synauta_session')).toBe('');
  }
});

it('requires an explicit access role and does not enroll an uninvited account', async () => {
  const {app, start, resolver} = fixture({resource_access: {other: {roles: ['synauta-user']}}});
  const {response, path} = await start();
  expect((await app.request(path, {headers: {cookie: cookies(response)}})).headers.get('location')).toBe('/?login=access_required');
  expect(resolver).not.toHaveBeenCalled();
});

it('revokes the initiating session and SSE authorization even when a cross-site callback omits the Strict cookie', async () => {
  const {app, auth, start} = fixture();
  const previous = auth.issue('legacy');
  const priorRequest = new Request(origin, {headers: {cookie: previous.cookie}});
  expect(auth.session(priorRequest)).not.toBeNull();
  const {response, path} = await start('google', previous.cookie);
  const result = await app.request(path, {headers: {cookie: cookies(response)}});
  expect(result.headers.get('location')).toBe('/');
  // This is the same session predicate used to retain an established SSE stream.
  expect(auth.session(priorRequest)).toBeNull();
  expect(auth.authorize(priorRequest)).toBe(401);
  expect((await app.request('/auth/session', {headers: {cookie: previous.cookie}})).status).toBe(401);
});

it('binds local sessions and the legacy bearer to exactly one owner', () => {
  const auth = new BrowserAuth('a'.repeat(64), origin, 'legacy');
  const login = auth.issue('friend');
  const request = new Request(origin, {headers: {cookie: login.cookie}});
  expect(auth.owner(request)).toBe('friend');
  expect(auth.authorize(request, 'friend')).toBeNull();
  expect(auth.authorize(request, 'legacy')).toBe(403);
  const bearer = new Request(origin, {headers: {authorization: 'Bearer ' + 'a'.repeat(64)}});
  expect(auth.owner(bearer)).toBe('legacy');
  expect(auth.authorize(bearer, 'friend')).toBe(403);
});

it('only exposes the configured account console to authenticated sessions', async () => {
  const accountUrl = issuer + '/account/account-security/linked-accounts';
  const auth = new BrowserAuth('a'.repeat(64), origin, 'legacy');
  const app = createApp({ownerToken: 'a'.repeat(64), publicOrigin: origin, browserAuth: auth, ready: async () => {},
    loginConfig: {ownerKeyLogin: false, oidc: {...config, accountUrl}}, resolveIdentity: async () => 'legacy'});
  expect((await app.request('/auth/session')).status).toBe(401);
  expect(await (await app.request('/auth/methods')).json()).not.toHaveProperty('accountUrl');
  const login = auth.issue('legacy');
  expect(await (await app.request('/auth/session', {headers: {cookie: login.cookie}})).json()).toMatchObject({accountUrl});
  const refreshed = await app.request('/auth/refresh', {method: 'POST', headers: {origin, cookie: login.cookie, 'x-synauta-csrf': login.session.csrf}});
  expect(refreshed.status).toBe(200);
  expect(await refreshed.json()).toMatchObject({accountUrl});
  const local = createApp({ownerToken: 'a'.repeat(64), publicOrigin: origin, browserAuth: auth, ready: async () => {}, loginConfig: {ownerKeyLogin: true}});
  expect(await (await local.request('/auth/session', {headers: {cookie: login.cookie}})).json()).not.toHaveProperty('accountUrl');
});
