// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { WorkItem, WorkPlan } from '@synauta/contracts';
import { BriefingCard, BriefingLanguageField, briefingSource, type BriefingValue } from '../src/briefing.js';
import { PlanInboxItem, WorkInboxItem } from '../src/work.js';

const now = new Date().toISOString();
const agent: BriefingValue = {done: '志愿者已招满。', problems: '雨天方案未确认。', decision: '批准，或附上意见退回。', next: '批准后发提醒。', source: 'agent', participantId: 'p1', language: 'zh-CN', fallback: false, reason: null, createdAt: now};
const system: BriefingValue = {done: 'You paused the plan.', problems: 'None.', decision: 'Resume or stop.', next: 'The next item starts.', source: 'system', participantId: null, language: 'de', fallback: true, reason: 'plan_paused', createdAt: now};
const item = {id: 'w1', roomId: 'r1', title: 'Clean-up day', state: 'ready_for_you',
  decision: {question: 'Review the work', options: [{action: 'accept', label: 'Accept work item', leadsTo: 'Finish'}, {action: 'stop', label: 'Stop work item', leadsTo: 'Stop'}]},
  pending: {kind: 'ready', detail: 'The reviewer approved. Accept, send back with a note, or stop.'}, briefing: agent, updatedAt: now,
  outputs: [], criteria: [], acceptance: [], reviewerIds: [], limits: {rounds: 4, turns: 12, seconds: 10800, turnSeconds: 7200}, used: {turns: 1, seconds: 60}} as unknown as WorkItem;

it('shows the four parts in order, with headings in the briefing language and who wrote it', () => {
  const html = renderToStaticMarkup(createElement(BriefingCard, {briefing: agent, name: () => 'Organiser'}));
  const order = ['Briefing from Organiser', '做了什么', '志愿者已招满。', '问题和未检查的内容', '你需要决定什么', '接下来会怎样'].map(text => html.indexOf(text));
  expect(order.every(i => i >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  expect(html).toContain('lang="zh-CN"');
  expect(briefingSource(system, () => '')).toBe('Briefing built by Synauta from what is known (no built-in de text, shown in English)');
});

it('puts the briefing above the technical detail in the Inbox, for work items and paused plans', () => {
  const html = renderToStaticMarkup(createElement(WorkInboxItem, {item, openWork: () => {}}));
  expect(html.indexOf('志愿者已招满。')).toBeGreaterThan(0);
  expect(html.indexOf('志愿者已招满。')).toBeLessThan(html.indexOf('Technical detail'));
  expect(html.indexOf('Technical detail')).toBeLessThan(html.indexOf('The reviewer approved.'));
  // All four parts, in order, above the technical detail.
  const parts = ['志愿者已招满。', '雨天方案未确认。', '批准，或附上意见退回。', '批准后发提醒。', 'Technical detail'].map(text => html.indexOf(text));
  expect(parts.every(i => i > 0)).toBe(true);
  expect([...parts].sort((a, b) => a - b)).toEqual(parts);
  const plan = {id: 'p1', roomId: 'r1', title: 'Clean-up day', state: 'paused', pending: 'Paused by the owner.', briefing: system, updatedAt: now, items: [], leadItems: [], checksNotRequired: [], decision: null} as unknown as WorkPlan;
  const planHtml = renderToStaticMarkup(createElement(PlanInboxItem, {plan}));
  const planParts = ['You paused the plan.', 'None.', 'Resume or stop.', 'The next item starts.', 'Technical detail', 'Paused by the owner.'].map(text => planHtml.indexOf(text));
  expect(planParts.every(i => i > 0)).toBe(true);
  expect([...planParts].sort((a, b) => a - b)).toEqual(planParts);
  // An English fallback briefing is marked as English, not as the room's language.
  expect(planHtml).toContain('lang="en"');
  expect(planHtml).not.toContain('lang="de"');
  // Without a briefing (an item from before briefings), the detail is shown as before.
  const old = renderToStaticMarkup(createElement(WorkInboxItem, {item: {...item, briefing: null}, openWork: () => {}}));
  expect(old).toContain('The reviewer approved.');
  expect(old).not.toContain('Technical detail');
});

it('offers common briefing languages and any other language tag in room settings', () => {
  const html = renderToStaticMarkup(createElement(BriefingLanguageField, {value: 'zh-CN', onChange: () => {}}));
  expect(html).toContain('Briefing language');
  expect(html).toContain('<option value="zh-CN" selected="">');
  expect(html).toContain("keep the project&#x27;s language");
  const other = renderToStaticMarkup(createElement(BriefingLanguageField, {value: 'sv', onChange: () => {}}));
  expect(other).toContain('Language tag');
  expect(other).toContain('value="sv"');
});

it('marks a combined review written by Synauta in English as English, and keeps reviewers\' text in its language', () => {
  const reviews: BriefingValue = {...system, reason: 'reviews', language: 'fr', fallback: true};
  const html = renderToStaticMarkup(createElement(BriefingCard, {briefing: reviews}));
  expect(html).toContain('<section class="briefing system" aria-label="Briefing" lang="en">');
  expect(html).toContain('Briefing built by Synauta from what is known (no built-in fr text, shown in English)');
  const mixed = renderToStaticMarkup(createElement(BriefingCard, {briefing: {...reviews, fallback: false}}));
  expect(mixed).toContain('lang="fr"');
  expect(mixed).toContain("Synauta&#x27;s own parts are in English");
});

it('lets the owner decide a work item in the Inbox, without opening it', () => {
  const html = renderToStaticMarkup(createElement(WorkInboxItem, {item, room: 'Synauta 0.4.2', openWork: () => {}}));
  expect(html).toContain('Synauta 0.4.2');
  expect(html).toContain('>Accept work item<');
  expect(html).toContain('>Stop work item<');
});
