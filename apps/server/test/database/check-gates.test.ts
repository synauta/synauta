// SPDX-License-Identifier: AGPL-3.0-only
// Q2 Checks decide completion: a required check that fails, waits, was cancelled, could not be read or is stale
// stops an item from completing. Reviewers cannot approve while one is known to fail, the owner sees them first
// and waives them only with a note, a passing rerun supersedes a failure with its provenance, and a finish whose
// checks fail waits for the owner.
import {legacyPlan} from './legacy-plan.js';
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, WorkDecision, WorkItemCreate, type Feature, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ON_REVIEW, ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Check gates test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

const CURRENT: Feature[] = ['task-handoff', 'execution-timing', 'dispatch', 'work-planning', 'criteria-status', 'external-checks', 'check-gates', 'room-checks'];
const OLDER: Feature[] = ['task-handoff', 'execution-timing', 'dispatch', 'work-planning', 'criteria-status'];
async function setup(features: {reviewer?: Feature[]} = {}) {
  const room = await store.createRoom({title: 'Fair website', mode: 'collaborative', limits: {}});
  const a = await store.createModel({name: 'Builder', providerRef: 'mock', model: 'a'}), b = await store.createModel({name: 'Checker', providerRef: 'mock', model: 'b'});
  const maker = await store.addParticipant(room.id, {modelId: a.id, handle: 'builder', displayName: 'Builder', position: 0});
  const reviewer = await store.addParticipant(room.id, {modelId: b.id, handle: 'checker', displayName: 'Checker', position: 1});
  await runners.register(a.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: CURRENT, instances: [{id: a.id, capabilities: chatCapabilities}], repositoryBindings: []});
  await runners.register(b.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: features.reviewer ?? CURRENT, instances: [{id: b.id, capabilities: chatCapabilities}], repositoryBindings: []});
  const spec = (extra: object = {}) => WorkItemCreate.parse({title: 'Publish the fair page', brief: 'A page for the fair.', acceptance: ['The page builds'], makerId: maker.id, reviewerIds: [reviewer.id], ...extra});
  return {room, a, b, maker, reviewer, spec};
}
/** A plan in a room that accepts reviewed work, with one item. */
async function inPlan(s: Awaited<ReturnType<typeof setup>>, extra: object = {}) {
  await store.updateRoom(s.room.id, {authorization: ON_REVIEW});
  const plan = await legacyPlan(store.work.plans, s.room.id, {title: 'Fair', items: [s.spec(extra)]});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  return {plan, id: (await store.work.plans.get(plan.id)).items[0]!.workItemId!};
}
const claim = async (target: string) => (await runners.claim(target.slice(7), randomUUID())).work!;
const submit = async (w: RemoteWork, result: object) => runners.event(w.instance.executionTarget.slice(7), EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result: result as TurnResultInput}}));
const complete = (w: RemoteWork) => runners.complete(w.instance.executionTarget.slice(7), CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic reply'}));
async function turn(w: RemoteWork, result: object) { await submit(w, result); await complete(w); }
const PR = {kind: 'pull_request', url: 'https://example.com/fair/pull/7'};
const KEY = `url:${PR.url}`;
/** Observation times within the last hour, from one fixed start so repeated calls agree. */
const START = Date.now() - 60 * 60000;
const at = (minutes: number) => new Date(START + minutes * 60000).toISOString();
const A = 'a'.repeat(40), B = 'b'.repeat(40);
const check = (name: string, status: string, minute: number, over: object = {}) => ({output: 1, name, status, observedAt: at(minute), revision: A,
  ...status === 'failing' || status === 'unavailable' ? {summary: status === 'failing' ? 'Two tests failed.' : 'The provider did not answer.'} : {}, ...over});
const ready = (externalChecks?: object[]) => ({type: 'ready_for_review', summary: 'Built.', checks: 'All tests pass locally.', outputs: [PR], ...externalChecks ? {externalChecks} : {}});
const approve = (externalChecks?: object[]) => ({type: 'verdict', verdict: 'approve', summary: 'Fine.', findings: [], outputs: [PR], criteria: [{criterion: 1, status: 'met', reason: 'Built.'}], ...externalChecks ? {externalChecks} : {}});
const changes = (externalChecks?: object[]) => ({type: 'verdict', verdict: 'changes_requested', summary: 'CI fails.', findings: [{severity: 'high', description: 'Fix the remote test.'}], outputs: [PR], criteria: [{criterion: 1, status: 'not_met', reason: 'Fails remotely.'}], ...externalChecks ? {externalChecks} : {}});
const item = async (id: string) => (await store.work.get(id)).item;
/** The owner's waiver of a check as the item lists it: the exact reading shown. */
const waiverOf = (c: {outputKey: string; name: string; status: 'pending' | 'passing' | 'failing' | 'cancelled' | 'unavailable' | 'not_applicable'; observedAt: string; revision: string | null}) =>
  ({outputKey: c.outputKey, name: c.name, status: c.status, observedAt: c.observedAt, revision: c.revision});

it('local pass, remote fail: the reviewer cannot approve, and a fresh passing rerun supersedes the failure and completes the item', async () => {
  const s = await setup(), {id} = await inPlan(s);
  // The maker's prose says the tests pass locally; the remote check fails.
  await turn(await claim(s.a.executionTarget), ready([check('CI / test', 'failing', 1), check('lint', 'passing', 1)]));
  expect((await item(id)).blockingChecks.map(c => [c.name, c.status, c.blockingReason])).toEqual([['CI / test', 'failing', 'Failing: Two tests failed.']]);
  const review = await claim(s.b.executionTarget);
  // The reviewer is told what blocks, and the connector learns what is known to fail.
  expect(review.task?.work?.carry).toMatch(/^Required checks that block completion now \(report each again in your verdict\):\n- CI \/ test on https:\/\/example.com\/fair\/pull\/7: Failing: Two tests failed\./);
  expect(review.task?.work?.checks).toEqual({notRequired: [], failing: [{outputKey: KEY, name: 'CI / test', observedAt: at(1), reportedBy: 'maker', round: 1, revision: A}]});
  // An approval that does not read the failing check again, or reports it failing, is refused.
  await expect(submit(review, approve())).rejects.toMatchObject({code: 'work_checks_failing'});
  await expect(submit(review, approve([check('CI / test', 'failing', 2)]))).rejects.toMatchObject({code: 'work_checks_failing'});
  // An approval that reads it again, still failing a minute earlier than the maker's reading, does not supersede it either.
  await expect(submit(review, approve([check('CI / test', 'passing', 0)]))).rejects.toMatchObject({code: 'work_checks_failing'});
  await turn(review, changes([check('CI / test', 'failing', 2)]));
  // Retry: the maker fixes the test and reruns the remote check.
  await turn(await claim(s.a.executionTarget), ready([check('CI / test', 'passing', 10), check('lint', 'passing', 10)]));
  let view = await item(id);
  expect(view.blockingChecks).toEqual([]);
  expect(view.externalChecks.find(c => c.name === 'CI / test')).toMatchObject({status: 'passing', reportedBy: 'maker', round: 2, supersedes: {status: 'failing', reportedBy: 'reviewer', round: 1, observedAt: at(2), summary: 'Two tests failed.'}});
  await turn(await claim(s.b.executionTarget), approve([check('CI / test', 'passing', 11), check('lint', 'passing', 11)]));
  view = await item(id);
  expect(view.state).toBe('accepted');
  expect(view.outcome).toBe('completed');
});

it('stale success: a pass the maker did not report again is not current, so the approval goes to the owner', async () => {
  const s = await setup(), {id} = await inPlan(s);
  await turn(await claim(s.a.executionTarget), ready([check('CI / test', 'passing', 1), check('lint', 'passing', 1)]));
  await turn(await claim(s.b.executionTarget), changes([check('CI / test', 'passing', 2), check('lint', 'passing', 2)]));
  // The maker hands the pull request in again on a new commit and reports only lint.
  await turn(await claim(s.a.executionTarget), ready([check('lint', 'passing', 5, {revision: B})]));
  await turn(await claim(s.b.executionTarget), approve([check('lint', 'passing', 6, {revision: B})]));
  const view = await item(id);
  expect(view.state).toBe('ready_for_you');
  expect(view.blockingChecks.map(c => [c.name, c.current])).toEqual([['CI / test', false]]);
  expect(view.blockingChecks[0]!.blockingReason).toMatch(/^Passed, but the result is stale: /);
  expect(view.pending?.detail).toMatch(/^Required checks block completion; accepting waives them:\n- CI \/ test on https:\/\/example.com\/fair\/pull\/7: Passed, but the result is stale/);
  expect(view.decision?.options[0]?.label).toBe('Waive 1 blocking check and accept');
});

it('unavailable provider: the item waits for the owner, who cannot accept without waiving it; owner rejection and retry complete it', async () => {
  const s = await setup(), {id} = await inPlan(s);
  await turn(await claim(s.a.executionTarget), ready([check('CI / test', 'unavailable', 1)]));
  // Pending and unavailable checks do not stop the approval, but the item does not complete.
  await turn(await claim(s.b.executionTarget), approve([check('CI / test', 'unavailable', 2), check('deploy preview', 'pending', 2)]));
  let view = await item(id);
  expect(view.state).toBe('ready_for_you');
  expect(view.blockingChecks.map(c => [c.name, c.status])).toEqual([['CI / test', 'unavailable'], ['deploy preview', 'pending']]);
  // Accepting needs every blocking check waived, with a note.
  await expect(store.work.decide(id, 'accept', '')).rejects.toMatchObject({code: 'work_checks_blocking'});
  await expect(store.work.decide(id, 'accept', 'Fine.', [waiverOf(view.blockingChecks[0]!)])).rejects.toMatchObject({code: 'work_checks_blocking', details: {checks: [{name: 'deploy preview', reason: 'Not finished yet.'}]}});
  expect(() => WorkDecision.parse({decision: 'accept', waiveChecks: [waiverOf(view.blockingChecks[0]!)]})).toThrow();
  expect((await item(id)).state).toBe('ready_for_you');
  // The owner rejects it: another round, and the maker reads the checks again.
  await store.work.decide(id, 'send_back', 'Read the checks again once the provider is back.');
  await turn(await claim(s.a.executionTarget), ready([check('CI / test', 'passing', 20), check('deploy preview', 'passing', 20)]));
  // Each report names the one it replaced: the maker's rerun replaced the reviewer's unavailable reading.
  expect((await item(id)).externalChecks.find(c => c.name === 'CI / test')?.supersedes).toMatchObject({status: 'unavailable', reportedBy: 'reviewer', observedAt: at(2)});
  await turn(await claim(s.b.executionTarget), approve([check('CI / test', 'passing', 21), check('deploy preview', 'passing', 21)]));
  view = await item(id);
  expect(view).toMatchObject({state: 'accepted', outcome: 'completed', blockingChecks: []});
  expect(view.externalChecks.find(c => c.name === 'CI / test')?.supersedes).toMatchObject({status: 'passing', reportedBy: 'maker', observedAt: at(20)});
});

it('records the owner\'s waiver of blocking checks, shows it with the check, and completes the item', async () => {
  const s = await setup();
  const created = await store.work.create(s.room.id, s.spec());
  await turn(await claim(s.a.executionTarget), ready([check('deploy', 'cancelled', 1)]));
  await turn(await claim(s.b.executionTarget), approve([check('deploy', 'cancelled', 2)]));
  expect((await item(created.id)).decision?.recommendation).toMatch(/^1 required check blocks completion/);
  const shown = (await item(created.id)).blockingChecks[0]!;
  await pool.query("UPDATE rooms SET contitext_project='example/demo',contitext_connection=gen_random_uuid(),record_milestones=true WHERE id=$1",[s.room.id]);
  await store.work.decide(created.id, 'accept', 'Deploy is not part of this item.', [{...waiverOf(shown), name: 'DEPLOY'}]);
  const recorded = await pool.query("SELECT payload FROM contitext_outbox WHERE room_id=$1 AND kind='decision'",[s.room.id]);
  expect(recorded.rows).toMatchObject([{payload:{text:expect.stringMatching(/exception.*deploy[\s\S]*Deploy is not part/i)}}]);
  await pool.query('UPDATE rooms SET record_milestones=false WHERE id=$1',[s.room.id]);
  const view = await item(created.id);
  expect(view).toMatchObject({state: 'accepted', outcome: 'completed', blockingChecks: []});
  expect(view.externalChecks[0]).toMatchObject({blocking: false, waived: {status: 'cancelled', note: 'Deploy is not part of this item.', blockingReason: 'Cancelled before it finished.', outputKey: KEY}});
  const events = (await store.work.get(created.id)).events.filter(e => e.type === 'checks_waived');
  expect(events).toHaveLength(1);
  expect(events[0]!.detail).toMatchObject({note: 'Deploy is not part of this item.', checks: [{name: 'deploy', status: 'cancelled'}]});
});

it('holds a finish whose required checks fail for the owner; sending it back runs the finish again', async () => {
  const s = await setup(), {id} = await inPlan(s, {finishInstruction: 'Merge the pull request into the integration branch and report its checks.'});
  await turn(await claim(s.a.executionTarget), ready([check('CI / test', 'passing', 1)]));
  await turn(await claim(s.b.executionTarget), approve([check('CI / test', 'passing', 2)]));
  // The finish names no exact target, so the owner accepts.
  await store.work.decide(id, 'accept', '');
  let finish = await claim(s.a.executionTarget);
  expect(finish.task?.work?.stage).toBe('finish');
  const merged = {kind: 'commit', repository: 'example/fair', branch: 'next', commit: B};
  await turn(finish, {type: 'ready_for_review', summary: 'Merged.', checks: '', outputs: [merged], externalChecks: [check('CI / test', 'failing', 5, {revision: B})]});
  let view = await item(id);
  expect(view).toMatchObject({state: 'waiting_for_you', outcome: 'needs_you', pending: {kind: 'checks_blocking'}});
  expect(view.pending?.detail).toMatch(/^Required checks block completion:\n- CI \/ test on example\/fair @ bbbbbbbbbbbb: Failing: Two tests failed\./);
  expect(view.decision?.options.map(o => o.action)).toEqual(['send_back', 'accept', 'stop']);
  await store.work.decide(id, 'send_back', 'Fix the integration branch.');
  finish = await claim(s.a.executionTarget);
  expect(finish.task?.work).toMatchObject({stage: 'finish'});
  expect(finish.task?.work?.carry).toContain('Required checks blocked completion after the finish:');
  await turn(finish, {type: 'ready_for_review', summary: 'Fixed.', checks: '', outputs: [merged], externalChecks: [check('CI / test', 'passing', 15, {revision: B})]});
  view = await item(id);
  expect(view).toMatchObject({state: 'accepted', outcome: 'completed'});
});

it('does not complete on an approval that leaves out a required check, and names what it left out', async () => {
  const s = await setup(), {plan, id} = await inPlan(s);
  await store.work.plans.update(plan.id, {checksNotRequired: ['docs']});
  await turn(await claim(s.a.executionTarget), ready([check('CI / test', 'passing', 1), check('docs', 'passing', 1)]));
  // Reporting only a check that is not required does not evaluate the required one.
  await turn(await claim(s.b.executionTarget), approve([check('docs', 'passing', 2)]));
  let view = await item(id);
  expect(view.state).toBe('ready_for_you');
  expect(view.blockingChecks).toEqual([]);
  expect(view.pending?.detail).toMatch(/^The approval did not report these required checks, so the reviewer did not evaluate them: CI \/ test\./);
  // The same with no checks at all.
  const other = await inPlan(s);
  await turn(await claim(s.a.executionTarget), ready([check('CI / test', 'passing', 1)]));
  await turn(await claim(s.b.executionTarget), approve());
  view = await item(other.id);
  expect(view.state).toBe('ready_for_you');
  expect(view.pending?.detail).toMatch(/did not evaluate them: CI \/ test\./);
});

it('keeps a failure on the delivered commit when a reviewer reads a pass on another commit', async () => {
  const s = await setup(), {id} = await inPlan(s);
  const branch = {kind: 'branch', repository: 'example/fair', branch: 'next'};
  // The maker delivers the branch at B, where CI fails.
  await turn(await claim(s.a.executionTarget), {...ready([check('CI / test', 'failing', 1, {revision: B})]), outputs: [branch]});
  const review = await claim(s.b.executionTarget);
  expect(review.task?.work?.checks?.failing).toMatchObject([{name: 'CI / test', revision: B}]);
  // A later pass on A is not a reading of B: the approval is refused.
  await expect(submit(review, {...approve([check('CI / test', 'passing', 5, {revision: A})]), outputs: [branch]})).rejects.toMatchObject({code: 'work_checks_failing'});
  await turn(review, {...changes([check('CI / test', 'passing', 5, {revision: A})]), outputs: [branch]});
  let view = await item(id);
  expect(view.blockingChecks.map(c => [c.name, c.status, c.revision])).toEqual([['CI / test', 'failing', B]]);
  const other = view.externalChecks.find(c => c.revision === A)!;
  expect(other).toMatchObject({current: false, blocking: false, staleReason: `It ran on ${A.slice(0, 12)}; the maker handed this output in at ${B.slice(0, 12)}.`});
  // A pass read on B supersedes the failure; reports of A stay as history.
  await turn(await claim(s.a.executionTarget), {...ready([check('CI / test', 'passing', 10, {revision: B})]), outputs: [branch]});
  await turn(await claim(s.b.executionTarget), {...approve([check('CI / test', 'passing', 11, {revision: B})]), outputs: [branch]});
  view = await item(id);
  expect(view).toMatchObject({state: 'accepted', blockingChecks: []});
  expect(view.externalChecks.find(c => c.revision === A)?.supersededBy).toMatchObject({status: 'passing', revision: B});
});

it('does not carry a waiver over to a later report of the same check', async () => {
  const s = await setup(), {id} = await inPlan(s, {finishInstruction: 'Merge the pull request and report its checks.'});
  await turn(await claim(s.a.executionTarget), ready([check('CI / test', 'pending', 1)]));
  await turn(await claim(s.b.executionTarget), approve([check('CI / test', 'pending', 2)]));
  const decision = WorkDecision.parse({decision: 'accept', note: 'CI is slow today; accepting.', waiveChecks: (await item(id)).blockingChecks.map(waiverOf)});
  await store.work.decide(id, decision.decision, decision.note, decision.waiveChecks);
  expect((await item(id)).externalChecks[0]?.waived).toMatchObject({status: 'pending', observedAt: at(2), revision: A});
  // The finish reads CI failing on B: the waiver of the pending reading on A does not cover it.
  const finish = await claim(s.a.executionTarget);
  await turn(finish, {...ready([check('CI / test', 'failing', 5, {revision: B})]), summary: 'Merged.'});
  const view = await item(id);
  expect(view).toMatchObject({state: 'waiting_for_you', pending: {kind: 'checks_blocking'}});
  expect(view.blockingChecks.map(c => [c.status, c.revision, c.waived])).toEqual([['failing', B, null]]);
  // Replaying the first decision, as a stale page or a retry would, is refused whole: nothing new is waived.
  await expect(store.work.decide(id, decision.decision, decision.note, decision.waiveChecks)).rejects.toMatchObject({code: 'work_checks_changed', details: {checks: [{name: 'CI / test'}]}});
  expect(await item(id)).toMatchObject({state: 'waiting_for_you', blockingChecks: [{status: 'failing', waived: null}]});
  // Waiving what is listed now completes it.
  await store.work.decide(id, 'accept', 'Accepted with the failing CI on the integration branch.', (await item(id)).blockingChecks.map(waiverOf));
  expect(await item(id)).toMatchObject({state: 'accepted', outcome: 'completed'});
});

it('lets a newer full-id report retire an older report on a shortened id, with provenance', async () => {
  const s = await setup(), {id} = await inPlan(s);
  await turn(await claim(s.a.executionTarget), ready([check('CI / test', 'failing', 1, {revision: 'aaaaaaa'})]));
  expect((await item(id)).blockingChecks.map(c => [c.status, c.commitUnknown])).toEqual([['failing', true]]);
  await turn(await claim(s.b.executionTarget), approve([check('CI / test', 'passing', 5)]));
  const view = await item(id);
  expect(view).toMatchObject({state: 'accepted', blockingChecks: []});
  const pass = view.externalChecks.find(c => c.status === 'passing')!, old = view.externalChecks.find(c => c.commitUnknown)!;
  expect(pass.supersedes).toMatchObject({status: 'failing', reportedBy: 'maker', revision: null});
  expect(old).toMatchObject({blocking: false, supersededBy: {status: 'passing', reportedBy: 'reviewer', revision: A}});
});

it('does not let an older full-id pass retire a newer report on a shortened id', async () => {
  const s = await setup(), {id} = await inPlan(s);
  await turn(await claim(s.a.executionTarget), ready([check('CI / test', 'passing', 1)]));
  // A later failure read on a shortened id: it cannot be matched to the commit, but an older pass does not hide it.
  await turn(await claim(s.b.executionTarget), approve([check('CI / test', 'failing', 5, {revision: 'aaaaaaa'})]));
  const view = await item(id);
  expect(view.state).toBe('ready_for_you');
  expect(view.blockingChecks.map(c => [c.status, c.commitUnknown])).toEqual([['failing', true]]);
});

it('accepts a waiver of every blocking check, however many there are', async () => {
  const s = await setup();
  const created = await store.work.create(s.room.id, s.spec());
  const names = (prefix: string) => Array.from({length: 40}, (_, i) => check(`${prefix} ${i}`, 'pending', 1));
  await turn(await claim(s.a.executionTarget), ready(names('maker')));
  await turn(await claim(s.b.executionTarget), changes(names('reviewer')));
  // The retry hands the output in again without the earlier checks: those 80 are stale, and 40 new ones are pending.
  await turn(await claim(s.a.executionTarget), ready(names('retry')));
  await turn(await claim(s.b.executionTarget), approve(names('retry')));
  const view = await item(created.id);
  expect(view.blockingChecks.length).toBe(120);
  const body = WorkDecision.parse({decision: 'accept', note: 'Waive them all.', waiveChecks: view.blockingChecks.map(waiverOf)});
  await store.work.decide(created.id, body.decision, body.note, body.waiveChecks);
  expect((await item(created.id)).state).toBe('accepted');
});

it('does not block on checks the owner marked as not required, on the plan or on the item', async () => {
  const s = await setup(), {plan, id} = await inPlan(s);
  const updated = await store.work.plans.update(plan.id, {checksNotRequired: ['license/cla']});
  expect(updated.checksNotRequired).toEqual(['license/cla']);
  await turn(await claim(s.a.executionTarget), ready([check('license/cla', 'failing', 1), check('CI / test', 'passing', 1), check('docs', 'pending', 1)]));
  expect((await item(id)).blockingChecks.map(c => c.name)).toEqual(['docs']);
  const set = await store.work.setChecksNotRequired(id, ['Docs']);
  expect(set).toMatchObject({itemChecksNotRequired: ['Docs'], checksNotRequired: ['Docs', 'license/cla'], blockingChecks: []});
  expect(set.externalChecks.find(c => c.name === 'license/cla')).toMatchObject({required: false, blocking: false});
  const review = await claim(s.b.executionTarget);
  expect(review.task?.work?.checks?.notRequired).toEqual(['Docs', 'license/cla']);
  await turn(review, approve([check('license/cla', 'failing', 2), check('CI / test', 'passing', 2)]));
  expect((await item(id)).state).toBe('accepted');
});

it('still refuses an older reviewer\'s approval while the maker reported a required check failing', async () => {
  const s = await setup({reviewer: OLDER}), {id} = await inPlan(s);
  await turn(await claim(s.a.executionTarget), ready([check('CI / test', 'failing', 1)]));
  const review = await claim(s.b.executionTarget);
  // An older connector does not receive the gate in its context.
  expect(review.task?.work).not.toHaveProperty('checks');
  await expect(submit(review, approve())).rejects.toMatchObject({code: 'work_checks_failing'});
  await turn(review, changes());
  expect((await item(id)).state).not.toBe('accepted');
});

it('works as before for items without checks', async () => {
  const s = await setup(), {id} = await inPlan(s);
  await turn(await claim(s.a.executionTarget), ready());
  await turn(await claim(s.b.executionTarget), approve());
  expect(await item(id)).toMatchObject({state: 'accepted', outcome: 'completed', blockingChecks: [], externalChecks: []});
});

// Round 2 review: what counts is a reading of the delivered commit.
it('does not let a pass without a commit retire a failure on a shortened id', async () => {
  const s = await setup(), {id} = await inPlan(s);
  await turn(await claim(s.a.executionTarget), ready([check('CI / test', 'failing', 1, {revision: 'aaaaaaa'})]));
  await turn(await claim(s.b.executionTarget), approve([check('CI / test', 'passing', 5, {revision: undefined})]));
  const view = await item(id);
  expect(view.state).toBe('ready_for_you');
  expect(view.blockingChecks.map(c => [c.status, c.commitUnknown, c.supersededBy])).toEqual([['failing', true, null]]);
});

it('holds a branch to the commit the maker listed on it, even without a check of that commit', async () => {
  const s = await setup(), {id} = await inPlan(s);
  const branch = {kind: 'branch', repository: 'example/fair', branch: 'next'}, commit = {kind: 'commit', repository: 'example/fair', branch: 'next', commit: B};
  await turn(await claim(s.a.executionTarget), {...ready(), outputs: [branch, commit]});
  // The reviewer reads CI on the branch at A: not the delivered B.
  await turn(await claim(s.b.executionTarget), {...approve([check('CI / test', 'passing', 5, {revision: A})]), outputs: [branch, commit]});
  let view = await item(id);
  expect(view.state).toBe('ready_for_you');
  expect(view.blockingChecks.map(c => [c.name, c.revision, c.staleReason])).toEqual([['CI / test', A, `It ran on ${A.slice(0, 12)}; the maker handed this output in at ${B.slice(0, 12)}.`]]);
  expect(view.pending?.detail).toContain('The approval did not report these required checks, so the reviewer did not evaluate them: CI / test.');
  // A reading of B decides.
  const other = await inPlan(s);
  await turn(await claim(s.a.executionTarget), {...ready(), outputs: [branch, commit]});
  await turn(await claim(s.b.executionTarget), {...approve([check('CI / test', 'passing', 5, {revision: B})]), outputs: [branch, commit]});
  view = await item(other.id);
  expect(view).toMatchObject({state: 'accepted', blockingChecks: []});
});

it('does not count a reviewer\'s reading of another commit as evaluating the delivered one, nor show it as replaced by an older reading', async () => {
  for (const status of ['passing', 'unavailable']) {
    const s = await setup(), {id} = await inPlan(s);
    await turn(await claim(s.a.executionTarget), ready([check('CI / test', 'passing', 1, {revision: B})]));
    await turn(await claim(s.b.executionTarget), approve([check('CI / test', status, 5, {revision: A})]));
    const view = await item(id);
    expect(view.state).toBe('ready_for_you');
    expect(view.blockingChecks).toEqual([]);
    expect(view.pending?.detail).toContain('did not evaluate them: CI / test.');
    const onA = view.externalChecks.find(c => c.revision === A)!, onB = view.externalChecks.find(c => c.revision === B)!;
    // The maker's reading on B was read before the reviewer's on A: it decides, but it does not replace the newer reading.
    expect(onB).toMatchObject({current: true, supersedes: null});
    expect(onA).toMatchObject({current: false, blocking: false, supersededBy: null});
  }
});

it('lets a recovered provider\'s reading of the delivered commit replace an earlier reading without a commit', async () => {
  for (const status of ['unavailable', 'failing']) {
    const s = await setup(), {id} = await inPlan(s);
    await turn(await claim(s.a.executionTarget), ready([check('CI / test', status, 1, {revision: undefined})]));
    expect((await item(id)).blockingChecks.map(c => c.status)).toEqual([status]);
    await turn(await claim(s.b.executionTarget), approve([check('CI / test', 'passing', 5)]));
    const view = await item(id);
    expect(view).toMatchObject({state: 'accepted', blockingChecks: []});
    expect(view.externalChecks.find(c => c.status === 'passing')).toMatchObject({revision: A, supersedes: {status, revision: null, reportedBy: 'maker'}});
    expect(view.externalChecks.find(c => c.status === status)).toMatchObject({blocking: false, supersededBy: {status: 'passing', revision: A}});
  }
});

it('refuses an approval while a failure without a commit is newer than the reading of the delivered commit', async () => {
  const s = await setup(), {id} = await inPlan(s);
  await turn(await claim(s.a.executionTarget), ready([check('CI / test', 'passing', 1), check('lint', 'passing', 1)]));
  await turn(await claim(s.b.executionTarget), changes([check('CI / test', 'failing', 5, {revision: undefined}), check('lint', 'passing', 5)]));
  let view = await item(id);
  expect(view.blockingChecks.map(c => [c.status, c.revision])).toEqual([['failing', null]]);
  await turn(await claim(s.a.executionTarget), ready([check('CI / test', 'passing', 3), check('lint', 'passing', 6)]));
  // The maker's reading at minute 3 is older than the failure at minute 5, which may be about the same commit.
  view = await item(id);
  expect(view.blockingChecks.map(c => [c.status, c.revision])).toEqual([['failing', null]]);
  const review = await claim(s.b.executionTarget);
  await expect(submit(review, approve([check('CI / test', 'passing', 4), check('lint', 'passing', 7)]))).rejects.toMatchObject({code: 'work_checks_failing'});
  await turn(review, approve([check('CI / test', 'passing', 8), check('lint', 'passing', 8)]));
  expect((await item(id)).state).toBe('accepted');
});

// Round 3 review: a verdict never moves the delivered commit, and an approval cannot leave a failure that may be about it.
it('keeps the maker\'s delivered commit when a verdict lists another commit on the branch', async () => {
  for (const status of ['pending', 'unavailable', 'cancelled', 'passing']) {
    const s = await setup(), {id} = await inPlan(s);
    const branch = {kind: 'branch', repository: 'example/fair', branch: 'next'};
    const onB = {kind: 'commit', repository: 'example/fair', branch: 'next', commit: B}, onA = {kind: 'commit', repository: 'example/fair', branch: 'next', commit: A};
    await turn(await claim(s.a.executionTarget), {...ready([check('CI / test', status, 1, {revision: B})]), outputs: [branch, onB]});
    await turn(await claim(s.b.executionTarget), {...approve([check('CI / test', 'passing', 5, {revision: A})]), outputs: [branch, onA]});
    const view = await item(id);
    expect(view.state).toBe('ready_for_you');
    expect(view.externalChecks.find(c => c.revision === A)).toMatchObject({current: false, staleReason: `It ran on ${A.slice(0, 12)}; the maker handed this output in at ${B.slice(0, 12)}.`});
    if (status !== 'passing') expect(view.blockingChecks.map(c => [c.status, c.revision])).toEqual([[status, B]]);
    expect(view.pending?.detail).toContain('did not evaluate them: CI / test.');
  }
  // Control: a verdict repeating B with CI passing on B completes it.
  const s = await setup(), {id} = await inPlan(s);
  const branch = {kind: 'branch', repository: 'example/fair', branch: 'next'}, onB = {kind: 'commit', repository: 'example/fair', branch: 'next', commit: B};
  await turn(await claim(s.a.executionTarget), {...ready([check('CI / test', 'pending', 1, {revision: B})]), outputs: [branch, onB]});
  await turn(await claim(s.b.executionTarget), {...approve([check('CI / test', 'passing', 5, {revision: B})]), outputs: [branch, onB]});
  expect((await item(id)).state).toBe('accepted');
});

it('refuses an approval that would leave a failure without a commit while the delivered commit is known', async () => {
  const s = await setup(), {id} = await inPlan(s);
  await turn(await claim(s.a.executionTarget), ready([check('CI / test', 'failing', 1, {revision: undefined}), check('lint', 'passing', 1, {revision: B})]));
  const review = await claim(s.b.executionTarget);
  // The connector is told the failure must be read again on B, the delivered commit.
  expect(review.task?.work?.checks?.failing).toMatchObject([{name: 'CI / test', revision: B}]);
  // A newer pass on A is not a reading of B: refused, nothing recorded.
  await expect(submit(review, approve([check('CI / test', 'passing', 5, {revision: A}), check('lint', 'passing', 5, {revision: B})]))).rejects.toMatchObject({code: 'work_checks_failing'});
  expect((await item(id)).state).not.toBe('ready_for_you');
  // Control: a pass on B resolves it.
  await turn(review, approve([check('CI / test', 'passing', 5, {revision: B}), check('lint', 'passing', 5, {revision: B})]));
  expect((await item(id)).state).toBe('accepted');
});

it('combines live room, plan and item exemptions and restores only room-only checks at acceptance', async () => {
  const s = await setup();
  const plan = await legacyPlan(store.work.plans, s.room.id, {title: 'Drafts', items: [s.spec()]});
  const id = (await store.work.plans.start(plan.id, [plan.items[0]!.id])).items[0]!.workItemId!;
  await store.updateRoom(s.room.id, {checksNotRequired: ['Preview', 'docs', 'Layout']});
  expect(await store.work.plans.update(plan.id, {checksNotRequired: ['Docs', 'Spelling']}))
    .toMatchObject({roomChecksNotRequired: ['Preview', 'docs', 'Layout'], checksNotRequired: ['Docs', 'Spelling']});
  await store.work.setChecksNotRequired(id, ['layout', 'Index']);
  const names = ['layout', 'Index', 'Docs', 'Spelling', 'Preview'];
  const make = await claim(s.a.executionTarget);
  expect(make.task?.work?.checks?.notRequired).toEqual(names);
  await turn(make, ready(names.map(n => check(n, 'failing', 1))));
  const review = await claim(s.b.executionTarget);
  expect(review.task?.work?.checks).toEqual({notRequired: names, failing: []});
  await turn(review, approve(names.map(n => check(n, 'failing', 2))));
  expect(await item(id)).toMatchObject({state: 'ready_for_you', blockingChecks: []});
  await store.updateRoom(s.room.id, {checksNotRequired: []});
  const waiting = await item(id);
  expect(waiting.checksNotRequired).toEqual(names.slice(0, 4));
  expect(waiting.blockingChecks.map(c => c.name)).toEqual(['Preview']);
  expect(waiting.decision?.recommendation).toMatch(/^1 required check blocks completion/);
  await expect(store.work.decide(id, 'accept', '')).rejects.toMatchObject({code: 'work_checks_blocking'});
  await store.updateRoom(s.room.id, {checksNotRequired: ['PREVIEW']});
  await store.work.decide(id, 'accept', '');
  expect((await item(id)).state).toBe('accepted');
});

it('inherits room settings on new standalone and planned work, including all three full lists', async () => {
  const s = await setup();
  const names = (scope: string) => Array.from({length: 40}, (_, i) => scope + i);
  await store.updateRoom(s.room.id, {checksNotRequired: names('Room')});
  const {plan, id} = await inPlan(s);
  expect(plan.roomChecksNotRequired).toEqual(names('Room'));
  await store.work.plans.update(plan.id, {checksNotRequired: names('Plan')});
  await store.work.setChecksNotRequired(id, names('Item'));
  const make = await claim(s.a.executionTarget);
  expect(make.task?.work?.checks?.notRequired).toEqual([...names('Item'), ...names('Plan'), ...names('Room')]);
  await turn(make, ready([check('Room39', 'failing', 1)]));
  await turn(await claim(s.b.executionTarget), approve([check('Room39', 'failing', 2)]));
  expect((await item(id)).state).toBe('accepted');
  const standalone = await store.work.create(s.room.id, s.spec());
  expect(standalone.checksNotRequired).toEqual(names('Room'));
});
