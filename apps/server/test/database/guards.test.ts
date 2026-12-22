// SPDX-License-Identifier: AGPL-3.0-only
// P5 guards for time and cost: agent follow-ups end with a time window as well as a count; a plan has an
// allowance across its items that the owner can extend; the owner records how each agent is paid for, cost
// is shown per item and plan with estimates for metered agents, and cost limits count metered agents only,
// only when the owner sets one. The work here is not software: planning a neighbourhood food drive.
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, RunnerWork, WorkItemCreate, type LimitsInput, type RemoteWork, type ReplyRequest, type TurnResultInput } from '@synauta/contracts';
import type { z } from '@hono/zod-openapi';
import { applyMigrations } from '../../src/database.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Guards test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

const FEATURES = ['task-handoff', 'execution-timing', 'dispatch'] as const;
const followUp = (target: string): z.infer<typeof ReplyRequest> => ({type: 'request_reply', target, reason: 'A second view on the collection points'});

/** A collaborative chat room with two agents of one template. */
async function chatRoom(limits: LimitsInput, model: Parameters<ProtocolRoomStore['createModel']>[0] = {name: 'Organiser', providerRef: 'mock', model: 'a'}) {
  const room = await store.createRoom({title: 'Food drive', mode: 'collaborative', limits});
  const agent = await store.createModel(model);
  await store.addParticipant(room.id, {modelId: agent.id, handle: 'alpha', displayName: 'Alpha', position: 0});
  await store.addParticipant(room.id, {modelId: agent.id, handle: 'beta', displayName: 'Beta', position: 1});
  return {room, agent};
}
async function reply(requests: z.infer<typeof ReplyRequest>[] = [], costUsd: number | null = null) {
  const claim = await store.claim(); expect(claim).not.toBeNull();
  await store.finish(claim!, {status: 'succeeded', text: 'Synthetic reply', replyRequests: requests, usage: {inputTokens: 20, outputTokens: 10, costUsd}});
  return claim!;
}

it('ends agent follow-ups when the chain is older than its window, even with follow-ups left, until the owner continues', async () => {
  const {room} = await chatRoom({maxFollowups: 8, maxChainMinutes: 30});
  await store.postMessage(room.id, '@alpha Where should the collection points be?', 'window-1');
  // Within the window a follow-up is admitted.
  await reply([followUp('beta')]);
  expect((await store.listChains(room.id))[0]).toMatchObject({status: 'active', followups: 1});
  // The chain started 31 minutes ago: the next follow-up is not admitted, although seven are left.
  const chain = (await store.listChains(room.id))[0]!;
  await pool.query(`UPDATE runs SET chain_state=jsonb_set(chain_state,'{startedAt}',to_jsonb(to_char((now()-interval '31 minutes') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))) WHERE chain_id=$1 AND chain_state IS NOT NULL`, [chain.id]);
  await reply([followUp('alpha')]);
  expect(await store.claim()).toBeNull();
  const paused = (await store.listChains(room.id))[0]!;
  expect(paused).toMatchObject({status: 'paused', reason: 'followup_time_limit', followups: 1});
  const notice = (await store.history(room.id)).messages.find(m => m.body.startsWith('Chain paused: followup_time_limit'));
  expect(notice?.body).toContain('more than 30 minutes ago');
  // Continue grants a new window: the waiting follow-up runs.
  await store.continueChain(room.id, paused.id, 'continue-window');
  expect((await store.listChains(room.id))[0]).toMatchObject({status: 'active'});
  expect(await store.claim()).not.toBeNull();
});

