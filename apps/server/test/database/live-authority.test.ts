// SPDX-License-Identifier: AGPL-3.0-only
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { applyMigrations } from '../../src/database.js';
import { BrowserAuth } from '../../src/browser-auth.js';
import { Audit, AuditMirror } from '../../src/control/audit.js';
import { Authority } from '../../src/control/authority.js';
import { generation, type Scope } from '../../src/control/access.js';
import { Direct } from '../../src/control/direct.js';
import { provision, connectOperator } from '../../src/control/operator.js';
import { viewerServer } from '../../src/control/viewer.js';
import { brokerControl } from '../../../../packages/acp/broker/src/lease.js';
import { profile } from '../../../../packages/acp/broker/src/profile.js';
import { WorkItemCreate, CompletePost, EventPost } from '@synauta/contracts';
import { RunnerStore } from '../../src/runner-store.js';
import { ProtocolRoomStore } from './fixtures.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url}), second = new pg.Pool({connectionString: url});
const dir = mkdtempSync(join(tmpdir(), 'issuer-'));
const pem = (...args: string[]) => execFileSync('openssl', args, {cwd: dir, stdio: ['ignore','pipe','pipe']});
function certificate(name: string, role: 'clientAuth' | 'serverAuth') {
  let key = Buffer.alloc(0);
  provision(() => true, data => { key = Buffer.from(data); });
  writeFileSync(join(dir, name + '.key'), key, {mode: 0o600});
  pem('req','-new','-key',name+'.key','-subj','/CN='+name,'-out',name+'.csr');
  writeFileSync(join(dir, name+'.ext'), 'basicConstraints=CA:FALSE\nextendedKeyUsage='+role+'\nsubjectAltName=IP:127.0.0.1\n');
  const cert = pem('x509','-req','-in',name+'.csr','-CA','ca.pem','-CAkey','ca.key','-set_serial',
    String(++serial),'-days','1','-extfile',name+'.ext');
  return {key, cert};
}
let serial = 0;
let ca: Buffer, server: ReturnType<typeof certificate>, client: typeof server, alternate: typeof server;
const cleanup: (() => void)[] = [];
beforeAll(async () => {
  await applyMigrations(pool);
  writeFileSync(join(dir, 'ca.cnf'), '[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nbasicConstraints=critical,CA:true\n');
  ca = pem('req','-new','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=Test','-keyout','ca.key','-config','ca.cnf');
  writeFileSync(join(dir, 'ca.pem'), ca);
  server = certificate('issuer','serverAuth');
  client = certificate('broker','clientAuth');
  alternate = certificate('replacement','clientAuth');
});
afterEach(() => { for (const stop of cleanup.splice(0).reverse()) stop(); });
afterAll(async () => { await Promise.all([pool.end(), second.end()]); rmSync(dir, {recursive: true}); });

