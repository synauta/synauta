// SPDX-License-Identifier: Apache-2.0
// A maker proposes a goal page and items. Another agent reviews both before the
// owner confirms the goal and budget. Selected items run one after
// another unless the owner marks them independent; an item with dependencies starts
// when they are accepted, and an item that ends unaccepted holds only its dependants.
import { z } from '@hono/zod-openapi';
import { AssistantActor, EntityId, ChecksNotRequired } from './rooms.js';
import { GoalPage, DecisionCard, StoredBriefing, WorkItemCreate, WorkOutcome, WorkState, WorkUsage } from './dispatch.js';

const ids = z.array(EntityId).max(8).default([]).refine(v => new Set(v).size === v.length, 'Duplicate reference');

export const WORK_PLAN_MAX_ITEMS = 40;
/**
 * done: every selected item has ended. completed: the owner accepted the plan once every selected item
 * was completed (P2).
 */
export const WorkPlanState = z.enum(['draft', 'running', 'paused', 'done', 'completed', 'stopped']);
export const WORK_PLAN_LIMIT_DEFAULTS = {seconds: 24 * 3600} as const;
export const WORK_PLAN_LIMIT_MAXIMUMS = {seconds: 14 * 24 * 3600, costUsd: 100000} as const;
/**
 * A plan's allowance across its items, planning and lead included (P5): execution time, and optionally a
 * cost limit for metered agents. When it is used up the plan pauses and no further turn starts; Extend adds to it.
 */
export const WorkPlanLimits = z.strictObject({
  seconds: z.number().int().min(60).max(WORK_PLAN_LIMIT_MAXIMUMS.seconds).default(WORK_PLAN_LIMIT_DEFAULTS.seconds),
  costUsd: z.number().min(0).max(WORK_PLAN_LIMIT_MAXIMUMS.costUsd).nullable().default(null),
});
/** Changes a plan's allowance (P5): the plan continues if it waited for it. A null `costUsd` removes the cost limit. */
export const WorkPlanExtend = z.strictObject({decisionId: EntityId.optional(), seconds: z.number().int().min(60).max(WORK_PLAN_LIMIT_MAXIMUMS.seconds).optional(), costUsd: z.number().min(0).max(WORK_PLAN_LIMIT_MAXIMUMS.costUsd).nullable().optional()})
  .refine(v => Object.keys(v).some(k => k !== 'decisionId'), 'Extend at least one limit');
export const WorkPlanCreate = z.strictObject({
  exploring: z.boolean().optional(), previousPlanId: EntityId.optional(),
  title: z.string().trim().min(1).max(200),
  /** The goal or plan the items come from, in the owner's words. */
  goal: z.string().trim().max(20000).default(''),
  limits: WorkPlanLimits.partial().default({}),
  /**
   * An agent of the room that owns the plan's result (P10): after each accepted item it integrates the work
   * as `integration` says, turns findings into new items, settles items that run out of rounds, and asks
   * the owner only what only the owner can decide.
   */
  lead: z.strictObject({participantId: EntityId, integration: z.string().trim().max(4000).default('')}).optional(),
  /**
   * An agent of the room that proposes the items from the goal (P1), and room messages or files
   * holding a plan document the agents can read.
   */
  planner: z.strictObject({participantId: EntityId, reviewerId: EntityId, messageIds: ids, attachmentIds: ids}),
}).refine(v => v.goal.length > 0 || v.planner.messageIds.length > 0 || v.planner.attachmentIds.length > 0, 'A planner needs a goal or a plan document');
/** Changes a plan's settings. */
export const WorkPlanUpdate = z.strictObject({finalApproval: z.boolean().optional(),
  /** The plan's lead, or null for none (P10). */
  lead: z.strictObject({participantId: EntityId, integration: z.string().trim().max(4000).default('')}).nullable().optional(),
  /** External check names the plan's items do not require (Q2), for example a contributor agreement gate. */
  checksNotRequired: ChecksNotRequired.optional(),
}).refine(v => v.finalApproval !== undefined || v.lead !== undefined || v.checksNotRequired !== undefined, 'Change the plan');
/** The owner's answer to the lead's question (P10): the plan continues and the lead goes on with it. */
export const WorkPlanAnswer = z.strictObject({decisionId: EntityId.optional(), note: z.string().trim().min(1).max(6000), questionId: EntityId.optional()});
/** Asks the planner to propose the items again, or for a change of a running plan, with the owner's note. */
export const WorkPlanRevise = z.strictObject({decisionId: EntityId.optional(), note: z.string().trim().min(1).max(6000)});
export const WorkPlanStart = z.strictObject({finalApproval: z.boolean().optional(), decisionId: EntityId.optional(),
  itemIds: z.array(EntityId).min(1).max(WORK_PLAN_MAX_ITEMS).refine(v => new Set(v).size === v.length, 'Duplicate item'),
});
/** Changes an item that has not started. */
/** Runs a stopped or failed item again, with other agents if the owner picks them. */
export const WorkPlanItemRerun = z.strictObject({
  makerId: EntityId.optional(),
  reviewerIds: z.array(EntityId).min(1).max(2).refine(v => new Set(v).size === v.length, 'Duplicate reviewer').optional(),
});
export const WorkPlanItemUpdate = z.strictObject({
  spec: WorkItemCreate.optional(), selected: z.boolean().optional(),
  /** Items of the same plan that must be accepted before this one starts. */
  dependsOn: z.array(EntityId).max(WORK_PLAN_MAX_ITEMS).refine(v => new Set(v).size === v.length, 'Duplicate dependency').optional(),
  /** Runs beside the one-at-a-time order, as soon as its dependencies are accepted. */
  independent: z.boolean().optional(),
  /** What the owner can try once the item is accepted; only Wait for me pauses. Null clears it. */
  waitForMe: z.boolean().optional(), milestone: z.string().trim().max(1000).nullable().optional(),
}).refine(v => v.spec !== undefined || v.selected !== undefined || v.dependsOn !== undefined || v.independent !== undefined || v.milestone !== undefined, 'Change the item or its selection');
/** `accept` completes a plan whose selected items have all completed (P2). */
export const WorkPlanControl = z.strictObject({reason:z.string().trim().max(2000).optional(), decisionId: EntityId.optional(), action: z.enum(['pause', 'resume', 'stop', 'accept'])});
/**
 * A proposed item is not selected; a selected item waits for its turn; a blocked item waits for an
 * item that ended without being accepted; a started item has its work item's state.
 */
