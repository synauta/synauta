// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { AttachmentView, RoomLimits } from '@synauta/contracts';
import type { Attachment, Message } from '@synauta/contracts';
import { safeFilename } from './attachment-storage.js';
import type { AttachmentStorage } from './attachment-storage.js';
import { DomainError } from './errors.js';
import { stamp } from './assistant.js';

type Row = Record<string, unknown>;
export function attachmentView(row: Row): Attachment {
  return AttachmentView.parse({id: row.id, roomId: row.room_id, messageId: row.message_id, direction: row.direction, filename: row.filename, mediaType: row.media_type, size: row.size, sha256: row.sha256, createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at});
}
export async function hydrateAttachments(db: Pool | PoolClient, messages: Message[]): Promise<Message[]> {
  if (!messages.length) return messages;
  const rows = await db.query<Row>("SELECT * FROM attachments WHERE message_id = ANY($1::uuid[]) AND state='ready' ORDER BY created_at,id", [messages.map(m => m.id)]);
  const grouped = new Map<string, Attachment[]>();
  for (const row of rows.rows) { const id = String(row.message_id); grouped.set(id, [...(grouped.get(id) ?? []), attachmentView(row)]); }
  return messages.map(message => ({...message, attachments: grouped.get(message.id) ?? []}));
}
export class AttachmentService {
  private active = 0;
  private downloads = 0;
  constructor(private readonly pool: Pool, readonly ownerId: string, readonly storage: AttachmentStorage, readonly quotaBytes = 2 * 1024 * 1024 * 1024) {}
  /** The workspace's stored files (uploads and agent files) against its limit. */
  async usage() {
    const row = (await this.pool.query<{bytes: string; count: string}>("SELECT COALESCE(sum(size),0)::text AS bytes,count(*)::text AS count FROM attachments WHERE owner_id=$1", [this.ownerId])).rows[0]!;
    return {usedBytes: Number(row.bytes), limitBytes: this.quotaBytes, files: Number(row.count)};
  }
  async upload(roomId: string, filename: string, size: number, body: ReadableStream<Uint8Array>, output?: {runId:string;uploadKey:string}) {
    if (this.active >= 2) throw new DomainError('upload_busy', 429);
    this.active++;
    const id = randomUUID(); const key = randomUUID(); let reserved = false;
    try {
      const name = safeFilename(filename);
      await this.expirePending();
      if (!Number.isInteger(size) || size < 0) throw new DomainError('invalid_attachment_size');
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`attachments:${this.ownerId}`]);
        const room = (await client.query<Row>('SELECT * FROM rooms WHERE id=$1 AND owner_id=$2', [roomId, this.ownerId])).rows[0];
        if (!room) throw new DomainError('room_not_found', 404);
        if (room.status !== 'active') throw new DomainError('room_not_active', 409);
        if (size > RoomLimits.parse(room.limits).maxAttachmentMb * 1024 * 1024) throw new DomainError('attachment_too_large', 413);
        const usage = (await client.query<{bytes: string; count: string; pending: string; room_pending: string}>("SELECT COALESCE(sum(size),0)::text AS bytes,count(*)::text AS count,count(*) FILTER (WHERE message_id IS NULL)::text AS pending,count(*) FILTER (WHERE message_id IS NULL AND room_id=$2)::text AS room_pending FROM attachments WHERE owner_id=$1", [this.ownerId, roomId])).rows[0]!;
        if (Number(usage.bytes) + size > this.quotaBytes || Number(usage.count) >= 4096 || Number(usage.pending) >= 64 || Number(usage.room_pending) >= 8) throw new DomainError('attachment_storage_limit', 409);
        await client.query('INSERT INTO attachments(id,owner_id,room_id,filename,media_type,size,storage_key,direction,run_id,upload_key,assistant) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [id, this.ownerId, roomId, name, 'application/octet-stream', size, key, output?'out':'in',output?.runId??null,output?.uploadKey??null,stamp()]);
        await client.query('COMMIT'); reserved = true;
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
      const file = {key, ownerId: this.ownerId, roomId};
      const saved = await this.storage.put(file, body, size, name);
      const result = await this.pool.query<Row>("UPDATE attachments SET state='ready',sha256=$3,media_type=$4 WHERE id=$1 AND owner_id=$2 RETURNING *", [id, this.ownerId, saved.sha256, saved.mediaType]);
      return attachmentView(result.rows[0]!);
    } catch (error) {
      if (reserved) {
        await this.storage.remove({key, ownerId: this.ownerId, roomId}).catch(() => {});
        await this.pool.query('DELETE FROM attachments WHERE id=$1 AND owner_id=$2 AND message_id IS NULL', [id, this.ownerId]).catch(() => {});
      }
      throw error;
    } finally { this.active--; }
  }
  async get(id: string, roomId?: string) {
    const row = (await this.pool.query<Row>("SELECT a.* FROM attachments a JOIN rooms r ON r.id=a.room_id WHERE a.id=$1 AND a.owner_id=$2 AND r.owner_id=$2 AND a.state='ready'", [id, this.ownerId])).rows[0];
    if (!row || (roomId && row.room_id !== roomId)) throw new DomainError('attachment_not_found', 404);
    return {attachment: attachmentView(row), file: {key: String(row.storage_key), ownerId: this.ownerId, roomId: String(row.room_id)}};
  }
  async bytes(id: string, roomId?: string) {
    const {attachment, file} = await this.get(id, roomId);
    try { return {attachment, bytes: await this.storage.read(file, attachment.size, attachment.sha256)}; }
    catch { throw new DomainError('attachment_unavailable', 503); }
  }
  async listPending(roomId: string) {
    const ownerRoom = await this.pool.query('SELECT id FROM rooms WHERE id=$1 AND owner_id=$2', [roomId, this.ownerId]);
    if (!ownerRoom.rowCount) throw new DomainError('room_not_found', 404);
    const rows = await this.pool.query<Row>("SELECT * FROM attachments WHERE room_id=$1 AND owner_id=$2 AND message_id IS NULL AND direction='in' AND run_id IS NULL AND state='ready' AND assistant IS NOT DISTINCT FROM $3::jsonb ORDER BY created_at,id", [roomId, this.ownerId, stamp()]);
    return rows.rows.map(attachmentView);
  }
  async expirePending() {
    const rows = await this.pool.query<{id: string}>("SELECT id FROM attachments WHERE owner_id=$1 AND message_id IS NULL AND state='ready' AND created_at < now()-interval '24 hours'", [this.ownerId]);
    for (const row of rows.rows) {
      try { await this.removePending(row.id); }
      catch (error) { if (!(error instanceof DomainError && error.status === 409)) throw error; }
    }
  }
  async download(id: string) {
    if (this.downloads >= 4) throw new DomainError('download_busy', 429);
    this.downloads++;
    let released = false; let timer: ReturnType<typeof setTimeout> | undefined;
    const release = () => { if (!released) { released = true; this.downloads--; if (timer) clearTimeout(timer); } };
    try {
      const {attachment, bytes} = await this.bytes(id); let offset = 0;
      const body = new ReadableStream<Uint8Array>({
        start(controller) { timer = setTimeout(() => { release(); controller.error(new Error('Download timed out')); }, 120000).unref(); },
        pull(controller) { if (offset >= bytes.length) { release(); controller.close(); return; } controller.enqueue(bytes.subarray(offset, offset + 65536)); offset += 65536; },
        cancel() { release(); }
      });
      return {attachment, body};
    } catch (error) { release(); throw error; }
  }
  async removePending(id: string) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const row = (await client.query<{storage_key: string; room_id: string}>("SELECT storage_key,room_id FROM attachments WHERE id=$1 AND owner_id=$2 AND message_id IS NULL AND state='ready' FOR UPDATE", [id, this.ownerId])).rows[0];
      if (!row) throw new DomainError('attachment_not_removable', 409);
      await this.storage.remove({key: row.storage_key, ownerId: this.ownerId, roomId: row.room_id});
      await client.query('DELETE FROM attachments WHERE id=$1', [id]);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
  // Called once before the single server process starts accepting uploads.
  async recover() {
    const result = await this.pool.query<{storage_key: string; room_id: string}>("DELETE FROM attachments WHERE owner_id=$1 AND message_id IS NULL AND state='uploading' RETURNING storage_key,room_id", [this.ownerId]);
    for (const row of result.rows) await this.storage.remove({key: row.storage_key, ownerId: this.ownerId, roomId: row.room_id});
    await this.expirePending();
  }
}
