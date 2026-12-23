// SPDX-License-Identifier: AGPL-3.0-only
// Gives each database test run a new, empty database and drops it afterwards. The tests create owners and rooms
// without removing them, so a database used again and again slows down until tests time out.
import { randomBytes } from 'node:crypto';
import pg from 'pg';

const DAY_MS = 86_400_000;

export default async function setup(): Promise<() => Promise<void>> {
  const given = process.env.TEST_DATABASE_URL;
  if (!given || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(given).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
  const prefix = `${new URL(given).pathname.slice(1).slice(0, 30)}_run_`;
  const name = `${prefix}${Date.now()}_${randomBytes(3).toString('hex')}`;
  const admin = async (work: (client: pg.Client) => Promise<unknown>) => {
    const client = new pg.Client({connectionString: given});
    await client.connect();
    try { await work(client); } finally { await client.end(); }
  };
  await admin(async client => {
    // An interrupted run leaves its database behind: remove this prefix's databases older than a day that nobody uses.
    const rows = (await client.query<{datname: string}>(
      'SELECT datname FROM pg_database d WHERE starts_with(datname,$1) AND NOT EXISTS (SELECT 1 FROM pg_stat_activity a WHERE a.datname=d.datname)', [prefix])).rows;
    for (const {datname} of rows) {
      const started = /^(\d{13})_[0-9a-f]{6}$/.exec(datname.slice(prefix.length))?.[1];
      if (started && Date.now() - Number(started) > DAY_MS) await client.query(`DROP DATABASE IF EXISTS "${datname}"`);
    }
    await client.query(`CREATE DATABASE "${name}"`);
  });
  const url = new URL(given);
  url.pathname = `/${name}`;
  process.env.TEST_DATABASE_URL = url.toString();
  return async () => {
    process.env.TEST_DATABASE_URL = given;
    await admin(client => client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`));
  };
}