it('lets the owner record billing; new agents are not metered unless priced, and connectors never receive billing', async () => {
  const {agent} = await chatRoom({});
  expect(agent).toMatchObject({billing: 'unknown', estimatedHourlyUsd: null});
  const priced = await store.createModel({name: 'API agent', providerRef: 'mock', model: 'b', estimatedRunCostUsd: 0.2});
  expect(priced.billing).toBe('metered');
  expect(await store.updateModel(agent.id, {billing: 'metered', estimatedHourlyUsd: 3})).toMatchObject({billing: 'metered', estimatedHourlyUsd: 3});
  // Another mode drops the hourly estimate: it only prices metered agents.
  expect(await store.updateModel(agent.id, {billing: 'subscription'})).toMatchObject({billing: 'subscription', estimatedHourlyUsd: null});
  expect(await store.updateModel(agent.id, {billing: 'own_hardware'})).toMatchObject({billing: 'own_hardware'});
  const runner = agent.executionTarget.slice(7);
  const registered = await runners.register(runner, {protocol: 'v1', software:testSoftware, features: [...FEATURES], instances: [{id: agent.id, capabilities: chatCapabilities}], repositoryBindings: []});
  expect(registered.instances[0]).not.toHaveProperty('billing');
  expect(registered.instances[0]).not.toHaveProperty('estimatedHourlyUsd');
});

it('counts only metered agents against the room cost limit, and has none unless the owner sets one', async () => {
  // A subscription agent reports $5 against a $1 limit: nothing pauses.
  const flat = await chatRoom({maxChainCostUsd: 1});
  await store.updateModel(flat.agent.id, {billing: 'subscription'});
  await store.postMessage(flat.room.id, '@alpha Draft the flyer', 'flat');
  await reply([followUp('beta')], 5);
  expect((await store.listChains(flat.room.id))[0]).toMatchObject({status: 'active', spentUsd: 0});
  await reply([], 5);
  expect((await store.listChains(flat.room.id))[0]?.status).toBe('completed');
  // A metered agent reporting $1.50 against the same limit pauses the chain.
  const metered = await chatRoom({maxChainCostUsd: 1});
  await store.updateModel(metered.agent.id, {billing: 'metered'});
  await store.postMessage(metered.room.id, '@alpha Draft the flyer', 'metered');
  await reply([followUp('beta')], 1.5);
  expect(await store.claim()).toBeNull();
  expect((await store.listChains(metered.room.id))[0]).toMatchObject({status: 'paused', reason: 'cost_overrun', spentUsd: 1.5});
  // Without a cost limit (the default) a metered agent is limited by time and replies only.
  const open = await chatRoom({});
  expect(open.room.limits.maxChainCostUsd).toBeNull();
  await store.updateModel(open.agent.id, {billing: 'metered'});
  await store.postMessage(open.room.id, '@alpha Draft the flyer', 'open');
  await reply([followUp('beta')], 50);
  expect(await store.claim()).not.toBeNull();
});

it('lets a subscription agent reply after a metered agent passed the room cost limit, and holds the next metered call', async () => {
  const room = await store.createRoom({title: 'Food drive', mode: 'collaborative', limits: {maxChainCostUsd: 1}});
  const metered = await store.createModel({name: 'API organiser', providerRef: 'mock', model: 'a'});
  const flat = await store.createModel({name: 'Subscription organiser', providerRef: 'mock', model: 'b'});
  await store.updateModel(metered.id, {billing: 'metered'});
  await store.updateModel(flat.id, {billing: 'subscription'});
  await store.addParticipant(room.id, {modelId: metered.id, handle: 'alpha', displayName: 'Alpha', position: 0});
  await store.addParticipant(room.id, {modelId: flat.id, handle: 'beta', displayName: 'Beta', position: 1});
  await store.postMessage(room.id, '@alpha Draft the flyer', 'mixed');
  // The metered agent reports $1.50 against the $1 limit and asks the subscription agent.
  expect((await reply([followUp('beta')], 1.5)).model.id).toBe(metered.id);
  expect((await store.listChains(room.id))[0]).toMatchObject({status: 'active'});
  // The subscription agent still replies, and asks the metered agent again.
  expect((await reply([followUp('alpha')])).model.id).toBe(flat.id);
  // That metered call is held: the chain pauses for the owner.
  expect(await store.claim()).toBeNull();
  expect((await store.listChains(room.id))[0]).toMatchObject({status: 'paused', reason: 'cost_overrun'});
});

