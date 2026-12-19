// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { turnSeconds, withTimeLeft } from '../src/turns.js';

it('takes the turn limit in hours, within 0.1 to 24', () => {
  expect(turnSeconds('2')).toBe(7200);
  expect(turnSeconds('0.5')).toBe(1800);
  for (const bad of ['0', '25', 'two']) expect(() => turnSeconds(bad)).toThrow('--turn-hours');
});

it('shows a running turn\'s time left, and says when its connector cannot be extended', () => {
  const now = Date.parse('2026-12-18T10:00:00Z');
  expect(withTimeLeft({item: {turn: {deadlineAt: '2026-12-18T11:20:30.000Z', controls: true}}}, now).timeLeft).toBe('1 h 20 min left (until 2026-12-18T11:20:30.000Z)');
  expect(withTimeLeft({item: {turn: {deadlineAt: '2026-12-18T10:00:30.000Z', controls: false}}}, now).timeLeft).toBe('30 s left (until 2026-12-18T10:00:30.000Z); the agent\'s connector cannot take more time or guidance');
  expect(withTimeLeft({item: {turn: null}}, now)).not.toHaveProperty('timeLeft');
});
