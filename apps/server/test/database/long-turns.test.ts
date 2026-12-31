// SPDX-License-Identifier: AGPL-3.0-only
// P3 and P6 on the server: a work turn runs for the item's turn limit, the owner sees the time left and can
// extend it; the room shows the agent's steps; the owner's guidance reaches the connector of a running turn.
// The work here is not software: summarising a neighbourhood survey.
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { EventPost, RunnerControl, WorkItemCreate, WorkItemView, type Feature, type RemoteWork } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';
import { StepApprovals } from '../../src/step-approvals.js';
import { workStatus } from '../../src/work-status.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Long turns test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

const CURRENT: Feature[] = ['task-handoff', 'work-status', 'execution-timing', 'dispatch', 'long-turns'];
const OLDER: Feature[] = ['task-handoff', 'work-status', 'execution-timing', 'dispatch'];
async function setup(features = CURRENT, limits: object = {}) {
  const room = await store.createRoom({title: 'Survey', mode: 'collaborative', limits: {}});
  const a = await store.createModel({name: 'Writer', providerRef: 'mock', model: 'a'}), b = await store.createModel({name: 'Reader', providerRef: 'mock', model: 'b'});
  const maker = await store.addParticipant(room.id, {modelId: a.id, handle: 'writer', displayName: 'Writer', position: 0});
  const reviewer = await store.addParticipant(room.id, {modelId: b.id, handle: 'reader', displayName: 'Reader', position: 1});
  await runners.register(a.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features, instances: [{id: a.id, capabilities: chatCapabilities}], repositoryBindings: []});
  await runners.register(b.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features, instances: [{id: b.id, capabilities: chatCapabilities}], repositoryBindings: []});
  const item = await store.work.create(room.id, WorkItemCreate.parse({title: 'Summarise the survey', brief: 'Summarise the neighbourhood survey in three points.', acceptance: ['Three points'], makerId: maker.id, reviewerIds: [reviewer.id], limits}));
  const work = (await runners.claim(a.executionTarget.slice(7), randomUUID())).work!;
  return {room, a, item, work, runner: a.executionTarget.slice(7)};
}
const heartbeat = async (runner: string, w: RemoteWork) => RunnerControl.parse(await runners.control(runner, {runnerId: runner, leases: [{runId: w.lease.runId, fencingToken: w.lease.fencingToken}]}));
const send = (runner: string, w: RemoteWork, sequence: number, event: object) => runners.event(runner, EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence, event}));
const seconds = (w: RemoteWork) => (Date.parse(w.deadlineAt) - Date.now()) / 1000;

it('runs a work turn for the item\'s turn limit, not the room\'s reply limit, and never past the item\'s time left', async () => {
  // Default: two hours, although the room allows one hour per reply.
  const first = await setup();
  expect(seconds(first.work)).toBeGreaterThan(7190); expect(seconds(first.work)).toBeLessThanOrEqual(7200);
  expect((await store.work.get(first.item.id)).item.limits.turnSeconds).toBe(7200);
  // Five hours asked, three hours of execution time left: three hours.
  const capped = await setup(CURRENT, {turnSeconds: 5 * 3600, seconds: 3 * 3600});
  expect(seconds(capped.work)).toBeGreaterThan(3 * 3600 - 10); expect(seconds(capped.work)).toBeLessThanOrEqual(3 * 3600);
  // The owner can change the limit for later turns.
  const view = await store.work.extend(first.item.id, {turnSeconds: 4 * 3600});
  expect(view.limits.turnSeconds).toBe(4 * 3600);
});

it('keeps a running work turn when the owner saves the room settings, even with tighter conversation limits', async () => {
  const {room, work, runner} = await setup();
  const status = async () => (await pool.query<{status: string}>('SELECT status FROM runs WHERE id=$1', [work.lease.runId])).rows[0]!.status;
  // The settings form sends the limits with every save, unchanged.
  await store.updateRoom(room.id, {rules: 'Merging accepted items into the shared branch is approved.', limits: room.limits});
  expect(await status()).toBe('running');
  // Work turns run within their item's limits, not the room's limits for conversation replies.
  await store.updateRoom(room.id, {limits: {...room.limits, maxRunSeconds: 600, maxChainSeconds: 1200}});
  expect(await status()).toBe('running');
  const control = await heartbeat(runner, work);
  expect(control.cancellations).toEqual([]);
});

