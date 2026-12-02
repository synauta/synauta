// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
// Retire only Synauta's former worker and caches without permission prompts.
export async function retireBrowserFeatures() {
  try {
    if ('serviceWorker' in navigator) for (const registration of await navigator.serviceWorker.getRegistrations()) {
      const script = registration.active?.scriptURL ?? registration.waiting?.scriptURL ?? registration.installing?.scriptURL;
      if (script !== new URL('/sw.js', location.origin).href) continue;
      try { await (await registration.pushManager?.getSubscription())?.unsubscribe(); } catch { /* Independent best effort. */ }
      try { await registration.unregister(); } catch { /* Do not block other cleanup. */ }
    }
  } catch { /* Browser access remains available. */ }
  try {
    if ('caches' in window) for (const key of await caches.keys()) if (key.startsWith('synauta-')) {
      try { await caches.delete(key); } catch { /* Continue with remaining caches. */ }
    }
  } catch { /* Browser storage may be unavailable. */ }
}
