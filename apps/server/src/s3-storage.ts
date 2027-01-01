// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { MAX_FILE_BYTES, checkStoredFile, readUpload } from './attachment-storage.js';
import type { AttachmentStorage, StoredFile } from './attachment-storage.js';
import { DomainError } from './errors.js';

/**
 * S3-compatible object storage (tested with MinIO). Bucket credentials stay in the
 * server: browsers and connectors download through it with the same authorization
 * as local files.
 *
 * Layout: `<prefix>/workspaces/<workspace>/rooms/<room>/files/<key>`. The prefix
 * names the environment (prod, staging, dev, test), so environments share one
 * bucket and each can be given a credential limited to its own prefix. A room's
 * files stay under the workspace that owns the room, whoever uploaded them.
 */
export interface S3Config {
  endpoint: string; bucket: string; region: string; prefix: string;
  accessKeyId: string; secretAccessKey: string; pathStyle: boolean;
}
const PREFIX = /^[a-z0-9][a-z0-9-]{0,62}$/;
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

/** Reads S3_* settings from the environment, or from the env-format file S3_CONFIG_FILE. */
export function s3Config(env: NodeJS.ProcessEnv): S3Config {
  const values: Record<string, string | undefined> = {...env};
  if (env.S3_CONFIG_FILE) {
    for (const line of readFileSync(env.S3_CONFIG_FILE, 'utf8').split('\n')) {
      const match = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (match && !line.trimStart().startsWith('#')) values[match[1]!] = match[2]!.replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  const need = (name: string) => { const value = values[name]?.trim(); if (!value) throw new Error(`${name} is required for object storage`); return value; };
  const endpoint = new URL(need('S3_ENDPOINT_URL'));
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.search || endpoint.hash || endpoint.username) throw new Error('S3_ENDPOINT_URL must be an http(s) origin');
  const config = {
    endpoint: endpoint.origin, bucket: need('S3_BUCKET'), region: values.S3_REGION?.trim() || 'us-east-1', prefix: need('S3_PREFIX'),
    accessKeyId: need('AWS_ACCESS_KEY_ID'), secretAccessKey: need('AWS_SECRET_ACCESS_KEY'),
    pathStyle: (values.S3_FORCE_PATH_STYLE ?? 'true').trim().toLowerCase() !== 'false',
  };
  if (!BUCKET.test(config.bucket)) throw new Error('S3_BUCKET is not a valid bucket name');
  if (!PREFIX.test(config.prefix)) throw new Error('S3_PREFIX must be a short lowercase name such as prod or dev');
  return config;
}

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data).digest();
// RFC 3986 encoding as Signature Version 4 requires.
const encode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase());

/** Signature Version 4 headers for one request. Exported for the published test vector. */
export function signRequest(input: {
  method: string; url: URL; headers: Record<string, string>; payloadHash: string;
  region: string; accessKeyId: string; secretAccessKey: string; now: Date;
}): Record<string, string> {
  const amzDate = input.now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = {...Object.fromEntries(Object.entries(input.headers).map(([k, v]) => [k.toLowerCase(), v.trim()])),
    host: input.url.host, 'x-amz-date': amzDate, 'x-amz-content-sha256': input.payloadHash};
  const names = Object.keys(headers).sort();
  const query = [...input.url.searchParams].map(([k, v]) => [encode(k), encode(v)] as const).sort(([a, x], [b, y]) => a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0).map(([k, v]) => `${k}=${v}`).join('&');
  const canonical = [input.method, input.url.pathname, query, ...names.map(n => `${n}:${headers[n]}`), '', names.join(';'), input.payloadHash].join('\n');
  const scope = `${day}/${input.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac('AWS4' + input.secretAccessKey, day), input.region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  return {...headers, authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`};
}

export class S3AttachmentStorage implements AttachmentStorage {
  constructor(private readonly config: S3Config, private readonly fetcher: typeof fetch = fetch) {}
  /** The object key for a file; also what `storage migrate` copies to. */
  objectKey(file: StoredFile) {
    const {key, ownerId, roomId} = checkStoredFile(file);
    return `${this.config.prefix}/workspaces/${ownerId}/rooms/${roomId}/files/${key}`;
  }
  private url(objectKey: string) {
    const path = objectKey.split('/').map(encode).join('/');
    if (this.config.pathStyle) return new URL(`${this.config.endpoint}/${this.config.bucket}/${path}`);
    const base = new URL(this.config.endpoint); base.hostname = `${this.config.bucket}.${base.hostname}`;
    return new URL(`${base.origin}/${path}`);
  }
  private async request(method: 'PUT' | 'GET' | 'HEAD' | 'DELETE', objectKey: string, body?: Buffer, headers: Record<string, string> = {}) {
    const url = this.url(objectKey);
    const signed = signRequest({method, url, headers, payloadHash: sha256(body ?? ''), region: this.config.region,
      accessKeyId: this.config.accessKeyId, secretAccessKey: this.config.secretAccessKey, now: new Date()});
    // fetch sets Host itself from the URL; it is signed with the same value.
    const sent = Object.fromEntries(Object.entries(signed).filter(([name]) => name !== 'host'));
    let response: Response;
    try { response = await this.fetcher(url, {method, headers: sent, ...(body ? {body: new Uint8Array(body)} : {}), signal: AbortSignal.timeout(120000)}); }
    catch { throw new DomainError('attachment_unavailable', 503); }
    return response;
  }
  async put(file: StoredFile, body: ReadableStream<Uint8Array>, expectedSize: number, filename: string) {
    const upload = await readUpload(body, expectedSize, filename);
    await this.write(file, upload.data, upload.sha256);
    return {sha256: upload.sha256, mediaType: upload.mediaType};
  }
  /** Stores bytes whose hash is known. The bucket never serves them directly, so no name or type is kept. */
  async write(file: StoredFile, data: Buffer, checksum: string) {
    const response = await this.request('PUT', this.objectKey(file), data, {'content-type': 'application/octet-stream', 'x-amz-meta-sha256': checksum});
    await response.body?.cancel();
    if (!response.ok) throw new DomainError('attachment_unavailable', 503);
  }
  /** The stored size and hash, or null when the object is absent. */
  async stat(file: StoredFile) {
    const response = await this.request('HEAD', this.objectKey(file));
    if (response.status === 404) return null;
    if (!response.ok) throw new DomainError('attachment_unavailable', 503);
    return {size: Number(response.headers.get('content-length')), sha256: response.headers.get('x-amz-meta-sha256')};
  }
  async read(file: StoredFile, size: number, checksum: string) {
    if (size < 0 || size > MAX_FILE_BYTES) throw new DomainError('attachment_unavailable', 503);
    const response = await this.request('GET', this.objectKey(file));
    if (!response.ok) { await response.body?.cancel(); throw new DomainError('attachment_unavailable', 503); }
    if (Number(response.headers.get('content-length')) !== size) { await response.body?.cancel(); throw new DomainError('attachment_unavailable', 503); }
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length !== size || sha256(data) !== checksum) throw new DomainError('attachment_unavailable', 503);
    return data;
  }
  async remove(file: StoredFile) {
    const response = await this.request('DELETE', this.objectKey(file));
    await response.body?.cancel();
    // Deleting an absent object succeeds; a versioned bucket keeps the old version for its retention period.
    if (!response.ok && response.status !== 404) throw new DomainError('attachment_unavailable', 503);
  }
}
