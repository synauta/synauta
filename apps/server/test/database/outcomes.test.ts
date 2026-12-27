// SPDX-License-Identifier: AGPL-3.0-only
// P2 Acceptance criteria and outcomes: the reviewer gives every acceptance criterion a status
// and reason; each item ends with an outcome shown in the item, the plan and the Inbox; a plan
// completes only when every selected item is completed and the owner accepts it; results point
// to their outputs. The work here is not software: printing flyers and booking a hall.
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, WorkItemCreate, type Feature, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Outcomes test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

const CURRENT: Feature[] = ['task-handoff', 'execution-timing', 'dispatch', 'criteria-status'];
const OLDER: Feature[] = ['task-handoff', 'execution-timing', 'dispatch'];
async function setup(features: {maker?: Feature[]; reviewer?: Feature[]} = {}) {
  const room = await store.createRoom({title: 'Neighbourhood fair', mode: 'collaborative', limits: {}});
  const a = await store.createModel({name: 'Organiser', providerRef: 'mock', model: 'a'}), b = await store.createModel({name: 'Checker', providerRef: 'mock', model: 'b'});
  const maker = await store.addParticipant(room.id, {modelId: a.id, handle: 'organiser', displayName: 'Organiser', position: 0});
  const reviewer = await store.addParticipant(room.id, {modelId: b.id, handle: 'checker', displayName: 'Checker', position: 1});
  await runners.register(a.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: features.maker ?? CURRENT, instances: [{id: a.id, capabilities: chatCapabilities}], repositoryBindings: []});
  await runners.register(b.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: features.reviewer ?? CURRENT, instances: [{id: b.id, capabilities: chatCapabilities}], repositoryBindings: []});
  return {room, a, b, maker, reviewer};
}
const claim = async (target: string) => (await runners.claim(target.slice(7), randomUUID())).work!;
const submit = (w: RemoteWork, result: TurnResultInput, sequence = 1) => runners.event(w.instance.executionTarget.slice(7), EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence, event: {type: 'turn_result', result}}));
const complete = (w: RemoteWork) => runners.complete(w.instance.executionTarget.slice(7), CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic reply'}));
async function turn(w: RemoteWork, result: TurnResultInput) { await submit(w, result); await complete(w); }
const FLYERS = ['200 flyers printed on recycled paper', 'The fair date and place are on every flyer'];
const flyers = (makerId: string, reviewerId: string) => WorkItemCreate.parse({title: 'Print the flyers', brief: 'Print flyers for the neighbourhood fair.', acceptance: FLYERS, makerId, reviewerIds: [reviewerId]});
const hall = (makerId: string, reviewerId: string, limits = {}) => WorkItemCreate.parse({title: 'Book the hall', brief: 'Book the community hall for the fair.', acceptance: ['The hall is booked for the fair day'], makerId, reviewerIds: [reviewerId], limits});
const ready = (outputs: object[] = []): TurnResultInput => ({type: 'ready_for_review', summary: 'Done.', checks: 'Counted the boxes.', outputs} as TurnResultInput);
const verdict = (v: 'approve' | 'changes_requested', criteria?: object[], findings: object[] = []): TurnResultInput => ({type: 'verdict', verdict: v, summary: 'Checked.', findings, outputs: [], ...criteria ? {criteria} : {}} as TurnResultInput);
const outcomeOf = async (id: string) => (await store.work.get(id)).item;

it('a non-software plan: criteria in the verdict, outcomes in the item, the plan and the Inbox, and completion only on the owner\'s acceptance', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Neighbourhood fair', goal: 'A fair in May.', items: [flyers(maker.id, reviewer.id), hall(maker.id, reviewer.id)]});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id), undefined, true);
  let view = await store.work.plans.get(plan.id);
  const flyerId = view.items[0]!.workItemId!;
  // Before any verdict, the criteria are not checked; the item is working, so it has no outcome yet.
  expect(await outcomeOf(flyerId)).toMatchObject({outcome: null, criteria: [{criterion: FLYERS[0], status: 'not_checked', by: 'synauta'}, {criterion: FLYERS[1], status: 'not_checked', by: 'synauta'}]});
  const make = await claim(a.executionTarget);
  expect(make.task?.work?.acceptance).toEqual(FLYERS);
  await turn(make, ready([{kind: 'file', path: '/workspace/flyer.pdf', label: 'Flyer'}, {kind: 'link', url: 'https://example.com/print-order'}]));

  const review = await claim(b.executionTarget);
  expect(review.task?.work).toMatchObject({stage: 'review', acceptance: FLYERS});
  // A verdict must give every criterion a status and reason; an approval cannot leave one unmet.
  await expect(submit(review, verdict('approve'))).rejects.toMatchObject({code: 'criteria_invalid'});
  await expect(submit(review, verdict('approve', [{criterion: 1, status: 'met', reason: 'Counted 200.'}]))).rejects.toMatchObject({code: 'criteria_invalid'});
  await expect(submit(review, verdict('approve', [{criterion: 1, status: 'met', reason: 'Counted 200.'}, {criterion: 3, status: 'met', reason: 'x'}]))).rejects.toMatchObject({code: 'criteria_invalid'});
  await expect(submit(review, verdict('approve', [{criterion: 1, status: 'met', reason: 'Counted 200.'}, {criterion: 2, status: 'not_met', reason: 'The date is missing.'}]))).rejects.toMatchObject({code: 'criteria_invalid'});
  await turn(review, verdict('changes_requested', [{criterion: 1, status: 'met', reason: 'Counted 200 on recycled paper.'}, {criterion: 2, status: 'not_met', reason: 'The date is missing on the back.'}],
    [{severity: 'high', location: 'flyer back', description: 'Add the date.'}]));
  expect((await outcomeOf(flyerId)).criteria.map(c => [c.status, c.by])).toEqual([['met', 'reviewer'], ['not_met', 'reviewer']]);
  // The maker learns which criteria are not met.
  const again = await claim(a.executionTarget);
  expect(again.task?.work?.carry).toContain('Criteria not met yet:\n2. Not met: The date is missing on the back.');
  await turn(again, ready([{kind: 'file', path: '/workspace/flyer-v2.pdf', label: 'Flyer'}]));
  await turn(await claim(b.executionTarget), verdict('approve', [{criterion: 1, status: 'met', reason: 'Counted 200.'}, {criterion: 2, status: 'met', reason: 'Date and place on both sides.'}]));

  // Ready for the owner: needs you, in the item, the plan and the Inbox.
  const flyer = await outcomeOf(flyerId);
  expect(flyer).toMatchObject({state: 'ready_for_you', outcome: 'needs_you'});
  expect(flyer.criteria.every(c => c.status === 'met' && c.by === 'reviewer')).toBe(true);
  // The result points to its outputs, of any kind, newest first.
  expect(flyer.outputs).toEqual([{kind: 'file', path: '/workspace/flyer-v2.pdf', label: 'Flyer'}]);
  expect((await store.work.list()).find(i => i.id === flyerId)?.outcome).toBe('needs_you');
  view = await store.work.plans.get(plan.id);
  expect(view.items.map(i => i.outcome)).toEqual(['needs_you', null]);
  expect(view.outcome).toBe('needs_you');
  await store.work.decide(flyerId, 'accept', '');
  expect(await outcomeOf(flyerId)).toMatchObject({state: 'accepted', outcome: 'completed'});

  // The hall: the maker is blocked.
  view = await store.work.plans.get(plan.id);
  const hallId = view.items[1]!.workItemId!;
  await turn(await claim(a.executionTarget), {type: 'blocked', reason: 'The hall office is closed until Monday.', needed: 'A phone number for the caretaker.'});
  expect(await outcomeOf(hallId)).toMatchObject({state: 'waiting_for_you', outcome: 'blocked'});
  view = await store.work.plans.get(plan.id);
  expect(view.items.map(i => i.outcome)).toEqual(['completed', 'blocked']);
  expect(view.outcome).toBe('blocked');
  expect((await store.work.list()).find(i => i.id === hallId)?.outcome).toBe('blocked');
  await store.work.decide(hallId, 'answer', 'Call the caretaker at the number on the notice board.');
  expect((await outcomeOf(hallId)).outcome).toBeNull();
  await turn(await claim(a.executionTarget), ready([{kind: 'attachment', attachmentId: randomUUID()}]));
  // A criterion the reviewer could not check is allowed in an approval.
  await turn(await claim(b.executionTarget), verdict('approve', [{criterion: 1, status: 'not_checked', reason: 'The booking confirmation was not shared.'}]));
  expect(await outcomeOf(hallId)).toMatchObject({outcome: 'needs_you', criteria: [{status: 'not_checked', by: 'reviewer'}]});
  // Accepting records the owner's judgement on the unchecked criterion.
  await store.work.decide(hallId, 'accept', '');
  const accepted = await outcomeOf(hallId);
  expect(accepted).toMatchObject({outcome: 'completed', criteria: [{status: 'met', by: 'owner'}]});
  expect(accepted.criteria[0]!.reason).toContain('Accepted by the owner. Before that: not checked. The booking confirmation was not shared.');

  // Every selected item is completed: the plan waits for the owner's acceptance, in the Inbox.
  view = await store.work.plans.get(plan.id);
  expect(view).toMatchObject({state: 'done', waitingFor: 'acceptance', outcome: 'needs_you'});
  expect(view.briefing).toMatchObject({reason: 'plan_status', decision: 'Accept the plan to complete it, or select more items first.'});
  expect((await store.work.plans.waiting()).map(p => p.id)).toEqual([plan.id]);
  view = await store.work.plans.control(plan.id, 'accept');
  expect(view).toMatchObject({state: 'completed', outcome: 'completed', waitingFor: null});
  expect(await store.work.plans.waiting()).toEqual([]);
  await expect(store.work.plans.control(plan.id, 'accept')).rejects.toMatchObject({code: 'work_plan_not_complete'});
});

