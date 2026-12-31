// SPDX-License-Identifier: AGPL-3.0-only
// C5 A plan's lead keeps it moving when rules do not settle a stop. It is woken once for each matter, other
// work goes on meanwhile, it can only adjust how the work runs, and it is never a maker or reviewer of the plan.
import {legacyPlan} from './legacy-plan.js';
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, WorkItemCreate, WorkPlanCreate, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ON_REVIEW, ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';
import { page, review } from './goal-fixture.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Lead test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

const FEATURES = ['task-handoff', 'execution-timing', 'dispatch', 'owner-briefing', 'work-planning', 'criteria-status', 'plan-lead', 'reviewed-plans', 'plan-changes', 'ready-answers'] as const;
async function setup(names = ['organiser', 'checker', 'coordinator', 'helper', 'spare']) {
  const room = await store.createRoom({title: 'Neighbourhood', mode: 'collaborative', limits: {}, authorization: {level: 'balanced', rows: {}}});
  const seats = [], models = [];
  for (const [n, handle] of names.entries()) {
    const m = await store.createModel({name: handle, providerRef: 'mock', model: String(n)});
    models.push(m);
    seats.push(await store.addParticipant(room.id, {modelId: m.id, handle, displayName: handle, position: n}));
    await runners.register(m.executionTarget.slice(7), {protocol: 'v1', software: testSoftware, features: [...FEATURES], instances: [{id: m.id, capabilities: chatCapabilities}], repositoryBindings: []});
  }
  return {room, seats, models};
}
const claim = async (target: string) => (await runners.claim(target.slice(7), randomUUID())).work;
async function turn(w: RemoteWork, result: TurnResultInput) {
  const target = w.instance.executionTarget.slice(7);
  await runners.event(target, EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result}}));
  await runners.complete(target, CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic reply'}));
}
const briefing = {done: 'Done.', problems: 'None.', decision: 'Nothing.', next: 'Next item.'};
const spec = (maker: string, reviewer: string, title: string, extra: object = {}) => WorkItemCreate.parse({title, brief: `${title} for the clean-up day.`, acceptance: [`${title} confirmed`], makerId: maker, reviewerIds: [reviewer], ...extra});
const ready: TurnResultInput = {type: 'ready_for_review', summary: 'Done.', checks: '', outputs: [], briefing} as never;
const approve: TurnResultInput = {type: 'verdict', verdict: 'approve', summary: 'Fine.', findings: [], outputs: [], criteria: [{criterion: 1, status: 'met', reason: 'Seen.'}], briefing} as never;
const blocked: TurnResultInput = {type: 'blocked', reason: 'The park office is closed.', needed: 'Another way to book.', ask: 'How should we book the park?', answers: [{label: 'Phone', text: 'Book it by phone.', recommended: true}, {label: 'Wait', text: 'Wait until the office opens.'}], briefing} as never;
const leadTurns = async (planId: string) => (await store.work.plans.get(planId)).leadItems;

async function running(lead = 2, independent = true) {
  const s = await setup();
  const [organiser, checker] = s.seats as [typeof s.seats[0], typeof s.seats[0]];
  const plan = await legacyPlan(store.work.plans, s.room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', items: [spec(organiser.id, checker.id, 'Book the park'), spec(s.seats[3]!.id, organiser.id, 'Print posters')], lead: s.seats[lead]!.id});
  await pool.query('UPDATE work_plan_items SET independent=$2 WHERE plan_id=$1 AND position=2', [plan.id, independent]);
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  return {...s, plan: await store.work.plans.get(plan.id)};
}

/** A reviewed plan made by the planner and checked by the checker, started: helpers for the organiser, posters for the helper. */
async function reviewed(names: string[], lead?: string | null) {
  const s = await setup(names), seat = (h: string) => s.seats[names.indexOf(h)]!, model = (h: string) => s.models[names.indexOf(h)]!;
  const claim = async (h: string) => { await pool.query('DELETE FROM admission_rounds WHERE owner_id=$1', [store.ownerId]); return (await runners.claim(model(h).executionTarget.slice(7), randomUUID())).work; };
  const act = async (h: string, result: object) => { const w = await claim(h); if (!w) throw new Error(`No turn for ${h}`); await turn(w, result as never); return w; };
  const maker = names.includes('helper') ? 'helper' : 'organiser';
  const plan = await store.work.plans.create(s.room.id, WorkPlanCreate.parse({title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: seat('organiser').id, reviewerId: seat('checker').id, messageIds: [], attachmentIds: []}, ...lead === undefined ? {} : {lead}}));
  const proposed = (key: string, by: string) => ({key, title: `Arrange ${key}`, brief: `Arrange ${key}.`, acceptance: [`${key} confirmed`], maker: by, reviewers: ['checker'], planFirst: false, finishInstruction: null, finishTarget: null, dependsOn: [], independent: false, milestone: null});
  await act('organiser', {type: 'proposal', summary: '', goalPage: page, briefing, items: [proposed('park', maker), proposed('posters', maker)]});
  await act('checker', review);
  const draft = await store.work.plans.get(plan.id);
  await store.work.plans.start(plan.id, draft.items.map(i => i.id), draft.goalDecisionId!);
  return {...s, seat, claim, act, id: plan.id, plan: () => store.work.plans.get(plan.id)};
}

