// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:https';
import { constants } from 'node:crypto';
import { TLSSocket } from 'node:tls';
import { WebSocketServer, WebSocket } from 'ws';
import { z } from '@hono/zod-openapi';
import { RateLimit } from '../browser-auth.js';

export const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const hello = z.strictObject({connection: z.uuid(), generation: z.string().regex(/^\d{1,20}$/), isolated: z.literal(true)});
const response = z.strictObject({id: z.uuid(), value: z.unknown()});
export const deny = () => Error('browser unavailable');
export function requireControl(ok: unknown): asserts ok { if (!ok) throw deny(); }

// Only this listener can mint a peer. No forwarded certificates, connector
// credentials, caller-supplied TLS flags or generic message dispatch.
export class Direct {
  readonly #peers = new Set<Peer>();
  readonly server;
  constructor(identity: {key: Buffer; cert: Buffer; ca: Buffer}) {
    const sockets = new WebSocketServer({noServer: true, perMessageDeflate: false, maxPayload: 8192});
    this.server = createServer({...identity, requestCert: true, rejectUnauthorized: true,
      minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', secureOptions: constants.SSL_OP_NO_TICKET},
    (_, res) => res.writeHead(404).end());
    this.server.on('upgrade', (req, socket, head) => {
      const tls = req.socket;
      if (!(tls instanceof TLSSocket) || !tls.authorized || tls.isSessionReused() ||
          req.url !== '/broker' || req.headers.authorization || req.headers.cookie || req.headers.origin ||
          this.#peers.size >= 128) return socket.destroy();
      const cert = tls.getPeerX509Certificate();
      if (!cert || cert.ca || !cert.keyUsage?.includes('1.3.6.1.5.5.7.3.2')) return socket.destroy();
      const pin = cert.fingerprint256.replaceAll(':', '').toLowerCase();
      sockets.handleUpgrade(req, socket, head, ws => {
        const peer = new Peer(ws, pin, Date.parse(cert.validTo));
        this.#peers.add(peer);
        ws.on('close', () => this.#peers.delete(peer));
      });
    });
  }
  match(connection: string, generation: string, pin: string) {
    const peers = [...this.#peers].filter(p => p.connection === connection && p.generation === generation &&
      p.pin === pin && p.current());
    requireControl(peers.length === 1);
    return peers[0]!;
  }
}
export class Peer {
  connection?: string;
  generation?: string;
  readonly nonce = randomUUID();
  readonly until = performance.now() + 30000;
  approved = false;
  #pending = new Map<string, (value?: unknown) => void>();
  constructor(private readonly ws: WebSocket, readonly pin: string, private readonly expires: number) {
    const rate = new RateLimit(20, 1000);
    const timer = setTimeout(() => ws.terminate(), 3000);
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      clearTimeout(timer);
      for (const finish of this.#pending.values()) finish();
    });
    ws.on('message', (bytes, binary) => {
      try {
        requireControl(!binary && rate.allow() && this.current());
        const data = JSON.parse(bytes.toString());
        if (!this.connection) {
          const info = hello.parse(data);
          clearTimeout(timer);
          this.connection = info.connection;
          this.generation = info.generation;
          ws.send(JSON.stringify({nonce: this.nonce}));
          return;
        }
        const {id, value} = response.parse(data);
        const finish = this.#pending.get(id);
        requireControl(finish);
        finish(value);
      } catch { ws.terminate(); }
    });
  }
  current() { return this.ws.readyState === WebSocket.OPEN && Date.now() < this.expires; }
  async ask<T>(command: object, schema: z.ZodType<T>): Promise<T> {
    requireControl(this.current() && this.#pending.size < 8);
    const id = randomUUID();
    const value = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => this.ws.terminate(), 2500);
      this.#pending.set(id, data => {
        clearTimeout(timer);
        this.#pending.delete(id);
        if (data === undefined) reject(deny());
        else resolve(data);
      });
      this.ws.send(JSON.stringify({id, command}));
    });
    const result = schema.safeParse(value);
    requireControl(result.success && this.current());
    return result.data;
  }
}
