// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.5 B7, change 11: a check that its system does not run after a merge is settled by the reading stored when the
// work was accepted, never by the agent's word; and what still blocks says first that the work is already merged.
import {legacyPlan} from './legacy-plan.js';
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, WorkItemCreate, type Feature, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Post-merge check test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

const OLDER: Feature[] = ['task-handoff', 'execution-timing', 'dispatch', 'work-planning', 'criteria-status', 'external-checks', 'check-gates', 'finish-integration', 'finish-recovery', 'failure-reports'];
const CURRENT: Feature[] = [...OLDER, 'check-applicability'];
const REPO = 'example/fair', TARGET = {kind: 'repository', repository: REPO, branch: 'next'} as const;
const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
const START = Date.now() - 60 * 60000;
const at = (minutes: number) => new Date(START + minutes * 60000).toISOString();
const PR = {kind: 'pull_request', url: 'https://example.com/fair/pull/7'};
const ON_A = {kind: 'commit', repository: REPO, branch: 'work/fair', commit: A};
const PREVIEW = 'Contribution preflight';
/** What the connector reads in the workflow at the integrated commit. */
const SHOWN = {workflow: '.github/workflows/checks.yml', blob: 'd'.repeat(40), job: PREVIEW, runsFor: ['pull_request']};
const check = (name: string, status: string, minute: number, revision = A, over: object = {}) => ({output: 1, name, system: 'GitHub Actions', status, observedAt: at(minute), revision,
  ...['failing', 'unavailable'].includes(status) ? {summary: 'Read by hand.'} : {}, ...over});
const notRun = (minute: number, over: object = {}, revision = C) => check(PREVIEW, 'not_applicable', minute, revision,
  {applicability: SHOWN, ...over});
const outputs = [PR, ON_A];
const ready = (checks: object[]) => ({type: 'ready_for_review', summary: 'Built.', outputs, externalChecks: checks});
const approve = (checks: object[]) => ({type: 'verdict', verdict: 'approve', summary: 'Fine.', findings: [], outputs, criteria: [{criterion: 1, status: 'met', reason: 'Built.'}], externalChecks: checks});
const merged = (checks: object[], over: object = {}, revision = C) => ({type: 'ready_for_review', summary: 'Merged into next.', outputs: [{kind: 'commit', repository: REPO, branch: 'next', commit: revision}], externalChecks: checks,
  integration: {target: TARGET, sourceBranch: 'work/fair', sourceRevision: A, integratedRevision: revision, method: 'merge', ...over}});

