// SPDX-License-Identifier: AGPL-3.0-only
import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import {roomChoices} from './assistant.js';
import {saveMessage} from './milestones.js';
import { EntityId, ContitextProjectRef, ErrorResponse, IdParam } from '@synauta/contracts';
import type { ContitextIntegration } from './contitext.js';
import type { RoomStore } from './store.js';
import {DomainError} from './errors.js';
import { readCookie } from './browser-auth.js';

const FLOW_COOKIE = 'synauta_contitext_flow';
// Lax, so the top-level redirect back from Contitext carries it; scoped to the callback.
const flowCookie = (value: string, age: number) => `${FLOW_COOKIE}=${value}; Path=/integrations/contitext; HttpOnly; SameSite=Lax; Secure; Max-Age=${age}`;

const error = {description: 'Request rejected', content: {'application/json': {schema: ErrorResponse}}};
const errors = {400: error, 401: error, 403: error, 404: error, 409: error, 429: error, 503: error};
const security = [{ownerBearer: []}, {browserSession: []}];
const json = (schema: z.ZodType) => ({description: 'Success', content: {'application/json': {schema}}});
const Status = z.object({linked: z.boolean(), relinkRequired: z.boolean().optional(), account: z.string().optional(), defaultProject: z.string().nullable().optional(), apiUrl: z.string()}).openapi('ContitextStatus');
const Project = z.object({ref: z.string(), fullName: z.string(), displayName: z.string(), role: z.string()}).openapi('ContitextProject');
const Handoff = z.object({project: z.string(), displayName: z.string(), summary: z.string().nullable(), nextAction: z.string().nullable(), author: z.string().nullable(), at: z.string().nullable()}).openapi('ContitextHandoff');
const ExactRef = ContitextProjectRef.refine(value => value.includes('/'));
const Readers = z.object({mine: z.boolean(), role: z.string().nullable(), others: z.array(z.object({user: z.string(), name: z.string().nullable()}))}).openapi('ContitextReaders');
const base = '/v1/integrations/contitext';

/** Workspace routes for the optional Contitext link. */
export function registerContitext(app: OpenAPIHono, store: RoomStore, contitext: ContitextIntegration) {
  const owner = store.ownerId;
  store.prefetchHandoff = (project, fresh) => contitext.prefetch(owner, project, fresh);
  store.resolveLegacyProjects = () => contitext.resolveLegacy(owner);
  void store.resolveLegacyProjects();
  app.openapi(createRoute({method: 'get', path: base, security, responses: {...errors, 200: json(Status)}}), async c => c.json(await contitext.status(owner), 200));
  app.openapi(createRoute({method: 'post', path: `${base}/link`, security, responses: {...errors, 200: json(z.object({url: z.string()}))}}), async c => {
    const {url, binding} = await contitext.start(owner);
    c.header('Set-Cookie', flowCookie(binding, 600)); return c.json({url}, 200);
  });
  app.openapi(createRoute({method: 'delete', path: base, security, responses: {...errors, 200: json(z.object({ok: z.literal(true)}))}}), async c => { await contitext.unlink(owner); return c.json({ok: true as const}, 200); });
  app.openapi(createRoute({method: 'get', path: `${base}/projects`, security, responses: {...errors, 200: json(z.array(Project))}}), async c => {
    const grant = roomChoices();
    if (grant && !grant.projects.length) return c.json([],200);
    return c.json((await contitext.projects(owner)).filter(p => !grant || grant.projects.includes(p.fullName)),200);
  });
  app.openapi(createRoute({method: 'get', path: `${base}/readers`, security, request: {query: z.object({project: ExactRef})}, responses: {...errors, 200: json(Readers)}}),
    async c => c.json(await contitext.readers(owner, c.req.valid('query').project), 200));
  app.openapi(createRoute({method: 'put', path: `${base}/default`, security, request: {body: {required: true, content: {'application/json': {schema: z.strictObject({project: ContitextProjectRef.nullable()})}}}}, responses: {...errors, 200: json(Status)}}), async c => {
    await contitext.setDefault(owner, c.req.valid('json').project); return c.json(await contitext.status(owner), 200);
  });
  app.openapi(createRoute({method:'post',path:'/v1/rooms/{id}/contitext/save',security,request:{params:IdParam,
    body:{required:true,content:{'application/json':{schema:z.strictObject({messageId:EntityId,kind:z.enum(['decision','question']),project:ExactRef})}}}},
    responses:{...errors,200:json(z.object({queued:z.boolean()}))}}), async c => {
      const {messageId,kind,project} = c.req.valid('json');
      return c.json(await saveMessage(store,c.req.valid('param').id,messageId,kind,project),200);
    });
  const recording = z.object({
    reason:z.enum(['choice_required','sign_in_again','undecided','off','pending','empty','no_write_permission','project_unavailable','unavailable']).nullable(),
    last:z.object({id:z.string(),kind:z.string(),text:z.string(),at:z.string()}).nullable(),
  }).nullable();
  app.openapi(createRoute({method:'get',path:'/v1/rooms/{id}/contitext/recording',security,request:{params:IdParam},
    responses:{...errors,200:json(recording)}}), async c => c.json(recording.parse(await contitext.recording(owner,c.req.valid('param').id)),200));
  app.openapi(createRoute({method: 'get', path: '/v1/rooms/{id}/contitext', security, request: {params: IdParam, query: z.object({fresh: z.enum(['1']).optional()})}, responses: {...errors, 200: json(Handoff.nullable())}}), async c => {
    let room = await store.getRoom(c.req.valid('param').id);
    if (room.contitextProject && !room.contitextProject.includes('/')) {
      await contitext.resolveLegacy(owner);
      room = await store.getRoom(room.id);
    }
    if (!room.contitextProject) return c.json(null, 200);
    if (!room.contitextProject.includes('/')) throw new DomainError('contitext_choice_required',409);
    return c.json(await contitext.handoff(owner, room.contitextProject, c.req.valid('query').fresh === '1'), 200);
  });
}

/** The browser returns here from Contitext; the server-held state identifies the workspace, and the flow cookie proves it is the browser that started. */
export function registerContitextCallback(app: OpenAPIHono, contitext: ContitextIntegration) {
  app.get('/integrations/contitext/callback', async c => {
    c.header('Set-Cookie', flowCookie('', 0));
    try { await contitext.finish(new URL(c.req.url), readCookie(c.req.raw, FLOW_COOKIE)); return c.redirect('/?contitext=linked'); }
    catch { return c.redirect('/?contitext=failed'); }
  });
}
