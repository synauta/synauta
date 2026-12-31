// SPDX-License-Identifier: AGPL-3.0-only
// Fixed codes of rooms, plans and work items.
import {legacyPlan} from './legacy-plan.js';
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CODE_RULE, CompletePost, EventPost, WorkItemCreate, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Codes test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

const FEATURES = ['task-handoff', 'execution-timing', 'dispatch', 'owner-briefing', 'work-planning', 'criteria-status', 'room-rules'] as const;
async function setup(extra: object = {}) {
  const room = await store.createRoom({title: 'Neighbourhood', mode: 'collaborative', limits: {}, ...extra});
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
const briefing = {done: 'Done.', problems: 'None.', decision: 'Nothing.', next: 'Next item.'};
const spec = (maker: string, reviewer: string, title: string, extra: object = {}) => WorkItemCreate.parse({title, brief: `${title} for the clean-up day.`, acceptance: [`${title} confirmed`], makerId: maker, reviewerIds: [reviewer], ...extra});
const question: TurnResultInput = {type: 'question', question: 'Which park?', options: [], briefing} as never;
const said = async (roomId: string) => (await pool.query<{body: string}>('SELECT body FROM messages WHERE room_id=$1 ORDER BY seq', [roomId])).rows.map(m => m.body).join('\n');

it('names a plan, its items and other work by codes that a change of order, a rerun or an edit leaves alone', async () => {
  const {room, a, organiser, checker} = await setup(), plans = store.work.plans, item = (title: string) => spec(organiser.id, checker.id, title);
  expect(room.code).toBe('NEI');
  const plan = await legacyPlan(plans, room.id, {title: 'Clean-up day', items: [item('Book the park'), item('Recruit volunteers'), item('Print posters')]});
  expect([plan.code, ...plan.items.map(i => i.code)]).toEqual(['NEI-P1', 'NEI-1', 'NEI-2', 'NEI-3']);
  // Work outside the plan takes the next number, and a removed number is not given again.
  expect((await store.work.create(room.id, item('Thank the sponsor'))).code).toBe('NEI-4');
  await plans.removeItem(plan.id, plan.items[2]!.id);
  expect((await plans.addItem(plan.id, item('Borrow tools'))).items.map(i => i.code)).toEqual(['NEI-1', 'NEI-2', 'NEI-5']);
  await plans.updateItem(plan.id, plan.items[0]!.id, {spec: item('Book the hall')});
  await plans.start(plan.id, [plan.items[0]!.id]);
  const first = (await plans.get(plan.id)).items[0]!;
  expect((await store.work.get(first.workItemId!)).item).toMatchObject({code: 'NEI-1', questionCode: null, title: 'Book the hall'});
  await store.work.decide(first.workItemId!, 'stop', '');
  await plans.rerunItem(plan.id, first.id, {});
  const again = (await plans.get(plan.id)).items[0]!;
  expect(again.workItemId).not.toBe(first.workItemId); expect(again.code).toBe('NEI-1');
  expect(await store.findCode('nei-1')).toMatchObject({kind: 'item', code: 'NEI-1', planItemId: first.id, itemId: again.workItemId});
  void a;
});

it('counts the questions of an item, and tells the agents and the room the same code', async () => {
  const {room, a, organiser, checker} = await setup({rules: 'Be brief.'});
  const other = await setup();
  expect(other.room.code).toBe('NEI2');
  const item = await store.work.create(room.id, spec(organiser.id, checker.id, 'Book the park'));
  let w: RemoteWork | null = null;
  const next = async () => { for (let i = 0; i < 5 && !w; i++) w = await claim(a.executionTarget) ?? null; const got = w!; w = null; return got; };
  const one = await next();
  expect(one.task?.title).toContain('NEI-1 · make 1'); expect(one.task?.work?.title).toBe('NEI-1 Book the park');
  expect(one.context.rules).toBe(`Be brief.\n\n${CODE_RULE}`);
  await turn(one, question);
  expect((await store.work.get(item.id)).item).toMatchObject({code: 'NEI-1', questionCode: 'NEI-1 Q1'});
  await store.work.decide(item.id, 'answer', 'The small one.');
  expect((await store.work.get(item.id)).item.questionCode).toBeNull();
  await turn(await next(), question);
  expect((await store.work.get(item.id)).item.questionCode).toBe('NEI-1 Q2');
  expect(await said(room.id)).toContain('Work item NEI-1 "Book the park"');
});

it('keeps former room codes working, and never gives a code to two rooms', async () => {
  const {room} = await setup({code: 'PARK'}), other = await store.createRoom({title: 'Other', mode: 'collaborative', limits: {}});
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: []});
  expect(plan.code).toBe('PARK-P1');
  expect((await store.updateRoom(room.id, {code: 'DAY'})).code).toBe('DAY');
  for (const code of ['PARK-P1', 'day-p1']) expect(await store.findCode(code)).toMatchObject({kind: 'plan', code: 'DAY-P1', planId: plan.id});
  await expect(store.updateRoom(other.id, {code: 'PARK'})).rejects.toMatchObject({code: 'room_code_taken', status: 409});
  await expect(store.createRoom({title: 'New', mode: 'collaborative', limits: {}, code: 'DAY'})).rejects.toMatchObject({code: 'room_code_taken'});
  expect((await store.updateRoom(room.id, {code: 'PARK'})).code).toBe('PARK');
  for (const code of ['PARK-9', 'NONE', 'PARK-P2', 'not a code']) await expect(store.findCode(code)).rejects.toMatchObject({code: 'code_not_found', status: 404});
});

it('finds nothing in rooms of another owner', async () => {
  const {room} = await setup(), o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Codes test',$1) RETURNING id", [randomUUID()]);
  await expect(new ProtocolRoomStore(pool, o.rows[0]!.id).findCode(room.code)).rejects.toMatchObject({status: 404});
});
