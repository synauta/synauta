// SPDX-License-Identifier: AGPL-3.0-only
// P1 From a goal to work items: a planner proposes a plan's items, the owner revises and
// starts them, dependencies decide what may start, and a maker can split its item.
// The goal here is not software: a neighbourhood clean-up day.
import {legacyPlan} from './legacy-plan.js';
import {page, review} from './goal-fixture.js';
import {asAssistant} from '../../src/assistant.js';
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it, onTestFinished } from 'vitest';
import pg from 'pg';
import { PLAN_QUESTIONS, TurnResult, CompletePost, EventPost, WorkItemCreate, type Feature, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { AdvisorStore } from '../../src/advisor-store.js';
import { RunnerStore } from '../../src/runner-store.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Planning test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

const PLANNING: Feature[] = ['task-handoff', 'execution-timing', 'dispatch', 'owner-briefing', 'work-planning'];
const OLDER: Feature[] = ['task-handoff', 'execution-timing', 'dispatch', 'owner-briefing'];
async function setup(features: {organiser?: Feature[]; checker?: Feature[]} = {}) {
  const room = await store.createRoom({title: 'Neighbourhood', mode: 'collaborative', limits: {}, briefingLanguage: 'en'});
  const a = await store.createModel({name: 'Organiser', providerRef: 'mock', model: 'a'}), b = await store.createModel({name: 'Checker', providerRef: 'mock', model: 'b'});
  const organiser = await store.addParticipant(room.id, {modelId: a.id, handle: 'organiser', displayName: 'Organiser', position: 0});
  const checker = await store.addParticipant(room.id, {modelId: b.id, handle: 'checker', displayName: 'Checker', position: 1});
  await runners.register(a.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: features.organiser ?? PLANNING, instances: [{id: a.id, capabilities: chatCapabilities}], repositoryBindings: []});
  await runners.register(b.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: features.checker ?? PLANNING, instances: [{id: b.id, capabilities: chatCapabilities}], repositoryBindings: []});
  return {room, a, b, organiser, checker};
}
const claim = async (target: string) => (await runners.claim(target.slice(7), randomUUID())).work;
const submit = (w: RemoteWork, result: TurnResultInput, sequence = 1) => runners.event(w.instance.executionTarget.slice(7), EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence, event: {type: 'turn_result', result}}));
const complete = (w: RemoteWork) => runners.complete(w.instance.executionTarget.slice(7), CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic reply'}));
async function turn(w: RemoteWork, result: TurnResultInput) { await submit(w, result); await complete(w); }
const briefing = (done: string) => ({done, problems: 'The weather forecast is not confirmed.', decision: 'Select the items to run, or ask for a revision.', next: 'The selected items start in order.'});
const item = (key: string, title: string, extra: object = {}) => ({key, title, brief: `${title} for the clean-up day in the park.`, acceptance: [`${title} confirmed in writing`], maker: 'organiser', reviewers: ['@checker'], ...extra});
const PROPOSAL: TurnResultInput = {type: 'proposal', summary: 'Four steps.', briefing: briefing('Four items cover the park, volunteers, tools and waste.'), items: [
  item('park', 'Book the park', {planFirst: true}),
  item('volunteers', 'Recruit volunteers', {dependsOn: ['park']}),
  item('tools', 'Borrow tools', {independent: true}),
  item('waste', 'Arrange waste collection', {dependsOn: ['park'], finishInstruction: 'Post the pickup time in the room.'}),
] as never};
const spec = (makerId: string, reviewerId: string, title: string) => WorkItemCreate.parse({title, brief: `${title} for the clean-up day.`, makerId, reviewerIds: [reviewerId]});
async function toReady(maker: string, reviewer: string) {
  await turn((await claim(maker))!, {type: 'ready_for_review', summary: 'Done.', checks: '', outputs: []});
  await turn((await claim(reviewer))!, {type: 'verdict', verdict: 'approve', summary: 'Fine.', findings: [], outputs: [], briefing: briefing('Approved.')});
}

it('plans a non-software goal: the planner proposes items with every field and a briefing, and the plan waits for the owner', async () => {
  const {room, a, organiser, checker} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring, with the neighbours.', planner: {participantId: organiser.id}});
  expect(plan).toMatchObject({state: 'draft', plannerId: organiser.id, planningItemId: expect.any(String), items: []});
  const w = (await claim(a.executionTarget))!;
  // The planner's turn carries the goal, the participants who can take roles, and what it may return.
  expect(w.task?.work).toMatchObject({stage: 'planning', role: 'planner', allowedResults: ['proposal', 'blocked', 'question'], planning: {goal: 'A clean park by spring, with the neighbours.', room: 40}});
  expect(w.task?.work?.planning?.participants).toEqual([{handle: 'organiser', name: 'Organiser', agent: true, canWork: true}, {handle: 'checker', name: 'Checker', agent: true, canWork: true}]);
  // A proposal the server cannot apply is refused within the turn.
  await expect(submit(w, {...PROPOSAL, items: [item('x', 'Hire a band', {maker: 'nobody'})]} as TurnResultInput)).rejects.toMatchObject({code: 'proposal_invalid'});
  await expect(submit(w, {...PROPOSAL, items: [item('x', 'A', {dependsOn: ['y']}), item('y', 'B', {dependsOn: ['x']})]} as TurnResultInput)).rejects.toMatchObject({code: 'proposal_invalid'});
  await turn(w, PROPOSAL);
  const view = await store.work.plans.get(plan.id);
  expect(view.items.map(i => [i.spec.title, i.status, i.origin])).toEqual([['Book the park', 'proposed', 'planner'], ['Recruit volunteers', 'proposed', 'planner'], ['Borrow tools', 'proposed', 'planner'], ['Arrange waste collection', 'proposed', 'planner']]);
  const [park, volunteers, tools, waste] = view.items;
  expect(park!.spec).toMatchObject({makerId: organiser.id, reviewerIds: [checker.id], planFirst: true, acceptance: ['Book the park confirmed in writing']});
  expect(volunteers!.dependsOn).toEqual([park!.id]);
  expect(tools!.independent).toBe(true);
  expect(waste!.spec.finishInstruction).toBe('Post the pickup time in the room.');
  // The proposal opens with the planner's briefing, and the plan is in the Inbox.
  expect(view.briefing).toMatchObject({source: 'agent', participantId: organiser.id, done: 'Four items cover the park, volunteers, tools and waste.'});
  expect((await store.work.plans.waiting()).map(p => p.id)).toEqual([plan.id]);
  expect((await store.work.get(view.planningItemId!)).item).toMatchObject({playbook: 'plan', state: 'waiting_for_you', pending: {kind: 'review_proposal'}});
  expect(view.totals.turns).toBe(1);
});

it('records Start all as the owner decision on the planning proposal discussion', async () => {
  const {room, a, organiser, checker} = await setup({checker: [...PLANNING, 'advisor']});
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, PROPOSAL);
  const proposal = await store.work.plans.get(plan.id);
  const advice = new AdvisorStore(store);
  const target = {kind: 'item' as const, id: proposal.planningItemId!};
  const {decisionId} = await advice.request(room.id, {op: 'read', target});
  await advice.request(room.id, {op: 'select', target, decisionId: decisionId!, participantId: checker.id});
  await advice.request(room.id, {op: 'ask', target, decisionId: decisionId!, participantId: checker.id, question: 'Start every item?'});

  expect(proposal.planningWait).toBe(target.id);
  const card = (await store.work.get(target.id)).item.decision!;
  expect(card.decisionId).toBe(decisionId);
  expect(card.options.map(o => o.action)).toEqual(['start_all', 'start_selected', 'accept', 'send_back', 'stop']);
  const start = () => store.work.plans.start(plan.id, proposal.items.map(i => i.id), decisionId!);
  const started = await start();
  await expect(start()).rejects.toMatchObject({code: 'decision_closed_or_changed'});
  expect(started.waitingFor).not.toBe('proposal');
  const history = await advice.request(room.id, {op: 'history', offset: 0});
  const thread = history.conversations.find(t => t.decisionId === decisionId);
  expect(thread?.events.map(e => e.type)).toEqual(['selection', 'owner', 'decision']);
  expect(thread?.events.at(-1)).toMatchObject({ownerDecision: true, participantId: null, text: 'accept'});
});

