// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.1 work plans: proposed items, owner selection, and items running one after another.
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, WorkItemCreate, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Plan test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

async function setup() {
  const room = await store.createRoom({title: 'Plan room', mode: 'collaborative', limits: {}});
  const a = await store.createModel({name: 'Maker', providerRef: 'mock', model: 'a'}), b = await store.createModel({name: 'Reviewer', providerRef: 'mock', model: 'b'});
  const maker = await store.addParticipant(room.id, {modelId: a.id, handle: 'maker', displayName: 'Maker', position: 0});
  const reviewer = await store.addParticipant(room.id, {modelId: b.id, handle: 'reviewer', displayName: 'Reviewer', position: 1});
  for (const m of [a, b]) await runners.register(m.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: ['task-handoff', 'execution-timing', 'dispatch'], instances: [{id: m.id, capabilities: chatCapabilities}], repositoryBindings: []});
  return {room, a, b, maker, reviewer};
}
// Not software: a plan for an event, as any owner might start.
const spec = (makerId: string, reviewerId: string, title: string) => WorkItemCreate.parse({title, brief: `${title} for a team offsite in spring.`, acceptance: ['Fits the budget'], makerId, reviewerIds: [reviewerId]});
const claim = async (target: string) => (await runners.claim(target.slice(7), randomUUID())).work;
async function turn(w: RemoteWork, result: TurnResultInput) {
  const runner = w.instance.executionTarget.slice(7);
  await runners.event(runner, EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result}}));
  await runners.complete(runner, CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic turn reply'}));
}
const ready: TurnResultInput = {type: 'ready_for_review', summary: 'Draft ready.', checks: 'Checked the budget.', outputs: []};
const approve: TurnResultInput = {type: 'verdict', verdict: 'approve', summary: 'Looks good.', findings: [], outputs: []};
/** Runs the open item of the plan to Ready for you. */
async function toReady(a: {executionTarget: string}, b: {executionTarget: string}) {
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, approve);
}

it('proposes items without starting anything, and lets the owner edit, add and remove them first', async () => {
  const {room, a, maker, reviewer} = await setup();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Team offsite', goal: 'Plan the spring offsite.', items: [spec(maker.id, reviewer.id, 'Choose a venue'), spec(maker.id, reviewer.id, 'Draft the agenda')]});
  expect(plan).toMatchObject({state: 'draft', pending: null});
  expect(plan.items.map(i => [i.position, i.spec.title, i.status])).toEqual([[1, 'Choose a venue', 'proposed'], [2, 'Draft the agenda', 'proposed']]);
  expect(await claim(a.executionTarget)).toBeNull();
  expect(await store.work.list(room.id)).toEqual([]);
  const edited = await store.work.plans.updateItem(plan.id, plan.items[1]!.id, {spec: spec(maker.id, reviewer.id, 'Draft a two-day agenda')});
  expect(edited.items[1]!.spec.title).toBe('Draft a two-day agenda');
  const added = await store.work.plans.addItem(plan.id, spec(maker.id, reviewer.id, 'Book travel'));
  expect(added.items.map(i => i.position)).toEqual([1, 2, 3]);
  const removed = await store.work.plans.removeItem(plan.id, added.items[2]!.id);
  expect(removed.items).toHaveLength(2);
  await expect(store.work.plans.addItem(plan.id, spec(maker.id, randomUUID(), 'Unknown reviewer'))).rejects.toMatchObject({code: 'work_role_unavailable'});
});

it('runs selected items one at a time, starting the next when the owner accepts the previous, and skips unselected ones', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Team offsite', items: ['Choose a venue', 'Draft the agenda', 'Book travel'].map(t => spec(maker.id, reviewer.id, t))});
  const [first, second, third] = plan.items;
  const running = await store.work.plans.start(plan.id, [first!.id, third!.id]);
  expect(running.state).toBe('running');
  expect(running.items.map(i => i.status)).toEqual(['queued', 'proposed', 'selected']);
  await toReady(a, b);
  // The next item waits until the owner accepts this one.
  expect(await claim(a.executionTarget)).toBeNull();
  expect((await store.work.plans.get(plan.id)).items[0]!.status).toBe('ready_for_you');
  await store.work.decide((await store.work.plans.get(plan.id)).items[0]!.workItemId!, 'accept', '');
  const next = await store.work.plans.get(plan.id);
  expect(next.items.map(i => i.status)).toEqual(['accepted', 'proposed', 'queued']);
  expect((await claim(a.executionTarget))?.task?.title).toContain('Book travel');
  const messages = (await pool.query<{body: string}>('SELECT body FROM messages WHERE room_id=$1 ORDER BY seq', [room.id])).rows.map(m => m.body).join('\n');
  expect(messages).toContain('item 1 of 2 started: "Choose a venue"');
  expect(messages).toContain('item 2 of 2 started: "Book travel"');
  expect(next.items[1]!.id).toBe(second!.id);
});