const pin = () => randomBytes(32).toString('hex');
async function fixture() {
  const owner = randomUUID();
  await pool.query("INSERT INTO owners(id,display_name,auth_identity) VALUES($1,'Example owner',$2)", [owner, randomUUID()]);
  const store = new ProtocolRoomStore(pool, owner);
  const model = await store.createModel({name: 'Example agent', providerRef: 'mock', model: 'a'});
  const connection = model.executionTarget.slice(7);
  const gen: string = (await pool.query(`SELECT ${generation} AS g FROM runners r WHERE r.id=$1`, [connection])).rows[0].g;
  async function room(): Promise<Scope> {
    const m = await store.createRoom({title: 'Example room', mode: 'collaborative', limits: {}});
    const seat = await store.addParticipant(m.id, {modelId: model.id, handle: 'agent', displayName: 'Example agent', position: 0});
    return {room: m.id, instance: model.id, connection, seat: seat.id, question: null};
  }
  const where = await room(), other = await room();
  const mirror = new AuditMirror(), audit = new Audit(new AuditMirror(), mirror);
  const direct = new Direct({...server, ca});
  direct.server.listen(0, '127.0.0.1');
  await once(direct.server, 'listening');
  cleanup.push(() => direct.server.close());
  const endpoint = 'wss://127.0.0.1:' + (direct.server.address() as AddressInfo).port + '/broker';
  const profileId = randomUUID(), tab = randomUUID();
  const state = {permitted: true, proof: true, ambiguous: false, assigned: where, renewals: 0};
  const indicator = vi.fn(), discard = vi.fn(async () => {});
  async function broker(pair = client, service = endpoint, assignment?: Scope) {
    const {control} = profile({async fresh() {}, async verify() {}, async run() { return ''; }, discard},
      where, () => state.permitted);
    await control.initialize();
    type Info = {connection: string; generation: string; fingerprint: string; nonce: string};
    let notify!: (value: Info) => void;
    const ready = new Promise<Info>(resolve => { notify = resolve; });
    cleanup.push(connectOperator({url: service, ...pair, ca, connection, generation: gen, isolated: () => state.permitted,
      console(info) {
        notify(info);
        return brokerControl(control, {generation: gen, nonce: info.nonce, pin: info.fingerprint,
          permitted: () => state.permitted, indicator,
          targets() {
            const t = {room: (assignment ?? state.assigned).room, connection, instance: model.id, profile: profileId, tab};
            return state.ambiguous ? [t,t] : [t];
          },
          create: () => ({fingerprint: pin(), async prove() { return state.proof; },
            async foreground(value) { state.renewals++; return value; }, warning() {}, close() {}})});
      }}));
    return {...await ready, action: 'Approve'};
  }
  const approval = await broker();
  const origin = 'https://example.com', key = pin(), auth = new BrowserAuth(key, origin, owner);
  const authority = new Authority(pool, auth, direct, audit);
  async function session(id = owner, age = 0) {
    const login = auth.issue(id), s = login.session;
    s.authenticatedAt -= age;
    await pool.query(`INSERT INTO browser_sessions(id,owner_id,csrf,key_tag,authenticated_at,expires_at)
      VALUES($1,$2,$3,$4,$5,$6)`, [s.id,id,s.csrf,auth.keyTag,new Date(s.authenticatedAt),new Date(s.refreshExp)]);
    return {cookie: login.cookie.split(';')[0]!, 'x-synauta-csrf': s.csrf, origin, 'content-type': 'application/json'};
  }
  const headers = await session();
  const request = (path: string, data: unknown, h: HeadersInit = headers) =>
    new Request(origin+'/control/'+path, {method: 'POST', headers: h, body: JSON.stringify(data)});
  const post = async (path: string, data: unknown, h: HeadersInit = headers, service = authority) =>
    (await service.post(request(path, data, h))).json();
  const viewer = pin();
  const preview = (t = where, h = headers, service = authority) => post('preview', {where: t, viewer}, h, service);
  const approve = async () => expect(await post('approve', approval)).toBe(true);
  const open = async (t = where, h = headers, service = authority) => {
    const {confirmation} = await preview(t, h, service);
    return post('open', {confirmation, action: 'Open'}, h, service);
  };
  function socket(h = headers) {
    const close = vi.fn();
    const consume = authority.upgrade(new Request(origin+'/control/viewer', {headers: {...h, upgrade: 'websocket'}}),
      {close, onClose(stop) { cleanup.push(stop); }});
    return {close, consume};
  }
  return {where, other, store, discard, authority, direct, endpoint, request, key, auth, state, owner, approval, broker, approve,
    connection, audit, mirror, indicator, headers, post, session, preview, open, socket, viewer};
}
const denied = {error: 'unavailable'};

it('requires a CA-issued broker certificate plus fresh independent per-connection approval', async () => {
  const f = await fixture();
  const stolen = {authorization: 'Bearer '+pin()};
  for (const creds of [{}, server, client]) {
    const ws = new WebSocket(f.endpoint, {ca, ...creds, ...(creds === client ? {headers: stolen} : {})});
    await expect(once(ws, 'open')).rejects.toBeDefined();
  }
  expect(await f.preview()).toEqual(denied);
  expect(await f.post('approve', f.approval, {...f.headers, ...stolen})).toEqual(denied);
  for (const patch of [{nonce: randomUUID()}, {fingerprint: pin()}, {connection: randomUUID()}, {generation: '0'}])
    expect(await f.post('approve', {...f.approval, ...patch})).toEqual(denied);
  await f.approve();
  expect(await f.post('approve', f.approval)).toEqual(denied);
  const grant = await f.open();
  expect(grant.ticket).toBeTruthy();
  const next = await f.broker(alternate);
  expect(await f.post('approve', next, {...f.headers,...stolen})).toEqual(denied);
  expect(await f.post('approve', next)).toBe(true);
  await expect(f.socket().consume({...grant, viewer: f.viewer})).rejects.toThrow();
  const rotated = await f.open();
  expect(JSON.parse(rotated.binding).pin).toBe(next.fingerprint);
  await f.socket().consume({...rotated, viewer: f.viewer});
  expect(await f.post('remove', {connection: f.connection})).toBe(true);
  expect(await f.preview()).toEqual(denied);
  await vi.waitFor(() => expect(f.indicator).toHaveBeenLastCalledWith(null));
});

