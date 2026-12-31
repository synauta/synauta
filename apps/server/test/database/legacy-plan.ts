// SPDX-License-Identifier: AGPL-3.0-only
// Seed the drafts that existed before plan review. The public creation path now always starts a review.
import {WorkItemCreate, WorkPlanLimits} from '@synauta/contracts';
import type {z} from '@hono/zod-openapi';
import type {WorkPlanStore} from '../../src/work-plan-store.js';
import {restamp, stamp, textBy} from '../../src/assistant.js';

export async function legacyPlan(plans: WorkPlanStore, roomId: string, input: {
  title: string; goal?: string; items?: z.input<typeof WorkItemCreate>[]; limits?: z.input<typeof WorkPlanLimits>;
  planner?: {participantId: string}; lead?: {participantId: string; integration: string};
}) {
  const {store, work} = plans;
  const id = await store.transaction(async c => {
    const room = await store.room(c, roomId, true);
    const plan = (await c.query<{id: string; ref: string; assistant: unknown}>(`INSERT INTO work_plans(owner_id,room_id,title,goal,planner_id,limits,assistant)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [store.ownerId,roomId,input.title,input.goal ?? '',input.planner?.participantId,
      JSON.stringify(WorkPlanLimits.parse(input.limits ?? {})),restamp(null,true)])).rows[0]!;
    for (const [i, raw] of (input.items ?? []).entries()) {
      const spec = WorkItemCreate.parse(raw);
      await work.validate(c, room, spec);
      await c.query('INSERT INTO work_plan_items(plan_id,position,spec,assistant) VALUES ($1,$2,$3,$4)', [plan.id,i+1,JSON.stringify(spec),restamp(null,true)]);
    }
    await c.query("INSERT INTO work_plan_events(plan_id,type,detail,assistant) VALUES ($1,'created','{}',$2)", [plan.id,stamp()]);
    if (input.planner) {
      const item = await work.createPlanning(c,room,{ref: plan.ref,title: 'Plan: '+input.title,brief: input.goal!,plannerId: input.planner.participantId,
        reviewerId: null,messageIds: [],attachmentIds: [],carry: '',textBy: textBy(plan)});
      await c.query('UPDATE work_plans SET planning_item_id=$2,"references"=$3 WHERE id=$1',[plan.id,item.id,JSON.stringify({planningItemIds:[item.id]})]);
    } else await store.append(c,roomId,'system','Plan',`Plan ${room.code}-${plan.ref} "${input.title}" proposed.`, {destination: {kind:'plan',id:plan.id}});
    return plan.id;
  });
  return input.lead ? plans.update(id, {lead: input.lead}) : plans.get(id);
}
