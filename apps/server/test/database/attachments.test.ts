// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { applyMigrations } from '../../src/database.js';
import { RoomStore } from '../../src/store.js';
import { AttachmentService } from '../../src/attachments.js';
import { LocalAttachmentStorage } from '../../src/attachment-storage.js';
import { createApp } from '../../src/app.js';
import { markdownExport } from '../../src/export.js';
import { buildContext } from '../../src/context.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8});
const dirs: string[] = []; let root: string; let store: RoomStore; let files: AttachmentService;
const stream = (bytes: Buffer) => new ReadableStream<Uint8Array>({start(c) { c.enqueue(bytes); c.close(); }});
const token = 'b'.repeat(64); const auth = {authorization: `Bearer ${token}`};
beforeAll(async () => { await applyMigrations(pool); });
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'synauta-attachment-')); dirs.push(root);
  const owner = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Attachment test',$1) RETURNING id", [randomUUID()]);
  store = new RoomStore(pool, owner.rows[0]!.id); files = new AttachmentService(pool, store.ownerId, new LocalAttachmentStorage(root));
});
afterAll(async () => { await pool.end(); await Promise.all(dirs.map(p => rm(p, {recursive: true, force: true}))); });
const upload = async (room: string, name = 'note.txt', bytes = Buffer.from('Synthetic file content')) => files.upload(room, name, bytes.length, stream(bytes));
it('atomically links files once and retains references after restart and idempotent message replay', async () => {
  const room = await store.createRoom({title: 'Files'}); const file = await upload(room.id);
  const messages = await Promise.all([store.postMessage(room.id, 'Read this', 'same-key', [file.id]), store.postMessage(room.id, 'Read this', 'same-key', [file.id])]);
  expect(messages.map(m => m.replayed).sort()).toEqual([false, true]);
  expect(messages[0]!.message.attachments[0]).toMatchObject({id: file.id, messageId: messages[0]!.message.id});
  store = new RoomStore(pool, store.ownerId);
  expect((await store.history(room.id)).messages).toHaveLength(1);
  expect((await store.history(room.id)).messages[0]!.attachments[0]!.sha256).toBe(file.sha256);
  await expect(store.postMessage(room.id, 'Read this', 'same-key', [])).rejects.toMatchObject({code: 'idempotency_conflict'});
  await expect(files.removePending(file.id)).rejects.toMatchObject({code: 'attachment_not_removable'});
  const snap = await store.exportSnapshot(room.id); const exported = markdownExport(snap.room, snap.participants, snap.messages, snap.runs).markdown;
  expect(exported).toContain(file.id); expect(exported).toContain(file.sha256); expect(exported).not.toContain('Synthetic file content');
  expect(markdownExport(snap.room, snap.participants, snap.messages, snap.runs).markdown).toBe(exported);
});
it('rejects cross-room and cross-owner attachment use without adding any message', async () => {
  const first = await store.createRoom({title: 'First'}); const second = await store.createRoom({title: 'Second'}); const file = await upload(first.id);
  await expect(store.postMessage(second.id, 'Wrong room', 'wrong', [file.id])).rejects.toMatchObject({code: 'attachment_unavailable'});
  await expect(files.get(file.id, second.id)).rejects.toMatchObject({status: 404});
  const other = new AttachmentService(pool, randomUUID(), new LocalAttachmentStorage(root));
  await expect(other.get(file.id)).rejects.toMatchObject({status: 404});
  await expect(other.upload(first.id, 'x', 1, stream(Buffer.from('x')))).rejects.toMatchObject({status: 404});
  expect((await store.history(second.id)).messages).toEqual([]);
});
it('reserves quota across concurrent uploads and releases it after a failed stream', async () => {
  const room = await store.createRoom({title: 'Quota'});
  const limited = new AttachmentService(pool, store.ownerId, new LocalAttachmentStorage(root), 100);
  const values = await Promise.allSettled([limited.upload(room.id, 'a.txt', 70, stream(Buffer.alloc(70))), limited.upload(room.id, 'b.txt', 70, stream(Buffer.alloc(70)))]);
  expect(values.filter(v => v.status === 'fulfilled')).toHaveLength(1);
  expect(values.filter(v => v.status === 'rejected')).toHaveLength(1);
  const ok = values.find(v => v.status === 'fulfilled'); if (ok?.status !== 'fulfilled') throw new Error('Missing success');
  await limited.removePending(ok.value.id);
  await expect(limited.upload(room.id, 'bad.txt', 20, stream(Buffer.alloc(21)))).rejects.toMatchObject({code: 'attachment_size_mismatch'});
  expect(await readdir(root)).toEqual([]);
  expect((await limited.upload(room.id, 'valid.txt', 100, stream(Buffer.alloc(100)))).size).toBe(100);
  expect(await limited.usage()).toEqual({usedBytes: 100, limitBytes: 100, files: 1});
  expect(new AttachmentService(pool, store.ownerId, new LocalAttachmentStorage(root)).quotaBytes).toBe(2 * 1024 * 1024 * 1024);
});
it('checks room limits again at message commit and detects changed bytes before download', async () => {
  const room = await store.createRoom({title: 'Limits'}); const file = await upload(room.id, 'large.txt', Buffer.alloc(2 * 1024 * 1024, 65));
  await store.updateRoom(room.id, {limits: {...room.limits, maxAttachmentMb: 1}});
  await expect(store.postMessage(room.id, 'Too large now', 'limit', [file.id])).rejects.toMatchObject({status: 413});
  await expect(upload(room.id, 'oversized.bin', Buffer.alloc(1024 * 1024 + 1))).rejects.toMatchObject({status: 413});
  const saved = await files.get(file.id); await writeFile(join(root, saved.file.key), 'corrupted');
  await expect(files.bytes(file.id)).rejects.toMatchObject({code: 'attachment_unavailable'});
});
it('authenticates upload/download and forces active content to a safe download', async () => {
  const room = await store.createRoom({title: 'HTTP'});
  const app = createApp({ownerToken: token, ready: async () => {}, store, attachments: files});
  const path = `/v1/rooms/${room.id}/attachments`;
  const uploadRequest = {method: 'POST', headers: {...auth, 'x-synauta-filename': encodeURIComponent('diagram.svg'), 'x-synauta-file-size': '6'}, body: '<svg/>'};
  expect((await app.request(path, {...uploadRequest, headers: {}})).status).toBe(401);
  const result = await app.request(path, uploadRequest); expect(result.status).toBe(200);
  const file = await result.json() as {id: string; mediaType: string}; expect(file.mediaType).toBe('application/octet-stream');
  expect((await app.request(`/v1/attachments/${file.id}`)).status).toBe(401);
  const download = await app.request(`/v1/attachments/${file.id}?preview=1`, {headers: auth});
  expect(download.headers.get('content-disposition')).toContain('attachment;');
  expect(download.headers.get('content-type')).toBe('application/octet-stream');
  expect(download.headers.get('cache-control')).toBe('no-store'); expect(download.headers.get('x-content-type-options')).toBe('nosniff');
  expect(await download.text()).toBe('<svg/>');
});
it('keeps attachment references and hashes in context without copying file bytes into snapshots', async () => {
  const room = await store.createRoom({title: 'Vision'});
  const png = Buffer.from([137,80,78,71,13,10,26,10,1,2,3]);
  const image = await upload(room.id, 'image.png', png); const text = await upload(room.id, 'data.txt', Buffer.from('ATTACHMENT_CONTENT_MARKER'));
  const pdf = await upload(room.id, 'file.pdf', Buffer.from('%PDF-synthetic'));
  const post = await store.postMessage(room.id, 'Review files', 'context', [image.id,text.id,pdf.id]);
  const context = buildContext(room.title, 1, [post.message], post.message, room.limits);
  expect(context.messages[0]!.attachments).toHaveLength(3);
  expect(JSON.stringify(context)).not.toContain(png.toString('base64')); expect(JSON.stringify(context)).not.toContain('ATTACHMENT_CONTENT_MARKER');
  expect(createHash('sha256').update(png).digest('hex')).toBe(image.sha256);
});
it('recovers unfinished uploads and expires abandoned files while preserving attached files', async () => {
  const room = await store.createRoom({title: 'Recovery'}); const attached = await upload(room.id); await store.postMessage(room.id, 'Keep', 'keep', [attached.id]);
  const abandoned = await upload(room.id); const abandonedKey = (await files.get(abandoned.id)).file.key;
  await pool.query("UPDATE attachments SET created_at=now()-interval '25 hours' WHERE owner_id=$1", [store.ownerId]);
  const unfinishedKey = randomUUID(); await writeFile(join(root, unfinishedKey)+'.part', 'partial');
  await pool.query("INSERT INTO attachments(owner_id,room_id,filename,media_type,size,storage_key) VALUES ($1,$2,'unfinished','application/octet-stream',7,$3)", [store.ownerId,room.id,unfinishedKey]);
  await files.recover();
  expect((await files.bytes(attached.id)).bytes.toString()).toBe('Synthetic file content');
  await expect(files.get(abandoned.id)).rejects.toMatchObject({status:404});
  expect(await readdir(root)).not.toContain(abandonedKey); expect(await readdir(root)).not.toContain(unfinishedKey+'.part');
});

