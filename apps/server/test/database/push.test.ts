import { createECDH, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import pg from 'pg';
import { applyMigrations } from '../../src/database.js';
import { RoomStore } from '../../src/store.js';
import { PushService } from '../../src/push.js';
import type { PushSender } from '../../src/push.js';
import { createApp } from '../../src/app.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8});
const key = createECDH('prime256v1'); key.generateKeys();
const config = {subject: 'https://example.invalid/contact', publicKey: key.getPublicKey().toString('base64url'), privateKey: key.getPrivateKey().toString('base64url')};
const token = 'd'.repeat(64); const auth = {authorization: `Bearer ${token}`};
let store: RoomStore; let push: PushService;
const sender = vi.fn<PushSender>(async () => {});
function registration() {
  const browser = createECDH('prime256v1'); browser.generateKeys();
  return {publicKey: config.publicKey, subscription: {endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`, keys: {p256dh: browser.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url')}}};
}
async function room() {
  const room = await store.createRoom({title: 'Synthetic confidential room', mode: 'collaborative', limits: {maxFollowups: 1}});
  const model = await store.createModel({name: 'Private model', providerRef: 'synthetic', model: 'synthetic'});
  await store.addParticipant(room.id, {modelId: model.id, handle: 'alpha', displayName: 'Private participant', position: 0});
  return room;
}
async function deliveries() { return (await pool.query('SELECT d.* FROM push_deliveries d JOIN push_subscriptions s ON s.id=d.subscription_id WHERE s.owner_id=$1 ORDER BY d.created_at,d.id', [store.ownerId])).rows; }
beforeAll(async () => { await applyMigrations(pool); });
beforeEach(async () => {
  const owner = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Example',$1) RETURNING id", [`push-test:${crypto.randomUUID()}`]);
  store = new RoomStore(pool, owner.rows[0]!.id); sender.mockReset(); sender.mockResolvedValue(undefined);
  push = new PushService(pool, store.ownerId, config, sender);
});
afterAll(async () => { await pool.end(); });

it('requires owner authentication and same-origin CSRF; never exposes subscription capabilities', async () => {
  const app = createApp({store, push, ownerToken: token, ready: async () => {}});
  const input = registration();
  expect((await app.request('/v1/push')).status).toBe(401);
  const login = await app.request('/auth/login', {method: 'POST', headers: {origin: 'http://localhost', 'content-type': 'application/json'}, body: JSON.stringify({token})});
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const session = await login.json() as {csrf: string};
  const options = {method: 'POST', headers: {cookie, origin: 'http://localhost', 'content-type': 'application/json'}, body: JSON.stringify(input)};
  expect((await app.request('/v1/push/subscription', options)).status).toBe(403);
  expect((await app.request('/v1/push/subscription', {...options, headers: {...options.headers, origin: 'https://evil.invalid', 'x-synauta-csrf': session.csrf}})).status).toBe(403);
  const saved = await app.request('/v1/push/subscription', {...options, headers: {...options.headers, 'x-synauta-csrf': session.csrf}});
  expect(saved.status).toBe(200); expect(await saved.json()).toEqual({ok: true});
  const settings = await app.request('/v1/push', {headers: auth});
  expect(settings.headers.get('cache-control')).toBe('no-store'); expect(await settings.json()).toEqual({enabled: true, publicKey: config.publicKey});
  const bad = {...input, subscription: {...input.subscription, endpoint: 'https://127.0.0.1/private'}};
  const denied = await app.request('/v1/push/subscription', {method: 'POST', headers: {...auth, 'content-type': 'application/json'}, body: JSON.stringify(bad)});
  expect(denied.status).toBe(400); expect(await denied.text()).not.toContain('127.0.0.1');
  const other = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Other',$1) RETURNING id", [`push-test:${crypto.randomUUID()}`]);
  const another = new PushService(pool, other.rows[0]!.id, config, sender);
  await expect(another.subscribe(input)).rejects.toMatchObject({code: 'push_subscription_conflict'});
  await another.unsubscribe(input.subscription.endpoint);
  expect((await pool.query('SELECT id FROM push_subscriptions WHERE owner_id=$1', [store.ownerId])).rowCount).toBe(1);
});

it('enqueues replies, limit pauses, failures and interruptions durably without message content', async () => {
  const input = registration(); await push.subscribe(input); await push.subscribe(input);
  const first = await room(); await store.postMessage(first.id, 'Private note without a mention', 'plain');
  expect(await deliveries()).toHaveLength(0);
  await store.postMessage(first.id, '@alpha Confidential question', 'start');
  const request = {type: 'request_reply' as const, target: 'alpha', reason: 'Synthetic follow-up', confidence: 1};
  const claim = (await store.claim())!;
  await store.finish(claim, {status: 'succeeded', text: 'Confidential answer', replyRequests: [request]});
  await store.finish(claim, {status: 'succeeded', text: 'Duplicate must be ignored'});
  const next = (await store.claim())!; await store.finish(next, {status: 'succeeded', text: 'Second answer', replyRequests: [request]});
  const second = await room(); await store.postMessage(second.id, '@alpha Fail', 'fail');
  await store.finish((await store.claim())!, {status: 'failed', errorCode: 'model_unavailable'});
  const third = await room(); await store.postMessage(third.id, '@alpha Interrupt', 'interrupt');
  const interrupted = (await store.claim())!;
  await pool.query("UPDATE runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [interrupted.run.id]);
  await store.recoverExpired(); await store.recoverExpired();
  await store.finish(interrupted, {status: 'succeeded', text: 'Late reply'});
  expect((await deliveries()).map(d => d.kind).sort()).toEqual(['chain_paused','failed','interrupted','succeeded','succeeded']);
  const restarted = new PushService(pool, store.ownerId, config, sender);
  while (await restarted.dispatchOnce()) { /* Drain the durable test queue. */ }
  expect(sender).toHaveBeenCalledTimes(5);
  const payloads = sender.mock.calls.map(call => call[1]);
  expect(JSON.stringify(payloads)).not.toMatch(/Confidential|Private|answer|question|model|alpha/);
  expect(payloads.every(payload => Object.keys(payload).sort().join(',') === 'eventId,kind,roomId,version')).toBe(true);
  expect((await deliveries()).every(d => d.state === 'sent')).toBe(true);
  await push.subscribe(registration());
  expect(await restarted.dispatchOnce()).toBe(false);
});

it('rolls back notification delivery with its run completion and suppresses owner-stopped results', async () => {
  await push.subscribe(registration()); const first = await room();
  await store.postMessage(first.id, '@alpha Test', 'rollback'); const claim = (await store.claim())!;
  const original = pool.connect.bind(pool); let rejectOnce = true;
  const spy = vi.spyOn(pool, 'connect').mockImplementation(async () => {
    const client = await original(); const query = client.query.bind(client);
    const wrapped = vi.spyOn(client, 'query').mockImplementation(((sql: string, values?: unknown[]) => {
      if (rejectOnce && sql.startsWith('INSERT INTO push_deliveries')) { rejectOnce = false; return Promise.reject(new Error('Synthetic transaction interruption')); }
      return query(sql, values);
    }) as typeof client.query);
    const release = client.release.bind(client); client.release = error => { wrapped.mockRestore(); client.release = release; release(error); };
    return client;
  });
  try { await expect(store.finish(claim, {status: 'succeeded', text: 'Rolled back'})).rejects.toThrow(); }
  finally { spy.mockRestore(); }
  expect((await store.getRun(claim.run.id)).status).toBe('running'); expect(await deliveries()).toHaveLength(0);
  await store.stopRun(claim.run.id); await store.finish(claim, {status: 'succeeded', text: 'Late cancelled result'});
  expect(await deliveries()).toHaveLength(0);
});

it('leases work across concurrent senders, retries transient errors, and removes expired endpoints', async () => {
  const input = registration(); await push.subscribe(input); const first = await room();
  await store.postMessage(first.id, '@alpha Start', 'retry'); await store.finish((await store.claim())!, {status: 'succeeded', text: 'Synthetic reply'});
  sender.mockRejectedValueOnce({statusCode: 503, body: 'Private provider body'});
  await Promise.all([push.dispatchOnce(), new PushService(pool, store.ownerId, config, sender).dispatchOnce()]);
  expect(sender).toHaveBeenCalledTimes(1); expect((await deliveries())[0]).toMatchObject({state: 'pending', attempts: 1});
  expect(await push.dispatchOnce()).toBe(false);
  const id = (await deliveries())[0]!.id;
  await pool.query("UPDATE push_deliveries SET state='sending',lease_until=now()-interval '1 second' WHERE id=$1", [id]);
  await new PushService(pool, store.ownerId, config, sender).dispatchOnce();
  expect(sender).toHaveBeenCalledTimes(2); expect((await deliveries())[0]).toMatchObject({state: 'sent', attempts: 2});
  await store.postMessage(first.id, '@alpha Again', 'expired'); await store.finish((await store.claim())!, {status: 'failed'});
  sender.mockRejectedValueOnce({statusCode: 410}); await push.dispatchOnce();
  expect(await deliveries()).toHaveLength(0);
  expect((await pool.query('SELECT id FROM push_subscriptions WHERE owner_id=$1', [store.ownerId])).rowCount).toBe(0);
});

it('cancels pending delivery on unsubscribe and bounds subscriptions, retries, expiry and key changes', async () => {
  const input = registration(); await push.subscribe(input); const first = await room();
  await store.postMessage(first.id, '@alpha Start', 'cancel'); await store.finish((await store.claim())!, {status: 'succeeded', text: 'Synthetic reply'});
  await push.unsubscribe(input.subscription.endpoint); expect(await push.dispatchOnce()).toBe(false);
  expect(await deliveries()).toHaveLength(0);
  await expect(push.subscribe({...input, publicKey: 'a'.repeat(87)})).rejects.toMatchObject({code: 'push_key_changed'});
  await expect(push.subscribe({...input, subscription: {...input.subscription, expirationTime: 1}})).rejects.toMatchObject({code: 'push_subscription_expired'});
  await expect(new PushService(pool, store.ownerId).subscribe(input)).rejects.toMatchObject({code: 'push_not_configured'});
  for (let i = 0; i < 16; i++) await push.subscribe(registration());
  await expect(push.subscribe(registration())).rejects.toMatchObject({code: 'push_subscription_limit'});
  await store.postMessage(first.id, '@alpha Retry ceiling', 'ceiling'); await store.finish((await store.claim())!, {status: 'failed'});
  const rows = await deliveries(); const id = rows[0]!.id;
  await pool.query('DELETE FROM push_deliveries WHERE subscription_id IN (SELECT id FROM push_subscriptions WHERE owner_id=$1) AND id<>$2', [store.ownerId, id]);
  await pool.query('UPDATE push_deliveries SET attempts=5 WHERE id=$1', [id]);
  sender.mockRejectedValueOnce({statusCode: 429}); await push.dispatchOnce();
  expect((await deliveries())[0]).toMatchObject({state: 'failed', attempts: 6}); expect(await push.dispatchOnce()).toBe(false);
  await pool.query("UPDATE push_deliveries SET state='pending',attempts=0,created_at=now()-interval '25 hours' WHERE id=$1", [id]);
  expect(await push.dispatchOnce()).toBe(false);
});
