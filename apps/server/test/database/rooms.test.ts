import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import pg from 'pg';
import { RoomStore } from '../../src/store.js';
import { applyMigrations } from '../../src/database.js';
import { createApp } from '../../src/app.js';
import { ModelWorker, modelFactory } from '../../src/worker.js';
import type { Providers } from '../../src/providers.js';
import type { PreparedContext } from '../../src/context.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 12});
const token = 'a'.repeat(64);
const auth = {authorization: `Bearer ${token}`};
const exec = promisify(execFile);
const calls: {model: string; context: PreparedContext; authorization: string | undefined; time: number}[] = [];
const workers: ModelWorker[] = [];
let providers: Providers;
let store: RoomStore;
const mock = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', chunk => chunks.push(Buffer.from(chunk)));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(chunks).toString()) as {model: string; messages: {content: string}[]};
    const context = JSON.parse(body.messages[1]!.content) as PreparedContext;
    calls.push({model: body.model, context, authorization: req.headers.authorization, time: Date.now()});
    if (body.model === 'fail') { res.writeHead(500).end('synthetic-provider-private-detail'); return; }
    const answer = body.model === 'mentions' ? '@all @alpha ```request_reply beta``` is just text' : `${body.model}: observed ${context.messages.filter(m => m.author !== 'Owner').map(m => m.body).join(' | ') || 'initial prompt'}`;
    const send = () => { if (!res.destroyed) res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({choices: [{message: {content: answer}}], usage: {prompt_tokens: 7, completion_tokens: 11}})); };
    if (body.model === 'timeout') setTimeout(send, 2000).unref();
    else if (body.model === 'slow') setTimeout(send, 300).unref();
    else send();
  });
});

beforeAll(async () => {
  await applyMigrations(pool);
  await new Promise<void>(resolve => mock.listen(0, '127.0.0.1', resolve));
  providers = new Map([['mock', {baseUrl: `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`, apiKey: 'synthetic-secret', tokenParameter: 'max_tokens'}]]);
});
beforeEach(async () => {
  await Promise.all(workers.splice(0).map(worker => worker.stop()));
  calls.length = 0;
  const owner = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Example', $1) RETURNING id", [`test:${crypto.randomUUID()}`]);
  store = new RoomStore(pool, owner.rows[0]!.id);
});
afterAll(async () => {
  await Promise.all(workers.splice(0).map(worker => worker.stop()));
  mock.closeAllConnections();
  await new Promise<void>(resolve => mock.close(() => resolve()));
  await pool.end();
});
async function roomWithModels(first = 'model-a', second = 'model-b', maxRunSeconds = 5) {
  const room = await store.createRoom({title: 'Synthetic design', limits: {maxRunSeconds, maxInputTokens: 16000, maxOutputTokens: 100}});
  const a = await store.createModel({name: 'First', providerRef: 'mock', model: first});
  const b = await store.createModel({name: 'Second', providerRef: 'mock', model: second});
  const alpha = await store.addParticipant(room.id, {modelId: a.id, handle: 'alpha', displayName: 'Alpha', position: 0});
  const beta = await store.addParticipant(room.id, {modelId: b.id, handle: 'beta', displayName: 'Beta', position: 1});
  return {room, alpha, beta};
}
function start(concurrency = 4) { const worker = new ModelWorker(store, modelFactory(providers), concurrency); workers.push(worker); worker.start(); return worker; }
async function settled(roomId: string) {
  await expect.poll(async () => (await store.listRuns(roomId)).every(run => !['queued', 'running'].includes(run.status)), {timeout: 8000, interval: 50}).toBe(true);
  return store.listRuns(roomId);
}

