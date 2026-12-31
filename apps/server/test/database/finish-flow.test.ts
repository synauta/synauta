// SPDX-License-Identifier: AGPL-3.0-only
// Q2 Integrating accepted items from the room: an accepted item with a finish target gets one finish turn for an
// agent whose connector reports integrations. The agent integrates the reviewed commit into the target with its
// own tools and reports a structured integration; the item completes only when that integration is valid and no
// required check blocks. Synauta records what the agent reported and runs no Git.
import {legacyPlan} from './legacy-plan.js';
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, WorkItemCreate, type Feature, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ON_REVIEW, ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Finish flow test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

const CURRENT: Feature[] = ['task-handoff', 'execution-timing', 'dispatch', 'work-planning', 'criteria-status', 'external-checks', 'check-gates', 'finish-integration'];
const OLDER: Feature[] = CURRENT.filter(f => f !== 'finish-integration');
const REPO = 'example/fair';
const TARGET = {kind: 'repository', repository: REPO, branch: 'next'} as const;
const FINISH = 'Merge the accepted branch into next and report the checks.';
async function setup(maker: Feature[] = CURRENT) {
  const room = await store.createRoom({title: 'Fair website', mode: 'collaborative', limits: {}});
  const a = await store.createModel({name: 'Builder', providerRef: 'mock', model: 'a'}), b = await store.createModel({name: 'Checker', providerRef: 'mock', model: 'b'});
  const makerSeat = await store.addParticipant(room.id, {modelId: a.id, handle: 'builder', displayName: 'Builder', position: 0});
  const reviewer = await store.addParticipant(room.id, {modelId: b.id, handle: 'checker', displayName: 'Checker', position: 1});
  const register = (target: string, id: string, features: Feature[]) => runners.register(target.slice(7), {protocol: 'v1', software:testSoftware, features, instances: [{id, capabilities: chatCapabilities}], repositoryBindings: []});
  await register(a.executionTarget, a.id, maker);
  await register(b.executionTarget, b.id, CURRENT);
  const spec = (extra: object = {}) => WorkItemCreate.parse({title: 'Publish the fair page', brief: 'A page for the fair.', acceptance: ['The page builds'], makerId: makerSeat.id, reviewerIds: [reviewer.id], finishInstruction: FINISH, finishTarget: TARGET, ...extra});
  return {room, a, b, maker: makerSeat, reviewer, spec, register};
}
const claim = async (target: string) => (await runners.claim(target.slice(7), randomUUID())).work!;
const submitAs = async (target: string, w: RemoteWork, result: object, sequence = 1) => runners.event(target.slice(7), EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence, event: {type: 'turn_result', result: result as TurnResultInput}}));
const submit = (w: RemoteWork, result: object, sequence = 1) => submitAs(w.instance.executionTarget, w, result, sequence);
const complete = (w: RemoteWork) => runners.complete(w.instance.executionTarget.slice(7), CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic reply'}));
async function turn(w: RemoteWork, result: object) { await submit(w, result); await complete(w); }
const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
/** Observation times within the last hour, from one fixed start so repeated calls agree. */
const START = Date.now() - 60 * 60000;
const at = (minutes: number) => new Date(START + minutes * 60000).toISOString();
const PR = {kind: 'pull_request', url: 'https://example.com/fair/pull/7'};
const BRANCH = {kind: 'branch', repository: REPO, branch: 'work/fair'};
const ON_A = {kind: 'commit', repository: REPO, branch: 'work/fair', commit: A};
const check = (name: string, status: string, minute: number, revision = A, output = 1) => ({output, name, status, observedAt: at(minute), revision, ...status === 'failing' ? {summary: 'Two tests failed.'} : {}});
const ready = {type: 'ready_for_review', summary: 'Built.', checks: 'All tests pass locally.', outputs: [PR, BRANCH, ON_A], externalChecks: [check('CI / test', 'passing', 1)]};
const approve = {type: 'verdict', verdict: 'approve', summary: 'Fine.', findings: [], outputs: [PR, BRANCH, ON_A], criteria: [{criterion: 1, status: 'met', reason: 'Built.'}], externalChecks: [check('CI / test', 'passing', 2)]};
const integration = (over: object = {}) => ({target: TARGET, sourceBranch: 'work/fair', sourceRevision: A, integratedRevision: C, method: 'merge', pullRequest: PR.url, ...over});
const merged = (over: object = {}, checks: object[] = [check('CI / test', 'passing', 10, C)]) => ({type: 'ready_for_review', summary: 'Merged into next.', checks: 'Checks run on next.',
  outputs: [{kind: 'commit', repository: REPO, branch: 'next', commit: C}], externalChecks: checks, integration: integration(over)});
const item = async (id: string) => (await store.work.get(id)).item;
const finishTurns = async (id: string) => (await pool.query<{state: string}>("SELECT state FROM work_turns WHERE work_item_id=$1 AND stage='finish' ORDER BY created_at", [id])).rows.map(r => r.state);
/** An item made, reviewed and waiting for the owner to accept. */
async function reviewed(s: Awaited<ReturnType<typeof setup>>, extra: object = {}) {
  const created = await store.work.create(s.room.id, s.spec(extra));
  await turn(await claim(s.a.executionTarget), ready);
  await turn(await claim(s.b.executionTarget), approve);
  expect((await item(created.id)).state).toBe('ready_for_you');
  return created.id;
}

it('starts one finish turn on acceptance, pinned to the reviewed commit, and completes on a valid integration whose checks pass', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  let view = await item(id);
  // The finish turn waits for its agent to claim it; the item is not completed.
  expect(view).toMatchObject({state: 'queued', stage: 'finish', finishTarget: TARGET, acceptedRevision: A, outcome: null});
  expect(await finishTurns(id)).toEqual(['open']);
  // Accepting again, or a replayed acceptance, starts no second finish.
  await expect(store.work.decide(id, 'accept', '')).rejects.toMatchObject({code: 'work_decision_not_allowed'});
  expect(await finishTurns(id)).toEqual(['open']);
  const finish = await claim(s.a.executionTarget);
  // The agent is told where and what to integrate, and never into main.
  expect(finish.task?.work).toMatchObject({stage: 'finish', finish: {target: TARGET, sourceBranch: 'work/fair', acceptedRevision: A, sources: [{branch: 'work/fair', revision: A, passing: ['CI / test']}], requiredChecks: ['CI / test']}});
  const request = (await pool.query<{body: string}>("SELECT body FROM messages WHERE room_id=$1 AND body LIKE 'Task: %finish %' ORDER BY seq DESC LIMIT 1", [s.room.id])).rows[0]!.body;
  expect(request).toContain(`Finish target: ${REPO}, branch next.`);
  expect(request).toContain(`Integrate the accepted branch work/fair at commit ${A} into next`);
  expect(request).toContain('Never push to or merge into main.');
  // Authorization: another agent's connector cannot report this finish.
  await expect(submitAs(s.b.executionTarget, finish, merged())).rejects.toBeTruthy();
  expect((await pool.query("SELECT result FROM work_turns WHERE work_item_id=$1 AND stage='finish'", [id])).rows[0]!.result).toBeNull();
  // Duplicate delivery: the same event delivered twice, and the same result sent again, are recorded once;
  // a different result for the same turn is refused.
  await submit(finish, merged());
  await submit(finish, merged());
  await submit(finish, merged(), 2);
  await expect(submit(finish, merged({method: 'squash'}), 3)).rejects.toMatchObject({code: 'turn_result_already_recorded'});
  await complete(finish);
  view = await item(id);
  expect(view).toMatchObject({state: 'accepted', outcome: 'completed', integration: {target: TARGET, sourceRevision: A, integratedRevision: C, method: 'merge', pullRequest: PR.url}});
  expect(await finishTurns(id)).toEqual(['done']);
  const events = (await pool.query<{type: string; detail: Record<string, unknown>}>("SELECT type,detail FROM work_events WHERE work_item_id=$1 AND type IN ('finish_pinned','integrated') ORDER BY created_at", [id])).rows;
  expect(events).toEqual([{type: 'finish_pinned', detail: {sources: [{branch: 'work/fair', revision: A, passing: ['CI / test'], reviewed: [expect.objectContaining({name: 'CI / test', passed: true, status: 'passing', reportedBy: 'reviewer'})]}], requiredChecks: ['CI / test']}}, expect.objectContaining({type: 'integrated', detail: expect.objectContaining({integratedRevision: C, sourceRevision: A})})]);
  // The room sees the structured result.
  const messages = (await pool.query<{body: string}>("SELECT body FROM messages WHERE room_id=$1 ORDER BY seq", [s.room.id])).rows.map(r => r.body).join('\n');
  expect(messages).toContain(`Finish target: ${REPO}, branch next`);
});