it('starts every item chosen with Select all at most once, in plan order and after its dependencies', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Offsite', items: ['Choose a venue', 'Draft the agenda', 'Book travel'].map(t => spec(maker.id, reviewer.id, t))});
  const [first, second, third] = plan.items;
  // "Book travel" waits for "Choose a venue" and may run beside the order once it is accepted.
  await store.work.plans.updateItem(plan.id, third!.id, {dependsOn: [first!.id], independent: true});
  const all = [third!.id, first!.id, second!.id, first!.id];
  const running = await store.work.plans.start(plan.id, all);
  expect(running.items.map(i => i.status)).toEqual(['queued', 'selected', 'selected']);
  // A second Start with the same items, as after a stale page, starts nothing again.
  const again = await store.work.plans.start(plan.id, all);
  expect(again.items.map(i => [i.status, i.workItemId])).toEqual(running.items.map(i => [i.status, i.workItemId]));
  expect(await store.work.list(room.id)).toHaveLength(1);
  await toReady(a, b);
  await store.work.decide(again.items[0]!.workItemId!, 'accept', '');
  const next = await store.work.plans.get(plan.id);
  expect(next.items.map(i => i.status)).toEqual(['accepted', 'queued', 'queued']);
  expect(new Set(next.items.map(i => i.workItemId)).size).toBe(3);
});

it('finishes when every selected item has ended, and continues when more items are selected', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Offsite', items: [spec(maker.id, reviewer.id, 'Choose a venue'), spec(maker.id, reviewer.id, 'Draft the agenda')]});
  await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  await toReady(a, b);
  await store.work.decide((await store.work.plans.get(plan.id)).items[0]!.workItemId!, 'accept', '');
  expect((await store.work.plans.get(plan.id)).state).toBe('done');
  const more = await store.work.plans.start(plan.id, [plan.items[1]!.id]);
  expect(more).toMatchObject({state: 'running'});
  expect(more.items[1]!.status).toBe('queued');
});

it('pauses for the owner when an item is stopped, and resumes with the next item', async () => {
  const {room, a, maker, reviewer} = await setup();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Offsite', items: [spec(maker.id, reviewer.id, 'Choose a venue'), spec(maker.id, reviewer.id, 'Draft the agenda')]});
  const started = await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await store.work.decide(started.items[0]!.workItemId!, 'stop', 'Venue is decided elsewhere.');
  const paused = await store.work.plans.get(plan.id);
  expect(paused).toMatchObject({state: 'paused'});
  expect(paused.pending).toContain('ended as stopped');
  // The next item waits for the stopped one (the one-at-a-time order).
  expect(paused.items[1]).toMatchObject({status: 'blocked', blockedBy: '"Choose a venue" ended as stopped'});
  const resumed = await store.work.plans.control(plan.id, 'resume');
  expect(resumed).toMatchObject({state: 'running', pending: null});
  expect(resumed.items[1]!.status).toBe('queued');
  expect(resumed.items[0]!.waived).toBe(true);
  expect(await claim(a.executionTarget)).not.toBeNull();
});

it('pauses when an item cannot start, without leaving a partial work item, and refuses changes to started items', async () => {
  const {room, maker, reviewer} = await setup();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Offsite', items: [spec(maker.id, reviewer.id, 'Choose a venue')]});
  await store.updateParticipant(room.id, reviewer.id, {enabled: false});
  const paused = await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  expect(paused).toMatchObject({state: 'paused'});
  expect(paused.pending).toContain('work_role_unavailable');
  expect(paused.items[0]!.workItemId).toBeNull();
  expect(await store.work.list(room.id)).toEqual([]);
  await store.updateParticipant(room.id, reviewer.id, {enabled: true});
  const running = await store.work.plans.control(plan.id, 'resume');
  expect(running.items[0]!.status).toBe('queued');
  await expect(store.work.plans.updateItem(plan.id, plan.items[0]!.id, {selected: false})).rejects.toMatchObject({code: 'work_plan_item_started'});
  await expect(store.work.plans.removeItem(plan.id, plan.items[0]!.id)).rejects.toMatchObject({code: 'work_plan_item_started'});
});

it('pauses with no linked item when the first turn of an item cannot start', async () => {
  const {room, a, maker, reviewer} = await setup();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Offsite', items: [spec(maker.id, reviewer.id, 'Choose a venue')]});
  // The maker's connection is revoked after the item was proposed: the role exists, its target does not.
  await pool.query("UPDATE runners SET status='revoked' WHERE id=$1", [a.executionTarget.slice(7)]);
  const paused = await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  expect(paused).toMatchObject({state: 'paused'});
  expect(paused.pending).toContain('could not start');
  expect(paused.items[0]).toMatchObject({workItemId: null, status: 'selected'});
  expect(await store.work.list(room.id)).toEqual([]);
});

it('pauses with no linked item when an item has no allowance to start', async () => {
  const {room, a, maker, reviewer} = await setup();
  // A cost limit holds only a metered agent (P5).
  await store.updateModel(a.id, {billing: 'metered'});
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Offsite', items: [WorkItemCreate.parse({...spec(maker.id, reviewer.id, 'Choose a venue'), limits: {costUsd: 0}})]});
  const paused = await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  expect(paused).toMatchObject({state: 'paused'});
  expect(paused.items[0]).toMatchObject({workItemId: null, status: 'selected'});
});

it('stops a plan: no further items start, and a stopped plan takes no changes', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Offsite', items: [spec(maker.id, reviewer.id, 'Choose a venue'), spec(maker.id, reviewer.id, 'Draft the agenda')]});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await store.work.plans.control(plan.id, 'stop');
  await toReady(a, b);
  await store.work.decide((await store.work.plans.get(plan.id)).items[0]!.workItemId!, 'accept', '');
  const stopped = await store.work.plans.get(plan.id);
  expect(stopped.state).toBe('stopped');
  expect(stopped.items.map(i => i.status)).toEqual(['accepted', 'selected']);
  await expect(store.work.plans.start(plan.id, [plan.items[1]!.id])).rejects.toMatchObject({code: 'work_plan_stopped'});
});
