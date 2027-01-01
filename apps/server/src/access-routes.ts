// SPDX-License-Identifier: AGPL-3.0-only
// v0.4: the owner approves CLI sign-ins and manages access tokens (Account → Access).
import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { AccessTokenCreate, AccessTokenCreated, AccessTokenUpdate, AccessTokenView, ErrorResponse, IdParam, LoginApprove, LoginRequestView } from '@synauta/contracts';
import { AccessStore } from './access.js';
import { DomainError } from './errors.js';
import type { RoomStore } from './store.js';

const security = [{browserSession: []}];
const json = (schema: z.ZodType, description: string) => ({description, content: {'application/json': {schema}}});
const errors = {400: json(ErrorResponse, 'Invalid request'), 401: json(ErrorResponse, 'Authentication required'), 403: json(ErrorResponse, 'Forbidden'), 404: json(ErrorResponse, 'Not found'), 409: json(ErrorResponse, 'Conflict')};
/** The CLI token this request used, as the app's authorization step recorded it. */
const tokenOf = (c: unknown) => (c as {get(key: string): string | undefined}).get('accessTokenId');
export function registerAccess(app: OpenAPIHono, store: RoomStore) {
  const access = new AccessStore(store.pool, store.ownerId);
  app.openapi(createRoute({method: 'get', path: '/v1/login-requests/{id}', security, request: {params: IdParam}, responses: {...errors, 200: json(LoginRequestView, 'A CLI asking to sign in')}}),
    async c => c.json(await access.login(c.req.valid('param').id), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/login-requests/{id}/approve', security, request: {params: IdParam, body: {required: true, content: {'application/json': {schema: LoginApprove}}}}, responses: {...errors, 200: json(LoginRequestView, 'Approved')}}),
    async c => { const {code, ...assistant} = LoginApprove.parse(await c.req.json()); return c.json(await access.decide(c.req.valid('param').id, true, code, assistant), 200); });
  app.openapi(createRoute({method: 'post', path: '/v1/login-requests/{id}/reject', security, request: {params: IdParam}, responses: {...errors, 200: json(LoginRequestView, 'Rejected')}}),
    async c => c.json(await access.decide(c.req.valid('param').id, false), 200));
  app.openapi(createRoute({method: 'get', path: '/v1/access-tokens', security, responses: {...errors, 200: json(z.array(AccessTokenView), 'Active CLI tokens')}}),
    async c => c.json(await access.list(tokenOf(c)), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/access-tokens', security, request: {body: {required: true, content: {'application/json': {schema: AccessTokenCreate}}}}, responses: {...errors, 200: json(AccessTokenCreated, 'The token, shown once')}}),
    async c => { const input = AccessTokenCreate.parse(await c.req.json()); return c.json(await access.create(input.name, input.expiresInDays), 200); });
  // Registered before /{id}: a token ends itself (synauta logout).
  app.openapi(createRoute({method: 'delete', path: '/v1/access-tokens/current', security: [{accessToken: []}], responses: {...errors, 200: json(z.strictObject({revoked: z.literal(true)}), 'Revoked')}}),
    async c => { const id = tokenOf(c); if (!id) throw new DomainError('not_an_access_token', 400); await access.revoke(id); return c.json({revoked: true as const}, 200); });
  // v0.4.4: the rooms and permissions of an assistant.
  app.openapi(createRoute({method: 'patch', path: '/v1/access-tokens/{id}', security, request: {params: IdParam, body: {required: true, content: {'application/json': {schema: AccessTokenUpdate}}}}, responses: {...errors, 200: json(AccessTokenView, 'The assistant as it is now')}}),
    async c => c.json(await access.update(c.req.valid('param').id, AccessTokenUpdate.parse(await c.req.json())), 200));
  app.openapi(createRoute({method: 'delete', path: '/v1/access-tokens/{id}', security, request: {params: IdParam}, responses: {...errors, 200: json(z.strictObject({revoked: z.literal(true)}), 'Revoked')}}),
    async c => { await access.revoke(c.req.valid('param').id); return c.json({revoked: true as const}, 200); });
}
