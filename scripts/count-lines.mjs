// SPDX-License-Identifier: AGPL-3.0-only
// Prints the lines of the current commit and the difference from a ref: pnpm count:lines [ref], default v0.4.5.
// The first matching definition counts a file. Everything else, such as migrations and lock files, and binary files are left out.
import { execFileSync } from 'node:child_process';

const DEFINITIONS = {
  tests: /^(?:(?:apps|packages)\/[^/]+\/test|scripts\/test|tests)\//,
  product: /^(?:apps|packages)\/(?:[^/]+|acp\/broker)\/src\//,
  docs: /^docs\//,
  scripts: /^scripts\//
};
const git = (args, input) => execFileSync('git', args, {input, maxBuffer: 2 ** 30});

function count(ref) {
  const lines = {product: 0, tests: 0, docs: 0, scripts: 0};
  const files = git(['ls-tree', '-r', ref]).toString().split('\n').flatMap(entry => {
    const [info, path] = entry.split('\t');
    const kind = Object.keys(DEFINITIONS).find(name => DEFINITIONS[name].test(path));
    return kind ? [{kind, blob: info.split(' ')[2]}] : [];
  });
  const output = git(['cat-file', '--batch'], files.map(file => `${file.blob}\n`).join(''));
  let at = 0;
  for (const {kind} of files) {
    const start = output.indexOf('\n', at) + 1;
    const end = start + Number(output.toString('utf8', at, start).split(' ')[2]);
    const text = output.toString('latin1', start, end);
    if (!text.includes('\0')) lines[kind] += text.split('\n').length - (text === '' || text.endsWith('\n') ? 1 : 0);
    at = end + 1;
  }
  return lines;
}

const ref = process.argv[2] ?? 'v0.4.5';
const before = count(ref), now = count('HEAD');
console.log(`Lines at HEAD, and the difference from ${ref}:`);
for (const kind of Object.keys(now)) {
  const change = now[kind] - before[kind];
  console.log(`${kind.padEnd(8)}${String(now[kind]).padStart(7)}  ${change < 0 ? '' : '+'}${change}`);
}