export const WorkPlanItemStatus = z.enum(['proposed', 'selected', 'blocked', ...WorkState.options]);
export const WorkPlanItemView = z.strictObject({
  /** Its fixed code, such as "WEB-23"; the position is only its place in the order. Null from an older server. */
  code: z.string().nullable().default(null),
  id: EntityId, position: z.number().int().min(1), spec: WorkItemCreate, selected: z.boolean(),
  workItemId: EntityId.nullable(), status: WorkPlanItemStatus,
  dependsOn: z.array(EntityId).default([]), independent: z.boolean().default(false),
  /** Who added the item: the owner, the planner, or a maker's approved split. */
  origin: z.enum(['owner', 'planner', 'split', 'lead']).default('owner'),
  /** It waits while a change of the plan that affects it is decided. */
  held: z.boolean().default(false),
  /** The owner changed a proposed item, so a revision keeps it. */
  edited: z.boolean().default(false),
  /** The item ended without being accepted, and the owner let its dependants go on without it. */
  waived: z.boolean().default(false),
  /** What the owner can try once the item is accepted; only Wait for me pauses. */
  key: z.string().optional(), waitForMe: z.boolean().optional(), milestone: z.string().nullable().default(null),
  /** The items an approved split replaced this one with; it is met when all of them are. */
  replacedBy: z.array(EntityId).default([]),
  /** Why a blocked item cannot start. */
  blockedBy: z.string().nullable().default(null),
  /** The item's outcome; for an item replaced by a split, its parts' (P2). */
  outcome: WorkOutcome.nullable().default(null),
  /** Set when the owner's assistant made or changed this; absent for everything else (v0.4.4). */
  actor: AssistantActor.optional(),
});
/** One part of a change of a running plan, as the owner reads it. */
export const PlanChangePart = z.strictObject({
  kind: z.enum(['added', 'removed', 'split', 'title', 'brief', 'criteria', 'dependencies', 'goal', 'goal_page', 'budget']),
  /** The item it is about; null for the goal and the budget. */
  item: z.string().nullable(), before: z.string().default(''), after: z.string().default(''),
});
/** A change of a running plan: who asked, why, what changed, who reviewed it, and what waited. */
export const PlanChangeView = z.strictObject({
  id: EntityId, step: z.enum(['queued', 'writing', 'review', 'owner', 'applied', 'refused', 'declined']),
  /** The agent that asked; null for the owner, or an assistant named in `actor`. */
  requestedBy: EntityId.nullable(), actor: AssistantActor.optional(),
  reason: z.string(), evidence: z.string().optional(), items: z.array(z.string()),
  summary: z.string().nullable(), parts: z.array(PlanChangePart),
  /** The owner decides, because it touches the goal, the budget or something the goal page names. */
  changesGoal: z.boolean(),
  reviewedBy: EntityId.nullable(),
  refusals: z.array(z.strictObject({by: EntityId, reason: z.string(), recommendation: z.string()})),
  waited: z.array(z.string()), workItemId: EntityId.nullable(),
  createdAt: z.iso.datetime(), decidedAt: z.iso.datetime().nullable(),
});
export const WorkPlanView = z.strictObject({
  /** Rises with every change of the items or the budget. */
  version: z.number().int().default(1),
  /** Changes since work started, newest first. */
  changes: z.array(PlanChangeView).default([]),
  roomChecksNotRequired: ChecksNotRequired.optional(),
  /** Its fixed code, such as "WEB-P2". Null from an older server. */
  code: z.string().nullable().default(null),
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
  planningWait: EntityId.optional(),
  reviewerId: EntityId.optional(), goalDecisionId: EntityId.optional(), goalPage: GoalPage.optional(), exploring: z.boolean().optional(),
  confirmed: z.strictObject({version: z.number().int(), goal: z.string(), page: GoalPage, limits: WorkPlanLimits}).optional(),
  decisions: z.array(z.string()).optional(),
  asked: z.array(z.strictObject({at: z.iso.datetime(), reason: z.string()})).optional(),
  proposalReady: z.boolean().optional(),
  /** What the plan needs from the owner, for the Inbox: null when nothing. */
  waitingFor: z.enum(['paused', 'proposal', 'split', 'lead', 'blocked', 'acceptance']).nullable().default(null),
  /** How the plan stands for the owner, as for a work item (P2). */
  outcome: WorkOutcome.nullable().default(null),
  finalApproval: z.boolean().optional(),
  /** Work that its reviewers approve is accepted without the owner, as the room's table says for this plan (C1). */
  acceptsReviewed: z.boolean().default(false),
  /** The plan's lead and how it integrates accepted work, and the lead's work items, newest first (P10). */
  leadId: EntityId.nullable().default(null), integration: z.string().default(''),
  /** External check names the plan's items do not require (Q2). */
  checksNotRequired: z.array(z.string()).default([]),
  leadItems: z.array(z.strictObject({id: EntityId, title: z.string(), state: WorkState})).default([]),
  /** The lead's open question, to send with the answer. */
  leadQuestionId: EntityId.nullable().default(null),
  /** What the owner is asked to decide about the plan, as a decision card (P10). */
  decision: DecisionCard.nullable().default(null),
  /**
   * How much the plan asked of the owner (P10): decisions asked, and how long it waited for the owner
   * against how long the agents worked, in seconds.
   */
  measures: z.strictObject({decisions: z.number().int(), waitedSeconds: z.number(), workedSeconds: z.number()}).default({decisions: 0, waitedSeconds: 0, workedSeconds: 0}),
  /** Turns, execution time and cost across the plan's work items, planning included. */
  totals: WorkUsage.default({turns: 0, seconds: 0, costUsd: 0, estimatedUsd: 0, meteredUsd: 0, unpricedRuns: 0}),
  /** The plan's allowance (P5). */
  limits: WorkPlanLimits.default({seconds: WORK_PLAN_LIMIT_DEFAULTS.seconds, costUsd: null}),
  /** Set when the owner's assistant made or changed this; absent for everything else (v0.4.4). */
  actor: AssistantActor.optional(),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
}).openapi('WorkPlan');
/** What the owner, or an assistant for the owner, did to a plan (v0.4.4). Plans made before have no earlier entries. */
export const WorkPlanEventView = z.strictObject({id: EntityId, type: z.string(), detail: z.record(z.string(), z.unknown()), actor: AssistantActor.optional(), createdAt: z.iso.datetime()}).openapi('WorkPlanEvent');

export type WorkPlan = z.infer<typeof WorkPlanView>;
export type WorkPlanItem = z.infer<typeof WorkPlanItemView>;
export type PlanChangeItem = z.infer<typeof PlanChangeView>;
export type WorkPlanInput = z.infer<typeof WorkPlanCreate>;

/** Prefer a different model when the room has one. */
export function planRoles<T extends {enabled: boolean; id: string; modelId?: string; planningModel?: string | null | undefined}>(seats: T[], chosen?: string) {
  const agents = seats.filter(p => p.enabled && p.planningModel !== null);
  const maker = agents.find(p => p.id === chosen) ?? agents[0];
  const others = agents.filter(p => p !== maker);
  const reviewer = others.find(p => (p.planningModel ?? p.modelId) !== (maker?.planningModel ?? maker?.modelId)) ?? others[0];
  return {agents, maker, others, reviewer};
}
