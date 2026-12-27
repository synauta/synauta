// SPDX-License-Identifier: AGPL-3.0-only
// Q2: the latest report of each external check per output, and whether it still holds.
import { expect, it } from 'vitest';
import type { TurnResultInput } from '@synauta/contracts';
import { checkLines, externalCheckViews, publicChecks, type ReportedTurn } from '../../src/external-checks.js';

const pr = {kind: 'pull_request' as const, url: 'https://example.com/fair/pull/7', label: 'Fair PR'};
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const check = (name: string, status: string, over: object = {}) => ({output: 1, name, status, observedAt: '2026-12-19T10:00:00Z', ...over});
const turn = (n: number, stage: string, round: number, result: object): ReportedTurn => ({turnId: id(n), stage, participantId: stage === 'review' ? id(9) : id(8), round, result: result as TurnResultInput});
const ready = (outputs: object[], externalChecks?: object[]) => ({type: 'ready_for_review', summary: 'Done.', checks: '', outputs, ...externalChecks ? {externalChecks} : {}});
const verdict = (outputs: object[], externalChecks?: object[]) => ({type: 'verdict', verdict: 'approve', summary: 'Fine.', findings: [], outputs, ...externalChecks ? {externalChecks} : {}});

const views = (turns: ReportedTurn[]) => externalCheckViews(turns).checks;
const commitOut = (commit: string, branch?: string) => ({kind: 'commit', repository: 'example/fair', ...branch ? {branch} : {}, commit});

it('has nothing to show for results without external checks', () => {
  expect(externalCheckViews([])).toEqual({checks: [], hidden: 0, hiddenCurrent: 0, outputKeys: [], blocking: [], settled: [], required: 0, requiredChecks: [], deliveredRevisions: {}});
  expect(externalCheckViews([turn(1, 'make', 1, ready([pr])), turn(2, 'review', 1, verdict([pr]))])).toEqual({checks: [], hidden: 0, hiddenCurrent: 0, outputKeys: [], blocking: [], settled: [], required: 0, requiredChecks: [], deliveredRevisions: {[`url:${pr.url}`]: null}});
  expect(checkLines([pr], undefined)).toBe('');
});

/** Full commit ids: commits match by full id only. */
const A = 'a'.repeat(40), B = 'b'.repeat(40);
/** Two full ids that share their first 7 characters. */
const X = 'abcdef1' + '2'.repeat(33), Y = 'abcdef1' + '3'.repeat(33);

it('keeps the latest report of each check, failing first, with who reported it', () => {
  const list = views([
    turn(1, 'make', 1, ready([pr], [check('lint', 'passing', {revision: A}), check('test (macos)', 'pending', {revision: A})])),
    turn(2, 'review', 1, verdict([pr], [check('test (macos)', 'failing', {revision: A, summary: 'Timed out.', observedAt: '2026-12-19T10:20:00Z', url: 'https://example.com/runs/2'})])),
  ]);
  expect(list.map(v => [v.name, v.status, v.reportedBy, v.current])).toEqual([['test (macos)', 'failing', 'reviewer', true], ['lint', 'passing', 'maker', true]]);
  expect(list[0]).toMatchObject({output: pr, url: 'https://example.com/runs/2', revision: A, summary: 'Timed out.', round: 1, turnId: id(2), participantId: id(9), staleReason: null, commitUnknown: false});
  expect(list[1]).toMatchObject({system: null, url: null, summary: null, turnId: id(1)});
});

