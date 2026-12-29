// SPDX-License-Identifier: AGPL-3.0-only
// v0.4 Dispatch work items, driven by a fixture connector (acceptance criteria 1–7, 10, 14–18).
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, HandoffRequest, TaskRequest, WorkItemCreate, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';
import { PLAYBOOKS } from '../../src/work-store.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Work test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

async function setup(mode: 'collaborative' | 'human_only' = 'collaborative') {
  const room = await store.createRoom({title: 'Work room', mode, limits: {}});
  const a = await store.createModel({name: 'Maker', providerRef: 'mock', model: 'a'}), b = await store.createModel({name: 'Reviewer', providerRef: 'mock', model: 'b'}), d = await store.createModel({name: 'Second reviewer', providerRef: 'mock', model: 'd'});
  const maker = await store.addParticipant(room.id, {modelId: a.id, handle: 'maker', displayName: 'Maker', position: 0});
  const reviewer = await store.addParticipant(room.id, {modelId: b.id, handle: 'reviewer', displayName: 'Reviewer', position: 1});
  const second = await store.addParticipant(room.id, {modelId: d.id, handle: 'second', displayName: 'Second', position: 2});
  for (const m of [a, b, d]) await runners.register(m.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: ['task-handoff', 'execution-timing', 'dispatch'], instances: [{id: m.id, capabilities: chatCapabilities}], repositoryBindings: []});
  return {room, a, b, d, maker, reviewer, second};
}
const brief = (makerId: string, reviewerId: string, extra: object = {}) => WorkItemCreate.parse({title: 'Plan a trip', brief: 'Draft a three-day travel plan for Lisbon.', acceptance: ['Fits a weekend'], makerId, reviewerIds: [reviewerId], ...extra});
const claim = async (target: string) => (await runners.claim(target.slice(7), randomUUID())).work;
let seq = 0;
async function turn(w: RemoteWork, result?: TurnResultInput, status: 'succeeded' | 'failed' = 'succeeded') {
  const runner = w.instance.executionTarget.slice(7);
  if (result) await runners.event(runner, EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result}}));
  await runners.complete(runner, CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status, text: 'Synthetic turn reply'}));
}
beforeEach(() => { seq = 0; });
const ready: TurnResultInput = {type: 'ready_for_review', summary: 'Plan drafted.', checks: 'Checked opening hours.', outputs: [{kind: 'link', url: 'https://example.invalid/plan'}]};
const changes = (repeated = false): TurnResultInput => ({type: 'verdict', verdict: 'changes_requested', summary: 'Day two is too long.', findings: [{severity: 'medium', location: 'Day 2', description: 'Too many museums.', repeated}], outputs: []});
const approve: TurnResultInput = {type: 'verdict', verdict: 'approve', summary: 'Looks good.', findings: [], outputs: []};

it('rejects work outside collaborative rooms, with unknown roles, or one participant in both roles', async () => {
  const human = await setup('human_only');
  await expect(store.work.create(human.room.id, brief(human.maker.id, human.reviewer.id))).rejects.toMatchObject({code: 'work_needs_collaborative_room'});
  const {room, maker, reviewer} = await setup();
  await expect(store.work.create(room.id, brief(maker.id, randomUUID()))).rejects.toMatchObject({code: 'work_role_unavailable'});
  expect(() => brief(maker.id, maker.id)).toThrow();
  await store.updateParticipant(room.id, reviewer.id, {enabled: false});
  await expect(store.work.create(room.id, brief(maker.id, reviewer.id))).rejects.toMatchObject({code: 'work_role_unavailable'});
});

it('alternates maker and reviewer, runs one turn at a time, and stops at Ready for you on approve (no repository needed)', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const item = await store.work.create(room.id, brief(maker.id, reviewer.id));
  expect(item).toMatchObject({state: 'queued', stage: 'make', round: 1, currentParticipantId: maker.id});
  expect(await claim(b.executionTarget)).toBeNull();
  const w1 = (await claim(a.executionTarget))!; expect(w1.task?.title).toContain('make 1');
  expect((await store.work.get(item.id)).item.state).toBe('working');
  await turn(w1, ready);
  expect((await store.work.get(item.id)).item).toMatchObject({stage: 'review', round: 1, currentParticipantId: reviewer.id});
  expect(await claim(a.executionTarget)).toBeNull();
  const w2 = (await claim(b.executionTarget))!; expect(JSON.stringify(w2.context)).toContain('Draft a three-day travel plan');
  await turn(w2, changes());
  expect((await store.work.get(item.id)).item).toMatchObject({stage: 'make', round: 2, currentParticipantId: maker.id});
  const w3 = (await claim(a.executionTarget))!; await turn(w3, ready);
  const w4 = (await claim(b.executionTarget))!; await turn(w4, approve);
  const done = await store.work.get(item.id);
  expect(done.item).toMatchObject({state: 'ready_for_you', pending: {kind: 'ready'}, round: 2, lastResult: 'verdict: approve'});
  expect(done.turns.map(t => [t.stage, t.round, t.state])).toEqual([['make', 1, 'done'], ['review', 1, 'done'], ['make', 2, 'done'], ['review', 2, 'done']]);
  expect((await store.work.decide(item.id, 'accept', '')).state).toBe('accepted');
  expect(await claim(a.executionTarget)).toBeNull();
});

