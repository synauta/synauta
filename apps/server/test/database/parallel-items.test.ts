// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.4: independent items of a plan run at the same time in one room.
import {legacyPlan} from './legacy-plan.js';
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, ScheduleDefinition, TaskRequest, WorkItemCreate, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { RoomStore } from '../../src/store.js';
import { chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 12}); let store: RoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Parallel test',$1) RETURNING id", [randomUUID()]); store = new RoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

type Agent = {seat: string; runner: string; claim: () => Promise<RemoteWork | null>};
/** A room with one agent per name, each on a computer of its own. */
async function setup(names: string[], options: {parallelItems?: number; bindingId?: string} = {}) {
  const room = await store.createRoom({title: 'Offsite', mode: 'collaborative', limits: {}, repositoryBindingId: options.bindingId ?? null, ...options.parallelItems ? {parallelItems: options.parallelItems} : {}});
  const agents: Record<string, Agent> = {};
  for (const [position, name] of names.entries()) {
    const runner = (await runners.create(`${name} computer`)).runner.id;
    const model = await store.createModel({name, providerRef: 'external', model: 'fixture', executionTarget: `runner:${runner}`});
    await runners.register(runner, {protocol: 'v1', software: testSoftware, features: ['task-handoff', 'execution-timing', 'dispatch', 'concurrent-execution'], instances: [{id: model.id, capabilities: chatCapabilities}],
      repositoryBindings: options.bindingId ? [{id: options.bindingId, name: 'Shared'}] : [],
      capacity: {mappingRevision: randomUUID(), connector: 6, agents: [{id: model.id, maximum: 3, verified: 3, repositoryBindingIds: options.bindingId ? [options.bindingId] : []}]}});
    const seat = await store.addParticipant(room.id, {modelId: model.id, handle: name, displayName: name, position});
    agents[name] = {seat: seat.id, runner, claim: async () => (await runners.claim(runner, randomUUID())).work};
  }
  return {room, agents};
}
const send = async (w: RemoteWork, result?: TurnResultInput) => {
  const runner = w.instance.executionTarget.slice(7);
  if (result) await runners.event(runner, EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result}}));
  await runners.complete(runner, CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic reply', quiescent: true}));
};
const ready: TurnResultInput = {type: 'ready_for_review', summary: 'Draft ready.', checks: 'Checked.', outputs: []};
const approve: TurnResultInput = {type: 'verdict', verdict: 'approve', summary: 'Good.', findings: [], outputs: []};
/** Starts a plan of [title, maker, reviewer] items; all are independent unless `ordered`. */
async function start(room: {id: string}, agents: Record<string, Agent>, items: [string, string, string][], ordered: string[] = [], finish?: string) {
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Offsite', items: items.map(([title, maker, reviewer]) =>
    WorkItemCreate.parse({title, brief: `${title}.`, acceptance: ['Done'], makerId: agents[maker]!.seat, reviewerIds: [agents[reviewer]!.seat], ...finish ? {finishInstruction: finish} : {}}))});
  for (const item of plan.items) if (!ordered.includes(item.spec.title)) await store.work.plans.updateItem(plan.id, item.id, {independent: true});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  return {id: plan.id, item: async (title: string) => (await store.work.plans.get(plan.id)).items.find(i => i.spec.title === title)!};
}
const reason = async (roomId: string, title: string) => (await store.tasks.cards(roomId)).find(t => t.title.includes(title))?.reason;
const expire = (w: RemoteWork) => pool.query("UPDATE runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [w.lease.runId]);
/** Makes a Skip schedule for the seat due now, and tells what became of the occurrence. */
async function due(roomId: string, seat: string) {
  const s = await store.tasks.saveSchedule(roomId, null, ScheduleDefinition.parse({unavailable: 'skip', calendar: {kind: 'once', timezone: 'UTC', localDateTime: new Date(Date.now() + 86400000).toISOString().slice(0, 16)},
    request: {participantId: seat, title: 'Digest', instructions: 'Write it.'}}), randomUUID());
  const at = new Date(); at.setUTCSeconds(0, 0);
  await pool.query('UPDATE task_schedules SET definition=$2,next_due_at=$3 WHERE id=$1', [s.id, JSON.stringify({...s.definition, calendar: {kind: 'once', timezone: 'UTC', localDateTime: at.toISOString().slice(0, 16), offsetChoice: 'reject'}}), at]);
  await store.tasks.tick();
  return (await pool.query<{state: string}>('SELECT state FROM tasks WHERE schedule_id=$1', [s.id])).rows[0]?.state;
}

it('runs two independent items side by side to acceptance, while the conversation keeps going', async () => {
  const {room, agents} = await setup(['ann', 'bo', 'cy', 'di']);
  const plan = await start(room, agents, [['Venue', 'ann', 'cy'], ['Travel', 'bo', 'cy']]);
  const [venue, travel] = await Promise.all([agents.ann!.claim(), agents.bo!.claim()]);
  expect([venue?.task?.title, travel?.task?.title]).toEqual([expect.stringContaining('Venue'), expect.stringContaining('Travel')]);
  // Each agent is told to keep its work apart.
  expect(venue!.task!.work!.carry).toContain('work in your own copy');
  // A question to an agent that is free does not wait for the items.
  await store.postMessage(room.id, '@di What is left?', randomUUID());
  const chat = (await agents.di!.claim())!;
  expect(chat.task).toBeFalsy();
  await store.postMessage(room.id, '@cy And you?', randomUUID());
  expect(await agents.cy!.claim()).toBeNull();
  await send(chat);
  await send((await agents.cy!.claim())!);
  // One finishes first; its review runs while the other is still being made.
  await send(travel!, ready);
  await send((await agents.cy!.claim())!, approve);
  expect([(await plan.item('Venue')).status, (await plan.item('Travel')).status]).toEqual(['working', 'ready_for_you']);
  await store.work.decide((await plan.item('Travel')).workItemId!, 'accept', '');
  await send(venue!, ready);
  await send((await agents.cy!.claim())!, approve);
  await store.work.decide((await plan.item('Venue')).workItemId!, 'accept', '');
  expect((await store.work.plans.get(plan.id)).items.map(i => i.status)).toEqual(['accepted', 'accepted']);
});

it('keeps to the limit of the room, says what a waiting item waits for, and starts it when the limit rises', async () => {
  const {room, agents} = await setup(['ann', 'bo', 'cy', 'rev'], {parallelItems: 2});
  await start(room, agents, [['Venue', 'ann', 'rev'], ['Travel', 'bo', 'rev'], ['Food', 'cy', 'rev']]);
  const claims = await Promise.all([agents.ann!.claim(), agents.bo!.claim(), agents.cy!.claim()]);
  expect(claims.filter(Boolean)).toHaveLength(2);
  for (const agent of [agents.ann!, agents.bo!, agents.cy!]) expect(await agent.claim()).toBeNull();
  const left = ['Venue', 'Travel', 'Food'][claims.findIndex(c => !c)]!;
  expect(await reason(room.id, left)).toBe('waiting_for_parallel_place');
  const items = await store.work.list(room.id);
  expect(items.find(i => i.title === left)).toMatchObject({state: 'queued', waitReason: 'waiting_for_parallel_place'});
  expect(items.filter(i => i.waitReason)).toHaveLength(1);
  await store.updateRoom(room.id, {parallelItems: 3});
  expect((await [agents.ann!, agents.bo!, agents.cy!][claims.findIndex(c => !c)]!.claim())?.task?.title).toContain(left);
});

it('runs one turn at a time when the room allows only one', async () => {
  const {room, agents} = await setup(['ann', 'bo', 'di'], {parallelItems: 1});
  await start(room, agents, [['Venue', 'ann', 'bo'], ['Travel', 'bo', 'ann']]);
  await store.postMessage(room.id, '@di Status?', randomUUID());
  const first = [await agents.ann!.claim(), await agents.bo!.claim(), await agents.di!.claim()].filter(Boolean);
  expect(first).toHaveLength(1);
  expect(first[0]!.task?.work?.carry ?? '').not.toContain('work in your own copy');
});

it('never gives one agent two turns in the same room', async () => {
  const {room, agents} = await setup(['ann', 'bo']);
  await start(room, agents, [['Venue', 'ann', 'bo'], ['Travel', 'ann', 'bo']]);
  const first = (await agents.ann!.claim())!;
  expect(await agents.ann!.claim()).toBeNull();
  const waiting = first.task!.title.includes('Venue') ? 'Travel' : 'Venue';
  expect(await reason(room.id, waiting)).toBe('waiting_for_agent');
  await send(first, ready);
  expect((await agents.ann!.claim())?.task?.title).toContain(waiting);
});

it('runs ordered items one after another beside an independent one', async () => {
  const {room, agents} = await setup(['ann', 'bo', 'cy', 'rev']);
  const plan = await start(room, agents, [['Venue', 'ann', 'rev'], ['Agenda', 'bo', 'rev'], ['Food', 'cy', 'rev']], ['Venue', 'Agenda']);
  expect(await agents.ann!.claim()).not.toBeNull();
  expect(await agents.cy!.claim()).not.toBeNull();
  expect(await agents.bo!.claim()).toBeNull();
  expect((await plan.item('Agenda')).status).toBe('selected');
});

it('stops one item without touching the other', async () => {
  const {room, agents} = await setup(['ann', 'bo', 'rev']);
  const plan = await start(room, agents, [['Venue', 'ann', 'rev'], ['Travel', 'bo', 'rev']]);
  const venue = (await agents.ann!.claim())!, travel = (await agents.bo!.claim())!;
  await store.work.decide((await plan.item('Venue')).workItemId!, 'stop', '');
  expect((await store.getRun(venue.lease.runId)).cancelRequested).toBe(true);
  expect(await store.getRun(travel.lease.runId)).toMatchObject({status: 'running', cancelRequested: false});
  await send(travel, ready);
  expect((await agents.rev!.claim())?.task?.title).toContain('Travel');
});

it('keeps the other item going when a connection is lost, and holds only the place of the lost turn', async () => {
  const {room, agents} = await setup(['ann', 'bo', 'di', 'rev'], {parallelItems: 2});
  await start(room, agents, [['Venue', 'ann', 'rev'], ['Travel', 'bo', 'rev']]);
  const venue = (await agents.ann!.claim())!, travel = (await agents.bo!.claim())!;
  await expire(venue);
  expect(await store.recoverExpired()).toBe(1);
  expect((await store.getRun(travel.lease.runId)).status).toBe('running');
  expect((await store.admission.holds()).find(h => h.runId === venue.lease.runId)).toMatchObject({uncertain: true});
  // The outcome is unknown, so the lost turn keeps its place; the conversation and the other item go on.
  await store.postMessage(room.id, '@di Status?', randomUUID());
  await send((await agents.di!.claim())!);
  await send(travel, ready);
  expect((await agents.rev!.claim())?.task?.title).toContain('Travel');
});

it('integrates accepted items one at a time', async () => {
  const {room, agents} = await setup(['ann', 'bo', 'rev']);
  const plan = await start(room, agents, [['Venue', 'ann', 'rev'], ['Travel', 'bo', 'rev']], [], 'Add it to the shared plan.');
  const made = {ann: (await agents.ann!.claim())!, bo: (await agents.bo!.claim())!};
  for (const [maker, title] of [['ann', 'Venue'], ['bo', 'Travel']] as const) {
    await send(made[maker], ready);
    await send((await agents.rev!.claim())!, approve);
    await store.work.decide((await plan.item(title)).workItemId!, 'accept', '');
  }
  const finishing = [await agents.ann!.claim(), await agents.bo!.claim()];
  expect(finishing.filter(Boolean)).toHaveLength(1);
  const first = finishing.findIndex(Boolean);
  expect(finishing[first]!.task?.work?.stage).toBe('finish');
  await send(finishing[first]!, ready);
  expect((await [agents.bo!, agents.ann!][first]!.claim())?.task?.work?.stage).toBe('finish');
});

it('shares a repository only when its owner says that agents use their own copies', async () => {
  const binding = await store.admission.createBinding('Shared');
  expect(await store.admission.bindings()).toEqual([{...binding, separateCopies: false}]);
  const {room, agents} = await setup(['ann', 'bo', 'rev'], {bindingId: binding.id});
  await start(room, agents, [['Venue', 'ann', 'rev'], ['Travel', 'bo', 'rev']]);
  const venue = (await agents.ann!.claim())!;
  expect(await agents.bo!.claim()).toBeNull();
  expect(await reason(room.id, 'Travel')).toBe('waiting_for_repository');
  // The running turn took the repository for itself, so the change counts from the next turn on.
  expect((await store.admission.updateBinding(binding.id, true)).separateCopies).toBe(true);
  expect(await agents.bo!.claim()).toBeNull();
  await send(venue, ready);
  expect(await agents.bo!.claim()).not.toBeNull();
  expect(await agents.rev!.claim()).not.toBeNull();
  // What connectors read about a binding is unchanged.
  expect((await runners.list())[0]!.repositoryBindings).toEqual([{id: binding.id, name: 'Shared'}]);
  await expect(store.admission.updateBinding(randomUUID(), true)).rejects.toMatchObject({code: 'repository_binding_not_found'});
});

it('gives items that run together the plan\'s time once', async () => {
  const {room, agents} = await setup(['ann', 'bo', 'rev']);
  const plan = await start(room, agents, [['Venue', 'ann', 'rev'], ['Travel', 'bo', 'rev']]);
  await store.work.plans.extend(plan.id, {seconds: 3 * 3600});
  const claims = [await agents.ann!.claim(), await agents.bo!.claim()].filter(c => c !== null);
  expect(claims).toHaveLength(2);
  const seconds = (await pool.query<{s: string}>("SELECT sum(extract(epoch FROM deadline_at-started_at)) AS s FROM runs WHERE id=ANY($1::uuid[])", [claims.map(c => c.lease.runId)])).rows[0]!.s;
  expect(Number(seconds)).toBeLessThanOrEqual(3 * 3600 + 5);
});

it('lets a reply run beside a full room in either order, and counts only the items', async () => {
  const {room, agents} = await setup(['ann', 'bo', 'cy', 'di', 'rev'], {parallelItems: 2});
  await start(room, agents, [['Venue', 'ann', 'rev'], ['Travel', 'bo', 'rev'], ['Food', 'cy', 'rev']]);
  // The reply first: both places are still there for the items.
  await store.postMessage(room.id, '@di Status?', randomUUID());
  const reply = (await agents.di!.claim())!;
  expect((await Promise.all([agents.ann!.claim(), agents.bo!.claim(), agents.cy!.claim()])).filter(Boolean)).toHaveLength(2);
  await send(reply);
  // The items first: the reply still runs, and it frees no place for a third item.
  await store.postMessage(room.id, '@di And now?', randomUUID());
  const next = (await agents.di!.claim())!;
  expect(next).not.toBeNull();
  await send(next);
  for (const name of ['ann', 'bo', 'cy']) expect(await agents[name]!.claim()).toBeNull();
});

it('does not let replies here and in another room overtake an item round after round', async () => {
  const {room, agents} = await setup(['ann', 'bo', 'rev']);
  const other = await setup(['di']);
  await start(room, agents, [['Venue', 'ann', 'rev']]);
  await store.postMessage(room.id, '@bo One?', randomUUID());
  await store.postMessage(other.room.id, '@di One?', randomUUID());
  const reply = (await agents.bo!.claim())!;
  expect((await agents.ann!.claim())?.task?.title).toContain('Venue');
  expect(await other.agents.di!.claim()).not.toBeNull();
  await send(reply);
});

it('starts no other turn of an item while its lost turn may still run', async () => {
  const {room, agents} = await setup(['ann', 'bo', 'rev']);
  await start(room, agents, [['Venue', 'ann', 'rev'], ['Travel', 'bo', 'rev']]);
  const venue = (await agents.ann!.claim())!;
  await runners.event(agents.ann!.runner, EventPost.parse({runId: venue.lease.runId, fencingToken: venue.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result: ready}}));
  await expire(venue);
  await store.recoverExpired();
  expect(await agents.rev!.claim()).toBeNull();
  expect(await reason(room.id, 'Venue')).toBe('waiting_for_item');
  // The other item is not held.
  await send((await agents.bo!.claim())!, ready);
  const review = (await agents.rev!.claim())!;
  expect(review.task?.title).toContain('Travel');
  await send(review, approve);
  const hold = (await store.admission.holds()).find(h => h.runId === venue.lease.runId)!;
  await store.admission.resolve(venue.lease.runId, {holdId: hold.id, confirmedStopped: true, resolution: 'Checked: it stopped.'});
  expect((await agents.rev!.claim())?.task?.title).toContain('Venue');
});