it('takes the latest observation, not the latest result, and breaks ties by the later result', () => {
  // A maker read a failure at 12:00; the reviewer then reported an older pass read at 10:00.
  const list = views([
    turn(1, 'make', 1, ready([pr], [check('test', 'failing', {observedAt: '2026-12-19T12:00:00Z', summary: 'Broken.'})])),
    turn(2, 'review', 1, verdict([pr], [check('test', 'passing', {observedAt: '2026-12-19T10:00:00Z'})])),
  ]);
  expect(list.map(v => [v.status, v.reportedBy, v.current])).toEqual([['failing', 'maker', true]]);
  const tie = views([turn(1, 'make', 1, ready([pr], [check('test', 'failing', {summary: 'Broken.'})])), turn(2, 'review', 1, verdict([pr], [check('test', 'passing')]))]);
  expect(tie.map(v => [v.status, v.reportedBy])).toEqual([['passing', 'reviewer']]);
  // The commit a pull request is at is the one the maker delivered: the newest check of its latest hand-in (check gates).
  const head = views([
    turn(1, 'make', 1, ready([pr], [check('lint', 'passing', {revision: B, observedAt: '2026-12-19T12:00:00Z'})])),
    turn(2, 'review', 1, verdict([pr], [check('test', 'passing', {revision: A, observedAt: '2026-12-19T10:00:00Z'})])),
  ]);
  expect(head.map(v => [v.name, v.current, v.staleReason])).toEqual([['lint', true, null], ['test', false, `It ran on ${A.slice(0, 12)}; the maker handed this output in at ${B.slice(0, 12)}.`]]);
});

it('marks a report stale when the maker hands in the output again and nobody reports the check since', () => {
  const list = views([
    turn(1, 'make', 1, ready([pr], [check('lint', 'passing'), check('test', 'failing', {summary: 'Two failures.'})])),
    turn(2, 'review', 1, {type: 'verdict', verdict: 'changes_requested', summary: 'Fix.', findings: [{severity: 'high', location: '', description: 'x', repeated: false}], outputs: []}),
    turn(3, 'make', 2, ready([pr], [check('test', 'passing', {observedAt: '2026-12-19T11:00:00Z'})])),
  ]);
  expect(list.map(v => [v.name, v.status, v.current])).toEqual([['test', 'passing', true], ['lint', 'passing', false]]);
  expect(list[1]!.staleReason).toBe('The maker handed in this output again in round 2; nobody has reported this check since.');
  expect(views([turn(1, 'make', 1, ready([pr], [check('lint', 'passing')])), turn(2, 'review', 1, verdict([pr]))])[0]!.current).toBe(true);
  const again = views([
    turn(1, 'review', 1, verdict([pr], [check('lint', 'passing', {observedAt: '2026-12-19T12:00:00Z'})])),
    turn(2, 'make', 2, ready([pr], [check('lint', 'passing', {observedAt: '2026-12-19T11:00:00Z'})])),
  ]);
  expect(again.map(v => [v.reportedBy, v.current])).toEqual([['reviewer', true]]);
});

it('keeps two commits of one result apart, and uses a commit output\'s own commit', () => {
  const list = views([turn(1, 'make', 1, ready([commitOut(A), commitOut(B)], [check('build', 'failing', {output: 1, summary: 'Broken.'}), check('build', 'passing', {output: 2})]))]);
  expect(list.map(v => [(v.output as {commit: string}).commit, v.status, v.revision, v.current])).toEqual([[A, 'failing', A, true], [B, 'passing', B, true]]);
  const branch = views([turn(1, 'make', 1, ready([commitOut(A, 'flyers'), commitOut(B, 'flyers')], [check('build', 'failing', {output: 1, summary: 'Broken.'}), check('build', 'passing', {output: 2})]))]);
  expect(branch.map(v => [v.status, v.current])).toEqual([['failing', true], ['passing', true]]);
  // Full ids that share their first 7 characters are two commits.
  const prefix = views([turn(1, 'make', 1, ready([commitOut(X), commitOut(Y)], [
    check('build', 'failing', {output: 1, summary: 'Broken.', observedAt: '2026-12-19T10:00:00Z'}), check('build', 'passing', {output: 2, observedAt: '2026-12-19T11:00:00Z'})]))]);
  expect(prefix.map(v => [(v.output as {commit: string}).commit, v.status, v.current, v.outputKey])).toEqual([[X, 'failing', true, `commit:example/fair@${X}`], [Y, 'passing', true, `commit:example/fair@${Y}`]]);
});