it('revises the proposal with the owner\'s note and keeps the items the owner changed', async () => {
  const {room, a, organiser} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, PROPOSAL);
  let view = await store.work.plans.get(plan.id);
  // The owner edits one item and selects another; the other two are the planner's.
  await store.work.plans.updateItem(plan.id, view.items[0]!.id, {spec: {...view.items[0]!.spec, title: 'Book the park for 12 April'}});
  await store.work.plans.updateItem(plan.id, view.items[2]!.id, {selected: true});
  await store.work.plans.revise(plan.id, 'Add a thank-you event for the volunteers.');
  const w = (await claim(a.executionTarget))!;
  expect(w.task?.work?.round).toBe(2);
  expect(w.task?.work?.carry).toContain('Add a thank-you event');
  expect(w.task?.work?.planning?.items.filter(i => i.kept).map(i => i.title)).toEqual(['NEI-1 Book the park for 12 April', 'NEI-3 Borrow tools']);
  const kept = w.task!.work!.planning!.items.find(i => i.title.includes('Book'))!.id;
  await turn(w, {type: 'proposal', summary: '', briefing: briefing('Added a thank-you event.'), items: [item('thanks', 'Thank-you picnic', {dependsOn: [kept]})]} as never);
  view = await store.work.plans.get(plan.id);
  expect(view.items.map(i => i.spec.title)).toEqual(['Book the park for 12 April', 'Borrow tools', 'Thank-you picnic']);
  expect(view.items[2]!.dependsOn).toEqual([kept]);
  expect(view.briefing?.done).toBe('Added a thank-you event.');
  // After the owner ends planning, a revision starts a new planning item.
  await store.work.decide(view.planningItemId!, 'accept', '');
  expect((await store.work.plans.waiting()).map(p => p.id)).toEqual([]);
  const again = await store.work.plans.revise(plan.id, 'One more look, please.');
  expect(again.planningItemId).not.toBe(view.planningItemId);
});

it('refuses a planner whose connector cannot plan', async () => {
  const {room, organiser, checker} = await setup({organiser: OLDER});
  const planner = {participantId: organiser.id, reviewerId: checker.id};
  await expect(store.work.plans.create(room.id, {title: 'Clean-up day', goal: 'A clean park.', planner})).rejects.toMatchObject({code: 'work_connector_update_required'});
  await expect(store.work.plans.create(room.id, {title: 'Clean-up day', planner})).rejects.toThrow();
});

it('starts items when their dependencies are accepted, and a stopped item holds only its dependants', async () => {
  const {room, a, b, organiser, checker} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: ['Book the park', 'Recruit volunteers', 'Borrow tools', 'Print posters'].map(t => spec(organiser.id, checker.id, t))});
  const [park, volunteers, tools, posters] = plan.items;
  // Volunteers depend on the park; tools and posters can run independently of the order.
  await store.work.plans.updateItem(plan.id, volunteers!.id, {dependsOn: [park!.id]});
  await store.work.plans.updateItem(plan.id, tools!.id, {independent: true});
  await store.work.plans.updateItem(plan.id, posters!.id, {independent: true, dependsOn: [volunteers!.id]});
  await expect(store.work.plans.updateItem(plan.id, park!.id, {dependsOn: [posters!.id]})).rejects.toMatchObject({code: 'work_plan_dependency_cycle'});
  let view = await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  // The park and the independent tools start at once; volunteers and posters wait.
  expect(view.items.map(i => i.status)).toEqual(['queued', 'selected', 'queued', 'selected']);
  // The park is stopped: volunteers and posters are blocked, the tools go on and the plan keeps running.
  await store.work.decide(view.items[0]!.workItemId!, 'stop', 'The park is closed that day.');
  view = await store.work.plans.get(plan.id);
  expect(view.state).toBe('running');
  expect(view.items.map(i => i.status)).toEqual(['stopped', 'blocked', 'queued', 'blocked']);
  expect(view.items[3]!.blockedBy).toBe('NEI-2 "Recruit volunteers" is blocked');
  expect(view.briefing).toMatchObject({reason: 'plan_status'});
  expect(view.briefing!.problems).toContain('NEI-2 "Recruit volunteers", NEI-4 "Print posters"');
  // The Inbox shows the plan, since items wait for the owner's decision.
  expect((await store.work.plans.waiting()).map(p => p.id)).toEqual([plan.id]);
  // When the tools are accepted nothing else can run: the plan pauses for the owner.
  await toReady(a.executionTarget, b.executionTarget);
  view = await store.work.decide(view.items[2]!.workItemId!, 'accept', '').then(() => store.work.plans.get(plan.id));
  expect(view).toMatchObject({state: 'paused', briefing: {reason: 'plan_blocked'}});
  // Resume: the blocked items go on without the park.
  view = await store.work.plans.control(plan.id, 'resume');
  expect(view.items.map(i => i.status)).toEqual(['stopped', 'queued', 'accepted', 'selected']);
  expect(view.totals.turns).toBe(4);
});

it('does not let a replayed start bypass a pause, and refuses a 41st item', async () => {
  const {room, organiser, checker} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: ['Book the park', 'Recruit volunteers'].map(t => spec(organiser.id, checker.id, t))});
  await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  await store.work.plans.control(plan.id, 'pause');
  const view = await store.work.plans.start(plan.id, [plan.items[1]!.id]);
  expect(view).toMatchObject({state: 'paused'});
  expect(view.items[1]!.status).toBe('selected');
  const full = await legacyPlan(store.work.plans, room.id, {title: 'Big', items: Array.from({length: 40}, (_, n) => spec(organiser.id, checker.id, `Task ${n + 1}`))});
  await expect(store.work.plans.addItem(full.id, spec(organiser.id, checker.id, 'One more'))).rejects.toMatchObject({code: 'work_plan_full'});
});

it('lets a maker split its plan item, and the owner approves the split at the gate', async () => {
  const {room, a, b, organiser, checker} = await setup({checker: OLDER});
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: ['Organise the day', 'Thank the volunteers'].map(t => spec(organiser.id, checker.id, t))});
  await store.work.plans.updateItem(plan.id, plan.items[1]!.id, {dependsOn: [plan.items[0]!.id]});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  const w = (await claim(a.executionTarget))!;
  // The owner follows a plan item by its number and step, in the turn's title and in the item.
  expect(w.task?.title).toBe('NEI-1 · make 1 · Organise the day');
  expect((await store.work.get((await store.work.plans.get(plan.id)).items[0]!.workItemId!)).item.planPosition).toBe(1);
  // A maker of a plan item may split it.
  expect(w.task?.work?.allowedResults).toEqual(['ready_for_review', 'blocked', 'question', 'split']);
  const split: TurnResultInput = {type: 'split', reason: 'Too much for one person.', briefing: briefing('Split into the park and the volunteers.'),
    items: [item('park', 'Book the park'), item('volunteers', 'Recruit volunteers', {dependsOn: ['park']})] as never};
  await turn(w, split);
  const original = (await store.work.plans.get(plan.id)).items[0]!.workItemId!;
  expect((await store.work.get(original)).item).toMatchObject({state: 'waiting_for_you', pending: {kind: 'approve_split'}, briefing: {done: 'Split into the park and the volunteers.'}});
  await store.work.decide(original, 'accept', '');
  const view = await store.work.plans.get(plan.id);
  expect(view.items.map(i => [i.spec.title, i.status, i.origin])).toEqual([['Organise the day', 'stopped', 'owner'], ['Book the park', 'queued', 'split'], ['Recruit volunteers', 'selected', 'split'], ['Thank the volunteers', 'selected', 'owner']]);
  expect(view.state).toBe('running');
  expect(view.items[0]!.waived).toBe(true);
  // Items that depended on the original wait for all of its parts.
  expect(view.items[3]!.dependsOn.sort()).toEqual([view.items[1]!.id, view.items[2]!.id].sort());
  expect((await store.work.get(original)).events.some(e => e.type === 'split')).toBe(true);
  // A reviewer on an older connector never receives the split result.
  void b;
});

it('sends a split back to the maker with a note', async () => {
  const {room, a, organiser, checker} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Organise the day')]});
  await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  await turn((await claim(a.executionTarget))!, {type: 'split', reason: 'Large.', briefing: briefing('Split.'), items: [item('a', 'Part A'), item('b', 'Part B')]} as never);
  const id = (await store.work.plans.get(plan.id)).items[0]!.workItemId!;
  await store.work.decide(id, 'send_back', 'Keep it as one item.');
  const w = (await claim(a.executionTarget))!;
  expect(w.task?.work).toMatchObject({stage: 'make', carry: expect.stringContaining('Keep it as one item.')});
  expect((await store.work.plans.get(plan.id)).items).toHaveLength(1);
});

