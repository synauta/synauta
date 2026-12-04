// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import pg from 'pg';
import { ScheduleDefinition, TaskRequest } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { createWorkspaces } from '../../src/workspaces.js';
import { LocalAttachmentStorage } from '../../src/attachment-storage.js';
import { RoomStore } from '../../src/store.js';
import { RunnerStore } from '../../src/runner-store.js';
import { RunnerClient } from '../../../../packages/runner/src/client.js';
import { AcpExecutor } from '../../../../packages/acp/dist/adapter.js';

const issuer = process.env.KEYCLOAK_TEST_ISSUER, database = process.env.TEST_DATABASE_URL;
if (!issuer || !/^https:\/\/127\.0\.0\.1:\d+\/realms\/synauta-test$/.test(issuer)
  || !database || new URL(database).pathname !== '/synauta_test_identity') throw new Error('Run pnpm test:identity with disposable services');
const pool = new pg.Pool({connectionString: database});
const origin = 'https://rooms.example.invalid';
let root: string, owner: string, workspaces: ReturnType<typeof createWorkspaces>, store: RoomStore;
let original: {id: string}, connection: Awaited<ReturnType<RunnerStore['create']>>;
const cookie = (r: Response, name: string) => r.headers.getSetCookie().filter(s => s.startsWith(name + '=')).map(s => s.split(';')[0]).join('; ');
const post = (value: unknown, headers: Record<string, string>) => ({method: 'POST', headers: {...headers, 'content-type': 'application/json'}, body: JSON.stringify(value)});

beforeAll(async () => {
  const deadline = Date.now() + 150000;
  while (true) {
    try {
      const discovery = await fetch(issuer + '/.well-known/openid-configuration');
      if (!discovery.ok) throw new Error('Starting');
      const metadata = await discovery.json() as {issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string};
      expect(metadata.issuer).toBe(issuer);
      for (const endpoint of [metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri]) expect(endpoint.startsWith(issuer + '/')).toBe(true);
      await pool.query('SELECT 1'); break;
    } catch (error) {if (Date.now() > deadline) throw error; await new Promise(resolve => setTimeout(resolve, 1000));}
  }
  await applyMigrations(pool);
  root = await mkdtemp(join(tmpdir(), 'synauta-identity-flow-'));
  owner = (await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES('Existing synthetic owner',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
  store = new RoomStore(pool, owner);
  original = await store.createRoom({title: 'Existing owner room'});
  connection = await new RunnerStore(store).create('Existing synthetic connection');
  workspaces = createWorkspaces({pool, bootstrapOwner: owner, ownerToken: 'a'.repeat(64), publicOrigin: origin,
    storage: new LocalAttachmentStorage(join(root, 'files')), ready: async () => {}, loginConfig: {ownerKeyLogin: false,
      oidc: {issuer, clientId: 'synauta-web', clientSecret: 'synthetic-client-secret-only',
        bootstrapSubject: '00000000-0000-4000-8000-000000000001', accessRole: 'synauta-user', maxWorkspaces: 100,
        providers: {github: 'github', google: 'google'}}}});
}, 170000);
afterAll(async () => {await pool.end(); if (root) await rm(root, {recursive: true, force: true});});

async function login(username: string, previous = '') {
  const start = await workspaces.app.request('/auth/google/start', {method: 'POST', headers: {origin, cookie: previous}});
  expect(start.status).toBe(200);
  const authorize = new URL((await start.json() as {url: string}).url);
  expect(authorize.searchParams.get('kc_idp_hint')).toBe('google');
  // Exercise the real Keycloak code/PKCE/JWKS flow with local synthetic users.
  // Upstream Google/GitHub consent and account linking require separate acceptance.
  authorize.searchParams.delete('kc_idp_hint');
  const page = await fetch(authorize, {redirect: 'manual'}), html = await page.text();
  expect(page.status).toBe(200);
  const action = html.match(/<form\b[^>]*\baction="([^"]+)"/)?.[1]?.replaceAll('&amp;', '&');
  expect(action).toBeTruthy(); expect(new URL(action!).origin).toBe(new URL(issuer!).origin);
  const response = await fetch(action!, {method: 'POST', redirect: 'manual', headers: {
    'content-type': 'application/x-www-form-urlencoded', cookie: page.headers.getSetCookie().map(s => s.split(';')[0]).join('; ')
  }, body: new URLSearchParams({username, password: 'synthetic-password-only', credentialId: ''})});
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get('location')!);
  expect(location.origin).toBe(origin); expect(location.searchParams.has('code')).toBe(true);
  // Strict session cookies may be absent on a cross-site callback.
  const callback = await workspaces.app.request(location.href, {headers: {cookie: cookie(start, 'synauta_auth_flow')}});
  return callback;
}
async function session(username: string, previous = '') {
  const callback = await login(username, previous); expect(callback.headers.get('location')).toBe('/');
  const sessionCookie = cookie(callback, 'synauta_session'); expect(sessionCookie).toBeTruthy();
  const state = await (await workspaces.app.request('/auth/session', {headers: {cookie: sessionCookie}})).json() as {csrf: string};
  return {cookie: sessionCookie, origin, 'x-synauta-csrf': state.csrf};
}