it('requires a completed submission on this item and keeps it through a later blocker', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const create = () => store.work.create(room.id, brief(maker.id, reviewer.id));
  const other = await create();
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, approve);
  expect((await store.work.get(other.id)).item.state).toBe('ready_for_you');

  const {id} = await create();
  const current = async () => (await store.work.get(id)).item.decision;
  const reject = async () => {
    expect((await current())?.options.some(o => o.action === 'accept') ?? false).toBe(false);
    await expect(store.work.decide(id, 'accept', '')).rejects.toMatchObject({code: 'work_decision_not_allowed'});
  };
  await reject();
  await turn((await claim(a.executionTarget))!, {type: 'question', question: 'Is ready_for_review enough?', options: []});
  const questionId = (await current())!.decisionId;
  await reject();
  await store.work.decide(id, 'answer', 'Continue');
  const blocked = {type: 'blocked' as const, reason: 'Draft mentioned in text.', needed: 'Confirm the dates.'};
  await turn((await claim(a.executionTarget))!, blocked);
  await reject();
  await store.work.decide(id, 'answer', 'Friday');
  await turn((await claim(a.executionTarget))!, {...ready, outputs: []});
  await turn((await claim(b.executionTarget))!, changes());
  await turn((await claim(a.executionTarget))!, blocked);
  expect((await current())!.options.map(o => o.action)).toContain('accept');
  await expect(store.work.decide(id, 'accept', '', [], undefined, questionId)).rejects.toMatchObject({code: 'decision_closed_or_changed'});
  expect((await store.work.decide(id, 'accept', '')).state).toBe('accepted');
});

it('does not treat an unanswered review-only assignment as a verdict', async () => {
  const {room, b, reviewer} = await setup();
  const {id} = await store.work.create(room.id, WorkItemCreate.parse({title: 'Review', brief: 'Check the dates.', playbook: 'review', reviewerIds: [reviewer.id]}));
  await turn((await claim(b.executionTarget))!, {type: 'blocked', reason: 'No dates.', needed: 'Dates.'});
  expect((await store.work.get(id)).item.decision?.options.map(o => o.action)).toEqual(['answer', 'stop']);
  await expect(store.work.decide(id, 'accept', '')).rejects.toMatchObject({code: 'work_decision_not_allowed'});
});

it('holds the plan gate until accepted and restarts the plan on send-back', async () => {
  const {room, a, maker, reviewer} = await setup();
  const item = await store.work.create(room.id, brief(maker.id, reviewer.id, {planFirst: true}));
  await turn((await claim(a.executionTarget))!, {type: 'plan', plan: 'Day 1 Alfama, Day 2 Belém, Day 3 Sintra.'});
  expect((await store.work.get(item.id)).item).toMatchObject({state: 'waiting_for_you', pending: {kind: 'approve_plan'}});
  expect(await claim(a.executionTarget)).toBeNull();
  await store.work.decide(item.id, 'send_back', 'Add a food tour.');
  const again = (await claim(a.executionTarget))!; expect(again.task?.title).toContain('plan 1');
  await turn(again, {type: 'plan', plan: 'Now with a food tour.'});
  expect((await store.work.decide(item.id, 'accept', '')).stage).toBe('make');
  const make = (await claim(a.executionTarget))!; expect(JSON.stringify(make.context)).toContain('Add a food tour.');
});

it('starts exactly one finish turn when a finish instruction is set', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const item = await store.work.create(room.id, brief(maker.id, reviewer.id, {finishInstruction: 'Open a pull request for the branch.'}));
  await turn((await claim(a.executionTarget))!, ready); await turn((await claim(b.executionTarget))!, approve);
  expect((await store.work.decide(item.id, 'accept', '')).state).toBe('finishing');
  await expect(store.work.decide(item.id, 'accept', '')).rejects.toMatchObject({code: 'work_decision_not_allowed'});
  const finish = (await claim(a.executionTarget))!; expect(finish.task?.title).toContain('finish');
  await turn(finish, {type: 'ready_for_review', summary: 'Opened the pull request.', checks: '', outputs: [{kind: 'pull_request', url: 'https://example.invalid/pr/1'}]});
  expect((await store.work.get(item.id)).item.state).toBe('accepted');
  expect(await claim(a.executionTarget)).toBeNull();
});

it('completes a Review item with two independent reviews', async () => {
  const {room, b, d, reviewer, second} = await setup();
  const item = await store.work.create(room.id, WorkItemCreate.parse({title: 'Review a document', brief: 'Review the linked proposal.', playbook: 'review', reviewerIds: [reviewer.id, second.id]}));
  await turn((await claim(b.executionTarget))!, changes());
  expect((await store.work.get(item.id)).item.currentParticipantId).toBe(second.id);
  await turn((await claim(d.executionTarget))!, approve);
  expect((await store.work.get(item.id)).item).toMatchObject({state: 'ready_for_you', playbook: 'review'});
});

