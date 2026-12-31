// SPDX-License-Identifier: AGPL-3.0-only
// The card of a question with ready answers, in the room and the Inbox.
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { WorkItem } from '@synauta/contracts';
import { WorkItemDetail } from '../src/work.js';
import { itemCard } from './inbox-card.js';

const noop = () => {}, updatedAt = '2026-01-01T10:00:00Z';
const push = {number: 1, label: 'Push it', text: 'Push work/example and open one pull request. Do not merge.', recommended: true}, keep = {number: 2, label: 'Keep it local', text: 'Do not push. Hand in the commit.', recommended: false};
const other = {action: 'answer', label: 'Write something else', leadsTo: 'The agent continues with your own words.'}, stop = {action: 'stop', label: 'Stop work item', leadsTo: 'Keep the results.'};
const asked = (decision: object = {}, over: object = {}) => ({
  id: 'one', roomId: 'room', planId: null, title: 'Notes', playbook: 'make_and_review', stage: 'make', pending: {kind: 'question', detail: 'The branch is ready.'}, state: 'waiting_for_you', updatedAt,
  decision: {decisionId: 'wait', question: 'May I push the branch?', recommendation: null, byDefault: null, answers: [push, keep], options: [other, stop], ...decision},
  briefing: {done: 'Wrote the notes.', problems: 'None.', decision: 'Whether to push.', next: 'A reviewer reads it.', source: 'agent', participantId: 'maker', language: 'en'},
  outputs: [], acceptance: [], criteria: [], missedSteps: [], blockingChecks: [], reviewerIds: ['reviewer'], makerId: 'maker', limits: {turns: 4, seconds: 300}, used: {turns: 1, seconds: 30}, ...over,
}) as unknown as WorkItem;
/** The same card in the room and in the Inbox. */
const cards = (item: WorkItem) => [h(WorkItemDetail, {id: item.id, initial: item, back: noop, participants: []}), itemCard(item)].map(v => { const html = render(v); return html.slice(html.indexOf('class="work-gate"')); });
const count = (html: string, text: string) => html.split(text).length - 1;

it('asks one question first, folds what explains it, and shows each answer once with all of its text', () => {
  for (const html of cards(asked())) {
    expect(html).toMatch(/May I push the branch\?.*<details class="answer-details"><summary>Details<\/summary>.*Wrote the notes.*<\/details>.*Push it.*\(recommended\).*Push work\/example and open one pull request\. Do not merge\..*Edit.*Keep it local.*Do not push\. Hand in the commit\..*Write something else.*It does not allow a step.*Stop work item/s);
    for (const text of ['May I push the branch?', '>Push it<', '>Keep it local<', push.text, keep.text, '>Write something else<', '(recommended)', '>Stop work item<']) expect(count(html, text), text).toBe(1);
    // One click sends: the answers are ready, and no field is open until the owner wants one.
    expect(html).toMatch(/<button type="button" class="primary" aria-describedby="[^"]+">Push it/);
    expect(html).not.toMatch(/disabled=""[^>]*>(?:Push it|Keep it local)/);
    expect(html).not.toContain('<textarea');
    expect(count(html, 'class="primary"')).toBe(1);
  }
});

it('puts unanswered steps below the question and what the owner does first above Done and I cannot do this', () => {
  const missedSteps = [{id: 's1', title: 'git push origin work/example', detail: '', agentName: 'Maker', endedAt: updatedAt}];
  for (const html of cards(asked({}, {missedSteps}))) {
    expect(html.indexOf('May I push the branch?')).toBeLessThan(html.indexOf('git push origin work/example'));
    expect(html.indexOf('git push origin work/example')).toBeLessThan(html.indexOf('>Push it<'));
  }
  const first = {question: 'Is the example service on?', steps: ['Open https://example.com/settings.', 'Turn on the service.'], answers: [{number: 1, label: 'Done', text: 'It is on.', recommended: false}, {number: 2, label: 'I cannot do this', text: 'Continue without it.', recommended: false}]};
  for (const html of cards(asked(first))) expect(html).toMatch(/Do this first.*<ol><li>Open https:\/\/example.com\/settings\.<\/li><li>Turn on the service\.<\/li><\/ol>.*>Done<.*It is on\..*>I cannot do this<.*Continue without it\./s);
});

it('speaks the language of the briefing', () => {
  const zh = asked({question: '可以推送分支吗？', answers: [{number: 1, label: '同意', text: '同意，推送分支。', recommended: true}], options: [{...other, label: '自己写回答'}, stop]});
  zh.briefing!.language = 'zh-CN';
  for (const html of cards(zh)) expect(html).toMatch(/可以推送分支吗？.*详情.*同意.*（?\(?推荐.*发送内容.*同意，推送分支。.*修改.*自己写回答.*不会允许它的程序执行任何步骤/s);
});

it('keeps the free text field for a question without ready answers, and a permission wait to its own choices', () => {
  for (const html of cards(asked({answers: undefined, options: [{...other, label: 'Answer'}, stop]}))) { expect(html).toContain('<textarea'); expect(html).not.toContain('answer-details'); }
  const permission = asked({answers: undefined, question: 'A step needs your permission.', options: [{action: 'ask_again', label: 'Ask me again', leadsTo: 'It asks again.'}, {action: 'refuse_step', label: 'Do not allow', leadsTo: 'It works without it.'}, stop]}, {pending: {kind: 'permission', detail: ''}});
  for (const html of cards(permission)) { expect(html).toMatch(/Ask me again.*Do not allow/s); expect(html).not.toContain('ready-answers'); }
});