it('ends unmet at a limit and when stopped, and a plan with unmet items cannot be accepted', async () => {
  const {room, a, maker, reviewer} = await setup();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Neighbourhood fair', items: [hall(maker.id, reviewer.id, {turns: 1}), flyers(maker.id, reviewer.id)]});
  // A plan that is still running cannot be accepted.
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await expect(store.work.plans.control(plan.id, 'accept')).rejects.toMatchObject({code: 'work_plan_not_complete'});
  let view = await store.work.plans.get(plan.id);
  const hallId = view.items[0]!.workItemId!;
  // The hall uses its one turn; the review cannot start: the limit is reached, with the criteria unmet.
  await turn(await claim(a.executionTarget), ready());
  expect(await outcomeOf(hallId)).toMatchObject({state: 'waiting_for_you', pending: {kind: 'limit'}, outcome: 'ended_unmet'});
  expect((await store.work.plans.get(plan.id)).items[0]!.outcome).toBe('ended_unmet');
  await store.work.decide(hallId, 'stop', '');
  expect(await outcomeOf(hallId)).toMatchObject({state: 'stopped', outcome: 'ended_unmet'});
  // The flyers wait for the hall in order: blocked, and the plan pauses for the owner.
  view = await store.work.plans.get(plan.id);
  expect(view).toMatchObject({state: 'paused', outcome: 'needs_you'});
  expect(view.items.map(i => i.outcome)).toEqual(['ended_unmet', 'blocked']);
  view = await store.work.plans.control(plan.id, 'resume');
  const flyerId = view.items[1]!.workItemId!;
  await store.work.decide(flyerId, 'stop', 'Printing is too expensive this year.');
  expect((await outcomeOf(flyerId)).outcome).toBe('ended_unmet');
  // Every selected item has ended, not all completed: the plan ended unmet and cannot be accepted.
  view = await store.work.plans.get(plan.id);
  expect(view).toMatchObject({state: 'done', outcome: 'ended_unmet', waitingFor: null});
  expect(view.briefing?.problems).toContain('Ended unmet: NF-1 "Book the hall", NF-2 "Print the flyers". The plan cannot complete with them.');
  await expect(store.work.plans.control(plan.id, 'accept')).rejects.toMatchObject({code: 'work_plan_not_complete'});
});