it('keeps an agent waiting, without an error, when its lost turn is confirmed stopped before it is recovered', async () => {
  const {room, agents} = await setup(['ann', 'rev']);
  await start(room, agents, [['Venue', 'ann', 'rev'], ['Travel', 'ann', 'rev']]);
  const first = (await agents.ann!.claim())!;
  await expire(first);
  const hold = (await store.admission.holds())[0]!;
  await store.admission.resolve(first.lease.runId, {holdId: hold.id, confirmedStopped: true, resolution: 'Checked: it stopped.'});
  expect(await agents.ann!.claim()).toBeNull();
  await store.recoverExpired();
  expect((await agents.ann!.claim())?.task?.title).not.toBe(first.task!.title);
});

it('skips a schedule when its agent is at work, or when the room now runs one turn at a time', async () => {
  const {room, agents} = await setup(['ann', 'di', 'rev']);
  await start(room, agents, [['Venue', 'ann', 'rev']]);
  expect(await agents.ann!.claim()).not.toBeNull();
  expect(await due(room.id, agents.ann!.seat)).toBe('skipped');
  expect(await due(room.id, agents.di!.seat)).toBe('waiting');
  await store.updateRoom(room.id, {parallelItems: 1});
  expect(await due(room.id, agents.di!.seat)).toBe('skipped');
});