async function themePage(realm: string) {
  const start = await workspaces.app.request('/auth/github/start', {method: 'POST', headers: {origin}});
  const authorize = new URL((await start.json() as {url: string}).url);
  authorize.searchParams.delete('kc_idp_hint');
  authorize.pathname = authorize.pathname.replace('/synauta-test/', `/${realm}/`);
  const response = await fetch(authorize, {redirect: 'manual'});
  expect(response.status).toBe(200);
  return response.text();
}

it('defaults to provider-only UI without a password, registration or reset entry', async () => {
  const html = await themePage('synauta-provider-test');
  expect(html).toContain('id="social-github"'); expect(html).toContain('id="social-google"');
  for (const hidden of ['id="kc-form-login"', 'id="password"', 'synauta-password', 'id="kc-registration"', 'reset-credentials', 'passwordVisibility.js'])
    expect(html).not.toContain(hidden);
});

it('shows actionable guidance instead of a password fallback when no provider is available', async () => {
  const html = await themePage('synauta-empty-test');
  expect(html).toContain('No sign-in methods are available. Contact the service operator for help.');
  expect(html).not.toContain('id="kc-form-login"'); expect(html).not.toContain('id="password"');
});

it('allows an explicitly configured password-only deployment', async () => {
  const html = await themePage('synauta-password-only-test');
  expect(html).toContain('id="kc-form-login"'); expect(html).toContain('id="password"');
  expect(html).not.toContain('<details'); expect(html).not.toContain('id="kc-social-providers"');
});

it('supports an explicitly enabled password alternative and reopens it on a real validation error', async () => {
  const start = await workspaces.app.request('/auth/github/start', {method: 'POST', headers: {origin}});
  const authorize = new URL((await start.json() as {url: string}).url);
  authorize.searchParams.delete('kc_idp_hint');
  const page = await fetch(authorize, {redirect: 'manual'}), html = await page.text();
  expect(page.status).toBe(200);
  expect(html).toContain('Continue to Synauta');
  expect(html).toContain('id="social-github"'); expect(html).toContain('id="social-google"');
  expect(html.indexOf('id="kc-social-providers"')).toBeLessThan(html.indexOf('id="kc-form-login"'));
  expect(html).toMatch(/<details class="synauta-password"\s*>/);
  const css = html.match(/href="([^"]+\/css\/synauta.css)"/)?.[1];
  expect(css).toBeTruthy();
  expect((await fetch(new URL(css!, issuer))).status).toBe(200);
  const action = html.match(/<form\b[^>]*\baction="([^"]+)"/)![1]!.replaceAll('&amp;', '&');
  const failed = await fetch(action, {method: 'POST', redirect: 'manual', headers: {
    'content-type': 'application/x-www-form-urlencoded', cookie: page.headers.getSetCookie().map(s => s.split(';')[0]).join('; ')
  }, body: new URLSearchParams({username: 'owner', password: 'incorrect-synthetic-password', credentialId: ''})});
  expect(failed.status).toBe(200);
  const errorPage = await failed.text();
  expect(errorPage).toMatch(/<details class="synauta-password"\s+open>/);
  expect(errorPage).toContain('id="input-error"');
});

