#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
// Count lines of product code, tests, docs and scripts, with an optional
// diff against a reference ref (default v0.4.5).
//
// Definitions (mirroring the planning count):
//   product  – apps/*/src and packages/*/src (including the broker source)
//   tests    – apps/*/test and packages/*/test (including root tests/)
//   docs     – docs/
//   scripts  – scripts/
// Generated files are excluded.
//
// Each file is counted at most once in its primary category. Root tests/
// is classified as tests. Binary files are excluded from all counts.
//
// Counting is done by enumerating the complete tree separately for each
// revision using git ls-tree, so deleted or renamed files are correctly
// handled.

import { spawnSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');

// Validate that a ref exists before using it
function assertRef(ref) {
  const r = spawnSync('git', ['-C', repoRoot, 'rev-parse', '--verify', ref], {
    encoding: 'utf8',
    timeout: 10000,
  });
  if (r.status !== 0) {
    console.error(`Error: invalid ref "${ref}"`);
    process.exit(1);
  }
  return ref;
}

// Classify a list of file paths (from git ls-tree) into categories.
// Each file goes to at most one category, prioritized: tests > scripts > product > docs.
// Excludes generated directories.
function classifyPaths(paths) {
  const excludePatterns = [
    'node_modules/',
    '.drizzle/',
    'dist/',
    'build/',
    'coverage/',
    'migrations/meta/',
    'migrations/*.sql',
  ];

  function isExcluded(path) {
    return excludePatterns.some(p => path.includes(p));
  }

  const productFiles = [];
  const testFiles = [];
  const docsFiles = [];
  const scriptFiles = [];

  for (const f of paths) {
    if (isExcluded(f)) continue;

    // Prioritize categories: tests first, then scripts, then product, then docs
    if (f.includes('/test/') || f.startsWith('tests/') || f.startsWith('test/')) {
      testFiles.push(f);
    } else if (f.startsWith('scripts/')) {
      scriptFiles.push(f);
    } else if (
      (f.startsWith('apps/') && f.includes('/src/')) ||
      (f.startsWith('packages/') && f.includes('/src/'))
    ) {
      productFiles.push(f);
    } else if (f.startsWith('docs/')) {
      docsFiles.push(f);
    }
  }

  return { productFiles, testFiles, docsFiles, scriptFiles };
}

// Count lines of text files in a category at a given ref.
// Uses git cat-file to read blobs, avoiding shell interpolation.
function countCategory(categoryFiles, ref) {
  let total = 0;

  for (const f of categoryFiles) {
    // Get the file hash at this ref
    const treeLine = spawnSync('git', ['-C', repoRoot, 'ls-tree', ref, f], {
      encoding: 'utf8',
      timeout: 10000,
    });
    if (treeLine.status !== 0) continue;

    const parts = treeLine.stdout.trim().split(/\s+/);
    const mode = parts[0];
    const hash = parts[2];

    // Skip submodules
    if (mode === '160000') continue;

    // Read content via git cat-file (no shell interpolation)
    const catFile = spawnSync('git', ['-C', repoRoot, 'cat-file', '-p', hash], {
      encoding: 'utf8',
      timeout: 10000,
    });
    if (catFile.status !== 0) continue;

    const content = catFile.stdout;
    if (content.length === 0) continue;

    // Detect binary files: if content contains null bytes, skip it
    if (content.includes('\0')) continue;

    // Count lines
    const lines = content.split('\n');
    let lineCount = lines.length;
    if (lines.length > 0 && lines[lines.length - 1] === '') {
      lineCount = lines.length - 1;
    }
    total += lineCount;
  }

  return total;
}

// Count lines for all categories at a given ref.
// Enumerates the complete tree at that ref, classifies entries, then counts.
function countAtRef(ref) {
  // Enumerate all files at this ref
  const r = spawnSync('git', ['-C', repoRoot, 'ls-tree', '-r', '--name-only', ref], {
    encoding: 'utf8',
    timeout: 30000,
  });
  if (r.status !== 0) return { product: 0, tests: 0, docs: 0, scripts: 0 };

  const allPaths = r.stdout.trim().split('\n').filter(f => f.length > 0);

  // Classify these paths
  const classified = classifyPaths(allPaths);

  // Count each category
  return {
    product: countCategory(classified.productFiles, ref),
    tests: countCategory(classified.testFiles, ref),
    docs: countCategory(classified.docsFiles, ref),
    scripts: countCategory(classified.scriptFiles, ref),
  };
}

const ref = process.argv[2] || 'v0.4.5';

// Validate the ref
assertRef(ref);

// Count lines at HEAD and at the reference ref independently
const current = countAtRef('HEAD');
const baseline = countAtRef(ref);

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
