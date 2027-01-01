// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { streamSSE } from 'hono/streaming';
import { ExceptionCreate, ChainView, EntityId, ErrorResponse, IdParam, ParticipantPatch, ParticipantView, PausedChainView, RequestHeaders, RoomPatch, RoomView, RunView } from '@synauta/contracts';
import type { BrowserAuth } from './browser-auth.js';
import type { RoomStore } from './store.js';
import type { RunStreams, Draft } from './live.js';
import { workStatus } from './work-status.js';
import type { StepApprovals } from './step-approvals.js';
import { WorkStatusView } from '@synauta/contracts';
import { markdownExport } from './export.js';
import { RoomWatch, type RoomSnapshot } from './room-watch.js';
import { tokenSees } from './access.js';
import { assistant } from './assistant.js';
import { forAssistant } from './assistant-policy.js';

const error = {description: 'Request rejected', content: {'application/json': {schema: ErrorResponse}}};
const errors = {400: error, 401: error, 403: error, 404: error, 409: error, 429: error};
const security = [{ownerBearer: []}, {browserSession: []}];
const ChainParam = z.object({id: EntityId, chain: EntityId});
/** The pause that the owner answers. A pause that is over is refused with 409. */
const ChainPause = z.object({pause: EntityId.optional()});
const OK = z.strictObject({ok: z.literal(true)});
const json = (schema: z.ZodType) => ({description: 'Success', content: {'application/json': {schema}}});