it('refuses a finish result that does not integrate the reviewed commit into the target, and tells the agent why', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  const finish = await claim(s.a.executionTarget);
  const refused = async (result: object, problem: RegExp) => { await expect(submit(finish, result)).rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringMatching(problem)}}); };
  const {integration: _none, ...bare} = merged(); void _none;
  await refused(bare, /report what you integrated in "integration"/);
  await refused(merged({target: {...TARGET, repository: 'example/other'}}), /the plan's target is example\/fair next/);
  await refused(merged({sourceRevision: B}), new RegExp(`integrate the reviewed work: work/fair at ${A}, not work/fair at ${B}`));
  // The reviewed commit on another branch is not the reviewed branch.
  await refused(merged({sourceBranch: 'work/other'}), new RegExp(`integrate the reviewed work: work/fair at ${A}, not work/other at ${A}`));
  await refused(merged({}, []), /run the required checks on it/);
  // The integrated commit must be an output on the target; a commit on another repository's main does not count.
  await refused({...merged(), outputs: [{kind: 'commit', repository: 'example/other', branch: 'main', commit: C}]}, /list the integrated commit in "outputs"/);
  await refused({...merged({sameTreeAsSource: true}, []), outputs: []}, /list the integrated commit in "outputs"/);
  // A check on the integrated commit only counts on that output.
  await refused({...merged(), outputs: [PR, {kind: 'commit', repository: REPO, branch: 'next', commit: C}], externalChecks: [check('CI / test', 'passing', 10, C, 1)]}, /run the required checks on it and report them in "externalChecks" for output 2/);
  await refused(merged({method: 'fast_forward'}), /a fast-forward integrates the source commit itself/);
  // main is never a target, in the result as on the item.
  await expect(submit(finish, merged({target: {...TARGET, branch: 'main'}}))).rejects.toBeTruthy();
  expect(await finishTurns(id)).toEqual(['open']);
  expect((await item(id)).state).toBe('finishing');
  // A fast-forward to the reviewed commit needs no new checks: those of the reviewed commit describe it.
  await turn(finish, {...merged({method: 'fast_forward', integratedRevision: A}, []), outputs: [{kind: 'commit', repository: REPO, branch: 'next', commit: A}]});
  expect(await item(id)).toMatchObject({state: 'accepted', outcome: 'completed', integration: {method: 'fast_forward', integratedRevision: A}});
});