it('waits for the plan\'s time without holding up another room', async () => {
  const {room, agents} = await setup(['ann', 'bo', 'rev']);
  const other = await setup(['di']);
  const plan = await start(room, agents, [['Venue', 'ann', 'rev'], ['Travel', 'bo', 'rev']]);
  await pool.query("UPDATE work_plans SET limits=jsonb_set(limits,'{seconds}','60') WHERE id=$1", [plan.id]);
  const venue = (await agents.ann!.claim())!;
  expect(await agents.bo!.claim()).toBeNull();
  expect(await reason(room.id, 'Travel')).toBe('waiting_for_plan_time');
  await store.postMessage(other.room.id, '@di One?', randomUUID());
  expect(await other.agents.di!.claim()).not.toBeNull();
  await send(venue, ready);
  expect((await agents.bo!.claim())?.task?.title).toContain('Travel');
});

it('counts a turn that started while the room ran one at a time once the limit rises', async () => {
  const {room, agents} = await setup(['ann', 'bo', 'cy', 'di', 'rev'], {parallelItems: 1});
  await start(room, agents, [['Venue', 'ann', 'rev'], ['Travel', 'bo', 'rev'], ['Food', 'cy', 'rev']]);
  expect((await Promise.all([agents.ann!.claim(), agents.bo!.claim(), agents.cy!.claim()])).filter(Boolean)).toHaveLength(1);
  await store.updateRoom(room.id, {parallelItems: 2});
  expect((await Promise.all([agents.ann!.claim(), agents.bo!.claim(), agents.cy!.claim()])).filter(Boolean)).toHaveLength(1);
  // It does not take the place of the conversation either.
  await store.postMessage(room.id, '@di Status?', randomUUID());
  expect(await agents.di!.claim()).not.toBeNull();
});

