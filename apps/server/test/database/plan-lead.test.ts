// SPDX-License-Identifier: AGPL-3.0-only
// P10 A plan's lead owns its result: after each accepted item it integrates the work and turns findings
// into new items, it settles an item that runs out of rounds once, and it asks the owner only what only
// the owner can decide. The next items wait while the lead integrates; a milestone waits for it too.
import {legacyPlan} from './legacy-plan.js';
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
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Lead test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

const FEATURES = ['task-handoff', 'execution-timing', 'dispatch', 'owner-briefing', 'work-planning', 'criteria-status', 'plan-lead'] as const;
async function setup(leadFeatures: readonly string[] = FEATURES) {
  const room = await store.createRoom({title: 'Neighbourhood', mode: 'collaborative', limits: {}, authorization: {level: 'balanced', rows: {}}});
  const models = [];
  for (const [n, name] of ['Organiser', 'Checker', 'Coordinator'].entries()) models.push(await store.createModel({name, providerRef: 'mock', model: String(n)}));
  const [a, b, l] = models as [typeof models[0], typeof models[0], typeof models[0]];
  const organiser = await store.addParticipant(room.id, {modelId: a.id, handle: 'organiser', displayName: 'Organiser', position: 0});
  const checker = await store.addParticipant(room.id, {modelId: b.id, handle: 'checker', displayName: 'Checker', position: 1});
  const lead = await store.addParticipant(room.id, {modelId: l.id, handle: 'coordinator', displayName: 'Coordinator', position: 2});
  for (const m of [a, b]) await runners.register(m.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: [...FEATURES], instances: [{id: m.id, capabilities: chatCapabilities}], repositoryBindings: []});
  await runners.register(l.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: [...leadFeatures] as never, instances: [{id: l.id, capabilities: chatCapabilities}], repositoryBindings: []});
  return {room, a, b, l, organiser, checker, lead};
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
const approve: TurnResultInput = {type: 'verdict', verdict: 'approve', summary: 'Fine, but the poster has no date.', findings: [{severity: 'low', description: 'The poster has no date.'}], outputs: [], criteria: [{criterion: 1, status: 'met', reason: 'Seen.'}], briefing} as never;
const changes: TurnResultInput = {type: 'verdict', verdict: 'changes_requested', summary: 'Not yet.', findings: [{severity: 'medium', description: 'No date.'}], outputs: [], criteria: [{criterion: 1, status: 'not_met', reason: 'No date.'}], briefing} as never;
const lead = (extra: object = {}): TurnResultInput => ({type: 'lead', summary: 'Merged the booking into the shared calendar.', outputs: [], items: [], guidance: null, ask: null, briefing, ...extra} as never);
const work = async (id: string) => (await store.work.get(id)).item;
const said = async (roomId: string) => (await pool.query<{body: string}>('SELECT body FROM messages WHERE room_id=$1 ORDER BY seq', [roomId])).rows.map(m => m.body).join('\n');

it('integrates each accepted item before the next starts, and adds the items the lead finds', async () => {
  const {room, a, b, l, organiser, checker, lead: coordinator} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', items: [spec(organiser.id, checker.id, 'Book the park'), spec(organiser.id, checker.id, 'Recruit volunteers')]});
  const set = await store.work.plans.update(plan.id, {lead: {participantId: coordinator.id, integration: 'Add every booking to the shared calendar.'}});
  expect(set).toMatchObject({leadId: coordinator.id, integration: 'Add every booking to the shared calendar.'});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, approve);
  // The lead is called; the next item waits for it.
  let view = await store.work.plans.get(plan.id);
  expect(view.items.map(i => i.status)).toEqual(['accepted', 'selected']);
  expect(view.leadItems).toHaveLength(1);
  const w = (await claim(l.executionTarget))!;
  expect(w.task?.work).toMatchObject({stage: 'lead', role: 'lead', lead: {reason: 'accepted', integration: 'Add every booking to the shared calendar.', itemTitle: 'NEI-1 Book the park'}});
  expect(w.task?.work?.brief).toContain('The poster has no date.');
  expect(w.task?.work?.allowedResults).toContain('lead');
  await turn(w, lead({items: [{key: 'date', title: 'Date the poster', brief: 'Add the date to the poster.', acceptance: ['The poster shows the date'], maker: 'organiser', reviewers: ['checker'], dependsOn: [view.items[0]!.id]}]}));
  view = await store.work.plans.get(plan.id);
  expect(view.items.map(i => [i.spec.title, i.status, i.origin])).toEqual([['Book the park', 'accepted', 'owner'], ['Recruit volunteers', 'queued', 'owner'], ['Date the poster', 'selected', 'lead']]);
  expect(view.measures.decisions).toBe(0);
  expect(await said(room.id)).toContain('the lead @coordinator reported: Merged the booking into the shared calendar. Added 1 item: "Date the poster".');
});