it('requires exact Origin, fresh browser POST, CSRF, active owner seat and deliberate confirmation', async () => {
  const f = await fixture();
  await f.approve();
  const foreign = randomUUID();
  await pool.query("INSERT INTO owners(id,display_name,auth_identity) VALUES($1,'Other',$2)", [foreign,randomUUID()]);
  const data = {where: f.where, viewer: f.viewer};
  const req = f.request('preview', data);
  const token = req.clone();
  f.auth.grantToken(token, f.owner, randomUUID());
  for (const request of [token, new Request(req.url, {headers: f.headers}), f.request('preview?grant=copied', data),
    ...[{origin: ''}, {origin: 'https://example.com.evil.example'}, {'x-synauta-csrf': ''},
      {authorization: 'Bearer '+f.key}, await f.session(foreign), await f.session(f.owner, 300000)]
      .map(h => f.request('preview', data, {...f.headers, ...h}))]) {
    const reply = await f.authority.post(request);
    expect(reply.status).toBe(403);
    expect(reply.headers.get('cache-control')).toBe('no-store');
    expect(await reply.json()).toEqual(denied);
  }
  for (const field of ['room','instance','connection','seat','question'])
    expect(await f.preview({...f.where, [field]: randomUUID()})).toEqual(denied);
  const {confirmation, warning} = await f.preview();
  expect(warning).toContain('signed-in');
  for (const action of ['<a>Open</a>', 'question', 'open'])
    expect(await f.post('open', {confirmation, action})).toEqual(denied);
  expect(await f.post('open', {confirmation, action: 'Open'}, await f.session())).toEqual(denied);
  await pool.query('UPDATE room_participants SET enabled=false WHERE id=$1', [f.where.seat]);
  expect(await f.post('open', {confirmation, action: 'Open'})).toEqual(denied);
});

