#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
// Check that apps/server/migrations/meta holds exactly one snapshot
// and that it matches the newest journal entry.

import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
const metaDir = join(repoRoot, 'apps/server/migrations/meta');

const files = readdirSync(metaDir).filter(f => f.endsWith('_snapshot.json'));

if (files.length !== 1) {
  console.error(
    `Found ${files.length} snapshot file(s) in apps/server/migrations/meta; expected exactly 1.\n` +
    'After running pnpm db:generate, delete the older snapshot(s) so that only the newest remains.'
  );
  process.exit(1);
}

const newestIdx = parseInt(files[0].match(/^(\d+)_/)[1], 10);

const journal = JSON.parse(readFileSync(join(metaDir, '_journal.json'), 'utf8'));
const maxIdx = journal.entries.length > 0
  ? Math.max(...journal.entries.map(e => e.idx))
  : 0;

if (newestIdx !== maxIdx) {
  console.error(
    `Snapshot ${files[0]} (idx ${newestIdx}) does not match the newest journal entry (idx ${maxIdx}).\n` +
    'After running pnpm db:generate, delete the older snapshot(s) so that only the newest remains.'
  );
  process.exit(1);
}
