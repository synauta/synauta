// SPDX-License-Identifier: AGPL-3.0-only
// P10 The owner decides at milestones: in a room that accepts reviewed work, an item's plan is approved
// without the owner, a reviewer's approval accepts the item and runs its finish, a repeated finding goes
// back to the maker, and the plan pauses at milestones. Every question is a decision card, and the plan
// counts what it asked of the owner.
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, WorkItemCreate, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ASKS, ON_REVIEW, ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Milestones test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

const FEATURES = ['task-handoff', 'execution-timing', 'dispatch', 'owner-briefing', 'work-planning', 'criteria-status'] as const;
async function setup(language = 'en', authorization = ON_REVIEW) {
  const room = await store.createRoom({title: 'Neighbourhood', mode: 'collaborative', limits: {}, briefingLanguage: language, authorization});
  const a = await store.createModel({name: 'Organiser', providerRef: 'mock', model: 'a'}), b = await store.createModel({name: 'Checker', providerRef: 'mock', model: 'b'});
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
const ready: TurnResultInput = {type: 'ready_for_review', summary: 'Done.', checks: '', outputs: [], briefing} as never;
const approve: TurnResultInput = {type: 'verdict', verdict: 'approve', summary: 'Fine.', findings: [], outputs: [], criteria: [{criterion: 1, status: 'met', reason: 'Seen.'}], briefing} as never;
const work = async (id: string) => (await store.work.get(id)).item;

it('runs a plan at milestones: plans approved, approved reviews accepted with their finish, and nothing asked of the owner', async () => {
  const {room, a, b, organiser, checker} = await setup();
  const plan = await store.work.plans.create(room.id, {title: 'Clean-up day', items: [
    spec(organiser.id, checker.id, 'Book the park', {planFirst: true, finishInstruction: 'Integrate the result into the non-production destination.'}), spec(organiser.id, checker.id, 'Recruit volunteers')]});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await turn((await claim(a.executionTarget))!, {type: 'plan', plan: 'Call the city on Monday.', briefing} as never);
  // The plan was approved without the owner: the maker works on it at once.
  let w = (await claim(a.executionTarget))!;
  expect(w.task?.work?.stage).toBe('make');
  await turn(w, ready);
  await turn((await claim(b.executionTarget))!, approve);
  // Accepted on the review: the finish runs, then the next item starts.
  w = (await claim(a.executionTarget))!;
  expect(w.task?.work?.stage).toBe('finish');
  await turn(w, {type: 'ready_for_review', summary: 'Posted.', checks: '', outputs: [], briefing} as never);
  const view = await store.work.plans.get(plan.id);
  expect(view.items.map(i => i.status)).toEqual(['accepted', 'queued']);
  const first = await work(view.items[0]!.workItemId!);
  expect(first.criteria[0]).toMatchObject({status: 'met', by: 'reviewer'});
  expect(view.measures.decisions).toBe(0);
  const said = (await pool.query<{body: string}>('SELECT body FROM messages WHERE room_id=$1 ORDER BY seq', [room.id])).rows.map(m => m.body).join('\n');
  expect(said).toContain('its plan is approved without the owner');
  expect(said).toContain("accepted on the reviewer's approval");
});

it('sends a repeated finding back to the maker in a room that lets work go on', async () => {
  const {room, a, b, organiser, checker} = await setup('en', {level: 'balanced', rows: {}});
  const plan = await store.work.plans.create(room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park')]});
  await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  const changes = (repeated: boolean): TurnResultInput => ({type: 'verdict', verdict: 'changes_requested', summary: 'Not yet.', findings: [{severity: 'medium', description: 'No date.', repeated}], outputs: [], criteria: [{criterion: 1, status: 'not_met', reason: 'No date.'}], briefing} as never);
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, changes(false));
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, changes(true));
  const w = (await claim(a.executionTarget))!;
  expect(w.task?.work).toMatchObject({stage: 'make', round: 3});
});