it.each(['metered', 'subscription'] as const)('holds only the metered reply after a cost overrun when the %s connector asks first', async first => {
  const room = await store.createRoom({title: 'Food drive', mode: 'collaborative', limits: {maxChainCostUsd: 1}});
  const metered = await store.createModel({name: 'API organiser', providerRef: 'mock', model: 'a'});
  const flat = await store.createModel({name: 'Subscription organiser', providerRef: 'mock', model: 'b'});
  await store.updateModel(metered.id, {billing: 'metered'});
  await store.updateModel(flat.id, {billing: 'subscription'});
  await store.addParticipant(room.id, {modelId: metered.id, handle: 'alpha', displayName: 'Alpha', position: 0});
  await store.addParticipant(room.id, {modelId: flat.id, handle: 'beta', displayName: 'Beta', position: 1});
  await store.addParticipant(room.id, {modelId: metered.id, handle: 'gamma', displayName: 'Gamma', position: 2});
  const runnerOf = (m: typeof metered) => m.executionTarget.slice(7);
  for (const m of [metered, flat]) await runners.register(runnerOf(m), {protocol: 'v1', software:testSoftware, features: [...FEATURES], instances: [{id: m.id, capabilities: chatCapabilities}], repositoryBindings: []});
  await store.postMessage(room.id, '@alpha Draft the flyer', `mixed-${first}`);
  // The metered agent reports $1.50 against the $1 limit and invites a metered and a subscription agent.
  const start = (await runners.claim(runnerOf(metered), randomUUID())).work!;
  await runners.complete(runnerOf(metered), CompletePost.parse({runId: start.lease.runId, fencingToken: start.lease.fencingToken, status: 'succeeded', text: 'Synthetic reply', replyRequests: [followUp('gamma'), followUp('beta')], usage: {costUsd: 1.5}}));
  // Whichever connector asks first, the metered reply waits and the subscription reply runs.
  if (first === 'metered') expect((await runners.claim(runnerOf(metered), randomUUID())).work).toBeNull();
  const reply = (await runners.claim(runnerOf(flat), randomUUID())).work!;
  expect(reply.instance.id).toBe(flat.id);
  expect((await runners.claim(runnerOf(metered), randomUUID())).work).toBeNull();
  await runners.complete(runnerOf(flat), CompletePost.parse({runId: reply.lease.runId, fencingToken: reply.lease.fencingToken, status: 'succeeded', text: 'Synthetic reply', usage: null}));
  // Only the metered reply is left: the chain pauses for the owner.
  const paused = (await store.listChains(room.id))[0]!;
  expect(paused).toMatchObject({status: 'paused', reason: 'cost_overrun'});
  expect((await runners.claim(runnerOf(metered), randomUUID())).work).toBeNull();
  // Continue grants a new allowance: the held metered reply runs, once.
  await store.continueChain(room.id, paused.id, `continue-${first}`);
  const held = (await runners.claim(runnerOf(metered), randomUUID())).work!;
  expect(held.instance.id).toBe(metered.id);
  await runners.complete(runnerOf(metered), CompletePost.parse({runId: held.lease.runId, fencingToken: held.lease.fencingToken, status: 'succeeded', text: 'Synthetic reply', usage: {costUsd: 0.1}}));
  expect((await runners.claim(runnerOf(metered), randomUUID())).work).toBeNull();
  expect((await store.listChains(room.id))[0]?.status).toBe('completed');
});