it('keeps older connectors working: criteria count as not checked, and earlier results reach them without criteria or newer output kinds', async () => {
  const {room, a, b, maker, reviewer} = await setup({reviewer: OLDER});
  const item = await store.work.create(room.id, flyers(maker.id, reviewer.id));
  await turn(await claim(a.executionTarget), ready([{kind: 'file', path: '/workspace/flyer.pdf'}, {kind: 'branch', repository: 'example/fair', branch: 'flyers'}, {kind: 'link', url: 'https://example.com/flyer'}]));
  const review = await claim(b.executionTarget);
  expect(review.task?.work?.previous[0]?.result).toMatchObject({type: 'ready_for_review', outputs: [{kind: 'link', url: 'https://example.com/flyer'}]});
  // A verdict from an older connector has no criteria; any it sends cannot have been negotiated and is not stored.
  await turn(review, verdict('approve', [{criterion: 1, status: 'met', reason: 'x'}]));
  const view = await outcomeOf(item.id);
  expect(view).toMatchObject({outcome: 'needs_you'});
  expect(view.criteria.map(c => [c.status, c.by, c.reason])).toEqual([['not_checked', 'synauta', 'The reviewer\'s connector does not report criteria.'], ['not_checked', 'synauta', 'The reviewer\'s connector does not report criteria.']]);
  const detail = await store.work.get(item.id);
  expect(detail.turns.find(t => t.stage === 'review')?.result).not.toHaveProperty('criteria');
  await store.work.decide(item.id, 'accept', '');
  expect(await outcomeOf(item.id)).toMatchObject({outcome: 'completed', criteria: [{status: 'met', by: 'owner'}, {status: 'met', by: 'owner'}]});
});

