// SPDX-License-Identifier: AGPL-3.0-only
// Q2 Reporting and recovering room-driven integration (finish-recovery): the room shows where a finish stands, a
// conflict or a changed branch stops it for the owner without any automatic resolution, and a retry after a lost
// connector, a timeout or an unclear result reconciles with the target instead of merging twice.
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, WorkItemCreate, type Feature, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Finish recovery test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

const CURRENT: Feature[] = ['task-handoff', 'execution-timing', 'dispatch', 'work-planning', 'criteria-status', 'external-checks', 'check-gates', 'finish-integration', 'finish-recovery', 'failure-reports'];
const OLDER: Feature[] = CURRENT.filter(f => f !== 'finish-recovery');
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

const fail = (w: RemoteWork) => runners.complete(w.instance.executionTarget.slice(7), CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'failed', errorCode: 'adapter_failed', failure: {code: 'agent_exited'}}));
const D = 'd'.repeat(40);
const conflict = {type: 'blocked', reason: 'The reviewed commit conflicts with next.', needed: 'The branch updated onto next, or a decision.',
  finishProblem: {kind: 'conflict', detail: 'work/fair at the reviewed commit does not merge cleanly into next.', targetRevision: B, conflicts: ['site/index.html', 'site/style.css']}};
const status = async (id: string) => (await item(id)).finishStatus;

it('shows queued, running and succeeded finish states, with the attempt and what happens next', async () => {
  const s = await setup(), id = await reviewed(s);
  expect(await status(id)).toBeNull();
  await store.work.decide(id, 'accept', '');
  expect(await status(id)).toMatchObject({state: 'queued', attempt: 1, issues: [], attempts: []});
  const finish = await claim(s.a.executionTarget);
  expect(await status(id)).toMatchObject({state: 'running', attempt: 1, next: expect.stringContaining('integrating')});
  // The first attempt gets no retry instruction; it learns how to report a stop.
  expect(finish.task?.work?.finish).toMatchObject({integrated: [], attempts: []});
  await turn(finish, merged());
  expect(await status(id)).toMatchObject({state: 'succeeded', attempt: 1, issues: [], next: expect.stringContaining(C), attempts: [{attempt: 1, outcome: 'integrated', integratedRevision: C}]});
});

it('stops on a merge conflict with an actionable result, never resolves it, and integrates the new reviewed commit after send back', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  const finish = await claim(s.a.executionTarget);
  // Duplicate delivery of the same stop is recorded once.
  await submit(finish, conflict); await submit(finish, conflict, 2); await complete(finish);
  let view = await item(id);
  expect(view).toMatchObject({state: 'waiting_for_you', pending: {kind: 'finish_conflict', detail: expect.stringContaining('conflicting paths: site/index.html, site/style.css')}, outcome: 'needs_you', integration: null});
  expect(view.finishStatus).toMatchObject({state: 'blocked', issues: [{kind: 'conflict', text: expect.stringContaining('Merge conflict')}], next: expect.stringContaining('Nothing was resolved automatically')});
  expect(view.decision?.options.map(o => o.action)).toEqual(['answer', 'send_back', 'stop']);
  // Accepting cannot complete it: nothing was integrated.
  await expect(store.work.decide(id, 'accept', 'Ship it.')).rejects.toMatchObject({code: 'work_finish_required'});
  expect((await pool.query("SELECT count(*)::int AS n FROM work_events WHERE work_item_id=$1 AND type='finish_problem'", [id])).rows[0]!.n).toBe(1);
  // Send back: a new round of making and review, and the next acceptance pins the new commit.
  await store.work.decide(id, 'send_back', 'Rebase onto next.');
  // A replayed decision does nothing more.
  await expect(store.work.decide(id, 'send_back', 'Rebase onto next.')).rejects.toMatchObject({code: 'work_decision_not_allowed'});
  view = await item(id);
  expect(view).toMatchObject({stage: 'make', round: 2, acceptedRevision: null});
  const make = await claim(s.a.executionTarget);
  expect(make.task?.work?.carry).toContain('Update the branch so it integrates cleanly');
  const onD = {kind: 'commit', repository: REPO, branch: 'work/fair', commit: D};
  await turn(make, {...ready, outputs: [PR, BRANCH, onD], externalChecks: [check('CI / test', 'passing', 20, D)]});
  await turn(await claim(s.b.executionTarget), {...approve, outputs: [PR, BRANCH, onD], externalChecks: [check('CI / test', 'passing', 21, D)]});
  await store.work.decide(id, 'accept', '');
  const again = await claim(s.a.executionTarget);
  expect(again.task?.work?.finish).toMatchObject({sources: [{branch: 'work/fair', revision: D}], attempts: [{attempt: 1, outcome: 'blocked', problem: 'conflict'}]});
  await turn(again, {...merged({sourceRevision: D, sameTreeAsSource: false}, [check('CI / test', 'passing', 30, C)])});
  expect(await item(id)).toMatchObject({state: 'accepted', outcome: 'completed', integration: {sourceRevision: D, integratedRevision: C}, finishStatus: {state: 'succeeded', attempt: 2}});
});

it('stops on a stale source or target, and lists failing required checks before the problem', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  // Remote-check failure: the integration is recorded but its required check fails on next.
  await turn(await claim(s.a.executionTarget), merged({}, [check('CI / test', 'failing', 10, C)]));
  let view = await item(id);
  expect(view).toMatchObject({pending: {kind: 'checks_blocking'}, outcome: 'needs_you'});
  expect(view.finishStatus).toMatchObject({state: 'failed', issues: [{kind: 'check', text: expect.stringContaining('CI / test')}], attempts: [{outcome: 'checks_blocking', integratedRevision: C}]});
  await store.work.decide(id, 'send_back', 'Rerun the checks.');
  // The retry finds next rewritten: it stops instead of merging again or force-pushing.
  await turn(await claim(s.a.executionTarget), {type: 'blocked', reason: 'next no longer holds the earlier merge.', needed: 'The owner checks next.',
    finishProblem: {kind: 'stale_target', detail: `next was rewritten and no longer holds ${C}.`, targetRevision: B}});
  view = await item(id);
  expect(view.pending).toMatchObject({kind: 'finish_conflict', detail: expect.stringMatching(/^Required checks block completion:\n.*CI \/ test[\s\S]*Target changed/)});
  expect(view.finishStatus?.issues.map(i => i.kind)).toEqual(['check', 'stale_target']);
  expect(view.finishStatus).toMatchObject({state: 'blocked', next: expect.stringContaining('Nothing was overwritten')});
  expect(view.decision?.recommendation).toMatch(/^1 required check blocks completion/);
  expect(view.outcome).not.toBe('completed');
  // A stale source branch says to send the work back.
  await store.work.decide(id, 'answer', 'next is restored; retry.');
  await turn(await claim(s.a.executionTarget), {type: 'blocked', reason: 'work/fair moved.', needed: 'A new review.', finishProblem: {kind: 'stale_source', detail: 'work/fair no longer holds the reviewed commit.'}});
  expect(await status(id)).toMatchObject({state: 'blocked', next: expect.stringContaining('Send it back'), attempts: [{outcome: 'checks_blocking'}, {outcome: 'blocked', problem: 'stale_target'}, {outcome: 'blocked', problem: 'stale_source'}]});
});

