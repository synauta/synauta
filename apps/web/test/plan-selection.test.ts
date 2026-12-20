// SPDX-License-Identifier: AGPL-3.0-only
// Select all / Unselect all on a plan's proposed items, before the owner starts them.
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { WorkPlan } from '@synauta/contracts';
import { PlanSelectionBar, checkAll, planSelection, toggleChecked, uncheckAll } from '../src/work.js';

const spec = (title: string) => ({title, brief: `${title} for the clean-up day.`, acceptance: [], playbook: 'make_and_review', makerId: 'm', reviewerIds: ['r'], planFirst: false, finishInstruction: null, limits: {}, messageIds: [], attachmentIds: []});
const entry = (id: string, position: number, extra: object = {}) => ({id, position, spec: spec(`Step ${position}`), selected: false, workItemId: null, status: 'proposed', dependsOn: [], independent: false, origin: 'planner', edited: false, waived: false, blockedBy: null, replacedBy: [], ...extra});
// Accepted, running and selected items; two fresh proposals; and kept items: an edited proposal, the owner's own, one from a split.
const plan = {id: 'p1', roomId: 'r1', title: 'Clean-up day', state: 'running', items: [
  entry('a', 1, {selected: true, workItemId: 'w1', status: 'accepted'}),
  entry('b', 2, {selected: true, workItemId: 'w2', status: 'working'}),
  entry('c', 3, {selected: true, status: 'selected', dependsOn: ['b']}),
  entry('d', 4, {dependsOn: ['c']}),
  entry('edited', 5, {edited: true}),
  entry('owner', 6, {origin: 'owner'}),
  entry('split', 7, {origin: 'split'}),
  entry('e', 8)]} as unknown as WorkPlan;
const ids = (items: {id: string}[]) => items.map(i => i.id);
/** The ids Start selected sends, as PlanDetail does. */
const startIds = (p: WorkPlan, checked: ReadonlySet<string>) => ids(planSelection(p, checked).checked);

it('offers proposed items to Select all, and kept items only one by one', () => {
  const s = planSelection(plan, new Set());
  expect(ids(s.proposed)).toEqual(['d', 'e']);
  expect(ids(s.selectable)).toEqual(['d', 'edited', 'owner', 'split', 'e']);
  expect(planSelection({...plan, state: 'stopped'}, new Set()).selectable).toEqual([]);
});

it('Select all starts only the proposed items, never kept, selected, started or accepted ones', () => {
  const all = checkAll(new Set(), planSelection(plan, new Set()));
  expect(startIds(plan, all)).toEqual(['d', 'e']);
  expect(planSelection(plan, all).state).toBe('all');
  // Nothing about the items themselves changes until Start selected.
  expect(plan.items.map(i => [i.id, i.selected, i.status])).toEqual([['a', true, 'accepted'], ['b', true, 'working'], ['c', true, 'selected'], ['d', false, 'proposed'],
    ['edited', false, 'proposed'], ['owner', false, 'proposed'], ['split', false, 'proposed'], ['e', false, 'proposed']]);
});

it('keeps the owner\'s own choices through Select all and Unselect all', () => {
  const mine = toggleChecked(new Set(), 'owner');
  const all = checkAll(mine, planSelection(plan, mine));
  expect(startIds(plan, all)).toEqual(['d', 'owner', 'e']);
  expect(planSelection(plan, all).state).toBe('all');
  const cleared = uncheckAll(all, planSelection(plan, all));
  expect(startIds(plan, cleared)).toEqual(['owner']);
  expect(planSelection(plan, cleared).state).toBe('none');
  expect(startIds(plan, uncheckAll(new Set(['d', 'e']), planSelection(plan, new Set(['d', 'e']))))).toEqual([]);
});

it('keeps individual selection and reports none, some and all of the proposed items', () => {
  let checked: Set<string> = new Set();
  checked = toggleChecked(checked, 'edited');
  expect(planSelection(plan, checked).state).toBe('none');
  checked = toggleChecked(checked, 'd');
  expect(planSelection(plan, checked).state).toBe('some');
  checked = toggleChecked(checked, 'e');
  expect(planSelection(plan, checked).state).toBe('all');
  checked = toggleChecked(checked, 'd');
  expect(startIds(plan, checked)).toEqual(['edited', 'e']);
});

it('starts each checked item once, ignoring checks on items selected or started since', () => {
  // The plan reloaded after "d" was started elsewhere: its stale check is not sent again.
  const later = {...plan, items: plan.items.map(i => i.id === 'd' ? {...i, selected: true, workItemId: 'w4', status: 'working'} : i)} as WorkPlan;
  expect(startIds(later, new Set(['a', 'c', 'd', 'e', 'gone']))).toEqual(['e']);
  // Checked items go out in plan order, so the server schedules them by position and dependencies.
  expect(startIds(plan, new Set(['e', 'owner', 'd']))).toEqual(['d', 'owner', 'e']);
});

it('shows keyboard-reachable buttons with the count, and nothing when no proposed item can be chosen', () => {
  const noop = () => {};
  const html = (checked: Set<string>, p = plan, busy = false) => renderToStaticMarkup(createElement(PlanSelectionBar, {selection: planSelection(p, checked), busy, selectAll: noop, unselectAll: noop}));
  const none = html(new Set());
  expect(none).toContain('role="group"');
  expect(none).toMatch(/<button type="button">Select all \(2\)<\/button>/);
  expect(none).toMatch(/<button type="button" disabled="">Unselect all<\/button>/);
  expect(none).toContain('None of 2 proposed items chosen');
  expect(html(new Set(['d']))).toContain('1 of 2 proposed items chosen');
  const all = html(new Set(['d', 'e', 'owner']));
  expect(all).toMatch(/<button type="button" disabled="">Select all \(2\)<\/button>/);
  expect(all).toContain('All 2 proposed items chosen, and 1 other you chose');
  expect(html(new Set(), plan, true)).toMatch(/disabled="">Select all/);
  expect(html(new Set(), {...plan, state: 'stopped'})).toBe('');
  // Only kept items left: they are chosen one by one, so the bar is not shown.
  expect(html(new Set(), {...plan, items: plan.items.filter(i => !['d', 'e'].includes(i.id))} as WorkPlan)).toBe('');
});
