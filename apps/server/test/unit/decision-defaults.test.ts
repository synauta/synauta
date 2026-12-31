// SPDX-License-Identifier: AGPL-3.0-only
// P10: only decisions that can be undone take a default when the owner does not answer.
import { expect, it } from 'vitest';
import { itemDefault, planDefault } from '../../src/decision-card.js';

const failed = {kind: 'turn_failed' as const, detail: ''};
it('runs a failed turn again once, never a finish or a lead turn, and approves a maker\'s plan', () => {
  expect(itemDefault(failed, 'waiting_for_you', false, 'make')).toBe('answer');
  expect(itemDefault(failed, 'waiting_for_you', true, 'make')).toBeNull();
  expect(itemDefault(failed, 'waiting_for_you', false, 'finish')).toBeNull();
  expect(itemDefault(failed, 'waiting_for_you', false, 'lead')).toBeNull();
  expect(itemDefault({kind: 'approve_plan', detail: ''}, 'waiting_for_you', false, 'make')).toBe('accept');
  for (const kind of ['ready', 'question', 'blocked', 'limit', 'repeated_finding', 'approval_pending', 'review_proposal', 'confirm_goal', 'approve_split'] as const)
    expect(itemDefault({kind, detail: ''}, 'waiting_for_you', false, 'make')).toBeNull();
  expect(planDefault({state: 'paused', milestone: 'Try it.', ask: null})).toBe('resume');
  expect(planDefault({state: 'paused', milestone: null, ask: null})).toBeNull();
});
