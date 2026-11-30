import { createHash, timingSafeEqual } from 'node:crypto';
import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { API_VERSION, FOUNDATION_VERSION, StatusResponse, HealthResponse, ErrorResponse } from '@synauta/contracts';

export interface AppDependencies { ownerToken: string; ready: () => Promise<void> }
export function createApp({ownerToken, ready}: AppDependencies) {
  const app = new OpenAPIHono();
  const expected = createHash('sha256').update(`Bearer ${ownerToken}`).digest();
  app.onError((_error, c) => c.json({error: 'internal_error'}, 500));
  app.use('/v1/*', async (c, next) => {
    const actual = createHash('sha256').update(c.req.header('authorization') ?? '').digest();
    if (!timingSafeEqual(expected, actual)) return c.json({error: 'unauthorized'}, 401);
    await next();
  });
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
  }}), c => c.json({apiVersion: API_VERSION, version: FOUNDATION_VERSION, milestone: 'foundation' as const}, 200));
  app.openAPIRegistry.registerComponent('securitySchemes', 'ownerBearer', {type: 'http', scheme: 'bearer'});
  app.doc31('/v1/openapi.json', {openapi: '3.1.0', info: {title: 'Synauta Rooms Foundation', version: FOUNDATION_VERSION}});
  return app;
}