async function setup(maker: Feature[] = CURRENT) {
  const room = await store.createRoom({title: 'Fair website', mode: 'collaborative', limits: {}});
  const a = await store.createModel({name: 'Builder', providerRef: 'mock', model: 'a'}), b = await store.createModel({name: 'Checker', providerRef: 'mock', model: 'b'});
  const makerSeat = await store.addParticipant(room.id, {modelId: a.id, handle: 'builder', displayName: 'Builder', position: 0});
  const reviewer = await store.addParticipant(room.id, {modelId: b.id, handle: 'checker', displayName: 'Checker', position: 1});
  for (const [m, features] of [[a, maker], [b, CURRENT]] as const)
    await runners.register(m.executionTarget.slice(7), {protocol: 'v1', software: testSoftware, features: [...features], instances: [{id: m.id, capabilities: chatCapabilities}], repositoryBindings: []});
  const input = WorkItemCreate.parse({title: 'Publish the fair page', brief: 'A page for the fair.', acceptance: ['The page builds'], makerId: makerSeat.id, reviewerIds: [reviewer.id],
    finishInstruction: 'Merge the accepted branch into next and report the checks.', finishTarget: TARGET});
  return {room, a, b, input};
}
const claim = async (target: string) => (await runners.claim(target.slice(7), randomUUID())).work!;
const submit = (w: RemoteWork, result: object, sequence = 1) => runners.event(w.instance.executionTarget.slice(7), EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence, event: {type: 'turn_result', result: result as TurnResultInput}}));
const complete = (w: RemoteWork) => runners.complete(w.instance.executionTarget.slice(7), CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic reply'}));
async function turn(w: RemoteWork, result: object) { await submit(w, result); await complete(w); }
const item = async (id: string) => (await store.work.get(id)).item;
const events = async (id: string, type: string) => (await store.work.get(id)).events.filter(e => e.type === type);
const waiverOf = (v: Awaited<ReturnType<typeof item>>['blockingChecks'][number]) => ({outputKey: v.outputKey, name: v.name, status: v.status, observedAt: v.observedAt, revision: v.revision});

/** An accepted item whose finish has started. `before`: the checks the reviewer read on the pull request. */
async function finishing(before: object[] = [check('CI / test', 'passing', 2), check(PREVIEW, 'passing', 2)], maker = CURRENT) {
  const s = await setup(maker), {id} = await store.work.create(s.room.id, s.input);
  await turn(await claim(s.a.executionTarget), ready(before.map(c => ({...c, observedAt: at(1)}))));
  await turn(await claim(s.b.executionTarget), approve(before));
  const view = await item(id);
  await store.work.decide(id, 'accept', view.blockingChecks.length ? 'Accepted anyway.' : '', view.blockingChecks.map(waiverOf));
  return {s, id, finish: await claim(s.a.executionTarget)};
}
const test = (minute: number, status = 'passing') => check('CI / test', status, minute, C);

describe('settled', () => {
  it('finishes without a question when a pull-request check passed on the reviewed commit and does not run after the merge', async () => {
    const {s, id, finish} = await finishing();
    await turn(finish, merged([test(10), notRun(10)]));
    const view = await item(id);
    expect(view).toMatchObject({state: 'accepted', pending: null, decision: null, blockingChecks: [], integration: {integratedRevision: C}});
    expect(view.externalChecks.find(c => c.status === 'not_applicable')).toMatchObject({name: PREVIEW, blocking: false, waived: null,
      settled: {reviewedRevision: A, observedAt: at(2), reportedBy: 'reviewer', system: 'GitHub Actions'}, applicability: SHOWN});
    // The history names the check, the reading stored at acceptance and what the check's system says. Nobody waived anything.
    expect(await events(id, 'checks_settled')).toMatchObject([{detail: {checks: [{name: PREVIEW, integratedRevision: C, reviewedRevision: A, observedAt: at(2), system: 'GitHub Actions', ...SHOWN}]}}]);
    expect(await events(id, 'checks_waived')).toEqual([]);
    // One finish, one integration, and nothing left to claim.
    expect((await store.work.get(id)).turns.filter(t => t.stage === 'finish')).toHaveLength(1);
    expect(await events(id, 'integrated')).toHaveLength(1);
    expect((await runners.claim(s.a.executionTarget.slice(7), randomUUID())).work).toBeNull();
  });

  it('counts a real result on the merged commit, whatever the pull request showed', async () => {
    const {id, finish} = await finishing();
    await turn(finish, merged([test(10), check(PREVIEW, 'failing', 10, C)]));
    expect(await item(id)).toMatchObject({state: 'waiting_for_you', pending: {kind: 'checks_blocking'}, blockingChecks: [{name: PREVIEW, status: 'failing'}]});
    expect(await events(id, 'checks_settled')).toEqual([]);
    // The other way round: it did not pass on the pull request, but it ran and passed after the merge.
    const other = await finishing([check('CI / test', 'passing', 2), check(PREVIEW, 'pending', 2)]);
    await turn(other.finish, merged([test(10), check(PREVIEW, 'passing', 10, C)]));
    expect((await item(other.id)).blockingChecks.filter(c => c.revision === C)).toEqual([]);
  });

  it('settles on a later attempt what an earlier one could not read, without merging again', async () => {
    const {s, id, finish} = await finishing();
    await turn(finish, merged([test(10), check(PREVIEW, 'unavailable', 10, C)]));
    expect(await item(id)).toMatchObject({state: 'waiting_for_you', blockingChecks: [{name: PREVIEW, status: 'unavailable', blockingReason: 'Could not be read: Read by hand.'}]});
    await store.work.decide(id, 'send_back', 'Read when the check runs.');
    const again = await claim(s.a.executionTarget);
    expect(again.task?.work?.finish).toMatchObject({integrated: [{sourceRevision: A, integratedRevision: C}], failedChecks: [{name: PREVIEW, ran: false}]});
    await expect(submit(again, merged([check('CI / test', 'passing', 20, B), notRun(20, {}, B)], {}, B))).rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining('do not merge it again')}});
    await turn(again, merged([test(20), notRun(20)], {reconciled: true}));
    expect(await item(id)).toMatchObject({state: 'accepted', blockingChecks: []});
    expect(await events(id, 'checks_settled')).toHaveLength(1);
  });
});