export function registerWeb(app: OpenAPIHono, auth: BrowserAuth, deps: {store: RoomStore | undefined; ownerToken: string; streams: RunStreams | undefined; stepApprovals?: StepApprovals | undefined}) {
  app.openAPIRegistry.registerComponent('securitySchemes', 'browserSession', {type: 'apiKey', in: 'cookie', name: 'synauta_session'});
  const {store, streams} = deps;
  if (!store) return;
  app.openapi(createRoute({method:'get',path:'/v1/me',security,responses:{...errors,200:json(z.strictObject({name:z.string(),
    /** Set when an assistant asks: which one it is and what it may do (v0.4.4). */
    assistant:z.strictObject({id:EntityId,name:z.string(),startPlans:z.boolean(),acceptWork:z.boolean(),createRooms:z.boolean()}).optional()}))}}),async c=>{
    const row=(await store.pool.query<{display_name:string}>('SELECT display_name FROM owners WHERE id=$1',[store.ownerId])).rows[0];
    const by=assistant();
    return c.json({name:row?.display_name??'Workspace owner',...by?{assistant:{id:by.id,name:by.name,startPlans:by.startPlans,acceptWork:by.acceptWork,createRooms:Boolean(by.createRooms)}}:{}},200);
  });
  app.openapi(createRoute({method:'get',path:'/v1/rooms/{id}/work-status',security,request:{params:IdParam},responses:{...errors,200:json(z.array(WorkStatusView))}}),async c=>c.json(await workStatus(store,c.req.valid('param').id),200));
  app.openapi(createRoute({method: 'patch', path: '/v1/rooms/{id}', security, request: {params: IdParam, body: {required: true, content: {'application/json': {schema: RoomPatch}}}}, responses: {...errors, 200: json(RoomView)}}), async c => c.json(await store.updateRoom(c.req.valid('param').id, c.req.valid('json')), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/rooms/{id}/authorization-exceptions', security, request: {params: IdParam, body: {required: true, content: {'application/json': {schema: ExceptionCreate}}}}, responses: {...errors, 200: json(RoomView)}}), async c => c.json(await store.changeException(c.req.valid('param').id, {add: c.req.valid('json')}), 200));
  app.openapi(createRoute({method: 'delete', path: '/v1/rooms/{id}/authorization-exceptions/{exception}', security, request: {params: z.object({id: EntityId, exception: EntityId})}, responses: {...errors, 200: json(RoomView)}}), async c => c.json(await store.changeException(c.req.valid('param').id, {withdraw: c.req.valid('param').exception}), 200));
  app.openapi(createRoute({method: 'patch', path: '/v1/rooms/{id}/participants/{participant}', security, request: {params: z.object({id: EntityId, participant: EntityId}), body: {required: true, content: {'application/json': {schema: ParticipantPatch}}}}, responses: {...errors, 200: json(ParticipantView)}}), async c => {
    const p = c.req.valid('param'); return c.json(await store.updateParticipant(p.id, p.participant, c.req.valid('json')), 200);
  });
  app.openapi(createRoute({method: 'get', path: '/v1/rooms/{id}/chains', security, request: {params: IdParam}, responses: {...errors, 200: json(z.array(ChainView))}}), async c => c.json(await store.listChains(c.req.valid('param').id), 200));
  app.openapi(createRoute({method: 'get', path: '/v1/chains/paused', security, responses: {...errors, 200: json(z.array(PausedChainView))}}), async c => c.json(await store.pausedChains(), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/rooms/{id}/chains/{chain}/stop', security, request: {params: ChainParam, query: ChainPause}, responses: {...errors, 200: json(OK)}}), async c => {
    const p = c.req.valid('param'); await store.stopChain(p.id, p.chain, c.req.valid('query').pause); return c.json({ok: true as const}, 200);
  });
  app.openapi(createRoute({method: 'post', path: '/v1/rooms/{id}/chains/{chain}/continue', security, request: {params: ChainParam, query: ChainPause, headers: RequestHeaders}, responses: {...errors, 200: json(OK)}}), async c => {
    const p = c.req.valid('param'); await store.continueChain(p.id, p.chain, c.req.valid('header')['idempotency-key'], c.req.valid('query').pause); return c.json({ok: true as const}, 200);
  });
  app.openapi(createRoute({method: 'post', path: '/v1/runs/{id}/stop', security, request: {params: IdParam}, responses: {...errors, 200: json(RunView)}}), async c => c.json(await store.stopRun(c.req.valid('param').id), 200));
  app.openapi(createRoute({method: 'get', path: '/v1/rooms/{id}/export', security, request: {params: IdParam}, responses: {...errors, 200: {description: 'Deterministic Markdown export', content: {'text/markdown': {schema: z.string()}}}}}), async c => {
    const snapshot = await store.exportSnapshot(c.req.valid('param').id);
    const secrets = [deps.ownerToken];
    const result = markdownExport(snapshot.room, snapshot.participants, snapshot.messages, snapshot.runs, secrets);
    c.header('Content-Disposition', `attachment; filename="${result.filename}"`);
    return c.body(result.markdown, 200, {'Content-Type': 'text/markdown; charset=utf-8'});
  });
  const watch = new RoomWatch(async roomId => {
    const [room, participants, runs, chains, tasks, status, latestSeq, stepApprovals] = await Promise.all([store.getRoom(roomId), store.participants(roomId), store.listRuns(roomId), store.listChains(roomId), store.tasks.cards(roomId), workStatus(store, roomId), store.latestSeq(roomId), deps.stepApprovals?.pending(roomId) ?? []]);
    return {state: JSON.stringify({room, participants, runs, chains, tasks, workStatus: status, stepApprovals}), latestSeq};
  });
  app.openapi(createRoute({method: 'get', path: '/v1/rooms/{id}/events', security, request: {params: IdParam, query: z.object({after: z.coerce.number().int().min(0).max(2147483647).default(0)})}, responses: {...errors, 200: {description: 'Durable messages, room state and transient drafts over SSE', content: {'text/event-stream': {schema: z.string()}}}}}), async c => {
    const id = c.req.valid('param').id;
    await store.getRoom(id);
    const release = watch.admit();
    if (!release) { c.header('Retry-After', '5'); return c.json({error: 'stream_limit'}, 429); }
    const cursor = c.req.header('last-event-id');
    let after = cursor && /^\d{1,10}$/.test(cursor) && Number(cursor) <= 2147483647 ? Number(cursor) : c.req.valid('query').after;
    const bearer = auth.bearer(c.req.raw);
    const bearerExpiresAt = Date.now() + 2 * 60 * 60 * 1000;
    // A browser stream lives as long as its sign-in, not its short access window; logout ends it.
    // A token's stream ends when the token does, or when the room is taken from an assistant: asked once a second, and
    // before anything new is sent.
    const token = (c as unknown as {get(key: string): string | undefined}).get('accessTokenId');
    let asked = 0;
    const alive = async (news: boolean) => {
      if (!token) return bearer ? Date.now() < bearerExpiresAt : auth.session(c.req.raw, true) !== null;
      if (!news && Date.now() - asked < 1000) return true;
      asked = Date.now();
      return tokenSees(store.pool, token, id);
    };
    // The state is shared by every reader of the room; an assistant gets its own view of it.
    const by = assistant();
    const stateFor = (state: string) => by ? JSON.stringify(forAssistant(JSON.parse(state))) : state;
    const response = streamSSE(c, async stream => {
      const pending = new Map<string, Draft>((streams?.current(id) ?? []).map(d => [d.runId, d]));
      const unsubscribe = streams?.subscribe(id, draft => pending.set(draft.runId, draft));
      let snapshot: RoomSnapshot | undefined;
      const unwatch = watch.subscribe(id, value => { snapshot = value; });
      let sentState = ''; let heartbeat = 0;
      try {
        await stream.writeSSE({event: 'connected', data: '{}', retry: 1500});
        while (!stream.aborted && await alive(pending.size > 0 || Boolean(snapshot && (snapshot.latestSeq > after || snapshot.state !== sentState)))) {
          const current = snapshot;
          if (current && current.latestSeq > after) {
            for (let page = 0; page < 10; page++) {
              const history = await store.history(id, after, 200);
              if (history.messages.length) { after = history.nextAfterSeq; await stream.writeSSE({event: 'messages', id: String(after), data: JSON.stringify(history.messages)}); }
              if (!history.hasMore) break;
            }
          }
          if (current && current.state !== sentState) { await stream.writeSSE({event: 'state', data: stateFor(current.state)}); sentState = current.state; }
          for (const draft of pending.values()) await stream.writeSSE({event: 'draft', data: JSON.stringify(draft)});
          pending.clear();
          if (Date.now() >= heartbeat) { await stream.writeSSE({event: 'heartbeat', data: '{}'}); heartbeat = Date.now() + 10000; }
          await stream.sleep(100);
        }
      } catch { /* Close without logging provider, transcript or database errors; reconnect recovers durable state. */ }
      finally { unsubscribe?.(); unwatch(); release(); }
    });
    response.headers.set('Cache-Control', 'private, no-store, no-transform');
    response.headers.set('X-Accel-Buffering', 'no');
    return response;
  });
}
