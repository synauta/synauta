import { afterEach, expect, it, vi } from 'vitest';
import { applicationKey, disablePush, enablePush, notificationRoom, syncPush, resumePush, signOutWithPush } from '../../apps/web/src/push-client.js';
import { setCsrf } from '../../apps/web/src/api.js';

const publicKey = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url');
const settings = {enabled: true, publicKey};
afterEach(() => { vi.unstubAllGlobals(); setCsrf(''); });
function browser(permission = 'granted') {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {getItem: (name: string) => storage.get(name) ?? null, setItem: (name: string, value: string) => storage.set(name, value)});
  resumePush();
  const unsubscribe = vi.fn(async () => true);
  const subscription = {endpoint: 'https://fcm.googleapis.com/fcm/send/synthetic', options: {applicationServerKey: applicationKey(publicKey).buffer}, toJSON: () => ({endpoint: 'https://fcm.googleapis.com/fcm/send/synthetic', keys: {p256dh: publicKey, auth: 'a'.repeat(22)}}), unsubscribe};
  const getSubscription = vi.fn(async () => subscription as typeof subscription | null);
  unsubscribe.mockImplementation(async () => { getSubscription.mockResolvedValue(null); return true; });
  const subscribe = vi.fn(async () => subscription);
  const registration = {pushManager: {getSubscription, subscribe}} as unknown as ServiceWorkerRegistration;
  const requestPermission = vi.fn(async () => permission);
  vi.stubGlobal('window', {isSecureContext: true, PushManager: {}, Notification: {}, dispatchEvent: vi.fn()});
  vi.stubGlobal('Notification', {permission, requestPermission});
  let lock: Promise<unknown> = Promise.resolve();
  const locks = {request: (_name: string, fn: () => Promise<unknown>) => { const next = lock.then(fn); lock = next.catch(() => {}); return next; }};
  vi.stubGlobal('navigator', {locks, serviceWorker: {register: vi.fn(async () => registration), ready: Promise.resolve(registration), getRegistration: vi.fn(async () => registration)}});
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ok: true}), {headers: {'content-type': 'application/json'}}));
  vi.stubGlobal('fetch', fetcher); setCsrf('synthetic-csrf');
  return {registration, fetcher, unsubscribe, getSubscription, requestPermission, subscribe};
}
it('parses only room UUID fragments and decodes the application server key', () => {
  expect(applicationKey(publicKey)).toHaveLength(65);
  expect(notificationRoom('#room=11111111-1111-4111-8111-111111111111')).toBe('11111111-1111-4111-8111-111111111111');
  for (const hash of ['#room=//evil.invalid', '#room=../auth', '#room=11111111-1111-4111-8111-111111111111&extra=x']) expect(notificationRoom(hash)).toBeNull();
});
it('never requests permission automatically and cleans up a failed enable operation', async () => {
  const app = browser('default');
  expect(await syncPush(settings)).toBe(false); expect(app.requestPermission).not.toHaveBeenCalled();
  app.requestPermission.mockResolvedValue('granted'); app.fetcher.mockResolvedValue(new Response('{"error":"unavailable"}', {status: 503}));
  const enabling = enablePush(settings, app.registration);
  expect(app.requestPermission).toHaveBeenCalledOnce();
  await expect(enabling).rejects.toMatchObject({status: 503}); expect(app.unsubscribe).toHaveBeenCalledOnce();
});
it('serializes background renewal before disabling, so logout cannot restore a removed subscription', async () => {
  const app = browser();
  const syncing = syncPush(settings);
  await vi.waitFor(() => expect(app.fetcher).toHaveBeenCalledOnce());
  const disabling = disablePush();
  expect(await syncing).toBe(true); await disabling;
  expect(app.fetcher.mock.calls.map(call => (call as unknown as [string, RequestInit])[1].method)).toEqual(['POST','DELETE']);
  expect(await syncPush(settings)).toBe(false); expect(app.fetcher).toHaveBeenCalledTimes(2);
});
it('invalidates a pending permission prompt when logout starts and still logs out if push deletion fails', async () => {
  const app = browser();
  let permit!: (value: string) => void;
  app.requestPermission.mockReturnValue(new Promise(resolve => { permit = resolve; }));
  const enabling = enablePush(settings, app.registration);
  app.fetcher.mockResolvedValueOnce(new Response('{"error":"database_unavailable"}', {status: 503}));
  const logout = signOutWithPush();
  await expect(logout).resolves.toBe(false);
  permit('granted');
  expect(await enabling).toBe(false); expect(app.subscribe).not.toHaveBeenCalled();
  expect(app.fetcher.mock.calls.map(call => (call as unknown as [string])[0])).toEqual(['/v1/push/subscription','/auth/logout']);
  expect(app.unsubscribe).toHaveBeenCalledOnce();
  expect(await syncPush(settings)).toBe(false);
});
it('removes stale VAPID subscriptions and requires a fresh explicit enable', async () => {
  const app = browser();
  expect(await syncPush({...settings, publicKey: Buffer.alloc(65, 2).toString('base64url')})).toBe(false);
  expect(app.unsubscribe).toHaveBeenCalledOnce(); expect(app.subscribe).not.toHaveBeenCalled();
});
it('coordinates logout with a pending permission prompt in a separate tab module', async () => {
  const app = browser();
  vi.resetModules();
  const otherTab = await import('../../apps/web/src/push-client.js');
  otherTab.resumePush();
  let permit!: (value: string) => void;
  app.requestPermission.mockReturnValue(new Promise(resolve => { permit = resolve; }));
  const enabling = enablePush(settings, app.registration);
  await otherTab.signOutWithPush();
  permit('granted');
  expect(await enabling).toBe(false); expect(app.subscribe).not.toHaveBeenCalled();
  expect(app.fetcher.mock.calls.map(call => (call as unknown as [string])[0])).toEqual(['/v1/push/subscription','/auth/logout']);
});