it('lists an item whose agent gave a reason longer than the view allows, with the reason cut', async () => {
  const {room, item} = await setup();
  await pool.query("UPDATE work_items SET state='waiting_for_you', pending=$2 WHERE id=$1", [item.id, JSON.stringify({kind: 'blocked', detail: 'x'.repeat(4200)})]);
  const listed = (await store.work.list(room.id)).map(v => WorkItemView.parse(v));
  expect(listed[0]!.pending!.detail).toHaveLength(4000);
  expect(listed[0]!.pending!.detail.endsWith('…')).toBe(true);
});

it('shows the time left and lets the owner extend a running turn; the new deadline reaches the connector', async () => {
  const {item, work, runner, room} = await setup(CURRENT, {seconds: 3 * 3600});
  const view = await store.work.get(item.id);
  expect(view.item.turn).toMatchObject({runId: work.lease.runId, deadlineAt: work.deadlineAt, controls: true});
  const status = (await workStatus(store, room.id)).find(s => s.runId === work.lease.runId)!;
  expect(status).toMatchObject({workItemId: item.id, turn: {deadlineAt: work.deadlineAt, controls: true}});
  const extended = await store.work.extendTurn(item.id, 30);
  expect(Date.parse(extended.turn!.deadlineAt) - Date.parse(work.deadlineAt)).toBe(30 * 60000);
  expect((await heartbeat(runner, work)).deadlines).toEqual([{runId: work.lease.runId, deadlineAt: extended.turn!.deadlineAt}]);
  // Within the item's execution time left (3 h from the start): asking for 4 more hours gives what is left.
  // The server's clock and the database's time used are read separately, so allow a second either way.
  const most = await store.work.extendTurn(item.id, 240);
  expect(Date.parse(most.turn!.deadlineAt) - Date.parse(work.deadlineAt)).toBeLessThanOrEqual(60 * 60000 + 1000);
  expect(Date.parse(most.turn!.deadlineAt) - Date.parse(work.deadlineAt)).toBeGreaterThan(59 * 60000);
  await expect(store.work.extendTurn(item.id, 30)).rejects.toMatchObject({code: 'work_allowance_used_up'});
  expect((await store.work.get(item.id)).events.filter(e => e.type === 'turn_extended')).toHaveLength(2);
  expect((await store.history(room.id, 0, 200)).messages.some(m => m.body.includes(`gave @writer's turn on ${most.code} "Summarise the survey" 30 more minutes`))).toBe(true);
});

it('shows the agent\'s steps in the room, bounded, without anything but kind, title and status', async () => {
  const {work, runner, room} = await setup();
  await send(runner, work, 1, {type: 'activity', session: 'resumed', steps: [{id: 't1', kind: 'read', title: 'Read ./survey.csv', status: 'in_progress'}], plan: [{content: 'Count answers', status: 'in_progress'}]});
  await send(runner, work, 2, {type: 'activity', steps: [{id: 't1', kind: 'read', title: 'Read ./survey.csv', status: 'completed'}, {id: 't2', kind: 'execute', title: 'Run sort /private/tmp/x Bearer abcdef123', status: 'in_progress'}], hiddenNotices: 1});
  const status = (await workStatus(store, room.id)).find(s => s.runId === work.lease.runId)!;
  expect(status.activity).toMatchObject({session: 'resumed', hiddenNotices: 1, plan: [{content: 'Count answers', status: 'in_progress'}],
    steps: [{id: 't1', kind: 'read', title: 'Read ./survey.csv', status: 'completed'}, {id: 't2', kind: 'execute', status: 'in_progress'}]});
  // The server redacts again, whatever the connector sent.
  expect(status.activity!.steps[1]!.title).toBe('Run sort [local path] Bearer [redacted]');
  // Only the latest 200 steps are kept; the room shows the latest 30, Run details all of them.
  for (let n = 0; n < 5; n++) await send(runner, work, 3 + n, {type: 'activity', steps: Array.from({length: 50}, (_, i) => ({id: `s${n}-${i}`, kind: 'other', title: `Step ${n}-${i}`, status: 'completed'}))});
  expect((await workStatus(store, room.id)).find(s => s.runId === work.lease.runId)!.activity!.steps).toHaveLength(30);
  const detail = await store.getRunDetail(work.lease.runId);
  expect(detail.activity!.steps).toHaveLength(200);
  expect(detail.activity!.steps.at(-1)!.title).toBe('Step 4-49');
});

