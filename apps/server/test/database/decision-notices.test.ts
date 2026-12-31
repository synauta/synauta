// SPDX-License-Identifier: AGPL-3.0-only
// C6: every decision that waits for the owner is sent at once on the enabled channel, decisions that wait together come
// in one message, and nothing private, answered, withdrawn or already sent goes out.
import {legacyPlan} from './legacy-plan.js';
import { testSoftware } from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, WorkItemCreate, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { RunnerStore } from '../../src/runner-store.js';
import { StepApprovals } from '../../src/step-approvals.js';
import { NotificationStore, NOTICE_WAIT_SECONDS } from '../../src/notification-store.js';
import { NotificationError, notificationLink, type NotificationAdapter, type NotificationPayload } from '../../src/notification-adapters.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 10});
let store: ProtocolRoomStore, runners: RunnerStore, steps: StepApprovals, notices: NotificationStore, sent: NotificationPayload[], hooked: NotificationPayload[], ids: string[], refuse: boolean;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => {
  const owner = (await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Decision notices',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
  store = new ProtocolRoomStore(pool, owner); runners = new RunnerStore(store); steps = new StepApprovals(runners); sent = []; hooked = []; ids = []; refuse = false;
  const adapters: NotificationAdapter[] = [{channel: 'email', targetKey: 'owner-mail', label: 'owner@example.invalid', async send(id, payload) { ids.push(id); if (refuse) throw new NotificationError('delivery_rate_limited'); sent.push(payload); }},
    {channel: 'webhook', targetKey: 'owner-hook', label: 'https://example.com', async send(_id, payload) { hooked.push(payload); }}];
  notices = new NotificationStore(store, () => adapters);
  await notices.configure({email: true, webhook: false}, {email: 'owner-mail', webhook: null});
});

async function setup(title: string) {
  const room = await store.createRoom({title, mode: 'collaborative', limits: {}} as never), at: string[] = [], ids: string[] = [];
  for (const [position, handle] of ['maker', 'reviewer'].entries()) {
    const m = await store.createModel({name: `${handle} ${randomUUID().slice(0, 6)}`, providerRef: 'mock', model: handle});
    ids.push((await store.addParticipant(room.id, {modelId: m.id, handle, displayName: handle, position})).id); at.push(m.executionTarget.slice(7));
    await runners.register(at.at(-1)!, {protocol: 'v1', software: testSoftware, features: ['task-handoff', 'execution-timing', 'dispatch', 'owner-briefing', 'step-approvals', 'tool-sign-in', 'ready-answers'] as never, instances: [{id: m.id, capabilities: chatCapabilities}], repositoryBindings: []});
  }
  const machine = at[0]!, spec = (over: object = {}) => WorkItemCreate.parse({title: 'Publish the notes', brief: 'Publish the notes.', makerId: ids[0], reviewerIds: [ids[1]], ...over});
  const claim = async () => (await runners.claim(machine, randomUUID())).work!;
  const end = async (w: RemoteWork, result: TurnResultInput) => {
    await runners.event(machine, EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result}}));
    await runners.complete(machine, CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic turn reply'}));
  };
  const ask = (w: RemoteWork, title: string) => steps.request(machine, w.lease.runId, {fencingToken: w.lease.fencingToken, requestKey: randomUUID(), title, detail: '{"command":"rm -rf /workspace/build"}', options: [{optionId: 'yes', name: 'Allow once', kind: 'allow_once'}, {optionId: 'no', name: 'Deny', kind: 'reject_once'}]});
  return {room, machine, spec, claim, end, ask, item: (over: object = {}) => store.work.create(room.id, spec(over))};
}
// Planted where agents write for the owner: none of it may leave Synauta.
const PLANTED = ['ghp_abcdefghij1234567890', '/var/fixture/private.env', 'pnpm deploy --prod', 'https://github.com/login/device', 'WXYZ-1234', 'report.py', '/workspace/report.md'];
const briefing = {done: 'The branch is ready.', problems: 'None.', decision: 'Whether to push.', next: 'The reviewer checks the pull request. Then run `pnpm deploy --prod`. The key is in /var/fixture/private.env and token: ghp_abcdefghij1234567890. Run python3 report.py. Read /workspace/report.md.'};
const question = {type: 'question', question: 'May I push the branch?', briefing, ask: 'May I push the branch?', answers: [{label: 'Push it', text: 'Push work/example and open one pull request. Do not merge.', recommended: true}, {label: 'Keep it local', text: 'Do not push.'}]} as TurnResultInput;
const signIn = {type: 'sign_in', signIn: {tool: 'gh', flow: 'device', url: 'https://github.com/login/device', code: 'WXYZ-1234', expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(), instructions: 'Approve the GitHub CLI.'}, briefing: {...briefing, next: 'The agent continues.'}} as TurnResultInput;
const later = () => new Date(Date.now() + (NOTICE_WAIT_SECONDS + 1) * 1000);
async function run(at = later()) { await notices.decisions(at); for (let i = 0; i < 3; i++) await notices.deliverOne(); }
const only = (p: NotificationPayload) => { expect(p.decisions).toHaveLength(1); return p.decisions![0]!; };

