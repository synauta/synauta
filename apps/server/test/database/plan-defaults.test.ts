// SPDX-License-Identifier: AGPL-3.0-only
// P10 Waiting does not stop the plan, and a decision that can be undone takes its default when the owner does
// not answer in the room's time. A room where every decision waits for the
// owner keeps the owner's gates.
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, TaskRequest, WorkExtend, WorkItemCreate, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ASKS, ON_REVIEW, ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Defaults test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

const FEATURES = ['task-handoff', 'execution-timing', 'dispatch', 'owner-briefing', 'work-planning', 'criteria-status'] as const;
async function setup(decideAfterMinutes: number | null = 240, authorization = ON_REVIEW) {
  const room = await store.createRoom({title: 'Neighbourhood', mode: 'collaborative', limits: {}, authorization});
  if (decideAfterMinutes !== 240) await store.updateRoom(room.id, {decideAfterMinutes});
  const models = [];
  for (const [n, name] of ['Organiser', 'Checker'].entries()) models.push(await store.createModel({name, providerRef: 'mock', model: String(n)}));
  const [a, b] = models as [typeof models[0], typeof models[0]];
  const organiser = await store.addParticipant(room.id, {modelId: a.id, handle: 'organiser', displayName: 'Organiser', position: 0});
  const checker = await store.addParticipant(room.id, {modelId: b.id, handle: 'checker', displayName: 'Checker', position: 1});
  for (const m of [a, b]) await runners.register(m.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: [...FEATURES], instances: [{id: m.id, capabilities: chatCapabilities}], repositoryBindings: []});
  return {room, a, b, organiser, checker};
}
const claim = async (target: string) => (await runners.claim(target.slice(7), randomUUID())).work;
async function turn(w: RemoteWork, result: TurnResultInput) {
  const target = w.instance.executionTarget.slice(7);
  await runners.event(target, EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result}}));
  await runners.complete(target, CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic reply'}));
}
const fail = async (w: RemoteWork) => runners.complete(w.instance.executionTarget.slice(7), CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'failed', text: '', errorCode: 'adapter_failed'}));
const briefing = {done: 'Done.', problems: 'None.', decision: 'Nothing.', next: 'Next item.'};
const spec = (maker: string, reviewer: string, title: string, extra: object = {}) => WorkItemCreate.parse({title, brief: `${title} for the clean-up day.`, acceptance: [`${title} confirmed`], makerId: maker, reviewerIds: [reviewer], ...extra});
const ready: TurnResultInput = {type: 'ready_for_review', summary: 'Done.', checks: '', outputs: [], briefing} as never;
const approve: TurnResultInput = {type: 'verdict', verdict: 'approve', summary: 'Fine.', findings: [], outputs: [], criteria: [{criterion: 1, status: 'met', reason: 'Seen.'}], briefing} as never;
const question: TurnResultInput = {type: 'question', question: 'Which park?', options: [], briefing} as never;
const work = async (id: string) => (await store.work.get(id)).item;
const said = async (roomId: string) => (await pool.query<{body: string}>('SELECT body FROM messages WHERE room_id=$1 ORDER BY seq', [roomId])).rows.map(m => m.body).join('\n');
/** Moves the owner's wait into the past, as if the room's time had passed. */
const age = async (table: 'work_items' | 'work_plans', id: string, minutes: number) =>
  pool.query(`UPDATE ${table} SET ${table === 'work_items' ? 'updated_at' : 'paused_at'}=now()-make_interval(mins => $2) WHERE id=$1`, [id, minutes]);