it('keeps the playbook snapshot of running items', async () => {
  const {room, maker, reviewer} = await setup();
  const item = await store.work.create(room.id, brief(maker.id, reviewer.id));
  await pool.query("UPDATE work_items SET playbook_snapshot=jsonb_set(playbook_snapshot,'{version}','99') WHERE id<>$1", [item.id]);
  expect(item.playbookVersion).toBe(PLAYBOOKS.make_and_review.version);
  expect((await store.work.get(item.id)).item.playbookVersion).toBe(PLAYBOOKS.make_and_review.version);
});

it('fails a turn without a result, never retries it automatically, and rejects results for the wrong stage', async () => {
  const {room, a, maker, reviewer} = await setup();
  const item = await store.work.create(room.id, brief(maker.id, reviewer.id));
  const w = (await claim(a.executionTarget))!;
  await expect(runners.event(a.executionTarget.slice(7), EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence: ++seq, event: {type: 'turn_result', result: approve}}))).rejects.toMatchObject({code: 'result_not_allowed_for_stage'});
  seq--;
  await turn(w);
  const failed = await store.work.get(item.id);
  expect(failed.item).toMatchObject({state: 'waiting_for_you', pending: {kind: 'turn_failed'}});
  expect(failed.turns[0]).toMatchObject({state: 'failed', reason: 'no_result'});
  expect(await claim(a.executionTarget)).toBeNull();
  await store.work.decide(item.id, 'answer', 'Please submit the result this time.');
  const retry = (await claim(a.executionTarget))!; await turn(retry, ready);
  expect((await store.work.get(item.id)).item.stage).toBe('review');
});

it('accepts a replayed result once and creates no duplicate turn', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const item = await store.work.create(room.id, brief(maker.id, reviewer.id));
  const w = (await claim(a.executionTarget))!, runner = a.executionTarget.slice(7);
  const post = EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence: ++seq, event: {type: 'turn_result', result: ready}});
  await runners.event(runner, post); await runners.event(runner, post);
  const complete = CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Done'});
  await runners.complete(runner, complete); await runners.complete(runner, complete);
  await store.work.get(item.id);
  expect((await store.work.get(item.id)).turns).toHaveLength(2);
  expect(await claim(b.executionTarget)).not.toBeNull();
  expect(await claim(b.executionTarget)).toBeNull();
});

it('parks on a question and resumes the same role with the answer', async () => {
  const {room, a, maker, reviewer} = await setup();
  const item = await store.work.create(room.id, brief(maker.id, reviewer.id));
  await turn((await claim(a.executionTarget))!, {type: 'question', question: 'Budget or luxury?', options: ['Budget', 'Luxury']});
  expect((await store.work.get(item.id)).item).toMatchObject({state: 'waiting_for_you', pending: {kind: 'question', options: ['Budget', 'Luxury']}, currentParticipantId: null});
  await store.work.decide(item.id, 'answer', 'Budget.');
  const resumed = (await claim(a.executionTarget))!;
  expect(resumed.task?.title).toContain('make 1'); expect(JSON.stringify(resumed.context)).toContain('Budget.');
});

it('sends the item to the owner at the round limit and on a repeated finding; Extend records who changed what', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const item = await store.work.create(room.id, brief(maker.id, reviewer.id, {limits: {rounds: 1}}));
  await turn((await claim(a.executionTarget))!, ready); await turn((await claim(b.executionTarget))!, changes());
  expect((await store.work.get(item.id)).item).toMatchObject({state: 'waiting_for_you', pending: {kind: 'limit'}});
  await store.work.extend(item.id, {rounds: 3});
  const detail = await store.work.get(item.id);
  expect(detail.item).toMatchObject({stage: 'make', round: 2, limits: {rounds: 3}});
  expect(detail.events.find(e => e.type === 'extended')?.detail).toMatchObject({by: 'owner', before: {rounds: 1}, after: {rounds: 3}});
  await turn((await claim(a.executionTarget))!, ready); await turn((await claim(b.executionTarget))!, changes(true));
  expect((await store.work.get(item.id)).item).toMatchObject({state: 'waiting_for_you', pending: {kind: 'repeated_finding'}});
});

it('runs the finish instruction however the owner accepts, so accepted work is delivered', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const item = await store.work.create(room.id, brief(maker.id, reviewer.id, {finishInstruction: 'Email the plan to the group.'}));
  await turn((await claim(a.executionTarget))!, ready); await turn((await claim(b.executionTarget))!, changes());
  await turn((await claim(a.executionTarget))!, ready); await turn((await claim(b.executionTarget))!, changes(true));
  expect((await store.work.get(item.id)).item).toMatchObject({state: 'waiting_for_you', pending: {kind: 'repeated_finding'}});
  await store.work.decide(item.id, 'accept', '');
  expect((await store.work.get(item.id)).item).toMatchObject({stage: 'finish'});
  const finish = (await claim(a.executionTarget))!; expect(finish.task?.title).toContain('finish');
});

