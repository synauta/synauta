// SPDX-License-Identifier: AGPL-3.0-only
// Steps that nobody answered: how their requests end, what the owner can choose, and what the next turn is told.
import {legacyPlan} from './legacy-plan.js';
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, WorkItemCreate, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ON_REVIEW, ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';
import { StepApprovals } from '../../src/step-approvals.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 10}); let store: ProtocolRoomStore, runners: RunnerStore, steps: StepApprovals;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Lapsed steps',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); steps = new StepApprovals(runners); });

const options = [{optionId: 'yes', name: 'Allow once', kind: 'allow_once' as const}, {optionId: 'no', name: 'Deny', kind: 'reject_once' as const}];
const PUSH = 'git push origin work/example';
async function setup(inPlan = false) {
  const room = await store.createRoom({title: 'Permission room', mode: 'collaborative', limits: {}, authorization: ON_REVIEW});
  const a = await store.createModel({name: 'Maker', providerRef: 'mock', model: 'a'}), b = await store.createModel({name: 'Reviewer', providerRef: 'mock', model: 'b'});
  const maker = await store.addParticipant(room.id, {modelId: a.id, handle: 'maker', displayName: 'Maker', position: 0});
  const reviewer = await store.addParticipant(room.id, {modelId: b.id, handle: 'reviewer', displayName: 'Reviewer', position: 1});
  for (const m of [a, b]) await runners.register(m.executionTarget.slice(7), {protocol: 'v1', software: testSoftware, features: ['task-handoff', 'execution-timing', 'dispatch', 'step-approvals'], instances: [{id: m.id, capabilities: chatCapabilities}], repositoryBindings: []});
  const spec = WorkItemCreate.parse({title: 'Publish the notes', brief: 'Publish the meeting notes.', makerId: maker.id, reviewerIds: [reviewer.id]});
  const plan = inPlan ? await legacyPlan(store.work.plans, room.id,{title:'Notes',items:[spec]}) : null;
  const item = plan ? {id:(await store.work.plans.start(plan.id,[plan.items[0]!.id])).items[0]!.workItemId!} : await store.work.create(room.id,spec);
  const machine = a.executionTarget.slice(7);
  return {room, plan, item, machine, claim: async () => (await runners.claim(machine, randomUUID())).work!, view: async () => (await store.work.get(item.id)).item,
    said: async () => (await pool.query<{body: string}>("SELECT body FROM messages WHERE room_id=$1 AND author_kind='system' AND author='Approval' ORDER BY seq", [room.id])).rows.map(r => r.body)};
}
type Setup = Awaited<ReturnType<typeof setup>>;
const ask = (s: Setup, w: RemoteWork, title = PUSH, detail = '{"branch":"work/example"}') => steps.request(s.machine, w.lease.runId, {fencingToken: w.lease.fencingToken, requestKey: randomUUID(), title, detail, options});
const lapse = (s: Setup, w: RemoteWork, id: string) => steps.lapse(s.machine, w.lease.runId, id, w.lease.fencingToken);
const blocked: TurnResultInput = {type: 'blocked', reason: 'The owner declined the push.', needed: 'Permission to push.'};
async function end(s: Setup, w: RemoteWork, result: TurnResultInput = blocked) {
  await runners.event(s.machine, EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result}}));
  await runners.complete(s.machine, CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic turn reply'}));
}
const UNANSWERED = `Maker asked: ${PUSH}. Nobody answered in time, so the step was not done.`;

it('keeps the plan open for one permission decision without calling silence a refusal', async () => {
  const s = await setup(true), w = await s.claim();
  await ask(s,w);
  await end(s,w);
  const view = await s.view();
  expect(view.pending?.kind).toBe('permission');
  expect(view.pending?.detail).not.toContain('declined');
  expect(view.decision?.waitingSince).toBeTruthy();
  expect(await store.work.plans.get(s.plan!.id)).toMatchObject({state:'running',decision:null});
  await expect(store.work.plans.control(s.plan!.id,'accept')).rejects.toMatchObject({code:'work_plan_not_complete'});
  expect(await steps.pending(s.room.id)).toEqual([]);
});