describe('still blocks', () => {
  const cases: [string, object[], RegExp][] = [
    ['it failed on the reviewed commit and the owner waived it', [check('CI / test', 'passing', 2), check(PREVIEW, 'cancelled', 2)], /did not pass on the reviewed commit a{12} .*\(cancelled\)/],
    ['it could not be read on the reviewed commit', [check('CI / test', 'passing', 2), check(PREVIEW, 'unavailable', 2)], /did not pass .*\(unavailable\)/],
    ['it was never read on the reviewed commit', [check('CI / test', 'passing', 2)], /never read on the reviewed commit/],
    ['only another check passed there', [check('CI / test', 'passing', 2), check(`${PREVIEW} 2`, 'passing', 2)], /never read on the reviewed commit/],
  ];
  it.each(cases)('when %s', async (_name, before, reason) => {
    const {id, finish} = await finishing(before);
    const others = before.some(c => (c as {name: string}).name.endsWith(' 2')) ? [check(`${PREVIEW} 2`, 'passing', 10, C)] : [];
    await turn(finish, merged([test(10), ...others, notRun(10)]));
    const view = await item(id), blocking = view.blockingChecks.find(c => c.revision === C)!;
    expect(view).toMatchObject({state: 'waiting_for_you', pending: {kind: 'checks_blocking'}});
    expect(blocking).toMatchObject({name: PREVIEW, status: 'not_applicable', settled: null});
    expect(blocking.blockingReason).toMatch(reason);
    expect(await events(id, 'checks_settled')).toEqual([]);
  });

  it('when it passed only on another commit than the reviewed one', async () => {
    const s = await setup(), {id} = await store.work.create(s.room.id, s.input);
    // The pull request's check ran on an earlier commit; the reviewed commit was never read.
    const other = {...check(PREVIEW, 'passing', 2, B)};
    await turn(await claim(s.a.executionTarget), ready([check('CI / test', 'passing', 1), other]));
    await turn(await claim(s.b.executionTarget), approve([check('CI / test', 'passing', 2)]));
    await store.work.decide(id, 'accept', 'Accepted anyway.', (await item(id)).blockingChecks.map(waiverOf));
    await turn(await claim(s.a.executionTarget), merged([test(10), notRun(10)]));
    expect((await item(id)).blockingChecks.find(c => c.revision === C)?.blockingReason).toContain('never read on the reviewed commit');
  });

  it.each([
    ['its passing result came from another system', {system: 'Provider One'}, /was a check of Provider One, not of GitHub Actions/],
    ['its passing result names no system', {system: undefined}, /do not name one system/],
  ])('when %s', async (_name, over, reason) => {
    const {id, finish} = await finishing([check('CI / test', 'passing', 2), check(PREVIEW, 'passing', 2, A, over)]);
    await turn(finish, merged([test(10), notRun(10)]));
    const view = await item(id);
    expect(view.state).toBe('waiting_for_you');
    expect(view.blockingChecks).toMatchObject([{name: PREVIEW, status: 'not_applicable', settled: null, blockingReason: expect.stringMatching(reason)}]);
    expect(await events(id, 'checks_settled')).toEqual([]);
  });

  it('when two systems report the same name on the reviewed commit', async () => {
    const s = await setup(), {id} = await store.work.create(s.room.id, s.input);
    await turn(await claim(s.a.executionTarget), ready([check('CI / test', 'passing', 1), check(PREVIEW, 'passing', 1, A, {system: 'Provider One'})]));
    await turn(await claim(s.b.executionTarget), approve([check('CI / test', 'passing', 2), check(PREVIEW, 'passing', 2)]));
    await store.work.decide(id, 'accept', '');
    await turn(await claim(s.a.executionTarget), merged([test(10), notRun(10)]));
    expect((await item(id)).blockingChecks).toMatchObject([{name: PREVIEW, blockingReason: expect.stringContaining('do not name one system')}]);
  });

  it('when nothing was stored at acceptance, such as for work accepted before this version', async () => {
    const {id, finish} = await finishing();
    await pool.query(`UPDATE work_events SET detail=jsonb_set(detail,'{sources}',(SELECT jsonb_agg(x - 'reviewed') FROM jsonb_array_elements(detail->'sources') x)) WHERE work_item_id=$1 AND type='finish_pinned'`, [id]);
    await turn(finish, merged([test(10), notRun(10)]));
    expect((await item(id)).blockingChecks).toMatchObject([{name: PREVIEW, status: 'not_applicable'}]);
  });

  it('when the check ran on the merged commit in an earlier attempt: that failure is not talked away', async () => {
    const {s, id, finish} = await finishing();
    await turn(finish, merged([test(10), check(PREVIEW, 'failing', 10, C)]));
    await store.work.decide(id, 'send_back', 'Look again.');
    const again = await claim(s.a.executionTarget);
    await expect(submit(again, merged([test(20), notRun(20)], {reconciled: true}))).rejects.toMatchObject({code: 'external_checks_invalid', details: {problem: expect.stringContaining('was reported as having run')}});
    await turn(again, merged([test(21), check(PREVIEW, 'passing', 21, C)], {reconciled: true}));
    expect((await item(id)).state).toBe('accepted');
  });
});