it('does not finish twice when the owner accepts after a finish turn stopped', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const item = await store.work.create(room.id, brief(maker.id, reviewer.id, {finishInstruction: 'Email the plan to the group.'}));
  await turn((await claim(a.executionTarget))!, ready); await turn((await claim(b.executionTarget))!, approve);
  await store.work.decide(item.id, 'accept', '');
  // The finish turn may have sent the email before it reports a blocker.
  await turn((await claim(a.executionTarget))!, {type: 'blocked', reason: 'Lost the connection after sending.', needed: 'Check the inbox.'});
  expect((await store.work.get(item.id)).item).toMatchObject({state: 'waiting_for_you', stage: 'finish'});
  await store.work.decide(item.id, 'accept', '');
  expect((await store.work.get(item.id)).item.state).toBe('accepted');
  expect(await claim(a.executionTarget)).toBeNull();
});

it('finishes again on accept when no agent ever claimed the finish turn', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const item = await store.work.create(room.id, brief(maker.id, reviewer.id, {finishInstruction: 'Email the plan to the group.'}));
  await turn((await claim(a.executionTarget))!, ready); await turn((await claim(b.executionTarget))!, approve);
  await store.work.decide(item.id, 'accept', '');
  // The finish turn expires before the maker claims it, and the item waits for the owner.
  await pool.query("UPDATE tasks SET state='missed',active=false WHERE id=(SELECT task_id FROM work_turns WHERE work_item_id=$1 AND stage='finish')", [item.id]);
  await pool.query("UPDATE work_turns SET state='failed',finished_at=now() WHERE work_item_id=$1 AND state='open'", [item.id]);
  await pool.query(`UPDATE work_items SET state='waiting_for_you',pending='{"kind":"turn_failed","detail":"Expired."}' WHERE id=$1`, [item.id]);
  await store.work.decide(item.id, 'accept', '');
  expect((await claim(a.executionTarget))?.task?.title).toContain('finish');
});

it('stops the running turn, and no later result moves a stopped item', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const item = await store.work.create(room.id, brief(maker.id, reviewer.id));
  const w = (await claim(a.executionTarget))!;
  expect((await store.work.decide(item.id, 'stop', '')).state).toBe('stopped');
  await expect(turn(w, ready)).rejects.toBeTruthy();
  await runners.complete(a.executionTarget.slice(7), CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'cancelled', text: ''})).catch(() => {});
  expect((await store.work.get(item.id)).item.state).toBe('stopped');
  expect(await claim(b.executionTarget)).toBeNull();
});

it('does not count waiting for the owner or an offline agent as execution', async () => {
  const {room, a, maker, reviewer} = await setup();
  const item = await store.work.create(room.id, brief(maker.id, reviewer.id));
  await pool.query("UPDATE runners SET last_heartbeat=now()-interval '10 minutes' WHERE id=$1", [a.executionTarget.slice(7)]);
  await store.work.note(item.id, 'Take your time.');
  expect((await store.work.get(item.id)).item).toMatchObject({state: 'waiting_for_agent', used: {seconds: 0}});
  await runners.register(a.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: ['task-handoff', 'execution-timing', 'dispatch'], instances: [{id: a.id, capabilities: chatCapabilities}], repositoryBindings: []});
  await turn((await claim(a.executionTarget))!, {type: 'question', question: 'Which month?', options: []});
  const used = (await store.work.get(item.id)).item.used.seconds;
  await pool.query("UPDATE work_items SET updated_at=now()-interval '1 hour' WHERE id=$1", [item.id]);
  expect((await store.work.get(item.id)).item.used.seconds).toBe(used);
});

it('lists items waiting for the owner first, across rooms', async () => {
  const one = await setup(), two = await setup();
  const first = await store.work.create(one.room.id, brief(one.maker.id, one.reviewer.id));
  const second = await store.work.create(two.room.id, brief(two.maker.id, two.reviewer.id));
  await turn((await claim(two.a.executionTarget))!, {type: 'question', question: 'Which dates?', options: []});
  expect((await store.work.list()).map(i => i.id)).toEqual([second.id, first.id]);
  expect((await store.work.list(one.room.id)).map(i => i.id)).toEqual([first.id]);
});

it('offers work roles only to connectors with dispatch, and gives them the full turn context', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  await runners.register(b.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: ['task-handoff', 'execution-timing'], instances: [{id: b.id, capabilities: chatCapabilities}], repositoryBindings: []});
  await expect(store.work.create(room.id, brief(maker.id, reviewer.id))).rejects.toMatchObject({code: 'work_connector_update_required'});
  await runners.register(b.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: ['task-handoff', 'execution-timing', 'dispatch'], instances: [{id: b.id, capabilities: chatCapabilities}], repositoryBindings: []});
  const item = await store.work.create(room.id, brief(maker.id, reviewer.id));
  await store.work.note(item.id, 'Prefer trains.');
  await turn((await claim(a.executionTarget))!, ready);
  const review = (await claim(b.executionTarget))!;
  expect(review.task?.work).toMatchObject({itemId: item.id, stage: 'review', role: 'reviewer', allowedResults: ['verdict', 'blocked', 'question'], brief: 'Draft a three-day travel plan for Lisbon.', notes: ['Prefer trains.']});
  expect(review.task?.work?.previous).toEqual([{stage: 'make', role: 'maker', round: 1, result: ready}]);
  expect(review.task?.work?.carry).toContain('Plan drafted.');
  // A connector without dispatch gets ordinary task context only, with no work fields.
  await turn(review, approve);
  await runners.register(b.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: ['task-handoff', 'execution-timing'], instances: [{id: b.id, capabilities: chatCapabilities}], repositoryBindings: []});
  await store.tasks.create(room.id, {request: {title: 'Plain task', instructions: 'Say hello.', expectedResult: 'A greeting', participantId: reviewer.id, messageIds: [], attachmentIds: []}}, randomUUID());
  const plain = (await claim(b.executionTarget))!;
  expect(plain.task).toBeTruthy(); expect(plain.task).not.toHaveProperty('work');
  await expect(runners.event(b.executionTarget.slice(7), EventPost.parse({runId: plain.lease.runId, fencingToken: plain.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result: approve}}))).rejects.toMatchObject({code: 'feature_not_negotiated'});
});

