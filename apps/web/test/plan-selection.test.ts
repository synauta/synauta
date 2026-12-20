// SPDX-License-Identifier: AGPL-3.0-only
// Select all / Unselect all on a plan's proposed items, before the owner starts them.
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { WorkPlan } from '@synauta/contracts';
import { PlanSelectionBar, checkAll, planSelection, toggleChecked, uncheckAll } from '../src/work.js';

const spec = (title: string) => ({title, brief: `${title} for the clean-up day.`, acceptance: [], playbook: 'make_and_review', makerId: 'm', reviewerIds: ['r'], planFirst: false, finishInstruction: null, limits: {}, messageIds: [], attachmentIds: []});
const entry = (id: string, position: number, extra: object = {}) => ({id, position, spec: spec(`Step ${position}`), selected: false, workItemId: null, status: 'proposed', dependsOn: [], independent: false, origin: 'planner', edited: false, waived: false, blockedBy: null, replacedBy: [], ...extra});
// Two proposed items, one selected but not started, one running, one accepted.
const plan = {id: 'p1', roomId: 'r1', title: 'Clean-up day', state: 'running', items: [
  entry('a', 1, {selected: true, workItemId: 'w1', status: 'accepted'}),
  entry('b', 2, {selected: true, workItemId: 'w2', status: 'working'}),
  entry('c', 3, {selected: true, status: 'selected', dependsOn: ['b']}),
  entry('d', 4, {dependsOn: ['c']}),
  entry('e', 5)]} as unknown as WorkPlan;
const ids = (items: {id: string}[]) => items.map(i => i.id);

it('offers only proposed items that are not selected or started', () => {
  expect(ids(planSelection(plan, new Set()).selectable)).toEqual(['d', 'e']);
  expect(planSelection({...plan, state: 'stopped'}, new Set()).selectable).toEqual([]);
});

it('selects all selectable items without touching others, and unselects them all', () => {
  const none = planSelection(plan, new Set());
  expect(none.state).toBe('none');
  const all = checkAll(none);
  expect([...all].sort()).toEqual(['d', 'e']);
  const after = planSelection(plan, all);
  expect(after.state).toBe('all');
  expect(ids(after.checked)).toEqual(['d', 'e']);
  // Nothing about the items themselves changes: selection is the owner's choice until Start selected.
  expect(plan.items.map(i => [i.id, i.selected, i.status])).toEqual([['a', true, 'accepted'], ['b', true, 'working'], ['c', true, 'selected'], ['d', false, 'proposed'], ['e', false, 'proposed']]);
  expect(planSelection(plan, uncheckAll()).state).toBe('none');
});

it('keeps individual selection and reports none, some and all', () => {
  let checked: Set<string> = new Set();
  checked = toggleChecked(checked, 'd');
  expect(planSelection(plan, checked)).toMatchObject({state: 'some'});
  checked = toggleChecked(checked, 'e');
  expect(planSelection(plan, checked).state).toBe('all');
  checked = toggleChecked(checked, 'd');
  expect(ids(planSelection(plan, checked).checked)).toEqual(['e']);
});

it('starts each checked item once, ignoring checks on items selected or started since', () => {
  // The plan reloaded after "d" was started elsewhere: its stale check is not sent again.
  const later = {...plan, items: plan.items.map(i => i.id === 'd' ? {...i, selected: true, workItemId: 'w4', status: 'working'} : i)} as WorkPlan;
  const checked = new Set(['a', 'c', 'd', 'e', 'gone']);
  expect(ids(planSelection(later, checked).checked)).toEqual(['e']);
  // Checked items go out in plan order, so the server schedules them by position and dependencies.
  expect(ids(planSelection(plan, new Set(['e', 'd'])).checked)).toEqual(['d', 'e']);
});

it('shows keyboard-reachable buttons with the count, and nothing when no item can be chosen', () => {
  const noop = () => {};
  const html = (checked: Set<string>, busy = false) => renderToStaticMarkup(createElement(PlanSelectionBar, {selection: planSelection(plan, checked), busy, selectAll: noop, unselectAll: noop}));
  const none = html(new Set());
  expect(none).toContain('role="group"');
  expect(none).toMatch(/<button type="button">Select all \(2\)<\/button>/);
  expect(none).toMatch(/<button type="button" disabled="">Unselect all<\/button>/);
  expect(none).toContain('None of 2 chosen');
  expect(html(new Set(['d']))).toContain('1 of 2 chosen');
  const all = html(new Set(['d', 'e']));
  expect(all).toMatch(/<button type="button" disabled="">Select all \(2\)<\/button>/);
  expect(all).toContain('All 2 chosen');
  expect(html(new Set(), true)).toMatch(/disabled="">Select all/);
  expect(renderToStaticMarkup(createElement(PlanSelectionBar, {selection: planSelection({...plan, state: 'stopped'}, new Set()), busy: false, selectAll: noop, unselectAll: noop}))).toBe('');
});