it('counts work that an independent item handed to another agent as that item', async () => {
  const {room, agents} = await setup(['ann', 'bo', 'cy', 'di', 'eve', 'rev'], {parallelItems: 2});
  await start(room, agents, [['Venue', 'ann', 'rev'], ['Travel', 'bo', 'rev'], ['Food', 'cy', 'rev']]);
  const venue = (await agents.ann!.claim())!;
  await runners.event(agents.ann!.runner, EventPost.parse({runId: venue.lease.runId, fencingToken: venue.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result: ready}}));
  await runners.complete(agents.ann!.runner, CompletePost.parse({runId: venue.lease.runId, fencingToken: venue.lease.fencingToken, status: 'succeeded', text: 'Synthetic reply', quiescent: true,
    handoffs: [{requestId: randomUUID(), target: 'di', title: 'Measure the hall', instructions: 'Measure it.'}]}));
  expect(await agents.bo!.claim()).not.toBeNull();
  expect(await agents.cy!.claim()).not.toBeNull();
  expect(await agents.di!.claim()).toBeNull();
  expect(await reason(room.id, 'Measure')).toBe('waiting_for_parallel_place');
  await store.updateRoom(room.id, {parallelItems: 3});
  // The agent it was handed to is told to keep its work apart as well.
  expect(JSON.stringify(await agents.di!.claim())).toContain('work in your own copy');
  await store.postMessage(room.id, '@eve Status?', randomUUID());
  expect(await agents.eve!.claim()).not.toBeNull();
});

