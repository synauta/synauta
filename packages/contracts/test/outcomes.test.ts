// SPDX-License-Identifier: Apache-2.0
// P2: criteria in a verdict, the newer output kinds, and results as older connectors read them.
import { expect, it } from 'vitest';
import { OutputReference, TurnResult, criteriaProblem, withoutOutcomes } from '@synauta/contracts';

const met = (criterion: number) => ({criterion, status: 'met' as const, reason: 'Checked.'});

it('needs a status and reason for every criterion, and no approval with one unmet', () => {
  expect(criteriaProblem([met(1), met(2)], 2, 'approve')).toBeNull();
  expect(criteriaProblem([], 0, 'approve')).toBeNull();
  expect(criteriaProblem([met(1)], 2, 'approve')).toBe('give a status and reason for criterion 2');
  expect(criteriaProblem([], 3, 'changes_requested')).toBe('give a status and reason for criteria 1, 2, 3');
  expect(criteriaProblem([met(1), met(1)], 1, 'approve')).toBe('criterion 1 is listed twice');
  expect(criteriaProblem([met(2)], 1, 'approve')).toBe('criterion 2 does not exist: the item has 1 acceptance criterion');
  expect(criteriaProblem([met(1), {criterion: 2, status: 'not_met', reason: 'Missing.'}], 2, 'approve')).toMatch(/^an approval cannot have a criterion that is not met/);
  expect(criteriaProblem([met(1), {criterion: 2, status: 'not_met', reason: 'Missing.'}], 2, 'changes_requested')).toBeNull();
  expect(criteriaProblem([{criterion: 1, status: 'not_checked', reason: 'No access.'}], 1, 'approve')).toBeNull();
  // A reason is required.
  expect(() => TurnResult.parse({type: 'verdict', verdict: 'approve', summary: 'Fine.', criteria: [{criterion: 1, status: 'met', reason: ' '}]})).toThrow();
});

it('takes a document or file and a branch as outputs, and keeps them from connectors that do not know them', () => {
  expect(OutputReference.parse({kind: 'file', path: '/workspace/report.md', label: 'Report'})).toEqual({kind: 'file', path: '/workspace/report.md', label: 'Report'});
  expect(OutputReference.parse({kind: 'branch', repository: 'example/fair', branch: 'flyers'})).toMatchObject({kind: 'branch'});
  const verdict = TurnResult.parse({type: 'verdict', verdict: 'approve', summary: 'Fine.', criteria: [met(1)], outputs: [{kind: 'file', path: '/workspace/report.md'}, {kind: 'link', url: 'https://example.com/report'}]});
  const older = withoutOutcomes(verdict);
  expect(older).not.toHaveProperty('criteria');
  expect(older).toMatchObject({outputs: [{kind: 'link', url: 'https://example.com/report'}]});
  const ready = TurnResult.parse({type: 'ready_for_review', summary: 'Done.', outputs: [{kind: 'branch', repository: 'example/fair', branch: 'flyers'}]});
  expect(withoutOutcomes(ready)).toMatchObject({outputs: []});
  const question = TurnResult.parse({type: 'question', question: 'Which date?'});
  expect(withoutOutcomes(question)).toBe(question);
});