describe('refused reports', () => {
  it('takes no unsupported assertion that a check does not run', async () => {
    const {finish} = await finishing();
    for (const bad of [
      {applicability: undefined},
      {applicability: {...SHOWN, job: 'Another job'}},
      {system: undefined},
      {system: 'Provider Two'},
      {url: 'https://example.com/fair/runs/9'},
      {revision: undefined},
    ]) await expect(submit(finish, merged([test(10), notRun(10, bad)]))).rejects.toMatchObject({code: 'external_checks_invalid'});
    // An agent's own description is no evidence, whatever page it links to.
    for (const applicability of [
      {event: 'push to next', runsFor: ['push'], definition: `https://example.com/unrelated#${C}`},
      {event: 'push', runsFor: ['pull_request'], definition: `https://example.com/unrelated/${C}`},
      {...SHOWN, runsFor: ['push']}, {...SHOWN, runsFor: ['pull_request', 'push']}, {...SHOWN, runsFor: []},
      {...SHOWN, workflow: 'docs/checks.yml'}, {...SHOWN, blob: undefined},
    ]) await expect((async () => submit(finish, merged([test(10), notRun(10, {applicability})])))()).rejects.toThrow();
    // Leaving it out is no answer either.
    await expect(submit(finish, merged([test(10)]))).rejects.toMatchObject({code: 'finish_result_invalid', details: {problem: expect.stringContaining(PREVIEW)}});
  });

  it('takes it only from a finish, about the commit it integrated, and from a connector that knows it', async () => {
    const s = await setup(); await store.work.create(s.room.id, s.input);
    await expect(submit(await claim(s.a.executionTarget), ready([check('CI / test', 'passing', 1), notRun(1, {}, A)]))).rejects.toMatchObject({code: 'external_checks_invalid', details: {problem: expect.stringContaining('only for the commit a finish')}});
    const old = await finishing(undefined, OLDER);
    await expect(submit(old.finish, merged([test(10), notRun(10)]))).rejects.toMatchObject({code: 'external_checks_invalid', details: {problem: expect.stringContaining('update it')}});
  });
});

