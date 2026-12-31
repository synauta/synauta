// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';
import { AUTHORIZATION_ROWS, AuthorizationLevel, AuthorizationRow, authorizationValue, ExceptionCreate, exceptionTarget, releaseOf, RoomAuthorization } from '../src/index.js';

it('gives each level exactly its value for all 12 actions', () => {
  const values = (level: AuthorizationLevel) => AuthorizationRow.options.map(row => authorizationValue({level, rows: {}}, row)[1] === 'u' ? 'A' : authorizationValue({level, rows: {}}, row) === 'ask' ? 'M' : 'N').join('');
  // Own work, run, accept, share, change plan, architecture, dependency, spend, goal, release, publish, delete.
  expect(Object.fromEntries(AuthorizationLevel.options.map(level => [level, values(level)]))).toEqual({careful: 'AAMMMMMMMMMN', balanced: 'AAAAAMMMMMMM', hands_off: 'AAAAAAAMMMMM'});
  expect(Object.keys(AUTHORIZATION_ROWS)).toEqual(AuthorizationRow.options);
  expect(RoomAuthorization.parse({})).toEqual({level: 'balanced', rows: {}});
});

it('takes only values that an action can have', () => {
  expect(authorizationValue(RoomAuthorization.parse({level: 'careful', rows: {accept: 'automatic'}}), 'accept')).toBe('automatic');
  for (const rows of [{change_goal: 'automatic'}, {change_goal: 'never'}, {release: 'automatic'}, {accept: 'never'}, {unknown: 'ask'}, {spend: 'always'}]) expect(RoomAuthorization.safeParse({rows}).success, JSON.stringify(rows)).toBe(false);
});

it('names an exception by its action, target and, for a release, version', () => {
  expect(ExceptionCreate.safeParse({row: 'release', target: 'example.com', version: '1.2.0'}).success).toBe(true);
  expect([{version: '1.2.0'}, {}].map(more => exceptionTarget({row: 'release', target: 'example.com', ...more}))).toEqual(['destination:example.com', 'test:example.com']);
  for (const input of [{row: 'change_goal', target: 'x'}, {row: 'accept', target: 'x'}, {row: 'share', target: 'example/app', version: '1'}, {row: 'release', target: ' '}, {row: 'release', target: 'a\nb'}]) expect(ExceptionCreate.safeParse(input).success, JSON.stringify(input)).toBe(false);
});

it('reads a release only from its exact wording', () => {
  expect(releaseOf('Release 1.2.0 to example.com.')).toEqual({version: '1.2.0', destination: 'example.com'});
  for (const text of [null, 'Release it.', 'Merge into next and release 1.2.0 to example.com', 'Release 1.2.0 to example.com\nand delete the old one']) expect(releaseOf(text)).toBeNull();
});
