// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';

const token = 'a'.repeat(64);
const auth = {authorization: `Bearer ${token}`};
describe('foundation HTTP boundary', () => {
  const app = createApp({ownerToken: token, ready: async () => undefined});
  it('authenticates API and schema requests', async () => {
    for (const path of ['/v1/status', '/v1/openapi.json', '/v1/runs/claim']) {
      expect((await app.request(path)).status).toBe(401);
      expect((await app.request(path, {headers: {authorization: 'Bearer wrong'}})).status).toBe(401);
    }
    expect(await (await app.request('/v1/status', {headers: auth})).json()).toEqual({apiVersion: 'v1', version: '0.3.0', milestone: 'external-agents'});
    expect((await app.request('/v1/runs/claim', {method: 'POST', headers: auth})).status).toBe(404);
  });
  it('generates OpenAPI from the runtime schemas, without advertising future routes', async () => {
    const schema = await (await app.request('/v1/openapi.json', {headers: auth})).json() as {paths: Record<string, unknown>; components: {schemas: Record<string, unknown>}};
    expect(Object.keys(schema.paths)).toEqual(['/health/live', '/health/ready', '/v1/status', '/version', '/auth/methods', '/auth/login', '/auth/session', '/auth/refresh', '/auth/logout']);
    expect(schema.components.schemas).toHaveProperty('Status');
  });
  it('exposes readiness without leaking database failures', async () => {
    const failed = createApp({ownerToken: token, ready: async () => { throw new Error('synthetic confidential database details'); }});
    const result = await failed.request('/health/ready');
    expect(result.status).toBe(503);
    expect(await result.json()).toEqual({status: 'unavailable'});
    expect((await failed.request('/health/live')).status).toBe(200);
  });
});