it('does not offer a split outside a plan, or to a connector that cannot split', async () => {
  const {room, a, organiser, checker} = await setup({organiser: OLDER});
  const solo = await store.work.create(room.id, spec(organiser.id, checker.id, 'Organise the day'));
  const w = (await claim(a.executionTarget))!;
  expect(w.task?.work?.allowedResults).toEqual(['ready_for_review', 'blocked', 'question']);
  expect(w.task?.work?.planning).toBeUndefined();
  await expect(submit(w, {type: 'split', reason: 'Large.', briefing: briefing('Split.'), items: [item('a', 'Part A'), item('b', 'Part B')]} as never)).rejects.toMatchObject({code: 'result_not_allowed_for_stage'});
  void solo;
});

// Review round 1 regressions.

it('never reports a plan done while selected items wait for each other in a circle', async () => {
  const {room, organiser, checker} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: ['Book the park', 'Recruit volunteers'].map(t => spec(organiser.id, checker.id, t))});
  const [park, volunteers] = plan.items;
  // The park depends on the volunteers, but in the default order the volunteers wait for the park.
  await store.work.plans.updateItem(plan.id, park!.id, {dependsOn: [volunteers!.id]});
  await expect(store.work.plans.start(plan.id, [park!.id, volunteers!.id])).rejects.toMatchObject({code: 'work_plan_dependency_cycle'});
  // Selecting them one at a time is refused at the second as well.
  await store.work.plans.updateItem(plan.id, park!.id, {selected: true});
  await expect(store.work.plans.updateItem(plan.id, volunteers!.id, {selected: true})).rejects.toMatchObject({code: 'work_plan_dependency_cycle'});
  const view = await store.work.plans.get(plan.id);
  expect(view.state).not.toBe('done');
  expect(view.items.map(i => i.status)).toEqual(['blocked', 'proposed']);
});

it('pauses instead of finishing when items are left waiting in a circle', async () => {
  const {room, organiser, checker} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: ['Book the park', 'Recruit volunteers'].map(t => spec(organiser.id, checker.id, t))});
  const [park, volunteers] = plan.items;
  await store.work.plans.updateItem(plan.id, park!.id, {dependsOn: [volunteers!.id]});
  // Written straight to the database, as an older server could have left it.
  await pool.query('UPDATE work_plan_items SET selected=true WHERE plan_id=$1', [plan.id]);
  await pool.query("UPDATE work_plans SET state='paused' WHERE id=$1", [plan.id]);
  const resumed = await store.work.plans.control(plan.id, 'resume');
  expect(resumed).toMatchObject({state: 'paused', briefing: {reason: 'plan_blocked'}});
  expect(resumed.briefing!.done).toContain('in a circle');
  expect(resumed.items.map(i => i.blockedBy)).toEqual(['it waits in a circle of dependencies and order', 'it waits in a circle of dependencies and order']);
});

it('keeps a kept item\'s prerequisite through a revision: replaced by the same key, or kept', async () => {
  const {room, a, organiser} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, PROPOSAL);
  let view = await store.work.plans.get(plan.id);
  const [park, volunteers, tools] = view.items;
  // The owner makes the volunteers independent, still after the park, and edits the tools (kept).
  await store.work.plans.updateItem(plan.id, volunteers!.id, {independent: true});
  await store.work.plans.updateItem(plan.id, tools!.id, {dependsOn: [view.items[3]!.id]});
  await store.work.plans.revise(plan.id, 'Book the park for 12 April.');
  const w = (await claim(a.executionTarget))!;
  expect(w.task?.work?.planning?.items.find(i => i.id === park!.id)).toMatchObject({key: 'park', kept: false});
  // The new park replaces the old one by key; the waste item is not proposed again, so it stays for the tools.
  await turn(w, {type: 'proposal', summary: '', briefing: briefing('The park is booked for 12 April.'), items: [item('park', 'Book the park for 12 April')]} as never);
  view = await store.work.plans.get(plan.id);
  // The new park takes the old one's place in the order.
  expect(view.items.map(i => i.spec.title)).toEqual(['Book the park for 12 April', 'Recruit volunteers', 'Borrow tools', 'Arrange waste collection']);
  const newPark = view.items[0]!;
  expect(view.items[1]!.dependsOn).toEqual([newPark.id]);
  expect(view.items[3]!.dependsOn).toEqual([newPark.id]);
  // Starting the volunteers alone does not run them before the new park.
  view = await store.work.plans.start(plan.id, [view.items[1]!.id]);
  expect(view.items[1]!.status).toBe('blocked');
  expect(view.items[1]!.blockedBy).toBe('NEI-5 "Book the park for 12 April" is not selected');
});

it('runs a revised item and an edited item that depends on it in the default order', async () => {
  const {room, a, organiser} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, PROPOSAL);
  let view = await store.work.plans.get(plan.id);
  // The owner edits the volunteers (kept, default order, after the park); the planner revises only the park.
  await store.work.plans.updateItem(plan.id, view.items[1]!.id, {spec: {...view.items[1]!.spec, title: 'Recruit 20 volunteers'}});
  await store.work.plans.revise(plan.id, 'Book the park for 12 April.');
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('Rebooked.'), items: [item('park', 'Book the park for 12 April')]} as never);
  view = await store.work.plans.get(plan.id);
  const park = view.items.find(i => i.spec.title === 'Book the park for 12 April')!, volunteers = view.items.find(i => i.spec.title === 'Recruit 20 volunteers')!;
  view = await store.work.plans.start(plan.id, [park.id, volunteers.id]);
  expect(view.items.find(i => i.id === park.id)!.status).toBe('queued');
  expect(view.items.find(i => i.id === volunteers.id)!.status).toBe('selected');
});

it('holds the next default item until every part of a mixed split is accepted', async () => {
  const {room, a, b, organiser, checker} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: ['Organise the day', 'Thank the volunteers'].map(t => spec(organiser.id, checker.id, t))});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await turn((await claim(a.executionTarget))!, {type: 'split', reason: 'Two jobs.', briefing: briefing('Split.'),
    items: [item('park', 'Book the park'), item('tools', 'Borrow tools', {independent: true})]} as never);
  await store.work.decide((await store.work.plans.get(plan.id)).items[0]!.workItemId!, 'accept', '');
  let view = await store.work.plans.get(plan.id);
  expect(view.items.map(i => i.status)).toEqual(['stopped', 'queued', 'queued', 'selected']);
  for (let n = 0; n < 2; n++) await turn((await claim(a.executionTarget))!, {type: 'ready_for_review', summary: 'Done.', checks: '', outputs: []});
  await turn((await claim(b.executionTarget))!, {type: 'verdict', verdict: 'approve', summary: 'Fine.', findings: [], outputs: [], briefing: briefing('Approved.')});
  // Only the default part is accepted: the thank-you still waits for the independent part.
  view = await store.work.plans.get(plan.id);
  const park = view.items.find(i => i.spec.title === 'Book the park')!;
  await store.work.decide(park.workItemId!, 'accept', '');
  expect((await store.work.plans.get(plan.id)).items[3]!.status).toBe('selected');
});

it('refuses a split whose dependency was removed while it waited, and keeps it waiting', async () => {
  const {room, a, organiser, checker} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: ['Organise the day', 'Get a permit'].map(t => spec(organiser.id, checker.id, t))});
  const permit = plan.items[1]!.id;
  await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  await turn((await claim(a.executionTarget))!, {type: 'split', reason: 'Two jobs.', briefing: briefing('Split.'),
    items: [item('park', 'Book the park', {dependsOn: [permit]}), item('volunteers', 'Recruit volunteers')]} as never);
  const id = (await store.work.plans.get(plan.id)).items[0]!.workItemId!;
  await store.work.plans.removeItem(plan.id, permit);
  await expect(store.work.decide(id, 'accept', '')).rejects.toMatchObject({code: 'split_out_of_date'});
  expect((await store.work.get(id)).item).toMatchObject({state: 'waiting_for_you', pending: {kind: 'approve_split'}});
  expect((await store.work.plans.get(plan.id)).items).toHaveLength(1);
});

it('keeps one item at a time across selections made while one runs', async () => {
  const {room, organiser, checker} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: ['Book the park', 'Recruit volunteers'].map(t => spec(organiser.id, checker.id, t))});
  await store.work.plans.start(plan.id, [plan.items[1]!.id]);
  const view = await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  expect(view.items.map(i => i.status)).toEqual(['selected', 'queued']);
});

