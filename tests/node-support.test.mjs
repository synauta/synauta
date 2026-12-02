// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { supportsNodeVersion, supportedNodeRange } from '../js/node-support.mjs';

test('supported Node releases and package metadata agree', () => {
  for (const version of ['24.22.1', '24.22.2', '24.23.0', '26.0.0', '26.13.0', '26.99.0'])
    assert.equal(supportsNodeVersion(version), true, version);
  for (const version of ['20.19.0', '24.21.9', '24.22.0', '25.0.0', '27.0.0', '26.0.0-rc.1', '26', 'bogus'])
    assert.equal(supportsNodeVersion(version), false, version);
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const shrinkwrap = JSON.parse(readFileSync(new URL('../packaging/runner-npm-shrinkwrap.json', import.meta.url), 'utf8'));
  assert.equal(manifest.engines.node, supportedNodeRange);
  assert.equal(shrinkwrap.packages[''].engines.node, supportedNodeRange);
  assert.equal(supportsNodeVersion(process.versions.node), true, 'Run the suite on a supported Node release');
});