describe('persistent model rooms on PostgreSQL', () => {
  it('stores plain text without dispatch, and rolls back an unknown mention', async () => {
    const {room} = await roomWithModels();
    expect((await store.postMessage(room.id, 'A plain note', 'plain')).runs).toEqual([]);
    await expect(store.postMessage(room.id, '@missing question', 'missing')).rejects.toMatchObject({code: 'unknown_participant_handle'});
    const history = await store.history(room.id);
    expect(history.messages.map(m => m.seq)).toEqual([1]);
    expect(await store.listRuns(room.id)).toEqual([]);
  });
  it('persists a human turn exactly once under concurrent retries and rejects changed payloads', async () => {
    const {room} = await roomWithModels();
    const results = await Promise.all([store.postMessage(room.id, '@all Review this', 'same'), store.postMessage(room.id, '@all Review this', 'same')]);
    expect(results[0].message.id).toBe(results[1].message.id);
    expect(results.map(r => r.replayed).sort()).toEqual([false, true]);
    expect(await store.listRuns(room.id)).toHaveLength(2);
    await expect(store.postMessage(room.id, 'Changed text', 'same')).rejects.toMatchObject({code: 'idempotency_conflict'});
  });
  it('runs @all in room order and the second model sees the first reply', async () => {
    const {room} = await roomWithModels();
    await store.postMessage(room.id, '@all Review the proposed design', 'all'); start();
    const runs = await settled(room.id);
    expect(runs.every(run => run.status === 'succeeded')).toBe(true);
    expect(calls.map(call => call.model)).toEqual(['model-a', 'model-b']);
    expect(calls[1]?.context.messages.some(m => m.body.includes('model-a:'))).toBe(true);
    expect(calls.every(call => call.authorization === 'Bearer synthetic-secret')).toBe(true);
    const history = await store.history(room.id);
    expect(history.messages.map(m => m.seq)).toEqual([1, 2, 3]);
    expect(history.messages.map(m => m.author)).toEqual(['Owner', 'alpha', 'beta']);
    expect(runs.every(run => run.usage?.outputTokens === 11 && run.metering === 'unmetered')).toBe(true);
    const persisted = (await pool.query<{context_upto_seq: number}>('SELECT context_upto_seq FROM runs WHERE room_id=$1 ORDER BY queue_seq', [room.id])).rows;
    expect(persisted.map(r => r.context_upto_seq)).toEqual([1, 2]);
  });
  it('single mentions reuse shared history and generated mentions cannot trigger a follow-up', async () => {
    const {room} = await roomWithModels('mentions');
    const worker = start();
    await store.postMessage(room.id, '@alpha First question', 'first'); await settled(room.id);
    expect(calls).toHaveLength(1);
    await store.postMessage(room.id, '@beta What do you think?', 'second'); await settled(room.id);
    expect(calls.map(c => c.model)).toEqual(['mentions', 'model-b']);
    expect(calls[1]?.context.messages.some(m => m.body.includes('@all @alpha'))).toBe(true);
    await worker.tick();
    expect(await store.listRuns(room.id)).toHaveLength(2);
  });
  it('serializes same-room claims across workers while different rooms can run concurrently', async () => {
    const first = await roomWithModels('slow', 'slow');
    const second = await roomWithModels('slow', 'slow');
    await store.postMessage(first.room.id, '@all Question one', 'one');
    await store.postMessage(second.room.id, '@alpha Question two', 'two');
    const claims = await Promise.all([store.claim(), store.claim(), store.claim()]);
    const held = claims.filter(c => c !== null);
    expect(held).toHaveLength(2);
    expect(new Set(held.map(c => c.run.roomId)).size).toBe(2);
    for (const claim of held) await store.finish(claim, {status: 'succeeded', text: 'Synthetic first result'});
    start(2); await settled(first.room.id);
    expect((await store.history(second.room.id)).messages.at(-1)?.body).toBe('Synthetic first result');
  });
  it('marks an expired lease interrupted, cancels queued siblings and never replays automatically', async () => {
    const {room} = await roomWithModels();
    await store.postMessage(room.id, '@all Question', 'lease');
    const claim = (await store.claim())!;
    expect(await store.renew(claim)).toBe(true);
    await pool.query("UPDATE runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [claim.run.id]);
    expect(await store.renew(claim)).toBe(false);
    const restarted = new RoomStore(pool, store.ownerId);
    expect(await restarted.recoverExpired()).toBe(1);
    expect(await restarted.claim()).toBeNull();
    expect((await restarted.listRuns(room.id)).map(r => r.status).sort()).toEqual(['cancelled', 'interrupted']);
    await restarted.finish(claim, {status: 'succeeded', text: '@all A late result'});
    await restarted.finish(claim, {status: 'succeeded', text: 'Duplicate result'});
    const late = (await restarted.history(room.id)).messages.filter(m => m.late);
    expect(late).toHaveLength(1);
    expect(late[0]?.body).toBe('@all A late result');
    expect((await restarted.getRun(claim.run.id)).status).toBe('interrupted');
    const retry = await restarted.retry(claim.run.id, 'retry-once');
    expect((await restarted.retry(claim.run.id, 'retry-once')).id).toBe(retry.id);
    expect(retry.parentRunId).toBe(claim.run.id);
    expect(retry.chainId).not.toBe(claim.run.chainId);
  });
  it('rejects stale fencing tokens and ignores repeated successful completions', async () => {
    const {room} = await roomWithModels();
    await store.postMessage(room.id, '@alpha Question', 'fence');
    const claim = (await store.claim())!;
    await store.finish({...claim, fence: claim.fence + 1}, {status: 'succeeded', text: 'Stale'});
    expect((await store.getRun(claim.run.id)).status).toBe('running');
    await store.finish(claim, {status: 'succeeded', text: 'Good'});
    await store.finish(claim, {status: 'succeeded', text: 'Duplicate'});
    expect((await store.history(room.id)).messages.map(m => m.body)).toEqual(['@alpha Question', 'Good']);
  });
  it('returns a deterministic conflict when different rooms concurrently reuse a retry key', async () => {
    const first = await roomWithModels(); const second = await roomWithModels();
    await store.postMessage(first.room.id, '@alpha Question', 'first-retry-source');
    await store.postMessage(second.room.id, '@alpha Question', 'second-retry-source');
    const a = (await store.claim())!; const b = (await store.claim())!;
    await store.finish(a, {status: 'failed', errorCode: 'model_unavailable'});
    await store.finish(b, {status: 'failed', errorCode: 'model_unavailable'});
    const results = await Promise.allSettled([store.retry(a.run.id, 'shared-key'), store.retry(b.run.id, 'shared-key')]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find(result => result.status === 'rejected');
    expect(rejected?.status === 'rejected' && rejected.reason).toMatchObject({code: 'idempotency_conflict', status: 409});
    const queued = [...await store.listRuns(first.room.id), ...await store.listRuns(second.room.id)].filter(run => run.status === 'queued');
    expect(queued).toHaveLength(1);
  });
  it('redacts failures and prevents the remaining fan-out from making paid calls', async () => {
    const {room} = await roomWithModels('fail');
    await store.postMessage(room.id, '@all Question', 'failure'); start();
    const runs = await settled(room.id);
    expect(runs.map(r => r.status).sort()).toEqual(['cancelled', 'failed']);
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(await store.history(room.id))).not.toContain('synthetic-provider-private-detail');
    expect(runs.find(r => r.status === 'failed')?.errorCode).toBe('model_unavailable');
  });
  it('rejects an oversized context before inference and stops a turn after reported output overrun', async () => {
    const first = await roomWithModels();
    await store.postMessage(first.room.id, `@all ${'x'.repeat(9000)}`, 'oversize'); start();
    const rejected = await settled(first.room.id);
    expect(rejected.find(run => run.status === 'failed')?.errorCode).toBe('trigger_exceeds_context_budget');
    expect(calls).toHaveLength(0);
    const second = await roomWithModels();
    await pool.query("UPDATE rooms SET limits=jsonb_set(limits,'{maxOutputTokens}','1') WHERE id=$1", [second.room.id]);
    await store.postMessage(second.room.id, '@all Short answer', 'overrun');
    const exceeded = await settled(second.room.id);
    expect(exceeded.find(run => run.status === 'failed')?.errorCode).toBe('output_limit_exceeded');
    expect(exceeded.find(run => run.status === 'failed')?.usage?.outputTokens).toBe(11);
    expect(calls).toHaveLength(1);
  });
  it('bounds real HTTP inference duration and interrupts active work on worker shutdown', async () => {
    const {room} = await roomWithModels('timeout', 'model-b', 1);
    await store.postMessage(room.id, '@alpha Question', 'timeout'); start();
    expect((await settled(room.id))[0]?.errorCode).toBe('run_timeout');
    const second = await roomWithModels('timeout');
    await store.postMessage(second.room.id, '@alpha Question', 'shutdown');
    await expect.poll(async () => (await store.listRuns(second.room.id))[0]?.status).toBe('running');
    await Promise.all(workers.splice(0).map(w => w.stop()));
    expect((await store.listRuns(second.room.id))[0]?.status).toBe('interrupted');
  });
  it('keeps messages and audit events append-only in the database', async () => {
    const {room} = await roomWithModels();
    const accepted = await store.postMessage(room.id, '@alpha Question', 'immutable');
    await expect(pool.query("UPDATE messages SET body='changed' WHERE id=$1", [accepted.message.id])).rejects.toMatchObject({code: '23000'});
    await expect(pool.query('DELETE FROM messages WHERE id=$1', [accepted.message.id])).rejects.toMatchObject({code: '23000'});
    await expect(pool.query("UPDATE run_events SET type='changed' WHERE run_id=$1", [accepted.runs[0]!.id])).rejects.toMatchObject({code: '23000'});
  });
  it('prevents cross-owner reads and writes and rejects duplicate room handles', async () => {
    const {room, alpha} = await roomWithModels();
    const other = new RoomStore(pool, crypto.randomUUID());
    await expect(other.history(room.id)).rejects.toMatchObject({code: 'room_not_found'});
    await expect(other.postMessage(room.id, 'other', 'other')).rejects.toMatchObject({code: 'room_not_found'});
    await expect(store.addParticipant(room.id, {modelId: alpha.modelId, handle: 'alpha', displayName: 'Duplicate', position: 3})).rejects.toMatchObject({code: 'handle_exists'});
  });
  it('exposes authenticated API validation and paginated immutable history', async () => {
    const {room} = await roomWithModels();
    const app = createApp({ownerToken: token, ready: async () => undefined, store, providers});
    expect((await app.request('/v1/rooms')).status).toBe(401);
    expect((await app.request(`/v1/rooms/${room.id}/messages`, {method: 'POST', headers: {...auth, 'content-type': 'application/json'}, body: JSON.stringify({body: 'No key'})})).status).toBe(400);
    const invalid = await app.request('/v1/models', {method: 'POST', headers: {...auth, 'content-type': 'application/json'}, body: '{invalid'});
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({error: 'invalid_request'});
    for (let n = 0; n < 3; n++) await store.postMessage(room.id, `Plain ${n}`, `page-${n}`);
    const history = await store.history(room.id, 1, 1);
    expect(history.messages.map(m => m.seq)).toEqual([2]);
    expect(history.nextAfterSeq).toBe(2); expect(history.hasMore).toBe(true);
    const schema = await (await app.request('/v1/openapi.json', {headers: auth})).json() as {paths: Record<string, unknown>};
    expect(schema.paths).toHaveProperty('/v1/rooms/{id}/messages');
    expect(schema.paths).not.toHaveProperty('/v1/runs/claim');
  });
  it('supports a real CLI process over authenticated HTTP', async () => {
    const {room} = await roomWithModels();
    const app = createApp({ownerToken: token, ready: async () => undefined, store, providers});
    const server = serve({fetch: app.fetch, port: 0, hostname: '127.0.0.1'});
    if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
    const dir = await mkdtemp(join(tmpdir(), 'synauta-cli-'));
    const tokenFile = join(dir, 'token'); await writeFile(tokenFile, token, {mode: 0o600});
    start();
    try {
      const result = await exec(process.execPath, ['packages/cli/dist/main.js', 'say', '--room', room.id, '--text', '@all CLI smoke', '--request-id', 'cli-fixed'], {
        env: {...process.env, SYNAUTA_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, SYNAUTA_OWNER_TOKEN_FILE: tokenFile}, timeout: 10000
      });
      const parsed = JSON.parse(result.stdout) as {runs: {status: string}[]; history: {messages: unknown[]}};
      expect(parsed.runs.map(run => run.status)).toEqual(['succeeded', 'succeeded']);
      expect(parsed.history.messages).toHaveLength(3);
      expect(result.stderr).not.toContain(token);
    } finally { if ('closeAllConnections' in server) server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dir, {recursive: true, force: true}); }
  });
});