it('retries after a lost connector by reconciling: the partial merge is reported, never merged again', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  // The agent pushed the merge, then its connector exited before it reported anything: a partial integration.
  await fail(await claim(s.a.executionTarget));
  let view = await item(id);
  expect(view).toMatchObject({state: 'waiting_for_you', pending: {kind: 'turn_failed'}});
  expect(view.finishStatus).toMatchObject({state: 'failed', issues: [{kind: 'connector', text: expect.stringContaining('agent_exited')}], next: expect.stringContaining('instead of merging again')});
  expect(view.decision?.options.map(o => o.action)).toContain('answer');
  // Reconnect and retry: one finish turn opens, even when the answer is replayed.
  await store.work.decide(id, 'answer', '');
  await expect(store.work.decide(id, 'answer', '')).rejects.toMatchObject({code: 'work_decision_not_allowed'});
  expect(await finishTurns(id)).toEqual(['failed', 'open']);
  const retry = await claim(s.a.executionTarget);
  expect(retry.task?.work?.finish?.attempts).toEqual([expect.objectContaining({attempt: 1, outcome: 'failed', problem: 'connector'})]);
  const request = (await pool.query<{body: string}>("SELECT body FROM messages WHERE room_id=$1 AND body LIKE 'Task: %finish %' ORDER BY seq DESC LIMIT 1", [s.room.id])).rows[0]!.body;
  expect(request).toContain('This finish ran before (1 attempt)');
  expect(request).toContain('merge nothing: report that integration with "reconciled": true');
  await turn(retry, merged({reconciled: true}));
  view = await item(id);
  expect(view).toMatchObject({state: 'accepted', outcome: 'completed', integration: {integratedRevision: C, reconciled: true}, finishStatus: {state: 'succeeded', attempt: 2}});
  expect((await pool.query("SELECT count(*)::int AS n FROM work_events WHERE work_item_id=$1 AND type='integrated'", [id])).rows[0]!.n).toBe(1);
});

it('refuses a retry that would merge the same reviewed commit again, after a timeout or an unclear result', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  await turn(await claim(s.a.executionTarget), merged({}, [check('CI / test', 'failing', 10, C)]));
  await store.work.decide(id, 'send_back', 'Rerun the checks.');
  // The retry has no result (a timeout or an unclear response): the owner runs it again.
  const lost = await claim(s.a.executionTarget);
  await complete(lost);
  expect(await item(id)).toMatchObject({pending: {kind: 'turn_failed'}, finishStatus: {state: 'failed', attempts: [{outcome: 'checks_blocking'}, {outcome: 'failed'}]}});
  await store.work.decide(id, 'answer', '');
  const retry = await claim(s.a.executionTarget);
  expect(retry.task?.work?.finish?.integrated).toEqual([{sourceBranch: 'work/fair', sourceRevision: A, integratedRevision: C}]);
  // A second merge of the reviewed commit is refused, and the agent is told to reconcile.
  await expect(submit(retry, {...merged({integratedRevision: D}, [check('CI / test', 'passing', 20, D)]), outputs: [{kind: 'commit', repository: REPO, branch: 'next', commit: D}]}))
    .rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining(`already integrated ${A} (work/fair) into next as ${C}: do not merge it again`)}});
  await turn(retry, merged({reconciled: true}, [check('CI / test', 'passing', 20, C)]));
  expect(await item(id)).toMatchObject({state: 'accepted', integration: {integratedRevision: C}, finishStatus: {state: 'succeeded', attempt: 3}});
  expect((await pool.query("SELECT count(*)::int AS n FROM work_events WHERE work_item_id=$1 AND type='integrated'", [id])).rows[0]!.n).toBe(2);
});

it('keeps a connector without finish-recovery working: no finish problem or reconciled flag is stored or sent', async () => {
  const s = await setup(OLDER), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  const finish = await claim(s.a.executionTarget);
  expect(finish.task?.work?.finish).not.toHaveProperty('attempts');
  expect(finish.task?.work?.finish).not.toHaveProperty('integrated');
  await turn(finish, conflict);
  const view = await item(id);
  expect(view).toMatchObject({pending: {kind: 'blocked'}, finishStatus: {state: 'blocked'}});
  expect((await pool.query("SELECT result FROM work_turns WHERE work_item_id=$1 AND stage='finish'", [id])).rows[0]!.result).not.toHaveProperty('finishProblem');
  await store.work.decide(id, 'answer', '');
  await turn(await claim(s.a.executionTarget), merged({reconciled: true}));
  expect((await item(id)).integration).not.toHaveProperty('reconciled');
});

// Review round 1 regressions.
const passingOn = (revision: string, minute: number) => [check('CI / test', 'passing', minute, revision)];
const on = (revision: string) => [{kind: 'commit', repository: REPO, branch: 'next', commit: revision}];

it('a reported check failure on the integrated commit is listed first and needs fresh readings; source passes no longer carry over', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  // Pushed, but the required check failed on next: reported as a stop, with no structured reading.
  await turn(await claim(s.a.executionTarget), {type: 'blocked', reason: 'CI / test fails on next.', needed: 'A decision.',
    finishProblem: {kind: 'checks_failed', detail: 'CI / test fails on the merge commit.', integratedRevision: C, pushed: true, failedChecks: ['CI / test'], observedAt: at(15)}});
  let view = await item(id);
  expect(view.finishStatus).toMatchObject({state: 'blocked', issues: [{kind: 'check', text: expect.stringContaining('CI / test: reported failing')}, {kind: 'check', text: expect.stringContaining('Checks failed: CI / test fails on the merge commit.; failing: CI / test')}]});
  await expect(store.work.decide(id, 'accept', 'Ship it.')).rejects.toMatchObject({code: 'work_finish_required'});
  await store.work.decide(id, 'answer', 'Retry.');
  const retry = await claim(s.a.executionTarget);
  expect(retry.task?.work?.finish).toMatchObject({failedChecks: [{name: 'CI / test', at: at(15)}], integrated: [{sourceRevision: A, integratedRevision: C}]});
  // Reconciling with the same tree no longer borrows the source's pass.
  await expect(submit(retry, merged({reconciled: true, sameTreeAsSource: true}, []))).rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining('read every required check again')}});
  // A fresh failing reading blocks as a check; a fresh pass completes.
  await turn(retry, merged({reconciled: true, sameTreeAsSource: true}, [check('CI / test', 'failing', 20, C)]));
  view = await item(id);
  expect(view).toMatchObject({pending: {kind: 'checks_blocking'}, finishStatus: {state: 'failed', issues: [{kind: 'check'}]}});
  expect(view.outcome).not.toBe('completed');
  await store.work.decide(id, 'send_back', 'Rerun.');
  await turn(await claim(s.a.executionTarget), merged({reconciled: true, sameTreeAsSource: true}, passingOn(C, 30)));
  expect(await item(id)).toMatchObject({state: 'accepted', outcome: 'completed', integration: {integratedRevision: C}});
});

