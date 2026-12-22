// SPDX-License-Identifier: AGPL-3.0-only
// Q2 External checks in outcomes: makers and reviewers report the status of their outputs' external checks;
// the item shows the latest report of each with whether it is still current, the next agent learns about
// them, and connectors without the feature neither send nor receive them.
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, WorkDetail, WorkItemCreate, type Feature, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('External checks test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

const CURRENT: Feature[] = ['task-handoff', 'execution-timing', 'dispatch', 'criteria-status', 'external-checks'];
const OLDER: Feature[] = ['task-handoff', 'execution-timing', 'dispatch', 'criteria-status'];
async function setup(features: {maker?: Feature[]; reviewer?: Feature[]} = {}) {
  const room = await store.createRoom({title: 'Fair website', mode: 'collaborative', limits: {}});
  const a = await store.createModel({name: 'Builder', providerRef: 'mock', model: 'a'}), b = await store.createModel({name: 'Checker', providerRef: 'mock', model: 'b'});
  const maker = await store.addParticipant(room.id, {modelId: a.id, handle: 'builder', displayName: 'Builder', position: 0});
  const reviewer = await store.addParticipant(room.id, {modelId: b.id, handle: 'checker', displayName: 'Checker', position: 1});
  await runners.register(a.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: features.maker ?? CURRENT, instances: [{id: a.id, capabilities: chatCapabilities}], repositoryBindings: []});
  await runners.register(b.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: features.reviewer ?? CURRENT, instances: [{id: b.id, capabilities: chatCapabilities}], repositoryBindings: []});
  const item = await store.work.create(room.id, WorkItemCreate.parse({title: 'Publish the fair page', brief: 'A page for the fair.', acceptance: ['The page builds'], makerId: maker.id, reviewerIds: [reviewer.id]}));
  return {room, a, b, maker, reviewer, item};
}
const claim = async (target: string) => (await runners.claim(target.slice(7), randomUUID())).work!;
const submit = async (w: RemoteWork, result: object, sequence = 1) => runners.event(w.instance.executionTarget.slice(7), EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence, event: {type: 'turn_result', result: result as TurnResultInput}}));
const complete = (w: RemoteWork) => runners.complete(w.instance.executionTarget.slice(7), CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic reply'}));
async function turn(w: RemoteWork, result: object) { await submit(w, result); await complete(w); }
const PR = {kind: 'pull_request', url: 'https://example.com/fair/pull/7'};
const recent = (minutes = 0) => new Date(Date.now() - minutes * 60000).toISOString();
/** Full commit ids: commits match by full id only. */
const A = 'a'.repeat(40), B = 'b'.repeat(40);
const check = (name: string, status: string, over: object = {}) => ({output: 1, name, status, observedAt: recent(5), revision: A, ...over});
const ready = (externalChecks?: object[], outputs: object[] = [PR]) => ({type: 'ready_for_review', summary: 'Built.', checks: 'Ran the build.', outputs, ...externalChecks ? {externalChecks} : {}});
const approve = (externalChecks?: object[]) => ({type: 'verdict', verdict: 'approve', summary: 'Fine.', findings: [], outputs: [PR], criteria: [{criterion: 1, status: 'met', reason: 'Built.'}], ...externalChecks ? {externalChecks} : {}});
const changes = (externalChecks?: object[]) => ({type: 'verdict', verdict: 'changes_requested', summary: 'The tests fail.', findings: [{severity: 'high', description: 'Fix the test.'}], outputs: [PR], criteria: [{criterion: 1, status: 'not_met', reason: 'Fails.'}], ...externalChecks ? {externalChecks} : {}});
const item = async (id: string) => (await store.work.get(id)).item;

it('records a maker\'s and a reviewer\'s checks per output, shows the latest of each, and tells the next agent', async () => {
  const {a, b, item: created} = await setup();
  const make = await claim(a.executionTarget);
  // A check about an output the result does not list, or a failure without a summary, is refused within the turn.
  await expect(submit(make, ready([check('lint', 'passing', {output: 2})]))).rejects.toMatchObject({code: 'external_checks_invalid'});
  await expect(submit(make, ready([check('test', 'failing')]))).rejects.toMatchObject({code: 'external_checks_invalid'});
  await expect(submit(make, ready([check('test', 'passing', {status: 'green'})]))).rejects.toThrow();
  // Links with credentials, and names that clean up to the same name, are refused too.
  await expect(submit(make, ready([check('test', 'passing', {url: 'https://example.com/run?token=synthetic'})]))).rejects.toMatchObject({code: 'external_checks_invalid'});
  await expect(submit(make, ready([check('CI\ntest', 'failing', {summary: 'Broken.'}), check('CI test', 'passing')]))).rejects.toMatchObject({code: 'external_checks_invalid'});
  await turn(make, ready([check('lint', 'passing', {system: 'GitHub Actions'}), check('test (macos)', 'pending'),
    check('test (linux)', 'failing', {summary: 'Two tests failed; token=abc123 in /var/tmp/run.log', url: 'https://example.com/fair/runs/3'})]));

  let view = await item(created.id);
  expect(view.externalChecks.map(c => [c.name, c.status, c.reportedBy, c.current])).toEqual([['test (linux)', 'failing', 'maker', true], ['test (macos)', 'pending', 'maker', true], ['lint', 'passing', 'maker', true]]);
  // What an agent wrote is cleaned before it is stored and shown.
  expect(view.outputKeys).toEqual(['url:https://example.com/fair/pull/7']);
  expect(view.externalChecks.every(c => c.outputKey === view.outputKeys[0])).toBe(true);
  expect(view.externalChecks[0]).toMatchObject({output: PR, summary: 'Two tests failed; token=[redacted] in [local path]', url: 'https://example.com/fair/runs/3', revision: A, round: 1});
  const detail = WorkDetail.parse(await store.work.get(created.id));
  expect(detail.turns.find(t => t.stage === 'make')?.result).toMatchObject({externalChecks: [{name: 'lint', system: 'GitHub Actions'}, {name: 'test (macos)'}, {name: 'test (linux)', summary: 'Two tests failed; token=[redacted] in [local path]'}]});

  // The reviewer learns about them in its instructions and in the earlier results.
  const review = await claim(b.executionTarget);
  expect(review.task?.work?.carry).toContain('External checks:\n- https://example.com/fair/pull/7: 1 failing, 1 pending, 1 passing\n  - failing: test (linux) @ aaaaaaaaaaaa (Two tests failed; token=[redacted] in [local path]) https://example.com/fair/runs/3\n  - pending: test (macos) @ aaaaaaaaaaaa');
  expect(review.task?.work?.previous.at(-1)?.result).toMatchObject({externalChecks: [{name: 'lint'}, {name: 'test (macos)'}, {name: 'test (linux)'}]});
  await turn(review, changes([check('test (macos)', 'passing', {observedAt: recent(1)}), check('test (linux)', 'failing', {observedAt: recent(1), summary: 'Two tests failed.'})]));
  view = await item(created.id);
  expect(view.externalChecks.map(c => [c.name, c.status, c.reportedBy, c.current])).toEqual([['test (linux)', 'failing', 'reviewer', true], ['test (macos)', 'passing', 'reviewer', true], ['lint', 'passing', 'maker', true]]);
  // The maker learns the reviewer's checks with the findings.
  const again = await claim(a.executionTarget);
  expect(again.task?.work?.carry).toContain('External checks:\n- https://example.com/fair/pull/7: 1 failing, 1 passing\n  - failing: test (linux) @ aaaaaaaaaaaa (Two tests failed.)');

  // The maker hands in a new commit with only some checks: the others are stale.
  await turn(again, ready([check('test (linux)', 'passing', {revision: B, observedAt: recent(0)})]));
  view = await item(created.id);
  // Reports of different commits are kept apart (check gates): the failure on A stays as history, replaced by the pass on B.
  expect(view.externalChecks.map(c => [c.name, c.status, c.current])).toEqual([['test (linux)', 'passing', true], ['test (linux)', 'failing', false], ['test (macos)', 'passing', false], ['lint', 'passing', false]]);
  expect(view.externalChecks[1]!.supersededBy).toMatchObject({status: 'passing', revision: B, reportedBy: 'maker', round: 2});
  expect(view.externalChecks[0]!.supersedes).toMatchObject({status: 'failing', revision: A, reportedBy: 'reviewer'});
  expect(view.externalChecks[3]!.staleReason).toBe('It ran on aaaaaaaaaaaa; the maker handed this output in at bbbbbbbbbbbb.');
  await turn(await claim(b.executionTarget), approve([check('lint', 'passing', {revision: B, observedAt: recent(0)}), check('test (macos)', 'passing', {revision: B, observedAt: recent(0)})]));
  view = await item(created.id);
  expect(view.externalChecks.filter(c => !c.supersededBy).every(c => c.current && c.status === 'passing')).toBe(true);
  expect(view).toMatchObject({state: 'ready_for_you', outputs: [PR], blockingChecks: []});
});

it('works as before without external checks', async () => {
  const {a, b, item: created} = await setup();
  await turn(await claim(a.executionTarget), ready());
  const review = await claim(b.executionTarget);
  expect(review.task?.work?.carry).not.toContain('External checks');
  expect(review.task?.work?.previous.at(-1)?.result).not.toHaveProperty('externalChecks');
  await turn(review, approve());
  const view = await item(created.id);
  expect(view).toMatchObject({state: 'ready_for_you', outcome: 'needs_you', externalChecks: [], outputs: [PR], criteria: [{status: 'met'}]});
  expect(view.outputKeys).toEqual(['url:https://example.com/fair/pull/7']);
  const stored = await pool.query<{result: object}>("SELECT result FROM work_turns WHERE work_item_id=$1 AND stage='make'", [created.id]);
  expect(stored.rows[0]!.result).not.toHaveProperty('externalChecks');
  await store.work.decide(created.id, 'accept', '');
  expect((await item(created.id)).outcome).toBe('completed');
});

it('does not take checks from a connector without the feature', async () => {
  const older = await setup({maker: OLDER, reviewer: OLDER});
  await turn(await claim(older.a.executionTarget), ready([check('lint', 'passing')]));
  expect((await item(older.item.id)).externalChecks).toEqual([]);
  const stored = await pool.query<{result: object}>("SELECT result FROM work_turns WHERE work_item_id=$1 AND stage='make'", [older.item.id]);
  expect(stored.rows[0]!.result).not.toHaveProperty('externalChecks');
});

it('does not give checks to a connector without the feature', async () => {
  const mixed = await setup({reviewer: OLDER});
  await turn(await claim(mixed.a.executionTarget), ready([check('lint', 'failing', {summary: 'Style.'})]));
  expect((await item(mixed.item.id)).externalChecks).toHaveLength(1);
  const review = await claim(mixed.b.executionTarget);
  expect(review.task?.work?.previous.at(-1)?.result).not.toHaveProperty('externalChecks');
  expect(review.task?.work?.previous.at(-1)?.result).toMatchObject({type: 'ready_for_review', outputs: [PR]});
});

it('keeps the checks in the reviewer\'s instructions when the maker\'s report is long', async () => {
  const {a, b} = await setup();
  await turn(await claim(a.executionTarget), {...ready([check('test', 'failing', {summary: 'Two tests failed.'})]), summary: 'Long report. '.repeat(600)});
  const carry = (await claim(b.executionTarget)).task!.work!.carry;
  expect(carry.length).toBeLessThanOrEqual(3000);
  expect(carry).toMatch(/External checks:\n- https:\/\/example.com\/fair\/pull\/7: 1 failing\n {2}- failing: test @ aaaaaaaaaaaa \(Two tests failed.\)$/);
});

it('shows a check of a commit named by a shortened id as commit unknown, and never on the full commit', async () => {
  const {a, item: created} = await setup();
  await turn(await claim(a.executionTarget), ready([check('build', 'failing', {summary: 'Broken.'}), check('build', 'passing', {output: 2, revision: undefined})],
    [{kind: 'commit', repository: 'example/fair', branch: 'topic', commit: A}, {kind: 'commit', repository: 'example/fair', branch: 'topic', commit: 'aaaaaaa'}]));
  const view = await item(created.id);
  expect(view.outputKeys).toEqual([`commit:example/fair@${A}`, 'commit:example/fair@aaaaaaa']);
  expect(view.externalChecks.map(c => [c.status, c.outputKey, c.current, c.commitUnknown])).toEqual([
    ['failing', `commit:example/fair@${A}`, true, false], ['passing', 'commit:example/fair@aaaaaaa', false, true]]);
});

it('keeps a full-id failure when a later reading on the same output gives a shortened revision', async () => {
  const {a, b, item: created} = await setup();
  const out = [{kind: 'commit', repository: 'example/fair', commit: A}];
  await turn(await claim(a.executionTarget), ready([check('build', 'failing', {summary: 'Broken.', observedAt: recent(10)})], out));
  const review = await claim(b.executionTarget);
  // A pass on a shortened id does not supersede the failure, so an approval is refused (check gates); request changes instead.
  await expect(submit(review, {...approve([check('build', 'passing', {revision: 'aaaaaaa', observedAt: recent(1)})]), outputs: out})).rejects.toMatchObject({code: 'work_checks_failing'});
  await turn(review, {...changes([check('build', 'passing', {revision: 'aaaaaaa', observedAt: recent(1)})]), outputs: out});
  const view = await item(created.id);
  expect(view.externalChecks.map(c => [c.status, c.current, c.commitUnknown, c.revision])).toEqual([['failing', true, false, A], ['passing', false, true, null]]);
  const stored = await pool.query<{result: {externalChecks: {revision: string}[]}}>("SELECT result FROM work_turns WHERE work_item_id=$1 AND stage='review'", [created.id]);
  expect(stored.rows[0]!.result.externalChecks[0]!.revision).toBe('aaaaaaa');
});

it('tells the next agent in both handoffs which passes have an unknown commit', async () => {
  const {a, b} = await setup();
  const out = [{kind: 'commit', repository: 'example/fair', commit: A}];
  // Maker to reviewer: a pass with a shortened revision, and an exact-id control.
  await turn(await claim(a.executionTarget), ready([check('build', 'passing', {revision: 'aaaaaaa'}), check('lint', 'passing', {revision: A})], out));
  const review = await claim(b.executionTarget);
  expect(review.task?.work?.carry).toContain(`External checks:\n- example/fair @ ${A.slice(0, 12)}: 1 passing, 1 passing with unknown commit\n  - passing: build @ commit unknown (shortened id)`);
  expect(review.task?.work?.carry).not.toContain('lint @');
  // Reviewer to maker: the same in the other direction.
  await turn(review, {...changes([check('build', 'passing', {revision: 'aaaaaaa'}), check('lint', 'passing', {revision: A})]), outputs: out});
  const again = await claim(a.executionTarget);
  expect(again.task?.work?.carry).toContain(`External checks:\n- example/fair @ ${A.slice(0, 12)}: 1 passing, 1 passing with unknown commit\n  - passing: build @ commit unknown (shortened id)`);
});
