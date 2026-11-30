const CACHE = 'synauta-static-v1';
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