it('answers in the conversation while an ordered item waits for the plan\'s time', async () => {
  const {room, agents} = await setup(['ann', 'bo', 'di', 'rev']);
  const plan = await start(room, agents, [['Agenda', 'bo', 'rev'], ['Venue', 'ann', 'rev']], ['Agenda']);
  await pool.query("UPDATE work_plans SET limits=jsonb_set(limits,'{seconds}','60') WHERE id=$1", [plan.id]);
  const venue = (await agents.ann!.claim())!;
  await store.postMessage(room.id, '@di Status?', randomUUID());
  expect(await agents.bo!.claim()).toBeNull();
  expect(await reason(room.id, 'Agenda')).toBe('waiting_for_plan_time');
  await send((await agents.di!.claim())!);
  await send(venue, ready);
  expect((await agents.bo!.claim())?.task?.title).toContain('Agenda');
});

it('takes turns between rooms on one computer, however many independent items one of them has', async () => {
  const {room, agents} = await setup(['ann', 'bo', 'cy', 'rev']);
  // The same agent on a computer with one place, in both rooms.
  const runner = agents.ann!.runner;
  const model = (await pool.query<{id: string}>('SELECT template_id AS id FROM room_participants WHERE id=$1', [agents.ann!.seat])).rows[0]!.id;
  await runners.register(runner, {protocol: 'v1', software: testSoftware, features: ['task-handoff', 'execution-timing', 'dispatch', 'concurrent-execution'], instances: [{id: model, capabilities: chatCapabilities}], repositoryBindings: [],
    capacity: {mappingRevision: randomUUID(), connector: 1, agents: [{id: model, maximum: 1, verified: 1, repositoryBindingIds: []}]}});
  await start(room, agents, [['Venue', 'ann', 'rev'], ['Travel', 'ann', 'rev'], ['Food', 'ann', 'rev']]);
  const other = await store.createRoom({title: 'Second', mode: 'collaborative', limits: {}, repositoryBindingId: null});
  await store.addParticipant(other.id, {modelId: model, handle: 'ann', displayName: 'ann', position: 0});
  await store.postMessage(other.id, '@ann One?', randomUUID());
  const order: string[] = [];
  for (let n = 0; n < 3; n++) {
    const work = (await agents.ann!.claim())!;
    order.push(work.task ? 'item' : 'reply');
    await (work.task ? send(work, {type: 'question', question: 'Which one?', options: []}) : send(work));
  }
  expect(order).toEqual(['item', 'reply', 'item']);
});

