// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { createRoute, type z, type OpenAPIHono } from '@hono/zod-openapi';
import { PairingPoll, PairingPolled, PairingApprove, IdParam, ErrorResponse, ConnectorInfo, DeviceRequestView, DeviceRequestCreated, AgentRequestCreate } from '@synauta/contracts';
import type { PairingStore } from './pairing-store.js';
const json = (schema: z.ZodType) => ({description: 'Pairing response', content: {'application/json': {schema}}});
const body = (schema: z.ZodType) => ({required: true as const, content: {'application/json': {schema}}});
const errors = {400: json(ErrorResponse), 401: json(ErrorResponse), 403: json(ErrorResponse), 404: json(ErrorResponse), 409: json(ErrorResponse), 429: json(ErrorResponse)};
const owner = [{ownerBearer: []}, {browserSession: []}];
// The connector command shown in connect commands; a candidate trial server names its candidate build.
export function registerPairings(app: OpenAPIHono, store: PairingStore, connector = ConnectorInfo.parse({command: process.env.CONNECTOR_COMMAND?.trim() || 'synauta'})) {
  app.openapi(createRoute({method:'get',path:'/v1/connector',security:owner,responses:{...errors,200:json(ConnectorInfo)}}), c => c.json(connector,200));
  // An existing connection asking to add agents, authenticated by its own credential.
  app.openapi(createRoute({method:'post',path:'/v1/runners/agent-requests',security:[{runnerBearer:[]}],request:{body:body(AgentRequestCreate)},responses:{...errors,200:json(DeviceRequestCreated)}}), async c => c.json(await store.requestAgents(await store.runners.authenticate(c.req.raw),AgentRequestCreate.parse(await c.req.json()).agents),200));
  app.openapi(createRoute({method:'post',path:'/v1/runners/agent-requests/poll',security:[{runnerBearer:[]}],request:{body:body(PairingPoll)},responses:{...errors,200:json(PairingPolled)}}), async c => c.json(await store.pollAgents(await store.runners.authenticate(c.req.raw),PairingPoll.parse(await c.req.json()).id),200));
  // A computer that ran `synauta connect`, first time or again; the signed-in owner approves it here.
  app.openapi(createRoute({method:'get',path:'/v1/device-requests/{id}',security:owner,request:{params:IdParam},responses:{...errors,200:json(DeviceRequestView)}}), async c => c.json(await store.getDevice(c.req.valid('param').id),200));
  for (const action of ['open', 'renew'] as const) {
    app.openapi(createRoute({method:'post',path:`/v1/device-requests/{id}/${action}`,security:owner,request:{params:IdParam},responses:{...errors,200:json(DeviceRequestView)}}),
      async c => c.json(await store.openDevice(c.req.valid('param').id, action === 'renew'),200));
  }
  app.openapi(createRoute({method:'post',path:'/v1/device-requests/{id}/approve',security:owner,request:{params:IdParam,body:body(PairingApprove)},responses:{...errors,200:json(DeviceRequestView)}}), async c => {const input=PairingApprove.parse(await c.req.json());return c.json(await store.approveDevice(c.req.valid('param').id,input.fingerprint,input.reconnects,input.approvalExpiresAt),200);});
  app.openapi(createRoute({method:'post',path:'/v1/device-requests/{id}/reject',security:owner,request:{params:IdParam},responses:{...errors,200:json(DeviceRequestView)}}), async c => c.json(await store.rejectDevice(c.req.valid('param').id),200));
}
