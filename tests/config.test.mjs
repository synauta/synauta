// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createConfig, validateConfig } from '../js/index.mjs';

const cases = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8'));
for (const item of cases) {
  test(item.name, () => assert.equal(validateConfig(item.config).length === 0, item.valid));
}
test('create rejects an invalid project name', () => {
  for (const name of ['', 'Bad Name', 'x\n', null]) assert.throws(() => createConfig(name));
});
test('created configurations have independent agent arrays', () => {
  const one = createConfig('one');
  one.agents.push({ id: 'agent', command: ['example'] });
  assert.deepEqual(createConfig('two').agents, []);
});
