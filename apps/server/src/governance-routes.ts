// SPDX-License-Identifier: AGPL-3.0-only
import { createRoute, type OpenAPIHono } from '@hono/zod-openapi';
import { z } from '@hono/zod-openapi';
import { CouncilStart, CouncilScheduleInput, CouncilBudget, ScheduleView, CouncilSessionView, DecisionAction, DecisionPage, DecisionView, EntityId, GoalProgressInput, GoalProgressList, IdParam, RequestHeaders, ErrorResponse, GovernanceOverview, GovernanceSave, GovernanceSaveRejected } from '@synauta/contracts';
import { WAITING_REQUESTS_MAX, WaitingRequests } from '@synauta/contracts';
import { visibleRooms } from './assistant.js';
import { CouncilStore } from './council-store.js';
import { GovernanceInvalid, type GovernanceStore } from './governance-store.js';
import { DecisionRecord, DecisionExport, ApprovalPage, ApprovalView, ApprovalDecision } from '@synauta/contracts';
import { DecisionRecordStore } from './decision-record-store.js';
import { NotificationStore } from './notification-store.js';
import { DigestStore } from './digest-store.js';
import type { NotificationFactory } from './notification-adapters.js';
import { NotificationSettings, NotificationPreferenceUpdate, DeliveryPage, DailyDigest, DigestPage } from '@synauta/contracts';
export function registerGovernance(app:OpenAPIHono, governance:GovernanceStore,notificationFactory?:NotificationFactory) {
  const council=new CouncilStore(governance.store);
  const records=new DecisionRecordStore(governance);
  const responses = {200:{description:'Workspace governance',content:{'application/json':{schema:GovernanceOverview}}},400:{description:'Invalid request',content:{'application/json':{schema:ErrorResponse}}},401:{description:'Authentication required',content:{'application/json':{schema:ErrorResponse}}},409:{description:'Configuration unavailable',content:{'application/json':{schema:ErrorResponse}}}};
  const security = [{ownerBearer:[]}];
  const notifications=new NotificationStore(governance.store,notificationFactory),digests=new DigestStore(governance.store,notifications);
  app.openapi(createRoute({method:'get',path:'/v1/governance/digests',security,request:{query:z.object({cursor:EntityId.optional()})},responses:{...responses,200:{description:'Daily digests',content:{'application/json':{schema:DigestPage}}}}}),async c=>c.json(await digests.list(c.req.valid('query').cursor),200));
  app.openapi(createRoute({method:'get',path:'/v1/governance/digests/{id}',security,request:{params:IdParam},responses:{...responses,200:{description:'Daily digest',content:{'application/json':{schema:DailyDigest}}}}}),async c=>c.json(await digests.detail(c.req.valid('param').id),200));
  app.openapi(createRoute({method:'get',path:'/v1/governance/notifications',security,responses:{...responses,200:{description:'Notification settings',content:{'application/json':{schema:NotificationSettings}}}}}),async c=>c.json(await notifications.settings(),200));
  app.openapi(createRoute({method:'put',path:'/v1/governance/notifications',security,request:{body:{required:true,content:{'application/json':{schema:NotificationPreferenceUpdate}}}},responses:{...responses,200:{description:'Notification settings',content:{'application/json':{schema:NotificationSettings}}}}}),async c=>c.json(await notifications.configure(c.req.valid('json').preferences,c.req.valid('json').expectedTargets),200));
  app.openapi(createRoute({method:'get',path:'/v1/governance/notifications/deliveries',security,request:{query:z.object({cursor:EntityId.optional()})},responses:{...responses,200:{description:'Delivery audit',content:{'application/json':{schema:DeliveryPage}}}}}),async c=>c.json(await notifications.list(c.req.valid('query').cursor),200));
  const approvals=governance.store.approvals;
  // v0.4.4: what the Inbox lists of these, for the command line and for assistants, who see only that something waits.
  app.openapi(createRoute({method:'get',path:'/v1/governance/waiting',security,responses:{...responses,200:{description:'Actions and Council decisions that wait for the owner, in short',content:{'application/json':{schema:WaitingRequests}}}}}),async c=>{
    const rooms=visibleRooms();
    const rows=(await governance.store.pool.query<{kind:'action'|'decision';id:string;room_id:string;title:string;expires_at:Date|null;created_at:Date;total:number}>(`SELECT *,count(*) OVER ()::int AS total FROM (
      SELECT 'action' AS kind,id,room_id,request->'decision'->>'statement' AS title,expires_at,created_at FROM approval_requests WHERE owner_id=$1 AND status='pending' AND expires_at>now()
      UNION ALL SELECT 'decision',id,room_id,statement,NULL,created_at FROM governance_decisions WHERE owner_id=$1 AND status='pending') waiting
      WHERE $2::uuid[] IS NULL OR room_id=ANY($2) ORDER BY kind,expires_at,created_at DESC,id LIMIT ${WAITING_REQUESTS_MAX}`,[governance.store.ownerId,rooms])).rows;
    const title=(r:typeof rows[number])=>!rooms?r.title:r.kind==='action'?'An agent asks the owner to approve an action.':'A Council decision waits for the owner.';
    return c.json(WaitingRequests.parse({total:rows[0]?.total??0,items:rows.map(r=>({kind:r.kind,id:r.id,roomId:r.room_id,title:title(r),expiresAt:r.expires_at?.toISOString()??null,createdAt:r.created_at.toISOString()}))}),200);
  });
  app.openapi(createRoute({method:'get',path:'/v1/governance/approvals',security,request:{query:z.object({cursor:EntityId.optional(),history:z.enum(['true','false']).optional()})},responses:{...responses,200:{description:'Action approval inbox',content:{'application/json':{schema:ApprovalPage}}}}}),async c=>c.json(await approvals.list(c.req.valid('query').cursor,c.req.valid('query').history==='true'),200));
  app.openapi(createRoute({method:'get',path:'/v1/governance/approvals/{id}',security,request:{params:IdParam},responses:{...responses,200:{description:'Exact action approval',content:{'application/json':{schema:ApprovalView}}}}}),async c=>c.json(await approvals.detail(c.req.valid('param').id),200));
  app.openapi(createRoute({method:'post',path:'/v1/governance/approvals/{id}/actions',security,request:{params:IdParam,body:{required:true,content:{'application/json':{schema:ApprovalDecision}}}},responses:{...responses,200:{description:'Approval outcome recorded',content:{'application/json':{schema:ApprovalView}}}}}),async c=>{const input=c.req.valid('json');return c.json(await approvals.decide(c.req.valid('param').id,input.action,input.reason),200);});
  const recordResponse={...responses,200:{description:'Decision evidence and export',content:{'application/json':{schema:DecisionRecord}}}};
  app.openapi(createRoute({method:'get',path:'/v1/governance/decisions/{id}',security,request:{params:IdParam},responses:recordResponse}),async c=>c.json(await records.detail(c.req.valid('param').id),200));
  app.openapi(createRoute({method:'post',path:'/v1/governance/decisions/{id}/export',security,request:{params:IdParam},responses:{...responses,200:{description:'Immutable Markdown snapshot',content:{'application/json':{schema:DecisionExport}}}}}),async c=>c.json(await records.export(c.req.valid('param').id),200));
  app.openapi(createRoute({method:'get',path:'/v1/governance',security,responses}),async c => c.json(await governance.overview(),200));
  app.openapi(createRoute({method:'put',path:'/v1/governance',security,request:{body:{required:true,content:{'application/json':{schema:GovernanceSave}}}},responses:{...responses,400:{description:'The rules are not valid',content:{'application/json':{schema:GovernanceSaveRejected}}}}}),async c => {
    const input=c.req.valid('json');
    try { return c.json(await governance.save(input.document,input.expectedRevisionId),200); }
    catch(error) { if(error instanceof GovernanceInvalid) return c.json({error:'governance_invalid' as const,issues:error.issues},400); throw error; }
  });
  app.openapi(createRoute({method:'get',path:'/v1/council/budget',security,responses:{...responses,200:{description:'Monthly operational allocation, not provider billing',content:{'application/json':{schema:CouncilBudget}}}}}),async c=>c.json(await council.budget(),200));
  app.openapi(createRoute({method:'get',path:'/v1/council/schedule',security,responses:{...responses,200:{description:'Opt-in daily Council',content:{'application/json':{schema:ScheduleView.nullable()}}}}}),async c=>c.json(await council.scheduleStatus(),200));
  app.openapi(createRoute({method:'put',path:'/v1/council/schedule',security,request:{headers:RequestHeaders,body:{required:true,content:{'application/json':{schema:CouncilScheduleInput}}}},responses:{...responses,200:{description:'Daily Council enabled',content:{'application/json':{schema:ScheduleView}}}}}),async c=>c.json(await council.configureSchedule(c.req.valid('json'),c.req.valid('header')['idempotency-key']),200));
  app.openapi(createRoute({method:'post',path:'/v1/council/sessions',security,request:{headers:RequestHeaders,body:{required:true,content:{'application/json':{schema:CouncilStart}}}},responses:{...responses,200:{description:'Council task queued',content:{'application/json':{schema:CouncilSessionView}}}}}),async c=>c.json(await council.start(c.req.valid('json'),c.req.valid('header')['idempotency-key']),200));
  app.openapi(createRoute({method:'get',path:'/v1/governance/decisions',security,request:{query:z.object({cursor:EntityId.optional(),pending:z.literal('true').optional()})},responses:{...responses,200:{description:'Decision queue',content:{'application/json':{schema:DecisionPage}}}}}),async c=>c.json(await council.decisions(c.req.valid('query').cursor,Boolean(c.req.valid('query').pending)),200));
  app.openapi(createRoute({method:'post',path:'/v1/governance/decisions/{id}/actions',security,request:{params:IdParam,body:{required:true,content:{'application/json':{schema:DecisionAction}}}},responses:{...responses,200:{description:'Decision recorded',content:{'application/json':{schema:DecisionView}}}}}),async c=>{const input=c.req.valid('json');return c.json(await council.decide(c.req.valid('param').id,input.action,input.reason),200);});
  app.openapi(createRoute({method:'post',path:'/v1/governance/decisions/{id}/resolve-question',security,request:{params:z.object({id:EntityId}),body:{required:true,content:{'application/json':{schema:z.strictObject({reason:z.string().trim().min(1).max(2000)})}}}},responses:{...responses,200:{description:'Question resolved by owner',content:{'application/json':{schema:z.object({resolved:z.boolean()})}}}}}),async c=>c.json(await council.resolveQuestion(c.req.valid('param').id,c.req.valid('json').reason),200));
  app.openapi(createRoute({method:'get',path:'/v1/governance/progress',security,responses:{...responses,200:{description:'Latest goal progress',content:{'application/json':{schema:GoalProgressList}}}}}),async c=>c.json(await council.progressList(),200));
  app.openapi(createRoute({method:'post',path:'/v1/governance/progress',security,request:{body:{required:true,content:{'application/json':{schema:GoalProgressInput}}}},responses:{...responses,200:{description:'Progress recorded',content:{'application/json':{schema:z.object({recorded:z.boolean()})}}}}}),async c=>c.json(await council.progress(c.req.valid('json')),200));
}
