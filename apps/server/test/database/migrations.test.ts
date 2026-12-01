import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { applyMigrations, databaseReady } from '../../src/database.js';

// This suite intentionally refuses to run against an application database.
const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) {
  throw new Error('TEST_DATABASE_URL must refer to a dedicated synauta_test* database');
}
const pool = new pg.Pool({connectionString: url, max: 4, connectionTimeoutMillis: 5000});
describe('real PostgreSQL migrations', () => {
  beforeAll(async () => { await applyMigrations(pool); });
  afterAll(async () => { await pool.end(); });
  it('starts and tolerates repeated concurrent migration attempts', async () => {
    await Promise.all([applyMigrations(pool), applyMigrations(pool)]);
    await expect(databaseReady(pool)).resolves.toBeUndefined();
    const migrations = await pool.query<{count: string}>('SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations');
    expect(migrations.rows[0]?.count).toBe('7');
  });
  it('enforces owner identity and rolls back invalid changes in PostgreSQL', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const subject = `test:${crypto.randomUUID()}`;
      const created = await client.query<{id: string; created_at: Date}>("INSERT INTO owners(display_name, auth_identity) VALUES ('Example owner', $1) RETURNING id, created_at", [subject]);
      expect(created.rows[0]?.id).toMatch(/^[a-f0-9-]{36}$/);
      expect(created.rows[0]?.created_at).toBeInstanceOf(Date);
      await client.query('SAVEPOINT duplicate');
      await expect(client.query("INSERT INTO owners(display_name, auth_identity) VALUES ('Example owner', $1)", [subject])).rejects.toMatchObject({code: '23505'});
      await client.query('ROLLBACK TO SAVEPOINT duplicate');
      await expect(client.query("INSERT INTO owners(display_name, auth_identity) VALUES ('', 'test:empty')")).rejects.toMatchObject({code: '23514'});
    } finally { await client.query('ROLLBACK'); client.release(); }
  });
});
