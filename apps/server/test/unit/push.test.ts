import { createECDH, randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, chmod, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { generateRequestDetails } from 'web-push';
import { expect, it } from 'vitest';
import { PushRegistration } from '@synauta/contracts';
import { loadPushConfig, validPushEndpoint, validPushSubscription } from '../../src/push-config.js';

it('accepts only known HTTPS browser push destinations and valid curve keys', () => {
  const key = createECDH('prime256v1'); key.generateKeys();
  const subscription = {endpoint: 'https://fcm.googleapis.com/fcm/send/synthetic', keys: {p256dh: key.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url')}};
  expect(validPushSubscription(subscription)).toBe(true);
  for (const endpoint of ['http://fcm.googleapis.com/send/x', 'https://127.0.0.1/x', 'https://localhost/x', 'https://169.254.169.254/x', 'https://fcm.googleapis.com.evil.invalid/x', 'https://fcm.googleapis.com:4000/x', 'https://user@web.push.apple.com/x', 'https://fcm.googleapis.com/x#fragment', 'https://arbitrary.example.invalid/x']) expect(validPushEndpoint(endpoint)).toBe(false);
  for (const endpoint of ['https://web.push.apple.com/synthetic', 'https://updates.push.services.mozilla.com/wpush/v2/synthetic', 'https://wns2-example.notify.windows.com/w/?token=synthetic']) expect(validPushEndpoint(endpoint)).toBe(true);
  expect(validPushSubscription({...subscription, keys: {...subscription.keys, p256dh: 'a'.repeat(87)}})).toBe(false);
  expect(PushRegistration.safeParse({publicKey: key.getPublicKey().toString('base64url'), subscription: {...subscription, extra: 'rejected'}}).success).toBe(false);
});

it('creates private stable VAPID files, refuses overwrite and fails closed without disclosing contents', async () => {
  const root = await mkdtemp(join(tmpdir(), 'synauta-push-test-'));
  const directory = join(root, 'push'); const file = join(directory, 'push.json');
  try {
    expect(loadPushConfig(undefined)).toBeUndefined();
    await mkdir(directory); // A disabled Compose install can already have an empty mount directory.
    execFileSync(process.execPath, ['scripts/setup-push.mjs', '--subject', 'https://example.invalid/contact', '--directory', directory]);
    const config = loadPushConfig(file)!;
    expect(config.subject).toBe('https://example.invalid/contact');
    const before = await readFile(join(directory, 'private-key'), 'utf8');
    expect(() => execFileSync(process.execPath, ['scripts/setup-push.mjs', '--subject', 'https://example.invalid/contact', '--directory', directory], {stdio: 'pipe'})).toThrow();
    expect(await readFile(join(directory, 'private-key'), 'utf8')).toBe(before);
    const browser = createECDH('prime256v1'); browser.generateKeys();
    const encrypted = generateRequestDetails({endpoint: 'https://fcm.googleapis.com/fcm/send/synthetic', keys: {p256dh: browser.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url')}}, 'Synthetic private payload', {vapidDetails: config, contentEncoding: 'aes128gcm'});
    expect(encrypted.headers['Content-Encoding']).toBe('aes128gcm');
    expect(encrypted.body?.includes(Buffer.from('Synthetic private payload'))).toBe(false);
    if (process.platform !== 'win32') {
      await chmod(join(directory, 'private-key'), 0o644);
      expect(() => loadPushConfig(file)).toThrow('Push configuration unavailable or invalid');
      await chmod(join(directory, 'private-key'), 0o600);
    }
    await writeFile(join(directory, 'private-key'), 'synthetic-confidential-invalid-key');
    expect(() => loadPushConfig(file)).toThrow('Push configuration unavailable or invalid');
    await writeFile(join(directory, 'private-key'), before);
    const mismatch = createECDH('prime256v1'); mismatch.generateKeys();
    await writeFile(file, JSON.stringify({subject: config.subject, publicKey: mismatch.getPublicKey().toString('base64url'), privateKeyFile: 'private-key'}));
    expect(() => loadPushConfig(file)).toThrow('Push configuration unavailable or invalid');
  } finally { await rm(root, {recursive: true, force: true}); }
});