it('holds the next item until every part of a split is accepted, and refuses a split that does not fit', async () => {
  const {room, a, b, organiser, checker} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: ['Organise the day', 'Thank the volunteers'].map(t => spec(organiser.id, checker.id, t))});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await turn((await claim(a.executionTarget))!, {type: 'split', reason: 'Two separate jobs.', briefing: briefing('Split.'),
    items: [item('park', 'Book the park', {independent: true}), item('volunteers', 'Recruit volunteers', {independent: true})]} as never);
  const id = (await store.work.plans.get(plan.id)).items[0]!.workItemId!;
  // The split waits for the owner: the plan is in the Inbox for it.
  expect((await store.work.plans.waiting()).map(p => [p.id, p.waitingFor])).toEqual([[plan.id, 'split']]);
  await store.work.decide(id, 'accept', '');
  let view = await store.work.plans.get(plan.id);
  expect(view.items.map(i => i.status)).toEqual(['stopped', 'queued', 'queued', 'selected']);
  expect(view.items[0]!.replacedBy).toEqual([view.items[1]!.id, view.items[2]!.id]);
  expect(await store.work.plans.waiting()).toEqual([]);
  // The room runs one turn at a time: both parts are made, then both are reviewed.
  for (let n = 0; n < 2; n++) await turn((await claim(a.executionTarget))!, {type: 'ready_for_review', summary: 'Done.', checks: '', outputs: []});
  for (let n = 0; n < 2; n++) await turn((await claim(b.executionTarget))!, {type: 'verdict', verdict: 'approve', summary: 'Fine.', findings: [], outputs: [], briefing: briefing('Approved.')});
  // One part accepted: the thank-you still waits for the other.
  await store.work.decide(view.items[1]!.workItemId!, 'accept', '');
  view = await store.work.plans.get(plan.id);
  expect(view.items[3]!.status).toBe('selected');
  await store.work.decide(view.items[2]!.workItemId!, 'accept', '');
  expect((await store.work.plans.get(plan.id)).items[3]!.status).toBe('queued');

  // A 39-item plan has room for one more item, not the two parts of a split.
  const other = await setup();
  const full = await legacyPlan(store.work.plans, other.room.id, {title: 'Big', items: Array.from({length: 39}, (_, n) => spec(other.organiser.id, other.checker.id, `Task ${n + 1}`))});
  await store.work.plans.start(full.id, [full.items[0]!.id]);
  const w = (await claim(other.a.executionTarget))!;
  expect(w.task?.work?.planning?.room).toBe(1);
  await expect(submit(w, {type: 'split', reason: 'Big.', briefing: briefing('Split.'), items: [item('x', 'Part X'), item('y', 'Part Y')]} as never)).rejects.toMatchObject({code: 'proposal_invalid'});
});

// Second-model review of the fixes.

it('keeps the order when a revision replaces a chain of items by key', async () => {
  const {room, a, organiser} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('Three steps.'),
    items: [item('permit', 'Get a permit'), item('park', 'Book the park', {dependsOn: ['permit']}), item('volunteers', 'Recruit volunteers', {dependsOn: ['park']})]} as never);
  let view = await store.work.plans.get(plan.id);
  await store.work.plans.updateItem(plan.id, view.items[2]!.id, {spec: {...view.items[2]!.spec, title: 'Recruit 20 volunteers'}});
  await store.work.plans.revise(plan.id, 'New dates.');
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('New dates.'),
    items: [item('permit', 'Get a permit for April'), item('park', 'Book the park for April', {dependsOn: ['permit']})]} as never);
  view = await store.work.plans.get(plan.id);
  expect(view.items.map(i => i.spec.title)).toEqual(['Get a permit for April', 'Book the park for April', 'Recruit 20 volunteers']);
  view = await store.work.plans.start(plan.id, view.items.map(i => i.id));
  expect(view.items.map(i => i.status)).toEqual(['queued', 'selected', 'selected']);
});

it('refuses a split whose maker lost its connection while it waited', async () => {
  const {room, a, organiser, checker} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: [spec(organiser.id, checker.id, 'Organise the day')]});
  await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  await turn((await claim(a.executionTarget))!, {type: 'split', reason: 'Two jobs.', briefing: briefing('Split.'), items: [item('a', 'Part A'), item('b', 'Part B')]} as never);
  const id = (await store.work.plans.get(plan.id)).items[0]!.workItemId!;
  await pool.query("UPDATE runners SET status='revoked' WHERE id=$1", [a.executionTarget.slice(7)]);
  await expect(store.work.decide(id, 'accept', '')).rejects.toMatchObject({code: 'split_out_of_date'});
  expect((await store.work.get(id)).item).toMatchObject({state: 'waiting_for_you', pending: {kind: 'approve_split'}});
});

it('places a chain of new items before the item that needs them', async () => {
  const {room, a, organiser} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('Two steps.'), items: [item('day', 'Hold the day'), item('tools', 'Borrow tools')]} as never);
  let view = await store.work.plans.get(plan.id);
  await store.work.plans.updateItem(plan.id, view.items[1]!.id, {spec: {...view.items[1]!.spec, title: 'Borrow 20 rakes'}});
  await store.work.plans.revise(plan.id, 'Add what the day needs first.');
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('Permit, park, then the day.'),
    items: [item('permit', 'Get a permit'), item('park', 'Book the park', {dependsOn: ['permit']}), item('day', 'Hold the day on 12 April', {dependsOn: ['park']})]} as never);
  view = await store.work.plans.get(plan.id);
  expect(view.items.map(i => i.spec.title)).toEqual(['Get a permit', 'Book the park', 'Hold the day on 12 April', 'Borrow 20 rakes']);
  view = await store.work.plans.start(plan.id, view.items.map(i => i.id));
  expect(view.items.map(i => i.status)).toEqual(['queued', 'selected', 'selected', 'selected']);
});

it('leaves out an item whose prerequisite is left out of a proposal', async () => {
  const {room, a, b, organiser} = await setup();
  // A third agent reviews the park, so only the permit loses a role.
  const h = await store.createModel({name: 'Helper', providerRef: 'mock', model: 'h'});
  await store.addParticipant(room.id, {modelId: h.id, handle: 'helper', displayName: 'Helper', position: 2});
  await runners.register(h.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: PLANNING, instances: [{id: h.id, capabilities: chatCapabilities}], repositoryBindings: []});
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  const w = (await claim(a.executionTarget))!;
  await submit(w, {type: 'proposal', summary: '', briefing: briefing('Two steps.'),
    items: [item('permit', 'Get a permit', {reviewers: ['@organiser'], maker: 'checker'}), item('park', 'Book the park', {dependsOn: ['permit'], reviewers: ['@helper']})]} as never);
  // The checker's connection is revoked before the turn completes: the permit is left out, and so is the park.
  await pool.query("UPDATE runners SET status='revoked' WHERE id=$1", [b.executionTarget.slice(7)]);
  await complete(w);
  const view = await store.work.plans.get(plan.id);
  expect(view.items).toEqual([]);
});

it('keeps the planner\'s order for new items when nothing earlier waits for them', async () => {
  const {room, a, organiser} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('Three steps.'),
    items: [item('permit', 'Get a permit'), item('posters', 'Print posters'), item('park', 'Book the park', {dependsOn: ['permit']})]} as never);
  expect((await store.work.plans.get(plan.id)).items.map(i => i.spec.title)).toEqual(['Get a permit', 'Print posters', 'Book the park']);
});

it('keeps the prerequisites of an old item that stays because its replacement was left out', async () => {
  const {room, a, b, organiser} = await setup();
  const h = await store.createModel({name: 'Helper', providerRef: 'mock', model: 'h'});
  await store.addParticipant(room.id, {modelId: h.id, handle: 'helper', displayName: 'Helper', position: 2});
  await runners.register(h.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: PLANNING, instances: [{id: h.id, capabilities: chatCapabilities}], repositoryBindings: []});
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('Three steps.'),
    items: [item('permit', 'Get a permit', {reviewers: ['@helper']}), item('park', 'Book the park', {dependsOn: ['permit'], reviewers: ['@helper']}), item('day', 'Hold the day', {dependsOn: ['park'], reviewers: ['@helper']})]} as never);
  let view = await store.work.plans.get(plan.id);
  await store.work.plans.updateItem(plan.id, view.items[2]!.id, {spec: {...view.items[2]!.spec, title: 'Hold the day on 12 April'}});
  await store.work.plans.revise(plan.id, 'Rebook the park.');
  const w = (await claim(a.executionTarget))!;
  // The new park needs a survey whose maker loses its connection: both are left out, and the old park stays with its permit.
  await submit(w, {type: 'proposal', summary: '', briefing: briefing('Survey, then the park.'),
    items: [item('survey', 'Survey the park', {maker: 'checker', reviewers: ['@helper']}), item('park', 'Book the park after the survey', {dependsOn: ['survey'], reviewers: ['@helper']})]} as never);
  await pool.query("UPDATE runners SET status='revoked' WHERE id=$1", [b.executionTarget.slice(7)]);
  await complete(w);
  view = await store.work.plans.get(plan.id);
  expect(view.items.map(i => i.spec.title)).toEqual(['Get a permit', 'Book the park', 'Hold the day on 12 April']);
  expect(view.items[1]!.dependsOn).toEqual([view.items[0]!.id]);
});

