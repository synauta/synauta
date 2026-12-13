// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, link, unlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { DomainError } from './errors.js';

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** Where a stored file belongs. Object storage files it under its workspace and room. */
export interface StoredFile { key: string; ownerId: string; roomId: string }
export interface AttachmentStorage {
  put(file: StoredFile, body: ReadableStream<Uint8Array>, expectedSize: number, filename: string): Promise<{sha256: string; mediaType: string}>;
  read(file: StoredFile, size: number, checksum: string): Promise<Buffer>;
  remove(file: StoredFile): Promise<void>;
}
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function checkStoredFile(file: StoredFile) {
  if (![file.key, file.ownerId, file.roomId].every(value => UUID.test(value))) throw new DomainError('invalid_storage_key');
  return file;
}
/** Reads a request body up to the expected size, hashing it, and detects its media type. */
export async function readUpload(body: ReadableStream<Uint8Array>, expectedSize: number, filename: string) {
  if (!Number.isInteger(expectedSize) || expectedSize < 0 || expectedSize > MAX_FILE_BYTES) throw new DomainError('attachment_too_large', 413);
  const reader = body.getReader(); let timedOut = false; const parts: Buffer[] = []; let size = 0;
  const timeout = setTimeout(() => { timedOut = true; void reader.cancel().catch(() => {}); }, 120000);
  try {
    while (true) {
      const next = await reader.read(); if (timedOut) throw new DomainError('attachment_upload_timeout', 408); if (next.done) break;
      size += next.value.byteLength;
      if (size > expectedSize || size > MAX_FILE_BYTES) throw new DomainError('attachment_size_mismatch', 413);
      parts.push(Buffer.from(next.value));
    }
  } finally { clearTimeout(timeout); await reader.cancel().catch(() => {}); }
  if (size !== expectedSize) throw new DomainError('attachment_size_mismatch');
  const data = Buffer.concat(parts, size);
  return {data, sha256: createHash('sha256').update(data).digest('hex'), mediaType: detectMedia(data.subarray(0, 512), filename)};
}
export function safeFilename(name: string) {
  const value = name.normalize('NFC').split(/[\\/]/).at(-1)!.split('').map(ch => ch.charCodeAt(0) < 32 || (ch.charCodeAt(0) >= 127 && ch.charCodeAt(0) <= 159) ? '_' : ch).join('').trim();
  if (!value || value === '.' || value === '..' || value.length > 255) throw new DomainError('invalid_filename');
  return value;
}
export function detectMedia(bytes: Uint8Array, filename: string) {
  const b = Buffer.from(bytes);
  if (b.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (b.length >= 3 && b[0] === 255 && b[1] === 216 && b[2] === 255) return 'image/jpeg';
  if (['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('ascii'))) return 'image/gif';
  if (b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (/\.(txt|md|csv|json|ya?ml|log)$/i.test(filename) && !b.includes(0)) return 'text/plain';
  return 'application/octet-stream';
}
export class LocalAttachmentStorage implements AttachmentStorage {
  private readonly root: string;
  constructor(root: string) { this.root = resolve(root); }
  // Local files stay flat, named by key, as before object storage existed.
  private path(key: string) {
    if (!UUID.test(key)) throw new DomainError('invalid_storage_key');
    return join(this.root, key);
  }
  async put({key}: StoredFile, body: ReadableStream<Uint8Array>, expectedSize: number, filename: string) {
    if (!Number.isInteger(expectedSize) || expectedSize < 0 || expectedSize > MAX_FILE_BYTES) throw new DomainError('attachment_too_large', 413);
    const destination = this.path(key);
    await mkdir(this.root, {recursive: true, mode: 0o700});
    const temporary = destination + '.part';
    const file = await open(temporary, 'wx', 0o600);
    const reader = body.getReader(); let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; void reader.cancel().catch(() => {}); }, 120000);
    const hash = createHash('sha256'); let size = 0; const prefix: Buffer[] = []; let prefixSize = 0;
    try {
      while (true) {
        const next = await reader.read(); if (timedOut) throw new DomainError('attachment_upload_timeout', 408); if (next.done) break;
        size += next.value.byteLength;
        if (size > expectedSize || size > MAX_FILE_BYTES) throw new DomainError('attachment_size_mismatch', 413);
        if (prefixSize < 512) { const part = Buffer.from(next.value.subarray(0, 512 - prefixSize)); prefix.push(part); prefixSize += part.length; }
        hash.update(next.value); await file.writeFile(next.value);
      }
      if (size !== expectedSize) throw new DomainError('attachment_size_mismatch');
      await file.sync(); await file.close();
      await link(temporary, destination); // Never replace an existing object.
      return {sha256: hash.digest('hex'), mediaType: detectMedia(Buffer.concat(prefix), filename)};
    } finally { clearTimeout(timeout); await reader.cancel().catch(() => {}); await file.close().catch(() => {}); await unlink(temporary).catch(() => {}); }
  }
  async read({key}: StoredFile, size: number, checksum: string) {
    if (size < 0 || size > MAX_FILE_BYTES) throw new DomainError('attachment_unavailable', 503);
    const file = await open(this.path(key), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await file.stat(); if (!stat.isFile() || stat.size !== size) throw new DomainError('attachment_unavailable', 503);
      const data = await file.readFile();
      if (data.length !== size || createHash('sha256').update(data).digest('hex') !== checksum) throw new DomainError('attachment_unavailable', 503);
      return data;
    } finally { await file.close(); }
  }
  async remove({key}: StoredFile) { for (const file of [this.path(key), this.path(key) + '.part']) await unlink(file).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }); }
}

/** The storage the server uses: ATTACHMENT_STORAGE=local (default, ATTACHMENTS_DIR) or s3 (S3_* settings). */
export async function configuredStorage(env: NodeJS.ProcessEnv): Promise<AttachmentStorage> {
  const kind = (env.ATTACHMENT_STORAGE ?? 'local').trim().toLowerCase();
  if (kind === 'local') return new LocalAttachmentStorage(env.ATTACHMENTS_DIR ?? '.local/attachments');
  if (kind !== 's3') throw new Error('ATTACHMENT_STORAGE must be local or s3');
  const {S3AttachmentStorage, s3Config} = await import('./s3-storage.js');
  return new S3AttachmentStorage(s3Config(env));
}
