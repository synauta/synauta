// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { itemCard, planCard, type PlanFacts, type ItemFacts } from '../../src/decision-card.js';

// Independent inventory from the work audit. Order also determines the two visible choices.
const itemActions = {
  approve_plan: 'accept send_back stop', ready: 'accept send_back stop',
  question: 'answer accept stop', blocked: 'answer accept stop', turn_failed: 'answer accept stop',
  limit: 'extend accept stop', repeated_finding: 'answer accept stop',
  review_proposal: 'accept send_back stop', confirm_goal: 'start_all send_back stop', approve_split: 'accept send_back stop',
  checks_blocking: 'send_back accept stop', finish_unassigned: 'answer stop',
  finish_no_source: 'send_back stop', finish_conflict: 'answer send_back stop',
  sign_in: 'signed_in decline_sign_in stop', permission: 'ask_again refuse_step stop', approval_pending: '', with_lead: '',
};
const facts = (kind: keyof typeof itemActions): ItemFacts => ({
  title: 'Report', state: 'waiting_for_you', playbook: 'make_and_review', submitted: true, finishing: false,
  pending: {kind, detail: 'Review this'}, finishInstruction: null, unmet: 0, planner: true,
  signIn: {tool: 'Example', computer: null, flow: 'browser', expired: false},
});
for (const kind of Object.keys(itemActions) as (keyof typeof itemActions)[]) {
  it('preserves the audited actions for ' + kind, () => {
    for (const language of ['en', 'zh-CN']) {
      const card = itemCard(facts(kind), language);
      expect((card?.options ?? []).map(o => o.action).join(' ')).toBe(itemActions[kind]);
    }
  });
}
it('requires a submission for work acceptance, including waivers, but keeps other approvals', () => {
  for (const kind of Object.keys(itemActions) as (keyof typeof itemActions)[]) {
    const card = itemCard({...facts(kind), submitted: false, blocking: 1}, 'en');
    expect(card?.options.some(o => o.action === 'accept') ?? false, kind)
      .toBe(['approve_plan', 'approve_split', 'review_proposal'].includes(kind));
  }
});

it('keeps waiver, finish recovery and expiry rules', () => {
  expect(itemCard({...facts('checks_blocking'), blocking: 2}, 'en')?.options[1]?.label).toContain('Waive 2');
  expect(itemCard({...facts('finish_conflict'), finishing: true, held: true, finishRequired: true}, 'en')?.options.map(o => o.action)).toEqual(['send_back','answer','stop']);
  const signIn = facts('sign_in');
  expect(itemCard({...signIn, signIn: {...signIn.signIn!, expired: true}}, 'en')?.options.map(o => o.action)).toEqual(['renew_sign_in','decline_sign_in','stop']);
});
it('keeps milestone, pause, allowance, acceptance and lead choices distinct', () => {
  const base = {state: 'paused', waitingFor: 'paused', planner: true, pending: null, milestone: null};
  for (const [extra, expected] of [
    [{}, 'resume stop'], [{milestone: 'Try it'}, 'resume revise stop'], [{limit: true}, 'extend stop'],
    [{state: 'done', waitingFor: 'acceptance'}, 'accept'],
    [{ask: {question: 'Which?', options: ['A','B','C'], recommendation: 'B'}}, 'answer answer answer stop'],
  ] satisfies [Partial<PlanFacts>, string][]) {
    expect(planCard({...base, ...extra}, 'en')?.options.map(o => o.action).join(' ')).toBe(expected);
  }
});

it('says first on every finish card that the work is already merged, in the room\'s language', () => {
  for (const kind of ['checks_blocking', 'finish_conflict', 'question', 'blocked', 'turn_failed', 'limit'] as const) {
    const merged = {branch: 'next', revision: 'c'.repeat(40)}, base = {...facts(kind), finishing: true};
    expect(itemCard({...base, merged}, 'en')?.notice).toBe('The work is already merged into next (cccccccccccc). Nothing has to be merged again.');
    expect(itemCard({...base, merged}, 'zh-CN')?.notice).toContain('不需要再次合并');
    expect(itemCard(base, 'en')).not.toHaveProperty('notice');
  }
});

it('does not title a merged finish as one that could not be integrated', () => {
  const base = {...facts('finish_conflict'), finishing: true, finishRequired: true}, merged = {branch: 'next', revision: 'c'.repeat(40)};
  for (const [language, title, wrong] of [['en', '"Report" is already merged. Something else stopped its finish.', /could not integrate|as reviewed/], ['zh-CN', '"Report"已经合并。收尾因为别的原因停下了。', /无法按评审通过的版本合并/]] as const) {
    expect(itemCard(base, language)?.question).toMatch(wrong);
    const card = itemCard({...base, merged}, language)!;
    expect(card.question).toBe(title);
    expect(JSON.stringify(card)).not.toMatch(wrong);
    expect(card.options.map(o => o.action)).toEqual(['answer', 'send_back', 'stop']);
  }
});

it('offers only reasons supported by the listed checks and open review', () => {
  const cancelled = {status: 'cancelled' as const, current: true, revision: null, supersedes: null};
  const failing = {...cancelled, status: 'failing' as const};
  const choices = (readings: NonNullable<ItemFacts['readings']>, extra: Partial<ItemFacts> = {}, language = 'en') =>
    itemCard({...facts('ready'), blocking: readings.length, readings, ...extra}, language)!.options;
  const texts = (option: ReturnType<typeof choices>[number]) => option.reasons?.map(r => r.text);
  const fallback = 'I accept without these checks';
  expect(texts(choices([cancelled, cancelled])[0]!)).toEqual([expect.stringContaining('cancelled'), fallback]);
  expect(texts(choices([cancelled, failing])[0]!)).toEqual([fallback]);
  expect(texts(choices([failing])[0]!)).toEqual([fallback]);
  expect(texts(choices([cancelled], {}, 'zh-CN')[1]!)).toEqual(['重新运行已取消的检查']);
  const finding = '<b>Example</b>\n' + 'x'.repeat(150);
  const all = choices([cancelled, failing], {notMet: true, finding})[1]!;
  expect(texts(all)).toEqual(['Run the cancelled checks again', 'Fix the failing checks', 'Meet the criteria that are not met']);
  expect(all.finding).toBeUndefined();
  const review = choices([{...failing, current: false}], {finding})[1]!;
  expect(texts(review)).toEqual(['Address the reviewer’s findings']);
  expect(review.finding).toHaveLength(120);
  expect(review.finding).not.toContain('\n');
});