it('sends one message at once for each waiting item, paused plan, question, sign-in and agent step, with what to decide and the link to its card', async () => {
  const lines = ['Decide: ', 'Recommended: ', 'Without an answer: ', 'Goes on: '];
  // A waiting item that can be undone: approving the maker's plan is taken by default after the room's time.
  const a = await setup('Notes room'), planned = await a.item({planFirst: true}); await a.end(await a.claim(), {type: 'plan', plan: 'Write the notes, then publish them.', briefing} as TurnResultInput);
  await run(); expect(sent).toHaveLength(1);
  const first = only(sent[0]!), view = (await store.work.get(planned.id)).item;
  expect(first.path).toBe(`#room=${a.room.id}&item=${planned.id}`);
  expect(notificationLink('https://example.com', first)).toBe(`https://example.com/#room=${a.room.id}&item=${planned.id}`);
  for (const line of lines) expect(first.summary).toContain(line);
  expect(first.summary).toContain(`${view.code} Publish the notes · Notes room`);
  expect(first.summary).toContain(`Synauta takes the default "Approve item plan" at ${view.decision!.byDefault!.at.slice(0, 16).replace('T', ' ')} UTC. It can be undone.`);

  // A question that cannot be undone waits; its recommended ready answer and what goes on after it are named.
  const b = await setup('Question room'), asked = await b.item(); await b.end(await b.claim(), question);
  await run(); expect(sent).toHaveLength(2);
  const second = only(sent[1]!);
  expect(second.path).toBe(`#room=${b.room.id}&item=${asked.id}`);
  expect(second.summary).toContain('Decide: May I push the branch?');
  // The ready answer names a branch, so only its label is sent.
  expect(second.summary).toContain('Recommended: Push it\n');
  expect(second.summary).toContain('Without an answer: It waits for your answer. Nothing is decided without you.');
  expect(second.summary).toContain('After your answer: The reviewer checks the pull request.');

  const c = await setup('Sign-in room'), signing = await c.item(); await c.end(await c.claim(), signIn);
  await run(); expect(sent).toHaveLength(3); expect(only(sent[2]!).path).toBe(`#room=${c.room.id}&item=${signing.id}`);

  const d = await setup('Plan room'), plan = await legacyPlan(store.work.plans, d.room.id, {title: 'Notes plan', items: [d.spec()]});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id)); await store.work.plans.control(plan.id, 'pause');
  await run(); expect(sent).toHaveLength(4);
  const fourth = only(sent[3]!); expect(fourth.path).toBe(`#room=${d.room.id}&plan=${plan.id}`); expect(fourth.summary).toContain('Decide: The plan is paused. Should it go on?');
  expect(fourth.summary).toContain('Goes on: You paused the plan. The current item continues; no further items start.');

  // An agent's step names the agent, room and item, never the command.
  const e = await setup('Step room'), stepped = await e.item(), w = await e.claim(), step = await e.ask(w, 'Run rm -rf /workspace/build');
  await run(); expect(sent).toHaveLength(5);
  const fifth = only(sent[4]!), code = (await store.work.get(stepped.id)).item.code;
  expect(fifth.path).toBe(`#step=${step.id}`);
  expect(fifth.summary).toContain(`maker for ${code} · Step room`);
  expect(fifth.summary).toMatch(/Without an answer: It waits for your answer until .* UTC; without one the step is not done\./);
  for (const p of sent) for (const line of lines) expect(only(p).summary).toContain(line);
  const text = JSON.stringify(sent);
  for (const planted of [...PLANTED, 'rm -rf', '/workspace/build']) expect(text).not.toContain(planted);
});