it('holds a turn its agent has not started while paused, and lets a started turn finish', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const item = await store.work.create(room.id, brief(maker.id, reviewer.id));
  await store.work.control(item.id, true);
  expect(await claim(a.executionTarget)).toBeFalsy();
  const paused = (await store.work.get(item.id)).item;
  expect(paused).toMatchObject({state: 'queued', paused: true});
  expect((await store.work.get(item.id)).turns).toHaveLength(0);
  await store.work.control(item.id, false);
  const make = await claim(a.executionTarget);
  expect(make?.task?.work?.role).toBe('maker');
  // Paused while running: the turn finishes; the next one waits for Resume.
  await store.work.control(item.id, true);
  await turn(make!, ready);
  expect(await claim(b.executionTarget)).toBeFalsy();
  await store.work.control(item.id, false);
  expect((await claim(b.executionTarget))?.task?.work?.role).toBe('reviewer');
  expect((await store.work.get(item.id)).item.used.turns).toBe(2);
});

it('gives a reassigned role the turn its previous holder has not started', async () => {
  const {room, a, d, maker, reviewer, second} = await setup();
  const item = await store.work.create(room.id, brief(maker.id, reviewer.id));
  await store.work.reassign(item.id, 'maker', second.id);
  expect(await claim(a.executionTarget)).toBeFalsy();
  const make = await claim(d.executionTarget);
  expect(make?.task?.work).toMatchObject({role: 'maker', stage: 'make', round: 1});
  const view = await store.work.get(item.id);
  expect(view.turns.map(t => t.participantId)).toEqual([second.id]);
  expect(view.item.used.turns).toBe(1);
  // A started turn stays with its holder.
  await store.work.reassign(item.id, 'maker', maker.id);
  await turn(make!, ready);
  expect((await store.work.get(item.id)).turns[0]).toMatchObject({participantId: second.id, state: 'done'});
});