it('marks checks of an older commit on a branch stale once another commit is handed in', () => {
  const list = views([
    turn(1, 'make', 1, ready([commitOut(A, 'flyers')], [check('build', 'failing', {summary: 'Broken.'})])),
    turn(2, 'make', 2, ready([commitOut(B, 'flyers')])),
  ]);
  expect(list.find(v => v.output.kind === 'commit' && v.output.commit === A)).toMatchObject({status: 'failing', current: false, staleReason: `A later result handed in ${B.slice(0, 12)} on this branch.`});
  // Only a hand-in moves the branch (check gates): a verdict listing another commit on it does not.
  const listed = views([turn(1, 'make', 1, ready([commitOut(A, 'flyers')], [check('build', 'failing', {summary: 'Broken.'})])), turn(2, 'review', 1, verdict([commitOut(B, 'flyers')]))]);
  expect(listed[0]).toMatchObject({status: 'failing', current: true, staleReason: null});
});

it('never matches a shortened commit id: its checks show the commit as unknown', () => {
  // A commit output named by a shortened id: the check cannot be matched, whatever revision it gives.
  const short = views([turn(1, 'make', 1, ready([commitOut('abcdef1')], [check('build', 'passing', {revision: X})]))]);
  expect(short[0]).toMatchObject({status: 'passing', current: false, commitUnknown: true, revision: null, outputKey: 'commit:example/fair@abcdef1'});
  expect(short[0]!.staleReason).toMatch(/^The commit is named by a shortened id/);
  // It never joins the full commit: X's failure stays as it was.
  const both = views([
    turn(1, 'make', 1, ready([commitOut(X)], [check('build', 'failing', {summary: 'Broken.', observedAt: '2026-12-19T10:00:00Z'})])),
    turn(2, 'review', 1, verdict([commitOut('abcdef1')], [check('build', 'passing', {revision: Y, observedAt: '2026-12-19T11:00:00Z'})])),
  ]);
  expect(both.map(v => [(v.output as {commit: string}).commit, v.status, v.current, v.commitUnknown])).toEqual([[X, 'failing', true, false], ['abcdef1', 'passing', false, true]]);
  // A shortened revision on a pull request is not a commit either.
  expect(views([turn(1, 'make', 1, ready([pr], [check('lint', 'passing', {revision: 'abcdef1'})]))])[0]).toMatchObject({current: false, commitUnknown: true, revision: null});
  // A pull request check without a revision is fine.
  expect(views([turn(1, 'make', 1, ready([pr], [check('lint', 'passing')]))])[0]).toMatchObject({current: true, commitUnknown: false});
});

it('never lets a shortened revision on a full output match or replace a full-id reading', () => {
  // The reviewer's case: a failure on X at 10:00, then a pass at 11:00 on the same output with revision abcdef1.
  for (const stage of ['review', 'make']) {
    const list = views([
      turn(1, 'make', 1, ready([commitOut(X)], [check('build', 'failing', {revision: X, summary: 'Broken.', observedAt: '2026-12-19T10:00:00Z'})])),
      turn(2, stage, stage === 'make' ? 2 : 1, (stage === 'make' ? ready : verdict)([commitOut(X)], [check('build', 'passing', {revision: 'abcdef1', observedAt: '2026-12-19T11:00:00Z'})])),
    ]);
    const pass = list.find(v => v.status === 'passing')!, fail = list.find(v => v.status === 'failing')!;
    expect(pass).toMatchObject({current: false, commitUnknown: true, revision: null});
    // The failure is kept: still current after a reviewer's report; stale, never passing, after the maker's.
    expect(fail).toMatchObject({revision: X, commitUnknown: false, current: stage === 'review'});
    expect(list.some(v => v.status === 'passing' && v.current)).toBe(false);
  }
  // Every shortened prefix behaves the same.
  for (let n = 7; n < 40; n++) {
    const list = views([turn(1, 'make', 1, ready([commitOut(X)], [check('build', 'failing', {revision: X, summary: 'Broken.', observedAt: '2026-12-19T10:00:00Z'})])),
      turn(2, 'review', 1, verdict([commitOut(X)], [check('build', 'passing', {revision: X.slice(0, n), observedAt: '2026-12-19T11:00:00Z'})]))]);
    expect(list.filter(v => v.current).map(v => v.status)).toEqual(['failing']);
  }
  // A 40-character id is not the 64-character one it starts.
  const long = X + '4'.repeat(24);
  expect(views([turn(1, 'make', 1, ready([commitOut(long)], [check('build', 'passing', {revision: X})]))])[0]).toMatchObject({current: false, commitUnknown: true});
  // The carry shows the shortened revision as unknown.
  expect(checkLines([commitOut(X) as never], [{output: 1, name: 'build', status: 'pending', revision: 'abcdef1', observedAt: 'x'}])).toContain('pending: build @ commit unknown (shortened id)');
});

