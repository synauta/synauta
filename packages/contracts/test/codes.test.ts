// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';
import { named, parseCode, RoomCode } from '../src/index.js';

it('reads codes as people type them', () => {
  expect(parseCode(' web-23 ')).toEqual({room: 'WEB', ref: '23'});
  expect(parseCode('WEB-23 q2')).toEqual({room: 'WEB', ref: '23'});
  expect(parseCode('Web-P2')).toEqual({room: 'WEB', ref: 'P2'});
  expect(parseCode('WEB')).toEqual({room: 'WEB', ref: null});
  for (const text of ['', 'W', 'WEBSITE-1', 'WEB-0', 'WEB-', '23', 'WEB-23-1', '1AB-2']) expect(parseCode(text)).toBeNull();
  expect(RoomCode.parse('web')).toBe('WEB'); expect(RoomCode.safeParse('W').success).toBe(false);
  expect(named('WEB-23', 'Choose a venue')).toBe('WEB-23 "Choose a venue"'); expect(named(null, 'Choose a venue')).toBe('"Choose a venue"');
});