// QA06: the execution time allowance is a hard cap, also when less than a minute or a second is left.
/** Makes a claimed run look as if it started `seconds` ago, with no deadline cutting it short. */
const ranFor = (runId: string, seconds: number) => pool.query("UPDATE runs SET started_at=clock_timestamp()-$2*interval '1 second',deadline_at=now()+interval '1 day',lease_expires_at=now()+interval '1 day' WHERE id=$1", [runId, seconds]);
it('caps a turn at the time left, below a minute too, and never starts one with less than a second left', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const item = await store.work.create(room.id, brief(maker.id, reviewer.id, {limits: {seconds: 60}}));
  const w1 = (await claim(a.executionTarget))!;
  await ranFor(w1.lease.runId, 30.4); await turn(w1, ready);
  // The review starts with about 29.6 s left: its runs get 29 s, not the former 60 s floor.
  const w2 = (await claim(b.executionTarget))!;
  expect(w2.limits.maxRunSeconds).toBeLessThanOrEqual(29);
  expect((await pool.query<{l: object}>('SELECT work_limits AS l FROM tasks WHERE id=$1', [w2.task!.id])).rows[0]!.l).toMatchObject({maxRunSeconds: 29, maxChainSeconds: 29});
  // QA06 reproduction: about 59.29 s used, 0.71 s left. No further turn starts; the item waits at the time limit.
  await ranFor(w2.lease.runId, 28.887); await turn(w2, changes());
  const parked = await store.work.get(item.id);
  expect(parked.item.used.seconds).toBeGreaterThan(59); expect(parked.item.used.seconds).toBeLessThan(60);
  expect(parked.item).toMatchObject({state: 'waiting_for_you', stage: 'review', pending: {kind: 'limit'}});
  expect(parked.item.pending?.detail).toContain('execution time allowance (1 minute) is used up');
  expect(parked.turns).toHaveLength(2);
  expect(await claim(a.executionTarget)).toBeNull();
  // A closed turn's task cannot be rerun on its own: that would run past the allowance without Extend.
  for (const t of parked.turns) await expect(store.tasks.action(room.id, t.taskId, 'retry', randomUUID())).rejects.toMatchObject({code: 'work_turn_task_retry'});
  expect(await claim(a.executionTarget)).toBeNull(); expect(await claim(b.executionTarget)).toBeNull();
  expect((await store.work.get(item.id)).item.used.seconds).toBeLessThan(60);
  // An ordinary task in the same room can still be retried.
  const plain = await store.tasks.create(room.id, {request: TaskRequest.parse({title: 'Plain task', instructions: 'Say hi.', expectedResult: 'A greeting', participantId: maker.id})}, randomUUID());
  await turn((await claim(a.executionTarget))!);
  expect((await store.tasks.action(room.id, plain.id, 'retry', randomUUID())).state).toBe('waiting');
  await turn((await claim(a.executionTarget))!);
  // Extend continues with the new allowance minus what was used.
  await store.work.extend(item.id, {seconds: 120});
  const resumed = (await claim(a.executionTarget))!;
  expect(resumed.task?.title).toContain('make 2');
  expect(resumed.limits.maxRunSeconds).toBeGreaterThan(59); expect(resumed.limits.maxRunSeconds).toBeLessThanOrEqual(60);
});
it('waits at the time limit when a turn is cut off by the allowance, and Extend runs the turn again', async () => {
  const {room, a, maker, reviewer} = await setup();
  const item = await store.work.create(room.id, brief(maker.id, reviewer.id, {limits: {seconds: 60}}));
  const w = (await claim(a.executionTarget))!;
  expect(w.limits.maxRunSeconds).toBe(60);
  // The run reaches its deadline; the heartbeat asks the connector to stop, which then reports the cancellation.
  await pool.query("UPDATE runs SET started_at=now()-interval '60 seconds',deadline_at=now()-interval '1 millisecond' WHERE id=$1", [w.lease.runId]);
  const runner = a.executionTarget.slice(7);
  expect((await runners.control(runner, {runnerId: runner, leases: [{runId: w.lease.runId, fencingToken: w.lease.fencingToken}]})).cancellations).toContain(w.lease.runId);
  await runners.complete(runner, CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'cancelled', errorCode: 'server_cancelled', text: ''}));
  expect(await store.getRun(w.lease.runId)).toMatchObject({status: 'failed', errorCode: expect.stringMatching(/duration_limit$/)});
  const timed = await store.work.get(item.id);
  expect(timed.turns.map(t => [t.state, t.reason])).toEqual([['failed', 'work_time_limit']]);
  expect(timed.item).toMatchObject({state: 'waiting_for_you', pending: {kind: 'limit'}});
  expect(timed.item.used.seconds).toBeLessThanOrEqual(60);
  expect(await claim(a.executionTarget)).toBeNull();
  await store.work.extend(item.id, {seconds: 180});
  const again = (await claim(a.executionTarget))!;
  expect(again.task?.title).toContain('make 1');
  expect(again.limits.maxRunSeconds).toBeGreaterThanOrEqual(119);
  expect(again.limits.maxRunSeconds).toBeLessThanOrEqual(120);
});
it('counts the time of tasks a turn handed off once, and keeps them from being retried on their own', async () => {
  const {room, a, b, d, maker, reviewer} = await setup();
  const item = await store.work.create(room.id, brief(maker.id, reviewer.id, {limits: {seconds: 60}}));
  // The maker works 30.4 s, submits its result and hands a task to @second, which works 28.887 s.
  const w1 = (await claim(a.executionTarget))!;
  await ranFor(w1.lease.runId, 30.4);
  const runner = a.executionTarget.slice(7);
  await runners.event(runner, EventPost.parse({runId: w1.lease.runId, fencingToken: w1.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result: ready}}));
  await runners.complete(runner, CompletePost.parse({runId: w1.lease.runId, fencingToken: w1.lease.fencingToken, status: 'succeeded', text: 'Drafted; asked @second to check prices.',
    handoffs: [HandoffRequest.parse({requestId: randomUUID(), target: 'second', title: 'Check prices', instructions: 'Check the hotel prices.', expectedResult: 'A price list'})]}));
  const child = (await claim(d.executionTarget))!;
  expect((await pool.query<{p: string}>('SELECT parent_task_id AS p FROM tasks WHERE id=$1', [child.task!.id])).rows[0]!.p).toBe(w1.task!.id);
  expect(child.limits.maxRunSeconds).toBeLessThanOrEqual(30);
  await ranFor(child.lease.runId, 28.887); await turn(child);
  // About 59.29 s across parent and child, each run counted once: no review starts with 0.71 s left.
  const parked = await store.work.get(item.id);
  expect(parked.item.used.seconds).toBeGreaterThan(59); expect(parked.item.used.seconds).toBeLessThan(60);
  expect(parked.item).toMatchObject({state: 'waiting_for_you', pending: {kind: 'limit'}});
  expect(await claim(b.executionTarget)).toBeNull();
  // Neither the handed-off task nor the turn can be rerun on its own; the task detail names the work item.
  await expect(store.tasks.action(room.id, child.task!.id, 'retry', randomUUID())).rejects.toMatchObject({code: 'work_turn_task_retry'});
  await expect(store.tasks.action(room.id, w1.task!.id, 'retry', randomUUID())).rejects.toMatchObject({code: 'work_turn_task_retry'});
  expect((await store.tasks.detail(room.id, child.task!.id, {limit: 50})).workItemId).toBe(item.id);
  expect(await claim(d.executionTarget)).toBeNull();
  // An ordinary task's detail names no work item, and it still retries.
  const plain = await store.tasks.create(room.id, {request: TaskRequest.parse({title: 'Plain task', instructions: 'Say hi.', expectedResult: 'A greeting', participantId: maker.id})}, randomUUID());
  await turn((await claim(a.executionTarget))!);
  expect((await store.tasks.detail(room.id, plain.id, {limit: 50})).workItemId).toBeNull();
  expect((await store.tasks.action(room.id, plain.id, 'retry', randomUUID())).state).toBe('waiting');
  await turn((await claim(a.executionTarget))!);
  expect((await store.work.get(item.id)).item.used.seconds).toBeLessThan(60);
  // Extend starts the review with the new allowance minus the time used by both tasks.
  await store.work.extend(item.id, {seconds: 120});
  const review = (await claim(b.executionTarget))!;
  expect(review.task?.title).toContain('review 1');
  expect(review.limits.maxRunSeconds).toBeGreaterThan(59); expect(review.limits.maxRunSeconds).toBeLessThanOrEqual(60);
});