describe('already merged', () => {
  it('says first that the work is merged when something else blocks, and never merges twice', async () => {
    const {s, id, finish} = await finishing();
    expect(await item(id)).toMatchObject({alreadyIntegrated: null});
    await turn(finish, merged([test(10, 'failing'), notRun(10)]));
    const view = await item(id), notice = `The work is already merged into next (${C.slice(0, 12)}). Nothing has to be merged again.`;
    expect(view).toMatchObject({state: 'waiting_for_you', alreadyIntegrated: {target: TARGET, sourceBranch: 'work/fair', sourceRevision: A, integratedRevision: C}, decision: {notice}});
    expect(view.finishStatus?.next.startsWith(notice)).toBe(true);
    // Only the failure is left to decide; the settled check is in the history already.
    expect(view.blockingChecks.map(c => c.name)).toEqual(['CI / test']);
    expect(await events(id, 'checks_settled')).toHaveLength(1);
    await store.work.decide(id, 'send_back', 'Run it again.');
    const again = await claim(s.a.executionTarget);
    const request = (await pool.query<{text: string}>("SELECT t.request->>'instructions' AS text FROM tasks t JOIN work_turns w ON w.task_id=t.id WHERE w.id=$1", [again.task!.work!.turnId])).rows[0]!.text;
    expect(request).toContain(`The work is already merged: next got ${A} as ${C}`);
    expect(request).not.toContain('Integrate the accepted branch');
    // A question keeps the notice: the state does not depend on how the agent describes its problem.
    await turn(again, {type: 'question', question: 'Which runner should I use?', options: []});
    expect(await item(id)).toMatchObject({decision: {notice, question: 'Which runner should I use?'}});
    await store.work.decide(id, 'answer', 'The usual one.');
    await turn(await claim(s.a.executionTarget), merged([test(30), notRun(30)], {reconciled: true}));
    expect(await item(id)).toMatchObject({state: 'accepted', alreadyIntegrated: null, integration: {integratedRevision: C, reconciled: true}});
  });

  it('titles a pushed partial finish as merged, settles the pull-request check and keeps the cancelled one open', async () => {
    const MAC = 'connector (macOS)', reviewed = [check(MAC, 'passing', 2), check(PREVIEW, 'passing', 2)];
    const {s, id, finish} = await finishing(reviewed);
    await turn(finish, {type: 'blocked', reason: `${MAC} got no machine and was cancelled.`, needed: 'Another run of that job.',
      finishProblem: {kind: 'partial', detail: 'Merged and pushed; the macOS job was cancelled before it started.', pushed: true, integratedRevision: C}});
    const stopped = await item(id), notice = `The work is already merged into next (${C.slice(0, 12)}). Nothing has to be merged again.`;
    expect(stopped).toMatchObject({state: 'waiting_for_you', pending: {kind: 'finish_conflict'}, alreadyIntegrated: {integratedRevision: C},
      decision: {notice, question: '"Publish the fair page" is already merged. Something else stopped its finish.'}});
    expect(JSON.stringify(stopped.decision)).not.toMatch(/could not integrate|integrates the same reviewed commit/);
    expect(stopped.pending?.detail).toContain(MAC);
    await store.work.decide(id, 'answer', 'Run the job again.');
    // Still no machine: the pull-request check is settled, the cancelled job is not.
    await turn(await claim(s.a.executionTarget), merged([check(MAC, 'cancelled', 20, C), notRun(20)], {reconciled: true}));
    const open = await item(id);
    expect(open).toMatchObject({state: 'waiting_for_you', decision: {notice}});
    expect(open.blockingChecks.map(c => [c.name, c.status])).toEqual([[MAC, 'cancelled']]);
    expect(open.externalChecks.find(c => c.name === MAC)?.waived ?? null).toBeNull();
    expect(await events(id, 'checks_settled')).toHaveLength(1);
    await store.work.decide(id, 'send_back', 'Run the job again.');
    await turn(await claim(s.a.executionTarget), merged([check(MAC, 'passing', 30, C), notRun(30)], {reconciled: true}));
    expect(await item(id)).toMatchObject({state: 'accepted', blockingChecks: [], integration: {integratedRevision: C, reconciled: true}});
  });

  it('does not say so when nothing was merged, or when the target lost the merge', async () => {
    const {s, id, finish} = await finishing();
    await turn(finish, {type: 'blocked', reason: 'It conflicts.', needed: 'A new commit.', finishProblem: {kind: 'conflict', detail: 'It conflicts with next.'}});
    expect(await item(id)).toMatchObject({alreadyIntegrated: null});
    expect((await item(id)).decision?.notice).toBeUndefined();
    await store.work.decide(id, 'answer', 'Repaired; try again.');
    await turn(await claim(s.a.executionTarget), {type: 'blocked', reason: 'Checks were lost.', needed: 'Time.', finishProblem: {kind: 'partial', detail: 'Pushed without its checks.', pushed: true, integratedRevision: C}});
    expect((await item(id)).decision?.notice).toContain('already merged');
    await store.work.decide(id, 'answer', 'Go on.');
    await turn(await claim(s.a.executionTarget), {type: 'blocked', reason: 'The merge is gone.', needed: 'A decision.', finishProblem: {kind: 'stale_target', detail: 'next was rewritten.'}});
    expect(await item(id)).toMatchObject({alreadyIntegrated: null});
    expect((await item(id)).decision?.notice).toBeUndefined();
    // The next attempt is told the same: look first, and merge nothing either way.
    await store.work.decide(id, 'answer', 'Look again.');
    const again = await claim(s.a.executionTarget);
    const request = (await pool.query<{text: string}>("SELECT t.request->>'instructions' AS text FROM tasks t JOIN work_turns w ON w.task_id=t.id WHERE w.id=$1", [again.task!.work!.turnId])).rows[0]!.text;
    expect(request).not.toContain('already merged');
    expect(request).toContain(`a later one reported that next no longer holds it`);
    expect(request).not.toContain('Integrate the accepted branch');
    expect(again.task!.work!.finish).toMatchObject({lost: true, integrated: [{integratedRevision: C}]});
    // Still no second merge; found there after all, it is on the target again.
    await expect(submit(again, merged([check('CI / test', 'passing', 20, B), check(PREVIEW, 'passing', 20, B)], {}, B))).rejects.toMatchObject({code: 'finish_result_invalid'});
    await turn(again, merged([test(20, 'failing'), notRun(20)], {reconciled: true}));
    expect(await item(id)).toMatchObject({alreadyIntegrated: {integratedRevision: C}, decision: {notice: expect.stringContaining('already merged')}});
  });
});