it.each([
  {name: 'cost reaches the limit exactly', spent: 1, estimate: undefined, offline: false, reason: 'cost_limit'},
  {name: 'the next call\'s estimate would pass the limit', spent: 0.75, estimate: 0.5, offline: false, reason: 'cost_limit'},
  {name: 'the subscription reply is skipped as offline', spent: 1.5, estimate: undefined, offline: true, reason: 'cost_overrun'},
] as const)('pauses a chain left with only held metered replies when $name, and Continue runs them once', async ({spent, estimate, offline, reason}) => {
  const room = await store.createRoom({title: 'Food drive', mode: 'collaborative', limits: {maxChainCostUsd: 1}});
  const metered = await store.createModel({name: 'API organiser', providerRef: 'mock', model: 'a', ...estimate ? {estimatedRunCostUsd: estimate} : {}});
  const flat = await store.createModel({name: 'Subscription organiser', providerRef: 'mock', model: 'b'});
  await store.updateModel(metered.id, {billing: 'metered'});
  await store.updateModel(flat.id, {billing: 'subscription'});
  await store.addParticipant(room.id, {modelId: metered.id, handle: 'alpha', displayName: 'Alpha', position: 0});
  await store.addParticipant(room.id, {modelId: flat.id, handle: 'beta', displayName: 'Beta', position: 1});
  await store.addParticipant(room.id, {modelId: metered.id, handle: 'gamma', displayName: 'Gamma', position: 2});
  const runnerOf = (m: typeof metered) => m.executionTarget.slice(7);
  for (const m of [metered, flat]) await runners.register(runnerOf(m), {protocol: 'v1', software:testSoftware, features: [...FEATURES], instances: [{id: m.id, capabilities: chatCapabilities}], repositoryBindings: []});
  await store.postMessage(room.id, '@alpha Draft the flyer', randomUUID());
  const start = (await runners.claim(runnerOf(metered), randomUUID())).work!;
  await runners.complete(runnerOf(metered), CompletePost.parse({runId: start.lease.runId, fencingToken: start.lease.fencingToken, status: 'succeeded', text: 'Synthetic reply', replyRequests: [followUp('gamma'), followUp('beta')], usage: {costUsd: spent}}));
  // The metered connector asks first: its reply is held, as the subscription reply can still run.
  expect((await runners.claim(runnerOf(metered), randomUUID())).work).toBeNull();
  if (offline) {
    // The subscription agent is gone long enough for its reply to be skipped.
    await pool.query("UPDATE runs SET created_at=now()-interval '1 hour' WHERE room_id=$1 AND status='queued'", [room.id]);
    await pool.query("UPDATE runners SET last_heartbeat=now()-interval '1 hour' WHERE id=$1", [runnerOf(flat)]);
    await store.skipOffline();
  } else {
    const reply = (await runners.claim(runnerOf(flat), randomUUID())).work!;
    expect(reply.instance.id).toBe(flat.id);
    await runners.complete(runnerOf(flat), CompletePost.parse({runId: reply.lease.runId, fencingToken: reply.lease.fencingToken, status: 'succeeded', text: 'Synthetic reply', usage: null}));
  }
  // Only the held metered reply is left: the chain pauses for the owner.
  const paused = (await store.listChains(room.id))[0]!;
  expect(paused).toMatchObject({status: 'paused', reason});
  expect((await runners.claim(runnerOf(metered), randomUUID())).work).toBeNull();
  // Continue releases it, once.
  await store.continueChain(room.id, paused.id, randomUUID());
  const held = (await runners.claim(runnerOf(metered), randomUUID())).work!;
  expect(held.instance.id).toBe(metered.id);
  await runners.complete(runnerOf(metered), CompletePost.parse({runId: held.lease.runId, fencingToken: held.lease.fencingToken, status: 'succeeded', text: 'Synthetic reply', usage: {costUsd: 0.1}}));
  expect((await runners.claim(runnerOf(metered), randomUUID())).work).toBeNull();
  expect((await store.listChains(room.id))[0]?.status).toBe('completed');
});