it('shows a refused connector only on its waiting work and clears it on registration', async () => {
  const {room, a, maker, reviewer, second} = await setup();
  const first = await store.work.create(room.id, brief(maker.id, reviewer.id));
  const other = await store.work.create(room.id, brief(second.id, maker.id));
  const id = a.executionTarget.slice(7);
  const register = (version: string) => runners.register(id, {protocol: 'v1', software: {...testSoftware, version},
    features: ['task-handoff', 'execution-timing', 'dispatch'], instances: [{id: a.id, capabilities: chatCapabilities}], repositoryBindings: []});
  await expect(register('0.3.9')).rejects.toMatchObject({code: 'runner_unsupported'});
  const detail = await store.work.get(first.id);
  expect(detail.item.upgradeConnector).toBe('Synthetic external connection');
  const task = async () => (await store.tasks.detail(room.id, detail.turns[0]!.taskId, {limit: 10})).task;
  expect(await task()).toMatchObject({reason: 'runner_upgrade_required', upgradeConnector: detail.item.upgradeConnector});
  expect((await store.tasks.cards(room.id)).find(t => t.id === detail.turns[0]!.taskId)?.upgradeConnector).toBe(detail.item.upgradeConnector);
  const items = await store.work.list(room.id);
  expect(items.find(i => i.id === first.id)?.upgradeConnector).toBe(detail.item.upgradeConnector);
  expect(items.find(i => i.id === other.id)?.upgradeConnector).toBeUndefined();
  await register(testSoftware.version);
  expect((await store.work.get(first.id)).item.upgradeConnector).toBeUndefined();
  expect((await task()).reason).not.toBe('runner_upgrade_required');
  expect((await claim(a.executionTarget))?.task?.work?.itemId).toBe(first.id);
});

it.each([
  ['unsupported_model', 'failed', 'supported model'],
  ['room_tools_start_failed', 'failed', 'restart the connector'],
  ['unsupported_model', 'succeeded', 'supported model'],
] as const)('keeps the %s report on a %s run without a work result', async (code, status, action) => {
  const {room, a, maker, reviewer} = await setup();
  const runner = a.executionTarget.slice(7);
  await runners.register(runner, {protocol: 'v1', software: testSoftware, features: ['dispatch', 'execution-timing', 'failure-reports', 'work-failures'],
    instances: [{id: a.id, capabilities: chatCapabilities}], repositoryBindings: []});
  const item = await store.work.create(room.id, brief(maker.id, reviewer.id));
  const {lease: {runId, fencingToken}} = (await claim(a.executionTarget))!;
  await runners.event(runner, EventPost.parse({runId, fencingToken, sequence: 1, event: {type: 'failure_report', report: {code}}}));
  await runners.complete(runner, CompletePost.parse({runId, fencingToken, status, ...(status === 'failed' ? {errorCode: 'adapter_failed'} : {text: 'Ended'})}));
  const failed = await store.work.get(item.id);
  expect(failed.turns[0]).toMatchObject({state: 'failed', reason: code, failureReport: {code}});
  expect(failed.item).toMatchObject({state: 'waiting_for_you', turn: null, pending: {kind: 'turn_failed', detail: expect.stringContaining(action)}});
  expect(JSON.stringify(failed.item.briefing)).toContain(action);
  expect(JSON.stringify(failed)).not.toMatch(/no_result|without a structured result/);
});

