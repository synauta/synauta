// SPDX-License-Identifier: Apache-2.0
// v0.4.2: connector failure reports carry a documented code and validated parameters, never text.
import { expect, it } from 'vitest';
import { EXHAUSTED_ERRNOS, FAILURE_SIGNALS, START_ERRNOS, FAILURE_CODES, FailureReport, RunEvent, CompletePost, escapeMarkdown, failureLabel, failureReason, parseFailureReport, validFailureFacts } from '../src/index.js';

const turnText = 'Summarize the secret plan for project Falcon';

it('accepts documented codes with only the parameters each code allows', () => {
  for (const code of FAILURE_CODES) expect(FailureReport.parse({code})).toEqual({code});
  expect(FailureReport.parse({code: 'agent_exited', exitCode: 137})).toEqual({code: 'agent_exited', exitCode: 137});
  expect(FailureReport.parse({code: 'agent_exited', signal: 'SIGKILL'})).toEqual({code: 'agent_exited', signal: 'SIGKILL'});
  expect(FailureReport.parse({code: 'agent_start_failed', errno: 'ENOENT'})).toEqual({code: 'agent_start_failed', errno: 'ENOENT'});
  expect(FailureReport.parse({code: 'resource_exhausted', errno: 'ENOSPC'})).toEqual({code: 'resource_exhausted', errno: 'ENOSPC'});
  expect(RunEvent.safeParse({type: 'failure_report', report: {code: 'other'}}).success).toBe(true);
});

it('rejects text, unknown codes and parameters that do not fit the code', () => {
  for (const bad of [
    {code: 'agent_crashed'}, {}, {code: 'other', reason: turnText}, {code: 'adapter_failed', reason: 'x'}, {code: 'other', extra: 1},
    {code: 'other', exitCode: 1}, {code: 'agent_auth_required', errno: 'ENOENT'}, {code: 'agent_exited', errno: 'ENOENT'},
    {code: 'agent_exited', signal: turnText}, {code: 'agent_exited', signal: 'sigkill'}, {code: 'agent_exited', signal: 'SIG' + 'A'.repeat(11)},
    {code: 'agent_exited', exitCode: 1.5}, {code: 'agent_exited', exitCode: 2 ** 40}, {code: 'agent_exited', exitCode: '1'},
    {code: 'agent_start_failed', errno: 'enoent'}, {code: 'agent_start_failed', errno: `E${turnText}`}, {code: 'agent_start_failed', errno: 'E' + 'A'.repeat(16)},
  ]) expect(FailureReport.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  expect(parseFailureReport({code: 'other', reason: turnText})).toBeNull();
  expect(CompletePost.safeParse({runId: '00000000-0000-4000-8000-000000000000', fencingToken: 1, status: 'failed', failure: {code: 'other', reason: turnText}}).success).toBe(false);
});

it('accepts only real signal and error names from closed lists, and never exit code and signal together', () => {
  // Short uppercase words from a turn that look like system names (review round 2).
  for (const bad of [
    {code: 'agent_start_failed', errno: 'EMBARGOFRIDAY'}, {code: 'resource_exhausted', errno: 'EMBARGOFRIDAY'},
    {code: 'agent_exited', signal: 'SIGNOFF'}, {code: 'agent_exited', signal: 'SIGMA'},
    {code: 'resource_exhausted', errno: 'ENOENT'}, {code: 'agent_start_failed', errno: 'ENOSPC'},
    {code: 'agent_exited', exitCode: 1, signal: 'SIGKILL'},
  ]) {
    expect(FailureReport.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    expect(validFailureFacts(bad), JSON.stringify(bad)).toBe(false);
    expect(failureReason(bad)).not.toMatch(/EMBARGOFRIDAY|SIGNOFF|SIGMA/);
  }
  for (const signal of FAILURE_SIGNALS) expect(FailureReport.safeParse({code: 'agent_exited', signal}).success).toBe(true);
  for (const errno of START_ERRNOS) expect(FailureReport.safeParse({code: 'agent_start_failed', errno}).success).toBe(true);
  for (const errno of EXHAUSTED_ERRNOS) expect(FailureReport.safeParse({code: 'resource_exhausted', errno}).success).toBe(true);
});

it('words every reason itself, from the code and parameters only', () => {
  for (const code of FAILURE_CODES) {
    expect(failureReason({code}).length).toBeGreaterThan(0);
    expect(failureReason({code}).length).toBeLessThanOrEqual(160);
    expect(failureLabel(code)).not.toBe('');
  }
  expect(failureReason({code: 'agent_exited', exitCode: 1})).toBe('Agent process exited with code 1 during the turn');
  expect(failureReason({code: 'agent_exited', signal: 'SIGTERM'})).toBe('Agent process was ended by SIGTERM during the turn');
  expect(failureReason({code: 'agent_start_failed', errno: 'ENOENT'})).toBe('Agent command could not be started (ENOENT)');
  // Invalid facts never reach the text.
  expect(failureReason({code: 'agent_exited', signal: turnText})).toBe(failureReason({code: 'other'}));
  expect(failureReason({code: turnText})).toBe(failureReason({code: 'other'}));
  expect(validFailureFacts({code: 'agent_exited', exitCode: -1})).toBe(true);
  expect(failureLabel('unknown')).toBe(failureLabel('other'));
});

it('escapes Markdown', () => {
  expect(escapeMarkdown('[a](b) ![c](d) *e* _f_ `g` # h | i <j> &k;')).toBe('\\[a\\]\\(b\\) \\!\\[c\\]\\(d\\) \\*e\\* \\_f\\_ \\`g\\` \\# h \\| i \\<j\\> \\&k;');
});
