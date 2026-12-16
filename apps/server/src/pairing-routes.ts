// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { createRoute, type z, type OpenAPIHono } from '@hono/zod-openapi';
import { PairingCreate, PairingCreated, PairingClaim, PairingClaimed, PairingPoll, PairingPolled, PairingView, PairingApprove, IdParam, ErrorResponse, ConnectorInfo, DeviceRequestView, DeviceRequestCreated, AgentRequestCreate } from '@synauta/contracts';
import type { PairingStore } from './pairing-store.js';
const json = (schema: z.ZodType) => ({description: 'Pairing response', content: {'application/json': {schema}}});
const body = (schema: z.ZodType) => ({required: true as const, content: {'application/json': {schema}}});
const errors = {400: json(ErrorResponse), 401: json(ErrorResponse), 403: json(ErrorResponse), 404: json(ErrorResponse), 409: json(ErrorResponse), 429: json(ErrorResponse)};
const owner = [{ownerBearer: []}, {browserSession: []}];
export const isPairingMachineRoute = (method: string, path: string) => method === 'POST' && (path === '/v1/agent-pairings/claim' || path === '/v1/agent-pairings/poll');
// The connector command shown in setup commands; a candidate trial server names its candidate build.
export function registerPairings(app: OpenAPIHono, store: PairingStore, connector = ConnectorInfo.parse({command: process.env.CONNECTOR_COMMAND?.trim() || 'synauta'})) {
  app.openapi(createRoute({method:'get',path:'/v1/connector',security:owner,responses:{...errors,200:json(ConnectorInfo)}}), c => c.json(connector,200));
  app.openapi(createRoute({method:'post',path:'/v1/agent-pairings',security:owner,request:{body:body(PairingCreate)},responses:{...errors,200:json(PairingCreated)}}), async c => {const input=PairingCreate.parse(await c.req.json());return c.json(await store.create(input.roomId,input.replacesRunnerId),200);});
  app.openapi(createRoute({method:'post',path:'/v1/agent-pairings/claim',request:{body:body(PairingClaim)},responses:{...errors,200:json(PairingClaimed)}}), async c => c.json(await store.claim(PairingClaim.parse(await c.req.json()),c.req.raw),200));
  app.openapi(createRoute({method:'post',path:'/v1/agent-pairings/poll',security:[{runnerBearer:[]}],request:{body:body(PairingPoll)},responses:{...errors,200:json(PairingPolled)}}), async c => c.json(await store.poll(PairingPoll.parse(await c.req.json()).id,c.req.raw),200));
  app.openapi(createRoute({method:'get',path:'/v1/agent-pairings/{id}',security:owner,request:{params:IdParam},responses:{...errors,200:json(PairingView)}}), async c => c.json(await store.get(c.req.valid('param').id),200));
  app.openapi(createRoute({method:'post',path:'/v1/agent-pairings/{id}/approve',security:owner,request:{params:IdParam,body:body(PairingApprove)},responses:{...errors,200:json(PairingView)}}), async c => c.json(await store.approve(c.req.valid('param').id,PairingApprove.parse(await c.req.json()).fingerprint),200));
  // An existing connection asking to add agents, authenticated by its own credential.
  app.openapi(createRoute({method:'post',path:'/v1/runners/agent-requests',security:[{runnerBearer:[]}],request:{body:body(AgentRequestCreate)},responses:{...errors,200:json(DeviceRequestCreated)}}), async c => c.json(await store.requestAgents(await store.runners.authenticate(c.req.raw),AgentRequestCreate.parse(await c.req.json()).agents),200));
  app.openapi(createRoute({method:'post',path:'/v1/runners/agent-requests/poll',security:[{runnerBearer:[]}],request:{body:body(PairingPoll)},responses:{...errors,200:json(PairingPolled)}}), async c => c.json(await store.pollAgents(await store.runners.authenticate(c.req.raw),PairingPoll.parse(await c.req.json()).id),200));
  // A computer that ran `synauta connect`; the signed-in owner approves it here.
  app.openapi(createRoute({method:'get',path:'/v1/device-requests/{id}',security:owner,request:{params:IdParam},responses:{...errors,200:json(DeviceRequestView)}}), async c => c.json(await store.getDevice(c.req.valid('param').id),200));
  app.openapi(createRoute({method:'post',path:'/v1/device-requests/{id}/approve',security:owner,request:{params:IdParam,body:body(PairingApprove)},responses:{...errors,200:json(DeviceRequestView)}}), async c => c.json(await store.approveDevice(c.req.valid('param').id,PairingApprove.parse(await c.req.json()).fingerprint),200));
  app.openapi(createRoute({method:'post',path:'/v1/device-requests/{id}/reject',security:owner,request:{params:IdParam},responses:{...errors,200:json(DeviceRequestView)}}), async c => c.json(await store.rejectDevice(c.req.valid('param').id),200));
  app.openapi(createRoute({method:'post',path:'/v1/agent-pairings/{id}/reject',security:owner,request:{params:IdParam},responses:{...errors,200:json(PairingView)}}), async c => c.json(await store.reject(c.req.valid('param').id),200));
}