async function withHelper(room: {id: string}) {
  const h = await store.createModel({name: 'Helper', providerRef: 'mock', model: 'h'});
  const helper = await store.addParticipant(room.id, {modelId: h.id, handle: 'helper', displayName: 'Helper', position: 2});
  await runners.register(h.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: PLANNING, instances: [{id: h.id, capabilities: chatCapabilities}], repositoryBindings: []});
  return helper;
}
const titles = async (planId: string) => (await store.work.plans.get(planId)).items.map(i => i.spec.title);

it('orders a new chain by its dependencies whatever order the planner gives, and keeps the planner\'s order otherwise', async () => {
  const {room, a, organiser} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('Steps.'), items: [
    item('day', 'Hold the day', {dependsOn: ['park', 'posters']}), item('park', 'Book the park', {dependsOn: ['permit']}), item('permit', 'Get a permit'), item('posters', 'Print posters'),
  ]} as never);
  expect(await titles(plan.id)).toEqual(['Get a permit', 'Book the park', 'Print posters', 'Hold the day']);
  const view = await store.work.plans.get(plan.id);
  await expect(store.work.plans.start(plan.id, view.items.map(i => i.id))).resolves.toBeTruthy();
});

it('points an old item that stays at the replacement of its prerequisite', async () => {
  const {room, a, b, organiser} = await setup();
  await withHelper(room);
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('Three steps.'),
    items: [item('permit', 'Get a permit', {reviewers: ['@helper']}), item('park', 'Book the park', {dependsOn: ['permit'], reviewers: ['@helper']}), item('day', 'Hold the day', {dependsOn: ['park'], reviewers: ['@helper']})]} as never);
  let view = await store.work.plans.get(plan.id);
  await store.work.plans.updateItem(plan.id, view.items[2]!.id, {spec: {...view.items[2]!.spec, title: 'Hold the day on 12 April'}});
  await store.work.plans.revise(plan.id, 'Get the permit by March.');
  const w = (await claim(a.executionTarget))!;
  // The new permit is added; the new park needs a survey whose maker loses its connection, so the old park stays.
  await submit(w, {type: 'proposal', summary: '', briefing: briefing('Permit by March, survey, then the park.'), items: [
    item('permit', 'Get a permit by March', {reviewers: ['@helper']}), item('survey', 'Survey the park', {maker: 'checker', reviewers: ['@helper']}),
    item('park', 'Book the park after the survey', {dependsOn: ['survey', 'permit'], reviewers: ['@helper']})]} as never);
  await pool.query("UPDATE runners SET status='revoked' WHERE id=$1", [b.executionTarget.slice(7)]);
  await complete(w);
  view = await store.work.plans.get(plan.id);
  expect(view.items.map(i => i.spec.title)).toEqual(['Get a permit by March', 'Book the park', 'Hold the day on 12 April']);
  expect(view.items[1]!.dependsOn).toEqual([view.items[0]!.id]);
});

it('leaves a revision out rather than make a circle when a replacement is left out', async () => {
  const {room, a, b, organiser} = await setup();
  await withHelper(room);
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('Four steps.'), items: [
    item('permit', 'Get a permit', {reviewers: ['@helper']}), item('park', 'Book the park', {dependsOn: ['permit'], reviewers: ['@helper']}),
    item('stage', 'Hire a stage', {dependsOn: ['park'], reviewers: ['@helper']}), item('day', 'Hold the day', {dependsOn: ['stage'], reviewers: ['@helper']})]} as never);
  let view = await store.work.plans.get(plan.id);
  const [, , stage, day] = view.items;
  await store.work.plans.updateItem(plan.id, day!.id, {spec: {...day!.spec, title: 'Hold the day on 12 April'}});
  await store.work.plans.revise(plan.id, 'The permit needs the stage booked.');
  const w = (await claim(a.executionTarget))!;
  // The new permit waits for the old stage, whose replacement is left out: keeping the old stage would close a circle.
  await submit(w, {type: 'proposal', summary: '', briefing: briefing('Stage first.'), items: [
    item('permit', 'Get a permit for the stage', {dependsOn: [stage!.id], reviewers: ['@helper']}), item('stage', 'Hire a bigger stage', {maker: 'checker', reviewers: ['@helper']})]} as never);
  await pool.query("UPDATE runners SET status='revoked' WHERE id=$1", [b.executionTarget.slice(7)]);
  await complete(w);
  expect(await titles(plan.id)).toEqual(['Get a permit', 'Book the park', 'Hire a stage', 'Hold the day on 12 April']);
  view = await store.work.plans.get(plan.id);
  await expect(store.work.plans.start(plan.id, view.items.map(i => i.id))).resolves.toBeTruthy();
});

it('keeps a revised plan within 40 items when old items stay', async () => {
  const {room, a, b, organiser} = await setup();
  const helper = await withHelper(room);
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('Three steps.'),
    items: [item('permit', 'Get a permit', {reviewers: ['@helper']}), item('park', 'Book the park', {dependsOn: ['permit'], reviewers: ['@helper']}), item('day', 'Hold the day', {dependsOn: ['park'], reviewers: ['@helper']})]} as never);
  const view = await store.work.plans.get(plan.id);
  await store.work.plans.updateItem(plan.id, view.items[2]!.id, {spec: {...view.items[2]!.spec, title: 'Hold the day on 12 April'}});
  for (let n = 0; n < 37; n++) await pool.query("INSERT INTO work_plan_items(plan_id,position,spec,origin) VALUES ($1,$2,$3,'owner')", [plan.id, 10 + n, JSON.stringify(spec(organiser.id, helper.id, `Task ${n + 1}`))]);
  await store.work.plans.revise(plan.id, 'Survey first.');
  const w = (await claim(a.executionTarget))!;
  // The new park's maker loses its connection: the old park stays with its permit, and the posters no longer fit.
  await submit(w, {type: 'proposal', summary: '', briefing: briefing('The park, and posters.'), items: [
    item('park', 'Book the park after the survey', {maker: 'checker', reviewers: ['@helper']}), item('posters', 'Print posters', {reviewers: ['@helper']})]} as never);
  await pool.query("UPDATE runners SET status='revoked' WHERE id=$1", [b.executionTarget.slice(7)]);
  await complete(w);
  const after = await titles(plan.id);
  expect(after).toHaveLength(40);
  expect(after.slice(0, 3)).toEqual(['Get a permit', 'Book the park', 'Hold the day on 12 April']);
  expect(after).not.toContain('Print posters');
});

it('leaves out the items that need a proposed item left out because the plan is full', async () => {
  const {room, a, organiser, checker} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  for (let n = 0; n < 38; n++) await pool.query("INSERT INTO work_plan_items(plan_id,position,spec,origin) VALUES ($1,$2,$3,'owner')", [plan.id, n + 1, JSON.stringify(spec(organiser.id, checker.id, `Task ${n + 1}`))]);
  const w = (await claim(a.executionTarget))!;
  await submit(w, {type: 'proposal', summary: '', briefing: briefing('Design, then print.'), items: [item('print', 'Print posters', {dependsOn: ['design']}), item('design', 'Design posters')]} as never);
  // The owner adds an item while the turn ends: only one proposed item fits, and the print needs the design.
  await pool.query("INSERT INTO work_plan_items(plan_id,position,spec,origin) VALUES ($1,99,$2,'owner')", [plan.id, JSON.stringify(spec(organiser.id, checker.id, 'Task 39'))]);
  await complete(w);
  const after = await titles(plan.id);
  expect(after).toHaveLength(39);
  expect(after).not.toContain('Print posters');
});

