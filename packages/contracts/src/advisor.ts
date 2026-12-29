// SPDX-License-Identifier: Apache-2.0
import { z } from '@hono/zod-openapi';
import { FailureReport } from './failures.js';
import { EntityId } from './rooms.js';

export const AdvisorTarget = z.strictObject({
  kind: z.enum(['item', 'plan', 'action', 'step', 'council']), id: EntityId,
});
const choice = EntityId.nullable();
/** `advice` asks an independent agent. `explain` asks the agent that asked: it only explains its card. */
export const AdviceMode = z.enum(['advice', 'explain']);
export const AdvisorRequest = z.discriminatedUnion('op', [
  z.strictObject({op: z.literal('read'), target: AdvisorTarget.optional()}),
  z.strictObject({op: z.literal('history'), offset: z.number().int().nonnegative()}),
  z.strictObject({op: z.literal('room'), participantId: choice}),
  z.strictObject({op: z.literal('select'), target: AdvisorTarget, decisionId: EntityId, participantId: choice}),
  z.strictObject({op: z.literal('ask'), target: AdvisorTarget, decisionId: EntityId, participantId: EntityId, question: z.string().trim().min(1).max(4000), mode: AdviceMode.optional()}),
  // A waiting question is withdrawn, or given again (moved, or Ask again after a failure) without retyping.
  z.strictObject({op: z.literal('withdraw'), target: AdvisorTarget, decisionId: EntityId}),
  z.strictObject({op: z.literal('resend'), target: AdvisorTarget, decisionId: EntityId, participantId: EntityId, mode: AdviceMode}),
]);
export type AdvisorInput = z.infer<typeof AdvisorRequest>;
export const AdvisorEvent = z.strictObject({
  // `explanation` is a reply from the agent whose work it is, never independent advice.
  type: z.enum(['selection','owner','advisor','explanation','failure','withdrawn','decision']), at: z.iso.datetime(),
  ownerDecision: z.boolean().optional(), participantId: choice, text: z.string(), mode: AdviceMode.optional(),
});
export const AdvisorThread = z.strictObject({
  decisionId: EntityId, question: z.string(), override: choice, events: z.array(AdvisorEvent),
  pending: z.boolean(), closed: z.boolean(),
  /** Who the waiting question is with, its kind, and whether that agent has started on it. */
  participantId: choice.optional(), mode: AdviceMode.optional(), started: z.boolean().optional(),
});
export const AdvisorView = z.strictObject({
  roomDefault: choice, decisionId: choice, selected: choice, reason: z.string().nullable(),
  candidates: z.array(z.strictObject({participantId: EntityId, reason: z.string().nullable(),
    /** Why a question would wait now, such as work in progress, or null when it can start at once. */
    busy: z.string().nullable().optional(),
    /** Setup confirmed that this agent's program advises in its own session beside work. */
    parallel: z.boolean().optional()})),
  /** The agent whose work this card is, for Ask this agent, and why it cannot be asked now. */
  source: choice.optional(), sourceReason: z.string().nullable().optional(),
  /** Why a question to the agent that asked would wait now, or null. */
  sourceBusy: z.string().nullable().optional(),
  /** An eligible agent that is free now, when the chosen one is busy. */
  free: choice.optional(),
  conversations: z.array(AdvisorThread),
});
export type Advice = z.infer<typeof AdvisorView>;
// Deliberately separate from RunnerWork. No run, lease, room tools or action grants.
export const AdvisorJob = z.strictObject({id: EntityId, instanceId: EntityId, context: z.string()});
export const AdvisorReply = z.union([
  z.strictObject({id: EntityId, text: z.string().trim().min(1).max(12000)}),
  z.strictObject({id: EntityId, failure: z.union([FailureReport, z.literal('timeout')])}),
]);