it('gives a new plan a lead with three agents that can take work, none with two, and can turn it off', async () => {
  // With three, the third is the lead from the start, so the planner cannot give it an item.
  const three = await reviewed(['organiser', 'checker', 'coordinator']);
  expect((await three.plan()).leadId).toBe(three.seat('coordinator').id);
  expect((await store.work.plans.update(three.id, {lead: null})).leadId).toBeNull();
  // The plan's maker or reviewer cannot be its lead.
  await expect(store.work.plans.update(three.id, {lead: three.seat('checker').id})).rejects.toMatchObject({code: 'work_lead_is_author'});
  expect((await (await reviewed(['organiser', 'checker'])).plan()).leadId).toBeNull();
  expect((await (await reviewed(['organiser', 'checker', 'coordinator', 'helper'], null)).plan()).leadId).toBeNull();
});

it('asks for a plan change that the plan maker writes and the plan reviewer reviews', async () => {
  const s = await reviewed(['organiser', 'checker', 'coordinator', 'helper']), park = (await s.plan()).items[0]!;
  await s.act('helper', blocked);
  const w = (await s.claim('coordinator'))!;
  expect(w.task?.work).toMatchObject({stage: 'lead', planChange: {use: 'ask'}});
  await turn(w, {type: 'lead', summary: 'The park office is closed: book the hall instead.', adjust: [], planChange: {reason: 'The park office is closed.', items: [park.id]}, briefing} as never);
  expect((await s.plan()).changes).toMatchObject([{step: 'writing', requestedBy: s.seat('coordinator').id}]);
  expect((await s.claim('organiser'))!.task?.work).toMatchObject({planChange: {use: 'write'}, brief: expect.stringContaining('The park office is closed.')});
});

it('is not woken after an ordinary accepted item, and wakes once for a stop while other items go on', async () => {
  const {models, plan} = await running();
  await turn((await claim(models[0]!.executionTarget))!, ready);
  const posters = (await claim(models[3]!.executionTarget))!;
  await turn((await claim(models[1]!.executionTarget))!, approve);
  expect(await leadTurns(plan.id)).toEqual([]);
  // The second item stops for the owner; no rule settles it, so the lead is woken once.
  await turn(posters, blocked);
  expect(await leadTurns(plan.id)).toHaveLength(1);
  const w = (await claim(models[2]!.executionTarget))!;
  expect(w.task?.work).toMatchObject({stage: 'lead', role: 'lead', lead: {reason: 'stopped', items: [{title: 'NEI-2 Print posters'}]}});
  expect(w.task?.work?.allowedResults).toEqual(expect.arrayContaining(['lead', 'question']));
  await store.work.plans.control(plan.id, 'pause'); await store.work.plans.control(plan.id, 'resume');
  expect(await leadTurns(plan.id)).toHaveLength(1);
});