it('orders old prerequisites too when a new item pulls an old one forward', async () => {
  const {room, a, organiser} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('Three steps.'),
    items: [item('day', 'Hold the day'), item('permit', 'Get a permit'), item('park', 'Book the park', {dependsOn: ['permit']})]} as never);
  let view = await store.work.plans.get(plan.id);
  const [, permit, park] = view.items;
  await store.work.plans.updateItem(plan.id, permit!.id, {spec: {...permit!.spec, title: 'Get a permit by March'}});
  await store.work.plans.updateItem(plan.id, park!.id, {spec: {...park!.spec, title: 'Book the park for 12 April'}});
  await store.work.plans.revise(plan.id, 'The day needs the park.');
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('The day after the park.'), items: [item('day', 'Hold the day on 12 April', {dependsOn: [park!.id]})]} as never);
  expect(await titles(plan.id)).toEqual(['Get a permit by March', 'Book the park for 12 April', 'Hold the day on 12 April']);
  view = await store.work.plans.get(plan.id);
  await expect(store.work.plans.start(plan.id, view.items.map(i => i.id))).resolves.toBeTruthy();
});

it('refuses a revised item that waits for the item it replaces', async () => {
  const {room, a, organiser} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('One step.'), items: [item('park', 'Book the park')]} as never);
  const old = (await store.work.plans.get(plan.id)).items[0]!.id;
  await store.work.plans.revise(plan.id, 'Rebook.');
  const w = (await claim(a.executionTarget))!;
  await expect(submit(w, {type: 'proposal', summary: '', briefing: briefing('Rebook.'), items: [item('park', 'Book the park again', {dependsOn: [old]})]} as never)).rejects.toThrow('proposal_invalid');
});

it('leaves out a proposed item whose prerequisite was deleted before the turn ended', async () => {
  const {room, a, organiser, checker} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  const permit = (await pool.query<{id: string}>("INSERT INTO work_plan_items(plan_id,position,spec,origin) VALUES ($1,1,$2,'owner') RETURNING id", [plan.id, JSON.stringify(spec(organiser.id, checker.id, 'Get a permit'))])).rows[0]!.id;
  const w = (await claim(a.executionTarget))!;
  await submit(w, {type: 'proposal', summary: '', briefing: briefing('The park after the permit.'), items: [item('park', 'Book the park', {dependsOn: [permit]}), item('posters', 'Print posters')]} as never);
  await pool.query('DELETE FROM work_plan_items WHERE id=$1', [permit]);
  await complete(w);
  expect(await titles(plan.id)).toEqual(['Print posters']);
});

it('keeps the order of old items when a revised item waits for a later one', async () => {
  const {room, a, organiser} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('Three steps.'), items: [item('posters', 'Print posters'), item('park', 'Book the park'), item('tools', 'Borrow tools')]} as never);
  const [, park, tools] = (await store.work.plans.get(plan.id)).items;
  await pool.query('UPDATE work_plan_items SET selected=true WHERE id=ANY($1::uuid[])', [[park!.id, tools!.id]]);
  await store.work.plans.revise(plan.id, 'Posters show the tools.');
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('Posters last.'), items: [item('posters', 'Print posters with the tools', {dependsOn: [tools!.id]})]} as never);
  expect(await titles(plan.id)).toEqual(['Book the park', 'Borrow tools', 'Print posters with the tools']);
});

it('places a revised item that waits for a split item after all its parts', async () => {
  const {room, a, organiser, checker} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('Two steps.'), items: [item('posters', 'Print posters'), item('day', 'Organise the day')]} as never);
  const [, day] = (await store.work.plans.get(plan.id)).items;
  const parts = [];
  for (const [n, t] of ['Book the park', 'Recruit volunteers'].entries()) parts.push((await pool.query<{id: string}>("INSERT INTO work_plan_items(plan_id,position,spec,origin) VALUES ($1,$2,$3,'split') RETURNING id", [plan.id, 3 + n, JSON.stringify(spec(organiser.id, checker.id, t))])).rows[0]!.id);
  await pool.query('UPDATE work_plan_items SET selected=true,waived=true,replaced_by=$2 WHERE id=$1', [day!.id, JSON.stringify(parts)]);
  await pool.query('UPDATE work_plan_items SET selected=true WHERE id=ANY($1::uuid[])', [parts]);
  await store.work.plans.revise(plan.id, 'Posters after the day is organised.');
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('Posters last.'), items: [item('posters', 'Print posters for the day', {dependsOn: [day!.id]})]} as never);
  expect(await titles(plan.id)).toEqual(['Organise the day', 'Book the park', 'Recruit volunteers', 'Print posters for the day']);
  const view = await store.work.plans.get(plan.id);
  await expect(store.work.plans.start(plan.id, [view.items[3]!.id])).resolves.toBeTruthy();
});

it('leaves out a revised item that would wait for itself after its prerequisite was deselected', async () => {
  const {room, a, organiser} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('One step.'), items: [item('park', 'Book the park')]} as never);
  const park = (await store.work.plans.get(plan.id)).items[0]!;
  await pool.query('UPDATE work_plan_items SET selected=true WHERE id=$1', [park.id]);
  await store.work.plans.revise(plan.id, 'Rebook after the first booking.');
  const w = (await claim(a.executionTarget))!;
  await submit(w, {type: 'proposal', summary: '', briefing: briefing('Rebook.'), items: [item('park', 'Book the park again', {dependsOn: [park.id]})]} as never);
  await pool.query('UPDATE work_plan_items SET selected=false WHERE id=$1', [park.id]);
  await complete(w);
  expect(await titles(plan.id)).not.toContain('Book the park again');
});

it('brings an old item\'s prerequisites along when a revised item needs it', async () => {
  const {room, a, organiser} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('Three steps.'), items: [item('posters', 'Print posters'), item('volunteers', 'Recruit volunteers'), item('park', 'Book the park')]} as never);
  const [, volunteers, park] = (await store.work.plans.get(plan.id)).items;
  await store.work.plans.updateItem(plan.id, park!.id, {spec: {...park!.spec, title: 'Book the park for 12 April'}});
  await store.work.plans.updateItem(plan.id, volunteers!.id, {independent: true, dependsOn: [park!.id]});
  await store.work.plans.revise(plan.id, 'Posters name the volunteers.');
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('Posters last.'), items: [item('posters', 'Print posters with the volunteers', {dependsOn: [volunteers!.id]})]} as never);
  expect(await titles(plan.id)).toEqual(['Book the park for 12 April', 'Recruit volunteers', 'Print posters with the volunteers']);
  const view = await store.work.plans.get(plan.id);
  await expect(store.work.plans.start(plan.id, view.items.map(i => i.id))).resolves.toBeTruthy();
});

it('places a revised item that waits for one part of a split after the whole split', async () => {
  const {room, a, organiser, checker} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('Two steps.'), items: [item('posters', 'Print posters'), item('day', 'Organise the day')]} as never);
  const [, day] = (await store.work.plans.get(plan.id)).items;
  const parts = [];
  for (const [n, t] of ['Book the park', 'Recruit volunteers'].entries()) parts.push((await pool.query<{id: string}>("INSERT INTO work_plan_items(plan_id,position,spec,origin) VALUES ($1,$2,$3,'split') RETURNING id", [plan.id, 3 + n, JSON.stringify(spec(organiser.id, checker.id, t))])).rows[0]!.id);
  await pool.query('UPDATE work_plan_items SET selected=true,waived=true,replaced_by=$2 WHERE id=$1', [day!.id, JSON.stringify(parts)]);
  await pool.query('UPDATE work_plan_items SET selected=true WHERE id=ANY($1::uuid[])', [parts]);
  await store.work.plans.revise(plan.id, 'Posters after the park is booked.');
  await turn((await claim(a.executionTarget))!, {type: 'proposal', summary: '', briefing: briefing('Posters after the park.'), items: [item('posters', 'Print posters for the park', {dependsOn: [parts[0]!]})]} as never);
  expect(await titles(plan.id)).toEqual(['Organise the day', 'Book the park', 'Recruit volunteers', 'Print posters for the park']);
  const view = await store.work.plans.get(plan.id);
  await expect(store.work.plans.start(plan.id, [view.items[3]!.id])).resolves.toBeTruthy();
});

it('ends planning when the owner starts proposed items, so the proposal no longer waits in the Inbox', async () => {
  const {room, a, organiser} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', planner: {participantId: organiser.id}});
  await turn((await claim(a.executionTarget))!, PROPOSAL);
  const view = await store.work.plans.get(plan.id);
  await store.work.plans.start(plan.id, [view.items[2]!.id]);
  expect((await store.work.get(view.planningItemId!)).item.state).not.toBe('waiting_for_you');
  expect((await store.work.plans.waiting()).map(p => p.id)).toEqual([]);
  expect((await store.work.plans.get(plan.id)).state).toBe('running');
});

