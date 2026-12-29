// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { type WorkItem } from '@synauta/contracts';
import { commands, pages } from '../src/answer.js';
import { itemWait, type Look } from '../src/waits.js';

const look: Look = {run: commands(false), page: pages('https://rooms.example.invalid'), access: null};
const push = {number: 1, label: 'Push it', text: 'Push work/example. Do not merge.', recommended: true}, keep = {number: 2, label: 'Keep it local', text: 'Do not push.', recommended: false};
const item = {id: 'w1', roomId: 'r1', title: 'Notes', state: 'waiting_for_you', playbook: 'make_and_review', stage: 'make', round: 1, pending: {kind: 'question', detail: 'The branch is ready.'}, briefing: null, blockingChecks: [], updatedAt: '2026-01-01T00:00:00.000Z',
  missedSteps: [{id: 's1', title: 'git push origin work/example', detail: '', agentName: 'Maker', endedAt: '2026-01-01T00:00:00.000Z'}],
  decision: {decisionId: 'd1', question: 'May I push the branch?', steps: ['Open https://example.com/settings.'], answers: [push, keep], recommendation: null, byDefault: null, options: [{action: 'answer', label: 'Write something else', leadsTo: 'Your words.'}, {action: 'stop', label: 'Stop', leadsTo: 'It ends.'}]}} as unknown as WorkItem;

it('lists the numbered answers first, each once with the text it sends and a command for this wait', () => {
  const wait = itemWait(item, look), [one, two, other, stop] = wait.exits;
  expect(wait).toMatchObject({question: 'May I push the branch?', steps: ['Open https://example.com/settings.'], missedSteps: ['git push origin work/example']});
  expect(wait.exits).toHaveLength(4);
  expect(one).toMatchObject({do: 'Push it', number: 1, sends: push.text, recommended: true});
  expect(two).toMatchObject({do: 'Keep it local', number: 2, sends: keep.text}); expect(two).not.toHaveProperty('recommended');
  expect(one!.command).toMatch(/^synauta work answer --item \S+ --wait \S+ --choose 1$/);
  expect(other).toMatchObject({do: 'Write something else', command: expect.stringContaining('--text TEXT')}); expect(stop!.do).toBe('Stop');
  // Another question of the item is another wait, so its number is not this one's.
  const next = itemWait({...item, decision: {...item.decision!, decisionId: 'd2'}} as WorkItem, look);
  expect(next.exits[0]!.command).not.toBe(one!.command);
  // An assistant sees the same answers in the same order.
  expect(itemWait(item, {...look, access: {startPlans: false, acceptWork: false}}).exits.slice(0, 2)).toEqual(wait.exits.slice(0, 2));
});