it('wakes for several waiting items and for a nearly used budget, once each', async () => {
  const s = await setup();
  const [organiser, checker] = s.seats as [typeof s.seats[0], typeof s.seats[0]];
  const plan = await legacyPlan(store.work.plans, s.room.id, {title: 'Clean-up day', goal: 'A clean park.', limits: {seconds: 36000}, items: [spec(organiser.id, checker.id, 'Book the park'), spec(s.seats[3]!.id, organiser.id, 'Print posters')], lead: s.seats[2]!.id});
  await pool.query('UPDATE work_plan_items SET independent=true WHERE plan_id=$1 AND position=2', [plan.id]);
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  const first = (await claim(s.models[0]!.executionTarget))!, second = (await claim(s.models[3]!.executionTarget))!;
  await turn(first, blocked);
  const lead = (await claim(s.models[2]!.executionTarget))!;
  await turn(second, blocked);
  // One lead turn at a time: the second matter waits for it, then comes next.
  await turn(lead, {type: 'lead', summary: 'The office opens on Monday.', adjust: [], briefing} as never);
  const together = (await claim(s.models[2]!.executionTarget))!;
  expect(together.task?.work?.lead).toMatchObject({reason: 'items_together'});
  await turn(together, {type: 'lead', summary: 'Both wait for the office.', adjust: [], briefing} as never);
  // 80% of the plan's time is used: its runs took 50 of its 60 seconds.
  await pool.query("UPDATE work_plans SET limits=jsonb_set(limits,'{seconds}','60') WHERE id=$1", [plan.id]);
  await pool.query("UPDATE runs SET started_at=started_at-interval '25 seconds' WHERE started_at IS NOT NULL");
  await store.work.plans.control(plan.id, 'pause'); await store.work.plans.control(plan.id, 'resume');
  const reasons = async () => (await pool.query<{reason: string}>(`SELECT "references"->'lead'->>'reason' AS reason FROM work_items WHERE playbook='lead' AND room_id=$1 ORDER BY created_at`, [s.room.id])).rows.map(r => r.reason);
  expect(await reasons()).toEqual(['stopped', 'items_together', 'budget']);
});

it('adjusts how the work runs and is refused anything else', async () => {
  const {models, seats, plan} = await running();
  await turn((await claim(models[0]!.executionTarget))!, blocked);
  // The other item goes on while the lead has its turn.
  expect((await claim(models[3]!.executionTarget))!.task?.work?.title).toContain('Print posters');
  const w = (await claim(models[2]!.executionTarget))!;
  const target = w.instance.executionTarget.slice(7);
  const post = async (result: object) => runners.event(target, EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result}}));
  // No new items, no verdict, no acceptance: the result has no place for them.
  await expect(post({type: 'lead', summary: 'Add an item.', items: [{key: 'x', title: 'More'}], briefing})).rejects.toBeTruthy();
  await expect(post({type: 'verdict', verdict: 'approve', summary: 'Fine.', findings: [], outputs: [], briefing})).rejects.toBeTruthy();
  await expect(post({type: 'lead', summary: 'Retry elsewhere.', adjust: [{kind: 'retry', itemId: randomUUID()}], briefing})).rejects.toMatchObject({code: 'lead_adjust_outside_plan'});
  // It may not make itself a maker; another agent takes the item and the waiting turn runs again.
  const itemId = plan.items[0]!.workItemId!;
  await turn(w, {type: 'lead', summary: 'The helper knows the office.', adjust: [{kind: 'assign', itemId, role: 'maker', handle: 'spare'}, {kind: 'assign', itemId, role: 'maker', handle: 'coordinator'}, {kind: 'retry', itemId}], briefing} as never);
  const item = (await store.work.get(itemId)).item;
  expect(item).toMatchObject({makerId: seats[4]!.id, state: 'queued'});
  await expect(store.work.reassign(itemId, 'reviewer', seats[2]!.id, seats[1]!.id)).rejects.toMatchObject({code: 'work_lead_is_author'});
});

it('replaces a lead, and the new one continues with the open matter', async () => {
  const {models, seats, plan} = await running();
  await turn((await claim(models[0]!.executionTarget))!, blocked);
  // The lead's agent is gone; the second item, which needs no judgment, goes on.
  expect((await claim(models[3]!.executionTarget))!.task?.work?.title).toContain('Print posters');
  await store.work.plans.update(plan.id, {lead: seats[4]!.id});
  const w = (await claim(models[4]!.executionTarget))!;
  expect(w.task?.work?.lead).toMatchObject({reason: 'stopped', items: [{title: 'NEI-1 Book the park'}]});
  expect((await leadTurns(plan.id)).map(i => i.state)).toEqual(['working', 'stopped']);
});