it('does not complete while a required check of the integrated commit fails; retry runs the finish again', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  await turn(await claim(s.a.executionTarget), merged({}, [check('CI / test', 'failing', 10, C)]));
  let view = await item(id);
  expect(view).toMatchObject({state: 'waiting_for_you', pending: {kind: 'checks_blocking'}});
  expect(view.outcome).not.toBe('completed');
  await store.work.decide(id, 'send_back', 'Fix next.');
  const again = await claim(s.a.executionTarget);
  expect(again.task?.work).toMatchObject({stage: 'finish', finish: {acceptedRevision: A}});
  await turn(again, merged({}, [check('CI / test', 'passing', 20, C)]));
  view = await item(id);
  expect(view).toMatchObject({state: 'accepted', outcome: 'completed'});
  expect(await finishTurns(id)).toEqual(['done', 'done']);
});

it('retries a finish that was blocked or failed, keeping the pin, and never completes without an integration', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  await turn(await claim(s.a.executionTarget), {type: 'blocked', reason: 'next moved and the merge conflicts.', needed: 'A decision on the conflict.'});
  let view = await item(id);
  expect(view).toMatchObject({state: 'waiting_for_you', pending: {kind: 'blocked'}, acceptedRevision: A});
  // Accepting cannot complete an item whose finish has not integrated: the card does not offer it, and the server refuses it.
  expect(view.decision?.options.map(o => o.action)).toEqual(['answer', 'stop']);
  await expect(store.work.decide(id, 'accept', 'Looks merged to me.')).rejects.toMatchObject({code: 'work_finish_required'});
  expect(await item(id)).toMatchObject({state: 'waiting_for_you', outcome: 'blocked', integration: null});
  await store.work.decide(id, 'answer', 'Rebase is not allowed; merge and resolve the conflict in the lockfile only.');
  // A finish turn that ends without a result fails and waits for the owner; running it again starts one new turn.
  const lost = await claim(s.a.executionTarget);
  await complete(lost);
  view = await item(id);
  expect(view).toMatchObject({state: 'waiting_for_you', pending: {kind: 'turn_failed'}});
  expect(view.decision?.options.map(o => o.action)).not.toContain('accept');
  await expect(store.work.decide(id, 'accept', '')).rejects.toMatchObject({code: 'work_finish_required'});
  await store.work.decide(id, 'answer', '');
  const last = await claim(s.a.executionTarget);
  expect(last.task?.work?.finish?.acceptedRevision).toBe(A);
  await turn(last, merged());
  expect(await item(id)).toMatchObject({state: 'accepted', outcome: 'completed'});
  expect(await finishTurns(id)).toEqual(['done', 'failed', 'done']);
});

