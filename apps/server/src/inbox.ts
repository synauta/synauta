// SPDX-License-Identifier: AGPL-3.0-only
import {createRoute, z, type OpenAPIHono} from '@hono/zod-openapi';
import {ApprovalView, DecisionView, EntityId, PausedChainView, StepApprovalView, WorkItemView, WorkPlanView} from '@synauta/contracts';
import {CouncilStore} from './council-store.js';
import type {StepApprovals} from './step-approvals.js';

export async function pendingPages<T extends {id:string}>(read:(cursor?:string)=>Promise<{items:T[];nextCursor:string|null}>) {
  const rows = new Map<string,T>();
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    for (const row of page.items) rows.set(row.id,row);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return [...rows.values()];
}

const snapshot = z.object({
  items:z.array(WorkItemView), plans:z.array(WorkPlanView), steps:z.array(StepApprovalView),
  limits:z.array(PausedChainView), actions:z.array(ApprovalView), decisions:z.array(DecisionView),
  roomItems:z.array(WorkItemView), roomPlans:z.array(WorkPlanView),
});

/** Owner view only. Assistants keep using the separately scoped and redacted reads. */
export function registerInbox(app:OpenAPIHono, approvals:StepApprovals) {
  const store = approvals.runners.store, council = new CouncilStore(store);
  app.openapi(createRoute({method:'get',path:'/v1/inbox',security:[{ownerBearer:[]},{browserSession:[]}],
    request:{query:z.object({roomId:EntityId.optional()})},
    responses:{200:{description:'Owner waits and the open room',content:{'application/json':{schema:snapshot}}}}}),async c=>{
    const {roomId} = c.req.valid('query');
    if (roomId) await store.getRoom(roomId);
    // Settle expired steps before reading the decisions that replace them.
    const steps = await approvals.pending();
    const [items,plans,limits,actions,decisions,roomItems,roomPlans] = await Promise.all([
      store.work.list(),store.work.plans.waiting(),store.pausedChains(),
      pendingPages(cursor=>store.approvals.list(cursor,false)),
      pendingPages(cursor=>council.decisions(cursor,true)),
      roomId ? store.work.list(roomId) : [],roomId ? store.work.plans.list(roomId) : [],
    ]);
    return c.json({items,plans,steps,limits,actions,decisions,roomItems,roomPlans},200);
  });
}
