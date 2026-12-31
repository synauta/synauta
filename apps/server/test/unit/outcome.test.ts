// SPDX-License-Identifier: AGPL-3.0-only
// P2: a work item's outcome, and where its acceptance criteria stand.
import { expect, it } from 'vitest';
import { acceptedCriteria, combinedOutcome, itemOutcome, recheckCriteria, uncheckedCriteria, verdictCriteria } from '../../src/outcome.js';

it('derives one of the four outcomes from the state and what the item waits for', () => {
  expect(itemOutcome('accepted', null)).toBe('completed');
  expect(itemOutcome('stopped', null)).toBe('ended_unmet');
  expect(itemOutcome('failed', null)).toBe('ended_unmet');
  expect(itemOutcome('waiting_for_you', {kind: 'limit'})).toBe('ended_unmet');
  expect(itemOutcome('waiting_for_you', {kind: 'blocked'})).toBe('blocked');
  for (const kind of ['question', 'approve_plan', 'turn_failed', 'repeated_finding', 'approval_pending', 'review_proposal', 'confirm_goal', 'approve_split']) expect(itemOutcome('waiting_for_you', {kind})).toBe('needs_you');
  expect(itemOutcome('ready_for_you', {kind: 'ready'})).toBe('needs_you');
  for (const state of ['queued', 'working', 'waiting_for_agent', 'finishing']) expect(itemOutcome(state, null)).toBeNull();
});

it('combines reviewers\' criteria: met only when all found it met, not met when any did not', () => {
  const acceptance = ['Hall booked', 'Flyers printed'];
  expect(uncheckedCriteria(acceptance).map(c => [c.status, c.by])).toEqual([['not_checked', 'synauta'], ['not_checked', 'synauta']]);
  const one = verdictCriteria(acceptance, [{handle: 'checker', criteria: [{criterion: 1, status: 'met', reason: 'Confirmed.'}, {criterion: 2, status: 'not_met', reason: 'Not yet.'}]}]);
  expect(one).toEqual([{criterion: 'Hall booked', status: 'met', reason: 'Confirmed.', by: 'reviewer'}, {criterion: 'Flyers printed', status: 'not_met', reason: 'Not yet.', by: 'reviewer'}]);
  const two = verdictCriteria(acceptance, [{handle: 'a', criteria: [{criterion: 1, status: 'met', reason: 'Yes.'}, {criterion: 2, status: 'met', reason: 'Yes.'}]}, {handle: 'b', criteria: [{criterion: 1, status: 'not_checked', reason: 'No access.'}]}]);
  expect(two.map(c => c.status)).toEqual(['not_checked', 'not_checked']);
  expect(two[0]!.reason).toBe('@a: met. Yes. @b: not checked. No access.');
  expect(two[1]!.reason).toBe('@a: met. Yes. @b: not reported.');
  expect(verdictCriteria(acceptance, [{handle: 'old', criteria: undefined}]).map(c => [c.status, c.by])).toEqual([['not_checked', 'synauta'], ['not_checked', 'synauta']]);
});

it('records the owner\'s acceptance on criteria not met or not checked', () => {
  const accepted = acceptedCriteria([{criterion: 'A', status: 'met', reason: 'Yes.', by: 'reviewer'}, {criterion: 'B', status: 'not_met', reason: 'Late.', by: 'reviewer'}]);
  expect(accepted[0]).toEqual({criterion: 'A', status: 'met', reason: 'Yes.', by: 'reviewer'});
  expect(accepted[1]).toEqual({criterion: 'B', status: 'met', reason: 'Accepted by the owner. Before that: not met. Late.', by: 'owner'});
  const actor = {kind: 'assistant' as const, id: '00000000-0000-4000-8000-000000000001', name: 'Hermes'};
  expect(acceptedCriteria([{criterion: 'B', status: 'not_checked', reason: 'Late.', by: 'reviewer'}], actor)[0]).toEqual({criterion: 'B', status: 'met', reason: 'Accepted by the assistant "Hermes" for the owner. Before that: not checked. Late.', by: 'owner', actor});
});

it('combines outcomes for a plan or a split item', () => {
  expect(combinedOutcome(['completed', 'completed'])).toBe('completed');
  expect(combinedOutcome([])).toBeNull();
  expect(combinedOutcome(['completed', null])).toBeNull();
  expect(combinedOutcome(['ended_unmet', 'needs_you'])).toBe('needs_you');
  expect(combinedOutcome(['completed', 'ended_unmet'])).toBe('ended_unmet');
  expect(combinedOutcome(['blocked', 'ended_unmet'])).toBe('blocked');
});

it('counts an assigned reviewer without a verdict as not checked, and changed work as not checked again', () => {
  const met = [{criterion: 1, status: 'met' as const, reason: 'Yes.'}];
  expect(verdictCriteria(['Permit'], [{handle: 'a', criteria: met}, {handle: 'b', missing: true}])[0]).toEqual({criterion: 'Permit', status: 'not_checked', reason: '@a: met. Yes. @b: no verdict yet.', by: 'reviewer'});
  expect(verdictCriteria(['Permit'], [{handle: 'a', criteria: [{criterion: 1, status: 'not_met', reason: 'Expired.'}]}, {handle: 'b', missing: true}])[0]!.status).toBe('not_met');
  expect(verdictCriteria(['Permit'], [{handle: 'a', missing: true}])[0]).toMatchObject({status: 'not_checked', by: 'synauta', reason: 'No review has reported on it yet.'});
  const again = recheckCriteria([{criterion: 'Permit', status: 'met', reason: 'Yes.', by: 'reviewer'}, ...uncheckedCriteria(['Hall'])]);
  expect(again[0]).toEqual({criterion: 'Permit', status: 'not_checked', reason: 'Not checked again since the maker\'s latest changes. The last verdict: met. Yes.', by: 'synauta'});
  expect(again[1]).toEqual(uncheckedCriteria(['Hall'])[0]);
});