it('tells the next agent which passes have an unknown commit, for every status and prefix', () => {
  const out = [commitOut(X) as never];
  const line = (revision?: string, status = 'passing') => checkLines(out, [{output: 1, name: 'build', status: status as 'passing', ...revision ? {revision} : {}, observedAt: 'x'}]);
  // Control: a pass on the exact full id, or without a revision on a full-id output, is a plain pass.
  expect(line(X)).toBe(`- example/fair @ ${X.slice(0, 12)}: 1 passing`);
  expect(line(X.toUpperCase())).toBe(`- example/fair @ ${X.slice(0, 12)}: 1 passing`);
  expect(line()).toBe(`- example/fair @ ${X.slice(0, 12)}: 1 passing`);
  // Every shortened revision is a pass with unknown commit, listed with its qualifier, never a plain pass.
  for (let n = 7; n < 40; n++) expect(line(X.slice(0, n))).toBe(`- example/fair @ ${X.slice(0, 12)}: 1 passing with unknown commit\n  - passing: build @ commit unknown (shortened id)`);
  for (const status of ['failing', 'unavailable', 'pending', 'cancelled']) expect(line('abcdef1', status)).toContain(`1 ${status} with unknown commit`);
  // A 64-character output and its 40-character prefix: unknown.
  expect(checkLines([commitOut(X + '4'.repeat(24)) as never], [{output: 1, name: 'build', status: 'passing', revision: X, observedAt: 'x'}])).toContain('1 passing with unknown commit');
  // Mixed known and unknown passes are counted apart.
  expect(checkLines(out, [{output: 1, name: 'build', status: 'passing', revision: X, observedAt: 'x'}, {output: 1, name: 'lint', status: 'passing', revision: 'abcdef1', observedAt: 'x'}]))
    .toBe(`- example/fair @ ${X.slice(0, 12)}: 1 passing, 1 passing with unknown commit\n  - passing: lint @ commit unknown (shortened id)`);
  // A shortened commit output: every check on it is unknown.
  expect(checkLines([commitOut('abcdef1') as never], [{output: 1, name: 'build', status: 'passing', revision: X, observedAt: 'x'}])).toContain('1 passing with unknown commit');
});