it('reopens a done or completed plan when an item is selected, and needs a fresh acceptance', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Neighbourhood fair', items: [hall(maker.id, reviewer.id), flyers(maker.id, reviewer.id)]});
  const done = async (title: string) => {
    await turn(await claim(a.executionTarget), ready());
    await turn(await claim(b.executionTarget), verdict('approve', title === 'hall' ? [{criterion: 1, status: 'met', reason: 'Booked.'}] : [{criterion: 1, status: 'met', reason: 'Yes.'}, {criterion: 2, status: 'met', reason: 'Yes.'}]));
  };
  // Only the hall is selected; it completes and the owner accepts the plan.
  await store.work.plans.start(plan.id, [plan.items[0]!.id], undefined, true);
  await done('hall');
  await store.work.decide((await store.work.plans.get(plan.id)).items[0]!.workItemId!, 'accept', '');
  let view = await store.work.plans.control(plan.id, 'accept');
  expect(view).toMatchObject({state: 'completed', outcome: 'completed'});
  // A replayed start with nothing new keeps it completed.
  view = await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  expect(view).toMatchObject({state: 'completed', outcome: 'completed'});
  // Selecting the flyers reopens it: the item starts, and the plan is no longer completed.
  view = await store.work.plans.updateItem(plan.id, plan.items[1]!.id, {selected: true});
  expect(view).toMatchObject({state: 'running', outcome: null, waitingFor: null});
  expect(view.items[1]!.workItemId).toEqual(expect.any(String));
  await expect(store.work.plans.control(plan.id, 'accept')).rejects.toMatchObject({code: 'work_plan_not_complete'});
  await done('flyers');
  await store.work.decide(view.items[1]!.workItemId!, 'accept', '');
  expect(await store.work.plans.get(plan.id)).toMatchObject({state: 'done', waitingFor: 'acceptance', outcome: 'needs_you'});
  expect(await store.work.plans.control(plan.id, 'accept')).toMatchObject({state: 'completed'});

  // A done plan reopens the same way.
  const other = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Second fair', items: [hall(maker.id, reviewer.id), flyers(maker.id, reviewer.id)]});
  await store.work.plans.start(other.id, [other.items[0]!.id]);
  await store.work.decide((await store.work.plans.get(other.id)).items[0]!.workItemId!, 'stop', '');
  expect(await store.work.plans.get(other.id)).toMatchObject({state: 'done', outcome: 'ended_unmet'});
  // It runs again; the flyers wait for the stopped hall in order, so the plan pauses for the owner instead of staying done.
  expect(await store.work.plans.updateItem(other.id, other.items[1]!.id, {selected: true})).toMatchObject({state: 'paused', waitingFor: 'paused', outcome: 'needs_you'});
});

