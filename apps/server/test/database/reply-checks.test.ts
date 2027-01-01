// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.4: a connector reports whether each agent answered its one-word check, and the owner sees it until the agent works.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, type Model } from '@synauta/contracts';
import { testSoftware } from './software.js';
import { applyMigrations } from '../../src/database.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';
import { RunStreams } from '../../src/live.js';
import { createApp } from '../../src/app.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Reply test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store, new RunStreams()); });

const runnerOf = (model: Model) => model.executionTarget.slice(7);
const checkOf = async (id: string) => (await store.listModels()).find(m => m.id === id)?.replyCheck;
const agent = (name: string) => store.createModel({name, providerRef: 'mock', model: 'a'});

it('takes reports only from the connection that runs the agent, and only fixed results', async () => {
  const ownerToken = randomUUID() + randomUUID(), app = createApp({ownerToken, store, ready: async () => {}});
  const mine = await agent('Mine'), other = await agent('Other');
  const {credential} = await runners.rotate(runnerOf(mine));
  const send = (body: unknown, token = credential) => app.request('/v1/runners/reply-checks', {method: 'POST', headers: {'content-type': 'application/json', authorization: 'Bearer ' + token}, body: JSON.stringify(body)});
  expect(await checkOf(mine.id)).toBeNull();
  expect((await send({checks: [{instanceId: mine.id, result: 'sign_in'}]})).status).toBe(200);
  expect(await checkOf(mine.id)).toMatchObject({result: 'sign_in'});
  expect((await send({checks: [{instanceId: mine.id, result: 'sign_in'}]}, ownerToken)).status).toBe(401);
  // Another connection's agent refuses the whole report.
  expect((await send({checks: [{instanceId: mine.id, result: 'replied'}, {instanceId: other.id, result: 'failed'}]})).status).toBe(404);
  expect(await checkOf(mine.id)).toMatchObject({result: 'sign_in'}); expect(await checkOf(other.id)).toBeNull();
  expect((await send({checks: [{instanceId: mine.id, result: 'the raw error text'}]})).status).toBe(400);
  expect((await send({checks: [{instanceId: mine.id, result: 'replied'}]})).status).toBe(200);
  expect(await checkOf(mine.id)).toMatchObject({result: 'replied'});
});

it('clears a failed check when the agent replies in a room, keeps it when the turn fails, and never sends it to connectors', async () => {
  const model = await agent('Worker'), runner = runnerOf(model);
  const room = await store.createRoom({title: 'Checks', mode: 'collaborative'});
  await store.addParticipant(room.id, {modelId: model.id, handle: 'worker', displayName: 'Worker', position: 0});
  const registration = {protocol: 'v1', software: testSoftware, features: ['execution-timing' as const], instances: [{id: model.id, capabilities: chatCapabilities}], repositoryBindings: []};
  await runners.register(runner, registration);
  await runners.reportReplies(runner, [{instanceId: model.id, result: 'failed'}]);
  expect((await runners.register(runner, registration)).instances[0]).not.toHaveProperty('replyCheck');
  for (const status of ['failed', 'succeeded'] as const) {
    await store.postMessage(room.id, '@worker hello', randomUUID());
    const work = (await runners.claim(runner, randomUUID())).work!;
    expect(work.instance).not.toHaveProperty('replyCheck');
    await runners.complete(runner, CompletePost.parse({runId: work.lease.runId, fencingToken: work.lease.fencingToken, status, ...status === 'succeeded' ? {text: 'Hello'} : {errorCode: 'adapter_failed'}}));
    const check = await checkOf(model.id);
    if (status === 'failed') expect(check).toMatchObject({result: 'failed'}); else expect(check).toBeNull();
  }
});
