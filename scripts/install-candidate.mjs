#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Install the current commit as a separate candidate connector command
// (default `synauta-next`) beside the normal `synauta` installation.
// Nothing is published: the package is built and installed locally.
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile, lstat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const sourceRoot = fileURLToPath(new URL('..', import.meta.url));
const { values } = parseArgs({
  options: {
    name: { type: 'string', default: 'synauta-next' },
    home: { type: 'string' },
    prefix: { type: 'string' },
    bin: { type: 'string', default: join(homedir(), '.local', 'bin') },
    'allow-dirty': { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});
if (values.help) {
  console.info(`Usage: node scripts/install-candidate.mjs [--name synauta-next] [--home DIR] [--prefix DIR] [--bin DIR]

Builds the current commit and installs it as a separate command. The candidate
keeps its connections, services and caches under --home (default ~/.<name>), so
the normal synauta command, its connections and services are not read or changed.`);
  process.exit(0);
}
const name = values.name;
if (!/^synauta-[a-z0-9-]+$/.test(name)) throw new Error('--name must start with "synauta-", for example synauta-next.');
const home = resolve(values.home ?? join(homedir(), '.' + name));
const prefix = resolve(values.prefix ?? join(homedir(), '.local', 'share', name));
const bin = resolve(values.bin);
for (const [flag, path] of [['--home', home], ['--prefix', prefix], ['--bin', bin]]) if (!isAbsolute(path) || /[\r\n\0"$`\\]/.test(path)) throw new Error(`${flag} must be a plain absolute path.`);
const reserved = [join(homedir(), '.local', 'share', 'synauta'), join(homedir(), '.local', 'state', 'synauta'), join(homedir(), '.cache', 'synauta')];
if (reserved.some(path => home === path || prefix === path || home.startsWith(path + '/') || prefix.startsWith(path + '/'))) throw new Error('The candidate must not use the normal Synauta directories.');

const git = (...args) => execFileSync('git', args, { cwd: sourceRoot, encoding: 'utf8' }).trim();
const dirty = git('status', '--porcelain');
if (dirty && !values['allow-dirty']) throw new Error('Commit your changes first. A candidate must match an exact commit so trial results can be traced to it.');
const commit = git('rev-parse', '--short=12', 'HEAD') + (dirty ? '-dirty' : '');

const work = await mkdtemp(join(tmpdir(), 'synauta-candidate-'));
try {
  const output = execFileSync('pnpm', ['package:runner', join(work, 'package')], { cwd: sourceRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  const packed = JSON.parse(output.trim().split('\n').at(-1));
  await mkdir(prefix, { recursive: true, mode: 0o700 });
  execFileSync('npm', ['install', '--global', '--prefix', prefix, '--ignore-scripts', '--no-fund', '--no-audit', packed.file], { stdio: ['ignore', 'inherit', 'inherit'] });
  await mkdir(home, { recursive: true, mode: 0o700 });
  await mkdir(bin, { recursive: true });
  const wrapper = join(bin, name);
  const existing = await lstat(wrapper).catch(() => null);
  if (existing && !existing.isFile()) throw new Error(`${wrapper} exists and is not a regular file.`);
  await writeFile(wrapper, `#!/bin/sh
# Candidate Synauta connector ${commit}. Installed by scripts/install-candidate.mjs.
export SYNAUTA_HOME="${home}"
export SYNAUTA_CANDIDATE="${commit}"
export SYNAUTA_COMMAND="${name}"
export SYNAUTA_UPDATE_CHECK=0
exec "${join(prefix, 'bin', 'synauta')}" "$@"
`);
  await chmod(wrapper, 0o755);
  console.info(`Installed ${name} ${packed.version} (candidate ${commit}).
Command: ${wrapper}
Home:    ${home}
The normal synauta command and its connections were not changed.
Connect it to a trial server: ${name} connect URL, then approve it in the browser`);
} finally {
  await rm(work, { recursive: true, force: true });
}
