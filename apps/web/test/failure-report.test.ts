// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { failureReportText } from '../src/failure-report.js';

it('shows the connector\'s report as text, with a fallback for connector ends without one', () => {
  expect(failureReportText({status: 'interrupted', errorCode: 'lease_expired', failureReport: {code: 'agent_exited', reason: 'Agent process exited with code 1 during the turn'}}))
    .toBe('Agent process exited: Agent process exited with code 1 during the turn');
  expect(failureReportText({status: 'interrupted', errorCode: 'lease_expired', failureReport: null})).toBe('The connector did not report a reason before it stopped.');
  expect(failureReportText({status: 'failed', errorCode: 'run_timeout', failureReport: null})).toBeNull();
  expect(failureReportText({status: 'succeeded', errorCode: null, failureReport: {code: 'other', reason: 'x'}})).toBeNull();
  expect(failureReportText({status: 'running', errorCode: null, failureReport: null})).toBeNull();
  // Defense in depth: a reason is sanitized again before display.
  expect(failureReportText({status: 'failed', errorCode: 'adapter_failed', failureReport: {code: 'other', reason: '<b>x</b> token=abc'}})).not.toMatch(/[<>]|abc/);
});
