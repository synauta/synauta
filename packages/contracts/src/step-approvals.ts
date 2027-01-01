// SPDX-License-Identifier: Apache-2.0
import { z } from '@hono/zod-openapi';
import { AuthorizationRow, AuthorizationValue } from './authorization.js';
import { EntityId } from './rooms.js';

/**
 * An agent asked its connector to approve one step (an ACP permission request),
 * and the connection lets the owner answer in Synauta instead of a terminal.
 * Only an exact, one-time option can be selected by rule. Other choices stay with the owner.
 */
export const StepApprovalOption = z.strictObject({
  optionId: z.string().min(1).max(200),
  name: z.string().trim().min(1).max(200),
  kind: z.enum(['allow_once', 'allow_always', 'reject_once', 'reject_always']),
});
export const stepRows = {
  read: 'own_work', edit: 'own_work', command: 'own_work', push: 'share', release: 'release',
  install: 'dependency', spend: 'spend', send: 'publish', delete: 'delete', permissions: 'delete', unknown: null,
} as const satisfies Record<string, AuthorizationRow | null>;
export const StepScope = z.enum(['item', 'room']);
export type StepScope = z.infer<typeof StepScope>;
export const StepFacts = z.strictObject({
  kind: z.enum(Object.keys(stepRows) as [keyof typeof stepRows, ...(keyof typeof stepRows)[]]),
  target: z.string().min(1).max(300).nullable(),
  reversible: z.boolean().nullable(),
  agentReason: z.string().min(1).max(500).nullable(),
  // Only the connector can establish these facts. A missing proof always asks.
  proof: z.strictObject({
    binding: EntityId, item: EntityId,
    rule: z.enum(['file', 'command', 'local']),
  }).optional(),
});
export type StepFacts = z.infer<typeof StepFacts>;
export const PROJECT_CODE_WARNING = 'A test or build runs the project’s code, including the agent’s changes, and can do whatever that code does.';
export const StepApprovalRequest = z.strictObject({
  fencingToken: z.number().int().positive(),
  requestKey: EntityId,
  facts: StepFacts.optional(),
  use: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  requestedAt: z.iso.datetime().optional(),
  title: z.string().trim().min(1).max(300),
  detail: z.string().max(4000),
  options: z.array(StepApprovalOption).min(1).max(8),
});
/**
 * How a request stands. Nobody answered: `lapsed` (the agent's program stopped waiting, or the turn ended by itself) or
 * `expired` (the waiting limit or turn time ran out). `selected`: the owner allowed or refused. `cancelled`: the turn was stopped.
 */
