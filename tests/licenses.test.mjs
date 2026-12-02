// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, copyFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLicenses, readLicensePolicy } from '../scripts/check-licenses.mjs';

const source = fileURLToPath(new URL('..', import.meta.url));
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'synauta-license-policy-'));
  execFileSync('git', ['init', '-q', root]);
  const copy = path => {
    mkdirSync(dirname(join(root, path)), {recursive: true});
    copyFileSync(join(source, path), join(root, path));
  };
  for (const path of ['docs/adr/0007-licensing.md', 'LICENSES/Apache-2.0.txt', 'LICENSES/AGPL-3.0-only.txt', 'pyproject.toml', 'packaging/runner-npm-shrinkwrap.json']) copy(path);
  const policy = readLicensePolicy(source);
  for (const row of policy.packages) {
    const prefix = row.directory === '.' ? '' : row.directory + '/';
    for (const name of ['LICENSE', 'NOTICE']) copy(prefix + name);
    if (row.directory !== 'src/synauta') copy(prefix + 'package.json');
  }
  for (const row of policy.overrides) copy(row.path);
  copy('packages/runner/src/main.ts');
  copy('apps/server/migrations/0000_grey_cannonball.sql');
  copy('apps/server/migrations/0000_grey_cannonball.sql.license');
  return root;
}
function scenario(name, change, expected) {
  test(name, () => {
    const root = fixture();
    try {
      assert.deepEqual(checkLicenses(root), []);
      change(root);
      assert.match(checkLicenses(root).join('\n'), expected);
    } finally { rmSync(root, {recursive: true, force: true}); }
  });
}
const editJson = (root, path, update) => {
  const file = join(root, path); const data = JSON.parse(readFileSync(file, 'utf8'));
  update(data); writeFileSync(file, JSON.stringify(data));
};
test('source archives remain checkable without Git metadata', () => {
  const root = fixture();
  try {
    rmSync(join(root, '.git'), {recursive: true, force: true});
    assert.deepEqual(checkLicenses(root), []);
    editJson(root, 'packages/runner/package.json', data => { data.license = 'Apache-2.0'; });
    assert.match(checkLicenses(root).join('\n'), /Package license mismatch/);
  } finally { rmSync(root, {recursive: true, force: true}); }
});
scenario('fails when a package license disagrees with the ADR', root => {
  editJson(root, 'packages/runner/package.json', data => { data.license = 'Apache-2.0'; });
}, /Package license mismatch: packages\/runner/);
scenario('fails when connector shrinkwrap retains stale license metadata', root => {
  editJson(root, 'packaging/runner-npm-shrinkwrap.json', data => { data.packages[''].license = 'Apache-2.0'; });
}, /Connector shrinkwrap license mismatch/);
scenario('discovers new packages missing from the inventory', root => {
  mkdirSync(join(root, 'packages/extra'));
  writeFileSync(join(root, 'packages/extra/package.json'), '{"name":"@synauta/extra","license":"MIT"}');
}, /Package missing from ADR-0007/);
scenario('rejects an ADR row removed for an existing package', root => {
  const file = join(root, 'docs/adr/0007-licensing.md');
  writeFileSync(file, readFileSync(file, 'utf8').split('\n').filter(line => !line.startsWith('| `packages/runner`')).join('\n'));
}, /Package missing from ADR-0007/);
scenario('fails for a missing package license text', root => {
  rmSync(join(root, 'packages/acp/LICENSE'));
}, /License text mismatch/);
scenario('fails for tampered canonical license text', root => {
  writeFileSync(join(root, 'LICENSES/Apache-2.0.txt'), 'Apache License');
}, /Canonical license text changed/);
scenario('fails when a source header contradicts its package', root => {
  const file = join(root, 'packages/runner/src/main.ts');
  writeFileSync(file, readFileSync(file, 'utf8').replace('AGPL-3.0-only', 'Apache-2.0'));
}, /Source SPDX header mismatch/);
scenario('checks newly added source files, not just a fixed file list', root => {
  writeFileSync(join(root, 'packages/runner/src/new.ts'), 'export const value = 1;\n');
}, /Source SPDX header mismatch/);
scenario('checks migration sidecars without rewriting SQL', root => {
  rmSync(join(root, 'apps/server/migrations/0000_grey_cannonball.sql.license'));
}, /SQL SPDX sidecar mismatch/);
scenario('preserves the Apache Python package license-file boundary', root => {
  const file = join(root, 'pyproject.toml');
  writeFileSync(file, readFileSync(file, 'utf8').replace('"src/synauta/LICENSE", "src/synauta/NOTICE"', '"LICENSE"'));
}, /Python must package its own license/);
scenario('blocks an Apache package importing the AGPL runner package', root => {
  editJson(root, 'packages/contracts/package.json', data => { data.dependencies['@synauta/runner'] = 'workspace:*'; });
}, /Apache package depends on AGPL implementation/);
scenario('compares metadata to changes in the table itself', root => {
  const file = join(root, 'docs/adr/0007-licensing.md');
  writeFileSync(file, readFileSync(file, 'utf8').replace('| `packages/runner` | `@synauta/runner` | `AGPL-3.0-only`', '| `packages/runner` | `@synauta/runner` | `Apache-2.0`'));
}, /Package license mismatch/);