it('binds a pushed partial integration to later attempts; a local-only one does not bind', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  let attempt = await claim(s.a.executionTarget);
  // Saying whether the commit was pushed is required with an integrated commit.
  await expect(submit(attempt, {type: 'blocked', reason: 'r', needed: 'n', finishProblem: {kind: 'partial', detail: 'Merged.', integratedRevision: C}})).rejects.toBeTruthy();
  // Local only: merged on the agent's computer, never pushed. It does not bind.
  await turn(attempt, {type: 'blocked', reason: 'Push refused.', needed: 'A retry.', finishProblem: {kind: 'partial', detail: 'Merged locally; the push was refused.', integratedRevision: D, pushed: false}});
  await store.work.decide(id, 'answer', '');
  attempt = await claim(s.a.executionTarget);
  expect(attempt.task?.work?.finish?.integrated).toEqual([]);
  // Pushed to next, then its checks could not be read: a partial result that binds every later attempt.
  await turn(attempt, {type: 'blocked', reason: 'Checks unavailable.', needed: 'A retry.', finishProblem: {kind: 'partial', detail: 'Pushed; checks could not be read.', targetRevision: C, integratedRevision: C, pushed: true}});
  expect((await item(id)).finishStatus).toMatchObject({state: 'blocked', issues: [{kind: 'partial', text: expect.stringContaining(`partly integrated as ${C}`)}]});
  await store.work.decide(id, 'answer', '');
  const retry = await claim(s.a.executionTarget);
  expect(retry.task?.work?.finish?.integrated).toEqual([{sourceBranch: 'work/fair', sourceRevision: A, integratedRevision: C}]);
  await expect(submit(retry, {...merged({integratedRevision: D}, passingOn(D, 20)), outputs: on(D)})).rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining('do not merge it again')}});
  // Another pushed commit for the same reviewed work is refused too: that is a stale target.
  await expect(submit(retry, {type: 'blocked', reason: 'r', needed: 'n', finishProblem: {kind: 'partial', detail: 'Pushed again.', integratedRevision: D, pushed: true}})).rejects.toMatchObject({code: 'finish_problem_invalid'});
  await turn(retry, merged({reconciled: true}, passingOn(C, 20)));
  expect(await item(id)).toMatchObject({state: 'accepted', integration: {integratedRevision: C, reconciled: true}});
});

it('matches earlier integrations by reviewed commit, so another branch at the same commit cannot merge it again', async () => {
  const s = await setup();
  const created = await store.work.create(s.room.id, s.spec());
  const ALIAS = {kind: 'commit', repository: REPO, branch: 'work/alias', commit: A};
  await turn(await claim(s.a.executionTarget), {...ready, outputs: [PR, BRANCH, ON_A, ALIAS]});
  await turn(await claim(s.b.executionTarget), {...approve, outputs: [PR, BRANCH, ON_A, ALIAS]});
  const id = created.id;
  await store.work.decide(id, 'accept', '');
  await turn(await claim(s.a.executionTarget), merged({}, [check('CI / test', 'failing', 10, C)]));
  await store.work.decide(id, 'send_back', 'Fix it.');
  const retry = await claim(s.a.executionTarget);
  await expect(submit(retry, {...merged({sourceBranch: 'work/alias', integratedRevision: D}, passingOn(D, 20)), outputs: on(D)}))
    .rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining(`already integrated ${A} (work/fair) into next as ${C}`)}});
  // The same integration through the alias is the same work: reconciled, with fresh checks.
  await turn(retry, merged({sourceBranch: 'work/alias', reconciled: true}, passingOn(C, 20)));
  expect(await item(id)).toMatchObject({state: 'accepted', integration: {integratedRevision: C}});
});

it('reconnects with older features: history carries no recovery or integration fields it cannot read', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  await turn(await claim(s.a.executionTarget), conflict);
  await store.work.decide(id, 'send_back', 'Rebase.');
  // The maker's connector reconnects without finish-recovery and without finish-integration.
  await s.register(s.a.executionTarget, s.a.id, CURRENT.filter(f => f !== 'finish-recovery' && f !== 'finish-integration'));
  const make = await claim(s.a.executionTarget);
  const history = JSON.stringify(make.task?.work?.previous);
  expect(history).toContain('"blocked"');
  expect(history).not.toContain('finishProblem');
  expect(history).not.toContain('"integration"');
  await turn(make, ready);
  await turn(await claim(s.b.executionTarget), approve);
  // Reconnected with finish-integration only: the finish carries no recovery fields, and its old stop has no problem.
  await s.register(s.a.executionTarget, s.a.id, CURRENT.filter(f => f !== 'finish-recovery'));
  await store.work.decide(id, 'accept', '');
  const finish = await claim(s.a.executionTarget);
  expect(Object.keys(finish.task?.work?.finish ?? {}).sort()).toEqual(['acceptedRevision', 'requiredChecks', 'sourceBranch', 'sources', 'target']);
  expect(JSON.stringify(finish.task?.work?.previous)).not.toContain('finishProblem');
  await turn(finish, merged());
  expect(await item(id)).toMatchObject({state: 'accepted', integration: {integratedRevision: C}});
});

