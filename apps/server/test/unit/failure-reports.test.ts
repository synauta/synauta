// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.2: how the server words a connector's failure report in room messages and briefings.
import { expect, it } from 'vitest';
import { briefingMarkdown, systemBriefing } from '../../src/briefing.js';
import { endSentence, failureSentence, plainFailureSentence, storedFailureReport } from '../../src/failure-reports.js';

const hostile = {code: 'adapter_failed', reason: '[click](javascript:alert(1)) ![x](https://example.com/a.png) *bold* # heading `code`'};

it('escapes every Markdown character of a reason in room messages', () => {
  const text = failureSentence(hostile);
  expect(text).toContain('Last report from the connector: Agent adapter failed (adapter\\_failed): ');
  expect(text).not.toContain('[click](');
  expect(text).not.toContain('![');
  expect(text).not.toMatch(/(?<!\\)[*`#]/);
  expect(failureSentence(null)).toBe('The connector did not report a reason before it stopped.');
  expect(failureSentence(null, 'zh')).toBe('连接器在停止前没有报告原因。');
});

it('removes Markdown characters for briefings, which are shown as text and as Markdown', () => {
  const text = plainFailureSentence(hostile);
  expect(text.split('(adapter_failed): ')[1]).not.toMatch(/[[\]()!*`#\\]/);
  expect(text).toContain('click javascript:alert 1');
  expect(plainFailureSentence({code: 'unknown_code', reason: 'x'})).toContain('(other)');
});

it('reads only valid stored reports and sanitizes them again', () => {
  const at = new Date('2026-12-19T00:00:00Z');
  expect(storedFailureReport({failure_report: {code: 'agent_exited', reason: 'Agent process exited with code 1 during the turn'}, failure_reported_at: at}))
    .toEqual({code: 'agent_exited', reason: 'Agent process exited with code 1 during the turn', reportedAt: at.toISOString()});
  expect(storedFailureReport({failure_report: {code: 'made_up', reason: 'x'}, failure_reported_at: at})).toBeNull();
  expect(storedFailureReport({failure_report: {code: 'other', reason: '<>'}, failure_reported_at: at})).toBeNull();
  expect(storedFailureReport({failure_report: null, failure_reported_at: null})).toBeNull();
  expect(storedFailureReport({failure_report: {code: 'other', reason: 'password=hunter2'}, failure_reported_at: at})!.reason).toBe('password=[redacted]');
});

it('adds the report, or the fallback for connector failures, to a failed turn\'s briefing', () => {
  const report = {code: 'agent_auth_required', reason: 'Agent reports that it needs a sign-in on its computer'};
  const en = systemBriefing({reason: 'turn_failed', code: 'lease_expired', role: 'maker', report}, 'Item', 'en');
  expect(en.problems).toContain('Last report from the connector: Agent needs a sign-in on its computer (agent_auth_required): Agent reports that it needs a sign-in on its computer');
  const zh = systemBriefing({reason: 'turn_failed', code: 'lease_expired', role: 'maker', report}, 'Item', 'zh-CN');
  expect(zh.problems).toContain('连接器最后报告：');
  expect(systemBriefing({reason: 'turn_failed', code: 'lease_expired', role: 'maker', report: null}, 'Item', 'en').problems).toContain('The connector did not report a reason before it stopped.');
  // Not a connector failure and nothing reported: no sentence about the connector.
  expect(systemBriefing({reason: 'turn_failed', code: 'no_result', role: 'maker', report: null}, 'Item', 'en').problems).not.toContain('connector');
  // Unknown (not looked up): unchanged.
  expect(systemBriefing({reason: 'turn_failed', code: 'lease_expired', role: 'maker'}, 'Item', 'en').problems).toBe('Nothing from this turn was reviewed. Technical reason: lease_expired.');
  const hostileBriefing = systemBriefing({reason: 'turn_failed', code: 'lease_expired', role: 'maker', report: hostile}, 'Item', 'en');
  expect(briefingMarkdown(hostileBriefing)).not.toContain('[click](');
});

it('adds the fallback only where the connector caused the end', () => {
  expect(endSentence('lease_expired', null)).toBe(' The connector did not report a reason before it stopped.');
  expect(endSentence('adapter_failed', null)).toBe(' The connector did not report a reason before it stopped.');
  expect(endSentence('run_timeout', null)).toBe('');
  expect(endSentence('owner_stopped', null)).toBe('');
  expect(endSentence('run_timeout', {code: 'agent_exited', reason: 'Agent process exited with code 1 during the turn'})).toContain('Last report from the connector');
});
