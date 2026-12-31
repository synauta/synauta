#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
// Count lines of product code, tests, docs and scripts, with an optional
// diff against a reference ref (default v0.4.5).
//
// Definitions (mirroring the planning count):
//   product  – apps/*/src and packages/*/src (including the broker source)
//   tests    – apps/*/test and packages/*/test
//   docs     – docs/
//   scripts  – scripts/
// Generated files are excluded.

import { execSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');

function countLinesAtRef(ref) {
  // Use git ls-files to get tracked files, then count lines at the given ref.
  // Exclude generated files.
  const excludePatterns = ['node_modules/', '.drizzle/', 'dist/', 'build/', 'coverage/', 'migrations/meta/', 'migrations/*.sql'];

  function isExcluded(path) {
    return excludePatterns.some(p => path.includes(p));
  }

  // Get all tracked files
  const allFiles = execSync(`git -C "${repoRoot}" ls-files`, { encoding: 'utf8' }).trim().split('\n');

  // Categories
  const productFiles = allFiles.filter(f =>
    (f.startsWith('apps/') && f.includes('/src/')) ||
    (f.startsWith('packages/') && f.includes('/src/'))
  ).filter(f => !isExcluded(f));

  const testFiles = allFiles.filter(f =>
    f.includes('/test/')
  ).filter(f => !isExcluded(f));

  const docsFiles = allFiles.filter(f => f.startsWith('docs/')).filter(f => !isExcluded(f));

  const scriptFiles = allFiles.filter(f => f.startsWith('scripts/')).filter(f => !isExcluded(f));

  function countFileLines(files) {
    let total = 0;
    for (const f of files) {
      try {
        const out = execSync(`git -C "${repoRoot}" show "${ref}":"${f}" 2>/dev/null | wc -l`, { encoding: 'utf8' }).trim();
        total += parseInt(out, 10) || 0;
      } catch {
        // file may not exist at ref
      }
    }
    return total;
  }

  return {
    product: countFileLines(productFiles),
    tests: countFileLines(testFiles),
    docs: countFileLines(docsFiles),
    scripts: countFileLines(scriptFiles),
  };
}

const ref = process.argv[2] || 'v0.4.5';

const current = countLinesAtRef('HEAD');
const baseline = countLinesAtRef(ref);

console.log('Lines at HEAD (product code, tests, docs, scripts):');
console.log(`  product: ${current.product}`);
console.log(`  tests:   ${current.tests}`);
console.log(`  docs:    ${current.docs}`);
console.log(`  scripts: ${current.scripts}`);
console.log(`  total:   ${current.product + current.tests + current.docs + current.scripts}`);
console.log();
console.log(`Difference from ${ref}:`);
console.log(`  product: ${current.product - baseline.product > 0 ? '+' : ''}${current.product - baseline.product}`);
console.log(`  tests:   ${current.tests - baseline.tests > 0 ? '+' : ''}${current.tests - baseline.tests}`);
console.log(`  docs:    ${current.docs - baseline.docs > 0 ? '+' : ''}${current.docs - baseline.docs}`);
console.log(`  scripts: ${current.scripts - baseline.scripts > 0 ? '+' : ''}${current.scripts - baseline.scripts}`);
console.log(`  total:   ${(current.product + current.tests + current.docs + current.scripts) - (baseline.product + baseline.tests + baseline.docs + baseline.scripts) > 0 ? '+' : ''}${(current.product + current.tests + current.docs + current.scripts) - (baseline.product + baseline.tests + baseline.docs + baseline.scripts)}`);
