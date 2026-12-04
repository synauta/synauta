// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
// Retirement worker for clients with a previously installed Synauta PWA.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  try { await (await self.registration.pushManager.getSubscription())?.unsubscribe(); } catch { /* Independent best effort. */ }
  try { for (const key of await caches.keys()) if (key.startsWith('synauta-')) { try { await caches.delete(key); } catch { /* Continue. */ } } } catch { /* Storage may be unavailable. */ }
  try { await self.registration.unregister(); } finally { await self.clients.claim(); }
})()));

self.addEventListener('message', event => { if(event.data?.type === 'SKIP_WAITING') void self.skipWaiting(); });
