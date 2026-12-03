// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { createServer, type Server } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { EntityId, HandoffRequest, ReplyRequest, WorkReport, publicWorkSummary, type WorkReportInput, type Completion, type RemoteWork } from '@synauta/contracts';

// A session-scoped local tool endpoint, not a general Synauta credential.
export class RoomTools {
  private server: Server | undefined;
  private active: {report:(report:WorkReportInput)=>Promise<void>;reportCount:number;work: RemoteWork; requests: Completion['replyRequests']; handoffs: NonNullable<Completion['handoffs']>} | undefined;
  readonly token = randomBytes(32).toString('hex');
  url = '';
  begin(work: RemoteWork,report:(report:WorkReportInput)=>Promise<void>=async()=>{}) { this.active = {work, requests: [], handoffs: [],report,reportCount:0}; }
  finish() {const result={replyRequests:this.active?.requests ?? [],handoffs:this.active?.handoffs ?? []};this.active=undefined;return result;}
  end() {return this.finish().replyRequests;}
  async start() {
    const server = createServer(async (req, res) => {
      try {
        const supplied = Buffer.from(req.headers.authorization ?? '');
        const expected = Buffer.from('Bearer ' + this.token);
        if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected) || req.headers.origin || req.method !== 'POST' || req.url !== '/request-reply') {
          res.writeHead(403).end(); return;
        }
        const active = this.active;
        if (!active) {res.writeHead(409).end(); return;}
        const chunks: Buffer[] = []; let length = 0;
        for await (const bytes of req) { length += bytes.length; if (length > 20000) throw new Error(); chunks.push(bytes); }
        const value=z.union([WorkReport.extend({type:z.literal('work_status'),turnId:EntityId}),ReplyRequest.extend({turnId:EntityId}),HandoffRequest.extend({type:z.literal('handoff_task'),turnId:EntityId})]).parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        if(this.active!==active || value.turnId!==active.work.lease.runId)throw new Error();
        if(value.type==='work_status') {
          if(!active.work.features?.includes('work-status')||++active.reportCount>120)throw new Error();
          await active.report({state:value.state,summary:publicWorkSummary(value.summary.replaceAll(this.token,'[redacted]'))});
          res.writeHead(200,{'content-type':'application/json'}).end('{"reported":true}');return;
        }
        if(!active.work.collaborative || value.target===active.work.handle || !active.work.context.participants?.includes(value.target))throw new Error();
        if(value.type==='request_reply') {
          if(active.requests.length>=16)throw new Error();
          const {turnId: _turn,...reply}=value;void _turn;active.requests.push(reply);
        } else {
          if(!active.work.features?.includes('task-handoff') || !active.work.task)throw new Error();
          const {turnId: _turn,type: _type,...handoff}=value;void _turn;void _type;
          const prior=active.handoffs.find(h=>h.requestId===handoff.requestId);
          if(prior && JSON.stringify(prior)!==JSON.stringify(handoff))throw new Error();
          if(!prior){if(active.handoffs.length>=4)throw new Error();active.handoffs.push(handoff);}
        }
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
