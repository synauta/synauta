import { createECDH, ECDH } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from '@hono/zod-openapi';
import type { WebPushSubscription } from '@synauta/contracts';

export interface PushConfig { subject: string; publicKey: string; privateKey: string }
const FileConfig = z.strictObject({subject: z.string().max(512), publicKey: z.string().regex(/^[A-Za-z0-9_-]{87}$/), privateKeyFile: z.string().min(1)});
export function loadPushConfig(file: string | undefined): PushConfig | undefined {
  if (!file) return undefined;
  try {
    const parsed = FileConfig.parse(JSON.parse(readFileSync(file, 'utf8')));
    const subject = new URL(parsed.subject);
    if (!['mailto:', 'https:'].includes(subject.protocol) || subject.username || subject.password || subject.hash || subject.search || !subject.pathname || /\s/.test(parsed.subject)) throw new Error('Invalid subject');
    const path = resolve(dirname(file), parsed.privateKeyFile);
    if (!statSync(path).isFile() || (process.platform !== 'win32' && (statSync(path).mode & 0o077) !== 0)) throw new Error('Private file required');
    const privateKey = readFileSync(path, 'utf8').trim();
    if (!/^[A-Za-z0-9_-]{43}$/.test(privateKey)) throw new Error('Invalid key');
    const key = createECDH('prime256v1'); key.setPrivateKey(Buffer.from(privateKey, 'base64url'));
    if (key.getPublicKey().toString('base64url') !== parsed.publicKey) throw new Error('Key mismatch');
    return {subject: parsed.subject, publicKey: parsed.publicKey, privateKey};
  } catch { throw new Error('Push configuration unavailable or invalid'); }
}

// Browser-supplied capability URLs must never become an arbitrary server-side request.
// These are the standard Chromium, Mozilla, Apple and Windows push service hosts.
export function validPushEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash && url.pathname !== '/' &&
      (url.hostname === 'fcm.googleapis.com' || url.hostname === 'web.push.apple.com' ||
       url.hostname === 'updates.push.services.mozilla.com' || /^[a-z0-9-]+\.notify\.windows\.com$/.test(url.hostname));
  } catch { return false; }
}
export function validPushSubscription(subscription: WebPushSubscription): boolean {
  if (!validPushEndpoint(subscription.endpoint)) return false;
  try {
    const key = Buffer.from(subscription.keys.p256dh, 'base64url');
    return key.length === 65 && key[0] === 4 && Buffer.from(ECDH.convertKey(key, 'prime256v1')).equals(key) &&
      Buffer.from(subscription.keys.auth, 'base64url').length === 16;
  } catch { return false; }
}
