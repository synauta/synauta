// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import type { NotificationFactory } from './notification-adapters.js';
import { GovernanceStore } from './governance-store.js';
import { registerGovernance } from './governance-routes.js';
import {versionServices} from './version.js';
import {VersionInfo} from '@synauta/contracts';
import { registerInbox } from './inbox.js';
import { StepApprovals, registerStepApprovals } from './step-approvals.js';
import { RunnerStore } from './runner-store.js';
import { PairingStore } from './pairing-store.js';
import { registerPairings } from './pairing-routes.js';
import { isRunnerRoute, registerRunners } from './runner-routes.js';
import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { API_VERSION, ROOMS_VERSION, StatusResponse, HealthResponse, ErrorResponse } from '@synauta/contracts';
import { bodyLimit } from 'hono/body-limit';
import type { RoomStore } from './store.js';
import { registerTemplates } from './template-routes.js';
import { registerRooms } from './routes.js';
import { registerTasks } from './task-routes.js';
import { registerWork } from './work-routes.js';
import { registerAccess } from './access-routes.js';
import { DomainError } from './errors.js';
import { BrowserAuth, RateLimit } from './browser-auth.js';
import { registerAttachments } from './attachment-routes.js';
import type { AttachmentService } from './attachments.js';
import { registerAuth } from './auth-routes.js';
import type { LoginConfig } from './auth-config.js';
import { registerWeb } from './web-routes.js';
import type { ContitextIntegration } from './contitext.js';
import { registerContitext, registerContitextCallback } from './contitext-routes.js';
import type { RunStreams } from './live.js';
import { serveStatic } from '@hono/node-server/serve-static';
import { HTTPException } from 'hono/http-exception';
import type { IdentityResolver } from './oidc.js';
import { assistantRequest } from './assistant-policy.js';