it('preserves the existing owner and runner, isolates two real OIDC identities, and rejects an uninvited identity', async () => {
  const a = await session('owner'), b = await session('friend');
  expect(await (await workspaces.app.request('/v1/rooms', {headers: b})).json()).toEqual([]);
  expect((await (await workspaces.app.request('/v1/rooms', {headers: a})).json() as {id: string}[]).map(r => r.id)).toEqual([original.id]);
  const created = await workspaces.app.request('/v1/rooms', post({title: 'Friend private room'}, b)); expect(created.status).toBe(200);
  const friendRoom = await created.json() as {id: string};
  expect((await workspaces.app.request(`/v1/rooms/${friendRoom.id}`, {headers: a})).status).toBe(404);
  for (const suffix of ['', '/messages', '/events', '/export', '/tasks', '/schedules', '/attachments'])
    expect((await workspaces.app.request(`/v1/rooms/${original.id}${suffix}`, {headers: b})).status).toBe(404);
  const denied = await login('outsider'); expect(denied.headers.get('location')).toBe('/?login=access_required');
  expect(cookie(denied, 'synauta_session')).toBe('');
  expect((await pool.query('SELECT * FROM login_identities')).rows).toHaveLength(2);
  const machine = {authorization: 'Bearer ' + connection.credential};
  expect((await workspaces.app.request('/v1/runs/claim', post({runnerId: connection.runner.id, requestId: randomUUID()}, machine))).status).toBe(200);
  expect((await workspaces.app.request('/v1/rooms', {headers: machine})).status).toBe(401);
  const switched = await session('friend', a.cookie);
  expect((await workspaces.app.request('/auth/session', {headers: a})).status).toBe(401);
  expect((await workspaces.app.request('/v1/rooms', {headers: {...a, cookie: switched.cookie}})).status).toBe(409);
  expect((await pool.query('SELECT * FROM login_identities')).rows).toHaveLength(2);
});

it('runs M1-M4 through the workspace router using an existing credential and publishes owner-only artifact bytes', async () => {
  const a = await session('owner'), b = await session('friend');
  const credentialFile = join(root, 'credential'); await writeFile(credentialFile, connection.credential, {mode: 0o600});
  const models = [];
  for (const name of ['Author', 'Reviewer']) models.push(await store.createModel({name, kind: 'agent', adapter: 'external-agent', providerRef: 'external', model: 'fixture', executionTarget: 'runner:' + connection.runner.id}));
  const config = {server: origin, credentialFile, stateDirectory: join(root, 'state'), instances: models.map(m => ({id: m.id}))};
  const executor = new AcpExecutor({connection: config, agents: models.map(m => ({instanceId: m.id, command: process.execPath,
    args: [fileURLToPath(new URL('../../../../packages/acp/test/fixture.mjs', import.meta.url))], cwd: root}))}, async () => ({outcome: {outcome: 'cancelled'}}));
  const client = new RunnerClient(config, executor, async (input, init) => workspaces.app.request(String(input), init));
  try {
    await executor.start(); await client.register();
    const room = await store.createRoom({title: 'Authenticated scheduled collaboration', mode: 'collaborative'});
    const author = await store.addParticipant(room.id, {modelId: models[0]!.id, handle: 'author', displayName: 'Author', position: 0});
    await store.addParticipant(room.id, {modelId: models[1]!.id, handle: 'peer', displayName: 'Reviewer', position: 1});
    const due = new Date(Math.floor((Date.now() - 120000) / 60000) * 60000);
    const schedule = await store.tasks.saveSchedule(room.id, null, ScheduleDefinition.parse({request: TaskRequest.parse({title: 'Weekly proposal', instructions: 'fixture:artifacts', participantId: author.id}), calendar: {kind: 'daily', time: '09:00', timezone: 'UTC'}}), randomUUID());
    await pool.query('UPDATE task_schedules SET next_due_at=$2,definition=$3 WHERE id=$1', [schedule.id, due,
      JSON.stringify({...schedule.definition, calendar: {kind: 'once', timezone: 'UTC', localDateTime: due.toISOString().slice(0, 16)}})]);
    await workspaces.maintain();
    const task = (await store.tasks.list(room.id, 'tasks', {limit: 50})).items[0]!;
    expect(await client.once()).toBe(true);
    let detail = await store.tasks.detail(room.id, task.id, {limit: 50}); expect(detail.children).toHaveLength(1);
    const report = detail.messages.find(m => m.authorKind === 'participant')!.attachments[0]!;
    expect(detail.children[0]!.attachmentIds).toEqual([report.id]);
    expect((await workspaces.app.request(`/v1/attachments/${report.id}`, {headers: b})).status).toBe(404);
    expect(await (await workspaces.app.request(`/v1/attachments/${report.id}`, {headers: a})).text()).toContain('# Synthetic proposal');
    const status = await (await workspaces.app.request(`/v1/rooms/${room.id}/work-status`, {headers: a})).json();
    expect(JSON.stringify(status)).toContain('Writing the synthetic proposal');
    expect(await client.once()).toBe(true);
    detail = await store.tasks.detail(room.id, task.id, {limit: 50}); expect(detail.task.state).toBe('reply_received');
    await store.tasks.action(room.id, task.id, 'complete', randomUUID());
    expect((await store.tasks.detail(room.id, task.id, {limit: 50})).task.state).toBe('completed');
    expect((await store.history(room.id)).messages.some(m => m.body === 'Reviewed the shared proposal attachment.')).toBe(true);
  } finally {client.stop(); await executor.close();}
}, 60000);
