// SPDX-License-Identifier: AGPL-3.0-only
import { createRoute, type OpenAPIHono } from '@hono/zod-openapi';
import { z } from '@hono/zod-openapi';
import { CouncilStart, CouncilSessionView, DecisionAction, DecisionPage, DecisionView, EntityId, GoalProgressInput, GoalProgressList, IdParam, RequestHeaders, ErrorResponse, GovernanceOverview, GovernanceSourceConfig } from '@synauta/contracts';
import { CouncilStore } from './council-store.js';
import type { GovernanceStore } from './governance-store.js';
import { DecisionRecord, DecisionExport, ApprovalPage, ApprovalView, ApprovalDecision } from '@synauta/contracts';
import { DecisionRecordStore } from './decision-record-store.js';
import type { DecisionWriterFactory } from './decision-writer.js';
export function registerGovernance(app:OpenAPIHono, governance:GovernanceStore,writerFactory?:DecisionWriterFactory) {
  const council=new CouncilStore(governance.store);
  const records=new DecisionRecordStore(governance,writerFactory);
  const responses = {200:{description:'Workspace governance',content:{'application/json':{schema:GovernanceOverview}}},400:{description:'Invalid request',content:{'application/json':{schema:ErrorResponse}}},401:{description:'Authentication required',content:{'application/json':{schema:ErrorResponse}}},409:{description:'Configuration unavailable',content:{'application/json':{schema:ErrorResponse}}}};
  const security = [{ownerBearer:[]}];
  const approvals=governance.store.approvals;
  app.openapi(createRoute({method:'get',path:'/v1/governance/approvals',security,request:{query:z.object({cursor:EntityId.optional(),history:z.enum(['true','false']).optional()})},responses:{...responses,200:{description:'Action approval inbox',content:{'application/json':{schema:ApprovalPage}}}}}),async c=>c.json(await approvals.list(c.req.valid('query').cursor,c.req.valid('query').history==='true'),200));
  app.openapi(createRoute({method:'get',path:'/v1/governance/approvals/{id}',security,request:{params:IdParam},responses:{...responses,200:{description:'Exact action approval',content:{'application/json':{schema:ApprovalView}}}}}),async c=>c.json(await approvals.detail(c.req.valid('param').id),200));
  app.openapi(createRoute({method:'post',path:'/v1/governance/approvals/{id}/actions',security,request:{params:IdParam,body:{required:true,content:{'application/json':{schema:ApprovalDecision}}}},responses:{...responses,200:{description:'Approval outcome recorded',content:{'application/json':{schema:ApprovalView}}}}}),async c=>{const input=c.req.valid('json');return c.json(await approvals.decide(c.req.valid('param').id,input.action,input.reason),200);});
  const recordResponse={...responses,200:{description:'Decision evidence and export',content:{'application/json':{schema:DecisionRecord}}}};
  app.openapi(createRoute({method:'get',path:'/v1/governance/decisions/{id}',security,request:{params:IdParam},responses:recordResponse}),async c=>c.json(await records.detail(c.req.valid('param').id),200));
  app.openapi(createRoute({method:'post',path:'/v1/governance/decisions/{id}/verify-proposal',security,request:{params:IdParam},responses:recordResponse}),async c=>c.json(await records.verifyProposal(c.req.valid('param').id),200));
  app.openapi(createRoute({method:'post',path:'/v1/governance/decisions/{id}/export',security,request:{params:IdParam},responses:{...responses,200:{description:'Immutable Markdown snapshot',content:{'application/json':{schema:DecisionExport}}}}}),async c=>c.json(await records.export(c.req.valid('param').id),200));
  app.openapi(createRoute({method:'post',path:'/v1/governance/decisions/{id}/publish',security,request:{params:IdParam,body:{required:true,content:{'application/json':{schema:z.strictObject({expectedDestination:z.string().max(600)})}}}},responses:recordResponse}),async c=>c.json(await records.publish(c.req.valid('param').id,c.req.valid('json').expectedDestination),200));
  app.openapi(createRoute({method:'get',path:'/v1/governance',security,responses}),async c => c.json(await governance.overview(),200));
  app.openapi(createRoute({method:'put',path:'/v1/governance/source',security,request:{body:{required:true,content:{'application/json':{schema:GovernanceSourceConfig}}}},responses}),async c => c.json(await governance.configure(c.req.valid('json')),200));
  app.openapi(createRoute({method:'post',path:'/v1/governance/sync',security,responses}),async c => c.json(await governance.reconcile(true),200));
  app.openapi(createRoute({method:'post',path:'/v1/council/sessions',security,request:{headers:RequestHeaders,body:{required:true,content:{'application/json':{schema:CouncilStart}}}},responses:{...responses,200:{description:'Council task queued',content:{'application/json':{schema:CouncilSessionView}}}}}),async c=>c.json(await council.start(c.req.valid('json'),c.req.valid('header')['idempotency-key']),200));
  app.openapi(createRoute({method:'get',path:'/v1/governance/decisions',security,request:{query:z.object({cursor:EntityId.optional()})},responses:{...responses,200:{description:'Decision queue',content:{'application/json':{schema:DecisionPage}}}}}),async c=>c.json(await council.decisions(c.req.valid('query').cursor),200));
  app.openapi(createRoute({method:'post',path:'/v1/governance/decisions/{id}/actions',security,request:{params:IdParam,body:{required:true,content:{'application/json':{schema:DecisionAction}}}},responses:{...responses,200:{description:'Decision recorded',content:{'application/json':{schema:DecisionView}}}}}),async c=>{const input=c.req.valid('json');return c.json(await council.decide(c.req.valid('param').id,input.action,input.reason),200);});
  app.openapi(createRoute({method:'get',path:'/v1/governance/progress',security,responses:{...responses,200:{description:'Latest goal progress',content:{'application/json':{schema:GoalProgressList}}}}}),async c=>c.json(await council.progressList(),200));
  app.openapi(createRoute({method:'post',path:'/v1/governance/progress',security,request:{body:{required:true,content:{'application/json':{schema:GoalProgressInput}}}},responses:{...responses,200:{description:'Progress recorded',content:{'application/json':{schema:z.object({recorded:z.boolean()})}}}}}),async c=>c.json(await council.progress(c.req.valid('json')),200));
}
