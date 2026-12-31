// SPDX-License-Identifier: AGPL-3.0-only
// Q2: external checks of outputs as the owner sees them, from what agents reported.
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { WorkItem } from '@synauta/contracts';
import { CHECK_STATUS, ExternalChecks, Outputs, checksRollup, checksSummary, hiddenChecksText, itemChecks, resultChecks, safeCheckUrl, type CheckRow } from '../src/work.js';

const PR = {kind: 'pull_request' as const, url: 'https://example.com/fair/pull/7'};
const at = '2026-12-19T10:00:00Z';
const row = (name: string, status: CheckRow['status'], over: Partial<CheckRow> = {}): CheckRow => ({name, status, observedAt: at, ...over});

it('shows each status with its name, link, commit and when it was read', () => {
  expect(CHECK_STATUS).toEqual({failing: 'Failing', unavailable: 'Unavailable', pending: 'Pending', cancelled: 'Cancelled', not_applicable: 'Does not run here', passing: 'Passing'});
  const html = renderToStaticMarkup(createElement(ExternalChecks, {checks: [
    row('test (linux)', 'failing', {system: 'GitHub Actions', url: 'https://example.com/runs/3', revision: 'abcdef1234', summary: 'Two tests failed.', reportedBy: 'reviewer', current: true}),
    row('test (macos)', 'pending'), row('deploy', 'cancelled'), row('CLA', 'unavailable', {summary: 'No access to the check.'}), row('preflight', 'not_applicable'), row('lint', 'passing')]}));
  for (const s of Object.keys(CHECK_STATUS)) expect(html).toContain(`<span class="check-status ${s}">${CHECK_STATUS[s as CheckRow['status']]}</span>`);
  expect(html).toContain('<a href="https://example.com/runs/3" target="_blank" rel="noopener noreferrer" class="button">Open check · test (linux)</a>');
  expect(html).toContain('<code>abcdef1234</code>');
  expect(html).toContain('GitHub Actions');
  expect(html).toContain('by the reviewer');
  expect(html).toContain('Two tests failed.');
  expect(html).toContain('No access to the check.');
  expect(html).toContain('Checks: 1 failing, 1 unavailable, 1 pending, 1 cancelled, 1 does not run here, 1 passing');
  expect(html).not.toContain('Stale');
  // What passed or does not run here is folded.
  const [open, folded] = html.split('<details>');
  expect(open).toContain('CLA'); expect(open).not.toContain('lint'); expect(folded).toContain('<summary>Show 2 other checks</summary>'); expect(folded).toContain('preflight');
});

it('says in one sentence that all checks passed, and folds them with the results that no longer count', () => {
  const replaced = {current: false, supersededBy: {status: 'passing' as const, observedAt: at, reportedBy: 'maker' as const, round: 2}, staleReason: 'It ran on an earlier commit.'};
  const html = renderToStaticMarkup(createElement(ExternalChecks, {checks: [row('build', 'passing', {current: true}), row('lint', 'passing', {current: true, supersedes: {status: 'passing', observedAt: at, reportedBy: 'reviewer', round: 1}}), row('build', 'failing', replaced)]}));
  expect(html).toMatch(/^<div class="external-checks"><small class="muted">All 2 checks passed<\/small><details><summary>Show 2 checks and 1 earlier result<\/summary>/);
  expect(html).not.toContain('Replaces the'); expect(html).not.toContain('It ran on an earlier commit.');
  expect(checksSummary([row('build', 'failing', replaced)])).toBe('No check result for this version');
});

it('names a blocking check once on a card that lists it above', () => {
  const checks = [row('CLA', 'unavailable', {current: true, blocking: true}), row('test', 'passing', {current: false, blocking: true}), row('lint', 'passing', {current: true})];
  const open = (blockingListed: boolean) => renderToStaticMarkup(createElement(ExternalChecks, {checks, blockingListed})).split('<details>')[0]!;
  expect(open(false)).toContain('CLA'); expect(open(false)).toContain('test'); expect(open(false)).not.toContain('lint');
  expect(open(true)).toBe('<div class="external-checks"><small class="muted">Checks: 1 unavailable, 2 passing · 1 stale</small>');
});