it('numbers attempts from the first even when only the last 10 are described', async () => {
  const s = await setup(), id = await reviewed(s, {limits: {turns: 30, rounds: 12}});
  await store.work.decide(id, 'accept', '');
  for (let n = 0; n < 11; n++) {
    await turn(await claim(s.a.executionTarget), conflict);
    await store.work.decide(id, 'answer', '');
  }
  expect(await status(id)).toMatchObject({state: 'queued', attempt: 12});
  await turn(await claim(s.a.executionTarget), merged());
  const done = await status(id);
  expect(done).toMatchObject({state: 'succeeded', attempt: 12});
  expect(done?.attempts).toHaveLength(10);
  expect(done?.attempts.map(a => a.attempt)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
});

// Review round 2 regressions.
const failedStop = (names: string[], minute: number, revision = C) => ({type: 'blocked', reason: 'Checks fail on next.', needed: 'A decision.',
  finishProblem: {kind: 'checks_failed', detail: 'Checks fail on the merge commit.', integratedRevision: revision, pushed: true, failedChecks: names, observedAt: at(minute)}});

it('keeps a target-only check failure required until a reading newer than the failure passes', async () => {
  const s = await setup();
  const created = await store.work.create(s.room.id, s.spec());
  // No check was reported while making and reviewing: nothing is required on the pin.
  await turn(await claim(s.a.executionTarget), {...ready, externalChecks: []});
  await turn(await claim(s.b.executionTarget), {...approve, externalChecks: []});
  const id = created.id;
  await store.work.decide(id, 'accept', '');
  await turn(await claim(s.a.executionTarget), failedStop(['CI / deploy'], 15));
  await store.work.decide(id, 'answer', '');
  const retry = await claim(s.a.executionTarget);
  expect(retry.task?.work?.finish).toMatchObject({requiredChecks: [], failedChecks: [{name: 'CI / deploy', at: at(15)}]});
  const deploy = (status: string, minute: number) => [check('CI / deploy', status, minute, C)];
  // No readings, a reading of another check, or a pass read before the failure: refused.
  await expect(submit(retry, merged({reconciled: true, sameTreeAsSource: true}, []))).rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining('read every required check again')}});
  await expect(submit(retry, merged({reconciled: true}, passingOn(C, 20)))).rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining('missing: "CI / deploy"')}});
  await expect(submit(retry, merged({reconciled: true}, deploy('passing', 5)))).rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining('after their failure was reported')}});
  await turn(retry, merged({reconciled: true}, deploy('passing', 20)));
  expect(await item(id)).toMatchObject({state: 'accepted', outcome: 'completed'});
});

it('refuses a cached pass of a required check read before the reported failure', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  await turn(await claim(s.a.executionTarget), failedStop(['CI / test'], 15));
  await store.work.decide(id, 'answer', '');
  const retry = await claim(s.a.executionTarget);
  await expect(submit(retry, merged({reconciled: true}, passingOn(C, 5)))).rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining('"CI / test" (failure reported')}});
  // The stop's own time cannot be in the future.
  await turn(retry, merged({reconciled: true}, passingOn(C, 16)));
  expect(await item(id)).toMatchObject({state: 'accepted'});
});

it('keeps an unresolved check failure listed first when a later attempt stops for another reason', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  await turn(await claim(s.a.executionTarget), failedStop(['CI / test'], 15));
  await store.work.decide(id, 'answer', '');
  await turn(await claim(s.a.executionTarget), {type: 'blocked', reason: 'next lost the merge.', needed: 'The owner checks next.', finishProblem: {kind: 'stale_target', detail: `next no longer holds ${C}.`, targetRevision: B}});
  const view = await item(id);
  expect(view.finishStatus?.issues.map(i => i.kind)).toEqual(['check', 'stale_target']);
  expect(view.finishStatus?.issues[0]?.text).toContain(`CI / test: reported failing on ${C.slice(0, 12)}, not resolved`);
  expect(view.pending?.detail).toMatch(/^Checks reported failing and not resolved: CI \/ test \(on c{12}\)\n\nTarget changed/);
  expect(view.decision?.recommendation).toMatch(/^1 required check blocks completion/);
  // Marking the check not required is the explicit waiver: it is no longer listed.
  await store.work.setChecksNotRequired(id, ['CI / test']);
  expect((await item(id)).finishStatus?.issues.map(i => i.kind)).toEqual(['stale_target']);
});

it('refuses a pushed stop without its commit', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  const attempt = await claim(s.a.executionTarget);
  await expect(submit(attempt, {type: 'blocked', reason: 'r', needed: 'n', finishProblem: {kind: 'partial', detail: `Pushed to next at ${C}.`, targetRevision: C, pushed: true}})).rejects.toBeTruthy();
  await expect(submit(attempt, {type: 'blocked', reason: 'r', needed: 'n', finishProblem: {kind: 'partial', detail: 'Pushed, I think.'}})).rejects.toBeTruthy();
  await expect(submit(attempt, {type: 'blocked', reason: 'r', needed: 'n', finishProblem: {kind: 'checks_failed', detail: 'Failed.', integratedRevision: C, pushed: true}})).rejects.toBeTruthy();
  expect((await pool.query("SELECT result FROM work_turns WHERE work_item_id=$1 AND stage='finish'", [id])).rows[0]!.result).toBeNull();
});

it('keeps a reported merge binding when a check policy change rejects it as the turn ends', async () => {
  const s = await setup();
  const created = await store.work.create(s.room.id, s.spec());
  const both = (minute: number, revision = A) => [check('CI / test', 'passing', minute, revision), check('CI / build', 'passing', minute, revision)];
  await turn(await claim(s.a.executionTarget), {...ready, externalChecks: both(1)});
  await turn(await claim(s.b.executionTarget), {...approve, externalChecks: both(2)});
  const id = created.id;
  await store.work.setChecksNotRequired(id, ['CI / test']);
  await store.work.decide(id, 'accept', '');
  const finish = await claim(s.a.executionTarget);
  await submit(finish, merged({}, [check('CI / build', 'passing', 10, C)]));
  // CI / test is required again before the turn ends: the result is rejected, but C was merged and stays binding.
  await store.work.setChecksNotRequired(id, []);
  await complete(finish);
  let view = await item(id);
  expect(view).toMatchObject({pending: {kind: 'blocked'}, integration: null, finishStatus: {state: 'failed', attempts: [{outcome: 'rejected', integratedRevision: C}]}});
  await store.work.decide(id, 'answer', '');
  const retry = await claim(s.a.executionTarget);
  expect(retry.task?.work?.finish?.integrated).toEqual([{sourceBranch: 'work/fair', sourceRevision: A, integratedRevision: C}]);
  await expect(submit(retry, {...merged({integratedRevision: D}, both(20, D)), outputs: on(D)})).rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining('do not merge it again')}});
  await turn(retry, merged({reconciled: true}, both(20, C)));
  view = await item(id);
  expect(view).toMatchObject({state: 'accepted', integration: {integratedRevision: C}});
});

// Review round 3 regressions.
it('keeps the latest observed failure of a check whatever order the reports arrive in', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  await turn(await claim(s.a.executionTarget), failedStop(['CI / test'], 30));
  await store.work.decide(id, 'answer', '');
  // A report of an older failure arrives later: it does not move the failure back.
  await turn(await claim(s.a.executionTarget), failedStop(['CI / test'], 10));
  await store.work.decide(id, 'answer', '');
  const retry = await claim(s.a.executionTarget);
  expect(retry.task?.work?.finish?.failedChecks).toEqual([{name: 'CI / test', at: at(30), revision: C}]);
  await expect(submit(retry, merged({reconciled: true}, passingOn(C, 20)))).rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining('after their failure was reported')}});
  await turn(retry, merged({reconciled: true}, passingOn(C, 31)));
  expect(await item(id)).toMatchObject({state: 'accepted'});
});

