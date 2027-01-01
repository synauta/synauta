// SPDX-License-Identifier: AGPL-3.0-only
// Q2: the owner sees blocking checks before criteria not met, which report a rerun replaced, and waivers.
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExternalCheckView, type WorkItem } from '@synauta/contracts';
import { BlockingChecks, ExternalChecks, checkNames, supersedesText, type CheckRow } from '../src/work.js';

const PR = {kind: 'pull_request' as const, url: 'https://example.com/fair/pull/7'};
const at = '2026-12-19T10:00:00Z';
const id = '00000000-0000-4000-8000-000000000001';
const view = (name: string, status: CheckRow['status'], over: object = {}) => ExternalCheckView.parse({output: PR, name, system: null, status, url: null, revision: null, observedAt: at, summary: null,
  reportedBy: 'maker', participantId: id, round: 1, turnId: id, current: true, staleReason: null, outputKey: `url:${PR.url}`, blocking: true, ...over});

it('lists blocking checks with what blocks, and says accepting waives them', () => {
  const checks: WorkItem['blockingChecks'] = [view('CI / test', 'failing', {blockingReason: 'Failing: Two tests failed.', url: 'https://example.com/runs/3'}),
    view('lint', 'passing', {current: false, blockingReason: 'Passed, but the result is stale: a later result handed in a new commit.'})];
  const html = renderToStaticMarkup(createElement(BlockingChecks, {checks}));
  expect(html).toContain('2 required checks block completion. If you accept now, you waive them with your note:');
  expect(html.indexOf('CI / test')).toBeLessThan(html.indexOf('lint'));
  expect(html).toContain('<a href="https://example.com/runs/3" target="_blank" rel="noopener noreferrer" class="button">Open check · CI / test</a>');
  expect(html).toContain('Failing: Two tests failed.');
  expect(html).toContain('<span class="check-status passing">Stale</span>');
  expect(renderToStaticMarkup(createElement(BlockingChecks, {checks: []}))).toBe('');
});

it('shows which report a rerun replaced, waivers, and checks that are not required', () => {
  const html = renderToStaticMarkup(createElement(ExternalChecks, {checks: [
    {name: 'CI / test', status: 'passing', observedAt: at, current: true, supersedes: {status: 'failing', observedAt: at, reportedBy: 'reviewer', round: 1}},
    {name: 'deploy', status: 'cancelled', observedAt: at, current: true, waived: {status: 'cancelled', note: 'Not part of this item.', at}},
    {name: 'license/cla', status: 'failing', observedAt: at, current: true, required: false},
    {name: 'docs', status: 'pending', observedAt: at, current: true, blocking: true},
    {name: 'build', status: 'failing', observedAt: at, current: false, supersededBy: {status: 'passing', observedAt: at, reportedBy: 'maker', round: 2}}]}));
  expect(html).toMatch(/Replaced by the passing report read .+ by the maker in round 2; it no longer blocks\./);
  expect(html).toContain(supersedesText({status: 'failing', observedAt: at, reportedBy: 'reviewer', round: 1}));
  expect(supersedesText({status: 'failing', observedAt: at, reportedBy: 'reviewer', round: 1})).toMatch(/^Replaces the failing report read .+ by the reviewer in round 1\.$/);
  expect(html).toContain('Not part of this item.');
  expect(html).toContain('<span class="check-stale">Not required</span>');
  expect(html).toContain('<span class="check-blocking">Blocks completion</span>');
});

it('reads check names one per line, keeping commas in names, each once', () => {
  expect(checkNames('license/cla\nCI / test (macos, node 26)\n  ci  / TEST (macos, node 26)\n\n')).toEqual(['license/cla', 'CI / test (macos, node 26)']);
});
