// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync, existsSync, lstatSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const defaultRoot = fileURLToPath(new URL('..', import.meta.url));
const licenseHashes = {
  'AGPL-3.0-only': '0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0',
  'Apache-2.0': 'c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4',
};
function inventory(root) {
  if (existsSync(resolve(root, '.git')))
    return execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {cwd: root, encoding: 'utf8'}).split('\0');
  // Release source archives have no .git directory but must remain buildable.
  const excluded = new Set(['.git', 'node_modules', '.local', '.venv', '__pycache__', 'dist', 'coverage', '.pnpm-store']);
  const visit = (directory = '') => readdirSync(resolve(root, directory), {withFileTypes: true}).flatMap(entry => {
    if (excluded.has(entry.name)) return [];
    const path = directory ? `${directory}/${entry.name}` : entry.name;
    return entry.isDirectory() ? visit(path) : [path];
  });
  return visit();
}
export function readLicensePolicy(root = defaultRoot) {
  const adr = readFileSync(resolve(root, 'docs/adr/0007-licensing.md'), 'utf8');
  function rows(marker, columns) {
    const start = `<!-- ${marker}:start -->`;
    const end = `<!-- ${marker}:end -->`;
    if (adr.split(start).length !== 2 || adr.split(end).length !== 2)
      throw new Error(`Missing or duplicate policy marker: ${marker}`);
    const block = adr.split(start)[1].split(end)[0].trim().split('\n');
    if (block.length < 3 || !block[1].includes('---')) throw new Error('Invalid policy table');
    return block.slice(2).map(line => {
      const cells = line.split('|').slice(1, -1).map(cell => cell.trim());
      if (!line.startsWith('|') || !line.endsWith('|') || cells.length !== columns)
        throw new Error(`Malformed ${marker} row`);
      return cells.map(cell => cell.replace(/^`([^`]+)`$/, '$1'));
    });
  }
  const packages = rows('package-licenses', 4).map(([directory, name, license]) => ({directory, name, license}));
  if (new Set(packages.map(row => row.name)).size !== packages.length) throw new Error('Duplicate package names in license policy');
  const overrides = rows('source-license-overrides', 3).map(([path, license]) => ({path, license}));
  for (const [entries, field] of [[packages, 'directory'], [overrides, 'path']]) {
    const seen = new Set();
    for (const entry of entries) {
      const path = entry[field];
      if (!/^(?:\.|[\w./-]+)$/.test(path) || path.startsWith('/') || path.split('/').includes('..') || seen.has(path))
        throw new Error(`Invalid or duplicate policy path: ${path}`);
      if (!(entry.license in licenseHashes)) throw new Error(`Unsupported SPDX identifier: ${entry.license}`);
      seen.add(path);
    }
  }
  if (!packages.some(p => p.directory === '.')) throw new Error('Missing root package policy');
  return {packages, overrides};
}

export function sourceLicense(path, policy) {
  const override = policy.overrides.find(row => row.path === path);
  if (override) return override.license;
  return [...policy.packages].sort((a, b) => b.directory.length - a.directory.length)
    .find(row => row.directory === '.' || path.startsWith(row.directory + '/')).license;
}

export function checkLicenses(root = defaultRoot) {
  const policy = readLicensePolicy(root);
  const errors = [];
  const read = path => readFileSync(resolve(root, path), 'utf8');
  const check = (condition, message) => { if (!condition) errors.push(message); };
  const files = [...new Set(inventory(root).filter(path => path && existsSync(resolve(root, path))))];
  const manifests = files.filter(path => path === 'package.json' || path.endsWith('/package.json'));
  const expected = new Map();
  const metadata = new Map();
  const shrinkwrap = JSON.parse(read('packaging/runner-npm-shrinkwrap.json'));
  check(shrinkwrap.packages?.['']?.license === policy.packages.find(row => row.directory === '.').license,
    'Connector shrinkwrap license mismatch');
  for (const [license, hash] of Object.entries(licenseHashes)) {
    const path = `LICENSES/${license}.txt`;
    check(existsSync(resolve(root, path)) && createHash('sha256').update(read(path)).digest('hex') === hash,
      `Canonical license text changed or missing: ${path}`);
  }
  for (const row of policy.packages) {
    const prefix = row.directory === '.' ? '' : row.directory + '/';
    const licensePath = prefix + 'LICENSE';
    check(existsSync(resolve(root, licensePath)) && read(licensePath) === read(`LICENSES/${row.license}.txt`),
      `License text mismatch: ${licensePath}`);
    const notice = prefix + 'NOTICE';
    check(existsSync(resolve(root, notice)) && read(notice) === read('NOTICE'), `Missing or inconsistent provenance: ${notice}`);
    if (row.directory === 'src/synauta') {
      check(row.name === 'synauta (Python)', 'Python package name mismatch');
      const python = read('pyproject.toml');
      check(/^name = "synauta"$/m.test(python), 'Python package name metadata mismatch');
      check(new RegExp(`^license = "${row.license.replaceAll('.', '\\.')}"$`, 'm').test(python), 'Python license metadata mismatch');
      check(/^license-files = \["src\/synauta\/LICENSE", "src\/synauta\/NOTICE"\]$/m.test(python), 'Python must package its own license and notice');
      continue;
    }
    const path = prefix + 'package.json';
    expected.set(path, row);
    if (!manifests.includes(path)) { errors.push(`Mapped package manifest missing: ${path}`); continue; }
    const pkg = JSON.parse(read(path));
    metadata.set(row.name, {pkg, row});
    check(pkg.name === row.name, `Package name mismatch: ${path}`);
    check(pkg.license === row.license, `Package license mismatch: ${path}`);
    check(pkg.private === true, `Publication must remain explicitly gated: ${path}`);
    if (pkg.files) for (const file of ['LICENSE', 'NOTICE'])
      check(pkg.files.includes(file), `Package files omit ${file}: ${path}`);
  }
  for (const path of manifests) check(expected.has(path), `Package missing from ADR-0007: ${path}`);
  // The Python package must not silently disappear from the inventory.
  check(policy.packages.some(row => row.directory === 'src/synauta'), 'Python package missing from ADR-0007');
  for (const {pkg, row} of metadata.values()) {
    if (row.license !== 'Apache-2.0') continue;
    for (const dependency of Object.keys({...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies})) {
      const target = metadata.get(dependency);
      if (target) check(target.row.license === 'Apache-2.0', `Apache package depends on AGPL implementation: ${row.name} -> ${dependency}`);
    }
  }
  for (const override of policy.overrides) {
    check(files.includes(override.path), `Stale source override: ${override.path}`);
    const owner = policy.packages.find(row => row.directory !== '.' && override.path.startsWith(row.directory + '/'));
    check(!owner || owner.license === override.license, `Source override contradicts package: ${override.path}`);
  }
  const isSource = path => path !== 'pnpm-lock.yaml' && (/\.(?:ts|tsx|js|mjs|cjs|py|css|html|sh|yaml|yml|toml)$/.test(path) || path === 'Dockerfile');
  for (const path of files) {
    if (!isSource(path) && !path.endsWith('.sql')) continue;
    check(!lstatSync(resolve(root, path)).isSymbolicLink(), `Source symlink is not auditable: ${path}`);
    const license = sourceLicense(path, policy);
    if (path.endsWith('.sql')) {
      const sidecar = path + '.license';
      check(existsSync(resolve(root, sidecar)) && read(sidecar) === `SPDX-License-Identifier: ${license}\n`, `SQL SPDX sidecar mismatch: ${path}`);
      continue;
    }
    const lines = read(path).split('\n');
    if (lines[0].startsWith('#!')) lines.shift();
    const header = lines[0];
    check(new RegExp(`^(?://|#|/\\*|<!--) SPDX-License-Identifier: ${license.replaceAll('.', '\\.')}($| \\*/$| -->$| Licensing updated;)`).test(header), `Source SPDX header mismatch: ${path}`);
  }
  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const errors = checkLicenses();
    if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
    else console.log('Package licenses, notices and source SPDX identifiers match ADR-0007. Publication approval and external CLA review are separate.');
  } catch (error) {
    console.error(`License check failed: ${error.message}`);
    process.exitCode = 1;
  }
}