it('pauses at a milestone with a decision card, counts it, and goes on when the owner continues', async () => {
  const {room, a, b, organiser, checker} = await setup();
  const plan = await store.work.plans.create(room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park'), spec(organiser.id, checker.id, 'Recruit volunteers')]});
  await store.work.plans.updateItem(plan.id, plan.items[0]!.id, {milestone: 'Read the booking confirmation.'});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, approve);
  let view = await store.work.plans.get(plan.id);
  expect(view.state).toBe('paused');
  expect(view.items.map(i => i.status)).toEqual(['accepted', 'selected']);
  expect(view.decision).toMatchObject({question: 'Milestone reached. Try this: Read the booking confirmation.', options: [{action: 'resume'}, {action: 'stop'}]});
  expect(view.briefing?.reason).toBe('plan_milestone');
  expect(view.measures.decisions).toBe(1);
  view = await store.work.plans.control(plan.id, 'resume');
  expect(view.items.map(i => i.status)).toEqual(['accepted', 'queued']);
  expect(view.decision).toBeNull();
  expect(view.measures.decisions).toBe(1);
});

it('asks the owner at every step when the room says so, with a decision card in the room\'s language', async () => {
  const {room, a, b, organiser, checker} = await setup('zh', ASKS);
  const plan = await store.work.plans.create(room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Book the park', {finishInstruction: 'Integrate the result into the non-production destination.'})]});
  await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, approve);
  const view = await store.work.plans.get(plan.id);
  const item = await work(view.items[0]!.workItemId!);
  expect(item.state).toBe('ready_for_you');
  expect(item.decision).toMatchObject({question: '验收"Book the park"吗？', options: [{action: 'accept', leadsTo: '制作者执行收尾：Integrate the result into the non-production destination.'}, {action: 'send_back'}, {action: 'stop'}], recommendation: '可以验收：评审认为每条验收标准都已达到。'});
  expect(view.measures.decisions).toBe(1);
  // Loosening the table does not take back what already waits for the owner.
  await store.updateRoom(room.id, {authorization: ON_REVIEW});
  expect((await work(view.items[0]!.workItemId!)).state).toBe('ready_for_you');
});

it('keeps a milestone a planner proposes, and accepts a reviewed work item outside a plan as well', async () => {
  const {room, a, b, organiser, checker} = await setup();
  const plan = await store.work.plans.create(room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing, items: [{key: 'park', title: 'Book the park', brief: 'Call the city.', acceptance: [], maker: 'organiser', reviewers: ['checker'], milestone: 'Read the booking.'}]} as never);
  expect((await store.work.plans.get(plan.id)).items[0]!.milestone).toBe('Read the booking.');
  const solo = await store.work.create(room.id, spec(organiser.id, checker.id, 'Thank the volunteers'));
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, approve);
  expect((await work(solo.id)).state).toBe('accepted');
});

it('tells the maker its finish was not the owner\'s acceptance, and leaves unchecked criteria to the owner', async () => {
  const {room, a, b, organiser, checker} = await setup();
  const plan = await store.work.plans.create(room.id, {title: 'Clean-up day', items: [
    spec(organiser.id, checker.id, 'Book the park', {finishInstruction: 'Integrate the result into the non-production destination.'}), spec(organiser.id, checker.id, 'Recruit volunteers')]});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, approve);
  const w = (await claim(a.executionTarget))!;
  expect(w.task?.work).toMatchObject({stage: 'finish'});
  expect(w.task?.work?.carry).toContain('not the owner');
  expect(w.task?.work?.carry).toContain('"blocked"');
  await turn(w, {type: 'ready_for_review', summary: 'Posted.', checks: '', outputs: [], briefing} as never);
  // The next item: approved with a criterion not checked goes to the owner.
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, {...(approve as object), criteria: [{criterion: 1, status: 'not_checked', reason: 'No list yet.'}]} as never);
  const view = await store.work.plans.get(plan.id);
  expect((await work(view.items[1]!.workItemId!)).state).toBe('ready_for_you');
});

