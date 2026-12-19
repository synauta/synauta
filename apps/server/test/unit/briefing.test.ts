// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { agentBriefing, briefingMarkdown, briefingMessage, failureKind, reviewsBriefing, systemBriefing, type SystemStop } from '../../src/briefing.js';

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

it('says in the room when a system briefing falls back to English', () => {
  const b = systemBriefing({reason: 'limit', limit: 'turns', value: '12'}, 'Fête', 'fr');
  const message = briefingMessage('item', 'Fête', b);
  expect(message.split('\n\n')[0]).toBe('Work item "Fête" needs you. (built by Synauta from what is known; Synauta has no built-in text in fr, so it is in English)');
  expect(message).toContain('**What was done**: ');
});

it('keeps every reviewer\'s risk when reviewers disagree, also for a reviewer on an older connector', () => {
  const permit = {done: 'The route is safe.', problems: 'The park permit is missing.', decision: 'Send it back.', next: 'The organiser applies for the permit.'};
  const venue = {done: 'The venue is fine.', problems: 'None.', decision: 'Accept.', next: 'Invitations go out.'};
  const both = reviewsBriefing([{handle: 'first', verdict: 'changes_requested', briefing: permit}, {handle: 'second', verdict: 'approve', briefing: venue}], 'Clean-up day', 'en');
  expect(both.problems.split('\n')[0]).toBe('The reviewers disagree: @first requested changes, @second approved.');
  expect(both.problems).toContain('@first requested changes: The park permit is missing.');
  expect(both.decision.startsWith('Read every reviewer\'s view before you decide.')).toBe(true);
  expect(both).toMatchObject({source: 'agent', reason: 'reviews'});
  const legacy = reviewsBriefing([{handle: 'first', verdict: 'changes_requested', briefing: permit}, {handle: 'second', verdict: 'approve', briefing: null}], 'Clean-up day', 'zh-CN');
  expect(legacy.problems).toContain('评审者意见不一致：@first 要求修改，@second 通过。');
  expect(legacy.problems).toContain('The park permit is missing.');
  expect(legacy.done).toContain('@second 通过：它的连接器版本较旧');
  expect(legacy.source).toBe('system');
  const agree = reviewsBriefing([{handle: 'a', verdict: 'approve', briefing: venue}, {handle: 'b', verdict: 'approve', briefing: venue}], 'T', 'en');
  expect(agree.problems).not.toContain('disagree');
});

it('keeps each reviewer\'s next steps after the explanation of the owner\'s choices', () => {
  const b = reviewsBriefing([
    {handle: 'first', verdict: 'changes_requested', briefing: {done: 'd1', problems: 'p1', decision: 'c1', next: 'Wait for the permit approval.'}},
    {handle: 'second', verdict: 'approve', briefing: {done: 'd2', problems: 'p2', decision: 'c2', next: 'Start recruiting now.'}},
  ], 'T', 'en');
  expect(b.next.split('\n')).toEqual([
    'If you accept, the work item is complete. If you send it back, the reviewers check it again with your note.',
    '@first requested changes: Wait for the permit approval.',
    '@second approved: Start recruiting now.',
  ]);
});

it('marks a combined review in English when Synauta wrote all of it in a language it has no text for', () => {
  const legacy = reviewsBriefing([{handle: 'a', verdict: 'approve', briefing: null}, {handle: 'b', verdict: 'changes_requested', briefing: null}], 'Fête', 'fr');
  expect(legacy).toMatchObject({language: 'fr', fallback: true, source: 'system'});
  expect(briefingMessage('item', 'Fête', legacy).split('\n\n')[0]).toBe('Work item "Fête" needs you. (built by Synauta from what is known; Synauta has no built-in text in fr, so it is in English)');
  // Reviewers' French text stays marked French; the message says which parts are Synauta's English.
  const mixed = reviewsBriefing([{handle: 'a', verdict: 'approve', briefing: {done: 'Le parc est réservé.', problems: 'Aucun.', decision: 'Accepter.', next: 'Les invitations partent.'}}, {handle: 'b', verdict: 'approve', briefing: null}], 'Fête', 'fr');
  expect(mixed).toMatchObject({language: 'fr', fallback: false, source: 'system'});
  expect(briefingMessage('item', 'Fête', mixed).split('\n\n')[0]).toContain('so its own parts are in English');
});