it('never clears a failure with a passing check of the same name on another output', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  // The finish lists the source commit as a second output; deploy passes there (no commit named), CI / test fails on C.
  await turn(await claim(s.a.executionTarget), {...merged({}, [check('CI / test', 'failing', 10, C), {output: 2, name: 'CI / deploy', status: 'passing', observedAt: at(25)}]), outputs: [...on(C), ON_A]});
  expect((await item(id)).pending?.kind).toBe('checks_blocking');
  await store.work.decide(id, 'send_back', 'Rerun.');
  await turn(await claim(s.a.executionTarget), failedStop(['CI / deploy'], 15));
  await store.work.decide(id, 'answer', '');
  const retry = await claim(s.a.executionTarget);
  expect(retry.task?.work?.finish?.failedChecks?.map(f => f.name).sort()).toEqual(['CI / deploy', 'CI / test']);
  await expect(submit(retry, merged({reconciled: true}, passingOn(C, 40)))).rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining('missing: "CI / deploy"')}});
  await turn(retry, merged({reconciled: true}, [check('CI / test', 'passing', 40, C), check('CI / deploy', 'passing', 40, C)]));
  expect(await item(id)).toMatchObject({state: 'accepted'});
});

it('refuses failing checks on a stop that is not a checks_failed stop', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  const attempt = await claim(s.a.executionTarget);
  await expect(submit(attempt, {type: 'blocked', reason: 'r', needed: 'n', finishProblem: {kind: 'partial', detail: 'Pushed; CI / test fails.', integratedRevision: C, pushed: true, failedChecks: ['CI / test'], observedAt: at(15)}})).rejects.toBeTruthy();
  await expect(submit(attempt, {type: 'blocked', reason: 'r', needed: 'n', finishProblem: {kind: 'stale_target', detail: 'x', observedAt: at(15)}})).rejects.toBeTruthy();
  expect((await pool.query("SELECT result FROM work_turns WHERE work_item_id=$1 AND stage='finish'", [id])).rows[0]!.result).toBeNull();
});

it('keeps every required check and failure reportable in one finish result, and holds the finish for the owner past that', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  const names = (from: number) => Array.from({length: 20}, (_, i) => `Target ${from + i}`);
  // 100 target failures with the pinned check need 101 readings: they fit in one result, so the finish is not held.
  for (let k = 0; k < 5; k++) {
    if (k) await store.work.decide(id, 'answer', '');
    await turn(await claim(s.a.executionTarget), failedStop(names(20 * k), 15 + k));
  }
  expect((await item(id)).finishStatus?.issues.some(i => /not resolved; reading them again/.test(i.text))).toBe(false);
  await store.work.decide(id, 'answer', '');
  // 120 need 121 readings, one more than a result carries: recorded, and the finish waits for the owner.
  await turn(await claim(s.a.executionTarget), failedStop(names(100), 20));
  let view = await item(id);
  expect(view.pending?.detail).toMatch(/^120 check failures are not resolved; reading them again with the required checks would take 121 readings, more than the 120/);
  expect(view.finishStatus?.issues[0]?.text).toMatch(/^120 check failures are not resolved/);
  expect(view.finishStatus?.next).toContain('a retry alone is refused');
  expect(view.decision?.options.map(o => o.action)).toEqual(['send_back', 'answer', 'stop']);
  await store.work.decide(id, 'answer', '');
  let attempt = await claim(s.a.executionTarget);
  expect(attempt.task?.work?.finish?.failedChecks).toHaveLength(120);
  expect(attempt.task?.work?.finish?.incomplete).toMatch(/would take 121 readings/);
  const all = [check('CI / test', 'passing', 30, C), ...Array.from({length: 120}, (_, i) => check(`Target ${i}`, 'passing', 30, C))];
  await expect(submit(attempt, merged({reconciled: true}, all.slice(0, 120)))).rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining('No finish can complete')}});
  await turn(attempt, {type: 'blocked', reason: 'Too many failures to read again.', needed: 'The owner decides.'});
  // The owner marks one check not required: 119 remain, and one result of 120 reads them all with the required check.
  await store.work.setChecksNotRequired(id, ['Target 119']);
  await store.work.decide(id, 'answer', '');
  attempt = await claim(s.a.executionTarget);
  expect(attempt.task?.work?.finish?.failedChecks).toHaveLength(119);
  expect(attempt.task?.work?.finish).not.toHaveProperty('incomplete');
  await expect(submit(attempt, merged({reconciled: true}, all.slice(0, 119)))).rejects.toMatchObject({code: 'finish_result_invalid'});
  await turn(attempt, merged({reconciled: true}, all.slice(0, 120)));
  view = await item(id);
  expect(view).toMatchObject({state: 'accepted', outcome: 'completed'});
});

it('keeps results outside a finish at 40 checks', async () => {
  const s = await setup();
  await store.work.create(s.room.id, s.spec());
  const make = await claim(s.a.executionTarget);
  const many = Array.from({length: 41}, (_, i) => check(`Check ${i}`, 'passing', 1));
  await expect(submit(make, {...ready, externalChecks: many})).rejects.toMatchObject({code: 'external_checks_invalid'});
  await turn(make, ready);
});

// Review round 4 regressions.
const ON_B = {kind: 'commit', repository: REPO, branch: 'work/b', commit: B};
async function reviewedTwo(s: Awaited<ReturnType<typeof setup>>) {
  const created = await store.work.create(s.room.id, s.spec());
  await turn(await claim(s.a.executionTarget), {...ready, outputs: [PR, BRANCH, ON_A, ON_B]});
  await turn(await claim(s.b.executionTarget), {...approve, outputs: [PR, BRANCH, ON_A, ON_B]});
  await store.work.decide(created.id, 'accept', '');
  return created.id;
}
const failedOnD = (minute: number) => ({type: 'blocked', reason: 'Checks fail on next.', needed: 'A decision.', finishProblem: {kind: 'checks_failed', detail: 'CI / deploy fails on the merge of work/b.',
  integratedRevision: D, pushed: true, sourceBranch: 'work/b', sourceRevision: B, failedChecks: ['CI / deploy'], observedAt: at(minute)}});
const onB = (checks: object[], outputs = on(D)) => ({...merged({sourceBranch: 'work/b', sourceRevision: B, integratedRevision: D, reconciled: true}, checks), outputs});

it('resolves a failure on a pushed commit only with readings of that commit, not of another integration', async () => {
  const s = await setup(), id = await reviewedTwo(s);
  await turn(await claim(s.a.executionTarget), failedOnD(15));
  await store.work.decide(id, 'answer', '');
  const retry = await claim(s.a.executionTarget);
  expect(retry.task?.work?.finish?.failedChecks).toEqual([{name: 'CI / deploy', at: at(15), revision: D}]);
  // Integrating the other reviewed commit, with CI / deploy passing on it, does not resolve the failure on D.
  await expect(submit(retry, merged({}, [check('CI / test', 'passing', 25, C), check('CI / deploy', 'passing', 25, C)])))
    .rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining(`"CI / deploy" on ${D}`)}});
  // Reconciling D needs CI / deploy read again on D.
  await expect(submit(retry, onB([check('CI / test', 'passing', 30, D)]))).rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining('missing: "CI / deploy"')}});
  await turn(retry, onB([check('CI / test', 'passing', 30, D), check('CI / deploy', 'passing', 30, D)]));
  expect(await item(id)).toMatchObject({state: 'accepted', integration: {integratedRevision: D}});
});