it('runs an item again that was stopped, with other agents, and its dependants wait for it', async () => {
  const {room, organiser, checker} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', items: ['Book the park', 'Recruit volunteers'].map(t => spec(organiser.id, checker.id, t))});
  await store.work.plans.updateItem(plan.id, plan.items[1]!.id, {dependsOn: [plan.items[0]!.id]});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  const first = (await store.work.plans.get(plan.id)).items[0]!.workItemId!;
  await store.work.decide(first, 'stop', '');
  // Only an item that ended can run again.
  await expect(store.work.plans.rerunItem(plan.id, plan.items[1]!.id)).rejects.toMatchObject({code: 'work_plan_item_not_ended'});
  let view = await store.work.plans.rerunItem(plan.id, plan.items[0]!.id, {makerId: checker.id, reviewerIds: [organiser.id]});
  expect(view.items[0]!.spec).toMatchObject({makerId: checker.id, reviewerIds: [organiser.id]});
  expect(view.items[0]).toMatchObject({selected: true, waived: false});
  // Running it again answers the pause its end caused.
  expect(view.state).toBe('running');
  expect(view.items[0]!.workItemId).not.toBe(first);
  expect(view.items[0]!.workItemId).not.toBeNull();
  expect((await store.work.get(view.items[0]!.workItemId!)).item.state).not.toBe('stopped');
  view = await store.work.plans.get(plan.id);
  expect(view.items[1]!.workItemId).toBeNull();
});

async function partialSplit(milestone?: string) {
  const {room, a, b, organiser, checker} = await setup();
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day',
    items: ['Organise the day', 'Send invitations'].map(t => spec(organiser.id, checker.id, t))});
  if (milestone) await store.work.plans.updateItem(plan.id, plan.items[0]!.id, {milestone});
  await store.work.plans.updateItem(plan.id, plan.items[1]!.id, {dependsOn: [plan.items[0]!.id]});
  const started = await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await turn((await claim(a.executionTarget))!, {type: 'split', reason: 'Two jobs.', briefing: briefing('Split.'),
    items: [item('park', 'Book the park'), item('tools', 'Borrow tools')]} as never);
  await store.work.decide(started.items[0]!.workItemId!, 'accept', '');
  const split = await store.work.plans.get(plan.id);
  const view = await store.work.plans.updateItem(plan.id, split.items[2]!.id, {selected: false});
  expect(view.items.map(i => i.status)).toEqual(['stopped', 'queued', 'proposed', 'selected']);
  expect(view.items[0]!.outcome).toBeNull();
  expect(await store.work.plans.waiting()).toEqual([]);
  const accept = async (id: string) => {
    await toReady(a.executionTarget, b.executionTarget);
    await store.work.decide(id, 'accept', '');
    return store.work.plans.get(plan.id);
  };
  return {view, accept, maker: a.executionTarget};
}

it('passes an unselected part and completes automatically after the selected work completes', async () => {
  const {view, accept} = await partialSplit();
  const next = await accept(view.items[1]!.workItemId!);
  expect(next.items[0]!.outcome).toBe('completed');
  expect(next.items[2]).toMatchObject({status: 'proposed', outcome: null, blockedBy: null});
  expect(next.items[3]!.status).toBe('queued');
  const done = await accept(next.items[3]!.workItemId!);
  expect(done).toMatchObject({state: 'completed', waitingFor: null});
  expect(done.briefing?.done).toContain('Not selected: NEI-4 "Borrow tools"');
  expect(done.briefing?.problems).not.toContain('Borrow tools');
  expect(done.outcome).toBe('completed');
});

it('restores a reselected part before starting the following item', async () => {
  const {view, accept} = await partialSplit();
  const restored = await store.work.plans.updateItem(view.id, view.items[2]!.id, {selected: true});
  expect(restored.items.map(i => i.status)).toEqual(['stopped', 'queued', 'selected', 'selected']);
  const second = await accept(view.items[1]!.workItemId!);
  expect(second.items.map(i => i.status)).toEqual(['stopped', 'accepted', 'queued', 'selected']);
  expect(second.items[0]!.outcome).toBeNull();
  expect((await accept(second.items[2]!.workItemId!)).items[3]!.status).toBe('queued');
});

it('holds dependants for a blocked or stopped selected part and reports only that part as unmet', async () => {
  const {view, maker, accept} = await partialSplit();
  await turn((await claim(maker))!, {type: 'blocked', reason: 'Office closed.', needed: 'New date.', briefing: briefing('Waiting.')});
  const blocked = await store.work.plans.get(view.id);
  expect(blocked.items.map(i => i.outcome)).toEqual(['blocked', 'blocked', null, null]);
  expect(blocked.items[3]!.status).toBe('selected');
  await store.work.decide(view.items[1]!.workItemId!, 'stop', '');
  const paused = await store.work.plans.get(view.id);
  expect(paused).toMatchObject({state: 'paused', waitingFor: 'paused'});
  expect(paused.items.map(i => i.outcome)).toEqual(['ended_unmet', 'ended_unmet', null, 'blocked']);
  expect(paused.items[3]!.blockedBy).toContain('Book the park');
  const resumed = await store.work.plans.control(view.id, 'resume');
  const done = await accept(resumed.items[3]!.workItemId!);
  expect(done).toMatchObject({state: 'done', outcome: 'ended_unmet', waitingFor: null});
  expect(done.briefing?.done).toContain('Not selected: NEI-4 "Borrow tools"');
  expect(done.briefing?.problems).toContain('Ended unmet: NEI-3 "Book the park".');
  await expect(store.work.plans.control(view.id, 'accept')).rejects.toMatchObject({code: 'work_plan_not_complete'});
});

it('reaches the original milestone when the selected parts are accepted', async () => {
  const {view, accept} = await partialSplit('Check the date.');
  const paused = await accept(view.items[1]!.workItemId!);
  expect(paused).toMatchObject({state: 'paused', briefing: {reason: 'plan_milestone'}});
  expect(paused.items[3]!.status).toBe('selected');
  expect((await store.work.plans.control(view.id, 'resume')).items[3]!.status).toBe('queued');
});

it.each(['stop', 'accept'] as const)('completes once when the final revision ends with %s and no more work selected', async action => {
  const {room, organiser, a, b} = await setup();
  await pool.query("UPDATE rooms SET contitext_project='example/demo',contitext_connection=gen_random_uuid(),record_milestones=true WHERE id=$1", [room.id]);
  onTestFinished(async () => { await pool.query('UPDATE rooms SET record_milestones=false WHERE id=$1', [room.id]); });
  const handoffs = async () => (await pool.query("SELECT payload FROM contitext_outbox WHERE room_id=$1 AND kind='handoff'", [room.id])).rows;
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park.', planner: {participantId: organiser.id}});
  const propose = async (key: string, title: string) => turn((await claim(a.executionTarget))!, {
    type: 'proposal', summary: title, briefing: briefing(title), items: [item(key, title)],
  } as TurnResultInput);
  await propose('tools', 'Borrow tools');
  const proposal = await store.work.plans.get(plan.id);
  const started = await store.work.plans.start(plan.id, [proposal.items[0]!.id]);
  await toReady(a.executionTarget, b.executionTarget);
  const revision = await store.work.plans.revise(plan.id, 'Consider another activity.');
  await store.work.decide(started.items[0]!.workItemId!, 'accept', '');
  expect((await store.work.plans.get(plan.id)).state).toBe('running');
  await propose('thanks', 'Thank volunteers');
  expect(await store.work.plans.get(plan.id)).toMatchObject({state: 'running', planningWait: revision.planningItemId});
  expect(await handoffs()).toHaveLength(0);
  await store.work.decide(revision.planningItemId!, action, '');
  expect(await store.work.plans.get(plan.id)).toMatchObject({state: 'completed', waitingFor: null, decision: null});
  expect(await handoffs()).toMatchObject([{payload: {target: {kind: 'plan', id: plan.id}}}]);
});

const reviewed: Feature[] = [...PLANNING, 'reviewed-plans', 'criteria-status'];
async function draft(exploring = false) {
  const agents = await setup({organiser: reviewed, checker: reviewed});
  const {organiser, checker, room} = agents;
  const planner = {participantId: organiser.id, reviewerId: checker.id};
  const plan = await store.work.plans.create(room.id, {title: 'Clean-up', goal: 'A park near a bus stop', exploring, planner, limits: {seconds: 7200, costUsd: 5}});
  return {...agents, plan, planner};
}
const proposed = (extra: object = {}, more: object[] = []) => TurnResult.parse({type: 'proposal', items: [item('park', 'Book a park', extra), ...more],
  goalPage: page, briefing: briefing('Find a park.')});

