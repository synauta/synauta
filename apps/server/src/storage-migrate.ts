// SPDX-License-Identifier: AGPL-3.0-only
// Copies local attachment files to S3-compatible storage:
//   node dist/storage-migrate.js
// with ATTACHMENTS_DIR (the local files) and the S3_* settings. Each file is read
// and checked against its recorded SHA-256, written, and read back. Files already
// in the bucket with the same size and hash are skipped, so it is safe to repeat.
// It changes nothing in the database and keeps the local files; switch with
// ATTACHMENT_STORAGE=s3 once a run reports every file in place.
import pg from 'pg';
import { LocalAttachmentStorage } from './attachment-storage.js';
import { databaseConfig } from './config.js';
import { S3AttachmentStorage, s3Config } from './s3-storage.js';

export async function migrateStorage(pool: pg.Pool, local: LocalAttachmentStorage, bucket: S3AttachmentStorage, options: {ownerId?: string; log?: (line: string) => void} = {}) {
  const log = options.log ?? console.info;
  const totals = {copied: 0, present: 0, failed: 0};
  let after = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const rows = (await pool.query<{id: string; owner_id: string; room_id: string; storage_key: string; size: number; sha256: string}>(
      "SELECT id,owner_id,room_id,storage_key,size,sha256 FROM attachments WHERE state='ready' AND id>$1 AND ($2::uuid IS NULL OR owner_id=$2) ORDER BY id LIMIT 200", [after, options.ownerId ?? null])).rows;
    if (!rows.length) break;
    for (const row of rows) {
      after = row.id;
      const file = {key: row.storage_key, ownerId: row.owner_id, roomId: row.room_id};
      try {
        const existing = await bucket.stat(file);
        if (existing && existing.size === row.size && existing.sha256 === row.sha256) { totals.present++; continue; }
        const data = await local.read(file, row.size, row.sha256);
        await bucket.write(file, data, row.sha256);
        await bucket.read(file, row.size, row.sha256);
        totals.copied++;
      } catch {
        totals.failed++;
        log(`Not copied: attachment ${row.id} (missing locally, or its bytes do not match the recorded hash, or the bucket refused it)`);
      }
    }
  }
  return totals;
}

const entry = process.argv[1] ?? '';
if (entry.endsWith('storage-migrate.js')) {
  const pool = new pg.Pool({...databaseConfig(process.env), max: 2});
  try {
    const totals = await migrateStorage(pool, new LocalAttachmentStorage(process.env.ATTACHMENTS_DIR ?? '.local/attachments'), new S3AttachmentStorage(s3Config(process.env)));
    console.info(`Copied ${totals.copied}, already in the bucket ${totals.present}, failed ${totals.failed}.`);
    if (totals.failed) { console.error('Some files were not copied; keep ATTACHMENT_STORAGE=local and run again after checking them.'); process.exitCode = 1; }
    else console.info('Every file is in the bucket with a matching hash. Stop the server, run this once more for files uploaded meanwhile, then start it with ATTACHMENT_STORAGE=s3.');
  } catch (error) {
    console.error(`Storage migration stopped: ${error instanceof Error ? error.message : 'unknown error'}`);
    process.exitCode = 1;
  } finally { await pool.end(); }
}
