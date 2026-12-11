// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { applyMigrations, databaseReady } from '../../src/database.js';

// This suite intentionally refuses to run against an application database.
const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) {
  throw new Error('TEST_DATABASE_URL must refer to a dedicated synauta_test* database');
}
const pool = new pg.Pool({connectionString: url, max: 4, connectionTimeoutMillis: 5000});
beforeAll(async () => { await applyMigrations(pool); });
afterAll(async () => { await pool.end(); });
describe('real PostgreSQL migrations', () => {
  it('starts and tolerates repeated concurrent migration attempts', async () => {
    await Promise.all([applyMigrations(pool), applyMigrations(pool)]);
    await expect(databaseReady(pool)).resolves.toBeUndefined();
    const migrations = await pool.query<{count: string}>('SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations');
    expect(migrations.rows[0]?.count).toBe('35');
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

it('retires legacy execution without deleting messages, attachment metadata or audit history', async () => {
  const {readFile} = await import('node:fs/promises');
  const sql = await readFile(new URL('../../migrations/0008_petite_ender_wiggin.sql', import.meta.url), 'utf8');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const id = () => crypto.randomUUID();
    const owner=id(), room=id(), template=id(), seat=id(), message=id(), run=id(), file=id();
    await client.query("INSERT INTO owners(id,display_name,auth_identity) VALUES ($1::uuid,'Migration fixture',$1::text)",[owner]);
    await client.query("INSERT INTO rooms(id,owner_id,title,limits) VALUES ($1,$2,'Retained room','{}')",[room,owner]);
    await client.query("INSERT INTO participant_templates(id,owner_id,name,provider_ref,model) VALUES ($1,$2,'Legacy model','test','test')",[template,owner]);
    await client.query("INSERT INTO room_participants(id,room_id,template_id,handle,display_name,position) VALUES ($1,$2,$3,'legacy','Legacy',0)",[seat,room,template]);
    await client.query("INSERT INTO messages(id,room_id,seq,author_kind,author,body) VALUES ($1,$2,1,'human','Owner','Keep this history')",[message,room]);
    await client.query("INSERT INTO runs(id,room_id,participant_id,trigger_message_id,chain_id,idempotency_key,queue_seq,chain_state) VALUES ($1::uuid,$2,$3,$4,$1::uuid,$1::text,1,$5)",[run,room,seat,message,JSON.stringify({status:'paused',pending:[{target:'legacy'}]})]);
    await client.query("INSERT INTO run_events(run_id,type,payload) VALUES ($1,'queued','{}')",[run]);
    await client.query("INSERT INTO attachments(id,owner_id,room_id,message_id,filename,media_type,size,storage_key,state,sha256) VALUES ($1::uuid,$2,$3,$4,'note.txt','text/plain',4,$1::uuid,'ready',repeat('a',64))",[file,owner,room,message]);
    await client.query(sql);
    expect((await client.query('SELECT enabled FROM participant_templates WHERE id=$1',[template])).rows[0]).toEqual({enabled:false});
    expect((await client.query('SELECT enabled FROM room_participants WHERE id=$1',[seat])).rows[0]).toEqual({enabled:false});
    expect((await client.query('SELECT status,error_code,chain_state FROM runs WHERE id=$1',[run])).rows[0]).toMatchObject({status:'cancelled',error_code:'integration_retired',chain_state:{status:'stopped',pending:[]}});
    expect((await client.query('SELECT body FROM messages WHERE id=$1',[message])).rows[0]?.body).toBe('Keep this history');
    expect((await client.query('SELECT id FROM attachments WHERE id=$1',[file])).rowCount).toBe(1);
    expect((await client.query('SELECT id FROM run_events WHERE run_id=$1',[run])).rowCount).toBe(1);
  } finally { await client.query('ROLLBACK'); client.release(); }
});
