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
  expect(externalCheckViews([])).toEqual({checks: [], hidden: 0, hiddenCurrent: 0, outputKeys: []});
  expect(externalCheckViews([turn(1, 'make', 1, ready([pr])), turn(2, 'review', 1, verdict([pr]))])).toEqual({checks: [], hidden: 0, hiddenCurrent: 0, outputKeys: []});
  expect(checkLines([pr], undefined)).toBe('');
});

it('keeps the latest report of each check, failing first, with who reported it', () => {
  const list = views([
    turn(1, 'make', 1, ready([pr], [check('lint', 'passing', {revision: 'aaaaaaa'}), check('test (macos)', 'pending', {revision: 'aaaaaaa'})])),
    turn(2, 'review', 1, verdict([pr], [check('test (macos)', 'failing', {revision: 'aaaaaaa', summary: 'Timed out.', observedAt: '2026-12-19T10:20:00Z', url: 'https://example.com/runs/2'})])),
  ]);
  expect(list.map(v => [v.name, v.status, v.reportedBy, v.current])).toEqual([['test (macos)', 'failing', 'reviewer', true], ['lint', 'passing', 'maker', true]]);
  expect(list[0]).toMatchObject({output: pr, url: 'https://example.com/runs/2', revision: 'aaaaaaa', summary: 'Timed out.', round: 1, turnId: id(2), participantId: id(9), staleReason: null});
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
  // The commit a pull request is at comes from its newest observed check, across results.
  const head = views([
    turn(1, 'make', 1, ready([pr], [check('lint', 'passing', {revision: 'bbbbbbb', observedAt: '2026-12-19T12:00:00Z'})])),
    turn(2, 'review', 1, verdict([pr], [check('test', 'passing', {revision: 'aaaaaaa', observedAt: '2026-12-19T10:00:00Z'})])),
  ]);
  expect(head.map(v => [v.name, v.current, v.staleReason])).toEqual([['lint', true, null], ['test', false, 'It ran on aaaaaaa; the newest check of this output ran on bbbbbbb.']]);
});

it('marks a report stale when the maker hands in the output again and nobody reports the check since', () => {
  const list = views([
    turn(1, 'make', 1, ready([pr], [check('lint', 'passing'), check('test', 'failing', {summary: 'Two failures.'})])),
    turn(2, 'review', 1, {type: 'verdict', verdict: 'changes_requested', summary: 'Fix.', findings: [{severity: 'high', location: '', description: 'x', repeated: false}], outputs: []}),
    turn(3, 'make', 2, ready([pr], [check('test', 'passing', {observedAt: '2026-12-19T11:00:00Z'})])),
  ]);
  expect(list.map(v => [v.name, v.status, v.current])).toEqual([['test', 'passing', true], ['lint', 'passing', false]]);
  expect(list[1]!.staleReason).toBe('The maker handed in this output again in round 2; nobody has reported this check since.');
  // A reviewer listing the output again does not make earlier reports stale.
  expect(views([turn(1, 'make', 1, ready([pr], [check('lint', 'passing')])), turn(2, 'review', 1, verdict([pr]))])[0]!.current).toBe(true);
  // A maker that reports the check again keeps it current, even when a reviewer's reading is newer.
  const again = views([
    turn(1, 'review', 1, verdict([pr], [check('lint', 'passing', {observedAt: '2026-12-19T12:00:00Z'})])),
    turn(2, 'make', 2, ready([pr], [check('lint', 'passing', {observedAt: '2026-12-19T11:00:00Z'})])),
  ]);
  expect(again.map(v => [v.reportedBy, v.current])).toEqual([['reviewer', true]]);
});

it('keeps two commits of one result apart, and uses a commit output\'s own commit', () => {
  const result = ready([commitOut('aaaaaaa1111'), commitOut('bbbbbbb2222')], [check('build', 'failing', {output: 1, summary: 'Broken.'}), check('build', 'passing', {output: 2})]);
  const list = views([turn(1, 'make', 1, result)]);
  expect(list.map(v => [(v.output as {commit: string}).commit, v.status, v.revision, v.current])).toEqual([['aaaaaaa1111', 'failing', 'aaaaaaa1111', true], ['bbbbbbb2222', 'passing', 'bbbbbbb2222', true]]);
  // Two commits on one branch in the same result are both current.
  const branch = views([turn(1, 'make', 1, ready([commitOut('aaaaaaa1111', 'flyers'), commitOut('bbbbbbb2222', 'flyers')], [check('build', 'failing', {output: 1, summary: 'Broken.'}), check('build', 'passing', {output: 2})]))]);
  expect(branch.map(v => [v.status, v.current])).toEqual([['failing', true], ['passing', true]]);
});

it('marks checks of an older commit on a branch stale once a newer commit is handed in', () => {
  const list = views([
    turn(1, 'make', 1, ready([commitOut('aaaaaaa1111', 'flyers')], [check('build', 'failing', {summary: 'Broken.'})])),
    turn(2, 'review', 1, verdict([commitOut('bbbbbbb2222', 'flyers')])),
  ]);
  expect(list[0]).toMatchObject({status: 'failing', current: false, staleReason: 'A later result handed in bbbbbbb2222 on this branch.'});
});