it(`sends decisions that wait within ${NOTICE_WAIT_SECONDS} seconds as one message naming each`, async () => {
  const s = await setup('Batch room'), one = await s.item(), two = await s.item({title: 'Plan the launch'});
  await s.end(await s.claim(), question); await s.end(await s.claim(), question);
  await run(new Date()); expect(sent).toHaveLength(0);
  await run(); expect(sent).toHaveLength(1);
  expect(sent[0]!.subject).toBe('Synauta: 2 decisions wait for you');
  expect(sent[0]!.decisions!.map(d => d.path).sort()).toEqual([`#room=${s.room.id}&item=${one.id}`, `#room=${s.room.id}&item=${two.id}`].sort());
  expect(sent[0]!.summary).toContain(`within ${NOTICE_WAIT_SECONDS} seconds`);
});

it('sends nothing more for an answered or withdrawn decision or a repeated run', async () => {
  const s = await setup('Quiet room'), answered = await s.item(); await s.end(await s.claim(), question);
  const {decision} = (await store.work.get(answered.id)).item;
  await store.work.decide(answered.id, 'answer', 'Keep it local.', [], undefined, decision!.decisionId);
  const w = await s.claim(), step = await s.ask(w, 'Read the notes');
  await steps.lapse(s.machine, w.lease.runId, step.id, w.lease.fencingToken);
  await s.end(w, {type: 'ready_for_review', summary: 'Done.'} as TurnResultInput);
  await run(); expect(sent).toHaveLength(0);

  const r = await setup('Waiting room'), waiting = await r.item(); await r.end(await r.claim(), question);
  await Promise.all([notices.decisions(later()), notices.decisions(later())]); await run(); await run();
  expect(sent).toHaveLength(1); expect(only(sent[0]!).path).toBe(`#room=${r.room.id}&item=${waiting.id}`);
  expect((await notices.list()).items).toEqual([expect.objectContaining({kind: 'decision_waiting', status: 'sent'})]);
});

it('sends nothing on a disabled channel', async () => {
  await notices.configure({email: false, webhook: false}, {email: null, webhook: null});
  const s = await setup('Off room'); await s.item(); await s.end(await s.claim(), question);
  await run(); expect(sent).toHaveLength(0); expect((await notices.list()).items).toHaveLength(0);
});

it('leaves out decisions answered after they were queued, and cancels a message with none left', async () => {
  const s = await setup('Late room'), one = await s.item(), two = await s.item({title: 'Plan the launch'});
  await s.end(await s.claim(), question); await s.end(await s.claim(), question);
  await notices.decisions(later());
  const answer = async (id: string) => store.work.decide(id, 'answer', 'Keep it local.', [], undefined, (await store.work.get(id)).item.decision!.decisionId);
  await answer(one.id); await notices.deliverOne(); await notices.deliverOne();
  expect(sent).toHaveLength(1); expect(sent[0]!.subject).toBe('Synauta: decide · LR-2 Plan the launch'); expect(only(sent[0]!).path).toBe(`#room=${s.room.id}&item=${two.id}`);
  const t = await setup('Closed room'), three = await t.item(); await t.end(await t.claim(), question);
  await notices.decisions(later()); await answer(three.id); await notices.deliverOne();
  expect(sent).toHaveLength(1); expect((await notices.list()).items[0]).toMatchObject({status: 'cancelled', lastError: 'decision_closed'});
});

