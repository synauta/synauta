// SPDX-License-Identifier: AGPL-3.0-only
// The Inbox page: one list with the rooms' own cards, and what a link to one decision opens.
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { PausedChain, StepApproval, WorkItem } from '@synauta/contracts';
import { InboxPanel } from '../src/inbox.js';
import { NeedsYou } from '../src/needs-you.js';
import { linkedWait, ownerWaits, type InboxData, type WaitLink } from '../src/waits.js';
import { noWaits } from './inbox-card.js';

const id = (n: number) => `${n}`.repeat(8) + '-1111-4111-8111-111111111111';
const step = {id: id(1), roomId: 'r1', itemId: id(2), itemTitle: 'Send the notes', itemCode: 'WEB-1', agentName: 'Maker', title: 'git push origin work/notes', detail: '', status: 'pending', createdAt: '2026-01-01T09:30:00Z',
  expiresAt: '2099-01-01T09:35:00Z', programExpiresAt: '2099-01-01T09:35:00Z', allow: [], options: [{optionId: 'yes', name: 'Allow once', kind: 'allow_once'}, {optionId: 'no', name: 'Deny', kind: 'reject_once'}]} as unknown as StepApproval;
const limit: PausedChain = {id: id(3), pauseId: id(8), roomId: 'r2', reason: 'followup_limit', explanation: 'The agents asked each other for 4 replies, the limit of this room.', followups: 4, invocations: 5, pausedAt: '2026-01-01T09:00:00Z'};
const missed = {id: id(4), roomId: 'r1', title: 'Print the flyer', code: 'WEB-2', playbook: 'make_and_review', state: 'waiting_for_you', pending: {kind: 'blocked', detail: 'A step was not answered'}, planId: null, missedSteps: [{id: id(5), title: 'lp flyer.pdf'}],
  decision: {decisionId: id(6), question: 'Do you want to be asked again?', recommendation: null, byDefault: null, options: [{action: 'answer', label: 'Ask me again', leadsTo: 'The agent asks again'}]},
  updatedAt: '2026-01-01T10:00:00Z', reviewerIds: [], acceptance: [], criteria: [], outputs: [], limits: {turns: 4, seconds: 300}, used: {turns: 1, seconds: 30}} as unknown as WorkItem;
const data: InboxData = {...noWaits, steps: [step], limits: [limit]};
const links = {openItem: () => {}, openPlan: () => {}, openRoom: () => {}};
const page = (all: InboxData, link: WaitLink | null = null) => render(h(InboxPanel, {data: {...all, reloadSteps: () => {}, error: false, loaded: true}, rooms: new Map([['r1', 'Notes'], ['r2', 'Print shop']]), link, close: () => {}, links}));

it('lists every wait once, oldest first, with its room and the count', () => {
  const html = page(data);
  expect(html).toMatch(/inbox-count">2</);
  expect([...html.matchAll(/data-key="([^"]+)"/g)].map(m => m[1])).toEqual(ownerWaits(data).map(w => w.key));
  expect(html.indexOf('Print shop')).toBeLessThan(html.indexOf('Notes'));
  expect(html.match(/aria-expanded="true"/g)).toHaveLength(1);
  expect(page(noWaits)).toContain('Nothing waits for you.');
});

it('gives a stopped conversation each way on once, with what it leads to', () => {
  const html = page(data);
  for (const text of [limit.explanation, 'Continue with new allowance', 'Stop conversation', 'The waiting replies are dropped.']) expect(html.split(text)).toHaveLength(2);
});

it('shows the same card in the room as in the Inbox', () => {
  const only = {...noWaits, steps: [step]};
  const card = (html: string) => /class="wait-body".*?(?=<\/li>)/s.exec(html)?.[0].replace(/<button[^>]*>Open room<\/button>/, '').replace(/_R_\w*_/g, '');
  const room = render(h(NeedsYou, {waits: ownerWaits(only, 'r1'), plans: [], reloadSteps: () => {}, links}));
  expect(room).toContain('git push origin work/notes');
  expect(card(page(only))).toBe(card(room));
});

it('finds the decision a link names, also after its step was not answered', () => {
  const waits = ownerWaits({...data, items: [missed]});
  expect(linkedWait(waits, {kind: 'step', id: step.id})?.key).toBe(`item/${step.itemId}`);
  expect(linkedWait(waits, {kind: 'step', id: id(5)})?.key).toBe(`item/${missed.id}`);
  expect(linkedWait(waits, {kind: 'approval', id: id(5)})).toBeUndefined();
});

it('says that a linked step has ended and offers no button for it', () => {
  const html = page({...noWaits, limits: [limit]}, {kind: 'step', id: id(7)});
  expect(html).toContain('has ended and can no longer be answered');
  expect(html).not.toContain('Allow once');
});

it('shows an uncertain run once with a disabled release and an editable reason in the briefing language', () => {
  const executionHold = {id: id(7), runId: id(8), computer: 'Garden laptop', resource: 'agent' as const, language: 'zh-CN'};
  const queued: WorkItem = {...missed, state: 'queued', pending: null, decision: null, executionHold};
  const html = page({...noWaits, items: [queued, {...queued, id: id(9)}]});
  expect(html).toContain('代理仍被占用 · Garden laptop');
  expect(html).toContain(executionHold.runId);
  expect(html).toContain('type="checkbox"');
  expect(html).toMatch(/<button[^>]*disabled[^>]*>确认解除<\/button>/);
  expect(html).toContain('修改');
  expect(html.match(/data-key="hold\//g)).toHaveLength(1);
});
