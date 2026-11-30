import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE } from 'hono/streaming';
import { ChainView, EntityId, ErrorResponse, IdParam, ParticipantPatch, ParticipantView, RequestHeaders, RoomPatch, RoomView, RunView } from '@synauta/contracts';
import type { BrowserAuth } from './browser-auth.js';
import type { RoomStore } from './store.js';
import type { Providers } from './providers.js';
import type { RunStreams, Draft } from './live.js';
import { markdownExport } from './export.js';

const error = {description: 'Request rejected', content: {'application/json': {schema: ErrorResponse}}};
const errors = {400: error, 401: error, 403: error, 404: error, 409: error, 429: error};
const security = [{ownerBearer: []}, {browserSession: []}];
const ChainParam = z.object({id: EntityId, chain: EntityId});
const OK = z.strictObject({ok: z.literal(true)});
const json = (schema: z.ZodType) => ({description: 'Success', content: {'application/json': {schema}}});

export function registerWeb(app: OpenAPIHono, auth: BrowserAuth, deps: {store: RoomStore | undefined; providers: Providers; ownerToken: string; streams: RunStreams | undefined}) {
  app.openAPIRegistry.registerComponent('securitySchemes', 'browserSession', {type: 'apiKey', in: 'cookie', name: 'synauta_session'});
  app.use('/auth/*', bodyLimit({maxSize: 1024, onError: c => c.json({error: 'request_too_large'}, 413)}));
  app.openapi(createRoute({method: 'post', path: '/auth/login', request: {body: {required: true, content: {'application/json': {schema: z.strictObject({token: z.string().min(1).max(256)})}}}}, responses: {...errors, 200: json(z.object({csrf: z.string(), expiresAt: z.number()}))}}), c => {
    const result = auth.login(c.req.raw, c.req.valid('json').token);
    if (typeof result === 'string') return c.json({error: result}, result === 'forbidden' ? 403 : result === 'rate_limited' ? 429 : 401);
    c.header('Set-Cookie', result.cookie);
    return c.json({csrf: result.session.csrf, expiresAt: result.session.exp}, 200);
  });
  app.openapi(createRoute({method: 'get', path: '/auth/session', responses: {...errors, 200: json(z.object({csrf: z.string(), expiresAt: z.number()}))}}), c => {
    const session = auth.session(c.req.raw);
    if (!session || auth.authorize(c.req.raw)) return c.json({error: 'unauthorized'}, 401);
    return c.json({csrf: session.csrf, expiresAt: session.exp}, 200);
  });
  app.openapi(createRoute({method: 'post', path: '/auth/logout', responses: {...errors, 200: json(OK)}}), c => {
    const denied = auth.authorize(c.req.raw);
    if (denied) return c.json({error: 'forbidden'}, denied);
    c.header('Set-Cookie', auth.clearCookie()); return c.json({ok: true as const}, 200);
  });
  const {store, providers, streams} = deps;
  if (!store) return;
  app.openapi(createRoute({method: 'patch', path: '/v1/rooms/{id}', security, request: {params: IdParam, body: {required: true, content: {'application/json': {schema: RoomPatch}}}}, responses: {...errors, 200: json(RoomView)}}), async c => c.json(await store.updateRoom(c.req.valid('param').id, c.req.valid('json')), 200));
  app.openapi(createRoute({method: 'patch', path: '/v1/rooms/{id}/participants/{participant}', security, request: {params: z.object({id: EntityId, participant: EntityId}), body: {required: true, content: {'application/json': {schema: ParticipantPatch}}}}, responses: {...errors, 200: json(ParticipantView)}}), async c => {
    const p = c.req.valid('param'); return c.json(await store.updateParticipant(p.id, p.participant, c.req.valid('json')), 200);
  });
  app.openapi(createRoute({method: 'get', path: '/v1/rooms/{id}/chains', security, request: {params: IdParam}, responses: {...errors, 200: json(z.array(ChainView))}}), async c => c.json(await store.listChains(c.req.valid('param').id), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/rooms/{id}/chains/{chain}/stop', security, request: {params: ChainParam}, responses: {...errors, 200: json(OK)}}), async c => {
    const p = c.req.valid('param'); await store.stopChain(p.id, p.chain); return c.json({ok: true as const}, 200);
  });
  app.openapi(createRoute({method: 'post', path: '/v1/rooms/{id}/chains/{chain}/continue', security, request: {params: ChainParam, headers: RequestHeaders}, responses: {...errors, 200: json(OK)}}), async c => {
    const p = c.req.valid('param'); await store.continueChain(p.id, p.chain, c.req.valid('header')['idempotency-key']); return c.json({ok: true as const}, 200);
  });
  app.openapi(createRoute({method: 'post', path: '/v1/runs/{id}/stop', security, request: {params: IdParam}, responses: {...errors, 200: json(RunView)}}), async c => c.json(await store.stopRun(c.req.valid('param').id), 200));
  app.openapi(createRoute({method: 'get', path: '/v1/rooms/{id}/export', security, request: {params: IdParam}, responses: {...errors, 200: {description: 'Deterministic Markdown export', content: {'text/markdown': {schema: z.string()}}}}}), async c => {
    const snapshot = await store.exportSnapshot(c.req.valid('param').id);
    const secrets = [deps.ownerToken, ...[...providers.values()].flatMap(p => p.apiKey ? [p.apiKey] : [])];
    const result = markdownExport(snapshot.room, snapshot.participants, snapshot.messages, snapshot.runs, secrets);
    c.header('Content-Disposition', `attachment; filename="${result.filename}"`);
    return c.body(result.markdown, 200, {'Content-Type': 'text/markdown; charset=utf-8'});
  });
  let activeStreams = 0;
  app.openapi(createRoute({method: 'get', path: '/v1/rooms/{id}/events', security, request: {params: IdParam, query: z.object({after: z.coerce.number().int().min(0).max(2147483647).default(0)})}, responses: {...errors, 200: {description: 'Durable messages, room state and transient drafts over SSE', content: {'text/event-stream': {schema: z.string()}}}}}), async c => {
    const id = c.req.valid('param').id;
    await store.getRoom(id);
    if (activeStreams >= 8) return c.json({error: 'stream_limit'}, 429);
    const cursor = c.req.header('last-event-id');
    let after = cursor && /^\d{1,10}$/.test(cursor) && Number(cursor) <= 2147483647 ? Number(cursor) : c.req.valid('query').after;
    const expiresAt = auth.bearer(c.req.raw) ? Date.now() + 2 * 60 * 60 * 1000 : auth.session(c.req.raw)!.exp;
    activeStreams++;
    return streamSSE(c, async stream => {
      const pending = new Map<string, Draft>((streams?.current(id) ?? []).map(d => [d.runId, d]));
      const unsubscribe = streams?.subscribe(id, draft => pending.set(draft.runId, draft));
      let previous = ''; let nextPoll = 0; let heartbeat = 0;
      try {
        await stream.writeSSE({event: 'connected', data: '{}', retry: 1500});
        while (!stream.aborted && Date.now() < expiresAt) {
          if (Date.now() >= nextPoll) {
            const history = await store.history(id, after, 200);
            if (history.messages.length) { after = history.nextAfterSeq; await stream.writeSSE({event: 'messages', id: String(after), data: JSON.stringify(history.messages)}); }
            const [room, participants, runs, chains] = await Promise.all([store.getRoom(id), store.participants(id), store.listRuns(id), store.listChains(id)]);
            const state = JSON.stringify({room, participants, runs, chains});
            if (state !== previous) { await stream.writeSSE({event: 'state', data: state}); previous = state; }
            nextPoll = history.hasMore ? 0 : Date.now() + 1000;
          }
          for (const draft of pending.values()) await stream.writeSSE({event: 'draft', data: JSON.stringify(draft)});
          pending.clear();
          if (Date.now() >= heartbeat) { await stream.writeSSE({event: 'heartbeat', data: '{}'}); heartbeat = Date.now() + 10000; }
          await stream.sleep(100);
        }
      } catch { /* Close without logging provider, transcript or database errors; reconnect recovers durable state. */ }
      finally { unsubscribe?.(); activeStreams--; }
    });
  });
}
