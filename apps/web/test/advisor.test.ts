// SPDX-License-Identifier: AGPL-3.0-only
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { Advice, StepApproval } from '@synauta/contracts';
import { AdvisorControls, Discussion, controlsKey } from '../src/advisor.js';
import { StepApprovalCard } from '../src/step-approvals.js';
import { permissionText, type PermissionText } from '../src/permission-text.js';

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
type Words = PermissionText['frame']['advisor'];
const controls = (data: Advice, active: Advice['conversations'][number] | undefined = data.conversations[0], words?: Words) => renderToStaticMarkup(createElement(AdvisorControls, {
  view: data, names, active, target: {kind: 'item', id: 'work'}, request: async () => true, saving: false, ...words ? {words} : {},
}));

it('keeps a card override selected and asks for text before sending', () => {
  const html = controls(view);
  expect(html).toContain('<option value="r" selected="">Reviewer');
  expect(html).toContain('Question for Reviewer');
  // The last question failed: it stays in the box with Ask again (B7 change 9).
  expect(html).toMatch(/Which hall\?<\/textarea>.*Ask again/);
  expect(controls({...view, conversations: []}, undefined)).toContain('Write a question');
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
  const item = {roomId: 'room', id: 'step', agentName: 'Maker', title: 'Write report', detail: '', status: 'pending', expiresAt: new Date(Date.now()+60000).toISOString(),
    allow: [], options: [['Allow once', 'allow_once'], ['Decline', 'reject_once'], ['Always decline', 'reject_always']].map(([name, kind]) => ({optionId: name, name, kind}))} as unknown as StepApproval;
  const html = renderToStaticMarkup(createElement(StepApprovalCard, {item, done: () => {}}));
  expect(html).toMatch(/Allow once.*Refuse.*Refuse always.*Ask an advisor/);
  expect(html).not.toContain('disabled');
});

// B7 change 9: both kinds of help on the shared card, in the room and the Inbox, on a phone and a desktop.
const explain = (data: Advice, active: Advice['conversations'][number] | undefined = undefined, words?: Words) => renderToStaticMarkup(createElement(AdvisorControls, {
  view: data, names, active, target: {kind: 'item', id: 'work'}, request: async () => true, saving: false, explain: true, ...words ? {words} : {},
}));

it('Ask this agent asks only the agent whose work it is and says that the card keeps waiting', () => {
  const html = explain({...view, source: 'p', sourceReason: null, conversations: []});
  expect(html).toMatch(/Ask Planner what it means.*not independent advice.*not an answer to the card.*keeps waiting.*no work starts/);
  expect(html).toMatch(/Question for Planner.*textarea.*Send question/);
  expect(html).not.toContain('<select');
  const offline = explain({...view, source: 'p', sourceReason: 'Agent offline', conversations: []});
  expect(offline).toContain('Planner · Agent offline');
  expect(offline).not.toContain('Send question');
  const reply = renderToStaticMarkup(createElement(Discussion, {names, thread: {...thread, events: [
    {at, type: 'owner', participantId: 'p', text: 'What is A?', mode: 'explain'},
    {at, type: 'explanation', participantId: 'p', text: 'The northern city.'},
  ]}}));
  expect(reply).toMatch(/Your question to Planner · explanation only.*From the agent whose work this is · Planner · not independent advice.*northern city/);
});

it('names a busy advisor at once with a free alternative, and says when everyone is busy', () => {
  const busy = {...view, conversations: [], selected: 'r', free: 'p',
    candidates: [{participantId: 'p', reason: null, busy: null}, {participantId: 'r', reason: null, busy: 'Busy with work; the question waits until it is free'}]};
  expect(controls(busy, undefined)).toMatch(/Reviewer is busy: Busy with work.*Planner is free now.*Ask Planner instead/);
  expect(controls(busy, undefined)).toContain('Reviewer — busy');
  const all = controls({...busy, free: null, candidates: busy.candidates.map(a => ({...a, busy: 'Busy'}))}, undefined);
  expect(all).toContain('No other agent is free now, so your question waits for it.');
});

it('offers withdrawal and transfer of a waiting question, and keeps it in the box with Ask again after a failure', () => {
  const waiting = {...thread, pending: true, participantId: 'r', started: false, events: [{at, type: 'owner' as const, participantId: 'r', text: 'Which hall?'}]};
  const html = controls({...view, conversations: [waiting]}, waiting);
  expect(html).toMatch(/Withdraw question.*Give it to Planner/);
  expect(renderToStaticMarkup(createElement(Discussion, {names, thread: waiting}))).toContain('Reviewer has not started yet. The card keeps waiting for you');
  expect(renderToStaticMarkup(createElement(Discussion, {names, thread: {...waiting, started: true}}))).toContain('Reviewer is answering.');
  const failed = {...waiting, pending: false, participantId: null, events: [...waiting.events,
    {at, type: 'failure' as const, participantId: 'r', text: 'Timed out: the agent never started, because it stayed busy for 5 minutes. Ask again or ask another agent.'}]};
  const retry = controls({...view, conversations: [failed]}, failed);
  expect(retry).toMatch(/<textarea[^>]*>Which hall\?<\/textarea>.*Ask again/);
  expect(retry).not.toContain('Withdraw question');
  expect(renderToStaticMarkup(createElement(Discussion, {names, thread: failed}))).toContain('never started');
});

