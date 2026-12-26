// SPDX-License-Identifier: AGPL-3.0-only
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { Advice, StepApproval } from '@synauta/contracts';
import { AdvisorControls, Discussion } from '../src/advisor.js';
import { StepApprovalCard } from '../src/step-approvals.js';

const names = new Map([['p', 'Planner'], ['r', 'Reviewer']]);
const at = '2026-12-01T12:00:00Z';
const thread: Advice['conversations'][number] = {
  decisionId: 'wait', question: 'Choose a venue', override: 'r', pending: false, closed: false,
  events: [
    {at, type: 'owner', participantId: 'p', text: 'Which hall?'},
    {at, type: 'advisor', participantId: 'p', text: 'I recommend Hall A.'},
    {at, type: 'selection', participantId: 'r', text: 'Card override'},
    {at, type: 'failure', participantId: 'r', text: 'Agent disconnected'},
  ],
};
const view: Advice = {decisionId: 'wait', roomDefault: 'p', selected: 'r', reason: null,
  candidates: [{participantId: 'p', reason: null}, {participantId: 'r', reason: null}], conversations: [thread]};
const controls = (data: Advice, active: Advice['conversations'][number] | undefined = data.conversations[0]) => renderToStaticMarkup(createElement(AdvisorControls, {
  view: data, names, active, target: {kind: 'item', id: 'work'}, request: async () => true, saving: false,
}));

it('keeps a card override selected and asks for text before sending', () => {
  const html = controls(view);
  expect(html).toContain('<option value="r" selected="">Reviewer');
  expect(html).toContain('Question for Reviewer');
  expect(html).toContain('Write a question');
  expect(html).toContain('Use room default');
  expect(controls(view, {...thread, pending: true})).toMatch(/disabled=""[^>]*>Send question/);
});

it('opens a standalone decision with a named advisor and a question field even without a room default', () => {
  const standalone = {...view, roomDefault: null, conversations: []};
  const html = controls(standalone);
  expect(html).not.toContain('Use room default');
  expect(html).toMatch(/Question for Reviewer.*textarea.*Send question/);
  const unavailable = controls({...standalone, selected: null, reason: 'Agent offline',
    candidates: [{participantId: 'p', reason: null}, {participantId: 'r', reason: 'Agent offline'}]});
  expect(unavailable).toMatch(/Choose an available agent.*Advisor question.*textarea.*Send question/);
});

it('explains offline and unavailable candidates and leaves out the advisor submit button', () => {
  const html = controls({...view, selected: null, reason: 'Agent offline',
    candidates: [{participantId: 'r', reason: 'Agent offline'}, {participantId: 'p', reason: 'Agent disabled'}]});
  expect(html).toContain('No eligible advisor');
  expect(html).toContain('Agent offline');
  expect(html).toContain('Agent disabled');
  expect(html).not.toContain('Send question');
});

it('keeps prior advice, failures and the owner decision in order after switching', () => {
  const html = renderToStaticMarkup(createElement(Discussion, {names, thread: {...thread, closed: true, events: [
    ...thread.events, {type: 'decision', ownerDecision: true, at, participantId: null, text: 'answer: Hall B'},
  ]}}));
  expect(html).toMatch(/Your question.*Which hall.*Advisor · Planner.*Hall A.*Reviewer.*Agent disconnected.*Your decision.*answer: Hall B/);
  expect(html).not.toContain('Your decision · Reviewer');
  const automatic = renderToStaticMarkup(createElement(Discussion, {names, thread: {...thread, closed: true, events: [
    {type: 'decision', ownerDecision: false, at, participantId: null, text: 'automatic resume'},
  ]}}));
  expect(automatic).toMatch(/Outcome.*automatic resume/);
  expect(automatic).not.toContain('Your decision');
});

it('keeps all step options on the same card with the advisor closed', () => {
  const item = {roomId: 'room', id: 'step', agentName: 'Maker', title: 'Write report', status: 'pending', expiresAt: new Date(Date.now()+60000).toISOString(),
    options: ['Allow once', 'Decline', 'Always allow'].map(name => ({optionId: name, name, kind: 'allow_once'}))} as StepApproval;
  const html = renderToStaticMarkup(createElement(StepApprovalCard, {item, done: () => {}}));
  expect(html).toMatch(/Ask advisor.*Allow once.*Decline.*More actions.*Always allow/);
  expect(html).not.toContain('disabled');
});
