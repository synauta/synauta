// SPDX-License-Identifier: Apache-2.0
// v0.4.1 work plans: a goal with proposed work items that the owner selects and
// starts. Selected items run one after another; the next starts when the owner
// accepts the previous one.
import { z } from '@hono/zod-openapi';
import { EntityId } from './rooms.js';
import { StoredBriefing, WorkItemCreate, WorkState } from './dispatch.js';

export const WORK_PLAN_MAX_ITEMS = 40;
export const WorkPlanState = z.enum(['draft', 'running', 'paused', 'done', 'stopped']);
export const WorkPlanCreate = z.strictObject({
  title: z.string().trim().min(1).max(200),
  /** The goal or plan the items come from, in the owner's words. */
  goal: z.string().trim().max(20000).default(''),
  items: z.array(WorkItemCreate).max(WORK_PLAN_MAX_ITEMS).default([]),
});
export const WorkPlanStart = z.strictObject({
  itemIds: z.array(EntityId).min(1).max(WORK_PLAN_MAX_ITEMS).refine(v => new Set(v).size === v.length, 'Duplicate item'),
});
/** Changes an item that has not started. */
export const WorkPlanItemUpdate = z.strictObject({spec: WorkItemCreate.optional(), selected: z.boolean().optional()})
  .refine(v => v.spec !== undefined || v.selected !== undefined, 'Change the item or its selection');
export const WorkPlanControl = z.strictObject({action: z.enum(['pause', 'resume', 'stop'])});
/** A proposed item is not selected; a selected item waits for its turn; a started item has its work item's state. */
export const WorkPlanItemStatus = z.enum(['proposed', 'selected', ...WorkState.options]);
export const WorkPlanItemView = z.strictObject({
  id: EntityId, position: z.number().int().min(1), spec: WorkItemCreate, selected: z.boolean(),
  workItemId: EntityId.nullable(), status: WorkPlanItemStatus,
});
export const WorkPlanView = z.strictObject({
  id: EntityId, roomId: EntityId, title: z.string(), goal: z.string(), state: WorkPlanState,
  /** Why the plan waits for the owner, when it is paused. */
  pending: z.string().nullable(),
  /**
   * A briefing for the owner: the plan's own when it is paused, otherwise the briefing of
   * its current item while that item waits for the owner.
   */
  briefing: StoredBriefing.nullable().default(null),
  items: z.array(WorkPlanItemView),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
}).openapi('WorkPlan');

export type WorkPlan = z.infer<typeof WorkPlanView>;
export type WorkPlanItem = z.infer<typeof WorkPlanItemView>;
export type WorkPlanInput = z.infer<typeof WorkPlanCreate>;
