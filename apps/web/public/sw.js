const CACHE = 'synauta-static-v2';
const SHELL = ['/offline.html', '/manifest.webmanifest', '/icons/icon-180.png', '/icons/icon-192.png', '/icons/icon-512.png'];
const safePath = path => SHELL.includes(path) || /^\/assets\/[A-Za-z0-9_-]+\.(js|css)$/.test(path);
function cacheable(request, response) {
  const url = new URL(request.url);
  return request.method === 'GET' && url.origin === self.location.origin && !url.search && safePath(url.pathname) && response.ok && !response.redirected && response.type === 'basic';
}
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    for (const path of SHELL) { const request = new Request(new URL(path, self.location.origin)); const response = await fetch(request); if (cacheable(request, response)) await cache.put(request, response); }
    await self.skipWaiting();
  })());
});

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const PUSH_TEXT = {
  succeeded: 'A participant replied. Open Synauta to read it.',
  chain_paused: 'A discussion reached a limit and is paused.',
  failed: 'A run failed. Open Synauta for details.',
  interrupted: 'A run was interrupted. Open Synauta before retrying.'
};
self.addEventListener('push', event => {
  event.waitUntil((async () => {
    let data;
    try { data = event.data?.json(); } catch { return; }
    if (!data || data.version !== 1 || !UUID.test(data.eventId) || !UUID.test(data.roomId) || !Object.hasOwn(PUSH_TEXT, data.kind)) return;
    await self.registration.showNotification('Synauta', {
      body: PUSH_TEXT[data.kind], tag: `synauta-${data.eventId}`, icon: '/icons/icon-192.png',
      data: {roomId: data.roomId}, lang: 'en'
    });
  })());
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const roomId = event.notification.data?.roomId;
    if (!UUID.test(roomId)) return;
    const url = new URL(`/#room=${roomId}`, self.location.origin);
    const windows = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
    for (const client of windows) {
      const current = new URL(client.url);
      if (current.origin === self.location.origin && current.pathname === '/') {
        client.postMessage({type: 'synauta:open-room', roomId}); await client.focus(); return;
      }
    }
    await self.clients.openWindow(url.href);
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => { for (const key of await caches.keys()) if (key.startsWith('synauta-static-') && key !== CACHE) await caches.delete(key); await self.clients.claim(); })());
});
self.addEventListener('fetch', event => {
  const request = event.request; const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate' && url.pathname === '/') {
    event.respondWith(fetch(request).catch(async () => (await caches.match('/offline.html')) ?? new Response('Synauta is offline. Reconnect to continue.', {status: 503, headers: {'content-type': 'text/plain'}})));
    return;
  }
  // Never intercept or cache /auth, /v1, attachment bytes or room content.
  if (url.search || !safePath(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE); const cached = await cache.match(request); if (cached) return cached;
    const response = await fetch(request);
    if (cacheable(request, response)) {
      await cache.put(request, response.clone());
      const keys = await cache.keys(); for (const old of keys.slice(0, Math.max(0, keys.length - 128))) if (!SHELL.includes(new URL(old.url).pathname)) await cache.delete(old);
    }
    return response;
  })());
});