it('marks stale reports with the reason, and links only web addresses', () => {
  const html = renderToStaticMarkup(createElement(ExternalChecks, {checks: [row('lint', 'passing', {current: false, staleReason: 'The maker handed in this output again in round 2; nobody has reported this check since.', url: 'javascript:alert(1)'})]}));
  expect(html).toContain('<span class="check-stale">Stale</span>');
  expect(html).toContain('nobody has reported this check since.');
  expect(html).not.toContain('javascript:');
  expect(html).not.toContain('<a ');
  expect(checksRollup([row('a', 'passing', {current: false}), row('b', 'passing')])).toBe('2 passing · 1 stale');
  expect(safeCheckUrl('http://example.com/x')).toBe('http://example.com/x');
  expect(safeCheckUrl('data:text/html,x')).toBeNull();
  expect(safeCheckUrl('not a url')).toBeNull();
});

it('puts checks under their outputs, from a result and from the item', () => {
  const result = {type: 'ready_for_review' as const, summary: 'Built.', checks: '', outputs: [{kind: 'link' as const, url: 'https://example.com/preview'}, PR],
    externalChecks: [{output: 2, name: 'lint', status: 'passing' as const, observedAt: at}, {output: 2, name: 'test', status: 'failing' as const, observedAt: at, summary: 'Failed.'}]};
  const byOutput = resultChecks(result);
  expect(byOutput.map(list => list.map(c => c.name))).toEqual([[], ['test', 'lint']]);
  const html = renderToStaticMarkup(createElement(Outputs, {outputs: result.outputs, checks: byOutput}));
  expect(html.indexOf('https://example.com/preview')).toBeLessThan(html.indexOf('external-checks'));
  expect(html.match(/class="external-checks"/g)).toHaveLength(1);

  const view = (name: string, output: WorkItem['outputs'][number]) => ({output, name, system: null, status: 'passing', url: null, revision: null, observedAt: at, summary: null, reportedBy: 'maker',
    participantId: '00000000-0000-4000-8000-000000000001', round: 1, turnId: '00000000-0000-4000-8000-000000000002', current: true, staleReason: null}) as WorkItem['externalChecks'][number];
  const old = {kind: 'commit' as const, repository: 'example/fair', branch: 'old', commit: 'abcdef1'};
  const grouped = itemChecks({outputs: [PR], externalChecks: [view('lint', PR), view('build', old)]});
  expect(grouped.byOutput.map(l => l.map(c => c.name))).toEqual([['lint']]);
  expect(grouped.earlier).toEqual({outputs: [old], checks: [[view('build', old)]]});
});

it('labels the open action on outputs without checks', () => {
  expect(renderToStaticMarkup(createElement(Outputs, {outputs: [PR]}))).toBe('<ul class="outputs"><li><a href="https://example.com/fair/pull/7" target="_blank" rel="noopener noreferrer" class="button">Open Pull request https://example.com/fair/pull/7</a></li></ul>');
  expect(resultChecks({type: 'verdict', verdict: 'approve', summary: 'Fine.', findings: [], outputs: [PR]})).toEqual([[]]);
  expect(itemChecks({outputs: [PR], externalChecks: []})).toEqual({byOutput: [[]], earlier: {outputs: [], checks: []}});
  // A server before 0.4.2 sends no external checks at all.
  expect(itemChecks({outputs: [PR]})).toEqual({byOutput: [[]], earlier: {outputs: [], checks: []}});
});

it('says how many check reports are left out, and how many of them are current', () => {
  expect(hiddenChecksText(1, 1)).toBe('1 more check report is not shown (1 current). Failing and pending ones are shown first, the newest first.');
  expect(hiddenChecksText(3, 1)).toBe('3 more check reports are not shown (1 current, 2 stale). Failing and pending ones are shown first, the newest first.');
  expect(hiddenChecksText(2, 0)).toBe('2 more check reports are not shown (2 stale). Failing and pending ones are shown first, the newest first.');
});

