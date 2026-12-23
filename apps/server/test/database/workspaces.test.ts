// SPDX-License-Identifier: AGPL-3.0-only
import {testSoftware} from './software.js';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { ScheduleDefinition } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import type { RoomStore } from '../../src/store.js';
import { IdentityStore } from '../../src/identity-store.js';
import { createWorkspaces } from '../../src/workspaces.js';
import { LocalAttachmentStorage } from '../../src/attachment-storage.js';
import { AttachmentService } from '../../src/attachments.js';
import type { OidcConfig } from '../../src/auth-config.js';
import { ProtocolRoomStore } from './fixtures.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 12});
const origin = 'https://rooms.example.invalid', ownerToken = 'a'.repeat(64);
let first: string, second: string, storage: LocalAttachmentStorage, workspaces: ReturnType<typeof createWorkspaces>;
const dirs: string[] = [];
const config = (): OidcConfig => ({issuer: `https://auth.example.invalid/${randomUUID()}`, clientId: 'synauta-web', clientSecret: 'synthetic-secret', bootstrapSubject: 'owner-sub', accessRole: 'synauta-user', maxWorkspaces: 1000, providers: {github: 'github', google: 'google'}});
async function newOwner() { return (await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES('Synthetic owner',$1) RETURNING id", [randomUUID()])).rows[0]!.id; }
beforeAll(async () => { await applyMigrations(pool); });
beforeEach(async () => {
  first = await newOwner(); second = await newOwner();
  const dir = await mkdtemp(join(tmpdir(), 'synauta-workspaces-')); dirs.push(dir); storage = new LocalAttachmentStorage(dir);
  workspaces = createWorkspaces({pool, bootstrapOwner: first, storage, ownerToken, publicOrigin: origin, ready: async () => {}, loginConfig: {ownerKeyLogin: false}});
});
afterAll(async () => { await pool.end(); await Promise.all(dirs.map(dir => rm(dir, {recursive: true, force: true}))); });
function headers(id: string) {
  const session = workspaces.auth.issue(id);
  return {cookie: session.cookie, origin, 'x-synauta-csrf': session.session.csrf, 'content-type': 'application/json'};
}
const post = (value: unknown, auth: Record<string, string>) => ({method: 'POST', headers: auth, body: JSON.stringify(value)});

it('enrolls by issuer and subject atomically and maps only the explicit bootstrap identity to existing data', async () => {
  const cfg = config(), identities = new IdentityStore(pool, cfg, first);
  const friend = {issuer: cfg.issuer, subject: 'friend-sub', name: 'Same display name'};
  const ids = await Promise.all(Array.from({length: 5}, () => identities.resolve(friend)));
  expect(new Set(ids).size).toBe(1); expect(ids[0]).not.toBe(first);
  expect(await identities.resolve({...friend, subject: cfg.bootstrapSubject})).toBe(first);
  expect(await identities.resolve({...friend, subject: 'another-sub'})).not.toBe(ids[0]);
  await expect(identities.resolve({...friend, issuer: 'https://other.invalid'})).rejects.toMatchObject({code: 'authentication_failed'});
  const changed = new IdentityStore(pool, {...cfg, bootstrapSubject: 'replacement'}, first);
  await expect(changed.resolve({...friend, subject: 'replacement'})).rejects.toMatchObject({code: 'identity_mapping_conflict'});
  await expect(new IdentityStore(pool, {...cfg, maxWorkspaces: 1}, first).resolve({...friend, subject: 'over-capacity'})).rejects.toMatchObject({code: 'workspace_limit'});
});

it('isolates rooms, messages, SSE, tasks, models and attachment bytes between browser accounts', async () => {
  const a = headers(first), b = headers(second), app = workspaces.app;
  const ra = await app.request('/v1/rooms', post({title: 'First private room'}, a));
  const rb = await app.request('/v1/rooms', post({title: 'Second private room'}, b));
  expect(ra.status).toBe(200); expect(rb.status).toBe(200);
  const roomA = await ra.json() as {id: string}, roomB = await rb.json() as {id: string};
  const listed = await (await app.request('/v1/rooms', {headers: b})).json() as {id: string}[];
  expect(listed.map(r => r.id)).toEqual([roomB.id]);
  for (const suffix of ['', '/messages', '/participants', '/runs', '/chains', '/export', '/events', '/tasks', '/schedules', '/work-status', '/attachments']) {
    expect((await app.request(`/v1/rooms/${roomA.id}${suffix}`, {headers: b})).status, suffix).toBe(404);
  }
  expect((await app.request('/v1/rooms', post({title: 'No CSRF'}, {cookie: a.cookie, origin, 'content-type': 'application/json'}))).status).toBe(403);
  expect((await app.request('/v1/rooms')).status).toBe(401);
  const switched = await app.request('/v1/rooms', {headers: {...a, cookie: b.cookie}});
  expect(switched.status).toBe(409); expect(await switched.json()).toEqual({error: 'session_changed'});
  const admin = await (await app.request('/v1/rooms', {headers: {authorization: 'Bearer ' + ownerToken}})).json() as {id: string}[];
  expect(admin.map(r => r.id)).toEqual([roomA.id]);
  const files = new AttachmentService(pool, first, storage), bytes = Buffer.from('Private synthetic report');
  const file = await files.upload(roomA.id, 'report.txt', bytes.length, new ReadableStream({start(c) {c.enqueue(bytes);c.close();}}));
  expect((await app.request(`/v1/attachments/${file.id}`, {headers: b})).status).toBe(404);
  expect(await (await app.request(`/v1/attachments/${file.id}`, {headers: a})).text()).toBe(bytes.toString());
  expect(await (await app.request('/v1/models', {headers: b})).json()).toEqual([]);
});

it('has no setup-code routes left (5a)', async () => {
  const b = headers(second), app = workspaces.app, json = {'content-type': 'application/json'};
  const token = randomBytes(32).toString('hex');
  for (const path of ['/v1/agent-pairings', '/v1/agent-pairings/claim', '/v1/agent-pairings/poll']) {
    expect((await app.request(path, post({code: 'ABCD-1234-EF56', credentialHash: createHash('sha256').update(token).digest('hex'), deviceName: 'Old connector', agents: [{localId: randomUUID(), name: 'old', kind: 'custom'}]}, json))).status).not.toBe(200);
    expect((await app.request(path, post({}, b))).status).toBe(404);
  }
  expect((await app.request(`/v1/agent-pairings/${randomUUID()}`, {headers: b})).status).toBe(404);
});

it('reconnects a disconnected computer through a connect request, only for its owner (3a, 4b)', async () => {
  const a = headers(first), b = headers(second), app = workspaces.app, json = {'content-type': 'application/json'};
  const connect = async (previousAgent: string | null = null) => {
    const token = randomBytes(32).toString('hex');
    const created = await (await app.request('/v1/device-requests', post({credentialHash: createHash('sha256').update(token).digest('hex'), deviceName: 'Studio', agents: [{localId: randomUUID(), name: 'studio-claude', kind: 'claude'}], previousAgent}, json))).json() as {id: string; fingerprint: string};
    const opened = await (await app.request(`/v1/device-requests/${created.id}/open`, post({}, b))).json() as {approvalExpiresAt: string};
    return {...created, ...opened, machine: {authorization: 'Bearer ' + token, ...json}};
  };
  const original = await connect();
  expect((await app.request(`/v1/device-requests/${original.id}/approve`, post({fingerprint: original.fingerprint, approvalExpiresAt: original.approvalExpiresAt}, b))).status).toBe(200);
  const polled = await (await app.request('/v1/device-requests/poll', post({id: original.id}, original.machine))).json() as {runnerId: string; registrations: {id: string}[]};
  const agent = polled.registrations[0]!.id;
  // Still connected: it cannot be taken over.
  const early = await connect(agent);
  expect(await (await app.request(`/v1/device-requests/${early.id}`, {headers: b})).json()).toMatchObject({reconnects: null, reconnectable: []});
  expect(await (await app.request(`/v1/device-requests/${early.id}/approve`, post({fingerprint: early.fingerprint, approvalExpiresAt: early.approvalExpiresAt, reconnects: polled.runnerId}, b))).json()).toMatchObject({error: 'connection_not_disconnected'});
  expect((await app.request(`/v1/runners/${polled.runnerId}/revoke`, post({}, b))).status).toBe(200);
  expect(await (await app.request('/v1/device-requests/poll', post({id: original.id}, original.machine))).json()).toMatchObject({status: 'disconnected', runnerId: null});
  const again = await connect(agent);
  // Another owner sees no hint and cannot name this computer.
  expect((await app.request(`/v1/device-requests/${again.id}`, {headers: a})).status).toBe(404);
  expect(await (await app.request(`/v1/device-requests/${again.id}/approve`, post({fingerprint: again.fingerprint, approvalExpiresAt: again.approvalExpiresAt, reconnects: polled.runnerId}, a))).json()).toMatchObject({error: 'device_request_not_found'});
  expect(await (await app.request(`/v1/device-requests/${again.id}`, {headers: b})).json()).toMatchObject({status: 'waiting', reconnects: {id: polled.runnerId, name: 'Studio'}, reconnectable: [{id: polled.runnerId, name: 'Studio'}]});
  const approved = await (await app.request(`/v1/device-requests/${again.id}/approve`, post({fingerprint: again.fingerprint, approvalExpiresAt: again.approvalExpiresAt, reconnects: polled.runnerId}, b))).json();
  expect(approved).toMatchObject({status: 'approved', reconnects: {id: polled.runnerId, name: 'Studio'}});
  const back = await (await app.request('/v1/device-requests/poll', post({id: again.id}, again.machine))).json() as {status: string; runnerId: string; registrations: {id: string}[]};
  expect(back).toMatchObject({status: 'approved', runnerId: polled.runnerId}); expect(back.registrations[0]!.id).toBe(agent);
  expect((await (await app.request('/v1/runners', {headers: b})).json() as {id: string; status: string}[]).map(r => [r.id, r.status])).toEqual([[polled.runnerId, 'active']]);
  // The old credential stays revoked and the old request never reactivates.
  expect((await app.request('/v1/runs/claim', post({runnerId: polled.runnerId, requestId: randomUUID()}, original.machine))).status).toBe(401);
  expect(await (await app.request('/v1/device-requests/poll', post({id: original.id}, original.machine))).json()).toMatchObject({status: 'disconnected'});
  expect((await app.request('/v1/runs/claim', post({runnerId: polled.runnerId, requestId: randomUUID()}, again.machine))).status).toBe(409);
  expect((await app.request('/v1/runners/register',post({protocol:'v1',software:testSoftware,instances:[],repositoryBindings:[]},again.machine))).status).toBe(200);
  expect((await app.request('/v1/runs/claim', post({runnerId: polled.runnerId, requestId: randomUUID()}, again.machine))).status).toBe(200);
});

it('connects a computer that asks once a signed-in owner approves it (1a, 2b, 4a, 4b)', async () => {
  const a = headers(first), b = headers(second), app = workspaces.app, json = {'content-type': 'application/json'};
  const token = randomBytes(32).toString('hex'), credentialHash = createHash('sha256').update(token).digest('hex');
  const ask = {credentialHash, deviceName: 'New computer', agents: [{localId: randomUUID(), name: 'new-computer-hermes', kind: 'hermes'}]};
  const created = await app.request('/v1/device-requests', post(ask, json));
  expect(created.status).toBe(200);
  const request = await created.json() as {id: string; fingerprint: string};
  // Asking again after a lost reply returns the same request; the credential cannot be reused for another one.
  expect(await (await app.request('/v1/device-requests', post(ask, json))).json()).toMatchObject({id: request.id});
  expect((await app.request('/v1/device-requests', post({...ask, deviceName: 'Other computer'}, json))).status).toBe(409);
  const machine = {authorization: 'Bearer ' + token, ...json};
  expect(await (await app.request('/v1/device-requests/poll', post({id: request.id}, machine))).json()).toEqual({status: 'waiting', runnerId: null, registrations: []});
  expect((await app.request('/v1/device-requests/poll', post({id: request.id}, {...machine, authorization: 'Bearer ' + 'c'.repeat(64)}))).status).toBe(401);
  const seen = await (await app.request(`/v1/device-requests/${request.id}`, {headers: b})).json() as {deviceName: string; fingerprint: string; status: string};
  expect(seen).toMatchObject({deviceName: 'New computer', fingerprint: request.fingerprint, status: 'waiting'});
  expect((await app.request(`/v1/device-requests/${request.id}/approve`, post({fingerprint: '0000-0000-0000-0000'}, b))).status).toBe(409);
  expect((await app.request(`/v1/device-requests/${request.id}/approve`, {method: 'POST', headers: {cookie: b.cookie, origin, 'content-type': 'application/json'}, body: JSON.stringify({fingerprint: request.fingerprint})})).status).toBe(403);
  const path = `/v1/device-requests/${request.id}`;
  expect((await app.request(path+'/open',post({},json))).status).toBe(401);
  expect((await app.request(path+'/approve',post({fingerprint:request.fingerprint},b))).status).toBe(409);
  const {approvalExpiresAt} = await (await app.request(path+'/open',post({},b))).json() as {approvalExpiresAt:string};
  expect((await app.request(path+'/renew',post({},a))).status).toBe(404);
  expect(await (await app.request(path+'/renew',post({},b))).json()).toMatchObject({approvalExpiresAt});
  const approved = await app.request(path+'/approve', post({fingerprint: request.fingerprint, approvalExpiresAt}, b));
  expect(approved.status).toBe(200); expect(await approved.json()).toMatchObject({status: 'approved', pairingId: request.id, reconnects: null});
  // Approving again is idempotent and creates no second connection.
  expect((await app.request(`/v1/device-requests/${request.id}/approve`, post({fingerprint: request.fingerprint}, b))).status).toBe(200);
  expect((await app.request(`/v1/device-requests/${request.id}`, {headers: a})).status).toBe(404);
  expect((await app.request(`/v1/device-requests/${request.id}/approve`, post({fingerprint: request.fingerprint}, a))).status).toBe(404);
  const polled = await (await app.request('/v1/device-requests/poll', post({id: request.id}, machine))).json() as {status: string; runnerId: string; registrations: {name: string}[]};
  expect(polled.status).toBe('approved'); expect(polled.registrations.map(r => r.name)).toEqual(['new-computer-hermes']);
  expect((await (await app.request('/v1/runners', {headers: b})).json() as {name: string}[]).map(r => r.name)).toEqual(['New computer']);
  expect(await (await app.request('/v1/runners', {headers: a})).json()).toEqual([]);
  expect((await app.request('/v1/runs/claim', post({runnerId: polled.runnerId, requestId: randomUUID()}, machine))).status).toBe(409);
  expect((await app.request('/v1/runners/register',post({protocol:'v1',software:testSoftware,instances:[],repositoryBindings:[]},machine))).status).toBe(200);
  expect((await app.request('/v1/runs/claim', post({runnerId: polled.runnerId, requestId: randomUUID()}, machine))).status).toBe(200);
  // The same computer adds an agent to its connection instead of pairing again.
  const more = await app.request('/v1/runners/agent-requests', post({agents: [{localId: randomUUID(), name: 'new-computer-codex', kind: 'codex'}]}, machine));
  expect(more.status).toBe(200);
  const extension = await more.json() as {id: string; fingerprint: string};
  expect((await app.request('/v1/runners/agent-requests', post({agents: [{localId: randomUUID(), name: 'x', kind: 'codex'}]}, json))).status).toBe(401);
  expect((await app.request(`/v1/device-requests/${extension.id}`, {headers: a})).status).toBe(404);
  expect(await (await app.request(`/v1/device-requests/${extension.id}`, {headers: b})).json()).toMatchObject({deviceName: 'New computer', connectionId: polled.runnerId, status: 'waiting'});
  expect(await (await app.request('/v1/runners/agent-requests/poll', post({id: extension.id}, machine))).json()).toMatchObject({status: 'waiting'});
  const opened = await (await app.request(`/v1/device-requests/${extension.id}/open`, post({},b))).json() as {approvalExpiresAt:string};
  expect((await app.request(`/v1/device-requests/${extension.id}/approve`, post({fingerprint: extension.fingerprint, approvalExpiresAt: opened.approvalExpiresAt}, b))).status).toBe(200);
  const added = await (await app.request('/v1/runners/agent-requests/poll', post({id: extension.id}, machine))).json() as {status: string; runnerId: string; registrations: {id: string; name: string}[]};
  expect(added).toMatchObject({status: 'approved', runnerId: polled.runnerId}); expect(added.registrations.map(r => r.name)).toEqual(['new-computer-codex']);
  expect((await (await app.request('/v1/runners', {headers: b})).json() as unknown[]).length).toBe(1);
  expect((await (await app.request('/v1/models', {headers: b})).json() as {name: string; executionTarget: string}[]).filter(m => m.executionTarget === 'runner:' + polled.runnerId).map(m => m.name).sort()).toEqual(['new-computer-codex', 'new-computer-hermes']);
  // A rejected request never connects.
  const other = randomBytes(32).toString('hex');
  const rejected = await (await app.request('/v1/device-requests', post({...ask, credentialHash: createHash('sha256').update(other).digest('hex')}, json))).json() as {id: string; fingerprint: string};
  expect((await app.request(`/v1/device-requests/${rejected.id}/reject`, post({}, a))).status).toBe(200);
  expect(await (await app.request('/v1/device-requests/poll', post({id: rejected.id}, {...machine, authorization: 'Bearer ' + other}))).json()).toMatchObject({status: 'rejected'});
  expect((await app.request(`/v1/device-requests/${rejected.id}/approve`, post({fingerprint: rejected.fingerprint}, a))).status).toBe(409);
});

it('maintains every durable owner after restart without requiring an open browser', async () => {
  const rooms: {store: RoomStore; id: string}[] = [];
  for (const ownerId of [first, second]) {
    const store = new ProtocolRoomStore(pool, ownerId), room = await store.createRoom({title: 'Scheduled private room'});
    const model = await store.createModel({name: 'Synthetic participant', providerRef: 'external', model: 'user-owned'});
    const seat = await store.addParticipant(room.id, {modelId: model.id, handle: 'worker', displayName: 'Worker', position: 0});
    const definition = ScheduleDefinition.parse({request: {title: 'Private scheduled work', instructions: 'Produce a synthetic report', expectedResult: 'A report', participantId: seat.id}, calendar: {kind: 'once', timezone: 'UTC', localDateTime: new Date(Date.now() + 86400000).toISOString().slice(0, 16)}, unavailable: 'wait'});
    const schedule = await store.tasks.saveSchedule(room.id, null, definition, randomUUID());
    const due = new Date(Date.now() - 120000); due.setUTCSeconds(0, 0);
    await pool.query('UPDATE task_schedules SET definition=$2,next_due_at=$3 WHERE id=$1', [schedule.id, JSON.stringify({...definition, calendar: {kind: 'once', timezone: 'UTC', localDateTime: due.toISOString().slice(0, 16), offsetChoice: 'reject'}}), due]);
    rooms.push({store, id: room.id});
  }
  await workspaces.maintain();
  for (const {store, id} of rooms) expect((await store.tasks.list(id, 'tasks', {limit: 10})).items).toHaveLength(1);
});

it('keeps browser sign-ins across a restart and ends them when the owner key changes', async () => {
  await workspaces.restoreSessions();
  const login = workspaces.auth.issue(second);
  await new Promise(resolve => setTimeout(resolve, 50));
  const stored = (await pool.query('SELECT * FROM browser_sessions WHERE owner_id=$1', [second])).rows;
  expect(stored).toHaveLength(1); expect(JSON.stringify(stored)).not.toContain(login.cookie.split(';')[0]!.split('=')[1]);
  const request = () => new Request(`${origin}/auth/refresh`, {method: 'POST', headers: {cookie: login.cookie.split(';')[0]!, origin, 'x-synauta-csrf': login.session.csrf}});
  const restarted = createWorkspaces({pool, bootstrapOwner: first, storage, ownerToken, publicOrigin: origin, ready: async () => {}, loginConfig: {ownerKeyLogin: false}});
  await restarted.restoreSessions();
  const renewed = await restarted.app.request(request());
  expect(renewed.status).toBe(200); expect(renewed.headers.get('set-cookie')).toContain('Max-Age=');
  const rotated = createWorkspaces({pool, bootstrapOwner: first, storage, ownerToken: 'b'.repeat(64), publicOrigin: origin, ready: async () => {}, loginConfig: {ownerKeyLogin: false}});
  await rotated.restoreSessions();
  expect((await rotated.app.request(request())).status).toBe(401);
  expect((await pool.query('SELECT 1 FROM browser_sessions WHERE owner_id=$1', [second])).rowCount).toBe(0);
});

it('signs the CLI in by browser approval, scopes the token to its workspace, and stops it on revoke', async () => {
  const a = headers(first), b = headers(second), app = workspaces.app, json = {'content-type': 'application/json'};
  const secret = randomBytes(32).toString('hex'), secretHash = createHash('sha256').update(secret).digest('hex');
  const created = await app.request('/v1/login-requests', post({name: 'Laptop over SSH', secretHash}, json));
  expect(created.status).toBe(200);
  const login = await created.json() as {id: string; code: string};
  expect(login.code).toBe(secretHash.slice(0, 8).toUpperCase().replace(/^(.{4})/, '$1-'));
  const cli = {authorization: 'Bearer ' + secret, ...json};
  const poll = async () => (await app.request('/v1/login-requests/poll', post({id: login.id}, cli))).json() as Promise<{status: string; token?: string}>;
  expect(await poll()).toEqual({status: 'waiting'});
  expect((await app.request('/v1/login-requests/poll', post({id: login.id}, {...cli, authorization: 'Bearer ' + 'c'.repeat(64)}))).status).toBe(401);
  expect(await (await app.request(`/v1/login-requests/${login.id}`, {headers: b})).json()).toMatchObject({name: 'Laptop over SSH', code: login.code, status: 'waiting'});
  expect((await app.request(`/v1/login-requests/${login.id}/approve`, post({code: '0000-0000'}, b))).status).toBe(409);
  expect((await app.request(`/v1/login-requests/${login.id}/approve`, post({code: login.code}, b))).status).toBe(200);
  expect((await app.request(`/v1/login-requests/${login.id}/approve`, post({code: login.code}, a))).status).toBe(409);
  const approved = await poll();
  expect(approved.status).toBe('approved'); expect(approved.token).toMatch(/^syn_/);
  // The token is handed over once.
  expect(await poll()).toEqual({status: 'delivered'});
  const token = {authorization: 'Bearer ' + approved.token, ...json};
  const room = await app.request('/v1/rooms', post({title: 'From the CLI'}, token));
  expect(room.status).toBe(200);
  expect((await (await app.request('/v1/rooms', {headers: b})).json() as {title: string}[]).map(r => r.title)).toContain('From the CLI');
  expect((await (await app.request('/v1/rooms', {headers: a})).json() as {title: string}[]).map(r => r.title)).not.toContain('From the CLI');
  // A token cannot manage tokens or approve sign-ins.
  expect((await app.request('/v1/access-tokens', {headers: token})).status).toBe(403);
  expect((await app.request('/v1/access-tokens', post({name: 'escalate'}, token))).status).toBe(403);
  expect((await app.request(`/v1/login-requests/${login.id}`, {headers: token})).status).toBe(403);
  const listed = await (await app.request('/v1/access-tokens', {headers: b})).json() as {id: string; name: string; lastUsedAt: string | null; current: boolean}[];
  expect(listed).toHaveLength(1); expect(listed[0]).toMatchObject({name: 'Laptop over SSH'}); expect(listed[0]!.lastUsedAt).not.toBeNull();
  expect(await (await app.request('/v1/access-tokens', {headers: a})).json()).toEqual([]);
  expect((await app.request(`/v1/access-tokens/${listed[0]!.id}`, {method: 'DELETE', headers: a})).status).toBe(404);
  expect((await app.request(`/v1/access-tokens/${listed[0]!.id}`, {method: 'DELETE', headers: b})).status).toBe(200);
  expect((await app.request('/v1/rooms', {headers: token})).status).toBe(401);
  expect(listed[0]!.current).toBe(false);
  // A token issued by hand, shown once, ends itself.
  const manual = await (await app.request('/v1/access-tokens', post({name: 'Script', expiresInDays: 30}, b))).json() as {secret: string; token: {expiresAt: string}};
  expect(manual.token.expiresAt).not.toBeNull();
  const scripted = {authorization: 'Bearer ' + manual.secret};
  expect((await app.request('/v1/rooms', {headers: scripted})).status).toBe(200);
  expect((await app.request('/v1/access-tokens/current', {method: 'DELETE', headers: scripted})).status).toBe(200);
  expect((await app.request('/v1/rooms', {headers: scripted})).status).toBe(401);
  // A rejected or expired request never yields a token.
  const other = randomBytes(32).toString('hex');
  const rejected = await (await app.request('/v1/login-requests', post({name: 'Unknown', secretHash: createHash('sha256').update(other).digest('hex')}, json))).json() as {id: string};
  expect((await app.request(`/v1/login-requests/${rejected.id}/reject`, post({}, b))).status).toBe(200);
  expect(await (await app.request('/v1/login-requests/poll', post({id: rejected.id}, {authorization: 'Bearer ' + other, ...json}))).json()).toEqual({status: 'rejected'});
});
