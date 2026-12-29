// SPDX-License-Identifier: AGPL-3.0-only
// The order of what waits for the owner, the counts read from it, and the cards' summaries.
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { StepApproval, WorkItem } from '@synauta/contracts';
import { submitDecision } from '../src/decision-state.js';
import { inboxCount } from '../src/inbox.js';
import { NeedsYou } from '../src/needs-you.js';
import { summaryOf } from '../src/owner-card.js';
import { openedWait, ownerWaits, roomStatus, type InboxData } from '../src/waits.js';

const item = (id: string, since: string, extra: object = {}) => ({id, roomId: 'r1', title: `Item ${id}`, code: id, playbook: 'make_and_review', state: 'waiting_for_you', pending: {kind: 'question', detail: `Ask ${id}`}, planId: null,
  decision: {decisionId: `wait-${id}`, question: `Ask ${id}`, recommendation: null, byDefault: null, options: [{action: 'answer', label: 'Answer', leadsTo: 'Goes on'}]},
  updatedAt: `2026-01-01T${since}:00Z`, reviewerIds: [], acceptance: [], criteria: [], outputs: [], limits: {turns: 4, seconds: 300}, used: {turns: 1, seconds: 30}, ...extra}) as unknown as WorkItem;
const step = {id: 'step', roomId: 'r1', itemId: 'd', itemTitle: 'Item d', itemCode: 'd', agentName: 'Maker', title: 'Push the notes', detail: '', status: 'pending', createdAt: '2026-01-01T09:30:00Z', expiresAt: '2099-01-01T00:00:00Z', programExpiresAt: null,
  options: [{optionId: 'yes', name: 'Allow once', kind: 'allow_once'}]} as unknown as StepApproval;
const data = (extra: Partial<InboxData> = {}): InboxData => ({items: [], plans: [], actions: [], decisions: [], steps: [], limits: [], ...extra});
const links = {openItem: () => {}, openPlan: () => {}, openRoom: () => {}};
afterEach(() => { vi.useRealTimers(); });

it('orders decisions and approvals that arrived out of order by how long they wait, opens the first and closes the rest', () => {
  const waits = ownerWaits(data({items: [item('c', '12:00'), item('a', '09:00'), item('b', '10:00')], steps: [step]}), 'r1');
  expect(waits.map(w => w.key)).toEqual(['item/a', 'item/d', 'item/b', 'item/c']);
  const html = render(h(NeedsYou, {waits, plans: [], reloadSteps: () => {}, links}));
  expect(html.match(/aria-expanded="true"/g)).toHaveLength(1);
  expect(html.match(/class="wait-body"/g)).toHaveLength(1);
  expect(html).toMatch(/aria-expanded="true"[^>]*>.*Item a.*Goes on.*aria-expanded="false".*Push the notes.*Item b.*Item c/);
});

it('uses the time the server says a wait began, whatever changed later', () => {
  const early = item('late-change', '15:00');
  Object.assign(early.decision!, {waitingSince: '2026-01-01T08:00:00Z'});
  expect(ownerWaits(data({items: [item('a', '09:00'), early]})).map(w => w.key)).toEqual(['item/late-change', 'item/a']);
});

it('keeps the chosen card open while it waits, then opens the oldest', () => {
  const waits = ownerWaits(data({items: [item('a', '09:00'), item('b', '10:00')]}));
  expect([openedWait(waits, undefined), openedWait(waits, 'item/b'), openedWait(waits, null), openedWait(waits.slice(0, 1), 'item/b'), openedWait([], 'item/b')]).toEqual(['item/a', 'item/b', null, 'item/a', null]);
});

it('takes an answered wait out of the room, its status and the count at once, but not one whose answer failed', async () => {
  vi.useFakeTimers();
  const all = data({items: [item('a', '09:00'), item('b', '10:00'), item('other', '11:00', {roomId: 'r2'})]});
  await expect(submitDecision('x', async () => { throw new Error('offline'); }, 'wait-a')).rejects.toThrow('offline');
  expect([inboxCount(all), roomStatus(all, 'r1').text]).toEqual([3, 'Needs you 2']);
  await submitDecision('x', async () => {}, 'wait-a');
  expect([inboxCount(all), roomStatus(all, 'r1').text, ownerWaits(all, 'r1').map(w => w.key)]).toEqual([2, 'Needs you 1', ['item/b']]);
  // The server still reports it later: it comes back instead of staying hidden.
  vi.advanceTimersByTime(21_000);
  expect(inboxCount(all)).toBe(3);
});

it('calls a room running only while work is under way and nothing waits', () => {
  expect(roomStatus(data({items: [item('a', '09:00', {state: 'working', pending: null, decision: null})]}), 'r1').text).toBe('Running');
  expect(roomStatus(data({items: [item('a', '09:00', {state: 'accepted', pending: null, decision: null})]}), 'r1').text).toBe('Quiet');
});

it('shortens a long text after a sentence and leaves a short one whole', () => {
  expect(summaryOf('Short.')).toBeNull();
  const long = 'The first part is done. '.repeat(30), short = summaryOf(long)!;
  expect(short.length).toBeLessThanOrEqual(280);
  expect(short.endsWith('done.')).toBe(true);
  expect(summaryOf('字'.repeat(600))).toHaveLength(280);
});
