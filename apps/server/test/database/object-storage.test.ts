// SPDX-License-Identifier: AGPL-3.0-only
// Runs against real S3-compatible storage when TEST_S3_CONFIG_FILE names an
// env-format file with S3_ENDPOINT_URL, S3_BUCKET, AWS_ACCESS_KEY_ID and
// AWS_SECRET_ACCESS_KEY. Objects go under the `test/` prefix.
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import pg from 'pg';
import { applyMigrations } from '../../src/database.js';
import { RoomStore } from '../../src/store.js';
import { AttachmentService } from '../../src/attachments.js';
import { LocalAttachmentStorage } from '../../src/attachment-storage.js';
import { S3AttachmentStorage, s3Config } from '../../src/s3-storage.js';
import { migrateStorage } from '../../src/storage-migrate.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const configFile = process.env.TEST_S3_CONFIG_FILE;
const pool = new pg.Pool({connectionString: url, max: 4});
const dirs: string[] = [];
const stream = (bytes: Buffer) => new ReadableStream<Uint8Array>({start(c) { c.enqueue(bytes); c.close(); }});
beforeAll(async () => { await applyMigrations(pool); });
afterAll(async () => { await pool.end(); await Promise.all(dirs.map(p => rm(p, {recursive: true, force: true}))); });
const owner = async () => new RoomStore(pool, (await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Object storage test',$1) RETURNING id", [randomUUID()])).rows[0]!.id);

it.skipIf(!configFile)('stores, serves and removes files in the bucket under workspace and room', async () => {
  const bucket = new S3AttachmentStorage(s3Config({S3_CONFIG_FILE: configFile, S3_PREFIX: 'test'}));
  const store = await owner(); const files = new AttachmentService(pool, store.ownerId, bucket);
  const room = await store.createRoom({title: 'Bucket'}); const bytes = Buffer.from('Bucket file content');
  const sent = await files.upload(room.id, 'note.txt', bytes.length, stream(bytes));
  expect(sent.mediaType).toBe('text/plain');
  const {file} = await files.get(sent.id);
  expect(bucket.objectKey(file)).toBe(`test/workspaces/${store.ownerId}/rooms/${room.id}/files/${file.key}`);
  expect(await bucket.stat(file)).toEqual({size: bytes.length, sha256: sent.sha256});
  expect((await files.bytes(sent.id)).bytes).toEqual(bytes);
  await expect(files.upload(room.id, 'short.txt', 10, stream(Buffer.from('x')))).rejects.toMatchObject({code: 'attachment_size_mismatch'});
  await files.removePending(sent.id);
  expect(await bucket.stat(file)).toBeNull();
  // A wrong hash on read is refused rather than served.
  const other = await files.upload(room.id, 'other.txt', 5, stream(Buffer.from('hello')));
  const otherFile = (await files.get(other.id)).file;
  await expect(bucket.read(otherFile, 5, '0'.repeat(64))).rejects.toMatchObject({code: 'attachment_unavailable'});
  await files.removePending(other.id);
});

it.skipIf(!configFile)('migrates local files with verified hashes, repeats safely and reports damaged files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'synauta-migrate-')); dirs.push(root);
  const local = new LocalAttachmentStorage(root);
  const bucket = new S3AttachmentStorage(s3Config({S3_CONFIG_FILE: configFile, S3_PREFIX: 'test'}));
  const store = await owner(); const before = new AttachmentService(pool, store.ownerId, local);
  const room = await store.createRoom({title: 'Migrate'});
  const a = await before.upload(room.id, 'a.txt', 1, stream(Buffer.from('a')));
  const b = await before.upload(room.id, 'b.txt', 1, stream(Buffer.from('b')));
  const lines: string[] = [];
  expect(await migrateStorage(pool, local, bucket, {ownerId: store.ownerId, log: l => lines.push(l)})).toEqual({copied: 2, present: 0, failed: 0});
  expect(await migrateStorage(pool, local, bucket, {ownerId: store.ownerId})).toEqual({copied: 0, present: 2, failed: 0});
  const after = new AttachmentService(pool, store.ownerId, bucket);
  expect((await after.bytes(a.id)).bytes.toString()).toBe('a');
  // A damaged local file is reported, never copied.
  const c = await before.upload(room.id, 'c.txt', 1, stream(Buffer.from('c')));
  await writeFile(join(root, (await before.get(c.id)).file.key), 'X');
  expect(await migrateStorage(pool, local, bucket, {ownerId: store.ownerId, log: l => lines.push(l)})).toEqual({copied: 0, present: 2, failed: 1});
  expect(lines.join('\n')).toContain(c.id);
  expect(await bucket.stat((await before.get(c.id)).file)).toBeNull();
  for (const id of [a.id, b.id, c.id]) await after.removePending(id);
});