it('waits for the owner when the maker\'s connector cannot report an integration, and starts the finish once it can', async () => {
  const s = await setup(OLDER), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  let view = await item(id);
  expect(view).toMatchObject({state: 'waiting_for_you', pending: {kind: 'finish_unassigned'}});
  expect(view.pending?.detail).toContain("@builder's connector cannot report an integration yet");
  expect(view.decision?.options.map(o => o.action)).toEqual(['answer', 'stop']);
  expect(await finishTurns(id)).toEqual([]);
  // Accepting again does not complete it either.
  await store.work.decide(id, 'accept', '');
  expect(await item(id)).toMatchObject({state: 'waiting_for_you', pending: {kind: 'finish_unassigned'}});
  // The owner updates the connector and starts the finish.
  await s.register(s.a.executionTarget, s.a.id, CURRENT);
  await store.work.decide(id, 'answer', '');
  view = await item(id);
  expect(view).toMatchObject({state: 'queued', stage: 'finish'});
  await turn(await claim(s.a.executionTarget), merged());
  expect(await item(id)).toMatchObject({state: 'accepted', outcome: 'completed'});
});

it('creates one finish turn when the owner accepts twice at the same time', async () => {
  const s = await setup(), id = await reviewed(s);
  const results = await Promise.allSettled([store.work.decide(id, 'accept', ''), store.work.decide(id, 'accept', '')]);
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect(await finishTurns(id)).toEqual(['open']);
});

it('carries the target from a plan item to its work item, and a room that accepts reviewed work starts the finish', async () => {
  const s = await setup();
  await store.updateRoom(s.room.id, {authorization: ON_REVIEW});
  const plan = await legacyPlan(store.work.plans, s.room.id, {title: 'Fair', items: [s.spec()]});
  expect(plan.items[0]!.spec.finishTarget).toEqual(TARGET);
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  const id = (await store.work.plans.get(plan.id)).items[0]!.workItemId!;
  expect((await item(id)).finishTarget).toEqual(TARGET);
  await turn(await claim(s.a.executionTarget), ready);
  await turn(await claim(s.b.executionTarget), approve);
  const finish = await claim(s.a.executionTarget);
  expect(finish.task?.work).toMatchObject({stage: 'finish', finish: {target: TARGET, acceptedRevision: A}});
});

it('takes only one of the reviewed branches at its reviewed commit when the work delivered several', async () => {
  const s = await setup();
  const created = await store.work.create(s.room.id, s.spec());
  const other = {kind: 'commit', repository: REPO, branch: 'work/other', commit: B};
  await turn(await claim(s.a.executionTarget), {...ready, outputs: [PR, BRANCH, ON_A, other]});
  await turn(await claim(s.b.executionTarget), {...approve, outputs: [PR, BRANCH, ON_A, other]});
  await store.work.decide(created.id, 'accept', '');
  expect(await item(created.id)).toMatchObject({stage: 'finish', acceptedRevision: null});
  const finish = await claim(s.a.executionTarget);
  expect(finish.task?.work?.finish).toEqual({target: TARGET, sourceBranch: null, acceptedRevision: null, sources: [{branch: 'work/fair', revision: A, passing: ['CI / test']}, {branch: 'work/other', revision: B, passing: []}], requiredChecks: ['CI / test']});
  // A branch nobody reviewed, or a reviewed branch at another commit, is refused.
  const D = 'd'.repeat(40);
  await expect(submit(finish, merged({sourceBranch: 'work/third', sourceRevision: D}))).rejects.toMatchObject({code: 'finish_result_invalid'});
  await expect(submit(finish, merged({sourceBranch: 'work/other', sourceRevision: A}))).rejects.toMatchObject({code: 'finish_result_invalid'});
  await turn(finish, merged({sourceBranch: 'work/other', sourceRevision: B}));
  expect(await item(created.id)).toMatchObject({state: 'accepted', outcome: 'completed'});
});

