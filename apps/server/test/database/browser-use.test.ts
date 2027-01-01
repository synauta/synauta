// SPDX-License-Identifier: AGPL-3.0-only
// P4 on the server: an agent's browser tool, as its connector reports it, is kept and shown with the agent;
// a sign-in the agent cannot do ends its turn with a question, and the work continues after the owner's answer.
// The work here is not software: booking a community hall on a website.
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, WorkItemCreate, type Feature, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';
import { RoomStore } from '../../src/store.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AttachmentService } from '../../src/attachments.js';
import { LocalAttachmentStorage } from '../../src/attachment-storage.js';
import { createApp } from '../../src/app.js';
import { RunnerClient } from '../../../../packages/runner/src/client.js';
import { AcpExecutor } from '../../../../packages/acp/dist/adapter.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Browser test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

const FEATURES: Feature[] = ['task-handoff', 'execution-timing', 'dispatch', 'artifacts', 'browser-tools'];
const BROWSER = {tool: 'playwright' as const, visible: true, persistentProfile: true};

it('keeps the browser tool a connector reports with browser-tools, shows it with the agent, and never sends it back to connectors', async () => {
  const model = await store.createModel({name: 'Booker', providerRef: 'mock', model: 'a'}), runner = model.executionTarget.slice(7);
  await runners.register(runner, {protocol: 'v1', software:testSoftware, features: FEATURES, instances: [{id: model.id, capabilities: {...chatCapabilities, browser: BROWSER}}], repositoryBindings: []});
  expect((await store.listModels()).find(m => m.id === model.id)?.browser).toEqual(BROWSER);
  // What connectors receive keeps its fixed shape: released connectors reject unknown instance fields.
  const registered = await runners.register(runner, {protocol: 'v1', software:testSoftware, features: FEATURES, instances: [{id: model.id, capabilities: {...chatCapabilities, browser: BROWSER}}], repositoryBindings: []});
  expect(registered.instances[0]).not.toHaveProperty('browser');
  // A connector without the feature cannot report one: the agent shows none.
  await runners.register(runner, {protocol: 'v1', software:testSoftware, features: ['task-handoff', 'execution-timing'], instances: [{id: model.id, capabilities: chatCapabilities}], repositoryBindings: []});
  expect((await store.listModels()).find(m => m.id === model.id)?.browser).toBeNull();
});

it('a sign-in the agent cannot do ends its turn with a question; the owner signs in, answers, and the work continues', async () => {
  const room = await store.createRoom({title: 'Hall booking', mode: 'collaborative', limits: {}});
  const a = await store.createModel({name: 'Booker', providerRef: 'mock', model: 'a'}), b = await store.createModel({name: 'Checker', providerRef: 'mock', model: 'b'});
  const maker = await store.addParticipant(room.id, {modelId: a.id, handle: 'booker', displayName: 'Booker', position: 0});
  const reviewer = await store.addParticipant(room.id, {modelId: b.id, handle: 'checker', displayName: 'Checker', position: 1});
  for (const m of [a, b]) await runners.register(m.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: FEATURES, instances: [{id: m.id, capabilities: {...chatCapabilities, browser: BROWSER}}], repositoryBindings: []});
  const item = await store.work.create(room.id, WorkItemCreate.parse({title: 'Book the hall', brief: 'Book the community hall for 12 May on the booking website.', acceptance: ['The hall is booked for 12 May'], makerId: maker.id, reviewerIds: [reviewer.id]}));
  const claim = async () => (await runners.claim(a.executionTarget.slice(7), randomUUID())).work!;
  const finish = async (w: RemoteWork, result: TurnResultInput) => {
    const runner = w.instance.executionTarget.slice(7);
    await runners.event(runner, EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result}}));
    await runners.complete(runner, CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic reply'}));
  };
  const first = await claim();
  await finish(first, {type: 'question', question: 'The booking site asks for a sign-in. Please sign in to example.com in my browser window, then answer to continue.', options: []} as TurnResultInput);
  const asked = (await store.work.get(item.id)).item;
  expect(asked).toMatchObject({state: 'waiting_for_you', pending: {kind: 'question'}, outcome: 'needs_you'});
  expect(asked.pending?.detail).toContain('sign in to example.com in my browser window');
  await store.work.decide(item.id, 'answer', 'Signed in now; please continue.');
  const next = await claim();
  expect(next.task?.work).toMatchObject({stage: 'make', role: 'maker'});
  expect(next.task?.work?.carry).toContain('Signed in now; please continue.');
  await finish(next, {type: 'ready_for_review', summary: 'Booked the hall for 12 May.', checks: 'The confirmation page shows 12 May.', outputs: []} as TurnResultInput);
  expect((await store.work.get(item.id)).item.stage).toBe('review');
});

it('a screenshot the agent saved reaches the room as an attachment of its reply, byte for byte', async () => {
  const root = await mkdtemp(join(tmpdir(), 'synauta-browser-flow-'));
  const registration = await runners.create('Browser flow');
  const credentialFile = join(root, 'credential');
  const {writeFile} = await import('node:fs/promises'); await writeFile(credentialFile, registration.credential, {mode: 0o600});
  // The plain store's createModel: the protocol fixture would bind the agent to a connection of its own.
  const model = await RoomStore.prototype.createModel.call(store, {name: 'Booker', kind: 'agent', adapter: 'external-agent', providerRef: 'external', model: 'fixture', executionTarget: 'runner:' + registration.runner.id});
  const connection = {server: 'http://localhost', credentialFile, stateDirectory: join(root, 'state'), instances: [{id: model.id}]};
  const executor = new AcpExecutor({connection, agents: [{instanceId: model.id, command: process.execPath, args: [fileURLToPath(new URL('../../../../packages/acp/test/fixture.mjs', import.meta.url))], cwd: root}]}, async () => ({outcome: {outcome: 'cancelled'}}));
  const files = new AttachmentService(pool, store.ownerId, new LocalAttachmentStorage(join(root, 'files')));
  const app = createApp({ownerToken: 'f'.repeat(64), store, attachments: files, ready: async () => {}});
  const client = new RunnerClient(connection, executor, async (input, init) => app.request(String(input), init));
  try {
    await executor.start(); await client.register();
    const room = await store.createRoom({title: 'Hall booking', mode: 'human_only'});
    await store.addParticipant(room.id, {modelId: model.id, handle: 'booker', displayName: 'Booker', position: 0});
    await store.postMessage(room.id, '@booker fixture:attach', randomUUID());
    expect(await client.once()).toBe(true);
    const reply = (await store.history(room.id, 0, 200)).messages.find(m => m.authorKind === 'participant')!;
    expect(reply.body).toBe('Screenshot attached.');
    expect(reply.attachments.map(a => a.filename)).toEqual(['screenshot.png']);
    expect((await files.bytes(reply.attachments[0]!.id)).bytes.toString('base64')).toBe('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==');
  } finally { client.stop(); await executor.close(); await rm(root, {recursive: true, force: true}); }
});
