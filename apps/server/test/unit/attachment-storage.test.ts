// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { LocalAttachmentStorage, safeFilename } from '../../src/attachment-storage.js';
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, {recursive:true,force:true}))); });
it('streams exact bytes, rejects length lies and traversal, and removes temporary files', async () => {
  const dir = await mkdtemp(join(tmpdir(),'synauta-storage-')); dirs.push(dir); const storage = new LocalAttachmentStorage(dir);
  const id = randomUUID(); const data = Buffer.from('first-second-third');
  const body = new ReadableStream<Uint8Array>({start(c) { c.enqueue(data.subarray(0,5)); c.enqueue(data.subarray(5,10)); c.enqueue(data.subarray(10)); c.close(); }});
  const result = await storage.put(id,body,data.length,'note.txt');
  expect(result.mediaType).toBe('text/plain'); expect(await storage.read(id,data.length,result.sha256)).toEqual(data);
  await expect(storage.read('../outside',1,'x')).rejects.toMatchObject({code:'invalid_storage_key'});
  const truncated = new ReadableStream<Uint8Array>({start(c){c.enqueue(Buffer.from('x'));c.close();}});
  await expect(storage.put(randomUUID(),truncated,2,'bad.txt')).rejects.toMatchObject({code:'attachment_size_mismatch'});
  expect(await readdir(dir)).toEqual([id]); expect(await readFile(join(dir,id))).toEqual(data);
});
it('normalizes filenames without allowing paths or control characters', () => {
  expect(safeFilename('../../hello.txt')).toBe('hello.txt'); expect(safeFilename('C:\\folder\\hello.txt')).toBe('hello.txt');
  expect(safeFilename('a\r\nb.txt')).toBe('a__b.txt'); expect(() => safeFilename('..')).toThrow(); expect(() => safeFilename('x'.repeat(256))).toThrow();
});
