// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
// Produce an allowlisted install artifact; never copy the repository wholesale.
import { readFile, writeFile, mkdir, readdir, chmod } from 'node:fs/promises';
import { join, resolve, relative, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { checkLicenses } from './check-licenses.mjs';
import { checkProductInventory } from './check-product-inventory.mjs';
import { supportedNodeRange } from '../js/node-support.mjs';
const sourceRoot = fileURLToPath(new URL('..', import.meta.url));
const json = async (path) => JSON.parse(await readFile(path, 'utf8'));
export async function packageRunner(destination, version) {
  const source = await json(join(sourceRoot, 'package.json'));
  version ??= source.version;
  if (version !== source.version) throw new Error('Release version must match the reviewed source version');
  if (source.engines?.node !== supportedNodeRange) throw new Error('Node support policy and package engines disagree');
  const licenseErrors = checkLicenses(sourceRoot);
  if (licenseErrors.length) throw new Error(licenseErrors.join('\n'));
  const inventoryErrors = checkProductInventory(sourceRoot);
  if (inventoryErrors.length) throw new Error(inventoryErrors.join('\n'));
  if (!/^\d+\.\d+\.\d+(?:-(?:rc|alpha|beta)\.\d+)?$/.test(version))
    throw new Error('Invalid package version');
  const root = resolve(destination);
  await mkdir(root); // Refuse to replace an existing artifact.
  const dependencies = {};
  const units = ['contracts', 'runner', 'acp', 'cli'];
  for (const unit of units) {
    const metadata = await json(
      join(sourceRoot, 'packages', unit, 'package.json'),
    );
    for (const [name, value] of Object.entries(metadata.dependencies ?? {})) {
      if (value.startsWith('workspace:')) continue;
      if (!/^\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(value))
        throw new Error('Release dependencies must be exact versions');
      if (dependencies[name] && dependencies[name] !== value)
        throw new Error('Conflicting runtime dependency');
      dependencies[name] = value;
    }
    const from = join(sourceRoot, 'packages', unit, 'dist');
    const to = join(root, 'runtime', unit);
    await mkdir(to, { recursive: true });
    for (const file of ['LICENSE', 'NOTICE'])
      await writeFile(join(to, file), await readFile(join(sourceRoot, 'packages', unit, file)));
    for (const item of await readdir(from, { withFileTypes: true })) {
      if (!item.isFile() || !/\.(?:js|d\.ts)$/.test(item.name))
        throw new Error('Unexpected compiled runtime entry');
      const sourceName = item.name.replace(/(?:\.d)?\.ts$|\.js$/, '.ts');
      try { await readFile(join(sourceRoot, 'packages', unit, 'src', sourceName)); } catch { continue; }
      let content = await readFile(join(from, item.name), 'utf8');
      // Only quoted workspace specifiers are rewritten, including import.meta.resolve.
      content = content.replace(
        /(['"])(@synauta\/(?:contracts|runner|acp))(\/(?:defaults|updates))?\1/g,
        (_whole, quote, name, suffix) => {
          const target =
            name === '@synauta/acp' ? 'acp/main.js' : name === '@synauta/runner'
              ? 'runner/main.js'
              : suffix
                ? `contracts${suffix}.js`
                : 'contracts/index.js';
          let path = relative(to, join(root, 'runtime', target))
            .split('\\')
            .join('/');
          if (!path.startsWith('.')) path = './' + path;
          return quote + path + quote;
        },
      );
      if (content.includes('@synauta/'))
        throw new Error('Unresolved private workspace import');
      await writeFile(join(to, item.name), content);
    }
  }
  await mkdir(join(root, 'js'));
  for (const file of ['build-info.mjs', 'cli.mjs', 'node-support.mjs', 'legacy-cli.mjs', 'index.mjs']) {
    let content = await readFile(join(sourceRoot, 'js', file), 'utf8');
    if (file === 'index.mjs')
      content = content.replace(
        /export const version = '[^']+';/,
        `export const version = '${version}';`,
      );
    await writeFile(join(root, 'js', file), content);
  }
  await chmod(join(root, 'js', 'cli.mjs'), 0o755);
  await writeFile(
    join(root, 'LICENSE'),
    await readFile(join(sourceRoot, 'LICENSE')),
  );
  await writeFile(join(root, 'NOTICE'), await readFile(join(sourceRoot, 'NOTICE')));
  await writeFile(join(root, 'CHANGELOG.md'), await readFile(join(sourceRoot, 'CHANGELOG.md')));
  await mkdir(join(root, 'LICENSES'));
  for (const license of ['AGPL-3.0-only', 'Apache-2.0'])
    await writeFile(join(root, 'LICENSES', license + '.txt'), await readFile(join(sourceRoot, 'LICENSES', license + '.txt')));
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], {cwd: sourceRoot, encoding: 'utf8'}).trim();
  const dirty = execFileSync('git', ['status', '--porcelain'], {cwd: sourceRoot, encoding: 'utf8'}).trim();
  await writeFile(join(root, 'SOURCE.md'), `# Corresponding source\n\n${dirty ? 'Unpublished working-tree candidate. Local modifications are not represented by the base-revision links below; do not distribute this candidate.\n\n' : ''}Source revision: ${revision}\n\n[Browse source](https://github.com/synauta/synauta/tree/${revision}) or [download source](https://github.com/synauta/synauta/archive/${revision}.tar.gz).\n\nFor an exact package rebuild, clone the repository and check out the source revision above. Use Node.js 24.22.1 and pnpm 10.33.2. Run \`pnpm install --frozen-lockfile\`, then \`pnpm package:runner .local/npm-candidate ${version}\` from the source checkout. This builds the CLI, runner, contracts and ACP runtime using the committed source, build scripts and dependency locks.\n`);
  await writeFile(
    join(root, 'README.md'),
    await readFile(join(sourceRoot, 'docs', 'npm-runner.md')),
  );
  const manifest = {
    name: 'synauta',
    version,
    private: true,
    description: 'Shared rooms for people and their independent agents.',
    type: 'module',
    bin: { synauta: './js/cli.mjs' },
    exports: './js/index.mjs',
    files: ['js/', 'runtime/', 'README.md', 'CHANGELOG.md', 'LICENSE', 'NOTICE', 'LICENSES/', 'SOURCE.md', 'npm-shrinkwrap.json'],
    engines: source.engines,
    license: source.license,
    repository: source.repository,
    homepage: source.homepage,
    bugs: source.bugs,
    dependencies: Object.fromEntries(Object.entries(dependencies).sort()),
    publishConfig: {
      access: 'public',
      tag: 'latest',
      registry: 'https://registry.npmjs.org/',
    },
  };
  // Keep candidates private; the explicit release step follows owner approval.
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify(manifest, null, 2) + '\n',
  );
  const lock = await json(
    join(sourceRoot, 'packaging', 'runner-npm-shrinkwrap.json'),
  );
  const locked = lock.packages?.[''];
  const normalized = (value) =>
    JSON.stringify(Object.entries(value ?? {}).sort());
  if (
    lock.lockfileVersion !== 3 ||
    normalized(locked?.dependencies) !== normalized(manifest.dependencies)
  )
    throw new Error('Runner dependency lock is stale');
  lock.name = manifest.name;
  lock.version = version;
  lock.packages[''] = {
    ...locked,
    name: manifest.name,
    version,
    license: manifest.license,
    engines: manifest.engines,
  };
  for (const [path, item] of Object.entries(lock.packages)) {
    if (
      path &&
      (!item.resolved?.startsWith('https://registry.npmjs.org/') ||
        !item.integrity?.startsWith('sha512-') ||
        item.link)
    )
      throw new Error('Unpinned or non-registry runtime dependency');
  }
  await writeFile(
    join(root, 'npm-shrinkwrap.json'),
    JSON.stringify(lock, null, 2) + '\n',
  );

  return root;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const output = process.argv[2];
  if (!output)
    throw new Error(
      'Usage: node scripts/package-runner.mjs NEW_DIRECTORY [VERSION]',
    );
  const root = await packageRunner(output, process.argv[3]);
  const result = execFileSync('npm', ['pack', '--ignore-scripts', '--json'], {
    cwd: root,
    encoding: 'utf8',
  });
  const packed = JSON.parse(result)[0];
  console.log(
    JSON.stringify({
      file: join(root, packed.filename),
      version: packed.version,
      integrity: packed.integrity,
    }),
  );
}