it('keeps items without a target working as before', async () => {
  const s = await setup(), id = await reviewed(s, {finishTarget: null});
  await store.work.decide(id, 'accept', '');
  const finish = await claim(s.a.executionTarget);
  expect(finish.task?.work?.finish).toBeUndefined();
  // Without a target, a finish needs no integration; a hand-in still reports its checks again (Q2).
  await turn(finish, {type: 'ready_for_review', summary: 'Opened the pull request.', checks: '', outputs: [PR], externalChecks: [check('CI / test', 'passing', 10)]});
  expect(await item(id)).toMatchObject({state: 'accepted', outcome: 'completed', integration: null});
});

it('requires every required check on an integrated commit with a new tree', async () => {
  const s = await setup();
  const created = await store.work.create(s.room.id, s.spec());
  const both = (minute: number) => [check('CI / test', 'passing', minute), check('CI / lint', 'passing', minute)];
  await turn(await claim(s.a.executionTarget), {...ready, externalChecks: both(1)});
  await turn(await claim(s.b.executionTarget), {...approve, externalChecks: both(2)});
  await store.work.decide(created.id, 'accept', '');
  const finish = await claim(s.a.executionTarget);
  expect(finish.task?.work?.finish?.requiredChecks?.slice().sort()).toEqual(['CI / lint', 'CI / test']);
  // CI / test alone, or with an unrelated check, leaves CI / lint unread on the new commit.
  await expect(submit(finish, merged())).rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining('missing: "CI / lint"')}});
  await expect(submit(finish, merged({}, [check('CI / test', 'passing', 10, C), check('smoke', 'passing', 10, C)]))).rejects.toMatchObject({code: 'finish_result_invalid'});
  expect((await item(created.id)).state).not.toBe('accepted');
  // A claim alone cannot carry checks over in a room that asks.
  await turn(finish, merged({sameTreeAsSource: true}, []));
  expect(await item(created.id)).toMatchObject({state: 'waiting_for_you', pending: {kind:'blocked'}});
});

it('does not require a check the owner no longer requires', async () => {
  const s = await setup();
  const created = await store.work.create(s.room.id, s.spec());
  const both = (minute: number) => [check('CI / test', 'passing', minute), check('CI / lint', 'passing', minute)];
  await turn(await claim(s.a.executionTarget), {...ready, externalChecks: both(1)});
  await turn(await claim(s.b.executionTarget), {...approve, externalChecks: both(2)});
  await store.work.decide(created.id, 'accept', '');
  await store.work.setChecksNotRequired(created.id, ['CI / lint']);
  const finish = await claim(s.a.executionTarget);
  expect(finish.task?.work?.finish?.requiredChecks).toEqual(['CI / test']);
  await turn(finish, merged());
  expect(await item(created.id)).toMatchObject({state: 'accepted', outcome: 'completed'});
});