it('delivers the owner\'s guidance to the running turn through the heartbeat and records its state', async () => {
  const {item, work, runner, room} = await setup();
  const guidance = await store.work.guide(item.id, 'Use the March answers only.');
  expect(guidance.state).toBe('pending');
  const control = await heartbeat(runner, work);
  expect(control.guidance).toEqual([{id: guidance.id, runId: work.lease.runId, text: 'Use the March answers only.'}]);
  await send(runner, work, 1, {type: 'guidance_delivered', ids: [guidance.id]});
  expect((await heartbeat(runner, work)).guidance).toEqual([]);
  let status = (await workStatus(store, room.id)).find(s => s.runId === work.lease.runId)!;
  expect(status.guidance).toMatchObject([{id: guidance.id, state: 'delivered'}]);
  expect((await store.history(room.id, 0, 200)).messages.some(m => m.authorKind === 'human' && m.body.includes('Use the March answers only.'))).toBe(true);
  // Guidance the turn ended before receiving shows as expired; a turn that is not running takes none.
  await store.work.guide(item.id, 'Also add a chart.');
  await runners.complete(runner, {runId: work.lease.runId, fencingToken: work.lease.fencingToken, status: 'failed', text: '', errorCode: 'adapter_failed', nativeSession: null, resumed: false, usage: null, replyRequests: [], attachmentIds: []});
  const rows = (await pool.query("SELECT state FROM run_guidance WHERE run_id=$1 ORDER BY created_at", [work.lease.runId])).rows.map(r => r.state);
  expect(rows).toEqual(['delivered', 'pending']);
  status = (await workStatus(store, room.id)).find(s => s.runId === work.lease.runId)!;
  expect(status.turn).toBeNull();
  await expect(store.work.guide(item.id, 'Too late.')).rejects.toMatchObject({code: 'turn_not_running'});
  const {guidanceFor} = await import('../../src/turns.js');
  const run = (await pool.query('SELECT * FROM runs WHERE id=$1', [work.lease.runId])).rows[0];
  expect((await guidanceFor(pool, [run])).get(work.lease.runId)!.map(g => g.state)).toEqual(['delivered', 'expired']);
});

it('leaves an older connector unchanged: no new control fields, no extension or guidance, no steps', async () => {
  const {item, work, runner} = await setup(OLDER);
  const control = await heartbeat(runner, work);
  expect(control).not.toHaveProperty('deadlines');
  expect(control).not.toHaveProperty('guidance');
  expect((await store.work.get(item.id)).item.turn).toMatchObject({controls: false});
  await expect(store.work.extendTurn(item.id, 30)).rejects.toMatchObject({code: 'connector_upgrade_required'});
  await expect(store.work.guide(item.id, 'Hello')).rejects.toMatchObject({code: 'connector_upgrade_required'});
  await expect(send(runner, work, 1, {type: 'activity', steps: []})).rejects.toMatchObject({code: 'feature_not_negotiated'});
  // The rejected event consumed no sequence.
  await send(runner, work, 1, {type: 'work_status', state: 'working', summary: 'Counting'});
});

it('shares the pause with work and room views and keeps an explicit extension within the original item allowance', async () => {
  const {item, work, runner, room} = await setup([...CURRENT,'step-approvals','step-clock'], {seconds: 3 * 3600});
  const steps = new StepApprovals(runners);
  const request = await steps.request(runner,work.lease.runId,{
    fencingToken:work.lease.fencingToken,requestKey:randomUUID(),title:'Write summary',detail:'',
    options:[{optionId:'yes',name:'Allow once',kind:'allow_once'}],
  });
  const [card] = await steps.pending(room.id);
  expect(card).toMatchObject({itemId:item.id,programExpiresAt:null});
  const turn = {runId:work.lease.runId,pausedUntil:card!.expiresAt,deadlineAt:request.deadlineAt};
  expect((await store.work.get(item.id)).item.turn).toMatchObject(turn);
  expect((await workStatus(store,room.id))[0]?.turn).toMatchObject(turn);
  const extended = await store.work.extendTurn(item.id,240);
  expect((Date.parse(extended.turn!.deadlineAt)-Date.parse(card!.expiresAt))/1000).toBeCloseTo(10800,0);
  await steps.decide(request.id,'yes');
  const resumed = (await store.work.get(item.id)).item.turn!;
  expect(resumed.pausedUntil).toBeUndefined();
  expect((Date.parse(resumed.deadlineAt)-Date.now())/1000).toBeCloseTo(10800,0);
  await expect(store.work.extendTurn(item.id,30)).rejects.toMatchObject({code:'work_allowance_used_up'});
});