it('keeps commits apart whose first 7 characters match', () => {
  const two = {kind: 'commit' as const, repository: 'example/fair', commit: 'abcdef1' + '2'.repeat(33)}, three = {...two, commit: 'abcdef1' + '3'.repeat(33)};
  const view = (status: 'failing' | 'passing', output: typeof two) => ({output, name: 'build', system: null, status, url: null, revision: output.commit, observedAt: at, summary: status === 'failing' ? 'Broken.' : null,
    reportedBy: 'maker', participantId: '00000000-0000-4000-8000-000000000001', round: 1, turnId: '00000000-0000-4000-8000-000000000002', current: true, staleReason: null}) as WorkItem['externalChecks'][number];
  const grouped = itemChecks({outputs: [two, three], externalChecks: [view('failing', two), view('passing', three)]});
  expect(grouped.byOutput.map(l => l.map(c => c.status))).toEqual([['failing'], ['passing']]);
  const html = renderToStaticMarkup(createElement(Outputs, {outputs: [two, three], checks: grouped.byOutput}));
  expect(html.match(/check-status failing/g)).toHaveLength(1);
  expect(html.match(/check-status passing/g)).toHaveLength(1);
  expect(html.indexOf('check-status failing')).toBeLessThan(html.indexOf('abcdef1333'));
  // A shortened id never matches: an item output named abcdef1 does not show the full commit's checks.
  expect(itemChecks({outputs: [{...two, commit: 'abcdef1'}], externalChecks: [view('failing', two)]}).byOutput[0]).toHaveLength(0);
});

it('groups by the server\'s keys, even when an earlier candidate commit is no longer listed', () => {
  const X = {kind: 'commit' as const, repository: 'example/fair', commit: 'abcdef1' + '2'.repeat(33)}, short = {...X, commit: 'abcdef1'};
  const pass = {output: short, name: 'build', system: null, status: 'passing', url: null, revision: null, observedAt: at, summary: null, reportedBy: 'reviewer',
    participantId: '00000000-0000-4000-8000-000000000001', round: 1, turnId: '00000000-0000-4000-8000-000000000002', current: true, staleReason: null,
    outputKey: 'commit:example/fair@abcdef1'} as WorkItem['externalChecks'][number];
  const grouped = itemChecks({outputs: [X, short], outputKeys: [`commit:example/fair@${X.commit}`, 'commit:example/fair@abcdef1'], externalChecks: [pass]});
  expect(grouped.byOutput.map(l => l.length)).toEqual([0, 1]);
  expect(renderToStaticMarkup(createElement(Outputs, {outputs: [X], checks: [grouped.byOutput[0]!]}))).not.toContain('check-status');
  expect(renderToStaticMarkup(createElement(Outputs, {outputs: [short], checks: [grouped.byOutput[1]!]})).match(/check-status passing/g)).toHaveLength(1);
  // Without keys from the server, the page groups by the same identity: the shortened id still never matches X.
  expect(itemChecks({outputs: [X, short], externalChecks: [{...pass, outputKey: ''}]}).byOutput.map(l => l.length)).toEqual([0, 1]);
});