it('closes a reported request once, refuses a stale Allow with the reason, and records no approval', async () => {
  const s = await setup(), w = await s.claim(), {id} = await ask(s, w);
  expect((await steps.pending(s.room.id))[0]).toMatchObject({id, itemId: s.item.id, itemTitle: 'Publish the notes'});
  for (let i = 0; i < 3; i++) expect(await lapse(s, w, id)).toEqual({id, status: 'lapsed', optionId: null});
  expect(await steps.pending(s.room.id)).toEqual([]);
  await expect(steps.decide(id, 'yes')).rejects.toMatchObject({code: 'step_approval_closed', status: 409, details: {message: expect.stringContaining('The agent stopped waiting before you answered')}});
  expect(await s.said()).toEqual([UNANSWERED]);
  // The same step asked again in the turn adds no second message.
  await lapse(s, w, (await ask(s, w)).id);
  expect(await s.said()).toEqual([UNANSWERED]);
});
it('withdraws an Allow that the program could not use, and keeps a Deny', async () => {
  const s = await setup(), w = await s.claim(), allowed = await ask(s, w);
  await steps.decide(allowed.id, 'yes');
  for (let i = 0; i < 2; i++) expect((await lapse(s, w, allowed.id)).status).toBe('lapsed');
  expect((await s.said()).filter(m => m.includes('It was not used, so the step was not done.'))).toHaveLength(1);
  const denied = await ask(s, w, 'Delete the draft');
  await steps.decide(denied.id, 'no');
  expect(await lapse(s, w, denied.id)).toMatchObject({status: 'selected', optionId: 'no'});
  await end(s, w);
  expect((await s.view()).missedSteps.map(m => m.title)).toEqual([PUSH]);
});
it('lets one of an answer and a lapse win when both arrive together', async () => {
  const s = await setup(), w = await s.claim();
  for (let i = 0; i < 6; i++) {
    const {id} = await ask(s, w, `Step ${i}`);
    const [answer] = await Promise.allSettled([steps.decide(id, 'yes'), lapse(s, w, id)]);
    expect(await steps.state(s.machine, w.lease.runId, id, w.lease.fencingToken)).toEqual({id, status: 'lapsed', optionId: null});
    const said = (await s.said()).filter(m => m.includes(`Step ${i}.`));
    expect(said).toEqual(answer.status === 'fulfilled' ? [`Maker asked: Step ${i}. You answered: Allow once.`, `Your answer "Allow once" to Maker came after the agent stopped waiting: Step ${i}. It was not used, so the step was not done.`] : [`Maker asked: Step ${i}. Nobody answered in time, so the step was not done.`]);
  }
});
it('waits for permission when an older connector ends the turn with a request open, and asks again', async () => {
  const s = await setup(), w = await s.claim(), {id} = await ask(s, w);
  await end(s, w);
  const waiting = await s.view();
  expect(waiting).toMatchObject({state: 'waiting_for_you', outcome: 'needs_you', stage: 'make', pending: {kind: 'permission'}, missedSteps: [{id, title: PUSH, agentName: 'Maker'}]});
  expect(waiting.decision).toMatchObject({question: '"Publish the notes" needs your permission for a step. Nobody answered in time, so it was not done. How should it go on?'});
  expect(waiting.decision?.options.map(o => o.action)).toEqual(['ask_again', 'refuse_step', 'stop']);
  expect(waiting.briefing?.problems).toContain('You did not refuse it');
  await expect(steps.decide(id, 'yes')).rejects.toMatchObject({code: 'step_approval_closed'});
  // Text and acceptance never answer a step.
  for (const decision of ['answer', 'accept', 'send_back'] as const) await expect(store.work.decide(s.item.id, decision, 'Yes, go ahead')).rejects.toMatchObject({code: 'work_decision_not_allowed'});
  await store.work.decide(s.item.id, 'ask_again', 'Use the example branch.', [], undefined, waiting.decision!.decisionId);
  await expect(store.work.decide(s.item.id, 'refuse_step', '', [], undefined, waiting.decision!.decisionId)).rejects.toMatchObject({code: 'decision_closed_or_changed'});
  const again = await s.claim(), carry = again.task!.work!.carry;
  expect(again.task?.work).toMatchObject({stage: 'make', round: 1});
  expect(carry).toContain(`- ${JSON.stringify(PUSH)} ({"branch":"work/example"})\nThis was not a refusal`);
  expect(carry).toContain('Use the example branch.'); expect(carry).not.toContain('The owner refused');
  expect(await steps.pending(s.room.id)).toEqual([]);
  // Only the new request can be allowed.
  const fresh = await ask(s, again);
  expect(fresh).toMatchObject({status: 'pending'}); expect(fresh.id).not.toBe(id);
  await expect(steps.decide(id, 'yes')).rejects.toMatchObject({code: 'step_approval_closed'});
  await steps.decide(fresh.id, 'yes');
  expect(await steps.state(s.machine, again.lease.runId, fresh.id, again.lease.fencingToken)).toMatchObject({status: 'selected', optionId: 'yes'});
  await end(s, again, {type: 'ready_for_review', summary: 'Pushed', checks: 'Synthetic', outputs: []});
  expect(await s.view()).toMatchObject({stage: 'review', missedSteps: []});
});
it('names a step refused on the missed card or on the open request, for every later turn', async () => {
  const s = await setup(), w = await s.claim();
  await steps.decide((await ask(s, w, 'Delete the draft')).id, 'no');
  await ask(s, w); await end(s, w);
  await store.work.decide(s.item.id, 'refuse_step', '');
  expect((await s.said()).at(-1)).toBe(`Maker asked: ${PUSH}. You answered: Do not allow.`);
  for (let i = 0; i < 2; i++) {
    const next = await s.claim(), carry = next.task!.work!.carry;
    expect(carry).toContain(`The owner refused these steps:\n- "Delete the draft" ({"branch":"work/example"})\n- ${JSON.stringify(PUSH)} ({"branch":"work/example"})\nDo not try them again`);
    expect(carry).not.toContain('Nobody answered');
    // Refused, not missed: the item is blocked, and an ordinary answer goes on.
    await end(s, next); expect(await s.view()).toMatchObject({pending: {kind: 'blocked'}, missedSteps: []});
    await store.work.decide(s.item.id, 'answer', 'Use another way.');
  }
});
it('stops from the missed card and keeps the work', async () => {
  const s = await setup(), w = await s.claim(); await ask(s, w); await end(s, w);
  await store.work.decide(s.item.id, 'stop', '');
  const {item, turns} = await store.work.get(s.item.id);
  expect(item).toMatchObject({state: 'stopped', missedSteps: []}); expect(turns[0]?.result).toMatchObject({type: 'blocked'});
  expect(await s.said()).toEqual([UNANSWERED]);
});
it('keeps a question first and lists every missed step below it', async () => {
  const s = await setup(), w = await s.claim();
  await ask(s, w); await ask(s, w, 'Send the notes');
  await end(s, w, {type: 'question', question: 'Which branch?', options: []});
  const waiting = await s.view();
  expect(waiting).toMatchObject({pending: {kind: 'question'}, decision: {question: 'Which branch?'}});
  expect(waiting.missedSteps.map(m => m.title)).toEqual([PUSH, 'Send the notes']);
  await store.work.decide(s.item.id, 'answer', 'The example branch.');
  const {carry} = (await s.claim()).task!.work!;
  expect(carry).toContain('"Send the notes"'); expect(carry).toContain('a note or an answer in text does not');
});
it('does not count a stopped turn as missed, and counts a turn that ran out of time', async () => {
  const s = await setup(), w = await s.claim(), {id} = await ask(s, w);
  await store.stopRun(w.lease.runId);
  await expect(steps.decide(id, 'yes')).rejects.toMatchObject({details: {message: expect.stringContaining('The turn was stopped')}});
  expect((await pool.query('SELECT status FROM step_approvals WHERE id=$1', [id])).rows[0].status).toBe('cancelled');
  expect(await s.said()).toEqual([]);
  const t = await setup(), late = await t.claim(), asked = await ask(t, late);
  await pool.query("UPDATE step_approvals SET expires_at=now()-interval '1 second' WHERE id=$1", [asked.id]);
  expect((await steps.state(t.machine, late.lease.runId, asked.id, late.lease.fencingToken)).status).toBe('expired');
  await end(t, late); expect(await t.view()).toMatchObject({pending: {kind: 'permission'}});
});
it('stays blocked when no step was missed', async () => {
  const s = await setup(), w = await s.claim(), {id} = await ask(s, w);
  await steps.decide(id, 'yes'); await end(s, w);
  expect(await s.view()).toMatchObject({pending: {kind: 'blocked'}, missedSteps: []});
  await expect(store.work.decide(s.item.id, 'ask_again', '')).rejects.toMatchObject({code: 'work_decision_not_allowed'});
});