it('rejects self-review, broken goal links, incomplete answers and approval before review', async () => {
  const {room, plan, planner, a, b} = await draft();
  const plans = store.work.plans;
  await expect(plans.create(room.id, {title: 'Park', goal: 'Choose a park', planner: {...planner, reviewerId: planner.participantId}})).rejects.toMatchObject({code: 'work_role_conflict'});
  const maker = (await claim(a.executionTarget))!;
  expect(maker.task?.work?.acceptance).toEqual(PLAN_QUESTIONS);
  for (const ref of [{item: 'missing', criterion: 1}, {item: 'park', criterion: 2}]) {
    await expect(submit(maker, TurnResult.parse({...proposed(), goalPage: {...page, outcomes: [{use: 'A park', deliveredBy: [ref]}]}}))).rejects.toMatchObject({code: 'proposal_invalid'});
  }
  await expect(submit(maker, PROPOSAL)).rejects.toMatchObject({code: 'proposal_invalid'});
  await turn(maker, proposed());
  await expect(plans.start(plan.id, [randomUUID()])).rejects.toMatchObject({code: 'work_plan_review_required'});
  expect((await plans.get(plan.id)).items).toEqual([]);
  const reviewer = (await claim(b.executionTarget))!;
  expect(reviewer.task?.work?.previous.at(-1)?.result).toMatchObject({goalPage: page});
  if (review.type !== 'verdict') throw new Error();
  for (const criteria of [[], review.criteria!.slice(1), review.criteria!.map(({criterion, status, reason}) => ({criterion, status, reason})),
    review.criteria!.map(c => ({...c, status: 'not_checked' as const}))]) {
    await expect(submit(reviewer, {...review, criteria})).rejects.toMatchObject({code: 'criteria_invalid'});
  }
  await turn(reviewer, {...review, verdict: 'changes_requested', findings: [{severity: 'high', location: 'park', description: 'Missing access by bus.', repeated: false}]});
  const correction = (await claim(a.executionTarget))!;
  expect(correction.task?.work).toMatchObject({stage: 'planning', round: 2, carry: expect.stringContaining('Missing access by bus')});
  await turn(correction, proposed({acceptance: ['Booking includes the nearest bus stop']}));
  const again = (await claim(b.executionTarget))!;
  expect(again.task?.work).toMatchObject({stage: 'review', round: 2});
  await turn(again, review);
  const waiting = await plans.get(plan.id);
  expect(waiting).toMatchObject({goalPage: page, state: 'draft', proposalReady: true, items: [{workItemId: null}]});
  const gate = (await store.work.get(plan.planningItemId!)).item.decision!;
  expect(gate.options.map(o => o.action)).toEqual(['start_all', 'send_back', 'stop']);
  const confirm = () => plans.start(plan.id, waiting.items.map(i => i.id), gate.decisionId!);
  await expect(asAssistant({name: 'Helper', id: randomUUID(), rooms: [room.id], startPlans: false, acceptWork: true}, confirm)).rejects.toMatchObject({code: 'assistant_permission_required'});
  await expect(store.work.decide(plan.planningItemId!, 'accept', '')).rejects.toMatchObject({code: 'work_decision_not_allowed'});
  await expect(plans.removeItem(plan.id, waiting.items[0]!.id)).rejects.toMatchObject({code: 'work_plan_review_required'});
  expect(await claim(a.executionTarget)).toBeNull();
  expect(await confirm()).toMatchObject({state: 'running', confirmed: {version: 1, goal: plan.goal, page, limits: {seconds: 7200, costUsd: 5}}});
  await expect(confirm()).rejects.toMatchObject({code: 'decision_closed_or_changed'});
});

it('reviews owner revisions again, expires the first confirmation and stops without dispatching work', async () => {
  const {plan, a, b} = await draft();
  const plans = store.work.plans;
  await turn((await claim(a.executionTarget))!, proposed());
  await turn((await claim(b.executionTarget))!, review);
  const first = (await store.work.get(plan.planningItemId!)).item.decision!;
  await plans.revise(plan.id, 'Use a free park.', first.decisionId!);
  const revision = (await claim(a.executionTarget))!;
  expect(revision.task?.work?.carry).toContain('Use a free park.');
  await turn(revision, proposed());
  await turn((await claim(b.executionTarget))!, review);
  const waiting = await plans.get(plan.id);
  await expect(plans.start(plan.id, waiting.items.map(i => i.id), first.decisionId!)).rejects.toMatchObject({code: 'decision_closed_or_changed'});
  const changed = await plans.extend(plan.id, {seconds: 9000});
  expect(changed.goalDecisionId).not.toBe(waiting.goalDecisionId);
  await expect(plans.start(plan.id, waiting.items.map(i => i.id), waiting.goalDecisionId!)).rejects.toMatchObject({code: 'decision_closed_or_changed'});
  await store.work.decide(plan.planningItemId!, 'stop', '');
  expect(await plans.get(plan.id)).toMatchObject({state: 'stopped', items: [{workItemId: null}]});
  expect(await claim(a.executionTarget)).toBeNull();
});

it('announces a tryout, pauses only at Wait for me, and carries choices to another comparison and the chosen goal', async () => {
  const {room, plan, planner, a, b} = await draft(true);
  const plans = store.work.plans;
  const work = (await claim(a.executionTarget))!;
  expect(work.task?.work?.brief).toContain('compare options');
  await turn(work, proposed({milestone: 'Try the map'}, [item('compare', 'Compare distances', {milestone: 'Try the shortlist', waitForMe: true})]));
  await turn((await claim(b.executionTarget))!, review);
  const view = await plans.get(plan.id);
  const id = (await store.work.get(plan.planningItemId!)).item.decision!.decisionId!;
  await expect(plans.start(plan.id, [view.items[0]!.id], id)).rejects.toMatchObject({code: 'work_plan_review_required'});
  await plans.start(plan.id, view.items.map(i => i.id), id);
  const first = (await plans.get(plan.id)).items[0]!.workItemId!;
  await turn((await claim(a.executionTarget))!, {type: 'question', question: 'Which day?', options: [], briefing: briefing('Checking dates')});
  await store.work.decide(first, 'answer', 'Saturday only');
  for (const index of [0, 1]) {
    await turn((await claim(a.executionTarget))!, {type: 'ready_for_review', summary: 'Done.', checks: '', outputs: []});
    if (review.type !== 'verdict') throw new Error();
    await turn((await claim(b.executionTarget))!, {...review, criteria: review.criteria!.slice(0, 1)});
    await store.work.decide((await plans.get(plan.id)).items[index]!.workItemId!, 'accept', '');
    if (!index) {
      expect((await plans.get(plan.id)).state).toBe('running');
      expect((await pool.query("SELECT 1 FROM messages WHERE room_id=$1 AND body LIKE '%Try the map%Work continues%'", [room.id])).rowCount).toBe(1);
    }
  }
  expect(await plans.get(plan.id)).toMatchObject({state: 'paused', pending: 'Try the shortlist'});
  const done = await plans.control(plan.id, 'resume');
  expect(done.state).toBe('completed');
  expect(done.asked!.map(e => e.reason).join(' ')).toMatch(/Confirm the goal.*Which day.*Try the shortlist/);
  const compare = await plans.create(room.id, {planner, title: 'Compare again', goal: 'Compare shaded parks', previousPlanId: plan.id, exploring: true});
  const next = (await claim(a.executionTarget))!;
  expect(next.task?.work?.brief).toContain('Saturday only');
  await turn(next, proposed());
  await turn((await claim(b.executionTarget))!, review);
  const second = await plans.get(compare.id);
  const gate = (await store.work.get(compare.planningItemId!)).item.decision!;
  const running = await plans.start(compare.id, second.items.map(i => i.id), gate.decisionId!);
  await turn((await claim(a.executionTarget))!, {type: 'ready_for_review', summary: 'Compared.', checks: '', outputs: []});
  if (review.type !== 'verdict') throw new Error();
  await turn((await claim(b.executionTarget))!, {...review, criteria: review.criteria!.slice(0, 1)});
  await store.work.decide(running.items[0]!.workItemId!, 'accept', '');
  const choice = await plans.create(room.id, {planner, title: 'Book it', goal: 'Book Oak Park', previousPlanId: compare.id});
  expect(choice).toMatchObject({goal: 'Book Oak Park', decisions: ['A park near a bus stop', 'Saturday only', 'Compare shaded parks']});
  expect((await claim(a.executionTarget))!.task?.work?.brief).toContain('Saturday only');
});
