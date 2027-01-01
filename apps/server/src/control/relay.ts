// SPDX-License-Identifier: AGPL-3.0-only
// Separate process. The only provisioning data is two ticket digests.
// No issuer, application, authentication or database dependencies.
import { createHash } from 'node:crypto';
import { createServer } from 'node:https';
import { WebSocket, WebSocketServer } from 'ws';

const capacity = 512 * 1024;
const chunk = 16384;
const outstanding = 128;
// bufferedAmount also counts WebSocket headers: at most 4 bytes for each
// outstanding chunk and 2 for the empty pairing message.
const framing = outstanding * 4 + 2;
const failed = () => Error('relay closed');

// Keep credit until BOTH local write completion and receiver acknowledgement.
// Do not retain a copy of the payload or accept a cumulative/unordered ack.
export class Direction {
  #bytes = 0;
  #pending: {size: number; written: boolean; received: boolean; until: number; timer: NodeJS.Timeout}[] = [];
  #closed = false;
  constructor(private readonly stop: () => void) {}
  close() {
    this.#closed = true;
    for (const p of this.#pending) clearTimeout(p.timer);
    this.#pending.length = 0;
  }
  #fail() {
    if (!this.#closed) { this.close(); this.stop(); }
  }
  #drain() {
    while (this.#pending.length) {
      const p = this.#pending[0]!;
      if (performance.now() >= p.until) return this.#fail();
      if (!p.written || !p.received) return;
      this.#bytes -= p.size;
      clearTimeout(p.timer);
      this.#pending.shift();
    }
  }
  ack() {
    const p = this.#pending.find(v => !v.received);
    if (!p) return this.#fail();
    p.received = true;
    this.#drain();
  }
  send(to: WebSocket, data: Buffer) {
    this.#drain();
    if (this.#closed || to.readyState !== WebSocket.OPEN || !data.length || data.length > chunk ||
        this.#bytes + data.length > capacity || to.bufferedAmount + data.length > capacity + framing ||
        this.#pending.length >= outstanding) return this.#fail();
    const p = {size: data.length, written: false, received: false, until: performance.now()+1000,
      timer: setTimeout(() => this.#fail(), 1000)};
    this.#pending.push(p);
    this.#bytes += data.length;
    to.send(data, {binary: true, compress: false}, err => {
      if (err) return this.#fail();
      p.written = true;
      this.#drain();
    });
  }
}

type Leg = 'viewer' | 'connector';
type Slot = {leg: Leg; attach(ws: WebSocket): void};
export function relay(identity: {key: Buffer; cert: Buffer}, viewerOrigin: string, host: string) {
  const origin = new URL(viewerOrigin);
  if (origin.protocol !== 'https:' || origin.origin !== viewerOrigin ||
      origin.hostname === new URL('https://' + host).hostname) throw failed();
  const server = createServer({key: identity.key, cert: identity.cert, minVersion: 'TLSv1.3'},
    (_, res) => res.writeHead(404, {'Cache-Control': 'no-store'}).end());
  const sockets = new WebSocketServer({noServer: true, perMessageDeflate: false, autoPong: false,
    maxPayload: chunk, maxFragments: 16, maxBufferedChunks: 64});
  sockets.on('headers', h => h.push('Cache-Control: no-store'));
  const tickets = new Map<string, Slot>();
  function provision(viewer: string, connector: string) {
    if (viewer === connector || tickets.size >= 256 ||
        [viewer,connector].some(k => !/^[0-9a-f]{64}$/.test(k) || tickets.has(k))) throw failed();
    const peers: Partial<Record<Leg, WebSocket>> = {};
    const until = performance.now()+3000;
    const timer = setTimeout(stop, 3000);
    const outgoing = {viewer: new Direction(stop), connector: new Direction(stop)};
    let ended = false;
    function stop() {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      tickets.delete(viewer);
      tickets.delete(connector);
      outgoing.viewer.close();
      outgoing.connector.close();
      peers.viewer?.terminate();
      peers.connector?.terminate();
    }
    function slot(leg: Leg, other: Leg): Slot {
      return {leg, attach(ws) {
        if (ended || peers[leg] || performance.now() >= until) { stop(); throw failed(); }
        peers[leg] = ws;
        ws.on('close', stop);
        let count = 0, reset = performance.now()+1000;
        ws.on('message', (data, binary) => {
          const to = peers[other];
          if (performance.now() >= reset) { count = 0; reset = performance.now()+1000; }
          if (ended || ++count > 256 || !to || !binary || !Buffer.isBuffer(data)) return stop();
          if (!data.length) outgoing[other].ack();
          else outgoing[leg].send(to, data);
        });
        if (peers[other]) {
          clearTimeout(timer);
          for (const socket of [ws, peers[other]]) socket.send(Buffer.alloc(0));
        }
      }};
    }
    tickets.set(viewer, slot('viewer','connector'));
    tickets.set(connector, slot('connector','viewer'));
    return stop;
  }
  let upgrades = 0, reset = 0;
  server.on('upgrade', (req, socket, head) => {
    const h = req.headers;
    const leg = req.url === '/viewer' ? 'viewer' : req.url === '/connector' ? 'connector' : null;
    if (performance.now() >= reset) { upgrades = 0; reset = performance.now()+1000; }
    if (!leg || req.method !== 'GET' || h.host !== host || 'cookie' in h || 'authorization' in h ||
        'proxy-authorization' in h || 'sec-websocket-protocol' in h || ++upgrades > 128 ||
        sockets.clients.size >= 256 || (leg === 'viewer' ? h.origin !== viewerOrigin : 'origin' in h))
      return socket.destroy();
    sockets.handleUpgrade(req, socket, head, ws => {
      const close = () => ws.terminate();
      const timer = setTimeout(close, 1000);
      ws.on('close', () => clearTimeout(timer));
      ws.on('error', close);
      ws.on('ping', close);
      ws.on('pong', close);
      ws.once('message', (bytes, binary) => {
        clearTimeout(timer);
        if (!binary || !Buffer.isBuffer(bytes) || bytes.length !== 32) return close();
        const key = createHash('sha256').update(bytes).digest('hex');
        bytes.fill(0);
        const slot = tickets.get(key);
        if (!slot || slot.leg !== leg) return close();
        tickets.delete(key);
        try { slot.attach(ws); } catch { close(); }
      });
    });
  });
  return {server, provision};
}