it('marks a branch check stale once a commit it did not run on is handed in on that branch', () => {
  const topic = {kind: 'branch' as const, repository: 'example/fair', branch: 'topic'};
  const reviewed = turn(1, 'review', 1, verdict([topic], [check('build', 'passing', {revision: X})]));
  const moved = views([reviewed, turn(2, 'make', 2, ready([commitOut(Y, 'topic')]))]);
  expect(moved[0]).toMatchObject({current: false, staleReason: `A later result handed in ${Y.slice(0, 12)} on this branch; the check ran on ${X.slice(0, 12)}.`});
  // Control: the maker hands in the commit the check ran on.
  expect(views([reviewed, turn(2, 'make', 2, ready([commitOut(X, 'topic')]))])[0]).toMatchObject({current: true, staleReason: null});
  // The reviewer's case: the maker hands in a shortened id on the branch, with a failing check on Y.
  const combined = externalCheckViews([turn(0, 'make', 1, ready([topic])), reviewed,
    turn(2, 'make', 2, ready([commitOut('abcdef1', 'topic')], [check('build', 'failing', {revision: Y, summary: 'Broken.', observedAt: '2026-12-19T11:00:00Z'})]))],
  [commitOut('abcdef1', 'topic'), topic] as never);
  // Neither is current: the failure's commit is unknown, and the old pass no longer holds for the branch.
  expect(combined.checks.map(v => [v.status, v.current, v.commitUnknown, v.outputKey])).toEqual([
    ['failing', false, true, 'commit:example/fair@abcdef1'], ['passing', false, false, 'branch:example/fair#topic']]);
  expect(combined.checks[1]!.staleReason).toBe(`A later result handed in a commit named by a shortened id on this branch; the check ran on ${X.slice(0, 12)}.`);
  expect(combined.outputKeys).toEqual(['commit:example/fair@abcdef1', 'branch:example/fair#topic']);
  // A branch check without a revision is stale after a later hand-in, not one in the same result.
  const unknown = turn(1, 'review', 1, verdict([topic], [check('build', 'passing')]));
  expect(views([unknown, turn(2, 'make', 2, ready([commitOut(B, 'topic')]))])[0]!.current).toBe(false);
  expect(views([turn(1, 'make', 1, ready([topic, commitOut(A, 'topic')], [check('build', 'passing')]))])[0]!.current).toBe(true);
  expect(views([reviewed, turn(2, 'make', 2, ready([commitOut(B, 'other')]))])[0]!.current).toBe(true);
});

it('keeps checks of an output the latest results no longer list', () => {
  const other = {kind: 'link' as const, url: 'https://example.com/preview'};
  const list = views([turn(1, 'make', 1, ready([pr, other], [check('deploy', 'passing', {output: 2}), check('lint', 'cancelled')])), turn(2, 'make', 2, ready([other]))]);
  expect(list.map(v => [v.name, v.output, v.current])).toEqual([['lint', pr, true], ['deploy', other, false]]);
});

it('keeps current checks within the limit, and counts what it leaves out', () => {
  const pr2 = {...pr, url: 'https://example.com/fair/pull/8'}, pr3 = {...pr, url: 'https://example.com/fair/pull/9'};
  const passes = (output: object) => ready([output], Array.from({length: 40}, (_, i) => check(`job ${i}`, 'passing')));
  const result = externalCheckViews([turn(1, 'make', 1, passes(pr)), turn(2, 'make', 2, passes(pr2)), turn(3, 'make', 3, ready([pr3], [check('test', 'failing', {summary: 'Broken.'})]))]);
  expect(result.checks).toHaveLength(80);
  expect(result.hidden).toBe(1);
  // The earlier pull requests were not handed in again, so their passes are still current.
  expect(result.hiddenCurrent).toBe(1);
  expect(result.checks[0]).toMatchObject({name: 'test', status: 'failing', output: pr3, current: true});
});

it('shows the newest current failure first when more failures than the limit are current', () => {
  const pr2 = {...pr, url: 'https://example.com/fair/pull/8'}, pr3 = {...pr, url: 'https://example.com/fair/pull/9'};
  const failures = (n: number) => Array.from({length: 40}, (_, i) => check(`job ${i}`, 'failing', {summary: 'Broken.', observedAt: `2026-12-19T10:${String(n).padStart(2, '0')}:00Z`}));
  const result = externalCheckViews([
    turn(1, 'make', 1, ready([pr], failures(0))),
    turn(2, 'review', 1, {...verdict([pr2], failures(10)), verdict: 'changes_requested', findings: [{severity: 'high', location: '', description: 'Fix.', repeated: false}]}),
    turn(3, 'make', 2, ready([pr3], [check('test', 'failing', {summary: 'New failure.', observedAt: '2026-12-19T10:20:00Z'})])),
  ]);
  expect(result.checks[0]).toMatchObject({name: 'test', output: pr3, current: true});
  expect(result.checks.filter(c => c.output.kind === 'pull_request' && c.output.url === pr2.url)).toHaveLength(40);
  expect(result).toMatchObject({hidden: 1, hiddenCurrent: 1});
});