export interface AppDependencies { bootstrapOwner?: string; contitext?: ContitextIntegration; notificationFactory?:NotificationFactory; ownerToken: string; ready: () => Promise<void>; store?: RoomStore; publicOrigin?: string; streams?: RunStreams; webRoot?: string; loginConfig?: LoginConfig; authFetch?: typeof fetch; attachments?: AttachmentService; browserAuth?: BrowserAuth; resolveIdentity?: IdentityResolver; registerLogin?: boolean }
export function createApp({bootstrapOwner, contitext, notificationFactory, ownerToken, ready, store, publicOrigin = 'http://localhost', streams, webRoot, loginConfig, authFetch, attachments, browserAuth, resolveIdentity, registerLogin = true}: AppDependencies) {
  const versions = versionServices(publicOrigin);
  const app = new OpenAPIHono({defaultHook: (result, c) => !result.success ? c.json({error: 'invalid_request'}, 400) : undefined});
  const runners = store ? new RunnerStore(store, streams, attachments) : undefined;
  const stepApprovals = runners ? new StepApprovals(runners) : undefined;
  const auth = browserAuth ?? new BrowserAuth(ownerToken, publicOrigin, store?.ownerId);
  const apiLimit = new RateLimit(600);
  const machineEvents = new RateLimit(1800);
  const machineControl = new RateLimit(600);
  const unauthorizedLimit = new RateLimit(60);
  app.use('*', async (c, next) => {
    c.header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    c.header('X-Content-Type-Options', 'nosniff'); c.header('Referrer-Policy', 'no-referrer');
    if (c.req.path.startsWith('/v1/') || c.req.path.startsWith('/auth/')) c.header('Cache-Control', 'no-store');
    await next();
  });
  app.onError((error, c) => error instanceof DomainError ? c.json({error: error.code, ...error.details}, error.status) : error instanceof SyntaxError || error instanceof HTTPException && error.status === 400 ? c.json({error: 'invalid_request'}, 400) : c.json({error: 'internal_error'}, 500));
  app.use('/v1/*', async (c, next) => {
    if (runners && isRunnerRoute(c.req.method,c.req.path)) {
      try { await runners.authenticate(c.req.raw); } catch { if (!unauthorizedLimit.allow()) return c.json({error:'rate_limited'},429); return c.json({error:'unauthorized'},401); }
      if (!(c.req.path.endsWith('/events') ? machineEvents : machineControl).allow()) return c.json({error:'rate_limited'},429);
      return next();
    }
    const denied = auth.authorize(c.req.raw, browserAuth ? store?.ownerId : undefined);
    if (!(denied ? unauthorizedLimit : apiLimit).allow()) { c.header('Retry-After', '60'); return c.json({error: 'rate_limited'}, 429); }
    if (denied) return c.json({error: denied === 401 ? 'unauthorized' : 'forbidden'}, denied);
    // Later middleware may replace the request object; keep which CLI token (if any) was used.
    const tokenId = auth.tokenId(c.req.raw);
    if (tokenId) (c as unknown as {set(key: string, value: string): void}).set('accessTokenId', tokenId);
    const assistant = auth.assistant(c.req.raw);
    if (assistant) return store ? assistantRequest(c, next, assistant, store.pool) : c.json({error: 'forbidden'}, 403);
    await next();
  });
  const smallBody = bodyLimit({maxSize: 65536, onError: c => c.json({error: 'request_too_large'}, 413)});
  const runnerBody = bodyLimit({maxSize: 524288, onError:c=>c.json({error:'request_too_large'},413)});
  app.use('/v1/*', (c, next) => isRunnerRoute(c.req.method,c.req.path) && /\/(events|complete)$/.test(c.req.path) ? runnerBody(c,next) : attachments && c.req.method === 'POST' && (/^\/v1\/rooms\/[a-f0-9-]{36}\/attachments$/.test(c.req.path) || /^\/v1\/runs\/[a-f0-9-]{36}\/files$/.test(c.req.path)) ? next() : smallBody(c, next));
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
  }}), c => c.json({apiVersion: API_VERSION, version: ROOMS_VERSION, milestone: 'external-agents' as const}, 200));
  app.openapi(createRoute({method:'get',path:'/version',responses:{200:{description:'Public build and compatibility information',content:{'application/json':{schema:VersionInfo}}}}}),c=>{c.header('Cache-Control','no-store');return c.json(versions.info,200);});
  app.get('/v1/updates',async c=>c.json(await versions.updates()));
  app.openAPIRegistry.registerComponent('securitySchemes', 'ownerBearer', {type: 'http', scheme: 'bearer'});
  if (registerLogin) registerAuth(app, auth, loginConfig ?? {ownerKeyLogin: !auth.secure}, authFetch, resolveIdentity);
  registerWeb(app, auth, {store, ownerToken, streams, stepApprovals});
  if (attachments) registerAttachments(app, attachments);
  if (runners) registerRunners(app, runners);
  if (stepApprovals) { registerStepApprovals(app, stepApprovals); registerInbox(app, stepApprovals); }
  if (runners) registerPairings(app, new PairingStore(runners));
  if (store && contitext) registerContitext(app, store, contitext);
  if (!store && contitext) registerContitextCallback(app, contitext);
  // Only the configured bootstrap owner's browser may manage installation-wide rules.
  if (store) registerTemplates(app, store, async request => {
    if (store.ownerId !== bootstrapOwner || request.headers.has('authorization') || auth.session(request)?.ownerId !== bootstrapOwner) return false;
    const oidc = loginConfig?.oidc;
    if (!oidc) return true;
    // A restored session must still match this installation's configured operator.
    return !!(await store.pool.query('SELECT 1 FROM login_identities WHERE owner_id=$1 AND issuer=$2 AND subject=$3',
      [bootstrapOwner,oidc.issuer,oidc.bootstrapSubject])).rowCount;
  });
  if (store) { registerGovernance(app, new GovernanceStore(store),notificationFactory); registerRooms(app, store); registerTasks(app, store); registerWork(app, store); registerAccess(app, store); }
  app.doc31('/v1/openapi.json', {openapi: '3.1.0', info: {title: 'Synauta API', version: ROOMS_VERSION}});
  if (webRoot) {
    app.use('/assets/*', serveStatic({root: webRoot}));
    for (const path of ['/sw.js', '/favicon.svg', '/favicon.ico', '/icons/icon-180.png', '/icons/icon-192.png', '/icons/icon-512.png']) app.get(path, async (c, next) => { c.header('Cache-Control', 'no-cache'); return serveStatic({path: `${webRoot}${path}`})(c, next); });
    app.get('/', async (c, next) => { c.header('Cache-Control', 'no-cache'); return serveStatic({path: `${webRoot}/index.html`})(c, next); });
  }
  return app;
}
