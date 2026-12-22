// SPDX-License-Identifier: AGPL-3.0-only
import { createServer } from 'node:https';
import { WebSocketServer } from 'ws';
import type { Authority } from './authority.js';

// Isolated issuer listener. Not mounted by product startup. The viewer uses
// a first message, never URL credentials, and receives no relay traffic here.
export function viewerServer(identity: {key: Buffer; cert: Buffer}, origin: string, authority: Authority,
  asset?: (path: string, request: Request) => {headers: Record<string, string>; body: Buffer} | undefined) {
  const sockets = new WebSocketServer({noServer: true, perMessageDeflate: false, maxPayload: 8192});
  const server = createServer({...identity, minVersion: 'TLSv1.3'}, async (req, res) => {
    try {
      if (req.method === 'GET' && req.headers.host === new URL(origin).host && req.url && asset) {
        const file = asset(req.url, new Request(origin + req.url, {headers: req.headers as HeadersInit}));
        if (!file) throw Error();
        res.writeHead(200, {...file.headers, 'Cache-Control': 'no-store'}).end(file.body);
        return;
      }
      if (req.method !== 'POST' || req.url?.includes('?') || req.headers.host !== new URL(origin).host) throw Error();
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 4096) throw Error();
        chunks.push(chunk);
      }
      const reply = await authority.post(new Request(origin + req.url, {method: 'POST',
        headers: req.headers as HeadersInit, body: Buffer.concat(chunks)}));
      res.writeHead(reply.status, Object.fromEntries(reply.headers)).end(await reply.text());
    } catch { res.writeHead(403, {'Cache-Control': 'no-store'}).end(); }
  });
  server.once('listening', () => {
    const sweep = setInterval(() => void authority.sweep().catch(() => {}), 60000);
    sweep.unref();
    server.once('close', () => clearInterval(sweep));
  });
  sockets.on('headers', h => h.push('Cache-Control: no-store'));
  server.on('upgrade', (req, socket, head) => {
    if (req.headers.host !== new URL(origin).host || req.url !== '/control/viewer' ||
        req.method !== 'GET' || sockets.clients.size >= 128) return socket.destroy();
    let close = () => { socket.destroy(); };
    let relay: (ticket: string) => void = () => { throw Error(); };
    let stop = () => {};
    try {
      const consume = authority.upgrade(new Request(origin + req.url, {headers: req.headers as HeadersInit}),
        {relay: ticket => relay(ticket), close: () => close(), onClose: fn => { stop = fn; }});
      sockets.handleUpgrade(req, socket, head, ws => {
        close = () => ws.terminate();
        relay = ticket => { ws.send(JSON.stringify({relay: ticket})); };
        const timer = setTimeout(close, 3000);
        ws.on('close', () => { clearTimeout(timer); stop(); });
        ws.on('error', close);
        ws.once('message', async (bytes, binary) => {
          clearTimeout(timer);
          ws.on('message', close);
          try {
            if (binary) throw Error();
            ws.send(JSON.stringify(await consume(JSON.parse(bytes.toString()))));
          } catch { close(); }
        });
      });
    } catch { close(); }
  });
  return server;
}
