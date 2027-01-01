// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { LocalAttachmentStorage, safeFilename } from '../../src/attachment-storage.js';
import { S3AttachmentStorage, s3Config, signRequest } from '../../src/s3-storage.js';
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, {recursive:true,force:true}))); });
it('streams exact bytes, rejects length lies and traversal, and removes temporary files', async () => {
  const dir = await mkdtemp(join(tmpdir(),'synauta-storage-')); dirs.push(dir); const storage = new LocalAttachmentStorage(dir);
  const id = randomUUID(); const data = Buffer.from('first-second-third');
  const body = new ReadableStream<Uint8Array>({start(c) { c.enqueue(data.subarray(0,5)); c.enqueue(data.subarray(5,10)); c.enqueue(data.subarray(10)); c.close(); }});
  const file = {key: id, ownerId: randomUUID(), roomId: randomUUID()};
  const result = await storage.put(file,body,data.length,'note.txt');
  expect(result.mediaType).toBe('text/plain'); expect(await storage.read(file,data.length,result.sha256)).toEqual(data);
  await expect(storage.read({...file,key:'../outside'},1,'x')).rejects.toMatchObject({code:'invalid_storage_key'});
  const truncated = new ReadableStream<Uint8Array>({start(c){c.enqueue(Buffer.from('x'));c.close();}});
  await expect(storage.put({...file,key:randomUUID()},truncated,2,'bad.txt')).rejects.toMatchObject({code:'attachment_size_mismatch'});
  expect(await readdir(dir)).toEqual([id]); expect(await readFile(join(dir,id))).toEqual(data);
});
it('normalizes filenames without allowing paths or control characters', () => {
  expect(safeFilename('../../hello.txt')).toBe('hello.txt'); expect(safeFilename('C:\\folder\\hello.txt')).toBe('hello.txt');
  expect(safeFilename('a\r\nb.txt')).toBe('a__b.txt'); expect(() => safeFilename('..')).toThrow(); expect(() => safeFilename('x'.repeat(256))).toThrow();
});

it('signs requests as the published Signature Version 4 example does', () => {
  // AWS S3 documentation, "Example: GET Object" (Authenticating Requests: Using the Authorization Header).
  const headers = signRequest({method: 'GET', url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'), headers: {range: 'bytes=0-9'},
    payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', region: 'us-east-1',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', now: new Date('2013-05-24T00:00:00Z')});
  expect(headers.authorization).toBe('AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
});

it('files objects by environment, workspace and room, and refuses unsafe settings', () => {
  const env = {S3_ENDPOINT_URL: 'http://minio.test:9000', S3_BUCKET: 'synauta-bucket', S3_PREFIX: 'prod', AWS_ACCESS_KEY_ID: 'id', AWS_SECRET_ACCESS_KEY: 'secret'};
  const storage = new S3AttachmentStorage(s3Config(env));
  const file = {key: randomUUID(), ownerId: randomUUID(), roomId: randomUUID()};
  expect(storage.objectKey(file)).toBe(`prod/workspaces/${file.ownerId}/rooms/${file.roomId}/files/${file.key}`);
  expect(() => storage.objectKey({...file, roomId: '../x'})).toThrow();
  expect(() => s3Config({...env, S3_PREFIX: 'Prod/../x'})).toThrow(/S3_PREFIX/);
  expect(() => s3Config({...env, S3_PREFIX: ''})).toThrow(/S3_PREFIX/);
  expect(() => s3Config({...env, AWS_SECRET_ACCESS_KEY: undefined})).toThrow(/AWS_SECRET_ACCESS_KEY/);
});
