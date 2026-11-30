import { afterAll, beforeAll, expect, it } from 'vitest';
import pg from 'pg';
import { applyMigrations } from '../../src/database.js';
import { OwnerCredentials } from '../../src/owner-credentials.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 4});
beforeAll(async () => { await applyMigrations(pool); });
afterAll(async () => { await pool.end(); });
it('persists owner-scoped passkeys, serializes counter changes, and rolls back failed verification', async () => {
  const owners = await pool.query<{id: string}>("INSERT INTO owners(display_name, auth_identity) VALUES ('Auth test', $1), ('Other owner', $2) RETURNING id", [crypto.randomUUID(), crypto.randomUUID()]);
  const store = new OwnerCredentials(pool, owners.rows[0]!.id);
  const other = new OwnerCredentials(pool, owners.rows[1]!.id);
  expect(await store.list()).toEqual([]);
  await store.mutate(async () => ({keys: [{id: 'synthetic-id', publicKey: 'synthetic-public-key', counter: 0, name: 'Synthetic', createdAt: new Date().toISOString()}], result: undefined}));
  await Promise.all(Array.from({length: 8}, () => store.mutate(async keys => { keys[0]!.counter++; return {keys, result: undefined}; })));
  expect((await new OwnerCredentials(pool, store.ownerId).list())[0]!.counter).toBe(8);
  expect(await other.list()).toEqual([]);
  await expect(store.mutate(async keys => { keys[0]!.counter = 99; throw new Error('Synthetic verification failure'); })).rejects.toThrow('Synthetic verification failure');
  expect((await store.list())[0]!.counter).toBe(8);
  await expect(pool.query('UPDATE owners SET passkeys=$2::jsonb WHERE id=$1', [store.ownerId, '{}'])).rejects.toThrow();
});