it('shows a second milestone reached while paused once the owner continues, and continuing waives nothing', async () => {
  const {room, a, b, organiser, checker} = await setup();
  const plan = await store.work.plans.create(room.id, {title: 'Clean-up day', items: [
    spec(organiser.id, checker.id, 'Book the park'), spec(organiser.id, checker.id, 'Print posters'), spec(organiser.id, checker.id, 'Recruit volunteers'), spec(organiser.id, checker.id, 'Thank the volunteers')]});
  const [park, posters, volunteers, thanks] = plan.items;
  await store.work.plans.updateItem(plan.id, park!.id, {milestone: 'Read the booking.', independent: true});
  await store.work.plans.updateItem(plan.id, posters!.id, {milestone: 'Look at the posters.', independent: true});
  await store.work.plans.updateItem(plan.id, volunteers!.id, {independent: true});
  await store.work.plans.updateItem(plan.id, thanks!.id, {dependsOn: [volunteers!.id], independent: true});
  expect((await store.work.plans.get(plan.id)).items[0]!.edited).toBe(true);
  let view = await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  // All three independent items run at once; the volunteers item is stopped, the two milestones are accepted.
  await store.work.decide(view.items[2]!.workItemId!, 'stop', '');
  // Claim whatever turn is next in the room, until both milestones are reviewed.
  for (let n = 0; n < 8; n++) {
    const w = await claim(a.executionTarget) ?? await claim(b.executionTarget);
    if (!w) break;
    await turn(w, w.task?.work?.stage === 'review' ? approve : ready);
  }
  view = await store.work.plans.get(plan.id);
  expect(view.state).toBe('paused');
  const first = view.decision!.question;
  view = await store.work.plans.control(plan.id, 'resume');
  expect(view.state).toBe('paused');
  expect(view.decision!.question).not.toBe(first);
  expect([first, view.decision!.question].sort()).toEqual(['Milestone reached. Try this: Look at the posters.', 'Milestone reached. Try this: Read the booking.']);
  view = await store.work.plans.control(plan.id, 'resume');
  // The thanks still wait for the stopped volunteers: continuing a milestone does not let them go on without it.
  expect(view.items[3]!.status).toBe('blocked');
  expect(view.items[3]!.waived).toBe(false);
});

it('reaches the milestone of a split item when every part is accepted', async () => {
  const {room, a, b, organiser, checker} = await setup();
  const plan = await store.work.plans.create(room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Organise the day'), spec(organiser.id, checker.id, 'Thank the volunteers')]});
  const [day, thanks] = plan.items;
  await store.work.plans.updateItem(plan.id, day!.id, {milestone: 'Walk the park on the day.'});
  const parts = [];
  for (const [n, t] of ['Book the park', 'Recruit volunteers'].entries()) parts.push((await pool.query<{id: string}>("INSERT INTO work_plan_items(plan_id,position,spec,origin) VALUES ($1,$2,$3,'split') RETURNING id", [plan.id, 3 + n, JSON.stringify(spec(organiser.id, checker.id, t))])).rows[0]!.id);
  await pool.query('UPDATE work_plan_items SET waived=true,replaced_by=$2 WHERE id=$1', [day!.id, JSON.stringify(parts)]);
  await pool.query('UPDATE work_plan_items SET position=10 WHERE id=$1', [thanks!.id]);
  await store.work.plans.start(plan.id, [...parts, thanks!.id]);
  for (let n = 0; n < 2; n++) {
    await turn((await claim(a.executionTarget))!, ready);
    await turn((await claim(b.executionTarget))!, approve);
  }
  const view = await store.work.plans.get(plan.id);
  expect(view.state).toBe('paused');
  expect(view.decision?.question).toBe('Milestone reached. Try this: Walk the park on the day.');
  expect(view.items.find(i => i.id === thanks!.id)!.status).toBe('selected');
});

it('retires milestone revision controls and refuses the earlier resume after a revision request', async () => {
  const {room, a, b, organiser} = await setup();
  const plans = store.work.plans;
  const plan = await plans.create(room.id, {title: 'Clean-up day', goal: 'Clean the park', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing, items: [
    {key: 'park', title: 'Book the park', brief: 'Call the city.', acceptance: ['Booking confirmed'], maker: 'organiser', reviewers: ['checker'], milestone: 'Read the booking.'},
    {key: 'team', title: 'Invite volunteers', brief: 'Prepare invitations.', acceptance: [], maker: 'organiser', reviewers: ['checker']},
  ]} as never);
  const proposal = await plans.get(plan.id);
  await plans.start(plan.id, proposal.items.map(i => i.id));
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, approve);
  const card = (await plans.get(plan.id)).decision!;
  expect(card.options.map(o => o.action)).toEqual(['resume', 'revise', 'stop']);
  const revised = await plans.revise(plan.id, 'Check the date', card.decisionId);
  expect(revised.decision?.decisionId).not.toBe(card.decisionId);
  expect(revised.decision?.options.map(o => o.action)).toEqual(['resume', 'stop']);
  await expect(plans.control(plan.id, 'resume', false, card.decisionId)).rejects.toMatchObject({code: 'decision_closed_or_changed'});
  expect((await claim(a.executionTarget))?.task?.work?.carry).toContain('Check the date');
});
