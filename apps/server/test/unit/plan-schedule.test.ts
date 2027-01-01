// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { CIRCLE, schedule, scheduleCycle, type ScheduleItem } from '../../src/plan-schedule.js';

const at = (id: string, extra: Partial<ScheduleItem> = {}): ScheduleItem => ({id, title: id, selected: true, started: false, state: null, dependsOn: [], independent: false, waived: false, ...extra});

it('keeps one at a time by default: each item waits for the one before it', () => {
  expect(schedule([at('a'), at('b'), at('c')]).startable).toEqual(['a']);
  expect(schedule([at('a', {started: true, state: 'working'}), at('b')]).startable).toEqual([]);
  expect(schedule([at('a', {started: true, state: 'accepted'}), at('b'), at('c')]).startable).toEqual(['b']);
});

it('starts independent items as soon as their dependencies are accepted', () => {
  const items = [at('a', {started: true, state: 'working'}), at('b', {independent: true}), at('c', {independent: true, dependsOn: ['a']}), at('d')];
  expect(schedule(items).startable).toEqual(['b']);
  items[0] = at('a', {started: true, state: 'accepted'});
  expect(schedule(items).startable).toEqual(['b', 'c', 'd']);
});

it('blocks only the dependants of an item that ended unaccepted, until the owner lets them go on', () => {
  const items = [at('a', {started: true, state: 'stopped'}), at('b', {independent: true, dependsOn: ['a']}), at('c', {independent: true}), at('d', {independent: true, dependsOn: ['b']})];
  const s = schedule(items);
  expect(s.startable).toEqual(['c']);
  expect(Object.fromEntries(s.blocked)).toEqual({b: '"a" ended as stopped', d: '"b" is blocked'});
  items[0] = at('a', {started: true, state: 'stopped', waived: true});
  expect(schedule(items).startable).toEqual(['b', 'c']);
});

it('blocks an item that depends on an item that is not selected', () => {
  const s = schedule([at('a', {selected: false}), at('b', {independent: true, dependsOn: ['a']})]);
  expect(s.startable).toEqual([]);
  expect(s.blocked.get('b')).toBe('"a" is not selected');
});

it('runs one item that is not independent at a time, even when an earlier one is selected later', () => {
  expect(schedule([at('a'), at('b', {started: true, state: 'queued'})]).startable).toEqual([]);
  expect(schedule([at('a'), at('b', {started: true, state: 'accepted'})]).startable).toEqual(['a']);
  expect(schedule([at('a'), at('b', {independent: true}), at('c', {started: true, state: 'working'})]).startable).toEqual(['b']);
});

it('makes an item replaced by a split stand for all of its parts', () => {
  const items = [at('a', {started: true, state: 'stopped', waived: true, replacedBy: ['a1', 'a2']}), at('a1', {independent: true}), at('a2', {independent: true}), at('b')];
  expect(schedule(items).startable).toEqual(['a1', 'a2']);
  items[1] = at('a1', {independent: true, started: true, state: 'accepted'});
  items[2] = at('a2', {independent: true, started: true, state: 'working'});
  expect(schedule(items).startable).toEqual([]);
  items[2] = at('a2', {independent: true, started: true, state: 'accepted'});
  expect(schedule(items).startable).toEqual(['b']);
  // Parts that are not independent run in order after the item before the original.
  expect(schedule([at('a', {started: true, state: 'stopped', waived: true, replacedBy: ['a1', 'a2']}), at('a1'), at('a2'), at('b')]).startable).toEqual(['a1']);
});

it('finds circles through dependencies and order, and blocks what is left in one', () => {
  expect(scheduleCycle([at('a', {dependsOn: ['b']}), at('b')])).toEqual(['a', 'b', 'a']);
  expect(scheduleCycle([at('a', {dependsOn: ['b']}), at('b', {selected: false})])).toBeNull();
  expect(scheduleCycle([at('a'), at('b')])).toBeNull();
  const s = schedule([at('a', {dependsOn: ['b']}), at('b')]);
  expect(s.startable).toEqual([]);
  expect(Object.fromEntries(s.blocked)).toEqual({a: CIRCLE, b: CIRCLE});
});

it('keeps going past an item waiting for the owner, except for the items that depend on it (P10)', () => {
  const waiting = at('a', {started: true, state: 'waiting_for_you'});
  expect(schedule([waiting, at('b'), at('c')]).startable).toEqual([]);
  expect(schedule([waiting, at('b'), at('c')], true).startable).toEqual(['b']);
  expect(schedule([waiting, at('b', {dependsOn: ['a']}), at('c')], true).startable).toEqual([]);
  expect(schedule([waiting, at('b', {started: true, state: 'working'}), at('c')], true).startable).toEqual([]);
  expect(schedule([waiting, at('b', {started: true, state: 'ready_for_you'}), at('c')], true).startable).toEqual(['c']);
});

it('ignores an unselected replacement in the order and in dependencies rewired by the split', () => {
  const split = at('a', {started: true, state: 'stopped', waived: true, replacedBy: ['first', 'later']});
  const first = at('first', {started: true, state: 'accepted'});
  const later = at('later', {selected: false});
  for (const dependsOn of [[], ['a'], ['first', 'later']]) {
    const next = at('next', {dependsOn});
    expect(schedule([split, first, later, next])).toEqual({startable: ['next'], blocked: new Map()});
    expect(schedule([split, first, at('later'), next]).startable).toEqual(['later']);
    for (const state of ['working', 'waiting_for_you', 'failed']) {
      const held = schedule([split, {...first, state}, later, next]);
      expect(held.startable).toEqual([]);
      expect(held.blocked.get('next')).toBe(state === 'failed' ? '"first" ended as failed' : undefined);
    }
  }
});

it('starts the next free item while a plan change holds another, and never one that was split before it started', () => {
  expect(schedule([at('a', {held: true}), at('b', {held: true, dependsOn: ['a']}), at('c'), at('d')])).toMatchObject({startable: ['c'], blocked: new Map()});
  expect(schedule([at('a', {replacedBy: ['x', 'y'], waived: true}), at('x'), at('y')]).startable).toEqual(['x']);
  // The parts wait for the turn that the item still runs; a held part does not hold what only comes after it in the order.
  expect(schedule([at('a', {started: true, state: 'working', waived: true, replacedBy: ['x']}), at('x', {independent: true})]).startable).toEqual([]);
  expect(schedule([at('a', {started: true, state: 'stopped', waived: true, replacedBy: ['x', 'y']}), at('x', {held: true}), at('y', {started: true, state: 'accepted'}), at('b')]).startable).toEqual(['b']);
});
