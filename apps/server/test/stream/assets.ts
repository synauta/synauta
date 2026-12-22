// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import type { BrowserAuth } from '../../src/browser-auth.js';
import type { Scope } from '../../src/control/access.js';

export function assets(auth: BrowserAuth, where: Scope, relay: string) {
  if (new URL(relay).origin !== relay || !relay.startsWith('wss://') ||
      new URL(relay).hostname === new URL(auth.origin).hostname) throw Error('isolated origin required');
  const read = (file: string) => readFileSync('tools/inner/'+file);
  const files = new Map([
    ['/',Buffer.from(`<!doctype html><meta name="viewport" content="width=device-width">
      <title>Synthetic viewer</title><p></p><strong></strong><output>Waiting</output>
      <button id="open" disabled>Open</button><button id="cancel">Cancel</button>
      <script src="/connected.js"></script>`)],
    ['/connected.js',read('viewer/connected.js')],
    ['/worker.js',Buffer.concat([Buffer.from('self.connected=true;\n'),read('viewer/worker.js')])],
    ['/wasm_exec.js',read('dist/wasm_exec.js')],
    ['/viewer.wasm',read('dist/viewer.wasm')]
  ]);
  return (path: string, request: Request) => {
    let body: Buffer | undefined = files.get(path);
    if (path === '/bootstrap') {
      const session = auth.session(request);
      if (!session || request.headers.get('sec-fetch-site') !== 'same-origin') return;
      body = Buffer.from(JSON.stringify({where, relay, csrf:session.csrf}));
    }
    if (!body) return;
    const sources = path === '/worker.js' ? "'self' 'wasm-unsafe-eval'" : "'self'";
    return {body,headers:{
      'Content-Type': path === '/' ? 'text/html; charset=utf-8' : path === '/bootstrap' ? 'application/json' :
        path.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
      'Content-Security-Policy': `default-src 'none'; script-src ${sources}; worker-src 'self'; `+
        `connect-src 'self' wss://${new URL(auth.origin).host} ${relay}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      'Cross-Origin-Opener-Policy':'same-origin', 'Cross-Origin-Resource-Policy':'same-origin',
      'X-Content-Type-Options':'nosniff', 'X-Frame-Options':'DENY', 'Referrer-Policy':'no-referrer'
    }};
  };
}