it('keeps a failure recorded on one integration until that commit is read again, whatever the order of reports', async () => {
  const s = await setup(), id = await reviewedTwo(s);
  // A merged as C: CI / deploy passes on C at T25 and CI / test fails there.
  await turn(await claim(s.a.executionTarget), merged({}, [check('CI / test', 'failing', 25, C), check('CI / deploy', 'passing', 25, C)]));
  expect(await item(id)).toMatchObject({pending: {kind: 'checks_blocking'}});
  await store.work.decide(id, 'send_back', 'Look again.');
  // B pushed as D, CI / deploy failing there at T15: an earlier time than the pass on C, reported later.
  await turn(await claim(s.a.executionTarget), failedOnD(15));
  await store.work.decide(id, 'answer', '');
  const retry = await claim(s.a.executionTarget);
  expect(retry.task?.work?.finish?.failedChecks).toEqual(expect.arrayContaining([{name: 'CI / test', at: at(25), revision: C}, {name: 'CI / deploy', at: at(15), revision: D}]));
  // Reconciling D with CI / test passing on D neither resolves CI / test on C nor CI / deploy on D.
  await expect(submit(retry, onB([check('CI / test', 'passing', 30, D)]))).rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining(`"CI / test" on ${C}`)}});
  await expect(submit(retry, onB([check('CI / test', 'passing', 30, D), check('CI / test', 'passing', 30, C, 2)], [...on(D), ...on(C)])))
    .rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining('missing: "CI / deploy"')}});
  // Every failure read again on its own commit, listed as outputs (a listed output has all its checks read again): complete.
  await turn(retry, onB([check('CI / test', 'passing', 30, D), check('CI / deploy', 'passing', 30, D), check('CI / test', 'passing', 30, C, 2), check('CI / deploy', 'passing', 30, C, 2)], [...on(D), ...on(C)]));
  const end = await item(id);
  expect(end, JSON.stringify(end.pending)).toMatchObject({state: 'accepted', integration: {integratedRevision: D}});
});

// These boundary cases need the original required pass as well as up to 120 new readings.
async function sameTree(s: Awaited<ReturnType<typeof setup>>, checks: object[]) {
  await store.updateRoom(s.room.id, {authorization:{level:'balanced',rows:{}}});
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async url =>
    Response.json({sha:String(url).split('/').at(-1),tree:{sha:B}}));
  try {
    await turn(await claim(s.a.executionTarget), merged({sameTreeAsSource:true,pullRequest:'https://github.com/example/fair/pull/7'}, checks));
    await store.tasks.tick();
  } finally { fetcher.mockRestore(); }
}

it('reruns the finish on send back when every failure fits in one result, without an exemption', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  const extra = (n: number, status: string, minute: number) => Array.from({length: n}, (_, i) => check(`Extra ${i}`, status, minute, C));
  // CI / test passed on A and carries over to the same tree; 41 other checks fail on C. With the pinned check that is 42 readings.
  await sameTree(s, extra(41, 'failing', 10));
  const view = await item(id);
  expect(view).toMatchObject({pending: {kind: 'checks_blocking'}, finishStatus: {state: 'failed'}});
  expect(view.finishStatus?.next).not.toContain('a retry alone is refused');
  expect(view.decision?.options.find(o => o.action === 'send_back')?.leadsTo).toContain('carries out the finish again');
  await store.work.decide(id, 'send_back', 'Fix them.');
  const retry = await claim(s.a.executionTarget);
  expect(retry.task?.work?.stage).toBe('finish');
  expect(retry.task?.work?.finish?.failedChecks).toHaveLength(41);
  expect(retry.task?.work?.finish).not.toHaveProperty('incomplete');
  await turn(retry, merged({reconciled: true}, [check('CI / test', 'passing', 30, C), ...extra(41, 'passing', 30)]));
  expect(await item(id)).toMatchObject({state: 'accepted', outcome: 'completed'});
});

it('records every failing reading of a finish result, and sends a held finish back for new work from its card', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  const extra = (n: number, status: string, minute: number) => Array.from({length: n}, (_, i) => check(`Extra ${i}`, status, minute, C));
  // 120 failing readings, recorded in full: with the pinned check a retry needs 121, more than one result carries.
  await sameTree(s, extra(120, 'failing', 10));
  const view = await item(id);
  expect(view).toMatchObject({pending: {kind: 'checks_blocking'}, finishStatus: {state: 'failed'}});
  expect(view.finishStatus?.next).toContain('a retry alone is refused');
  // Sending back is offered first, and says it starts new work rather than running the finish again.
  expect(view.decision?.options[0]).toMatchObject({action: 'send_back', label: 'Send back for new work'});
  expect(view.decision?.recommendation).toContain('a retry alone is refused');
  await store.work.decide(id, 'send_back', 'Fix them.');
  expect(await item(id)).toMatchObject({stage: 'make', round: 2, acceptedRevision: null});
  const make = await claim(s.a.executionTarget);
  expect(make.task?.work?.stage).toBe('make');
  expect(make.task?.work?.carry).toContain('The finish was held: 120 check failures are not resolved');
});

it('never completes after a stop that left failing checks unlisted, until the work is sent back', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  const named = Array.from({length: 20}, (_, i) => `Extra ${i}`);
  await turn(await claim(s.a.executionTarget), {type: 'blocked', reason: '41 checks fail.', needed: 'A decision.', finishProblem: {kind: 'checks_failed', detail: '41 checks fail on the merge commit.',
    integratedRevision: C, pushed: true, failedChecks: named, unlisted: 21, observedAt: at(10)}});
  const view = await item(id);
  expect(view.pending?.detail).toMatch(/^21 failing checks on cccccccccccc were reported without their names/);
  expect(view.finishStatus?.issues[0]?.text).toMatch(/^21 failing checks/);
  // The room says only new work clears it: unnamed checks cannot be marked not required.
  expect(view.finishStatus?.next).toContain('only sending the work back for new work clears this');
  expect(view.finishStatus?.next).not.toContain('mark checks not required until');
  await store.work.decide(id, 'answer', '');
  const retry = await claim(s.a.executionTarget);
  expect(retry.task?.work?.finish?.integrated).toEqual([{sourceBranch: 'work/fair', sourceRevision: A, integratedRevision: C}]);
  // The pinned check and all 20 named checks passing on C are not enough: 21 were never named.
  await expect(submit(retry, merged({reconciled: true}, [check('CI / test', 'passing', 20, C), ...named.map(n => check(n, 'passing', 20, C))])))
    .rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining('reported without their names')}});
  await turn(retry, {type: 'blocked', reason: 'Unlisted failures.', needed: 'The owner decides.', finishProblem: {kind: 'other', detail: '21 failing checks were never named.'}});
  // Marking the named ones not required does not clear what was never named.
  await store.work.setChecksNotRequired(id, named);
  expect((await item(id)).finishStatus?.issues[0]?.text).toMatch(/^21 failing checks/);
  // Sending the work back starts a new pin.
  await store.work.decide(id, 'send_back', 'Fix the checks.');
  await turn(await claim(s.a.executionTarget), ready);
  await turn(await claim(s.b.executionTarget), approve);
  await store.work.decide(id, 'accept', '');
  const fresh = await claim(s.a.executionTarget);
  expect(fresh.task?.work?.finish).not.toHaveProperty('incomplete');
});

