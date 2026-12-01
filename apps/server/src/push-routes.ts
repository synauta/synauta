import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ErrorResponse, PushEndpoint, PushRegistration, PushSettings } from '@synauta/contracts';
import type { PushService } from './push.js';

export function registerPush(app: OpenAPIHono, push: PushService) {
  const security = [{ownerBearer: []}, {browserSession: []}];
  const response = (schema: z.ZodType) => ({description: 'Success', content: {'application/json': {schema}}});
  const error = {description: 'Request rejected', content: {'application/json': {schema: ErrorResponse}}};
  const errors = {400: error, 401: error, 403: error, 409: error, 429: error};
  const ok = response(z.strictObject({ok: z.literal(true)}));
  app.openapi(createRoute({method: 'get', path: '/v1/push', security, responses: {...errors, 200: response(PushSettings)}}), c => c.json(push.settings(), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/push/subscription', security,
    request: {body: {required: true, content: {'application/json': {schema: PushRegistration}}}}, responses: {...errors, 200: ok}}), async c => {
    await push.subscribe(c.req.valid('json')); return c.json({ok: true as const}, 200);
  });
  app.openapi(createRoute({method: 'delete', path: '/v1/push/subscription', security,
    request: {body: {required: true, content: {'application/json': {schema: z.strictObject({endpoint: PushEndpoint})}}}}, responses: {...errors, 200: ok}}), async c => {
    await push.unsubscribe(c.req.valid('json').endpoint); return c.json({ok: true as const}, 200);
  });
}