it('cleans what agents wrote, and summarizes checks for the next agent', () => {
  const cleaned = publicChecks([{output: 1, name: 'deploy\nprod', status: 'failing', observedAt: '2026-12-19T10:00:00Z', summary: 'token=abc123 rejected; see /var/tmp/log', system: ' '} as never]);
  expect(cleaned[0]).toEqual({output: 1, name: 'deploy prod', status: 'failing', observedAt: '2026-12-19T10:00:00Z', summary: 'token=[redacted] rejected; see [local path]'});
  const lines = checkLines([pr, {kind: 'link', url: 'https://example.com/preview'}], [
    {output: 1, name: 'lint', status: 'passing', observedAt: 'x'}, {output: 1, name: 'test', status: 'failing', revision: A, summary: 'Two failures.', url: 'https://example.com/runs/1', observedAt: 'x'},
    {output: 1, name: 'e2e', status: 'pending', revision: 'abcdef1', observedAt: 'x'}]);
  expect(lines).toBe(`- Fair PR (https://example.com/fair/pull/7): 1 failing, 1 pending with unknown commit, 1 passing\n  - failing: test @ ${A.slice(0, 12)} (Two failures.) https://example.com/runs/1\n  - pending: e2e @ commit unknown (shortened id)`);
});

it('keeps the newest full-revision reading when the same PR head is delivered again', () => {
  const history = [
    turn(1, 'make', 1, ready([pr], [check('lint', 'failing', {revision:A})])),
    turn(2, 'review', 1, verdict([pr], [check('lint', 'passing', {revision:A, observedAt:'2026-12-19T12:00:00Z'})])),
  ];
  const deliver = (revision:string) => externalCheckViews([...history, turn(3,'make',2,ready([pr],[check('build','passing',{revision})]))], [pr]);
  expect(deliver(A).blocking).toEqual([]);
  expect(deliver(B).blocking).toMatchObject([{name:'lint',current:false}]);
});

it('excludes only a confirmed dispatch-only job on a pull request', () => {
  const applicability = {workflow:'.github/workflows/ci.yml',blob:B,job:'release',runsFor:['workflow_dispatch'],excludedEvent:'pull_request'};
  const report = (name:string,status:string,over={}) => check(name,status,{revision:A,system:'GitHub Actions',...over});
  const gate = externalCheckViews([turn(1,'make',1,ready([pr],[
    report('release','not_applicable',{applicability}),report('missing','unavailable'),report('failed','failing')
  ]))],[pr]);
  expect(gate.blocking.map(c=>c.name)).toEqual(['failed','missing']);
  expect(gate.required).toBe(2);
});

it.each([false,true])('a failed acceptance reading cannot settle a job or script status (script %s)', script => {
  const name = 'Contribution', system = 'GitHub Actions';
  const output = {kind:'commit' as const,repository:'example/fair',branch:'next',commit:B};
  const applicability = {workflow:'.github/workflows/ci.yml',blob:A,job:script?'policy':name,runsFor:['pull_request'],...script?{statusContext:name}:{}};
  const merged = turn(3,'finish',1,ready([output],[check(name,'not_applicable',{system,revision:B,applicability})]));
  const result = externalCheckViews([merged],[output],{accepted:[{turnId:id(3),sourceRevision:A,integratedRevision:B,
    reviewed:[{name,system,status:'failing',passed:false,observedAt:'2026-12-19T09:00:00Z',reportedBy:'maker',round:1,turnId:id(1)}]}]});
  expect(result.settled).toEqual([]);
  expect(result.blocking[0]?.blockingReason).toContain('did not pass');
});
