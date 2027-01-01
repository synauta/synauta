// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readLicensePolicy } from './check-licenses.mjs';

const defaultRoot = fileURLToPath(new URL('..', import.meta.url));
const documentPath = 'docs/packages-and-releases.md';
const start = '<!-- source-packages:start -->';
const end = '<!-- source-packages:end -->';
export function productInventory(root = defaultRoot) {
  const read = path => readFileSync(resolve(root, path), 'utf8');
  const json = path => JSON.parse(read(path));
  const version = json('package.json').version;
  const errors = [];
  const rows = readLicensePolicy(root).packages.map(row => {
    let actualVersion, actualLicense, distribution;
    if (row.directory === 'src/synauta') {
      const python = read('pyproject.toml');
      actualVersion = /^version = "([^"]+)"$/m.exec(python)?.[1];
      actualLicense = /^license = "([^"]+)"$/m.exec(python)?.[1];
      distribution = 'Separate legacy PyPI utility; no Rooms or ACP';
    } else {
      const pkg = json(`${row.directory}/package.json`);
      actualVersion = pkg.version; actualLicense = pkg.license;
      if (pkg.version !== version) errors.push(`Product version mismatch: ${row.directory}`);
      if (pkg.private !== true) errors.push(`Workspace package must remain private: ${row.directory}`);
      distribution = row.directory === '.' ? 'Builds the combined npm connector; workspace stays private'
        : row.directory.startsWith('apps/') ? 'Included in server image; not published separately to npm'
        : 'Included in npm connector; not published separately to npm';
    }
    if (!actualVersion || actualLicense !== row.license) errors.push(`Inventory metadata mismatch: ${row.directory}`);
    return `| \`${row.directory}\` | \`${row.name}\` | \`${actualVersion}\` | \`${row.license}\` | ${distribution} |`;
  });
  for (const [path, pattern] of [
    ['js/index.mjs', /export const version = '([^']+)'/],
    ['packages/contracts/src/adapter.ts', /export const ROOMS_VERSION = '([^']+)'/],
  ]) if (pattern.exec(read(path))?.[1] !== version) errors.push(`Runtime version mismatch: ${path}`);
  const shrinkwrap = json('packaging/runner-npm-shrinkwrap.json');
  if (shrinkwrap.version !== version || shrinkwrap.packages?.['']?.version !== version)
    errors.push('Connector shrinkwrap version mismatch');
  const table = [start, '| Directory | Package | Source version | License | Distribution |',
    '| --- | --- | --- | --- | --- |', ...rows, end].join('\n');
  return {version, errors, table};
}
export function checkProductInventory(root = defaultRoot, write = false) {
  const {errors, table} = productInventory(root);
  const file = resolve(root, documentPath);
  const body = readFileSync(file, 'utf8');
  const from = body.indexOf(start), to = body.indexOf(end);
  if (from < 0 || to < from || body.split(start).length !== 2 || body.split(end).length !== 2)
    return [...errors, 'Missing or duplicate source package table markers'];
  const updated = body.slice(0, from) + table + body.slice(to + end.length);
  if (write && !errors.length) writeFileSync(file, updated);
  else if (body !== updated) errors.push('Source package table is stale; run pnpm inventory:write');
  return errors;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const errors = checkProductInventory(defaultRoot, process.argv.includes('--write'));
  if (errors.length) {for (const error of errors) console.error(error);process.exitCode = 1;}
  else console.info('Product versions and package inventory match ADR-0007 and manifests.');
}
