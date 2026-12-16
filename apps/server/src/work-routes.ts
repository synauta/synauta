// SPDX-License-Identifier: AGPL-3.0-only
// v0.4 Dispatch: work item API. Only the owner creates and steers work items.
import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ErrorResponse, IdParam, WorkControl, WorkDecision, WorkDetail, WorkExtend, WorkItemCreate, WorkItemView, WorkNote, WorkReassign } from '@synauta/contracts';
import type { RoomStore } from './store.js';

const security = [{ownerBearer: []}, {browserSession: []}];
const json = (schema: z.ZodType, description = 'Work item') => ({description, content: {'application/json': {schema}}});
const body = (schema: z.ZodType) => ({required: true as const, content: {'application/json': {schema}}});
const errors = {400: json(ErrorResponse, 'Invalid request'), 401: json(ErrorResponse, 'Authentication required'), 404: json(ErrorResponse, 'Not found'), 409: json(ErrorResponse, 'Conflict')};
export function registerWork(app: OpenAPIHono, store: RoomStore) {
  const work = store.work;
  app.openapi(createRoute({method: 'post', path: '/v1/rooms/{id}/work', security, request: {params: IdParam, body: body(WorkItemCreate)}, responses: {...errors, 200: json(WorkItemView)}}),
    async c => c.json(await work.create(c.req.valid('param').id, WorkItemCreate.parse(await c.req.json())), 200));
  app.openapi(createRoute({method: 'get', path: '/v1/rooms/{id}/work', security, request: {params: IdParam}, responses: {...errors, 200: json(z.array(WorkItemView), 'Work items of the room')}}),
    async c => { await store.getRoom(c.req.valid('param').id); return c.json(await work.list(c.req.valid('param').id), 200); });
  app.openapi(createRoute({method: 'get', path: '/v1/work', security, responses: {...errors, 200: json(z.array(WorkItemView), 'Work items, waiting for you first')}}),
    async c => c.json(await work.list(), 200));
  app.openapi(createRoute({method: 'get', path: '/v1/work/{id}', security, request: {params: IdParam}, responses: {...errors, 200: json(WorkDetail)}}),
    async c => c.json(await work.get(c.req.valid('param').id), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/work/{id}/decision', security, request: {params: IdParam, body: body(WorkDecision)}, responses: {...errors, 200: json(WorkItemView)}}),
    async c => { const input = WorkDecision.parse(await c.req.json()); return c.json(await work.decide(c.req.valid('param').id, input.decision, input.note), 200); });
  app.openapi(createRoute({method: 'post', path: '/v1/work/{id}/stop', security, request: {params: IdParam}, responses: {...errors, 200: json(WorkItemView)}}),
    async c => c.json(await work.decide(c.req.valid('param').id, 'stop', ''), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/work/{id}/notes', security, request: {params: IdParam, body: body(WorkNote)}, responses: {...errors, 200: json(WorkItemView)}}),
    async c => c.json(await work.note(c.req.valid('param').id, WorkNote.parse(await c.req.json()).note), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/work/{id}/extend', security, request: {params: IdParam, body: body(WorkExtend)}, responses: {...errors, 200: json(WorkItemView)}}),
    async c => c.json(await work.extend(c.req.valid('param').id, WorkExtend.parse(await c.req.json())), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/work/{id}/control', security, request: {params: IdParam, body: body(WorkControl)}, responses: {...errors, 200: json(WorkItemView)}}),
    async c => c.json(await work.control(c.req.valid('param').id, WorkControl.parse(await c.req.json()).paused), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/work/{id}/reassign', security, request: {params: IdParam, body: body(WorkReassign)}, responses: {...errors, 200: json(WorkItemView)}}),
    async c => { const input = WorkReassign.parse(await c.req.json()); return c.json(await work.reassign(c.req.valid('param').id, input.role, input.participantId, input.previousId), 200); });
}
