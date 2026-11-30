import { createHash, timingSafeEqual } from 'node:crypto';
import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { API_VERSION, ROOMS_VERSION, StatusResponse, HealthResponse, ErrorResponse } from '@synauta/contracts';
import { bodyLimit } from 'hono/body-limit';
import type { RoomStore } from './store.js';
import type { Providers } from './providers.js';
import { registerRooms } from './routes.js';
import { DomainError } from './errors.js';
import { HTTPException } from 'hono/http-exception';

export interface AppDependencies { ownerToken: string; ready: () => Promise<void>; store?: RoomStore; providers?: Providers }
export function createApp({ownerToken, ready, store, providers = new Map()}: AppDependencies) {
  const app = new OpenAPIHono({defaultHook: (result, c) => !result.success ? c.json({error: 'invalid_request'}, 400) : undefined});
  const expected = createHash('sha256').update(`Bearer ${ownerToken}`).digest();
  app.onError((error, c) => error instanceof DomainError ? c.json({error: error.code}, error.status) : error instanceof HTTPException && error.status === 400 ? c.json({error: 'invalid_request'}, 400) : c.json({error: 'internal_error'}, 500));
  app.use('/v1/*', async (c, next) => {
    const actual = createHash('sha256').update(c.req.header('authorization') ?? '').digest();
    if (!timingSafeEqual(expected, actual)) return c.json({error: 'unauthorized'}, 401);
    await next();
  });
  app.use('/v1/*', bodyLimit({maxSize: 65536, onError: c => c.json({error: 'request_too_large'}, 413)}));
  app.openapi(createRoute({method: 'get', path: '/health/live', responses: {200: {description: 'Process is alive', content: {'application/json': {schema: HealthResponse}}}}}),
    c => c.json({status: 'ok' as const}, 200));
  app.openapi(createRoute({method: 'get', path: '/health/ready', responses: {
    200: {description: 'Database schema is ready', content: {'application/json': {schema: HealthResponse}}},
    503: {description: 'Database unavailable', content: {'application/json': {schema: HealthResponse}}}
  }}), async c => {
    try { await ready(); return c.json({status: 'ok' as const}, 200); }
    catch { return c.json({status: 'unavailable' as const}, 503); }
  });
  app.openapi(createRoute({method: 'get', path: '/v1/status', security: [{ownerBearer: []}], responses: {
    200: {description: 'Implemented milestone', content: {'application/json': {schema: StatusResponse}}},
    401: {description: 'Authentication required', content: {'application/json': {schema: ErrorResponse}}}
  }}), c => c.json({apiVersion: API_VERSION, version: ROOMS_VERSION, milestone: 'model-rooms' as const}, 200));
  app.openAPIRegistry.registerComponent('securitySchemes', 'ownerBearer', {type: 'http', scheme: 'bearer'});
  if (store) registerRooms(app, store, providers);
  app.doc31('/v1/openapi.json', {openapi: '3.1.0', info: {title: 'Synauta Model Rooms', version: ROOMS_VERSION}});
  return app;
}