it('shows both kinds of help on the shared card while a decision waits', async () => {
  const {CardHelp} = await import('../src/owner-card.js');
  const html = renderToStaticMarkup(createElement(CardHelp, {kind: 'item', id: 'work', roomId: 'room', pending: true}));
  expect(html).toMatch(/Ask this agent.*Ask an advisor.*Advisor history/);
  expect(renderToStaticMarkup(createElement(CardHelp, {kind: 'item', id: 'work', roomId: 'room', pending: false}))).not.toMatch(/Ask this agent|Ask an advisor/);
});

it('puts the question back with Ask again when a failure arrives while the panel stays open', () => {
  const asked = {at, type: 'owner' as const, participantId: 'r', text: 'Which hall?'};
  const pending = {...thread, pending: true, participantId: 'r', started: true, events: [asked]};
  const failed = {...pending, pending: false, participantId: null, events: [asked,
    {at, type: 'failure' as const, participantId: 'r', text: 'Timed out: the agent started but did not finish within 5 minutes. Ask again or ask another agent.'}]};
  // The panel gives the controls this key: a new failure starts them afresh, so the text is restored without reopening.
  expect(controlsKey({...view, conversations: [pending]}, pending)).not.toBe(controlsKey({...view, conversations: [failed]}, failed));
  expect(controlsKey({...view, conversations: [pending]}, pending)).toBe(controlsKey({...view, conversations: [pending]}, {...pending, started: false}));
  expect(controls({...view, conversations: [pending]}, pending)).toMatch(/<textarea[^>]*disabled=""[^>]*><\/textarea>/);
  expect(controls({...view, conversations: [failed]}, failed)).toMatch(/Which hall\?<\/textarea>.*Ask again/);
});

it('warns at once on Ask this agent when the agent that asked is busy, and names a free advisor', () => {
  const html = explain({...view, source: 'p', sourceReason: null, sourceBusy: 'Busy with work; the question waits until it is free', free: 'r', conversations: []});
  expect(html).toMatch(/Planner is busy now: Busy with work.*waits until it is free.*Reviewer is free under Ask an advisor/);
});

it('puts the risk of a push or an install and the help below the buttons in Chinese in a Chinese room', () => {
  const zh = permissionText('zh-CN');
  for (const kind of ['push', 'install'] as const) expect(renderToStaticMarkup(createElement(StepApprovalCard, {item: {roomId: 'room', id: 'step', agentName: 'Maker', title: 'Step', detail: '', status: 'pending',
    expiresAt: new Date(Date.now()+60000).toISOString(), allow: [], options: [], language: 'zh-CN', facts: {kind, target: null, reversible: null, agentReason: null}} as unknown as StepApproval, done: () => {}}))).toContain(zh.card.risks[kind]);
  // The server's own messages: the requester may not advise on its own proposal, a busy and an offline agent, and the history it writes.
  const busy = {...view, source: 'p', sourceReason: null, sourceBusy: 'Busy with another question', candidates: [{participantId: 'p', reason: 'An agent cannot advise on its own proposal'},
    {participantId: 'r', reason: null, busy: 'Busy with work; the question waits until it is free'}, {participantId: 'q', reason: 'Agent offline'}]};
  const events = [thread.events[0]!, thread.events[1]!, {at, type: 'selection' as const, participantId: 'r', text: 'Card override'}, {at, type: 'failure' as const, participantId: 'r', text: 'Advisor disconnected'},
    {at, type: 'explanation' as const, participantId: 'p', text: ''}, {at, type: 'withdrawn' as const, participantId: null, text: 'Question withdrawn'}];
  const help = [controls(busy, undefined, zh.frame.advisor), explain(busy, undefined, zh.frame.advisor), controls({...busy, reason: 'Choose an advisor'}, undefined, zh.frame.advisor),
    explain({...busy, sourceReason: 'No agent asked here'}, undefined, zh.frame.advisor), renderToStaticMarkup(createElement(Discussion, {names, thread: {...thread, pending: true, events}, words: zh.frame.advisor}))].join('');
  expect(help).toContain('代理不能评议自己的提议');
  const left = help.replace(/<[^>]*>/g, ' ').replace(/&[a-z#0-9]+;/g, ' ').replace(/Planner|Reviewer|Which hall\?|I recommend Hall A\.|Choose a venue/g, ' ');
  expect(left.match(/[A-Za-z]{2,}/g)).toBeNull();
});
