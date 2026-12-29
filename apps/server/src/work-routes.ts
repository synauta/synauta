// SPDX-License-Identifier: AGPL-3.0-only
// v0.4 Dispatch: work item API. Only the owner creates and steers work items.
import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { CodeView, EntityId, ErrorResponse, IdParam, WorkChecksUpdate, WorkControl, WorkDecision, WorkDetail, WorkExtend, WorkItemCreate, WorkItemView, WorkNote, WorkPlanControl, WorkPlanCreate, WorkPlanExtend, WorkPlanItemRerun, WorkPlanItemUpdate, WorkPlanRevise, WorkPlanStart, WorkPlanAnswer, WorkPlanEventView, WorkPlanUpdate, WorkPlanView, WorkReassign, GuidanceView, TurnExtend, TurnGuidance } from '@synauta/contracts';
import { AdvisorRequest, AdvisorView } from '@synauta/contracts';
import { currentLink, publicDestination } from './personal-links.js';
import { DomainError } from './errors.js';
import { AdvisorStore } from './advisor-store.js';
import type { RoomStore } from './store.js';

const security = [{ownerBearer: []}, {browserSession: []}];
const json = (schema: z.ZodType, description = 'Work item') => ({description, content: {'application/json': {schema}}});
const body = (schema: z.ZodType) => ({required: true as const, content: {'application/json': {schema}}});
const UndoDelegation = z.strictObject({eventId: EntityId});
const ItemParam = z.object({id: EntityId, itemId: EntityId});
const errors = {400: json(ErrorResponse, 'Invalid request'), 401: json(ErrorResponse, 'Authentication required'), 404: json(ErrorResponse, 'Not found'), 409: json(ErrorResponse, 'Conflict')};
export function registerWork(app: OpenAPIHono, store: RoomStore) {
  const advisor = new AdvisorStore(store);
  app.openapi(createRoute({method:'post',path:'/v1/rooms/{id}/advisor',security,
    request:{params:IdParam,body:body(AdvisorRequest)},responses:{...errors,200:json(AdvisorView,'Advisor and decision history')}}),
    async c=>c.json(await advisor.request(c.req.valid('param').id,AdvisorRequest.parse(await c.req.json())),200));
  const work = store.work;
  const OpenLink = z.strictObject({requestId: EntityId});
  app.openapi(createRoute({method: 'post', path: '/v1/work/{id}/sign-in-link', security: [{browserSession: []}],
    request: {params: IdParam, body: body(OpenLink)}, responses: {...errors, 200: json(z.object({url: z.string()}), 'Active personal sign-in')}}),
    async c => {
      if (c.req.header('authorization')) throw new DomainError('browser_required', 403);
      c.header('Cache-Control', 'private, no-store');
      const {requestId} = OpenLink.parse(c.req.valid('json'));
      const {url} = await work.openLink(c.req.valid('param').id, requestId);
      if (!await publicDestination(new URL(url).hostname)) throw new DomainError('sign_in_destination_unavailable', 409);
      // The owner may have answered or renewed while DNS was in flight.
      if (currentLink(requestId) !== url) throw new DomainError('sign_in_ended', 409);
      return c.json({url}, 200);
    });
  app.openapi(createRoute({method: 'post', path: '/v1/rooms/{id}/work', security, request: {params: IdParam, body: body(WorkItemCreate)}, responses: {...errors, 200: json(WorkItemView)}}),
    async c => c.json(await work.create(c.req.valid('param').id, WorkItemCreate.parse(await c.req.json())), 200));
  app.openapi(createRoute({method: 'get', path: '/v1/rooms/{id}/work', security, request: {params: IdParam}, responses: {...errors, 200: json(z.array(WorkItemView), 'Work items of the room')}}),
    async c => { await store.getRoom(c.req.valid('param').id); return c.json(await work.list(c.req.valid('param').id), 200); });
  app.openapi(createRoute({method: 'get', path: '/v1/work', security, responses: {...errors, 200: json(z.array(WorkItemView), 'Work items, waiting for you first')}}),
    async c => c.json(await work.list(), 200));
  app.openapi(createRoute({method: 'get', path: '/v1/codes/{code}', security, request: {params: z.object({code: z.string().max(40)})}, responses: {...errors, 200: json(CodeView, 'The room, plan or work item a code such as WEB-23 stands for')}}),
    async c => c.json(await store.findCode(c.req.valid('param').code), 200));
  app.openapi(createRoute({method: 'get', path: '/v1/work/{id}', security, request: {params: IdParam}, responses: {...errors, 200: json(WorkDetail)}}),
    async c => c.json(await work.get(c.req.valid('param').id), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/work/{id}/decision', security, request: {params: IdParam, body: body(WorkDecision)}, responses: {...errors, 200: json(WorkItemView)}}),
    async c => { const input = WorkDecision.parse(await c.req.json()); return c.json(await work.decide(c.req.valid('param').id, input.decision, input.note, input.waiveChecks, input.signIn, input.decisionId, input.answer), 200); });
  app.openapi(createRoute({method: 'post', path: '/v1/work/{id}/undo-delegation', security, request: {params: IdParam, body: body(UndoDelegation)}, responses: {...errors, 200: json(WorkItemView)}}),
    async c => c.json(await work.undoDelegation(c.req.valid('param').id, UndoDelegation.parse(await c.req.json()).eventId), 200));
  // Q2: the check names the owner does not require for this item.
  app.openapi(createRoute({method: 'put', path: '/v1/work/{id}/checks-not-required', security, request: {params: IdParam, body: body(WorkChecksUpdate)}, responses: {...errors, 200: json(WorkItemView)}}),
    async c => c.json(await work.setChecksNotRequired(c.req.valid('param').id, WorkChecksUpdate.parse(await c.req.json()).notRequired), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/work/{id}/stop', security, request: {params: IdParam}, responses: {...errors, 200: json(WorkItemView)}}),
    async c => c.json(await work.decide(c.req.valid('param').id, 'stop', ''), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/work/{id}/notes', security, request: {params: IdParam, body: body(WorkNote)}, responses: {...errors, 200: json(WorkItemView)}}),
    async c => c.json(await work.note(c.req.valid('param').id, WorkNote.parse(await c.req.json()).note), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/work/{id}/extend', security, request: {params: IdParam, body: body(WorkExtend)}, responses: {...errors, 200: json(WorkItemView)}}),
    async c => c.json(await work.extend(c.req.valid('param').id, WorkExtend.parse(await c.req.json())), 200));
  // P3 and P6: give a running turn more time, or guidance, without stopping it.
  app.openapi(createRoute({method: 'post', path: '/v1/work/{id}/extend-turn', security, request: {params: IdParam, body: body(TurnExtend)}, responses: {...errors, 200: json(WorkItemView)}}),
    async c => c.json(await work.extendTurn(c.req.valid('param').id, TurnExtend.parse(await c.req.json()).minutes), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/work/{id}/guidance', security, request: {params: IdParam, body: body(TurnGuidance)}, responses: {...errors, 200: json(GuidanceView, 'Guidance for the running turn')}}),
    async c => c.json(await work.guide(c.req.valid('param').id, TurnGuidance.parse(await c.req.json()).text), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/work/{id}/control', security, request: {params: IdParam, body: body(WorkControl)}, responses: {...errors, 200: json(WorkItemView)}}),
    async c => { const input = WorkControl.parse(await c.req.json()); return c.json(await work.control(c.req.valid('param').id, input.paused, input.decisionId), 200); });
  app.openapi(createRoute({method: 'post', path: '/v1/work/{id}/reassign', security, request: {params: IdParam, body: body(WorkReassign)}, responses: {...errors, 200: json(WorkItemView)}}),
    async c => { const input = WorkReassign.parse(await c.req.json()); return c.json(await work.reassign(c.req.valid('param').id, input.role, input.participantId, input.previousId, input.decisionId), 200); });

  // v0.4.1 work plans: proposed items the owner selects; selected items run in order.
  const plans = work.plans, plan = (description = 'Work plan') => json(WorkPlanView, description);
  app.openapi(createRoute({method: 'post', path: '/v1/rooms/{id}/plans', security, request: {params: IdParam, body: body(WorkPlanCreate)}, responses: {...errors, 200: plan()}}),
    async c => c.json(await plans.create(c.req.valid('param').id, WorkPlanCreate.parse(await c.req.json())), 200));
  app.openapi(createRoute({method: 'get', path: '/v1/rooms/{id}/plans', security, request: {params: IdParam}, responses: {...errors, 200: json(z.array(WorkPlanView), 'Work plans of the room')}}),
    async c => { await store.getRoom(c.req.valid('param').id); return c.json(await plans.list(c.req.valid('param').id), 200); });
  app.openapi(createRoute({method: 'get', path: '/v1/plans/waiting', security, responses: {...errors, 200: json(z.array(WorkPlanView), 'Work plans that need the owner, for the Inbox: paused, with a proposal to review, or with blocked items')}}),
    async c => c.json(await plans.waiting(), 200));
  app.openapi(createRoute({method: 'get', path: '/v1/plans/{id}', security, request: {params: IdParam}, responses: {...errors, 200: plan()}}),
    async c => c.json(await plans.get(c.req.valid('param').id), 200));
  // v0.4.4: what the owner, or an assistant for the owner, did to the plan.
  app.openapi(createRoute({method: 'get', path: '/v1/plans/{id}/history', security, request: {params: IdParam}, responses: {...errors, 200: json(z.array(WorkPlanEventView), 'Changes to the plan, oldest first')}}),
    async c => c.json(await plans.history(c.req.valid('param').id), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/plans/{id}/items', security, request: {params: IdParam, body: body(WorkItemCreate)}, responses: {...errors, 200: plan()}}),
    async c => c.json(await plans.addItem(c.req.valid('param').id, WorkItemCreate.parse(await c.req.json())), 200));
  app.openapi(createRoute({method: 'patch', path: '/v1/plans/{id}/items/{itemId}', security, request: {params: ItemParam, body: body(WorkPlanItemUpdate)}, responses: {...errors, 200: plan()}}),
    async c => { const p = c.req.valid('param'); return c.json(await plans.updateItem(p.id, p.itemId, WorkPlanItemUpdate.parse(await c.req.json())), 200); });
  app.openapi(createRoute({method: 'post', path: '/v1/plans/{id}/items/{itemId}/rerun', security, request: {params: ItemParam, body: body(WorkPlanItemRerun)}, responses: {...errors, 200: plan()}}),
    async c => { const p = c.req.valid('param'); return c.json(await plans.rerunItem(p.id, p.itemId, WorkPlanItemRerun.parse(await c.req.json())), 200); });
  app.openapi(createRoute({method: 'delete', path: '/v1/plans/{id}/items/{itemId}', security, request: {params: ItemParam}, responses: {...errors, 200: plan()}}),
    async c => { const p = c.req.valid('param'); return c.json(await plans.removeItem(p.id, p.itemId), 200); });
  app.openapi(createRoute({method: 'post', path: '/v1/plans/{id}/start', security, request: {params: IdParam, body: body(WorkPlanStart)}, responses: {...errors, 200: plan()}}),
    async c => { const input = WorkPlanStart.parse(await c.req.json()); return c.json(await plans.start(c.req.valid('param').id, input.itemIds, input.decisionId, input.finalApproval), 200); });
  app.openapi(createRoute({method: 'post', path: '/v1/plans/{id}/revise', security, request: {params: IdParam, body: body(WorkPlanRevise)}, responses: {...errors, 200: plan()}}),
    async c => { const input = WorkPlanRevise.parse(await c.req.json()); return c.json(await plans.revise(c.req.valid('param').id, input.note, input.decisionId), 200); });
  app.openapi(createRoute({method: 'patch', path: '/v1/plans/{id}', security, request: {params: IdParam, body: body(WorkPlanUpdate)}, responses: {...errors, 200: plan()}}),
    async c => c.json(await plans.update(c.req.valid('param').id, WorkPlanUpdate.parse(await c.req.json())), 200));
  // P5: raises the plan's allowance; a plan that paused for it continues.
  app.openapi(createRoute({method: 'post', path: '/v1/plans/{id}/extend', security, request: {params: IdParam, body: body(WorkPlanExtend)}, responses: {...errors, 200: plan()}}),
    async c => c.json(await plans.extend(c.req.valid('param').id, WorkPlanExtend.parse(await c.req.json())), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/plans/{id}/control', security, request: {params: IdParam, body: body(WorkPlanControl)}, responses: {...errors, 200: plan()}}),
    async c => { const input = WorkPlanControl.parse(await c.req.json()); return c.json(await plans.control(c.req.valid('param').id, input.action, false, input.decisionId, input.reason), 200); });
  app.openapi(createRoute({method: 'post', path: '/v1/plans/{id}/answer', security, request: {params: IdParam, body: body(WorkPlanAnswer)}, responses: {...errors, 200: plan()}}),
    async c => { const body = WorkPlanAnswer.parse(await c.req.json()); return c.json(await plans.answer(c.req.valid('param').id, body.note, body.questionId, body.decisionId), 200); });
}