it('lets the lead settle an item out of rounds once, and extends it within the plan total the next time', async () => {
  const {room, a, b, l, organiser, checker, lead: coordinator} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park', {limits: {rounds: 1}})]});
  await store.work.plans.update(plan.id, {lead: {participantId: coordinator.id, integration: ''}});
  await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, changes);
  const itemId = (await store.work.plans.get(plan.id)).items[0]!.workItemId!;
  expect(await work(itemId)).toMatchObject({state: 'waiting_for_agent', pending: {kind: 'with_lead'}});
  let w = (await claim(l.executionTarget))!;
  expect(w.task?.work?.lead).toMatchObject({reason: 'out_of_rounds', itemTitle: 'NEI-1 Book the park'});
  await turn(w, lead({guidance: 'Use Saturday the 12th; the city confirmed it.'}));
  w = (await claim(a.executionTarget))!;
  expect(w.task?.work).toMatchObject({stage: 'make', round: 2});
  expect(w.task?.work?.carry).toContain('Use Saturday the 12th');
  expect((await work(itemId)).limits.rounds).toBe(3);
  await turn(w, ready);
  await turn((await claim(b.executionTarget))!, changes);
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, changes);
  // Settled once: the next time the rounds run out, the room's table lets the item go on.
  expect(await work(itemId)).toMatchObject({state: 'queued', pending: null, limits: {rounds: 4}});
  expect(await claim(l.executionTarget)).toBeNull();
});

it('gives the item to the owner when the lead cannot settle it', async () => {
  const {room, a, b, l, organiser, checker, lead: coordinator} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park', {limits: {rounds: 1}})]});
  await store.work.plans.update(plan.id, {lead: {participantId: coordinator.id, integration: ''}});
  await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, changes);
  await turn((await claim(l.executionTarget))!, lead());
  const itemId = (await store.work.plans.get(plan.id)).items[0]!.workItemId!;
  expect(await work(itemId)).toMatchObject({state: 'waiting_for_you', pending: {kind: 'limit'}});
  expect(await said(room.id)).toContain('could not settle NEI-1 "Book the park"; the owner decides');
});

it('pauses the plan with the lead\'s question and goes on with the owner\'s answer', async () => {
  const {room, a, b, l, organiser, checker, lead: coordinator} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park'), spec(organiser.id, checker.id, 'Recruit volunteers')]});
  await store.work.plans.update(plan.id, {lead: {participantId: coordinator.id, integration: ''}});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, approve);
  await turn((await claim(l.executionTarget))!, lead({ask: {question: 'The city charges 80 euros for the park. Pay it?', options: ['Pay it', 'Use the school yard'], recommendation: 'Pay it: the park is larger.'}}));
  let view = await store.work.plans.get(plan.id);
  expect(view.state).toBe('paused');
  expect(view.decision).toMatchObject({question: 'The city charges 80 euros for the park. Pay it?', options: [{action: 'answer', label: 'Pay it'}, {action: 'answer', label: 'Use the school yard'}, {action: 'stop'}], recommendation: 'Pay it: the park is larger.'});
  expect(view.measures.decisions).toBe(1);
  expect(view.items[1]!.status).toBe('selected');
  view = await store.work.plans.answer(plan.id, 'Pay it');
  expect(view.state).toBe('running');
  expect(view.decision).toBeNull();
  const w = (await claim(l.executionTarget))!;
  expect(w.task?.work?.lead?.reason).toBe('owner_answered');
  expect(w.task?.work?.carry).toContain('The owner answered: Pay it');
  await turn(w, lead({summary: 'Paid the city.'}));
  expect((await store.work.plans.get(plan.id)).items[1]!.status).toBe('queued');
  await expect(store.work.plans.answer(plan.id, 'Again')).rejects.toMatchObject({code: 'work_plan_no_question'});
});

