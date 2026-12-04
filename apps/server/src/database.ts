// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { Pool } from 'pg';

export async function applyMigrations(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    // Serialize startup migrations across servers using the same database.
    await client.query('SELECT pg_advisory_lock(178981, 1)');
    await migrate(drizzle(client), {migrationsFolder: fileURLToPath(new URL('../migrations', import.meta.url))});
  } finally {
    // Even a failed transaction must not leave a pooled connection holding a lock.
    try { await client.query('SELECT pg_advisory_unlock(178981, 1)'); }
    finally { client.release(true); }
  }
}
export async function databaseReady(pool: Pool): Promise<void> {
  await pool.query('SELECT owner_id FROM login_identities LIMIT 0');
  await pool.query('SELECT software FROM runners LIMIT 0');
  await pool.query('SELECT id FROM runs LIMIT 0');
  await pool.query('SELECT id FROM attachments LIMIT 0');
  await pool.query('SELECT id FROM task_schedules LIMIT 0');
}