it('counts every assigned reviewer: a criterion one found met and the other did not check is not met yet, and outputs come from both', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const review = WorkItemCreate.parse({title: 'Check the permit', brief: 'Check the street permit for the fair.', acceptance: ['The permit covers the fair day'], playbook: 'review', reviewerIds: [maker.id, reviewer.id]});
  let item = await store.work.create(room.id, review);
  await turn(await claim(a.executionTarget), {...verdict('approve', [{criterion: 1, status: 'met', reason: 'Dates match.'}]), outputs: [{kind: 'file', path: '/workspace/first.pdf'}]} as TurnResultInput);
  // The second reviewer has not given a verdict: the criterion is not met yet.
  let view = await outcomeOf(item.id);
  expect(view.criteria[0]).toMatchObject({status: 'not_checked', reason: '@organiser: met. Dates match. @checker: no verdict yet.'});
  await turn(await claim(b.executionTarget), {type: 'blocked', reason: 'The permit office site is down.', needed: 'A copy of the permit.'});
  view = await outcomeOf(item.id);
  expect(view).toMatchObject({outcome: 'blocked', criteria: [{status: 'not_checked'}]});
  // The first reviewer's output stays, though the last result was a blocker.
  expect(view.outputs).toEqual([{kind: 'file', path: '/workspace/first.pdf'}]);
  // Accepting now records the owner's judgement.
  await store.work.decide(item.id, 'accept', '');
  view = await outcomeOf(item.id);
  expect(view).toMatchObject({outcome: 'completed', criteria: [{status: 'met', by: 'owner'}]});
  expect(view.outputs).toEqual([{kind: 'file', path: '/workspace/first.pdf'}]);

  // Both reviewers' outputs are listed when both give a verdict.
  item = await store.work.create(room.id, review);
  await turn(await claim(a.executionTarget), {...verdict('approve', [{criterion: 1, status: 'met', reason: 'Dates match.'}]), outputs: [{kind: 'file', path: '/workspace/first.pdf'}]} as TurnResultInput);
  await turn(await claim(b.executionTarget), {...verdict('approve', [{criterion: 1, status: 'met', reason: 'Stamp present.'}]), outputs: [{kind: 'file', path: '/workspace/second.pdf'}]} as TurnResultInput);
  view = await outcomeOf(item.id);
  expect(view.criteria[0]).toMatchObject({status: 'met', by: 'reviewer'});
  expect(view.outputs).toEqual(expect.arrayContaining([{kind: 'file', path: '/workspace/first.pdf'}, {kind: 'file', path: '/workspace/second.pdf'}]));
  expect(view.outputs).toHaveLength(2);
});

it('marks a review-only item\'s criteria not checked again when the owner sends it back', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const review = WorkItemCreate.parse({title: 'Check the permit', brief: 'Check the street permit for the fair.', acceptance: ['The permit covers the fair day'], playbook: 'review', reviewerIds: [maker.id, reviewer.id]});
  const item = await store.work.create(room.id, review);
  await turn(await claim(a.executionTarget), verdict('approve', [{criterion: 1, status: 'met', reason: 'Dates match.'}]));
  await turn(await claim(b.executionTarget), verdict('approve', [{criterion: 1, status: 'met', reason: 'Stamp present.'}]));
  expect((await outcomeOf(item.id)).criteria[0]).toMatchObject({status: 'met', by: 'reviewer'});
  // The permit dates changed: the owner sends it back, and the first reviewer is blocked before any new verdict.
  await store.work.decide(item.id, 'send_back', 'The permit dates changed.');
  await turn(await claim(a.executionTarget), {type: 'blocked', reason: 'The new permit is not uploaded.', needed: 'The new permit.'});
  let view = await outcomeOf(item.id);
  expect(view.criteria[0]).toMatchObject({status: 'not_checked', by: 'synauta'});
  expect(view.criteria[0]!.reason).toContain('since the owner sent the work back');
  // Accepting as is records the owner's judgement over an unchecked criterion.
  await store.work.decide(item.id, 'accept', '');
  view = await outcomeOf(item.id);
  expect(view.criteria[0]).toMatchObject({status: 'met', by: 'owner'});
  expect(view.criteria[0]!.reason).toContain('Before that: not checked');
});

it('marks criteria not checked again once the maker hands in changed work', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const item = await store.work.create(room.id, hall(maker.id, reviewer.id));
  await turn(await claim(a.executionTarget), ready());
  await turn(await claim(b.executionTarget), verdict('changes_requested', [{criterion: 1, status: 'met', reason: 'Booked for the morning.'}], [{severity: 'low', description: 'Book the afternoon too.'}]));
  await turn(await claim(a.executionTarget), ready());
  expect((await outcomeOf(item.id)).criteria[0]).toMatchObject({status: 'not_checked', by: 'synauta', reason: 'Not checked again since the maker\'s latest changes. The last verdict: met. Booked for the morning.'});
});
