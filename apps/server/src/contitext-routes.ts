// SPDX-License-Identifier: AGPL-3.0-only
import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ContitextProjectRef, ErrorResponse, IdParam } from '@synauta/contracts';
import type { ContitextIntegration } from './contitext.js';
import type { RoomStore } from './store.js';

const error = {description: 'Request rejected', content: {'application/json': {schema: ErrorResponse}}};
const errors = {400: error, 401: error, 403: error, 404: error, 409: error, 429: error, 503: error};
const security = [{ownerBearer: []}, {browserSession: []}];
const json = (schema: z.ZodType) => ({description: 'Success', content: {'application/json': {schema}}});
const Status = z.object({linked: z.boolean(), account: z.string().optional(), defaultProject: z.string().nullable().optional(), apiUrl: z.string()}).openapi('ContitextStatus');
const Project = z.object({ref: z.string(), fullName: z.string(), displayName: z.string(), role: z.string()}).openapi('ContitextProject');
const Handoff = z.object({project: z.string(), displayName: z.string(), summary: z.string().nullable(), nextAction: z.string().nullable(), author: z.string().nullable(), at: z.string().nullable()}).openapi('ContitextHandoff');
const base = '/v1/integrations/contitext';

/** Workspace routes for the optional Contitext link. */
export function registerContitext(app: OpenAPIHono, store: RoomStore, contitext: ContitextIntegration) {
  const owner = store.ownerId;
  app.openapi(createRoute({method: 'get', path: base, security, responses: {...errors, 200: json(Status)}}), async c => c.json(await contitext.status(owner), 200));
  app.openapi(createRoute({method: 'post', path: `${base}/link`, security, responses: {...errors, 200: json(z.object({url: z.string()}))}}), async c => c.json({url: await contitext.start(owner)}, 200));
  app.openapi(createRoute({method: 'delete', path: base, security, responses: {...errors, 200: json(z.object({ok: z.literal(true)}))}}), async c => { await contitext.unlink(owner); return c.json({ok: true as const}, 200); });
  app.openapi(createRoute({method: 'get', path: `${base}/projects`, security, responses: {...errors, 200: json(z.array(Project))}}), async c => c.json(await contitext.projects(owner), 200));
  app.openapi(createRoute({method: 'put', path: `${base}/default`, security, request: {body: {required: true, content: {'application/json': {schema: z.strictObject({project: ContitextProjectRef.nullable()})}}}}, responses: {...errors, 200: json(Status)}}), async c => {
    await contitext.setDefault(owner, c.req.valid('json').project); return c.json(await contitext.status(owner), 200);
  });
  app.openapi(createRoute({method: 'get', path: '/v1/rooms/{id}/contitext', security, request: {params: IdParam, query: z.object({fresh: z.enum(['1']).optional()})}, responses: {...errors, 200: json(Handoff.nullable())}}), async c => {
    const room = await store.getRoom(c.req.valid('param').id);
    if (!room.contitextProject) return c.json(null, 200);
    return c.json(await contitext.handoff(owner, room.contitextProject, c.req.valid('query').fresh === '1'), 200);
  });
}

/** The browser returns here from Contitext; the server-held state, not a cookie, identifies the workspace. */
export function registerContitextCallback(app: OpenAPIHono, contitext: ContitextIntegration) {
  app.get('/integrations/contitext/callback', async c => {
    try { await contitext.finish(new URL(c.req.url)); return c.redirect('/?contitext=linked'); }
    catch { return c.redirect('/?contitext=failed'); }
  });
}
