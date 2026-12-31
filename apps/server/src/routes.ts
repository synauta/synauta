// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { EntityId, RunDetail, ErrorResponse, HistoryQuery, HistoryView, IdParam, MessageAccepted, MessagePost, ModelCreate, ModelPatch, ModelView, ParticipantAdd, ParticipantView, RequestHeaders, RoomCreate, RoomView, RunView } from '@synauta/contracts';
import type { RoomStore } from './store.js';

const errors = {
  400: {description: 'Invalid request', content: {'application/json': {schema: ErrorResponse}}},
  401: {description: 'Authentication required', content: {'application/json': {schema: ErrorResponse}}},
  404: {description: 'Not found', content: {'application/json': {schema: ErrorResponse}}},
  409: {description: 'Conflict', content: {'application/json': {schema: ErrorResponse}}},
  503: {description: 'Unavailable', content: {'application/json': {schema: ErrorResponse}}}
};
const security = [{ownerBearer: []}];
export function registerRooms(app: OpenAPIHono, store: RoomStore) {
  const choice = z.object({id:z.string(), name:z.string()});
  const options = z.object({agents:z.array(choice), repositories:z.array(choice),
    templates:z.array(choice.extend({scope:z.string(),version:z.number()}))});
  app.openapi(createRoute({method:'get',path:'/v1/room-options',security,responses:{...errors,
    200:{description:'Available room choices',content:{'application/json':{schema:options}}}}}),async c => c.json(await store.roomOptions(),200));
  app.openapi(createRoute({method: 'post', path: '/v1/models', security, request: {body: {required: true, content: {'application/json': {schema: ModelCreate}}}}, responses: {...errors, 200: {description: 'Model created', content: {'application/json': {schema: ModelView}}}}}), async c => {
    const input = c.req.valid('json');
    return c.json(await store.createModel(input), 200);
  });
  app.openapi(createRoute({method: 'patch', path: '/v1/models/{id}', security, request: {params: IdParam, body: {required: true, content: {'application/json': {schema: ModelPatch}}}}, responses: {...errors, 200: {description: 'Model capabilities updated', content: {'application/json': {schema: ModelView}}}}}), async c => c.json(await store.updateModel(c.req.valid('param').id, c.req.valid('json')), 200));
  app.openapi(createRoute({method: 'get', path: '/v1/models', security, responses: {...errors, 200: {description: 'Models', content: {'application/json': {schema: z.array(ModelView)}}}}}), async c => c.json(await store.listModels(), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/rooms', security, request: {body: {required: true, content: {'application/json': {schema: RoomCreate}}}}, responses: {...errors, 200: {description: 'Room created', content: {'application/json': {schema: RoomView}}}}}), async c => c.json(await store.createRoom(c.req.valid('json')), 200));
  app.openapi(createRoute({method: 'get', path: '/v1/rooms', security, responses: {...errors, 200: {description: 'Rooms', content: {'application/json': {schema: z.array(RoomView)}}}}}), async c => c.json(await store.listRooms(), 200));
  app.openapi(createRoute({method: 'get', path: '/v1/rooms/{id}', security, request: {params: IdParam}, responses: {...errors, 200: {description: 'Room', content: {'application/json': {schema: RoomView}}}}}), async c => c.json(await store.getRoom(c.req.valid('param').id), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/rooms/{id}/participants', security, request: {params: IdParam, body: {required: true, content: {'application/json': {schema: z.union([ParticipantAdd,z.strictObject({agentName:z.string().trim().min(1).max(100)}),z.strictObject({agentId:EntityId})])}}}}, responses: {...errors, 200: {description: 'Participant added', content: {'application/json': {schema: ParticipantView}}}}}), async c => c.json(await store.addParticipant(c.req.valid('param').id, c.req.valid('json')), 200));
  app.openapi(createRoute({method: 'get', path: '/v1/rooms/{id}/participants', security, request: {params: IdParam}, responses: {...errors, 200: {description: 'Room participants', content: {'application/json': {schema: z.array(ParticipantView)}}}}}), async c => c.json(await store.participants(c.req.valid('param').id), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/rooms/{id}/messages', security, request: {params: IdParam, headers: RequestHeaders, body: {required: true, content: {'application/json': {schema: MessagePost}}}}, responses: {...errors, 200: {description: 'Persisted message and queued runs', content: {'application/json': {schema: MessageAccepted}}}}}), async c => c.json(await store.postMessage(c.req.valid('param').id, c.req.valid('json').body, c.req.valid('header')['idempotency-key'], c.req.valid('json').attachmentIds), 200));
  app.openapi(createRoute({method: 'get', path: '/v1/rooms/{id}/messages', security, request: {params: IdParam, query: HistoryQuery}, responses: {...errors, 200: {description: 'Ordered immutable transcript', content: {'application/json': {schema: HistoryView}}}}}), async c => {
    const query = c.req.valid('query'); return c.json(await store.history(c.req.valid('param').id, query.after, query.limit, query.before), 200);
  });
  app.openapi(createRoute({method: 'get', path: '/v1/rooms/{id}/runs', security, request: {params: IdParam}, responses: {...errors, 200: {description: 'Recent runs', content: {'application/json': {schema: z.array(RunView)}}}}}), async c => c.json(await store.listRuns(c.req.valid('param').id), 200));
  app.openapi(createRoute({method: 'get', path: '/v1/runs/{id}', security, request: {params: IdParam}, responses: {...errors, 200: {description: 'Run status, with the agent\'s steps', content: {'application/json': {schema: RunDetail}}}}}), async c => c.json(await store.getRunDetail(c.req.valid('param').id), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/runs/{id}/retry', security, request: {params: IdParam, headers: RequestHeaders}, responses: {...errors, 200: {description: 'Explicit retry in a new chain', content: {'application/json': {schema: RunView}}}}}), async c => c.json(await store.retry(c.req.valid('param').id, c.req.valid('header')['idempotency-key']), 200));
}
