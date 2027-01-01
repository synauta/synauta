// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.4: every route of the API has a decision for assistants, and a route without one is refused.
import { expect, it } from 'vitest';
import pg from 'pg';
import { createApp } from '../../src/app.js';
import { ASSISTANT_ROUTES } from '../../src/assistant-policy.js';
import { AttachmentService } from '../../src/attachments.js';
import { BrowserAuth } from '../../src/browser-auth.js';
import { ContitextIntegration } from '../../src/contitext.js';
import { RoomStore } from '../../src/store.js';

const owner = '10000000-0000-4000-8000-000000000001', origin = 'https://rooms.example.invalid', key = 'a'.repeat(64);
/** The whole API, with every optional part on. Nothing here reaches the database. */
function full() {
  const pool = new pg.Pool({connectionString: 'postgresql://nobody@127.0.0.1:1/none'}), auth = new BrowserAuth(key, origin, owner);
  const app = createApp({ownerToken: key, ready: async () => {}, store: new RoomStore(pool, owner), publicOrigin: origin, browserAuth: auth, registerLogin: false,
    attachments: new AttachmentService(pool, owner, {} as never), contitext: new ContitextIntegration(pool, origin, key, 'https://context.example.com')});
  const ask = async (method: string, path: string) => {
    const request = new Request(origin + path, {method});
    auth.grantToken(request, owner, owner, {id: owner, name: 'Helper', startPlans: true, acceptWork: true, rooms: []});
    const response = await app.fetch(request);
    return {status: response.status, text: await response.text()};
  };
  return {app, ask};
}
const routes = (app: ReturnType<typeof full>['app']) => [...new Set(app.routes.filter(r => r.method !== 'ALL' && r.path.startsWith('/v1/')).map(r => `${r.method} ${r.path}`))];

it('decides about every registered route, and lists no other', () => {
  const registered = routes(full().app);
  expect(registered.filter(r => !ASSISTANT_ROUTES.has(r)), 'routes without a decision for assistants: add them to assistant-policy.ts').toEqual([]);
  expect([...ASSISTANT_ROUTES.keys()].filter(r => !registered.includes(r)), 'decisions about routes that do not exist').toEqual([]);
});
it('refuses a route nobody decided about, and an unknown path', async () => {
  const {app, ask} = full();
  app.get('/v1/rooms/:id/brand-new', c => c.json({leak: true}));
  expect(routes(app).filter(r => !ASSISTANT_ROUTES.has(r))).toEqual(['GET /v1/rooms/:id/brand-new']);
  for (const [method, path] of [['GET', `/v1/rooms/${owner}/brand-new`], ['HEAD', `/v1/rooms/${owner}/brand-new`], ['GET', '/v1/nothing'], ['DELETE', '/v1/status']] as const) {
    const answer = await ask(method, path);
    expect(answer.status, `${method} ${path}`).toBe(403); expect(answer.text).not.toContain('leak');
  }
  expect((await ask('GET', '/v1/status')).status).toBe(200);
});