it('sends work without a reviewed branch back to the maker, and pins the branch handed in after the next review', async () => {
  const s = await setup();
  const created = await store.work.create(s.room.id, s.spec());
  await turn(await claim(s.a.executionTarget), {...ready, outputs: [PR]});
  await turn(await claim(s.b.executionTarget), {...approve, outputs: [PR]});
  await store.work.decide(created.id, 'accept', '');
  let view = await item(created.id);
  expect(view).toMatchObject({state: 'waiting_for_you', pending: {kind: 'finish_no_source'}, outcome: 'needs_you'});
  expect(view.pending?.detail).toContain('names no branch of example/fair at a full commit');
  expect(view.decision?.options.map(o => o.action)).toEqual(['send_back', 'stop']);
  expect(await finishTurns(created.id)).toEqual([]);
  // Neither accepting nor answering starts a finish; sending back starts a new round of making.
  await expect(store.work.decide(created.id, 'accept', '')).rejects.toMatchObject({code: 'work_decision_not_allowed'});
  await expect(store.work.decide(created.id, 'answer', '')).rejects.toMatchObject({code: 'work_decision_not_allowed'});
  await store.work.decide(created.id, 'send_back', 'Hand in the branch with its commit.');
  const make = await claim(s.a.executionTarget);
  expect(make.task?.work).toMatchObject({stage: 'make', round: 2});
  await turn(make, ready);
  await turn(await claim(s.b.executionTarget), approve);
  await store.work.decide(created.id, 'accept', '');
  view = await item(created.id);
  expect(view).toMatchObject({stage: 'finish', acceptedRevision: A});
  await turn(await claim(s.a.executionTarget), merged());
  expect(await item(created.id)).toMatchObject({state: 'accepted', outcome: 'completed'});
});

it('takes integration sources only from the maker\'s hand-in, not from a reviewer\'s verdict', async () => {
  const s = await setup();
  const created = await store.work.create(s.room.id, s.spec());
  const other = {kind: 'commit', repository: REPO, branch: 'work/other', commit: B};
  await turn(await claim(s.a.executionTarget), ready);
  await turn(await claim(s.b.executionTarget), {...approve, outputs: [PR, BRANCH, ON_A, other]});
  await store.work.decide(created.id, 'accept', '');
  const finish = await claim(s.a.executionTarget);
  expect(finish.task?.work?.finish?.sources.map(x => x.branch)).toEqual(['work/fair']);
  await expect(submit(finish, merged({sourceBranch: 'work/other', sourceRevision: B}))).rejects.toMatchObject({code: 'finish_result_invalid'});
});

it('carries checks over a same-tree integration only from the source commit they passed on', async () => {
  const s = await setup();
  const created = await store.work.create(s.room.id, s.spec());
  const other = {kind: 'commit', repository: REPO, branch: 'work/other', commit: B};
  // CI / test passed on A only.
  await turn(await claim(s.a.executionTarget), {...ready, outputs: [PR, BRANCH, ON_A, other]});
  await turn(await claim(s.b.executionTarget), {...approve, outputs: [PR, BRANCH, ON_A, other]});
  await store.work.decide(created.id, 'accept', '');
  const finish = await claim(s.a.executionTarget);
  await expect(submit(finish, merged({sourceBranch: 'work/other', sourceRevision: B, sameTreeAsSource: true}, []))).rejects.toMatchObject({code: 'finish_result_invalid',
    details: {problem: expect.stringContaining(`these required checks did not pass on the source commit ${B}`)}});
  await expect(submit(finish, merged({sourceBranch: 'work/other', sourceRevision: B, method: 'fast_forward', integratedRevision: B}, []))).rejects.toMatchObject({code: 'finish_result_invalid'});
  // Reading CI / test on the integrated commit completes it.
  await turn(finish, merged({sourceBranch: 'work/other', sourceRevision: B, sameTreeAsSource: true}));
  expect(await item(created.id)).toMatchObject({state: 'accepted', outcome: 'completed'});
});

it('requires a check the owner exempted before acceptance once it is required again', async () => {
  const s = await setup();
  const created = await store.work.create(s.room.id, s.spec());
  const both = (minute: number) => [check('CI / test', 'passing', minute), check('CI / lint', 'passing', minute)];
  await turn(await claim(s.a.executionTarget), {...ready, externalChecks: both(1)});
  await turn(await claim(s.b.executionTarget), {...approve, externalChecks: both(2)});
  await store.work.setChecksNotRequired(created.id, ['CI / lint']);
  await store.work.decide(created.id, 'accept', '');
  await store.work.setChecksNotRequired(created.id, []);
  const finish = await claim(s.a.executionTarget);
  expect(finish.task?.work?.finish?.requiredChecks?.slice().sort()).toEqual(['CI / lint', 'CI / test']);
  await expect(submit(finish, merged())).rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining('missing: "CI / lint"')}});
});

