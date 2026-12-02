// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { createServer, type Server } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { EntityId, ReplyRequest, type Completion, type RemoteWork } from '@synauta/contracts';

// A session-scoped local tool endpoint, not a general Synauta credential.
export class RoomTools {
  private server: Server | undefined;
  private active: {work: RemoteWork; requests: Completion['replyRequests']} | undefined;
  readonly token = randomBytes(32).toString('hex');
  url = '';
  begin(work: RemoteWork) { this.active = {work, requests: []}; }
  end() { const requests = this.active?.requests ?? []; this.active = undefined; return requests; }
  async start() {
    const server = createServer(async (req, res) => {
      try {
        const supplied = Buffer.from(req.headers.authorization ?? '');
        const expected = Buffer.from('Bearer ' + this.token);
        if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected) || req.headers.origin || req.method !== 'POST' || req.url !== '/request-reply') {
          res.writeHead(403).end(); return;
        }
        // Capture the current turn before reading. Cancellation/new turns cannot retarget a call.
        const active = this.active;
        if (!active || !active.work.collaborative) {res.writeHead(409).end(); return;}
        const chunks: Buffer[] = []; let length = 0;
        for await (const bytes of req) { length += bytes.length; if (length > 10000) throw new Error(); chunks.push(bytes); }
        const raw = Buffer.concat(chunks).toString('utf8');
        const {turnId, ...reply} = ReplyRequest.extend({turnId: EntityId}).parse(JSON.parse(raw));
        if (this.active !== active || active.requests.length >= 16 || reply.target === active.work.handle ||
            turnId !== active.work.lease.runId || !active.work.context.participants?.includes(reply.target)) throw new Error();
        active.requests.push(reply);
        res.writeHead(200, {'content-type': 'application/json'}).end('{"queued":true}');
      } catch { if (!res.headersSent) res.writeHead(400); res.end(); }
    });
    server.requestTimeout = 5000; server.headersTimeout = 5000;
    await new Promise<void>((accept, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', accept); });
    this.server = server;
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('Room tools unavailable');
    this.url = `http://127.0.0.1:${address.port}/request-reply`;
  }
  async close() {
    this.active = undefined;
    if (this.server) {
      this.server.closeAllConnections();
      await new Promise<void>((accept) => this.server!.close(() => accept()));
    }
  }
}
