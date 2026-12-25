// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.2: the server keeps only codes and validated parameters, and words every reason itself.
import { expect, it } from 'vitest';
import { briefingMarkdown, systemBriefing } from '../../src/briefing.js';
import { endSentence, failureSentence, plainFailureSentence, storedFailureReport } from '../../src/failure-reports.js';

const at = new Date('2026-12-19T00:00:00Z');
const turnText = 'Summarize the secret plan for project Falcon';

it('reads only valid stored reports and words their reason', () => {
  expect(storedFailureReport({failure_report: {code: 'agent_exited', exitCode: 1}, failure_reported_at: at}))
    .toEqual({code: 'agent_exited', reason: 'Agent process exited with code 1 during the turn', reportedAt: at.toISOString()});
  expect(storedFailureReport({failure_report: {code: 'agent_start_failed', errno: 'ENOENT'}, failure_reported_at: at})!.reason).toBe('Agent command could not be started (ENOENT)');
  // Stored text from anywhere is never shown: a row with a reason is not a valid report.
  expect(storedFailureReport({failure_report: {code: 'other', reason: turnText}, failure_reported_at: at})).toBeNull();
  expect(storedFailureReport({failure_report: {code: 'made_up'}, failure_reported_at: at})).toBeNull();
  expect(storedFailureReport({failure_report: {code: 'agent_exited', signal: turnText}, failure_reported_at: at})).toBeNull();
  expect(storedFailureReport({failure_report: null, failure_reported_at: null})).toBeNull();
});

it('escapes room sentences and keeps briefing sentences free of Markdown', () => {
  const report = {code: 'agent_auth_required', reason: 'Agent reports that it needs a sign-in on its computer'};
  expect(failureSentence(report)).toBe('Last report from the connector: Agent needs a sign\\-in on its computer (agent\\_auth\\_required): Agent reports that it needs a sign\\-in on its computer');
  expect(plainFailureSentence(report)).toBe('Last report from the connector: Agent needs a sign-in on its computer (agent_auth_required): Agent reports that it needs a sign-in on its computer');
  expect(plainFailureSentence({code: 'unknown_code', reason: 'x'})).toContain('(other)');
  expect(failureSentence(null)).toBe('The connector did not report a reason before it stopped.');
  expect(failureSentence(null, 'zh')).toBe('连接器在停止前没有报告原因。');
});

it('adds the report, or the fallback for connector failures, to a failed turn\'s briefing', () => {
  const report = {code: 'agent_auth_required', reason: 'Agent reports that it needs a sign-in on its computer'};
  const en = systemBriefing({reason: 'turn_failed', code: 'lease_expired', role: 'maker', report}, 'Item', 'en');
  expect(en.problems).toContain('Last report from the connector: Agent needs a sign-in on its computer (agent_auth_required): Agent reports that it needs a sign-in on its computer');
  expect(systemBriefing({reason: 'turn_failed', code: 'lease_expired', role: 'maker', report}, 'Item', 'zh-CN').problems).toContain('连接器最后报告：');
  expect(systemBriefing({reason: 'turn_failed', code: 'lease_expired', role: 'maker', report: null}, 'Item', 'en').problems).toContain('The connector did not report a reason before it stopped.');
  expect(systemBriefing({reason: 'turn_failed', code: 'no_result', role: 'maker', report: null}, 'Item', 'en').problems).not.toContain('connector');
  expect(systemBriefing({reason: 'turn_failed', code: 'lease_expired', role: 'maker'}, 'Item', 'en').problems).toBe('Nothing from this turn was reviewed. Technical reason: lease_expired.');
  expect(briefingMarkdown(en)).not.toContain(turnText);
});

it('adds the fallback only where the connector caused the end', () => {
  expect(endSentence('lease_expired', null)).toBe(' The connector did not report a reason before it stopped.');
  expect(endSentence('adapter_failed', null)).toBe(' The connector did not report a reason before it stopped.');
  expect(endSentence('run_timeout', null)).toBe('');
  expect(endSentence('owner_stopped', null)).toBe('');
  expect(endSentence('run_timeout', {code: 'agent_exited', reason: 'Agent process exited with code 1 during the turn'})).toContain('Last report from the connector');
});

it('puts what to try at a milestone into its sentence with one full stop', () => {
  const stop = (tryout: string) => ({reason: 'plan_milestone' as const, item: 'Invitation', tryout, next: []});
  for (const tryout of ['Read the invitation', 'Read the invitation.', 'Read the invitation. ']) expect(systemBriefing(stop(tryout), 'Plan', 'en').decision).toBe('Try this: Read the invitation. Then continue the plan, or ask for changes with a note.');
  expect(systemBriefing(stop('阅读邀请函。'), 'Plan', 'zh').decision).toContain('请试用：阅读邀请函。然后');
});