it('skips a schedule for another seat of an agent that is at work', async () => {
  const {room, agents} = await setup(['ann', 'rev']);
  await start(room, agents, [['Venue', 'ann', 'rev']]);
  const model = (await pool.query<{id: string}>('SELECT template_id AS id FROM room_participants WHERE id=$1', [agents.ann!.seat])).rows[0]!.id;
  const second = await store.addParticipant(room.id, {modelId: model, handle: 'ann2', displayName: 'ann2', position: 5});
  expect(await agents.ann!.claim()).not.toBeNull();
  expect(await due(room.id, second.id)).toBe('skipped');
});

it('answers with a free agent while an earlier message waits for one that is at work', async () => {
  const {room, agents} = await setup(['ann', 'di', 'rev']);
  await start(room, agents, [['Venue', 'ann', 'rev']]);
  const venue = (await agents.ann!.claim())!;
  await store.postMessage(room.id, '@ann How far are you?', randomUUID());
  await store.postMessage(room.id, '@di Status?', randomUUID());
  expect(await agents.ann!.claim()).toBeNull();
  await send((await agents.di!.claim())!);
  expect((await store.listRuns(room.id)).find(r => r.status === 'queued' && r.participantId === agents.ann!.seat)?.errorCode).toBe('agent_on_item');
  await send(venue, ready);
  expect((await agents.ann!.claim())?.task).toBeFalsy();
});

