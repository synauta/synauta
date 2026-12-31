// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync, readdirSync } from 'node:fs';

const meta = 'apps/server/migrations/meta';
const newest = JSON.parse(readFileSync(`${meta}/_journal.json`, 'utf8')).entries.at(-1);
const expected = `${newest.tag.split('_')[0]}_snapshot.json`;
const found = readdirSync(meta).filter(name => name.endsWith('_snapshot.json'));
if (found.join() !== expected) {
  console.error(`${meta} must hold only the newest snapshot, ${expected}. Found: ${found.join(', ') || 'none'}.\nAfter pnpm db:generate, delete the older snapshot.`);
  process.exitCode = 1;
}