export const StepApprovalStatus = z.enum(['pending', 'selected', 'lapsed', 'expired', 'cancelled']);
/** What the connector polls for while the agent waits. */
export const StepApprovalState = z.strictObject({
  id: EntityId,
  recheck: z.string().optional(),
  refusal: z.string().optional(),
  deadlineAt: z.iso.datetime().optional(),
  expiresAt: z.iso.datetime().optional(),
  status: StepApprovalStatus,
  optionId: z.string().max(200).nullable(),
});
/** `lapsed`: the agent's program no longer waits, so the request closes as unanswered. */
export const StepApprovalWait = z.strictObject({fencingToken: z.number().int().positive(), lapsed: z.literal(true).optional()});
export const StepApprovalView = z.strictObject({
  facts: StepFacts.optional(),
  row: AuthorizationRow.nullable().optional(),
  /** What the room's table says for that row now. */
  rowValue: AuthorizationValue.nullable().default(null),
  id: EntityId,
  roomId: EntityId,
  roomTitle: z.string(),
  /** The room's briefing language, for the card's own words. */
  language: z.string().default('en'),
  runId: EntityId,
  participantId: EntityId,
  agentName: z.string(),
  title: z.string(),
  detail: z.string(),
  options: z.array(StepApprovalOption),
  status: StepApprovalStatus,
  optionId: z.string().nullable(),
  createdAt: z.iso.datetime(),
  /** Program cutoff when measured. expiresAt is the last usable instant including the room cap. */
  programExpiresAt: z.iso.datetime().nullable().optional(),
  expiresAt: z.iso.datetime(),
  decidedAt: z.iso.datetime().nullable(),
  /** The work item whose turn asks, so a card can name it and appear with it. */
  itemId: EntityId.nullable().default(null),
  itemTitle: z.string().nullable().default(null),
  itemCode: z.string().nullable().default(null),
  /** The room's repository, by name. */
  repository: z.string().nullable().default(null),
  /** Wider answers that Synauta offers: only for an exact repository command that the connector placed in the item's copy. */
  allow: z.array(StepScope).default([]),
});
/** A step that nobody answered in the turn that just ended. It was not done, and it can no longer be allowed. */
export const MissedStepView = z.strictObject({
  /** The id of the closed request, the same as in its `StepApprovalView`. */
  id: EntityId, title: z.string(), detail: z.string(), agentName: z.string(), endedAt: z.iso.datetime(),
}).openapi('MissedStep');
export type MissedStep = z.infer<typeof MissedStepView>;
/**
 * What Synauta recorded about a step that an agent asked permission for during a turn, for the item's history. It stands
 * beside the agent's own account of the turn, which can call an unanswered request a refusal. `unanswered`: nobody
 * answered in time; `refused_later`: nobody answered in time, and the owner refused the step afterwards on the item's
 * card; `stopped`: the turn was stopped first.
 */
export const StepRecordView = z.strictObject({
  id: EntityId, title: z.string(), detail: z.string(), agentName: z.string(),
  outcome: z.enum(['open', 'allowed', 'refused', 'unanswered', 'refused_later', 'stopped']),
  askedAt: z.iso.datetime(), endedAt: z.iso.datetime().nullable(),
}).openapi('StepRecord');
export type StepRecord = z.infer<typeof StepRecordView>;
/** With a scope, the one-time allow also allows the same command without asking, for this work item or in this room. */
export const StepApprovalDecision = z.strictObject({optionId: z.string().min(1).max(200), scope: StepScope.optional()});
export type StepApprovalOptionInput = z.infer<typeof StepApprovalOption>;
export type StepApprovalRequestInput = z.infer<typeof StepApprovalRequest>;
export type StepApproval = z.infer<typeof StepApprovalView>;

const signInField = /"signIn\\*"\s*:|"sign_in\\*"/i;
const privateField = /("(?:url|code)\\*"\s*:\s*\\*")([^"]*)/gi;
const link = /https?:(?:\\*\/){2}[^\s"]*/gi;

/**
 * Older connectors can cut a serialized approval mid-value. Match the fields
 * even inside JSON strings, retaining the surrounding quotes and backslashes.
 * Keep ordinary commands and links on review results visible to the owner.
 */
export function approvalDisplay(title: string, detail: string) {
  const submission = /submit_turn_result/i.test(title);
  const structured = signInField.test(detail) || signInField.test(title);
  if (!structured && !submission && !/^sign[-_ ]?in\b/i.test(title)) return {title, detail};
  const codes = new Set<string>();
  function clean(text: string) {
    return text.replace(privateField, (_, key: string, raw: string) => {
      const value = raw.replace(/\\+$/, '');
      if (/^"code/i.test(key) && /^[A-Za-z0-9-]{4,32}$/.test(value)) codes.add(value);
      return key + '[private]' + raw.slice(value.length);
    }).replace(link, '[private]');
  }
  if (structured) detail = clean(detail);
  title = clean(title).replace(/\b((?:user[_ -]?)?code\s*[:=]\s*)[a-z0-9-]+/gi, '$1[private]');
  // Some programs echo a device code in the title or briefing too.
  for (const code of codes) {
    title = title.replaceAll(code, '[private]');
    detail = detail.replaceAll(code, '[private]');
  }
  return {title, detail};
}
