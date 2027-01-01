// SPDX-License-Identifier: AGPL-3.0-only
'use strict';
// Synthetic test origin only. The test driver supplies the two independent pipes.
if (window.top !== window || window.opener || document.hidden || !isSecureContext) {
  throw new Error('unsupported');
}
const worker = new Worker('worker.js');
let closed = false;
function finish(ok) {
  if (closed) return;
  closed = true;
  worker.terminate();
  document.body.textContent = ok ? 'passed' : 'failed';
}
worker.onerror = () => finish(false);
addEventListener('pagehide', () => finish(false));
document.addEventListener('visibilitychange', () => { if (document.hidden) finish(false); });
setTimeout(() => finish(false), 18000);
window.deliver = (kind, bytes) => {
  if (!closed) worker.postMessage({kind, data: Uint8Array.from(bytes)});
};
worker.onmessage = ({data: {kind, data}}) => {
  if (closed) return;
  if (kind === 'control') window.exchangePin([...data]).catch(() => finish(false));
  else if (kind === 'wire') window.forward([...data]).catch(() => finish(false));
  else finish(kind === 'passed');
};
