// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { schedule, type ScheduleItem } from '../../src/plan-schedule.js';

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