it('holds a milestone until the lead has integrated the work', async () => {
  const {room, a, b, l, organiser, checker, lead: coordinator} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park'), spec(organiser.id, checker.id, 'Recruit volunteers')]});
  await store.work.plans.updateItem(plan.id, plan.items[0]!.id, {milestone: 'Open the shared calendar.'});
  await store.work.plans.update(plan.id, {lead: {participantId: coordinator.id, integration: 'Add the booking to the shared calendar.'}});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, approve);
  expect((await store.work.plans.get(plan.id)).state).toBe('running');
  await turn((await claim(l.executionTarget))!, lead());
  const view = await store.work.plans.get(plan.id);
  expect(view.state).toBe('paused');
  expect(view.briefing?.reason).toBe('plan_milestone');
});

it('needs a connector that can lead, and hands a new lead only work accepted after it', async () => {
  const old = await setup(FEATURES.filter(f => f !== 'plan-lead'));
  const plan = await legacyPlan(store.work.plans, old.room.id, {title: 'Clean-up day', items: [spec(old.organiser.id, old.checker.id, 'Book the park')]});
  await expect(store.work.plans.update(plan.id, {lead: {participantId: old.lead.id, integration: ''}})).rejects.toMatchObject({code: 'work_connector_update_required'});
  const {room, a, b, l, organiser, checker, lead: coordinator} = await setup();
  const second = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park'), spec(organiser.id, checker.id, 'Recruit volunteers')]});
  await store.work.plans.start(second.id, [second.items[0]!.id]);
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, approve);
  await store.work.plans.update(second.id, {lead: {participantId: coordinator.id, integration: ''}});
  await store.work.plans.start(second.id, [second.items[1]!.id]);
  expect(await claim(l.executionTarget)).toBeNull();
  expect((await claim(a.executionTarget))?.task?.work?.title).toBe('NEI2-2 Recruit volunteers');
});

it('takes a lead when the plan is created', async () => {
  const {room, organiser, checker, lead: coordinator} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', lead: {participantId: coordinator.id, integration: 'Keep the calendar.'}, items: [spec(organiser.id, checker.id, 'Book the park')]});
  expect(plan).toMatchObject({leadId: coordinator.id, integration: 'Keep the calendar.'});
  expect(await said(room.id)).toContain("the owner made @coordinator the plan's lead.");
});

it('keeps the settlement with the lead while it asks the owner, and settles with the answer', async () => {
  const {room, a, b, l, organiser, checker, lead: coordinator} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park', {limits: {rounds: 1}})]});
  await store.work.plans.update(plan.id, {lead: {participantId: coordinator.id, integration: ''}});
  await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, changes);
  await turn((await claim(l.executionTarget))!, lead({ask: {question: 'Saturday or Sunday?', options: ['Saturday', 'Sunday'], recommendation: 'Saturday.'}}));
  const itemId = (await store.work.plans.get(plan.id)).items[0]!.workItemId!;
  expect(await work(itemId)).toMatchObject({state: 'waiting_for_agent', pending: {kind: 'with_lead'}});
  await store.work.plans.answer(plan.id, 'Sunday');
  const w = (await claim(l.executionTarget))!;
  expect(w.task?.work?.lead).toMatchObject({reason: 'owner_answered', itemTitle: 'NEI-1 Book the park'});
  await turn(w, lead({guidance: 'Book Sunday the 13th.'}));
  expect((await claim(a.executionTarget))?.task?.work?.carry).toContain('Book Sunday the 13th.');
});

it('gives the item to the owner when the plan resumes without an answer, and waits for the plan to resume before calling the lead', async () => {
  const {room, a, b, l, organiser, checker, lead: coordinator} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park', {limits: {rounds: 1}})]});
  await store.work.plans.update(plan.id, {lead: {participantId: coordinator.id, integration: ''}});
  await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  await turn((await claim(a.executionTarget))!, ready);
  await store.work.plans.control(plan.id, 'pause');
  await turn((await claim(b.executionTarget))!, changes);
  const itemId = (await store.work.plans.get(plan.id)).items[0]!.workItemId!;
  expect(await work(itemId)).toMatchObject({pending: {kind: 'with_lead'}});
  expect(await claim(l.executionTarget)).toBeNull();
  await store.work.plans.control(plan.id, 'resume');
  await turn((await claim(l.executionTarget))!, lead({ask: {question: 'Saturday or Sunday?', options: ['Saturday', 'Sunday'], recommendation: 'Saturday.'}}));
  await store.work.plans.control(plan.id, 'resume');
  expect(await work(itemId)).toMatchObject({state: 'waiting_for_you', pending: {kind: 'limit'}});
});

