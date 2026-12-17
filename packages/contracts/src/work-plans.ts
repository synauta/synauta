// SPDX-License-Identifier: Apache-2.0
// v0.4.1 work plans: a goal with proposed work items that the owner selects and
// starts. A planner agent can propose the items (P1). Selected items run one after
// another unless the owner marks them independent; an item with dependencies starts
// when they are accepted, and an item that ends unaccepted holds only its dependants.
import { z } from '@hono/zod-openapi';
import { EntityId } from './rooms.js';
import { StoredBriefing, WorkItemCreate, WorkOutcome, WorkState } from './dispatch.js';

const ids = z.array(EntityId).max(8).default([]).refine(v => new Set(v).size === v.length, 'Duplicate reference');

export const WORK_PLAN_MAX_ITEMS = 40;
/**
 * done: every selected item has ended. completed: the owner accepted the plan once every selected item
 * was completed (P2).
 */
export const WorkPlanState = z.enum(['draft', 'running', 'paused', 'done', 'completed', 'stopped']);
export const WorkPlanCreate = z.strictObject({
  title: z.string().trim().min(1).max(200),
  /** The goal or plan the items come from, in the owner's words. */
  goal: z.string().trim().max(20000).default(''),
  items: z.array(WorkItemCreate).max(WORK_PLAN_MAX_ITEMS).default([]),
  /**
   * An agent of the room that proposes the items from the goal (P1), and room messages or files
   * holding a plan document the agents can read.
   */
  planner: z.strictObject({participantId: EntityId, messageIds: ids, attachmentIds: ids}).optional(),
}).refine(v => !v.planner || v.goal.length > 0 || v.planner.messageIds.length > 0 || v.planner.attachmentIds.length > 0, 'A planner needs a goal or a plan document');
/** Asks the planner to propose the items again, with the owner's note. */
export const WorkPlanRevise = z.strictObject({note: z.string().trim().min(1).max(6000)});
export const WorkPlanStart = z.strictObject({
  itemIds: z.array(EntityId).min(1).max(WORK_PLAN_MAX_ITEMS).refine(v => new Set(v).size === v.length, 'Duplicate item'),
});
/** Changes an item that has not started. */
export const WorkPlanItemUpdate = z.strictObject({
  spec: WorkItemCreate.optional(), selected: z.boolean().optional(),
  /** Items of the same plan that must be accepted before this one starts. */
  dependsOn: z.array(EntityId).max(WORK_PLAN_MAX_ITEMS).refine(v => new Set(v).size === v.length, 'Duplicate dependency').optional(),
  /** Runs beside the one-at-a-time order, as soon as its dependencies are accepted. */
  independent: z.boolean().optional(),
}).refine(v => v.spec !== undefined || v.selected !== undefined || v.dependsOn !== undefined || v.independent !== undefined, 'Change the item or its selection');
/** `accept` completes a plan whose selected items have all completed (P2). */
export const WorkPlanControl = z.strictObject({action: z.enum(['pause', 'resume', 'stop', 'accept'])});
/**
 * A proposed item is not selected; a selected item waits for its turn; a blocked item waits for an
 * item that ended without being accepted; a started item has its work item's state.
 */
export const WorkPlanItemStatus = z.enum(['proposed', 'selected', 'blocked', ...WorkState.options]);
export const WorkUsage = z.strictObject({turns: z.number().int(), seconds: z.number(), costUsd: z.number()});
export const WorkPlanItemView = z.strictObject({
  id: EntityId, position: z.number().int().min(1), spec: WorkItemCreate, selected: z.boolean(),
  workItemId: EntityId.nullable(), status: WorkPlanItemStatus,
  dependsOn: z.array(EntityId).default([]), independent: z.boolean().default(false),
  /** Who added the item: the owner, the planner, or a maker's approved split. */
  origin: z.enum(['owner', 'planner', 'split']).default('owner'),
  /** The owner changed a proposed item, so a revision keeps it. */
  edited: z.boolean().default(false),
  /** The item ended without being accepted, and the owner let its dependants go on without it. */
  waived: z.boolean().default(false),
  /** The items an approved split replaced this one with; it is met when all of them are. */
  replacedBy: z.array(EntityId).default([]),
  /** Why a blocked item cannot start. */
  blockedBy: z.string().nullable().default(null),
  /** The item's outcome; for an item replaced by a split, its parts' (P2). */
  outcome: WorkOutcome.nullable().default(null),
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
  /** The planner, and the work item that runs its planning turns (P1). */
  plannerId: EntityId.nullable().default(null), planningItemId: EntityId.nullable().default(null),
  /** What the plan needs from the owner, for the Inbox: null when nothing. */
  waitingFor: z.enum(['paused', 'proposal', 'split', 'blocked', 'acceptance']).nullable().default(null),
  /** How the plan stands for the owner, as for a work item (P2). */
  outcome: WorkOutcome.nullable().default(null),
  /** Turns, execution time and cost across the plan's work items, planning included. */
  totals: WorkUsage.default({turns: 0, seconds: 0, costUsd: 0}),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
}).openapi('WorkPlan');

export type WorkPlan = z.infer<typeof WorkPlanView>;
export type WorkPlanItem = z.infer<typeof WorkPlanItemView>;
export type WorkPlanInput = z.infer<typeof WorkPlanCreate>;
