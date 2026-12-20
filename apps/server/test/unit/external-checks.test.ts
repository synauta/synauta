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

it('has nothing to show for results without external checks', () => {
  expect(externalCheckViews([])).toEqual([]);
  expect(externalCheckViews([turn(1, 'make', 1, ready([pr])), turn(2, 'review', 1, verdict([pr]))])).toEqual([]);
  expect(checkLines([pr], undefined)).toBe('');
});

it('keeps the latest report of each check, failing first, with who reported it', () => {
  const views = externalCheckViews([
    turn(1, 'make', 1, ready([pr], [check('lint', 'passing', {revision: 'aaaaaaa'}), check('test (macos)', 'pending', {revision: 'aaaaaaa'})])),
    turn(2, 'review', 1, verdict([pr], [check('test (macos)', 'failing', {revision: 'aaaaaaa', summary: 'Timed out.', observedAt: '2026-12-19T10:20:00Z', url: 'https://example.com/runs/2'})])),
  ]);
  expect(views.map(v => [v.name, v.status, v.reportedBy, v.current])).toEqual([['test (macos)', 'failing', 'reviewer', true], ['lint', 'passing', 'maker', true]]);
  expect(views[0]).toMatchObject({output: pr, url: 'https://example.com/runs/2', revision: 'aaaaaaa', summary: 'Timed out.', round: 1, turnId: id(2), participantId: id(9), staleReason: null});
  expect(views[1]).toMatchObject({system: null, url: null, summary: null, turnId: id(1)});
});

it('marks a report stale when the maker hands in the output again and nobody reports the check since', () => {
  const views = externalCheckViews([
    turn(1, 'make', 1, ready([pr], [check('lint', 'passing'), check('test', 'failing', {summary: 'Two failures.'})])),
    turn(2, 'review', 1, {type: 'verdict', verdict: 'changes_requested', summary: 'Fix.', findings: [{severity: 'high', location: '', description: 'x', repeated: false}], outputs: []}),
    turn(3, 'make', 2, ready([pr], [check('test', 'passing', {observedAt: '2026-12-19T11:00:00Z'})])),
  ]);
  expect(views.map(v => [v.name, v.status, v.current])).toEqual([['test', 'passing', true], ['lint', 'passing', false]]);
  expect(views[1]!.staleReason).toBe('The maker handed in this output again in round 2; nobody has reported this check since.');
  // A reviewer listing the output again does not make earlier reports stale.
  expect(externalCheckViews([turn(1, 'make', 1, ready([pr], [check('lint', 'passing')])), turn(2, 'review', 1, verdict([pr]))])[0]!.current).toBe(true);
});

it('marks a report stale when it ran on another commit than the output\'s latest', () => {
  const branch = (commit: string) => ({kind: 'commit', repository: 'example/fair', branch: 'flyers', commit});
  const views = externalCheckViews([
    turn(1, 'make', 1, ready([branch('aaaaaaa1111')], [check('build', 'passing', {revision: 'aaaaaaa1111'})])),
    turn(2, 'review', 1, verdict([branch('bbbbbbb2222')])),
  ]);
  expect(views[0]).toMatchObject({current: false, staleReason: "It ran on aaaaaaa; the output's latest commit is bbbbbbb."});
  // For a pull request, the newest check's commit is the latest known head.
  const prViews = externalCheckViews([
    turn(1, 'review', 1, verdict([pr], [check('lint', 'passing', {revision: 'aaaaaaa'}), check('test', 'passing', {revision: 'bbbbbbb', observedAt: '2026-12-19T10:30:00Z'})])),
  ]);
  expect(prViews.map(v => [v.name, v.current])).toEqual([['test', true], ['lint', false]]);
});

it('keeps checks of an output the latest results no longer list, and orders outputs as first reported', () => {
  const other = {kind: 'link' as const, url: 'https://example.com/preview'};
  const views = externalCheckViews([turn(1, 'make', 1, ready([pr, other], [check('deploy', 'passing', {output: 2}), check('lint', 'cancelled')])), turn(2, 'make', 2, ready([other]))]);
  expect(views.map(v => [v.name, v.output, v.current])).toEqual([['lint', pr, true], ['deploy', other, false]]);
});

it('cleans what agents wrote, and summarizes checks for the next agent', () => {
  const cleaned = publicChecks([{output: 1, name: 'deploy\nprod', status: 'failing', observedAt: '2026-12-19T10:00:00Z', summary: 'token=abc123 rejected; see /var/tmp/log', system: ' '} as never]);
  expect(cleaned[0]).toEqual({output: 1, name: 'deploy prod', status: 'failing', observedAt: '2026-12-19T10:00:00Z', summary: 'token=[redacted] rejected; see [local path]'});
  const lines = checkLines([pr, {kind: 'link', url: 'https://example.com/preview'}], [
    {output: 1, name: 'lint', status: 'passing', observedAt: 'x'}, {output: 1, name: 'test', status: 'failing', revision: 'abcdef123', summary: 'Two failures.', url: 'https://example.com/runs/1', observedAt: 'x'},
    {output: 1, name: 'e2e', status: 'pending', observedAt: 'x'}]);
  expect(lines).toBe('- Fair PR (https://example.com/fair/pull/7): 1 failing, 1 pending, 1 passing\n  - failing: test @ abcdef1 (Two failures.) https://example.com/runs/1\n  - pending: e2e');
});