it('retires a refused message whose decision was answered before the retry, and sends the open one under a new id', async () => {
  const s = await setup('Retry room'), one = await s.item(), two = await s.item({title: 'Plan the launch'});
  await s.end(await s.claim(), question); await s.end(await s.claim(), question);
  await notices.decisions(later()); refuse = true; await notices.deliverOne(); refuse = false;
  expect(sent).toHaveLength(0); expect((await notices.list()).items[0]).toMatchObject({status: 'pending', lastError: 'delivery_rate_limited'});
  await store.work.decide(one.id, 'answer', 'Keep it local.', [], undefined, (await store.work.get(one.id)).item.decision!.decisionId);
  await pool.query("UPDATE notification_deliveries SET next_attempt_at=now() WHERE owner_id=$1", [store.ownerId]);
  await notices.deliverOne(); await notices.deliverOne(); await notices.decisions(later()); await notices.deliverOne();
  expect(sent).toHaveLength(1); expect(only(sent[0]!).path).toBe(`#room=${s.room.id}&item=${two.id}`);
  expect(ids).toHaveLength(2); expect(ids[1]).not.toBe(ids[0]);
  expect((await notices.list()).items.map(i => [i.status, i.lastError])).toEqual([['sent', null], ['cancelled', 'decision_closed']]);
});

it('retries an unchanged message under the same id', async () => {
  const s = await setup('Same room'); await s.item(); await s.end(await s.claim(), question);
  await notices.decisions(later()); refuse = true; await notices.deliverOne(); refuse = false;
  await pool.query("UPDATE notification_deliveries SET next_attempt_at=now() WHERE owner_id=$1", [store.ownerId]);
  await notices.deliverOne();
  expect(sent).toHaveLength(1); expect(ids).toEqual([ids[0], ids[0]]);
});

it('sends a newly enabled channel only the decisions that wait since its consent', async () => {
  const a = await setup('Before room'); await a.item(); await a.end(await a.claim(), question);
  await notices.configure({email: true, webhook: true}, {email: 'owner-mail', webhook: 'owner-hook'});
  const b = await setup('After room'), after = await b.item(); await b.end(await b.claim(), question);
  await run(); await run();
  expect(sent).toHaveLength(1); expect(sent[0]!.decisions).toHaveLength(2);
  expect(hooked).toHaveLength(1); expect(only(hooked[0]!).path).toBe(`#room=${b.room.id}&item=${after.id}`);
});

it('counts only decisions with a card for the wait and the limit of 20', async () => {
  const p = await setup('Ended room');
  for (let i = 0; i < 20; i++) {
    const plan = await legacyPlan(store.work.plans, p.room.id, {title: `Ended plan ${i + 1}`, items: [p.spec()]});
    await store.work.plans.start(plan.id, plan.items.map(x => x.id));
    await store.work.decide((await store.work.plans.get(plan.id)).items[0]!.workItemId!, 'stop', '');
    expect((await store.work.plans.get(plan.id))).toMatchObject({state: 'done', decision: null});
  }
  await pool.query("UPDATE work_plans SET updated_at=now()-interval '1 hour',waiting_since=now()-interval '1 hour' WHERE owner_id=$1", [store.ownerId]);
  const q = await setup('Fresh room'), asked = await q.item(); await q.end(await q.claim(), question);
  await run(new Date()); expect(sent).toHaveLength(0);
  await run(); expect(sent).toHaveLength(1); expect(only(sent[0]!).path).toBe(`#room=${q.room.id}&item=${asked.id}`);
});
