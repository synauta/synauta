import type { WebPushSettings } from '@synauta/contracts';
import { api } from './api.js';

let operation: Promise<unknown> = Promise.resolve();
let generation = 0;
let suspended = false;
const BARRIER = 'synauta:push-lifecycle';
function barrier() { return localStorage.getItem(BARRIER) ?? ''; }
function invalidate(blocked: boolean) { generation++; try { localStorage.setItem(BARRIER, `${blocked ? 'blocked' : 'active'}:${crypto.randomUUID()}`); } catch { /* Push setup fails closed when shared storage is unavailable; logout must still work. */ } }
export function resumePush() { suspended = false; invalidate(false); }
function exclusive<T>(work: () => Promise<T>): Promise<T> {
  const locked = async (): Promise<T> => navigator.locks ? await navigator.locks.request(BARRIER, work) : await work();
  const result = operation.then(locked, locked); operation = result.catch(() => {}); return result;
}

export const supportsPush = () => window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && 'locks' in navigator;
export function notificationRoom(hash: string): string | null {
  return /^#room=([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.exec(hash)?.[1] ?? null;
}
export function applicationKey(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), character => character.charCodeAt(0));
}
function matchesKey(subscription: PushSubscription, key: string) {
  const existing = subscription.options.applicationServerKey;
  return existing !== null && [...new Uint8Array(existing)].join(',') === [...applicationKey(key)].join(',');
}
export async function pushRegistration() {
  await navigator.serviceWorker.register('/sw.js');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([navigator.serviceWorker.ready, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Service worker unavailable')), 5000); })]);
  } finally { clearTimeout(timer); }
}
async function save(subscription: PushSubscription, publicKey: string) {
  await api('/v1/push/subscription', 'POST', {publicKey, subscription: subscription.toJSON()});
}
async function removeSubscription() {
  if (!supportsPush()) return;
  const registration = await navigator.serviceWorker.getRegistration('/');
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;
  // Remove queued server deliveries before invalidating the browser's capability URL.
  await api('/v1/push/subscription', 'DELETE', {endpoint: subscription.endpoint});
  await subscription.unsubscribe();
}
export function disablePush() { invalidate(false); return exclusive(removeSubscription); }
export function signOutWithPush(): Promise<boolean> {
  suspended = true; invalidate(true);
  return exclusive(async () => {
    let removed = true;
    try { await removeSubscription(); }
    catch {
      removed = false;
      try { const registration = await navigator.serviceWorker?.getRegistration('/'); await (await registration?.pushManager.getSubscription())?.unsubscribe(); } catch { /* Session revocation remains required even if the browser cannot unsubscribe. */ }
    }
    await api('/auth/logout', 'POST');
    return removed;
  });
}
export function syncPush(settings: WebPushSettings): Promise<boolean> { const started = generation; const shared = barrier(); return exclusive(async () => {
  if (suspended || started !== generation || shared !== barrier() || shared.startsWith('blocked:') || !supportsPush() || Notification.permission !== 'granted') return false;
  const registration = await pushRegistration();
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) return false;
  if (!settings.enabled || !settings.publicKey || !matchesKey(subscription, settings.publicKey)) { await removeSubscription(); return false; }
  await save(subscription, settings.publicKey); return true;
}); }
export async function enablePush(settings: WebPushSettings, registration: ServiceWorkerRegistration) {
  if (suspended || !settings.enabled || !settings.publicKey) throw new Error('Push unavailable');
  const started = generation; const shared = barrier();
  if (shared.startsWith('blocked:')) return false;
  // Called directly by a click handler: iOS requires a user gesture for permission.
  const permission = await Notification.requestPermission();
  if (permission !== 'granted' || suspended || started !== generation || shared !== barrier()) return false;
  const publicKey = settings.publicKey;
  return exclusive(async () => {
    if (suspended || started !== generation || shared !== barrier()) return false;
    const subscription = await registration.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: applicationKey(publicKey)});
    try { await save(subscription, publicKey); }
    catch (error) { await subscription.unsubscribe(); throw error; }
    return true;
  });
}
