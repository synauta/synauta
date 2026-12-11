// SPDX-License-Identifier: Apache-2.0
import { z } from '@hono/zod-openapi';
import { EntityId } from './rooms.js';

/**
 * An agent asked its connector to approve one step (an ACP permission request),
 * and the connection lets the owner answer in Synauta instead of a terminal.
 * The options are the agent's own; Synauta only relays the owner's choice.
 */
export const StepApprovalOption = z.strictObject({
  optionId: z.string().min(1).max(200),
  name: z.string().trim().min(1).max(200),
  kind: z.enum(['allow_once', 'allow_always', 'reject_once', 'reject_always']),
});
export const StepApprovalRequest = z.strictObject({
  fencingToken: z.number().int().positive(),
  requestKey: EntityId,
  title: z.string().trim().min(1).max(300),
  detail: z.string().max(4000),
  options: z.array(StepApprovalOption).min(1).max(8),
});
export const StepApprovalStatus = z.enum(['pending', 'selected', 'expired', 'cancelled']);
/** What the connector polls for while the agent waits. */
export const StepApprovalState = z.strictObject({
  id: EntityId,
  status: StepApprovalStatus,
  optionId: z.string().max(200).nullable(),
});
export const StepApprovalWait = z.strictObject({fencingToken: z.number().int().positive()});
export const StepApprovalView = z.strictObject({
  id: EntityId,
  roomId: EntityId,
  roomTitle: z.string(),
  runId: EntityId,
  participantId: EntityId,
  agentName: z.string(),
  title: z.string(),
  detail: z.string(),
  options: z.array(StepApprovalOption),
  status: StepApprovalStatus,
  optionId: z.string().nullable(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  decidedAt: z.iso.datetime().nullable(),
});
export const StepApprovalDecision = z.strictObject({optionId: z.string().min(1).max(200)});
export type StepApprovalOptionInput = z.infer<typeof StepApprovalOption>;
export type StepApprovalRequestInput = z.infer<typeof StepApprovalRequest>;
export type StepApproval = z.infer<typeof StepApprovalView>;