it('asks once for all unresolved checks when finish repeats the reviewed PR beside the merge', async () => {
  const {id,finish} = await finishing();
  const result = merged([test(10),notRun(10),check('build','failing',10,C),check('audit','unavailable',10,C)]);
  await turn(finish,{...result,outputs:[...result.outputs,PR]});
  const view = await item(id);
  expect(view.blockingChecks.map(v=>v.name)).toEqual(['build','audit']);
  expect(view.decision?.notice).toContain('already');
  expect(view.decision?.question).toContain('build');
  expect(view.decision?.question).toContain('audit');
  expect(view.decision?.question).not.toContain(PREVIEW);
  expect(await events(id,'checks_settled')).toHaveLength(1);
  expect(await events(id,'finish_checks_blocking')).toHaveLength(1);
  await store.work.decide(id,'accept','Both reviewed.',view.blockingChecks.map(waiverOf));
  expect((await item(id)).state).toBe('accepted');
});

it.each(['passing','unavailable','never','merged failure','opaque'])('keeps separate evidence for a script status: %s', async mode => {
  const name = 'Contributor status';
  const before = [check('CI / test','passing',2),check(PREVIEW,'passing',2)];
  if (mode !== 'never') before.push(check(name,mode === 'unavailable' ? mode : 'passing',2));
  const {id,finish} = await finishing(before);
  const status = mode === 'opaque' ? check(name,'unavailable',10,C) : mode === 'merged failure' ? check(name,'failing',10,C)
    : check(name,'not_applicable',10,C,{applicability:{...SHOWN,job:'policy',statusContext:name}});
  await turn(finish,merged([test(10),notRun(10),status]));
  const view = await item(id);
  expect(view.integration?.integratedRevision).toBe(C);
  expect(view.acceptedRevision).toBe(A);
  expect(view.blockingChecks.map(v=>v.name)).toEqual(mode === 'passing' ? [] : [name]);
  expect(view.state).toBe(mode === 'passing' ? 'accepted' : 'waiting_for_you');
  expect(await events(id,'checks_settled')).toHaveLength(1);
  if (mode !== 'passing') expect(view.decision?.notice).toContain('already');
});

it('excludes manual dispatch only for the PR, never as proof of a passing integration check', async () => {
  const s = await setup();
  const plan = await legacyPlan(store.work.plans, s.room.id,{title:'Fair',items:[s.input]});
  const running = await store.work.plans.start(plan.id,[plan.items[0]!.id]);
  const id = running.items[0]!.workItemId!;
  const manual = check('release','not_applicable',1,A,{applicability:{...SHOWN,job:'release',runsFor:['workflow_dispatch'],excludedEvent:'pull_request'}});
  await turn(await claim(s.a.executionTarget),ready([manual,check('build','passing',1)]));
  await turn(await claim(s.b.executionTarget),approve([check('build','passing',2)]));
  expect((await item(id)).blockingChecks).toEqual([]);
  await store.work.decide(id,'accept','');
  const finish = await claim(s.a.executionTarget);
  const build = check('build','passing',3,C);
  await expect(submit(finish,merged([build,{...manual,revision:C}]))).rejects.toMatchObject({code:'external_checks_invalid'});
  await expect(submit(finish,merged([build]))).rejects.toMatchObject({code:'finish_result_invalid'});
  await turn(finish,merged([build,check('release','unavailable',3,C)]));
  expect((await item(id)).blockingChecks).toMatchObject([{name:'release',revision:C,status:'unavailable'}]);
});