for (const [label, features] of [['a current connector', CURRENT], ['a finish-integration-only connector', OLDER]] as const) {
  it(`keeps new work on offer for unlisted checks after a reconnect and a plain stop, with ${label}`, async () => {
    const s = await setup(), id = await reviewed(s);
    await store.work.decide(id, 'accept', '');
    const named = Array.from({length: 20}, (_, i) => `Extra ${i}`);
    await turn(await claim(s.a.executionTarget), {type: 'blocked', reason: '41 checks fail.', needed: 'A decision.', finishProblem: {kind: 'checks_failed', detail: '41 checks fail on the merge commit.',
      integratedRevision: C, pushed: true, failedChecks: named, unlisted: 21, observedAt: at(10)}});
    await store.work.setChecksNotRequired(id, named);
    // The maker's connector reconnects, and the retry ends with a plain stop asking for new work.
    await s.register(s.a.executionTarget, s.a.id, [...features]);
    await store.work.decide(id, 'answer', '');
    await turn(await claim(s.a.executionTarget), {type: 'blocked', reason: 'Unnamed checks fail; this needs new work.', needed: 'Send the work back.'});
    let view = await item(id);
    expect(view.pending?.kind).toBe('blocked');
    expect(view.finishStatus?.issues[0]?.text).toMatch(/^21 failing checks/);
    expect(view.finishStatus?.next).toContain('Send the work back to start a new round of making and review');
    expect(view.decision?.options.map(o => o.action)).toEqual(['send_back', 'answer', 'stop']);
    expect(view.decision?.options[0]).toMatchObject({label: 'Send back for new work'});
    // Answering runs the finish again, and it is still held; sending back then starts new work and clears the pin.
    await store.work.decide(id, 'answer', 'Try again.');
    const again = await claim(s.a.executionTarget);
    expect(again.task?.work?.stage).toBe('finish');
    await turn(again, {type: 'question', question: 'The finish is held. Send the work back?', options: []});
    view = await item(id);
    expect(view.decision?.options[0]).toMatchObject({action: 'send_back', label: 'Send back for new work'});
    await store.work.decide(id, 'send_back', 'Fix the checks.');
    // A replayed decision does nothing more.
    await expect(store.work.decide(id, 'send_back', 'Fix the checks.')).rejects.toMatchObject({code: 'work_decision_not_allowed'});
    expect(await item(id)).toMatchObject({stage: 'make', acceptedRevision: null});
    const make = await claim(s.a.executionTarget);
    expect(make.task?.work).toMatchObject({stage: 'make', carry: expect.stringContaining('The finish was held: 21 failing checks')});
    await turn(make, ready);
    await turn(await claim(s.b.executionTarget), approve);
    await store.work.decide(id, 'accept', '');
    const fresh = await claim(s.a.executionTarget);
    expect(fresh.task?.work?.finish).not.toHaveProperty('incomplete');
    await turn(fresh, merged({}, [check('CI / test', 'passing', 40, C)]));
    expect(await item(id)).toMatchObject({state: 'accepted', outcome: 'completed'});
  });
}

it('budgets failures by commit and check, and still delivers the task when they exceed one result', async () => {
  const s = await setup(), id = await reviewedTwo(s);
  const names = (from: number, n = 20) => Array.from({length: n}, (_, i) => `Extra ${from + i}`);
  const stopOn = (revision: string, source: string, sourceRevision: string, list: string[], minute: number) => ({type: 'blocked', reason: 'Checks fail.', needed: 'A decision.',
    finishProblem: {kind: 'checks_failed', detail: 'Checks fail.', integratedRevision: revision, pushed: true, sourceBranch: source, sourceRevision, failedChecks: list, observedAt: at(minute)}});
  const stop = async (...args: Parameters<typeof stopOn>) => { await turn(await claim(s.a.executionTarget), stopOn(...args)); await store.work.decide(id, 'answer', ''); };
  // The same names fail on C (from A) and on D (from B): integrating either needs them again on the other.
  for (let k = 0; k < 3; k++) await stop(C, 'work/fair', A, names(20 * k), 10 + k);
  for (let k = 0; k < 2; k++) await stop(D, 'work/b', B, names(20 * k), 13 + k);
  // 60 on C and 40 on D: 100 readings beyond the pinned check, 101 in all, so a retry fits.
  let retry = await claim(s.a.executionTarget);
  expect(retry.task?.work?.finish?.failedChecks).toHaveLength(100);
  expect(retry.task?.work?.finish).not.toHaveProperty('incomplete');
  // 20 more names on D make 120 beyond the pinned check: 121 readings, so the finish waits for the owner.
  await turn(retry, stopOn(D, 'work/b', B, names(40), 15));
  expect((await item(id)).pending?.detail).toMatch(/^120 check failures are not resolved; reading them again with the required checks would take 121 readings/);
  await store.work.decide(id, 'answer', '');
  // Far more failures than one result carries: still recorded, and the task is still delivered.
  for (let k = 0; k < 3; k++) await stop(C, 'work/fair', A, names(60 + 20 * k), 20 + k);
  retry = await claim(s.a.executionTarget);
  expect(retry.task?.work?.finish?.failedChecks).toHaveLength(120);
  expect(retry.task?.work?.finish?.incomplete).toMatch(/^180 check failures are not resolved/);
});

