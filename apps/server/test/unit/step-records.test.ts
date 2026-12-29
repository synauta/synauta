// SPDX-License-Identifier: AGPL-3.0-only
// What the next turn is told about steps that nobody answered and steps the owner refused.
import { expect, it } from 'vitest';
import { stepOutcomes, stepsForAgent, type StepRecord } from '../../src/step-records.js';
import { itemCard } from '../../src/decision-card.js';

let n = 0;
const record = (title: string, status: string, extra: Partial<StepRecord> = {}): StepRecord => ({id: String(++n), turnId: 'last', title, detail: '', status, allowed: false, refusedLater: false, ...extra});
const names = (records: StepRecord[]) => { const {missed, refused} = stepOutcomes(records, 'last'); return {missed: missed.map(s => s.title), refused: refused.map(s => s.title)}; };

it('lists each unanswered step of the last turn once, and never a stopped one', () => {
  expect(names([record('push', 'lapsed'), record('push', 'lapsed'), record('mail', 'expired'), record('old', 'lapsed', {turnId: 'before'}), record('stopped', 'cancelled')])).toEqual({missed: ['push', 'mail'], refused: []});
});
it('settles a missed step with a later answer, and keeps a refusal until an Allow', () => {
  expect(names([record('push', 'lapsed'), record('push', 'selected', {allowed: true})])).toEqual({missed: [], refused: []});
  expect(names([record('push', 'selected'), record('push', 'lapsed')])).toEqual({missed: [], refused: ['push']});
  expect(names([record('push', 'lapsed', {turnId: 'before', refusedLater: true})])).toEqual({missed: [], refused: ['push']});
  expect(names([record('push', 'selected'), record('push', 'selected', {allowed: true})])).toEqual({missed: [], refused: []});
});
it('keeps steps with one title but different details apart', () => {
  const write = (detail: string, status: string, extra: Partial<StepRecord> = {}) => record('Write file', status, {detail, ...extra});
  const details = (records: StepRecord[]) => { const {missed, refused} = stepOutcomes(records, 'last'); return {missed: missed.map(s => s.detail), refused: refused.map(s => s.detail)}; };
  expect(details([write('a.md', 'lapsed'), write('b.md', 'lapsed'), write('a.md', 'lapsed')])).toEqual({missed: ['a.md', 'b.md'], refused: []});
  expect(details([write('a.md', 'selected'), write('b.md', 'lapsed')])).toEqual({missed: ['b.md'], refused: ['a.md']});
  expect(details([write('a.md', 'selected'), write('b.md', 'selected', {allowed: true})])).toEqual({missed: [], refused: ['a.md']});
  expect(details([write('a.md', 'lapsed', {refusedLater: true}), write('b.md', 'selected', {allowed: true})])).toEqual({missed: [], refused: ['a.md']});
});
it('tells the agent the exact step, that nobody refused it, and names real refusals apart', () => {
  const missed = [{id: '1', title: 'git push', detail: '{"branch":"work/example"}', agentName: 'Maker', endedAt: '2026-12-26T10:00:00.000Z', participantId: 'maker'}];
  const text = stepsForAgent({missed, refused: [{title: 'Write file', detail: '{"path":"a.md"}', participantId: 'maker'}]}, 'maker');
  expect(text).toMatch(/^The owner refused these steps:\n- "Write file" \(\{"path":"a\.md"\}\)\nDo not try them again, in any form\./);
  expect(text).toContain('Nobody answered these permission requests in time, so the steps were not done:\n- "git push" ({"branch":"work/example"})\nThis was not a refusal');
  expect(text).toContain('Only the owner\'s answer to that new request allows it; a note or an answer in text does not.');
  expect(stepsForAgent({missed, refused: []}, 'another')).not.toContain('work/example');
  expect(stepsForAgent({missed: [], refused: []}, 'maker')).toBe('');
});
it('keeps the text short with many steps, and says how many are left out', () => {
  const missed = Array.from({length: 40}, (_, i) => ({id: String(i), title: `Step ${i} ${'x'.repeat(280)}`, detail: 'y'.repeat(4000), agentName: 'Maker', endedAt: '2026-12-26T10:00:00.000Z', participantId: 'maker'}));
  const text = stepsForAgent({missed, refused: missed}, 'maker');
  expect(text.length).toBeLessThan(6000); expect(text).toMatch(/- and \d+ more/);
});
it('says on the card what was missed and that it was not done, for one step and for several', () => {
  const facts = {title: 'Report', state: 'waiting_for_you', playbook: 'make_and_review', submitted: false, finishing: false, pending: {kind: 'permission' as const, detail: 'x'}, finishInstruction: null, unmet: 1, planner: false, blocking: 2};
  expect(itemCard({...facts, missedSteps: 1}, 'en')).toMatchObject({question: '"Report" needs your permission for a step. Nobody answered in time, so it was not done. How should it go on?', recommendation: null, byDefault: null});
  expect(itemCard({...facts, missedSteps: 3}, 'en')?.question).toContain('for 3 steps. Nobody answered in time, so they were not done.');
  expect(itemCard({...facts, missedSteps: 3}, 'zh-CN')?.options.map(o => o.label)).toEqual(['再问我一次', '不允许', '停止']);
});