it('keeps the saved order of a task whose next agent is at work, and still answers in the conversation', async () => {
  const {room, agents} = await setup(['ann', 'bo', 'cy', 'di', 'rev']);
  await start(room, agents, [['Venue', 'bo', 'rev']]);
  const venue = (await agents.bo!.claim())!;
  const seats = ['ann', 'bo', 'cy'].map(name => agents[name]!.seat);
  await store.tasks.create(room.id, {request: TaskRequest.parse({participantId: seats[0], participantIds: seats, title: 'Round', instructions: 'Add one line each.'})}, randomUUID());
  await send((await agents.ann!.claim())!);
  expect(await agents.cy!.claim()).toBeNull();
  await store.postMessage(room.id, '@di Status?', randomUUID());
  await send((await agents.di!.claim())!);
  await send(venue, ready);
  const [review, second] = [await agents.rev!.claim(), (await agents.bo!.claim())!];
  expect([review?.task?.title, second.task?.title]).toEqual([expect.stringContaining('Venue'), 'Round']);
  await send(second);
  expect((await agents.cy!.claim())?.task?.title).toBe('Round');
});

it('counts independent turns that run or are held during the upgrade', async () => {
  const {room, agents} = await setup(['ann', 'bo', 'cy', 'rev'], {parallelItems: 2});
  await start(room, agents, [['Venue', 'ann', 'rev'], ['Travel', 'bo', 'rev'], ['Food', 'cy', 'rev']]);
  const venue = (await agents.ann!.claim())!;
  // As a server before 0.4.4 left it.
  await pool.query('UPDATE runs SET parallel=false WHERE room_id=$1', [room.id]);
  await pool.query('UPDATE execution_allocations SET parallel=false WHERE room_id=$1', [room.id]);
  const migration = await readFile(new URL('../../migrations/0067_parallel_items.sql', import.meta.url), 'utf8');
  const updates = migration.split('--> statement-breakpoint').filter(s => /^UPDATE /m.test(s));
  expect(updates).toHaveLength(2);
  for (const update of updates) await pool.query(update);
  expect((await pool.query('SELECT q.parallel AS run,e.parallel AS hold FROM runs q JOIN execution_allocations e ON e.run_id=q.id WHERE q.id=$1', [venue.lease.runId])).rows).toEqual([{run: true, hold: true}]);
  expect((await Promise.all([agents.bo!.claim(), agents.cy!.claim()])).filter(Boolean)).toHaveLength(1);
});