it('treats an earlier integration a stale target replaced as history once new work is integrated', async () => {
  const s = await setup(), id = await reviewed(s);
  await store.work.decide(id, 'accept', '');
  // CI / test fails on C; the retry finds C gone from next, and the owner sends the work back for new work on B.
  await turn(await claim(s.a.executionTarget), merged({}, [check('CI / test', 'failing', 10, C)]));
  await store.work.decide(id, 'send_back', 'Fix the test.');
  await turn(await claim(s.a.executionTarget), {type: 'blocked', reason: 'next was rewritten.', needed: 'A decision.', finishProblem: {kind: 'stale_target', detail: 'next no longer holds the earlier merge commit.', targetRevision: D}});
  await store.work.decide(id, 'send_back', 'Redo it on the new next.');
  // The make and review results read the check again on C, which still exists as a commit, and hand in B.
  const ON_C = {kind: 'commit', repository: REPO, branch: 'next', commit: C}, ON_B = {kind: 'commit', repository: REPO, branch: 'work/fair', commit: B};
  await turn(await claim(s.a.executionTarget), {...ready, outputs: [PR, BRANCH, ON_B, ON_C], externalChecks: [check('CI / test', 'passing', 20, B, 1), check('CI / test', 'passing', 20, B, 3), check('CI / test', 'passing', 20, C, 4)]});
  await turn(await claim(s.b.executionTarget), {...approve, outputs: [PR, BRANCH, ON_B, ON_C], externalChecks: [check('CI / test', 'passing', 21, B, 1), check('CI / test', 'passing', 21, B, 3), check('CI / test', 'passing', 21, C, 4)]});
  expect((await item(id)).blockingChecks).toEqual([]);
  await store.work.decide(id, 'accept', '');
  // B is integrated as E with every check passing: C, replaced on next, no longer decides anything.
  const E = 'e'.repeat(40);
  await turn(await claim(s.a.executionTarget), {...merged({sourceRevision: B, integratedRevision: E, sameTreeAsSource: false}, [check('CI / test', 'passing', 30, E)]), outputs: [{kind: 'commit', repository: REPO, branch: 'next', commit: E}]});
  expect(await item(id)).toMatchObject({state: 'accepted', outcome: 'completed', integration: {sourceRevision: B, integratedRevision: E}, blockingChecks: []});
});

for (const [failing, passing] of [[1, 119], [119, 1]] as const) {
  it(`keeps earlier passes on the same integrated commit when a retry reconciles it (${failing} failing, ${passing} passing)`, async () => {
    const s = await setup(), id = await reviewed(s);
    await store.work.decide(id, 'accept', '');
    const names = Array.from({length: failing + passing}, (_, i) => `Other ${i}`);
    // CI / test passed on A and carries over to the same tree; 120 other checks are read on C.
    await sameTree(s, names.map((n, i) => check(n, i < failing ? 'failing' : 'passing', 10, C)));
    const view = await item(id);
    expect(view.pending?.kind).toBe('checks_blocking');
    expect(view.finishStatus?.next).not.toContain('a retry alone is refused');
    await store.work.decide(id, 'send_back', 'Rerun the failing ones.');
    // The retry reads the required check and the failures again; the earlier passes on C still hold.
    await turn(await claim(s.a.executionTarget), merged({reconciled: true}, [check('CI / test', 'passing', 20, C), ...names.slice(0, failing).map(n => check(n, 'passing', 20, C))]));
    expect(await item(id)).toMatchObject({state: 'accepted', outcome: 'completed', blockingChecks: []});
  });
}

// Review round 8 regression.
it('keeps the failing readings of a result rejected at turn end, so a retry on another commit cannot skip them', async () => {
  const s = await setup(), id = await reviewedTwo(s);
  await store.work.setChecksNotRequired(id, ['CI / test']);
  const finish = await claim(s.a.executionTarget);
  await submit(finish, merged({}, [check('CI / deploy', 'failing', 10, C)]));
  // CI / test is required again before the turn ends: the result is rejected, C stays bound, and so does its failure.
  await store.work.setChecksNotRequired(id, []);
  await complete(finish);
  expect(await item(id)).toMatchObject({pending: {kind: 'blocked'}, finishStatus: {attempts: [{outcome: 'rejected', integratedRevision: C}]}});
  expect((await status(id))?.issues.some(i => i.kind === 'check' && i.text.startsWith('CI / deploy'))).toBe(true);
  await store.work.decide(id, 'answer', '');
  const retry = await claim(s.a.executionTarget);
  expect(retry.task?.work?.finish).toMatchObject({integrated: [{sourceRevision: A, integratedRevision: C}], failedChecks: [{name: 'CI / deploy', revision: C, at: at(10)}]});
  // B integrated as D with every check passing on D does not complete: the failure on C is unread.
  const onD = {...merged({sourceBranch: 'work/b', sourceRevision: B, integratedRevision: D}, [check('CI / test', 'passing', 20, D), check('CI / deploy', 'passing', 20, D)]), outputs: on(D)};
  await expect(submit(retry, onD)).rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining('"CI / deploy" on')}});
  // Nor does D without CI / deploy at all.
  await expect(submit(retry, {...onD, externalChecks: [check('CI / test', 'passing', 20, D)]})).rejects.toMatchObject({code: 'finish_result_invalid'});
  // C reconciled with both checks read again after the failure completes.
  await turn(retry, merged({reconciled: true}, [check('CI / test', 'passing', 20, C), check('CI / deploy', 'passing', 20, C)]));
  expect(await item(id)).toMatchObject({state: 'accepted', integration: {integratedRevision: C}});
});

// Review round 9 regression.
it.each([['a full commit', C], ['no revision', undefined], ['a shortened commit', C.slice(0, 10)]] as const)('keeps a failing reading on the target branch at %s when the result is rejected at turn end', async (_label, revision) => {
  const s = await setup(), id = await reviewed(s);
  await store.work.setChecksNotRequired(id, ['CI / test']);
  await store.work.decide(id, 'accept', '');
  const finish = await claim(s.a.executionTarget);
  const NEXT = {kind: 'branch', repository: REPO, branch: 'next'};
  await submit(finish, {...merged({}, [check('CI / build', 'passing', 10, C), (({revision: _r, ...k}) => revision ? {...k, revision} : k)(check('CI / deploy', 'failing', 10, C, 2))]), outputs: [...on(C), NEXT]});
  await store.work.setChecksNotRequired(id, []);
  await complete(finish);
  expect(await item(id)).toMatchObject({pending: {kind: 'blocked'}});
  await store.work.decide(id, 'answer', '');
  const retry = await claim(s.a.executionTarget);
  expect(retry.task?.work?.finish?.failedChecks).toEqual([{name: 'CI / deploy', revision: C, at: at(10)}]);
  // Only CI / test on reconciled C, or an older deploy pass, does not complete it.
  await expect(submit(retry, merged({reconciled: true}, [check('CI / test', 'passing', 20, C)]))).rejects.toMatchObject({code: 'finish_result_invalid'});
  await expect(submit(retry, merged({reconciled: true}, [check('CI / test', 'passing', 20, C), check('CI / deploy', 'passing', 5, C)]))).rejects.toMatchObject({code: 'finish_result_invalid'});
  await turn(retry, merged({reconciled: true}, [check('CI / test', 'passing', 20, C), check('CI / deploy', 'passing', 20, C)]));
  expect(await item(id)).toMatchObject({state: 'accepted', integration: {integratedRevision: C}});
});