it('goes on with the next item while one waits for the owner, and holds the answered one until the place is free', async () => {
  const {room, a, b, organiser, checker} = await setup();
  const plan = await store.work.plans.create(room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park'), spec(organiser.id, checker.id, 'Recruit volunteers')]});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await turn((await claim(a.executionTarget))!, question);
  // The first item waits for the owner; the second starts meanwhile.
  let view = await store.work.plans.get(plan.id);
  expect(view.items.map(i => i.status)).toEqual(['waiting_for_you', 'queued']);
  const second = (await claim(a.executionTarget))!;
  expect(second.task?.work?.title).toBe('NEI-2 Recruit volunteers');
  // The owner answers while the second works: the first is held, one item at a time.
  await store.work.decide(view.items[0]!.workItemId!, 'answer', 'The big park.');
  expect((await work(view.items[0]!.workItemId!)).state).toBe('queued');
  expect(await claim(a.executionTarget)).toBeNull();
  expect(await said(room.id)).toContain('your answer is kept');
  await turn(second, ready);
  await turn((await claim(b.executionTarget))!, approve);
  // The second is accepted on its review: the first goes on with the owner's answer.
  view = await store.work.plans.get(plan.id);
  expect(view.items[1]!.status).toBe('accepted');
  const resumed = (await claim(a.executionTarget))!;
  expect(resumed.task?.work).toMatchObject({title: 'NEI-1 Book the park', stage: 'make'});
  expect(resumed.task?.work?.carry).toContain('The big park.');
});

it('releases a held item after the room stops keeping plans going, and holds an item the owner resumes', async () => {
  const {room, a, b, organiser, checker} = await setup();
  const plan = await store.work.plans.create(room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park'), spec(organiser.id, checker.id, 'Recruit volunteers')]});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await turn((await claim(a.executionTarget))!, question);
  const [first, second] = (await store.work.plans.get(plan.id)).items.map(i => i.workItemId!);
  const working = (await claim(a.executionTarget))!;
  // Paused and resumed by the owner while the second works: still held.
  await store.work.control(first!, true);
  await store.work.decide(first!, 'answer', 'The big park.');
  await store.work.control(first!, false);
  expect((await work(first!)).state).toBe('queued');
  expect(await claim(a.executionTarget)).toBeNull();
  // The room now makes every decision wait; the held item still goes on once the place is free.
  await store.updateRoom(room.id, {decideAfterMinutes: null});
  await turn(working, ready);
  await turn((await claim(b.executionTarget))!, approve);
  expect((await work(second!)).state).toBe('accepted');
  expect((await claim(a.executionTarget))!.task?.work?.title).toBe('NEI-1 Book the park');
});

it('holds an answer while the next item\'s turn is queued but not yet claimed', async () => {
  const {room, a, organiser, checker} = await setup();
  const plan = await store.work.plans.create(room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park'), spec(organiser.id, checker.id, 'Recruit volunteers')]});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await turn((await claim(a.executionTarget))!, question);
  const first = (await store.work.plans.get(plan.id)).items[0]!.workItemId!;
  await store.work.decide(first, 'answer', 'The big park.');
  expect((await work(first)).state).toBe('queued');
  expect((await claim(a.executionTarget))!.task?.work?.title).toBe('NEI-2 Recruit volunteers');
  expect(await claim(a.executionTarget)).toBeNull();
});

it('lets a held item go on when the item ahead of it is paused', async () => {
  const {room, a, organiser, checker} = await setup();
  const plan = await store.work.plans.create(room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park'), spec(organiser.id, checker.id, 'Recruit volunteers')]});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await turn((await claim(a.executionTarget))!, question);
  const [first, second] = (await store.work.plans.get(plan.id)).items.map(i => i.workItemId!);
  await store.work.decide(first!, 'answer', 'The big park.');
  expect((await work(first!)).state).toBe('queued');
  await store.work.control(second!, true);
  expect((await claim(a.executionTarget))!.task?.work?.title).toBe('NEI-1 Book the park');
});

it('does not run a turn again by default when the owner cancelled it', async () => {
  const {room, a, organiser, checker} = await setup(60);
  const item = await store.work.create(room.id, spec(organiser.id, checker.id, 'Book the park'));
  const w = (await claim(a.executionTarget))!;
  await store.tasks.action(room.id, w.task!.id, 'cancel', randomUUID());
  await runners.complete(w.instance.executionTarget.slice(7), CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'cancelled', text: ''})).catch(() => {});
  const view = await work(item.id);
  if (view.state === 'waiting_for_you') {
    expect(view.decision?.byDefault).toBeNull();
    await age('work_items', item.id, 61);
    await store.work.takeDefaults();
    expect((await work(item.id)).state).toBe('waiting_for_you');
  }
  expect(await claim(a.executionTarget)).toBeNull();
});

it('waits for the owner in a room where every decision waits', async () => {
  for (const authorization of [ASKS, ON_REVIEW]) {
    const {room, a, organiser, checker} = await setup(null, authorization);
    const plan = await store.work.plans.create(room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park'), spec(organiser.id, checker.id, 'Recruit volunteers')]});
    await store.work.plans.start(plan.id, plan.items.map(i => i.id));
    await turn((await claim(a.executionTarget))!, question);
    expect((await store.work.plans.get(plan.id)).items.map(i => i.status)).toEqual(['waiting_for_you', 'selected']);
    expect(await claim(a.executionTarget)).toBeNull();
    const item = await work((await store.work.plans.get(plan.id)).items[0]!.workItemId!);
    expect(item.decision?.byDefault).toBeNull();
  }
});

it('runs a failed turn again once when the owner does not answer in time', async () => {
  const {room, a, organiser, checker} = await setup(60, ASKS);
  const item = await store.work.create(room.id, spec(organiser.id, checker.id, 'Book the park'));
  await fail((await claim(a.executionTarget))!);
  let view = await work(item.id);
  expect(view).toMatchObject({state: 'waiting_for_you', pending: {kind: 'turn_failed'}});
  expect(view.decision?.byDefault).toMatchObject({action: 'answer', label: 'Retry turn'});
  // Not yet due: nothing happens.
  await store.work.takeDefaults();
  expect((await work(item.id)).state).toBe('waiting_for_you');
  await age('work_items', item.id, 61);
  await store.work.takeDefaults();
  expect(await said(room.id)).toContain('no answer after 61 minutes, so Synauta ran the failed turn again');
  // A second failure waits for the owner.
  await fail((await claim(a.executionTarget))!);
  view = await work(item.id);
  expect(view.decision?.byDefault).toBeNull();
  await age('work_items', item.id, 61);
  await store.work.takeDefaults();
  expect((await work(item.id)).state).toBe('waiting_for_you');
});

it.each([ON_REVIEW, ASKS])('leaves a maker\'s plan that nobody reviewed to the owner after the room\'s time %j', async authorization => {
  const {room, a, organiser, checker} = await setup(240, authorization);
  const plan = await store.work.plans.create(room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park', {planFirst: true})]});
  const id = (await store.work.plans.start(plan.id, [plan.items[0]!.id])).items[0]!.workItemId!;
  await turn((await claim(a.executionTarget))!, {type: 'plan', plan: 'Call the city on Monday.', briefing} as never);
  await age('work_items', id, 241);
  await pool.query("UPDATE work_plans SET updated_at=now()-interval '241 minutes' WHERE id=$1", [plan.id]);
  await store.work.takeDefaults();
  expect(await work(id)).toMatchObject({state: 'waiting_for_you', pending: {kind: 'approve_plan'}, decision: {byDefault: null}});
  expect(await claim(a.executionTarget)).toBeNull();
  await store.work.decide(id, 'accept', '');
  expect((await claim(a.executionTarget))!.task?.work?.stage).toBe('make');
});

it('continues the plan after a milestone the owner has not answered in time', async () => {
  const {room, a, b, organiser, checker} = await setup(30);
  const plan = await store.work.plans.create(room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park'), spec(organiser.id, checker.id, 'Recruit volunteers')]});
  await store.work.plans.updateItem(plan.id, plan.items[0]!.id, {milestone: 'Check the booking.'});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, approve);
  let view = await store.work.plans.get(plan.id);
  expect(view).toMatchObject({state: 'paused', decision: {byDefault: {action: 'resume'}}});
  await store.work.plans.takeDefaults();
  expect((await store.work.plans.get(plan.id)).state).toBe('paused');
  const decisionId = view.decision!.decisionId!;
  await age('work_plans', plan.id, 31);
  await store.work.plans.takeDefaults();
  await expect(store.work.plans.control(plan.id, 'stop', false, decisionId)).rejects.toMatchObject({code: 'decision_closed_or_changed'});
  view = await store.work.plans.get(plan.id);
  expect(view.state).toBe('running');
  expect(view.items.map(i => i.status)).toEqual(['accepted', 'queued']);
  expect(await said(room.id)).toContain('no answer after 31 minutes at the milestone, so Synauta continued the plan');
});

it("leaves work items' turns out of the room's task list, and keeps them for the conversation's task cards", async () => {
  const {room, organiser, checker} = await setup();
  const item = await store.work.create(room.id, spec(organiser.id, checker.id, 'Book the park'));
  const turnTask = (await pool.query<{task_id: string}>('SELECT task_id FROM work_turns WHERE work_item_id=$1', [item.id])).rows[0]!.task_id;
  const own = await store.tasks.create(room.id, {request: TaskRequest.parse({title: 'Weather check', instructions: 'Check the forecast.', participantId: organiser.id})}, randomUUID());
  const listed = (await store.tasks.list(room.id, 'tasks', {limit: 25})).items.map(t => (t as {id: string}).id);
  expect(listed).toContain(own.id);
  expect(listed).not.toContain(turnTask);
  expect((await store.tasks.cards(room.id)).map(t => t.id)).toContain(turnTask);
});

it('saves the owner note given with new limits, so the turn that continues the item carries it', async () => {
  const {room, a, organiser, checker} = await setup();
  const item = await store.work.create(room.id, spec(organiser.id, checker.id, 'Book the park', {limits: {rounds: 1}}));
  await turn((await claim(a.executionTarget))!, ready);
  expect(() => WorkExtend.parse({note: 'Only a note'})).toThrow();
  await store.work.extend(item.id, WorkExtend.parse({rounds: 3, note: 'Ask the council first.'}));
  expect(await said(room.id)).toContain('Ask the council first.');
  expect((await pool.query("SELECT 1 FROM work_events WHERE work_item_id=$1 AND type='note' AND detail->>'note'=$2", [item.id, 'Ask the council first.'])).rowCount).toBe(1);
});