it('reserves across replicas, rooms and devices and consumes on just one matching socket', async () => {
  const f = await fixture();
  await f.approve();
  const direct = new Direct({...server, ca});
  direct.server.listen(0, '127.0.0.1');
  await once(direct.server, 'listening');
  cleanup.push(() => direct.server.close());
  await f.broker(client, 'wss://127.0.0.1:' + (direct.server.address() as AddressInfo).port + '/broker', f.other);
  const replica = new Authority(second, f.auth, direct, f.audit);
  const phone = await f.session();
  const results = await Promise.all([f.open(), f.open(f.other, phone, replica)]);
  expect(results.filter(r => r.ticket)).toHaveLength(1);
  expect(results).toContainEqual(denied);
  const left = !!results[0].ticket;
  const service = left ? f.authority : replica;
  const room = left ? f.where : f.other, elsewhere = left ? f.other : f.where;
  const h = left ? f.headers : phone;
  const grant = left ? results[0] : results[1];
  const msg = {...grant, viewer: f.viewer};
  const socket = (headers = h) => service.upgrade(new Request(h.origin+'/control/viewer',
    {headers: {...headers, upgrade: 'websocket'}}), {close() {}, onClose(stop) { cleanup.push(stop); }});
  expect(() => socket({...h, origin: 'https://untrusted.example.com'})).toThrow();
  for (const patch of [{viewer: pin()}, {binding: grant.binding+' '}, {ticket: pin()}, {fenced: true}])
    await expect(socket()({...msg,...patch})).rejects.toThrow();
  await expect(socket(left ? phone : f.headers)(msg)).rejects.toThrow();
  expect(await f.post('card', room)).toEqual({busy: true});
  const race = await Promise.allSettled([socket()(msg),socket()(msg)]);
  expect(race.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  await expect(socket()(msg)).rejects.toThrow();
  const card = await f.post('card', room);
  expect(card).toEqual({owner: f.owner, label: 'Example owner', lease: JSON.parse(grant.binding).lease});
  expect(f.indicator).toHaveBeenCalledWith({owner: f.owner, label: 'Example owner', warning: null});
  expect(await f.post('card', elsewhere)).toEqual({busy: true});
  await vi.waitFor(() => expect(f.state.renewals).toBeGreaterThan(1), {timeout: 2000});
  const foreign = randomUUID();
  await pool.query("INSERT INTO owners(id,display_name,auth_identity) VALUES($1,'Other',$2)", [foreign,randomUUID()]);
  const revoke = {lease: card.lease};
  await f.post('revoke', revoke, await f.session(foreign));
  expect(await f.post('card', room)).toEqual(card);
  await f.post('revoke', revoke, left ? phone : f.headers, left ? replica : f.authority);
  expect(await f.post('card', room)).toBeNull();
  await vi.waitFor(() => expect(f.indicator).toHaveBeenLastCalledWith(null), {timeout: 2000});
  expect(f.audit.forOwner(f.owner).map(e => e.transition)).toContain('revocation');
  expect(await f.post('audit', {})).toEqual(f.audit.forOwner(f.owner));
  expect(await f.post('audit', {}, await f.session(foreign))).toEqual([]);
  expect(await f.post('audit', {owner: f.owner}, await f.session(foreign))).toEqual(denied);
});

it('checks the actual WSS upgrade, first packet and disconnect', async () => {
  const f = await fixture();
  await f.approve();
  const grant = await f.open();
  const listener = viewerServer(server, f.headers.origin, f.authority);
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  cleanup.push(() => listener.close());
  const path = 'wss://127.0.0.1:'+(listener.address() as AddressInfo).port+'/control/viewer';
  const headers = {host: 'example.com', origin: f.headers.origin, cookie: f.headers.cookie};
  for (const ws of [new WebSocket(path+'?copied', {ca, headers}),
    new WebSocket(path, {ca, headers: {...headers, origin: 'https://example.org'}})])
    await expect(once(ws, 'open')).rejects.toBeDefined();
  const ws = new WebSocket(path, {ca, headers});
  cleanup.push(() => ws.terminate());
  await once(ws, 'open');
  expect(ws.extensions).toBe('');
  ws.send(JSON.stringify({...grant, viewer: f.viewer}));
  const [data] = await once(ws, 'message');
  expect(JSON.parse(data.toString())).toEqual({lease: JSON.parse(grant.binding).lease});
  ws.close();
  await vi.waitFor(async () => expect(await f.post('card', f.where)).toBeNull());
  expect(f.audit.forOwner(f.owner).map(e => e.transition)).toEqual(['open','acquisition','disconnect']);
});

it.each(['ambiguous','reassigned','disabled','proof','expired','replacement','audit'])('fails closed on %s', async mode => {
  const f = await fixture();
  await f.approve();
  if (mode === 'ambiguous') f.state.ambiguous = true;
  if (mode === 'reassigned') f.state.assigned = f.other;
  if (mode === 'disabled') f.state.permitted = false;
  if (mode === 'proof') f.state.proof = false;
  if (mode === 'audit') f.mirror.offline();
  const grant = await f.open();
  if (['ambiguous','reassigned','disabled','audit'].includes(mode)) expect(grant).toEqual(denied);
  else {
    const row = (await pool.query('SELECT binding,extract(epoch from expires-clock_timestamp())::float AS seconds FROM browser_reservations WHERE owner_id=$1',[f.owner])).rows[0];
    expect(row.seconds).toBeLessThanOrEqual(30);
    expect(row.seconds).toBeGreaterThan(27);
    expect(row.binding).not.toContain(grant.ticket);
    if (mode === 'expired') await pool.query('UPDATE browser_reservations SET expires=clock_timestamp() WHERE owner_id=$1',[f.owner]);
    if (mode === 'replacement') await pool.query('UPDATE runners SET rotated_at=clock_timestamp() WHERE id=$1',[f.connection]);
    await expect(f.socket().consume({...grant, viewer: f.viewer})).rejects.toThrow();
    if (mode === 'replacement') expect(await f.preview()).toEqual(denied);
    if (mode === 'expired') {
      await f.authority.sweep();
      expect(f.audit.forOwner(f.owner).at(-1)?.transition).toBe('expiry');
    }
  }
  expect(f.indicator.mock.calls.filter(([v]) => v)).toHaveLength(0);
  expect(f.audit.forOwner(f.owner).some(e => e.transition === 'acquisition')).toBe(false);
});
it.each(['logout','seat','operator','audit','replacement'])('ends a live reservation after %s loss', async mode => {
  const f = await fixture();
  await f.approve();
  const grant = await f.open();
  const socket = f.socket();
  await socket.consume({...grant, viewer: f.viewer});
  if (mode === 'audit') f.mirror.offline();
  if (mode === 'seat') await pool.query('UPDATE room_participants SET enabled=false WHERE id=$1',[f.where.seat]);
  if (mode === 'logout') await pool.query('DELETE FROM browser_sessions WHERE owner_id=$1',[f.owner]);
  if (mode === 'operator') f.state.permitted = false;
  if (mode === 'replacement') await pool.query('UPDATE runners SET rotated_at=clock_timestamp() WHERE id=$1',[f.connection]);
  await vi.waitFor(() => expect(socket.close).toHaveBeenCalled(), {timeout: 2500});
  await vi.waitFor(() => expect(f.indicator).toHaveBeenLastCalledWith(null));
  expect((await pool.query('SELECT lease FROM browser_reservations WHERE owner_id=$1',[f.owner])).rowCount).toBe(0);
});

it('keeps the first viewer on a competing Open and only returns a discarded context by explicit owner choice', async () => {
  const f = await fixture();
  await f.approve();
  const grant = await f.open();
  const {lease} = await f.socket().consume({...grant, viewer: f.viewer});
  expect(await f.open()).toEqual(denied);
  expect(await f.post('card', f.where)).toMatchObject({lease});
  const decision = {action: 'Discard and return', lease};
  expect(await f.post('discard', decision, await f.session())).toEqual(denied);
  expect(await f.post('discard', {...decision, lease: randomUUID()})).toEqual(denied);
  expect(f.discard).not.toHaveBeenCalled();
  expect(await f.post('discard', decision)).toBe(true);
  expect(f.discard).toHaveBeenCalledOnce();
  expect(f.indicator).toHaveBeenLastCalledWith(null);
  expect(await f.post('card', f.where)).toBeNull();
  expect(await f.post('discard', decision)).toEqual(denied);
  expect(f.audit.forOwner(f.owner).at(-1)?.transition).toBe('handback');
});

it('binds the latest unanswered question to its agent seat and invalidates the preview on answer', async () => {
  const f = await fixture();
  await f.approve();
  const reviewerModel = await f.store.createModel({name: 'Reviewer', providerRef: 'mock', model: 'b'});
  const reviewer = await f.store.addParticipant(f.where.room, {modelId: reviewerModel.id, handle: 'reviewer', displayName: 'Reviewer', position: 1});
  const runners = new RunnerStore(f.store);
  for (const [id, instance] of [[f.connection, f.where.instance], [reviewerModel.executionTarget.slice(7), reviewerModel.id]] as const) {
    await pool.query("UPDATE runners SET features='[\"task-handoff\",\"execution-timing\",\"dispatch\",\"artifacts\",\"browser-tools\"]' WHERE id=$1 AND instances->0->>'id'=$2",[id,instance]);
  }
  const work = await f.store.work.create(f.where.room, WorkItemCreate.parse({title: 'Example', brief: 'Check the schedule',
    acceptance: ['Check the booking'], makerId: f.where.seat, reviewerIds: [reviewer.id]}));
  const {work: w} = await runners.claim(f.connection, randomUUID());
  const {runId, fencingToken} = w!.lease;
  await runners.event(f.connection, EventPost.parse({runId, fencingToken, sequence: 1, event: {type: 'turn_result',
    result: {type: 'question', question: 'Open the browser?', options: []}}}));
  await runners.complete(f.connection, CompletePost.parse({runId, fencingToken, status: 'succeeded', text: 'Example'}));
  const question = (await pool.query('SELECT id FROM work_turns WHERE work_item_id=$1',[work.id])).rows[0].id;
  expect(await f.preview({...f.other, question})).toEqual(denied);
  const where = {...f.where, question};
  const {confirmation} = await f.preview(where);
  expect(confirmation).toBeTruthy();
  await f.store.work.decide(work.id, 'answer', 'Continue');
  expect(await f.post('open', {confirmation, action: 'Open'})).toEqual(denied);
  expect(await f.preview(where)).toEqual(denied);
});

it('rejects target, key and fence assertions carried in viewer or connector requests', async () => {
  const f = await fixture();
  await f.approve();
  const {confirmation} = await f.preview();
  for (const forged of [{profile: randomUUID()}, {tab: randomUUID()}, {broker: pin()}, {fenced: true}, {owner: f.owner}]) {
    expect(await f.post('open', {action: 'Open', confirmation, ...forged})).toEqual(denied);
    expect(await f.post('open', {action: 'Open', confirmation, ...forged}, {authorization: 'Bearer '+pin()})).toEqual(denied);
  }
  expect(f.indicator).not.toHaveBeenCalled();
  const grant = await f.post('open', {confirmation, action: 'Open'});
  const binding = JSON.parse(grant.binding);
  expect(binding).toMatchObject({...f.where, protocol: 'synauta-live/1', owner: f.owner, viewer: f.viewer,
    pin: f.approval.fingerprint, generation: f.approval.generation});
  for (const field of Object.keys(binding)) {
    await expect(f.socket().consume({...grant, binding: JSON.stringify({...binding, [field]: randomUUID()}),
      viewer: f.viewer})).rejects.toThrow();
  }
  expect(await f.post('open', {confirmation, action: 'Open'})).toEqual(denied);
  await f.post('revoke', {lease: binding.lease});
  await expect(f.socket().consume({...grant, viewer: f.viewer})).rejects.toThrow();
});
