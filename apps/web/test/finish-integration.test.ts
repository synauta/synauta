// SPDX-License-Identifier: AGPL-3.0-only
// Q2: the room shows where a finish integrates and what it integrated, as the agent reported it.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { IntegrationView, FinishTargetText, Outputs } from '../src/work.js';

const TARGET = {kind: 'repository' as const, repository: 'example/fair', branch: 'next'};

it('shows the target, the integrated commit, its source and the merged pull request', () => {
  const html = renderToStaticMarkup(createElement(IntegrationView, {integration: {target: TARGET, sourceBranch: 'work/fair', sourceRevision: 'a'.repeat(40), integratedRevision: 'c'.repeat(40), method: 'merge', sameTreeAsSource: true, pullRequest: 'https://example.com/fair/pull/7'}}));
  expect(html).toContain('<code>example/fair</code>, branch <code>next</code>');
  expect(html).toContain(`<code>work/fair</code> at <code>${'a'.repeat(12)}</code>`);
  expect(html).toContain(`<code>${'c'.repeat(40)}</code> (merge, same tree as the accepted commit)`);
  expect(html).toContain('href="https://example.com/fair/pull/7"');
  expect(renderToStaticMarkup(createElement(FinishTargetText, {target: TARGET}))).toBe('<code>example/fair</code>, branch <code>next</code>');
});

it('never links or shows a stored output URL that carries a credential', () => {
  const html = renderToStaticMarkup(createElement(Outputs, {outputs: [{kind: 'pull_request', url: 'https://example.com/fair/pull/7?token=synthetic'}, {kind: 'link', url: 'https://example.com/run'}]}));
  expect(html).not.toContain('synthetic');
  expect(html).toContain('Pull request hidden: its URL carries a credential');
  expect(html).toContain('href="https://example.com/run"');
});