it('shows a check whose commit is named by a shortened id as commit unknown', () => {
  const short = {kind: 'commit' as const, repository: 'example/fair', commit: 'abcdef1'}, full = {...short, commit: 'a'.repeat(40)};
  const result = {type: 'ready_for_review' as const, summary: 'Built.', checks: '', outputs: [short, full, PR],
    externalChecks: [{output: 1, name: 'build', status: 'passing' as const, observedAt: at}, {output: 2, name: 'build', status: 'passing' as const, observedAt: at},
      {output: 3, name: 'lint', status: 'passing' as const, revision: 'abcdef1', observedAt: at}]};
  const rows = resultChecks(result);
  expect(rows.map(l => l.map(c => [c.revision, c.commitUnknown]))).toEqual([[[null, true]], [['a'.repeat(40), false]], [[null, true]]]);
  const html = renderToStaticMarkup(createElement(ExternalChecks, {checks: rows[0]!}));
  expect(html).toContain('<span class="check-stale">Commit unknown</span>');
  expect(html).toContain('commit unknown');
  expect(html).toContain('cannot be matched to a commit');
  expect(html).not.toContain('<code>');
  expect(checksRollup(rows[0]!)).toBe('1 passing · 1 with unknown commit');
  expect(renderToStaticMarkup(createElement(ExternalChecks, {checks: rows[1]!}))).not.toContain('Commit unknown');
  // A full output with a shortened revision is unknown too: the output's full id is not shown in its place.
  const reverse = resultChecks({...result, outputs: [full], externalChecks: [{output: 1, name: 'build', status: 'passing' as const, revision: 'aaaaaaa', observedAt: at}]});
  expect(reverse[0]!.map(c => [c.revision, c.commitUnknown])).toEqual([[null, true]]);
  const reverseHtml = renderToStaticMarkup(createElement(ExternalChecks, {checks: reverse[0]!}));
  expect(reverseHtml).toContain('Commit unknown');
  expect(reverseHtml).not.toContain('aaaaaaaaaaaa');
});

it('puts each commit\'s checks under that commit only', () => {
  const a = {kind: 'commit' as const, repository: 'example/fair', commit: 'aaaaaaa1111'}, b = {kind: 'commit' as const, repository: 'example/fair', commit: 'bbbbbbb2222'};
  const view = (status: 'failing' | 'passing', output: typeof a) => ({output, name: 'build', system: null, status, url: null, revision: output.commit, observedAt: at, summary: status === 'failing' ? 'Broken.' : null,
    reportedBy: 'maker', participantId: '00000000-0000-4000-8000-000000000001', round: 1, turnId: '00000000-0000-4000-8000-000000000002', current: true, staleReason: null}) as WorkItem['externalChecks'][number];
  const grouped = itemChecks({outputs: [a, b], externalChecks: [view('failing', a), view('passing', b)]});
  expect(grouped.byOutput.map(l => l.map(c => c.status))).toEqual([['failing'], ['passing']]);
  const html = renderToStaticMarkup(createElement(Outputs, {outputs: [a, b], checks: grouped.byOutput}));
  expect(html.indexOf('Failing')).toBeLessThan(html.indexOf('bbbbbbb'));
  expect(html.match(/check-status failing/g)).toHaveLength(1);
  expect(html.match(/check-status passing/g)).toHaveLength(1);
});

it('says why a check that does not run after a merge no longer blocks, on the check and in the history', async () => {
  const {SettledChecks} = await import('../src/work.js');
  const A = 'a'.repeat(40), C = 'c'.repeat(40), applicability = {workflow: '.github/workflows/checks.yml', blob: 'd'.repeat(40), job: 'preflight', runsFor: ['pull_request' as const]};
  const html = renderToStaticMarkup(createElement(ExternalChecks, {checks: [row('preflight', 'not_applicable', {revision: C, applicability, settled: {reviewedRevision: A, system: 'GitHub Actions', observedAt: at, reportedBy: 'reviewer', round: 1, turnId: 't1'}})]}));
  expect(html).toContain('Does not run here');
  expect(html).toContain('Settled without asking you');
  expect(html).toContain('The job preflight in <code>.github/workflows/checks.yml</code> at that commit runs only for: pull_request.');
  const events = [{id: 'e1', type: 'checks_settled', createdAt: at, detail: {checks: [{name: 'preflight', system: 'GitHub Actions', integratedRevision: C, reviewedRevision: A, observedAt: at, reportedBy: 'reviewer', ...applicability}]}}];
  const history = renderToStaticMarkup(createElement(SettledChecks, {events}));
  expect(history).toContain('Checks settled after the merge');
  expect(history).toContain(`preflight (GitHub Actions) does not run on the merged commit <code>${C.slice(0, 12)}</code>. It passed on the reviewed commit <code>${A.slice(0, 12)}</code>`);
});
