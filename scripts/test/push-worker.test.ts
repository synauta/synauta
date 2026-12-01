import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

interface PushEvent { data: {json(): unknown}; waitUntil(promise: Promise<void>): void }
interface ClickEvent { notification: {close(): void; data: {roomId: string}}; waitUntil(promise: Promise<void>): void }
const eventId = '11111111-1111-4111-8111-111111111111';
const roomId = '22222222-2222-4222-8222-222222222222';
function worker() {
  const listeners = new Map<string, (event: PushEvent | ClickEvent) => void>();
  const showNotification = vi.fn(async () => {});
  const matchAll = vi.fn(async () => [] as {url: string; postMessage: ReturnType<typeof vi.fn>; focus: ReturnType<typeof vi.fn>}[]);
  const openWindow = vi.fn(async () => {});
  runInNewContext(readFileSync('apps/web/public/sw.js', 'utf8'), {URL, self: {location: {origin: 'https://example.invalid'}, registration: {showNotification}, clients: {matchAll, openWindow}, addEventListener: (name: string, fn: (event: PushEvent | ClickEvent) => void) => listeners.set(name, fn)}});
  const push = (data: unknown) => new Promise<void>((resolve, reject) => listeners.get('push')!({data: {json: () => data}, waitUntil: task => void task.then(resolve, reject)}));
  const click = (target: string) => new Promise<void>((resolve, reject) => listeners.get('notificationclick')!({notification: {close: vi.fn(), data: {roomId: target}}, waitUntil: task => void task.then(resolve, reject)}));
  return {push, click, showNotification, matchAll, openWindow};
}
it('shows fixed English status copy with a stable event tag and no supplied transcript data', async () => {
  const app = worker();
  for (const kind of ['succeeded', 'chain_paused', 'failed', 'interrupted']) await app.push({version: 1, eventId, roomId, kind, title: 'Private title', body: 'Private transcript', url: 'https://evil.invalid'});
  expect(app.showNotification).toHaveBeenCalledTimes(4);
  expect(JSON.stringify(app.showNotification.mock.calls)).not.toMatch(/Private|evil/);
  expect(app.showNotification).toHaveBeenCalledWith('Synauta', expect.objectContaining({tag: `synauta-${eventId}`, data: {roomId}, lang: 'en'}));
  for (const value of [null, {}, {version: 1, eventId, roomId, kind: '__proto__'}, {version: 1, eventId, roomId: '//evil.invalid', kind: 'succeeded'}]) await app.push(value);
  expect(app.showNotification).toHaveBeenCalledTimes(4);
});
it('opens only a same-origin room and focuses an existing app without reloading its draft', async () => {
  const app = worker();
  await app.click('//evil.invalid'); expect(app.openWindow).not.toHaveBeenCalled();
  await app.click(roomId); expect(app.openWindow).toHaveBeenCalledWith(`https://example.invalid/#room=${roomId}`);
  const postMessage = vi.fn(); const focus = vi.fn(async () => {});
  app.matchAll.mockResolvedValue([{url: 'https://unrelated.invalid/', postMessage: vi.fn(), focus: vi.fn()}, {url: 'https://example.invalid/', postMessage, focus}]);
  await app.click(roomId);
  expect(postMessage).toHaveBeenCalledWith({type: 'synauta:open-room', roomId}); expect(focus).toHaveBeenCalledOnce();
  expect(app.openWindow).toHaveBeenCalledOnce();
});
