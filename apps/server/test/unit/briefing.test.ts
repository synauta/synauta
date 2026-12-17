// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { agentBriefing, briefingMarkdown, briefingMessage, failureKind, systemBriefing, type SystemStop } from '../../src/briefing.js';

const STOPS: SystemStop[] = [
  {reason: 'limit', limit: 'rounds', value: '4'},
  {reason: 'limit', limit: 'turns', value: '12'},
  {reason: 'limit', limit: 'time', value: '180 minutes', duringTurn: true},
  {reason: 'limit', limit: 'cost', value: '$5'},
  {reason: 'turn_failed', code: 'no_result', role: 'maker'},
  {reason: 'turn_failed', code: 'connection_lost', role: 'reviewer'},
  {reason: 'turn_failed', code: 'run_timeout', role: 'maker'},
  {reason: 'turn_failed', code: 'something_new', role: 'maker'},
  {reason: 'cannot_start', code: 'work_connector_update_required', role: 'maker'},
  {reason: 'cannot_start', code: 'work_role_unavailable', role: 'reviewer'},
  {reason: 'cannot_start', code: 'task_target_unavailable', role: 'reviewer'},
  {reason: 'approval_pending'},
  ...(['plan', 'question', 'blocked', 'approve', 'reviews_in', 'finished', 'repeated_finding'] as const).map(result => ({reason: 'legacy_connector' as const, result})),
  {reason: 'plan_item_ended', item: 'Book the hall', state: 'stopped'},
  {reason: 'plan_item_cannot_start', item: 'Print flyers', number: 2, code: 'work_role_unavailable'},
  {reason: 'plan_paused'},
];

it('builds all four parts for every system stop, in English and Simplified Chinese', () => {
  for (const stop of STOPS) for (const language of ['en', 'zh-CN']) {
    const b = systemBriefing(stop, 'Neighbourhood clean-up day', language);
    for (const part of [b.done, b.problems, b.decision, b.next]) expect(part.length).toBeGreaterThan(0);
    expect(b).toMatchObject({source: 'system', participantId: null, language, fallback: false, reason: stop.reason});
    // Chinese briefings are in Chinese, English ones are not.
    expect(/[一-鿿]/.test(b.decision)).toBe(language === 'zh-CN');
  }
});

it('falls back to English for a language without built-in text and says so', () => {
  const b = systemBriefing({reason: 'plan_paused'}, 'Plan', 'de');
  expect(b).toMatchObject({language: 'de', fallback: true});
  expect(b.done).toContain('You paused the plan');
});

it('explains a lost connector and a missing briefing in terms of what the owner can do', () => {
  expect(failureKind('connection_lost')).toBe('connector');
  expect(failureKind('lease_expired')).toBe('connector');
  expect(failureKind('chain_duration_limit')).toBe('time');
  expect(failureKind('no_result')).toBe('no_result');
  const lost = systemBriefing({reason: 'turn_failed', code: 'connection_lost', role: 'maker'}, 'Item', 'en');
  expect(lost.done).toContain('connection');
  expect(lost.decision).toContain('connector is running');
  expect(systemBriefing({reason: 'turn_failed', code: 'no_result', role: 'maker'}, 'Item', 'en').done).toContain('needs a briefing');
  expect(systemBriefing({reason: 'legacy_connector', result: 'plan'}, 'Item', 'en').problems).toContain('Update the agent\'s connector');
});

it('puts the briefing first in the room message and points to the technical detail', () => {
  const b = agentBriefing({done: '场地已订好。', problems: '餐饮还没确认。', decision: '批准预算，或要求更便宜的方案。', next: '批准后发出邀请。'}, crypto.randomUUID(), 'zh-CN');
  const message = briefingMessage('item', '社区清洁日', b);
  expect(message.split('\n\n')[0]).toBe('工作项 "社区清洁日" 需要你处理。');
  expect(message.indexOf('**做了什么**：场地已订好。')).toBeLessThan(message.indexOf('**你需要决定什么**'));
  expect(message.trim().endsWith('技术细节（结果、文件、检查）在工作项里。')).toBe(true);
  const system = briefingMessage('plan', 'Plan', systemBriefing({reason: 'plan_paused'}, 'Plan', 'en'));
  expect(system).toContain('(built by Synauta from what is known)');
  expect(briefingMarkdown(systemBriefing({reason: 'plan_paused'}, 'Plan', 'en'))).toMatch(/^\*\*What was done\*\*: /);
});