it('checks the integration again as it completes, against the checks required then', async () => {
  const s = await setup();
  const created = await store.work.create(s.room.id, s.spec());
  const both = (minute: number) => [check('CI / test', 'passing', minute), check('CI / lint', 'passing', minute)];
  await turn(await claim(s.a.executionTarget), {...ready, externalChecks: both(1)});
  await turn(await claim(s.b.executionTarget), {...approve, externalChecks: both(2)});
  await store.work.decide(created.id, 'accept', '');
  await store.work.setChecksNotRequired(created.id, ['CI / lint']);
  const finish = await claim(s.a.executionTarget);
  // Accepted when it is submitted, without lint; lint is required again before the turn ends.
  await submit(finish, merged());
  await store.work.setChecksNotRequired(created.id, []);
  await complete(finish);
  let view = await item(created.id);
  expect(view).toMatchObject({state: 'waiting_for_you', pending: {kind: 'blocked'}, integration: null});
  expect(view.pending?.detail).toContain('missing: "CI / lint"');
  expect(view.decision?.options.map(o => o.action)).not.toContain('accept');
  await expect(store.work.decide(created.id, 'accept', '')).rejects.toMatchObject({code: 'work_finish_required'});
  await store.work.decide(created.id, 'answer', '');
  const again = await claim(s.a.executionTarget);
  expect(again.task?.work?.carry).toContain('The previous finish result was not accepted');
  await turn(again, merged({}, [check('CI / test', 'passing', 20, C), check('CI / lint', 'passing', 20, C)]));
  view = await item(created.id);
  expect(view).toMatchObject({state: 'accepted', outcome: 'completed', integration: {integratedRevision: C}});
});

it('refuses outputs with credentials in any result, and in the finish', async () => {
  const s = await setup();
  const created = await store.work.create(s.room.id, s.spec());
  const make = await claim(s.a.executionTarget);
  await expect(submit(make, {...ready, outputs: [{kind: 'pull_request', url: 'https://example.com/fair/pull/7?token=synthetic'}, BRANCH, ON_A]}))
    .rejects.toMatchObject({code: 'outputs_invalid'});
  await turn(make, ready);
  await turn(await claim(s.b.executionTarget), approve);
  await store.work.decide(created.id, 'accept', '');
  const finish = await claim(s.a.executionTarget);
  for (const extra of [{kind: 'pull_request', url: 'https://example.com/fair/pull/7?access_token=synthetic'}, {kind: 'link', url: 'https://user:synthetic@example.com/run'},
    {kind: 'commit', repository: 'https://user:synthetic@example.com/fair.git', branch: 'next', commit: C}])
    await expect(submit(finish, {...merged(), outputs: [...merged().outputs, extra]})).rejects.toMatchObject({code: 'outputs_invalid'});
  await turn(finish, merged());
  expect(JSON.stringify((await item(created.id)).outputs)).not.toContain('synthetic');
});

/** The owner's waiver of a blocking check as the item lists it. */
const waiverOf = (v: {outputKey: string; name: string; status: 'pending' | 'passing' | 'failing' | 'cancelled' | 'unavailable' | 'not_applicable'; observedAt: string; revision: string | null}) => ({outputKey: v.outputKey, name: v.name, status: v.status, observedAt: v.observedAt, revision: v.revision});
/** Reviewed with CI / test and CI / lint passing on A, accepted, and lint exempted: a finish merges C with test failing. */
async function failingOnC(s: Awaited<ReturnType<typeof setup>>) {
  const created = await store.work.create(s.room.id, s.spec());
  const both = (minute: number) => [check('CI / test', 'passing', minute), check('CI / lint', 'passing', minute)];
  await turn(await claim(s.a.executionTarget), {...ready, externalChecks: both(1)});
  await turn(await claim(s.b.executionTarget), {...approve, externalChecks: both(2)});
  await store.work.setChecksNotRequired(created.id, ['CI / lint']);
  await store.work.decide(created.id, 'accept', '');
  await turn(await claim(s.a.executionTarget), merged({}, [check('CI / test', 'failing', 10, C)]));
  const view = await item(created.id);
  expect(view).toMatchObject({state: 'waiting_for_you', pending: {kind: 'checks_blocking'}, integration: {integratedRevision: C}});
  return {id: created.id, view};
}