const A = '{"path":"a.md"}', B = '{"path":"b.md"}', WRITE = 'Write file';
it('lists two missed steps with the same title below a question, each with its own room message', async () => {
  const s = await setup(), w = await s.claim();
  await ask(s, w, WRITE, A); await ask(s, w, WRITE, B); await ask(s, w, WRITE, A);
  await end(s, w, {type: 'question', question: 'Which file first?', options: []});
  expect((await s.view()).missedSteps.map(m => m.detail).sort()).toEqual([A, B]);
  expect(await s.said()).toEqual(Array(2).fill('Maker asked: Write file. Nobody answered in time, so the step was not done.'));
  await store.work.decide(s.item.id, 'answer', 'The first.');
  const {carry} = (await s.claim()).task!.work!;
  expect(carry).toContain(`- "Write file" (${A})`); expect(carry).toContain(`- "Write file" (${B})`);
});
it('keeps a refusal apart from a missed step with the same title, and briefs the owner correctly in both languages', async () => {
  for (const language of ['en', 'zh-CN']) {
    const s = await setup(), w = await s.claim();
    await pool.query('UPDATE rooms SET briefing_language=$2 WHERE id=$1', [s.room.id, language]);
    await steps.decide((await ask(s, w, WRITE, A)).id, 'no');
    await ask(s, w, WRITE, B); await end(s, w);
    const waiting = await s.view();
    expect(waiting).toMatchObject({pending: {kind: 'permission'}, missedSteps: [{title: WRITE, detail: B}]});
    expect(waiting.briefing?.problems).toContain(language === 'en' ? 'You did not refuse it' : '你没有拒绝这些步骤');
    expect(waiting.briefing?.problems).not.toMatch(/refused nothing|任何步骤/);
    await store.work.decide(s.item.id, 'ask_again', '');
    const {carry} = (await s.claim()).task!.work!;
    expect(carry).toContain(`The owner refused these steps:\n- "Write file" (${A})\nDo not`);
    expect(carry).toContain(`so the steps were not done:\n- "Write file" (${B})\nThis was not a refusal`);
  }
});
it('keeps a refusal when another step with the same title is allowed, also after Do not allow', async () => {
  const s = await setup(), w = await s.claim();
  await steps.decide((await ask(s, w, WRITE, A)).id, 'no');
  await steps.decide((await ask(s, w, WRITE, B)).id, 'yes');
  await ask(s, w, WRITE, '{"path":"c.md"}'); await end(s, w);
  await store.work.decide(s.item.id, 'refuse_step', '');
  const next = await s.claim(), refused = `The owner refused these steps:\n- "Write file" (${A})\n- "Write file" ({"path":"c.md"})\nDo not`;
  expect(next.task!.work!.carry).toContain(refused);
  await steps.decide((await ask(s, next, WRITE, B)).id, 'yes'); await end(s, next);
  await store.work.decide(s.item.id, 'answer', 'Go on.');
  const {carry} = (await s.claim()).task!.work!;
  expect(carry).toContain(refused); expect(carry).not.toContain(B);
});
it('records the outcome of each step beside the turn, whatever the agent says about it', async () => {
  const s = await setup(), w = await s.claim();
  await steps.decide((await ask(s, w, 'Read the notes')).id, 'yes');
  await steps.decide((await ask(s, w, 'Delete the draft')).id, 'no');
  await lapse(s, w, (await ask(s, w)).id);
  const outcomes = async () => (await store.work.get(s.item.id)).turns.map(t => t.stepRequests.map(r => [r.title, r.outcome]));
  const {id} = await ask(s, w, 'Send the notes');
  expect((await outcomes())[0]?.at(-1)).toEqual(['Send the notes', 'open']);
  await lapse(s, w, id);
  await end(s, w);
  const [turn] = (await store.work.get(s.item.id)).turns;
  // The agent's own words stay as they were; the record says what happened.
  expect(turn?.result).toMatchObject({reason: 'The owner declined the push.'});
  expect(await outcomes()).toEqual([[['Read the notes', 'allowed'], ['Delete the draft', 'refused'], [PUSH, 'unanswered'], ['Send the notes', 'unanswered']]]);
  await store.work.decide(s.item.id, 'refuse_step', '');
  expect((await outcomes())[0]).toEqual([['Read the notes', 'allowed'], ['Delete the draft', 'refused'], [PUSH, 'refused_later'], ['Send the notes', 'refused_later']]);
  const next = await s.claim();
  await ask(s, next, 'Bind the notes');
  await store.stopRun(next.lease.runId);
  expect((await outcomes())[1]).toEqual([['Bind the notes', 'stopped']]);
});