it('keeps the full question, distinct choices and all prior outputs on one long decision', async () => {
  const {room,a,b,maker,reviewer} = await setup();
  const item = await store.work.create(room.id,brief(maker.id,reviewer.id));
  const outputs = [{kind:'link' as const,url:'https://example.com/map'}, {kind:'file' as const,path:'report.md',label:'Report'},
    {kind:'pull_request' as const,url:'https://example.com/demo/pull/7'}];
  await turn((await claim(a.executionTarget))!,{...ready,outputs});
  const question = 'Choose the route. ' + 'Details of the itinerary. '.repeat(100) + 'Final detail.';
  await turn((await claim(b.executionTarget))!,{type:'question',question,options:['Train','Train','Bus']});
  const view = (await store.work.get(item.id)).item;
  expect(view).toMatchObject({outputs,pending:{detail:question,options:['Train','Bus']},decision:{question}});
  expect(view.decision?.summary).toHaveLength(180);
  expect(view.decision?.options.every(o=>o.leadsTo)).toBe(true);
  expect(view.briefing).toMatchObject({done:expect.any(String),problems:expect.any(String),decision:expect.any(String)});
});

it.each(['maker','reviewer'] as const)('runs a stopped %s turn again with the current assignee', async role => {
  const {room,a,b,d,maker,reviewer,second}=await setup();
  const item=await store.work.create(room.id,brief(maker.id,reviewer.id));
  if (role==='reviewer') await turn((await claim(a.executionTarget))!,ready);
  const original=(await claim((role==='maker'?a:b).executionTarget))!;
  await store.work.reassign(item.id,role,second.id);
  expect((await store.work.get(item.id)).item.currentParticipantId).toBe(role==='maker'?maker.id:reviewer.id);
  await store.stopRun(original.lease.runId);
  await runners.complete(original.instance.executionTarget.slice(7),CompletePost.parse({runId:original.lease.runId,
    fencingToken:original.lease.fencingToken,status:'cancelled',errorCode:'server_cancelled',text:''}));
  await store.work.decide(item.id,'answer','Run again.');
  expect((await claim(d.executionTarget))?.task?.work?.role).toBe(role);
});

it('resumes a paused turn with the replacement maker after a question',async()=>{
  const {room,a,d,maker,reviewer,second}=await setup();
  const item=await store.work.create(room.id,brief(maker.id,reviewer.id));
  const original=(await claim(a.executionTarget))!;
  await store.work.reassign(item.id,'maker',second.id);
  await store.work.control(item.id,true);
  await turn(original,{type:'question',question:'Which month?',options:[]});
  await store.work.decide(item.id,'answer','May');
  expect(await claim(d.executionTarget)).toBeNull();
  await store.work.control(item.id,false);
  expect((await claim(d.executionTarget))?.task?.work?.role).toBe('maker');
});

it('rejects an unknown output attachment while the agent can still correct it',async()=>{
  const {room,a,maker,reviewer}=await setup();
  await store.work.create(room.id,brief(maker.id,reviewer.id));
  const w=(await claim(a.executionTarget))!;
  await expect(turn(w,{...ready,outputs:[{kind:'attachment',attachmentId:randomUUID()}]})).rejects.toMatchObject({code:'output_attachment_unavailable'});
  await turn(w,ready);
});

it.each(['key','filename','late filename'])('resolves an uploaded output by %s to the delivered file',async by=>{
  const {room,a,maker,reviewer}=await setup();
  const item=await store.work.create(room.id,brief(maker.id,reviewer.id));
  const w=(await claim(a.executionTarget))!;
  const id=randomUUID(),key=randomUUID();
  const upload = () => pool.query(`INSERT INTO attachments(id,owner_id,room_id,filename,media_type,size,storage_key,state,sha256,run_id,upload_key,direction)
    VALUES ($1,$2,$3,'report.md','text/plain',4,$4,'ready',repeat('a',64),$5,$6,'out')`,[id,store.ownerId,room.id,randomUUID(),w.lease.runId,key]);
  if (by !== 'late filename') await upload();
  const output=by==='key'?{kind:'attachment',attachmentId:key}:{kind:'file',path:'report.md'};
  const runner=a.executionTarget.slice(7),lease={runId:w.lease.runId,fencingToken:w.lease.fencingToken};
  await runners.event(runner,EventPost.parse({...lease,sequence:1,event:{type:'turn_result',result:{...ready,outputs:[output]}}}));
  if (by === 'late filename') await upload();
  await runners.complete(runner,CompletePost.parse({...lease,status:'succeeded',text:'Report.',attachmentIds:[id]}));
  expect((await store.work.get(item.id)).item.outputs).toEqual([{kind:'attachment',attachmentId:id}]);
  expect((await pool.query('SELECT message_id FROM attachments WHERE id=$1',[id])).rows[0].message_id).toBeTruthy();
});

it('keeps the second review slot on pause, reassignment and resume',async()=>{
  const {room,a,b,d,maker,reviewer,second}=await setup();
  const item=await store.work.create(room.id,WorkItemCreate.parse({title:'Review',brief:'Check the dates.',
    playbook:'review',reviewerIds:[reviewer.id,second.id]}));
  await turn((await claim(b.executionTarget))!,approve);
  const running=(await claim(d.executionTarget))!;
  await store.work.reassign(item.id,'reviewer',maker.id,second.id);
  await store.work.control(item.id,true);
  await turn(running,{type:'question',question:'Which month?',options:[]});
  await store.work.decide(item.id,'answer','May');
  await store.work.control(item.id,false);
  expect((await claim(a.executionTarget))?.task?.work?.role).toBe('reviewer');
});