it('sends connectors limits in the shape released connectors accept', async () => {
  const {room, agent} = await chatRoom({maxChainMinutes: 45});
  const runner = agent.executionTarget.slice(7);
  await runners.register(runner, {protocol: 'v1', software:testSoftware, features: [...FEATURES], instances: [{id: agent.id, capabilities: chatCapabilities}], repositoryBindings: []});
  await store.postMessage(room.id, '@alpha Draft the flyer', 'shape');
  const work = (await runners.claim(runner, randomUUID())).work!;
  expect(work.limits).not.toHaveProperty('maxChainMinutes');
  expect(work.limits.maxChainCostUsd).toBe(100);
  expect(Object.keys(work.limits).sort()).toEqual(['maxAttachmentMb', 'maxChainCostUsd', 'maxChainSeconds', 'maxFollowups', 'maxInputTokens', 'maxInvocations', 'maxOutputTokens', 'maxRunSeconds']);
  expect(() => RunnerWork.parse(work)).not.toThrow();
});

// Work items and plans.
async function workRoom() {
  const room = await store.createRoom({title: 'Food drive', mode: 'collaborative', limits: {}});
  const a = await store.createModel({name: 'Maker', providerRef: 'mock', model: 'a'}), b = await store.createModel({name: 'Reviewer', providerRef: 'mock', model: 'b'});
  const maker = await store.addParticipant(room.id, {modelId: a.id, handle: 'maker', displayName: 'Maker', position: 0});
  const reviewer = await store.addParticipant(room.id, {modelId: b.id, handle: 'reviewer', displayName: 'Reviewer', position: 1});
  for (const m of [a, b]) await runners.register(m.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: [...FEATURES], instances: [{id: m.id, capabilities: chatCapabilities}], repositoryBindings: []});
  return {room, a, b, maker, reviewer};
}
const spec = (makerId: string, reviewerId: string, title: string, limits = {}) => WorkItemCreate.parse({title, brief: `${title} for the food drive.`, acceptance: ['Volunteers can follow it'], makerId, reviewerIds: [reviewerId], limits});
const claim = async (target: string) => (await runners.claim(target.slice(7), randomUUID())).work;
/**
 * Ends a turn with its result, as if it ran for `minutes` and the agent reported `costUsd`. The next turn
 * starts when the run completes, so both are in place before that.
 */
async function turn(w: RemoteWork, result: TurnResultInput, {minutes = 0, costUsd}: {minutes?: number; costUsd?: number} = {}) {
  const runner = w.instance.executionTarget.slice(7);
  if (minutes) await pool.query('UPDATE runs SET started_at=started_at-make_interval(mins=>$2) WHERE id=$1', [w.lease.runId, minutes]);
  await runners.event(runner, EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result}}));
  await runners.complete(runner, CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic turn reply', usage: costUsd === undefined ? null : {costUsd}}));
}
const ready: TurnResultInput = {type: 'ready_for_review', summary: 'Flyer drafted.', checks: 'Read it through.', outputs: []};
const changes: TurnResultInput = {type: 'verdict', verdict: 'changes_requested', summary: 'Add the drop-off times.', findings: [{severity: 'medium', description: 'Drop-off times are missing.', location: '', repeated: false}], outputs: []};

