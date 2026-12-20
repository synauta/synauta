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
  expect(externalCheckViews([])).toEqual({checks: [], hidden: 0});
  expect(externalCheckViews([turn(1, 'make', 1, ready([pr])), turn(2, 'review', 1, verdict([pr]))])).toEqual({checks: [], hidden: 0});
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
  expect(list[0]).toMatchObject({status: 'failing', current: false, staleReason: 'A later result handed in bbbbbbb on this branch.'});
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
  expect(result.checks[0]).toMatchObject({name: 'test', status: 'failing', output: pr3, current: true});
});

it('cleans what agents wrote, and summarizes checks for the next agent', () => {
  const cleaned = publicChecks([{output: 1, name: 'deploy\nprod', status: 'failing', observedAt: '2026-12-19T10:00:00Z', summary: 'token=abc123 rejected; see /var/tmp/log', system: ' '} as never]);
  expect(cleaned[0]).toEqual({output: 1, name: 'deploy prod', status: 'failing', observedAt: '2026-12-19T10:00:00Z', summary: 'token=[redacted] rejected; see [local path]'});
  const lines = checkLines([pr, {kind: 'link', url: 'https://example.com/preview'}], [
    {output: 1, name: 'lint', status: 'passing', observedAt: 'x'}, {output: 1, name: 'test', status: 'failing', revision: 'abcdef123', summary: 'Two failures.', url: 'https://example.com/runs/1', observedAt: 'x'},
    {output: 1, name: 'e2e', status: 'pending', observedAt: 'x'}]);
  expect(lines).toBe('- Fair PR (https://example.com/fair/pull/7): 1 failing, 1 pending, 1 passing\n  - failing: test @ abcdef1 (Two failures.) https://example.com/runs/1\n  - pending: e2e');
});
