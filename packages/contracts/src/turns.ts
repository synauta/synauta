// SPDX-License-Identifier: Apache-2.0
// v0.4.1 P3 and P6: long-running work turns. What an agent is doing during a turn (its steps and
// tool use, never its private reasoning), the owner's guidance to a running turn, and the turn's
// time limit. Connectors and servers use these only after both negotiated `long-turns`.
import { z } from '@hono/zod-openapi';
import { AssistantActor, EntityId, RunView } from './rooms.js';

/** The kinds of tool use an ACP agent reports. Anything else is `other`. */
export const ACTIVITY_KINDS = ['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other'] as const;
export const ActivityKind = z.enum(ACTIVITY_KINDS);
export const ActivityStatus = z.enum(['pending', 'in_progress', 'completed', 'failed']);
/** One step of the agent's work: a tool call by its kind, a short title and how it went. No input, output or file contents. */
export const ActivityStep = z.strictObject({
  id: z.string().min(1).max(100),
  kind: ActivityKind,
  title: z.string().max(200),
  status: ActivityStatus,
});
/** One entry of the agent's own plan for the turn. */
export const ActivityPlanEntry = z.strictObject({content: z.string().max(200), status: z.enum(['pending', 'in_progress', 'completed'])});
/**
 * How the agent's working conversation started for this turn (P6 continuity):
 * new: a fresh conversation; continued: the same conversation as the item's last turn, still open;
 * resumed or loaded: reopened through the harness after a restart or a failed turn.
 */
export const ActivitySession = z.enum(['new', 'continued', 'resumed', 'loaded']);
/** What a connector sends during a turn: new or changed steps, the current plan, and counts. */
export const ActivityUpdate = z.strictObject({
  steps: z.array(ActivityStep).max(50).default([]),
  plan: z.array(ActivityPlanEntry).max(50).optional(),
  session: ActivitySession.optional(),
  /** Agent-internal notices (for example background-task notifications) kept out of the reply so far. */
  hiddenNotices: z.number().int().min(0).max(100000).optional(),
});
/** The most steps Synauta keeps for one turn; older steps drop off. */
export const ACTIVITY_STEP_LIMIT = 200;
export const TurnActivity = z.strictObject({
  steps: z.array(ActivityStep.extend({at: z.iso.datetime()})).max(ACTIVITY_STEP_LIMIT),
  plan: z.array(ActivityPlanEntry).max(50),
  session: ActivitySession.nullable(),
  hiddenNotices: z.number().int().min(0),
}).openapi('TurnActivity');

/** Guidance the owner adds to a running turn without stopping it. */
export const TurnGuidance = z.strictObject({text: z.string().trim().min(1).max(4000)});
export const GuidanceView = z.strictObject({
  id: EntityId, text: z.string(),
  /** pending: not yet given to the agent; delivered: the agent received it; expired: the turn ended first. */
  state: z.enum(['pending', 'delivered', 'expired']),
  /** Set when the owner's assistant made or changed this; absent for everything else (v0.4.4). */
  actor: AssistantActor.optional(),
  createdAt: z.iso.datetime(), deliveredAt: z.iso.datetime().nullable(),
}).openapi('TurnGuidance');
/** Gives a running turn more time: the deadline moves by this many minutes, within the item's remaining time. */
export const TurnExtend = z.strictObject({minutes: z.number().int().min(5).max(240)});
/** The longest a single turn may run, however it is extended. */
export const TURN_SECONDS_MAXIMUM = 86400;
/** A work item's running turn, as the owner sees it. */
export const RunningTurnView = z.strictObject({
  runId: EntityId, participantId: EntityId, startedAt: z.iso.datetime(), pausedUntil: z.iso.datetime().optional(), deadlineAt: z.iso.datetime(),
  /** False when the agent's connector cannot take a new deadline, guidance or report steps (it predates `long-turns`). */
  controls: z.boolean(),
}).openapi('RunningTurn');

export type ActivityUpdateInput = z.infer<typeof ActivityUpdate>;
export type ActivityStepInput = z.infer<typeof ActivityStep>;
export type TurnActivityView = z.infer<typeof TurnActivity>;
export type Guidance = z.infer<typeof GuidanceView>;

/** A run with the agent's steps, for Run details (P6). */
export const RunDetail = RunView.extend({activity: TurnActivity.nullable().default(null)}).openapi('RunDetail');
export type RunDetailView = z.infer<typeof RunDetail>;