it('shows cost per item with estimates for metered agents, and a cost limit counts metered agents only', async () => {
  const {room, a, b, maker, reviewer} = await workRoom();
  // The maker is metered at an estimated $6 per hour and reports nothing; the reviewer is on a subscription and reports $2.
  await store.updateModel(a.id, {billing: 'metered', estimatedHourlyUsd: 6});
  await store.updateModel(b.id, {billing: 'subscription'});
  const item = await store.work.create(room.id, spec(maker.id, reviewer.id, 'Draft the flyer', {costUsd: 1}));
  const make = (await claim(a.executionTarget))!;
  await turn(make, ready, {minutes: 5});
  const review = (await claim(b.executionTarget))!;
  await turn(review, changes, {minutes: 1, costUsd: 2});
  const used = (await store.work.get(item.id)).item.used;
  // $0.50 estimated for 5 minutes at $6/h, plus the $2 the reviewer reported.
  expect(used.costUsd).toBeCloseTo(2.5);
  expect(used.estimatedUsd).toBeCloseTo(0.5);
  expect(used.meteredUsd).toBeCloseTo(0.5);
  expect(used.unpricedRuns).toBe(0);
  // The item's $1 cost limit is not reached by the subscription's $2; the maker's next turn starts.
  const again = await claim(a.executionTarget);
  expect(again?.task?.work).toMatchObject({role: 'maker', round: 2});
  await turn(again!, ready, {minutes: 6});
  // Now the metered maker has used 11 minutes, $1.10. The reviewer is not metered: the cost limit does not hold
  // its turn. An agent whose billing is not known reports nothing: its runs are counted as unpriced.
  await store.updateModel(b.id, {billing: 'unknown'});
  const unpriced = (await claim(b.executionTarget))!;
  expect(unpriced.task?.work).toMatchObject({role: 'reviewer', round: 2});
  await turn(unpriced, changes);
  expect((await store.work.get(item.id)).item.used.unpricedRuns).toBe(1);
  // The metered maker's next turn waits for the owner.
  expect(await claim(a.executionTarget)).toBeNull();
  const limited = (await store.work.get(item.id)).item;
  expect(limited).toMatchObject({state: 'waiting_for_you', pending: {kind: 'limit'}});
  expect(limited.pending?.detail).toContain('cost limit for metered agents ($1)');
  await store.work.extend(item.id, {costUsd: 10});
  expect((await claim(a.executionTarget))?.task?.work).toMatchObject({role: 'maker', round: 3});
});

it('does not hold agents that are not metered for a cost limit, even one of $0', async () => {
  const {room, a, b, maker, reviewer} = await workRoom();
  await store.updateModel(a.id, {billing: 'subscription'});
  await store.updateModel(b.id, {billing: 'own_hardware'});
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Food drive', limits: {costUsd: 0}, items: [spec(maker.id, reviewer.id, 'Draft the flyer', {costUsd: 0})]});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  const make = (await claim(a.executionTarget))!;
  expect(make.task?.work).toMatchObject({role: 'maker'});
  await turn(make, ready, {costUsd: 4});
  expect((await claim(b.executionTarget))?.task?.work).toMatchObject({role: 'reviewer'});
  expect((await store.work.plans.get(plan.id)).state).toBe('running');
});

it('pauses a plan whose time allowance is used up, holds its next turn, and continues when the owner extends it', async () => {
  const {room, a, b, maker, reviewer} = await workRoom();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Food drive', limits: {seconds: 600}, items: [spec(maker.id, reviewer.id, 'Draft the flyer'), spec(maker.id, reviewer.id, 'Plan the routes')]});
  expect(plan.limits).toEqual({seconds: 600, costUsd: null});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  const make = (await claim(a.executionTarget))!;
  // The plan's allowance caps the turn: ten minutes, not the item's two hours.
  expect(Date.parse(make.deadlineAt) - Date.now()).toBeLessThanOrEqual(600_000);
  await turn(make, ready, {minutes: 11});
  // The reviewer's turn does not start: the plan used its ten minutes.
  expect(await claim(b.executionTarget)).toBeNull();
  const paused = await store.work.plans.get(plan.id);
  expect(paused).toMatchObject({state: 'paused', waitingFor: 'paused', totals: {seconds: expect.any(Number)}});
  expect(paused.totals.seconds).toBeGreaterThanOrEqual(660);
  expect(paused.briefing).toMatchObject({reason: 'plan_limit'});
  expect(paused.decision?.options.map(o => o.action)).toEqual(['extend', 'stop']);
  const item = (await store.work.get(paused.items[0]!.workItemId!)).item;
  expect(item).toMatchObject({state: 'queued', stage: 'make'});
  // Resuming without more allowance pauses again at once.
  await store.work.plans.control(plan.id, 'resume');
  expect(await claim(b.executionTarget)).toBeNull();
  expect((await store.work.plans.get(plan.id)).state).toBe('paused');
  // Extending continues the plan: the held review starts.
  const extended = await store.work.plans.extend(plan.id, {seconds: 3600});
  expect(extended).toMatchObject({state: 'running', limits: {seconds: 3600}});
  expect((await claim(b.executionTarget))?.task?.work).toMatchObject({role: 'reviewer'});
  expect((await store.history(room.id)).messages.some(m => m.body.includes('changed the plan\'s allowance: execution time 10 min → 1 h'))).toBe(true);
});

