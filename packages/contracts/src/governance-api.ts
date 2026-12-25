// SPDX-License-Identifier: Apache-2.0
import { z } from '@hono/zod-openapi';
import { EntityId } from './rooms.js';
import { GovernanceBundle, GovernanceId, DecisionLevel, GoalStatus, GOVERNANCE_DOCUMENT_MAX_BYTES } from './governance.js';

export const GovernanceRevision = z.strictObject({
  id: EntityId, number: z.number().int().positive(), document: z.string(), snapshot: GovernanceBundle, activatedAt: z.iso.datetime(),
});
export const GovernanceOverview = z.strictObject({ revision: GovernanceRevision.nullable(), template: z.string() });
/** The owner's edit. expectedRevisionId guards against overwriting a newer save. */
export const GovernanceSave = z.strictObject({ document: z.string().max(GOVERNANCE_DOCUMENT_MAX_BYTES), expectedRevisionId: EntityId.nullable() });
export const GovernanceSaveRejected = z.strictObject({ error: z.literal('governance_invalid'), issues: z.array(z.strictObject({ path: z.string(), message: z.string() })) });
export const DecisionSubmission = z.strictObject({
  statement: z.string().trim().min(1).max(4000), rationale: z.string().trim().min(1).max(8000), goal: GovernanceId,
  category: z.string().regex(/^[a-z][a-z0-9_]{0,79}$/), estimatedCostUsd: z.number().finite().min(0).max(1_000_000).nullable(),
  changesGovernance: z.boolean(), dissent: z.array(z.string().max(2000)).max(16), proposedLevel: DecisionLevel.optional(),
  reviewOf:EntityId.optional(),
  answersAsk:EntityId.optional(),
  progress:z.strictObject({status:GoalStatus,note:z.string().trim().min(1).max(4000)}).optional(),
});
export const GoalProgressInput = z.strictObject({goal:GovernanceId, status:GoalStatus, note:z.string().trim().min(1).max(4000)});
export const CouncilStart = z.strictObject({roomId:EntityId, agents:z.array(z.strictObject({role:GovernanceId,participantId:EntityId})).min(2).max(16)});
export const CouncilDecisionRequest = z.strictObject({requestId:EntityId, decision:DecisionSubmission});
export const DecisionView = z.strictObject({id:EntityId,sessionId:EntityId,roomId:EntityId,revisionId:EntityId,runId:EntityId.nullable(),goal:GovernanceId,statement:z.string(),rationale:z.string(),dissent:z.array(z.string()),level:DecisionLevel,rule:z.string(),status:z.enum(['recorded','pending','approved','rejected','asked']),malformed:z.boolean(),question:z.strictObject({text:z.string(),resolvedAt:z.iso.datetime().nullable(),resolution:z.string().nullable()}).nullable().default(null),answers:z.array(EntityId).default([]),classificationInput:DecisionSubmission,createdAt:z.iso.datetime()});
export const DecisionAction = z.strictObject({action:z.enum(['approve','reject','ask']),reason:z.string().trim().max(2000).default('')}).refine(value=>value.action!=='ask'||value.reason.length>0,'Ask requires a question');
export const CouncilSessionView = z.strictObject({id:EntityId,roomId:EntityId,revisionId:EntityId,taskId:EntityId,createdAt:z.iso.datetime()});
export const DecisionPage = z.strictObject({items:z.array(DecisionView),nextCursor:EntityId.nullable()});
/**
 * What waits for the owner under governance, in short (v0.4.4): actions agents want approved and Council decisions.
 * An assistant sees that something waits in its rooms, not what is asked; `total` counts all, `items` holds the first.
 */
export const WAITING_REQUESTS_MAX = 200;
export const WaitingRequest = z.strictObject({kind:z.enum(['action','decision']),id:EntityId,roomId:EntityId,title:z.string(),expiresAt:z.iso.datetime().nullable(),createdAt:z.iso.datetime()});
export const WaitingRequests = z.strictObject({items:z.array(WaitingRequest),total:z.number().int().min(0)}).openapi('WaitingRequests');
export type WaitingRequestItem=z.infer<typeof WaitingRequest>;
export type GovernanceState=z.infer<typeof GovernanceOverview>;
export type GovernanceDecision=z.infer<typeof DecisionView>;
export type GovernanceDecisionPage=z.infer<typeof DecisionPage>;
export type CouncilSession=z.infer<typeof CouncilSessionView>;

export const GoalProgressView=GoalProgressInput.extend({revisionId:EntityId,recordedAt:z.iso.datetime(),decisionId:EntityId.nullable().default(null)});
export const GoalProgressList=z.array(GoalProgressView);
export type GoalProgressEntry=z.infer<typeof GoalProgressView>;

export const CouncilScheduleInput=CouncilStart.extend({revisionId:EntityId,unavailable:z.enum(['wait','skip']).default('wait')});
export const CouncilBudget=z.strictObject({amountsTruncated:z.boolean().default(false),month:z.string(),timezone:z.literal('UTC'),limitUsd:z.number().nonnegative(),reportedUsd:z.number().nonnegative(),allocatedUsd:z.number().nonnegative(),remainingUsd:z.number().nonnegative(),unknownRuns:z.number().int().nonnegative(),activeSessions:z.number().int().nonnegative(),sessions:z.number().int().nonnegative()});
export type CouncilBudgetView=z.infer<typeof CouncilBudget>;