it('runs the lead\'s new items in dependency order', async () => {
  const {room, a, b, l, organiser, checker, lead: coordinator} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park')]});
  await store.work.plans.update(plan.id, {lead: {participantId: coordinator.id, integration: ''}});
  await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, approve);
  const item = (key: string, title: string, dependsOn: string[] = []) => ({key, title, brief: `${title}.`, acceptance: [], maker: 'organiser', reviewers: ['checker'], dependsOn});
  await turn((await claim(l.executionTarget))!, lead({items: [item('print', 'Print the poster', ['date']), item('date', 'Date the poster')]}));
  const view = await store.work.plans.get(plan.id);
  expect(view.items.slice(1).map(i => [i.spec.title, i.status])).toEqual([['Date the poster', 'queued'], ['Print the poster', 'selected']]);
});

it('gives what waits for a removed lead to the owner, and stops its open turn', async () => {
  const {room, a, b, organiser, checker, lead: coordinator} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park', {limits: {rounds: 1}})]});
  await store.work.plans.update(plan.id, {lead: {participantId: coordinator.id, integration: ''}});
  await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, changes);
  expect((await store.work.plans.get(plan.id)).leadItems[0]).toMatchObject({state: 'queued'});
  const view = await store.work.plans.update(plan.id, {lead: null});
  expect(await work(view.items[0]!.workItemId!)).toMatchObject({state: 'waiting_for_you', pending: {kind: 'limit'}});
  expect(view.leadItems[0]).toMatchObject({state: 'stopped'});
});

it('leaves a review-only item with requested changes to the owner, even with a lead', async () => {
  const {room, b, organiser, checker, lead: coordinator} = await setup();
  void organiser;
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: [WorkItemCreate.parse({title: 'Check the route', brief: 'Walk it.', acceptance: ['Safe'], playbook: 'review', reviewerIds: [checker.id]})]});
  await store.work.plans.update(plan.id, {lead: {participantId: coordinator.id, integration: ''}});
  await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  await turn((await claim(b.executionTarget))!, changes);
  expect((await store.work.plans.get(plan.id)).items[0]!.status).toBe('ready_for_you');
});

it('pauses the plan when the lead cannot take a turn, and calls it again on resume', async () => {
  const {room, a, b, l, organiser, checker, lead: coordinator} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park'), spec(organiser.id, checker.id, 'Recruit volunteers')]});
  await store.work.plans.update(plan.id, {lead: {participantId: coordinator.id, integration: ''}});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await pool.query('UPDATE room_participants SET enabled=false WHERE id=$1', [coordinator.id]);
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, approve);
  const view = await store.work.plans.get(plan.id);
  expect(view).toMatchObject({state: 'paused', briefing: {reason: 'plan_lead_cannot_start'}});
  expect(view.items[1]!.status).toBe('selected');
  await pool.query('UPDATE room_participants SET enabled=true WHERE id=$1', [coordinator.id]);
  await store.work.plans.control(plan.id, 'resume');
  expect((await claim(l.executionTarget))?.task?.work?.lead).toMatchObject({reason: 'accepted', itemTitle: 'NEI-1 Book the park'});
});

it('refuses an answer to an earlier question', async () => {
  const {room, a, b, l, organiser, checker, lead: coordinator} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park')]});
  await store.work.plans.update(plan.id, {lead: {participantId: coordinator.id, integration: ''}});
  await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, approve);
  await turn((await claim(l.executionTarget))!, lead({ask: {question: 'Pay 80 euros?', options: ['Yes', 'No'], recommendation: 'Yes.'}}));
  const first = (await store.work.plans.get(plan.id)).leadQuestionId!;
  await store.work.plans.answer(plan.id, 'Yes', first);
  await turn((await claim(l.executionTarget))!, lead({ask: {question: 'Pay 200 euros for the stage?', options: ['Yes', 'No'], recommendation: 'No.'}}));
  await expect(store.work.plans.answer(plan.id, 'Yes', first)).rejects.toMatchObject({code: 'work_plan_question_changed'});
});