it('applies a plan cost limit to metered agents only, and starts no new item once it is used up', async () => {
  const {room, a, b, maker, reviewer} = await workRoom();
  await store.updateModel(a.id, {billing: 'metered'});
  await store.updateModel(b.id, {billing: 'subscription'});
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Food drive', limits: {costUsd: 1}, items: [spec(maker.id, reviewer.id, 'Draft the flyer'), spec(maker.id, reviewer.id, 'Plan the routes')]});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await turn((await claim(a.executionTarget))!, ready, {costUsd: 0.4});
  // The subscription reviewer's $3 does not count.
  await turn((await claim(b.executionTarget))!, {type: 'verdict', verdict: 'approve', summary: 'Clear.', findings: [], outputs: []}, {costUsd: 3});
  const running = await store.work.plans.get(plan.id);
  expect(running.totals).toMatchObject({costUsd: 3.4, meteredUsd: 0.4});
  expect(running.state).toBe('running');
  // The metered maker reports $0.80 more on the next turn: $1.20 passes the plan's $1 limit.
  const first = running.items[0]!.workItemId!;
  await store.work.decide(first, 'send_back', 'Add the drop-off times.');
  await turn((await claim(a.executionTarget))!, ready, {costUsd: 0.8});
  // The subscription reviewer is not held by the cost limit.
  await turn((await claim(b.executionTarget))!, changes);
  // The metered maker is: the plan pauses for the owner.
  expect(await claim(a.executionTarget)).toBeNull();
  const paused = await store.work.plans.get(plan.id);
  expect(paused).toMatchObject({state: 'paused', briefing: {reason: 'plan_limit'}});
  expect(paused.pending).toContain('cost limit for metered agents ($1)');
  // Clearing the cost limit continues the plan, and a later stop does not bring it back.
  const cleared = await store.work.plans.extend(plan.id, {costUsd: null});
  expect(cleared).toMatchObject({state: 'running', limits: {costUsd: null}});
  await turn((await claim(a.executionTarget))!, ready, {costUsd: 2});
  expect((await claim(b.executionTarget))?.task?.work).toMatchObject({role: 'reviewer'});
  expect((await store.work.plans.get(plan.id)).limits.costUsd).toBeNull();
});

it('holds a queued metered turn once the plan\'s cost limit is used up, and runs it once after Extend', async () => {
  const {room, a, b, maker, reviewer} = await workRoom();
  await store.updateModel(a.id, {billing: 'metered'});
  await store.updateModel(b.id, {billing: 'subscription'});
  // The second item allows one turn: a turn held before it started must not use it up.
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Food drive', limits: {costUsd: 1}, items: [spec(maker.id, reviewer.id, 'Draft the flyer'), spec(maker.id, reviewer.id, 'Plan the routes', {turns: 1})]});
  await store.work.plans.updateItem(plan.id, plan.items[1]!.id, {independent: true});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  // Both metered makers are queued; the first reports $1, the plan's whole cost limit.
  const first = (await claim(a.executionTarget))!;
  await turn(first, ready, {costUsd: 1});
  // The second maker's queued turn does not start: the plan pauses for the owner.
  expect(await claim(a.executionTarget)).toBeNull();
  const paused = await store.work.plans.get(plan.id);
  expect(paused).toMatchObject({state: 'paused', briefing: {reason: 'plan_limit'}});
  expect(paused.pending).toContain('cost limit for metered agents ($1)');
  const second = paused.items[1]!.workItemId!;
  expect((await store.work.get(second)).item).toMatchObject({state: 'queued', stage: 'make', used: {turns: 0}});
  // The subscription reviewer of the first item is not held.
  const review = (await claim(b.executionTarget))!;
  expect(review.task?.work).toMatchObject({role: 'reviewer'});
  await turn(review, {type: 'verdict', verdict: 'approve', summary: 'Clear.', findings: [], outputs: []});
  // Raising the limit runs the held turn, once.
  await store.work.plans.extend(plan.id, {costUsd: 5});
  const again = (await claim(a.executionTarget))!;
  expect(again.task?.work).toMatchObject({role: 'maker', round: 1});
  expect((await store.work.get(second)).item.state).toBe('working');
  expect(await claim(a.executionTarget)).toBeNull();
});