it('leaves a stop to the owner when the room asks before work runs, and asks with a recommendation', async () => {
  const {room, models, seats, plan} = await running();
  await store.updateRoom(room.id, {authorization: ON_REVIEW});
  await turn((await claim(models[0]!.executionTarget))!, blocked);
  // The lead is woken although the room accepts nothing by itself.
  expect((await claim(models[3]!.executionTarget))!.task?.work?.title).toContain('Print posters');
  const w = (await claim(models[2]!.executionTarget))!, itemId = plan.items[0]!.workItemId!;
  // Its turn cannot pass to an agent that makes an item of the plan.
  await expect(store.work.reassign((await leadTurns(plan.id))[0]!.id, 'lead', seats[0]!.id)).rejects.toMatchObject({code: 'work_lead_is_author'});
  const target = w.instance.executionTarget.slice(7), post = async (result: object) => runners.event(target, EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result}}));
  const answers = [{label: 'Book the hall', text: 'Book the hall instead of the park.'}, {label: 'Wait', text: 'Wait until the office opens on Monday.'}];
  await expect(post({type: 'question', question: 'Hall or wait?', ask: 'Should we book the hall instead of the park?', answers, briefing})).rejects.toMatchObject({code: 'answers_invalid'});
  await turn(w, {type: 'lead', summary: 'Try again.', adjust: [{kind: 'retry', itemId}], briefing} as never);
  expect((await store.work.get(itemId)).item.state).toBe('waiting_for_you');
});

it('replaces a lead whose agent is no longer connected by rule, and the new one continues with the open matter', async () => {
  const {models, seats, plan} = await running();
  await turn((await claim(models[0]!.executionTarget))!, blocked);
  const posters = (await claim(models[3]!.executionTarget))!;
  expect((await leadTurns(plan.id)).map(i => i.state)).toEqual(['queued']);
  await pool.query("UPDATE runners SET last_heartbeat=now()-interval '10 minutes' WHERE id=$1", [models[2]!.executionTarget.slice(7)]);
  // The next stop finds the lead gone: a free agent takes over the open matter and then the new one.
  await turn(posters, blocked);
  expect((await store.work.plans.get(plan.id)).leadId).toBe(seats[4]!.id);
  expect((await claim(models[4]!.executionTarget))!.task?.work?.lead).toMatchObject({reason: 'stopped', items: [{title: 'NEI-1 Book the park'}]});
});

it('takes its turn beside an ordinary item that starts after the stop', async () => {
  const {models, plan} = await running(2, false);
  await turn((await claim(models[0]!.executionTarget))!, blocked);
  expect((await store.work.plans.get(plan.id)).items.map(i => i.status)).toEqual(['waiting_for_you', 'queued']);
  const lead = (await claim(models[2]!.executionTarget))!;
  expect(lead.task?.work?.stage).toBe('lead');
  expect((await claim(models[3]!.executionTarget))!.task?.work?.title).toContain('Print posters');
});

it('asks the owner before replacing a disconnected lead when the room asks before an agent is replaced', async () => {
  const {room, models, seats, plan} = await running();
  await store.updateRoom(room.id, {authorization: ON_REVIEW});
  await turn((await claim(models[0]!.executionTarget))!, blocked);
  const posters = (await claim(models[3]!.executionTarget))!;
  await pool.query("UPDATE runners SET last_heartbeat=now()-interval '10 minutes' WHERE id=$1", [models[2]!.executionTarget.slice(7)]);
  await turn(posters, blocked);
  // The lead stays, the spare gets nothing, and the owner is told.
  expect((await store.work.plans.get(plan.id)).leadId).toBe(seats[2]!.id);
  expect(await claim(models[4]!.executionTarget)).toBeNull();
  expect((await pool.query<{body: string}>('SELECT body FROM messages WHERE room_id=$1 ORDER BY seq', [room.id])).rows.filter(m => m.body.includes('is not connected')).length).toBe(1);
  // The owner's replacement hands the open matter to the spare.
  await store.work.plans.update(plan.id, {lead: seats[4]!.id});
  expect((await claim(models[4]!.executionTarget))!.task?.work?.lead).toMatchObject({reason: 'stopped', items: [{title: 'NEI-1 Book the park'}]});
});