it('refuses acceptance when a check required again was not read on the integrated commit, even with the reported failure waived', async () => {
  const s = await setup(), {id, view} = await failingOnC(s);
  await store.work.setChecksNotRequired(id, []);
  const now = await item(id);
  expect(now.integration).toBeNull();
  expect(now.decision?.options.map(o => o.action)).toEqual(['send_back', 'stop']);
  await expect(store.work.decide(id, 'accept', 'Test is flaky.', view.blockingChecks.map(waiverOf))).rejects.toMatchObject({code: 'work_finish_required', details: {problem: expect.stringContaining('missing: "CI / lint"')}});
  expect(await item(id)).toMatchObject({state: 'waiting_for_you', outcome: 'needs_you'});
  // Sending it back runs the finish again; reading both checks on C completes it.
  await store.work.decide(id, 'send_back', 'Read lint on next too.');
  await turn(await claim(s.a.executionTarget), merged({}, [check('CI / test', 'passing', 20, C), check('CI / lint', 'passing', 20, C)]));
  expect(await item(id)).toMatchObject({state: 'accepted', outcome: 'completed', integration: {integratedRevision: C}});
});

it('refuses acceptance when the owner swaps which check is exempted', async () => {
  const s = await setup(), {id} = await failingOnC(s);
  // Exempting test instead of lint unblocks the failure, but lint was never read on C.
  await store.work.setChecksNotRequired(id, ['CI / test']);
  expect((await item(id)).blockingChecks).toEqual([]);
  await expect(store.work.decide(id, 'accept', '')).rejects.toMatchObject({code: 'work_finish_required', details: {problem: expect.stringContaining('missing: "CI / lint"')}});
  expect((await item(id)).state).toBe('waiting_for_you');
});

it('binds completion to the latest finish attempt: a rejected retry cannot complete on an earlier integration', async () => {
  const s = await setup(), {id} = await failingOnC(s);
  await store.work.setChecksNotRequired(id, []);
  await store.work.setChecksNotRequired(id, ['CI / lint']);
  await store.work.decide(id, 'send_back', 'Fix the test.');
  // The retry reruns the checks on C, already merged (finish-recovery: it never merges the same reviewed commit again); lint is required again before the turn ends.
  const D = C;
  const retry = await claim(s.a.executionTarget);
  await submit(retry, {...merged({integratedRevision: D, reconciled: true}, [check('CI / test', 'passing', 30, D)]), outputs: [{kind: 'commit', repository: REPO, branch: 'next', commit: D}]});
  await store.work.setChecksNotRequired(id, []);
  await complete(retry);
  let view = await item(id);
  expect(view).toMatchObject({state: 'waiting_for_you', pending: {kind: 'blocked'}, integration: null});
  expect(view.decision?.options.map(o => o.action)).not.toContain('accept');
  // The earlier integration of C does not stand in for the rejected retry, with or without a note.
  await expect(store.work.decide(id, 'accept', 'Ship it.')).rejects.toMatchObject({code: 'work_finish_required', details: {problem: 'the latest finish result was not accepted'}});
  // A blocked retry after a valid integration does not complete it either.
  await store.work.decide(id, 'answer', '');
  await turn(await claim(s.a.executionTarget), {type: 'blocked', reason: 'next moved.', needed: 'A rebase decision.'});
  await expect(store.work.decide(id, 'accept', '')).rejects.toMatchObject({code: 'work_finish_required', details: {problem: 'the latest finish did not report an integration'}});
  // A corrected attempt completes, and the item shows that attempt's integration and outputs.
  await store.work.decide(id, 'answer', 'Merge again.');
  await turn(await claim(s.a.executionTarget), {...merged({integratedRevision: D}, [check('CI / test', 'passing', 40, D), check('CI / lint', 'passing', 40, D)]), outputs: [{kind: 'commit', repository: REPO, branch: 'next', commit: D}]});
  view = await item(id);
  expect(view).toMatchObject({state: 'accepted', outcome: 'completed', integration: {integratedRevision: D}});
  expect(view.outputs).toContainEqual({kind: 'commit', repository: REPO, branch: 'next', commit: D});
  expect(await finishTurns(id)).toEqual(['done', 'done', 'done', 'done']);
});