it('keeps commits apart whose first 7 characters match, and resolves an abbreviation only when unambiguous', () => {
  const two = 'abcdef1' + '2'.repeat(33), three = 'abcdef1' + '3'.repeat(33);
  const list = views([turn(1, 'make', 1, ready([commitOut(two), commitOut(three)], [
    check('build', 'failing', {output: 1, summary: 'Broken.', observedAt: '2026-12-19T10:00:00Z'}), check('build', 'passing', {output: 2, observedAt: '2026-12-19T11:00:00Z'})]))]);
  expect(list.map(v => [(v.output as {commit: string}).commit, v.status, v.current])).toEqual([[two, 'failing', true], [three, 'passing', true]]);
  // A later result names the first commit by its abbreviation: with two candidates it stays its own output.
  const ambiguous = views([turn(1, 'make', 1, ready([commitOut(two), commitOut(three)], [check('build', 'failing', {output: 1, summary: 'Broken.'})])),
    turn(2, 'review', 1, verdict([commitOut('abcdef1')], [check('build', 'passing', {observedAt: '2026-12-19T11:00:00Z'})]))]);
  expect(ambiguous.map(v => [(v.output as {commit: string}).commit, v.status])).toEqual([[two, 'failing'], ['abcdef1', 'passing']]);
  // With one candidate, the abbreviation is that commit, and its newer reading replaces the older one.
  const one = views([turn(1, 'make', 1, ready([commitOut(two)], [check('build', 'failing', {summary: 'Broken.'})])),
    turn(2, 'review', 1, verdict([commitOut('abcdef1')], [check('build', 'passing', {observedAt: '2026-12-19T11:00:00Z'})]))]);
  expect(one.map(v => [v.status, v.reportedBy])).toEqual([['passing', 'reviewer']]);
});

it('ties a check on an abbreviated commit to the full commit it ran on', () => {
  const X = 'abcdef1' + '2'.repeat(33), Y = 'abcdef1' + '3'.repeat(33);
  const maker = turn(1, 'make', 1, ready([commitOut(X)], [check('build', 'failing', {revision: X, summary: 'Broken.', observedAt: '2026-12-19T10:00:00Z'})]));
  // The reviewer names the output abcdef1, but the check says it ran on Y: it is Y's check, and X's failure stays.
  const list = views([maker, turn(2, 'review', 1, verdict([commitOut('abcdef1')], [check('build', 'passing', {revision: Y, observedAt: '2026-12-19T11:00:00Z'})]))]);
  expect(list.map(v => [(v.output as {commit: string}).commit, v.status, v.current, v.outputKey])).toEqual([
    [X, 'failing', true, `commit:example/fair@${X}`], [Y, 'passing', true, `commit:example/fair@${Y}`]]);
  // Control: a check that ran on X replaces X's older reading.
  const same = views([maker, turn(2, 'review', 1, verdict([commitOut('abcdef1')], [check('build', 'passing', {revision: X, observedAt: '2026-12-19T11:00:00Z'})]))]);
  expect(same.map(v => [(v.output as {commit: string}).commit, v.status, v.reportedBy])).toEqual([[X, 'passing', 'reviewer']]);
});

it('resolves the outputs it shows with the whole history, so an earlier candidate keeps an abbreviation ambiguous', () => {
  const X = 'abcdef1' + '2'.repeat(33), Y = 'abcdef1' + '3'.repeat(33);
  const turns = [turn(1, 'make', 1, ready([commitOut(Y)])),
    turn(2, 'review', 1, {...verdict([commitOut('abcdef1')], [check('build', 'passing')]), verdict: 'changes_requested', findings: [{severity: 'high', location: '', description: 'Fix.', repeated: false}]}),
    turn(3, 'make', 2, ready([commitOut(X)]))];
  // The item lists X and abcdef1 only; Y is no longer among its outputs.
  const result = externalCheckViews(turns, [commitOut(X), commitOut('abcdef1')] as never);
  expect(result.outputKeys).toEqual([`commit:example/fair@${X}`, 'commit:example/fair@abcdef1']);
  expect(result.checks.map(c => c.outputKey)).toEqual(['commit:example/fair@abcdef1']);
});

it('marks a branch check stale once a commit it did not run on is handed in on that branch', () => {
  const topic = {kind: 'branch' as const, repository: 'example/fair', branch: 'topic'};
  const reviewed = turn(1, 'review', 1, verdict([topic], [check('build', 'passing', {revision: 'aaaaaaa'})]));
  const moved = views([reviewed, turn(2, 'make', 2, ready([commitOut('bbbbbbb', 'topic')]))]);
  expect(moved[0]).toMatchObject({current: false, staleReason: 'A later result handed in bbbbbbb on this branch; the check ran on aaaaaaa.'});
  // Control: the maker hands in the commit the check ran on.
  expect(views([reviewed, turn(2, 'make', 2, ready([commitOut('aaaaaaa', 'topic')]))])[0]).toMatchObject({current: true, staleReason: null});
  // A branch check that does not say its commit is stale after a later hand-in, not after one in the same result.
  const unknown = turn(1, 'review', 1, verdict([topic], [check('build', 'passing')]));
  expect(views([unknown, turn(2, 'make', 2, ready([commitOut('bbbbbbb', 'topic')]))])[0]!.current).toBe(false);
  expect(views([turn(1, 'make', 1, ready([topic, commitOut('aaaaaaa', 'topic')], [check('build', 'passing')]))])[0]!.current).toBe(true);
  // Another branch is not affected.
  expect(views([reviewed, turn(2, 'make', 2, ready([commitOut('bbbbbbb', 'other')]))])[0]!.current).toBe(true);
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
    {output: 1, name: 'lint', status: 'passing', observedAt: 'x'}, {output: 1, name: 'test', status: 'failing', revision: 'abcdef123', summary: 'Two failures.', url: 'https://example.com/runs/1', observedAt: 'x'},
    {output: 1, name: 'e2e', status: 'pending', observedAt: 'x'}]);
  expect(lines).toBe('- Fair PR (https://example.com/fair/pull/7): 1 failing, 1 pending, 1 passing\n  - failing: test @ abcdef123 (Two failures.) https://example.com/runs/1\n  - pending: e2e');
});