it('pauses the plan when a turn is cut off at the plan\'s deadline, and runs the turn again on Extend', async () => {
  const {room, a, b, maker, reviewer} = await workRoom();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Food drive', limits: {seconds: 60}, items: [spec(maker.id, reviewer.id, 'Draft the flyer')]});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  const make = (await claim(a.executionTarget))!;
  expect(Date.parse(make.deadlineAt) - Date.now()).toBeLessThanOrEqual(60_000);
  // The turn reaches its deadline: the connector learns it at its heartbeat, cancels, and reports the cancellation.
  const runner = a.executionTarget.slice(7);
  await pool.query("UPDATE runs SET started_at=started_at-interval '60 seconds',deadline_at=now()-interval '1 millisecond' WHERE id=$1", [make.lease.runId]);
  const control = await runners.control(runner, {runnerId: runner, leases: [{runId: make.lease.runId, fencingToken: make.lease.fencingToken}]});
  expect(control.cancellations).toContain(make.lease.runId);
  await runners.complete(runner, CompletePost.parse({runId: make.lease.runId, fencingToken: make.lease.fencingToken, status: 'cancelled', errorCode: 'server_cancelled'}));
  const paused = await store.work.plans.get(plan.id);
  expect(paused).toMatchObject({state: 'paused', briefing: {reason: 'plan_limit'}});
  expect((await store.work.get(paused.items[0]!.workItemId!)).item).toMatchObject({state: 'queued', stage: 'make'});
  expect(await claim(b.executionTarget)).toBeNull();
  // Extend runs the interrupted turn again.
  await store.work.plans.extend(plan.id, {seconds: 600});
  expect((await claim(a.executionTarget))?.task?.work).toMatchObject({role: 'maker', round: 1});
});

it('gives a turn queued in a plan only the time its other items have not used or been given', async () => {
  const {room, a, b, maker, reviewer} = await workRoom();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Food drive', limits: {seconds: 600}, items: [spec(maker.id, reviewer.id, 'Draft the flyer'), spec(reviewer.id, maker.id, 'Plan the routes')]});
  await store.work.plans.updateItem(plan.id, plan.items[1]!.id, {independent: true});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  const first = (await claim(a.executionTarget))!;
  // The first item's turn has run for 7.5 minutes; its deadline holds the 2.5 minutes left.
  await pool.query("UPDATE runs SET started_at=clock_timestamp()-interval '450 seconds',deadline_at=clock_timestamp()+interval '150 seconds' WHERE id=$1", [first.lease.runId]);
  // The second item's maker waits while the first turn runs.
  expect(await claim(b.executionTarget)).toBeNull();
  // Once the first turn ends after 7.5 minutes, the second gets what is left, not the plan's full ten minutes.
  await pool.query("UPDATE runs SET deadline_at=clock_timestamp()+interval '1 day' WHERE id=$1", [first.lease.runId]);
  await turn(first, ready);
  const second = (await claim(b.executionTarget))!;
  expect(second.task?.work).toBeTruthy();
  expect(Date.parse(second.deadlineAt) - Date.now()).toBeLessThanOrEqual(151_000);
  expect(Date.parse(second.deadlineAt) - Date.now()).toBeGreaterThan(140_000);
});
