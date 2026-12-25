// SPDX-License-Identifier: Apache-2.0
import { z } from '@hono/zod-openapi';
import { FailureReport } from './failures.js';
import { EntityId } from './rooms.js';

export const AdvisorTarget = z.strictObject({
  kind: z.enum(['item', 'plan', 'action', 'step', 'council']), id: EntityId,
});
const choice = EntityId.nullable();
export const AdvisorRequest = z.discriminatedUnion('op', [
  z.strictObject({op: z.literal('read'), target: AdvisorTarget.optional()}),
  z.strictObject({op: z.literal('history'), offset: z.number().int().nonnegative()}),
  z.strictObject({op: z.literal('room'), participantId: choice}),
  z.strictObject({op: z.literal('select'), target: AdvisorTarget, decisionId: EntityId, participantId: choice}),
  z.strictObject({op: z.literal('ask'), target: AdvisorTarget, decisionId: EntityId, participantId: EntityId, question: z.string().trim().min(1).max(4000)}),
]);
export type AdvisorInput = z.infer<typeof AdvisorRequest>;
export const AdvisorEvent = z.strictObject({
  type: z.enum(['selection','owner','advisor','failure','decision']), at: z.iso.datetime(),
  ownerDecision: z.boolean().optional(), participantId: choice, text: z.string(),
});
export const AdvisorThread = z.strictObject({
  decisionId: EntityId, question: z.string(), override: choice, events: z.array(AdvisorEvent),
  pending: z.boolean(), closed: z.boolean(),
});
export const AdvisorView = z.strictObject({
  roomDefault: choice, decisionId: choice, selected: choice, reason: z.string().nullable(),
  candidates: z.array(z.strictObject({participantId: EntityId, reason: z.string().nullable()})),
  conversations: z.array(AdvisorThread),
});
export type Advice = z.infer<typeof AdvisorView>;
// Deliberately separate from RunnerWork. No run, lease, room tools or action grants.
export const AdvisorJob = z.strictObject({id: EntityId, instanceId: EntityId, context: z.string()});
export const AdvisorReply = z.union([
  z.strictObject({id: EntityId, text: z.string().trim().min(1).max(12000)}),
  z.strictObject({id: EntityId, failure: z.union([FailureReport, z.literal('timeout')])}),
]);