it('recovers pending uploads per owner and expires them during a later upload without restarting', async () => {
  const room = await store.createRoom({title: 'Pending recovery'});
  const saved = await upload(room.id); await store.postMessage(room.id, 'Keep forever', 'keep-linked', [saved.id]);
  for (let i=0;i<8;i++) await upload(room.id, `pending-${i}.txt`);
  expect(await files.listPending(room.id)).toHaveLength(8);
  await expect(upload(room.id)).rejects.toMatchObject({code:'attachment_storage_limit'});
  const other = new AttachmentService(pool, randomUUID(), new LocalAttachmentStorage(root));
  await expect(other.listPending(room.id)).rejects.toMatchObject({status:404});
  await pool.query("UPDATE attachments SET created_at=now()-interval '25 hours' WHERE owner_id=$1", [store.ownerId]);
  const next = await upload(room.id, 'new.txt');
  expect((await files.listPending(room.id)).map(file => file.id)).toEqual([next.id]);
  expect((await files.bytes(saved.id)).bytes.toString()).toBe('Synthetic file content');
  expect(await readdir(root)).toHaveLength(2);
});
it('bounds simultaneous buffered downloads and releases capacity after cancellation', async () => {
  const room = await store.createRoom({title:'Download pressure'});
  const file = await upload(room.id, 'large.bin', Buffer.alloc(200000, 65));
  const downloads = await Promise.all(Array.from({length:4}, () => files.download(file.id)));
  await expect(files.download(file.id)).rejects.toMatchObject({code:'download_busy'});
  await downloads[0]!.body.cancel();
  const next = await files.download(file.id);
  expect(await new Response(next.body).arrayBuffer()).toHaveProperty('byteLength', 200000);
  await Promise.all(downloads.slice(1).map(value => value.body.cancel()));
});
