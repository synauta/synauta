// SPDX-License-Identifier: AGPL-3.0-only
/** Refresh immediately on return. Never queue a second poll behind a slow response. */
export function pollVisible(read: () => Promise<void>, every = 5000) {
  let busy = false;
  const refresh = async () => {
    if (busy || document.visibilityState !== 'visible') return;
    busy = true;
    try { await read(); }
    finally { busy = false; }
  };
  void refresh();
  const timer = setInterval(refresh, every);
  document.addEventListener('visibilitychange', refresh);
  return () => { clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
}
