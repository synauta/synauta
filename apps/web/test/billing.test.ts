// SPDX-License-Identifier: AGPL-3.0-only
// P5: how an agent is paid for, and cost as the owner sees it.
import { expect, it } from 'vitest';
import { billingLabel, costText } from '../src/billing.js';

it('labels billing modes, with the hourly estimate of a metered agent', () => {
  expect(billingLabel({billing: 'metered', estimatedHourlyUsd: 4})).toBe('Metered API, about $4/h');
  expect(billingLabel({billing: 'metered', estimatedHourlyUsd: null})).toBe('Metered API');
  expect(billingLabel({billing: 'subscription', estimatedHourlyUsd: null})).toBe('Subscription');
  expect(billingLabel({billing: 'own_hardware', estimatedHourlyUsd: null})).toBe('Own hardware');
  expect(billingLabel({billing: 'unknown', estimatedHourlyUsd: null})).toBe('Not set');
});

it('shows reported cost, the estimated part, and runs whose cost is not known', () => {
  expect(costText({costUsd: 0, estimatedUsd: 0, unpricedRuns: 0})).toBe('');
  expect(costText({costUsd: 2.5, estimatedUsd: 0, unpricedRuns: 0})).toBe('$2.50');
  expect(costText({costUsd: 0.5, estimatedUsd: 0.5, unpricedRuns: 0})).toBe('$0.50 estimated');
  expect(costText({costUsd: 2.5, estimatedUsd: 0.5, unpricedRuns: 1})).toBe('$2.50 (incl. $0.50 estimated), 1 run without a known cost');
  expect(costText({costUsd: 0, estimatedUsd: 0, unpricedRuns: 3})).toBe('3 runs without a known cost');
});
