// SPDX-License-Identifier: Apache-2.0
// v0.4 Dispatch: work items carried between agents by a built-in playbook.
import { z } from '@hono/zod-openapi';
import { EntityId } from './rooms.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const ids = z.array(EntityId).max(8).default([]).refine(v => new Set(v).size === v.length, 'Duplicate reference');

export const Playbook = z.enum(['make_and_review', 'review']);
export const WorkStage = z.enum(['plan', 'make', 'review', 'finish']);
export const WorkRole = z.enum(['maker', 'reviewer']);
export const WorkState = z.enum(['queued', 'working', 'waiting_for_agent', 'waiting_for_you', 'ready_for_you', 'finishing', 'accepted', 'stopped', 'failed']);
export const ACTIVE_WORK_STATES = ['queued', 'working', 'waiting_for_agent', 'finishing'] as const;

/** Defaults and maximums from the specification (F7). */
export const WORK_LIMIT_DEFAULTS = {rounds: 4, turns: 12, seconds: 3 * 3600} as const;
export const WORK_LIMIT_MAXIMUMS = {rounds: 12, turns: 40, seconds: 24 * 3600} as const;
export const WorkLimits = z.strictObject({
  rounds: z.number().int().min(1).max(WORK_LIMIT_MAXIMUMS.rounds).default(WORK_LIMIT_DEFAULTS.rounds),
  turns: z.number().int().min(1).max(WORK_LIMIT_MAXIMUMS.turns).default(WORK_LIMIT_DEFAULTS.turns),
  seconds: z.number().int().min(60).max(WORK_LIMIT_MAXIMUMS.seconds).default(WORK_LIMIT_DEFAULTS.seconds),
  /** Known cost allowance in USD; null uses the room's chain cost limit. */
  costUsd: z.number().min(0).max(10000).nullable().default(null),
});

export const FINISH_PRESETS = ['Open a pull request for the branch.', 'Merge nothing; summarize the result in the room.'] as const;

export const WorkItemCreate = z.strictObject({
  title: text(200),
  brief: text(20000),
  acceptance: z.array(text(1000)).max(20).default([]),
  playbook: Playbook.default('make_and_review'),
  /** make_and_review: maker and reviewer. review: one or two reviewers. */
  makerId: EntityId.optional(),
  reviewerIds: z.array(EntityId).min(1).max(2).refine(v => new Set(v).size === v.length, 'Duplicate reviewer'),
  planFirst: z.boolean().default(false),
  finishInstruction: z.string().trim().max(2000).nullable().default(null),
  limits: WorkLimits.partial().default({}),
  messageIds: ids, attachmentIds: ids,
}).refine(v => v.playbook === 'review' ? !v.makerId && !v.planFirst && !v.finishInstruction : Boolean(v.makerId) && v.reviewerIds.length === 1 && !v.reviewerIds.includes(v.makerId!), 'Make and review needs one maker and one different reviewer; Review takes only reviewers');

export const OutputReference = z.discriminatedUnion('kind', [
  z.strictObject({kind: z.literal('link'), url: z.url().max(2000), label: z.string().trim().max(200).optional()}),
  z.strictObject({kind: z.literal('commit'), repository: z.string().trim().min(1).max(300), branch: z.string().trim().max(300).optional(), commit: z.string().trim().regex(/^[0-9a-f]{7,64}$/i)}),
  z.strictObject({kind: z.literal('pull_request'), url: z.url().max(2000), label: z.string().trim().max(200).optional()}),
  z.strictObject({kind: z.literal('attachment'), attachmentId: EntityId}),
]);
export const Finding = z.strictObject({
  severity: z.enum(['high', 'medium', 'low']),
  location: z.string().trim().max(500).default(''),
  description: text(4000),
  /** Marked by the reviewer when the same finding was raised in the previous round. */
  repeated: z.boolean().default(false),
});
/**
 * A briefing for the owner (P6), in the room's briefing language and in terms of the brief,
 * not files and code. Technical detail stays in the rest of the result.
 */
export const Briefing = z.strictObject({
  /** What was done and what it means for the owner. */
  done: text(2000),
  /** Problems, risks and what was not checked. */
  problems: text(2000),
  /** What the owner needs to do now, with the choices available. */
  decision: text(2000),
  /** What happens after that decision. */
  next: text(2000),
});
const briefing = Briefing.optional();
export const TurnResult = z.discriminatedUnion('type', [
  z.strictObject({type: z.literal('plan'), plan: text(20000), briefing}),
  z.strictObject({type: z.literal('ready_for_review'), summary: text(20000), checks: z.string().trim().max(20000).default(''), outputs: z.array(OutputReference).max(8).default([]), briefing}),
  z.strictObject({type: z.literal('verdict'), verdict: z.enum(['approve', 'changes_requested']), summary: text(20000), findings: z.array(Finding).max(50).default([]), outputs: z.array(OutputReference).max(8).default([]), briefing})
    .refine(v => v.verdict === 'approve' || v.findings.length > 0, 'Requested changes need at least one finding'),
  z.strictObject({type: z.literal('blocked'), reason: text(4000), needed: text(4000), briefing}),
  z.strictObject({type: z.literal('question'), question: text(4000), options: z.array(text(500)).max(8).default([]), briefing}),
]);
/**
 * Whether a result needs a briefing: every result that can stop the item for the owner.
 * A maker's `ready_for_review` in the make stage goes to the reviewer and does not.
 * Every verdict does: an approval goes to the owner, and a repeated finding or a used-up
 * round limit can also stop the item after a request for changes.
 */
export function briefingRequired(stage: z.infer<typeof WorkStage>, type: z.infer<typeof TurnResult>['type']): boolean {
  return type !== 'ready_for_review' || stage === 'finish';
}
/** A turn result without its briefing: what agents receive as earlier results. */
export function withoutBriefing<T extends {briefing?: unknown}>(result: T): Omit<T, 'briefing'> {
  const {briefing: _briefing, ...rest} = result; void _briefing;
  return rest;
}
/** A briefing as stored and shown: who wrote it, and in which language. */
export const StoredBriefing = Briefing.extend({
  // Stored parts may combine several reviewers' briefings, so they can be longer than one agent's.
  done: z.string().max(12000), problems: z.string().max(12000), decision: z.string().max(12000), next: z.string().max(12000),
  /** `agent`: written by the maker or reviewer. `system`: built by Synauta from what is known. */
  source: z.enum(['agent', 'system']),
  participantId: EntityId.nullable().default(null),
  /** The room's briefing language when the briefing was made. */
  language: z.string().max(40),
  /** True when Synauta has no built-in text for that language and wrote this system briefing in English. */
  fallback: z.boolean().default(false),
  /** Why the system made it, for example `limit`, `turn_failed` or `legacy_connector`. Null for agent briefings. */
  reason: z.string().max(60).nullable().default(null),
  createdAt: z.iso.datetime(),
});
/** Which results a turn may return at each stage. */
/** What a connector that negotiated `dispatch` receives with a work item turn, in full. */
export const WorkTurnContext = z.strictObject({
  itemId: EntityId, turnId: EntityId, title: z.string().max(200), playbook: z.string().max(40),
  stage: WorkStage, role: WorkRole, round: z.number().int().min(1).max(100),
  allowedResults: z.array(z.string().max(40)).max(5),
  brief: z.string().max(20000), acceptance: z.array(z.string().max(500)).max(20), finishInstruction: z.string().max(2000).nullable(),
  notes: z.array(z.string().max(4000)).max(20),
  previous: z.array(z.strictObject({stage: WorkStage, role: WorkRole, round: z.number().int(), result: z.lazy(() => TurnResult)})).max(24),
  carry: z.string().max(8000),
  /** The room's briefing language, for connectors that negotiated `owner-briefing`. */
  briefingLanguage: z.strictObject({tag: z.string().max(40), name: z.string().max(100)}).optional(),
});
export const StorageUsage = z.strictObject({usedBytes: z.number().int().nonnegative(), limitBytes: z.number().int().positive(), files: z.number().int().nonnegative()}).openapi('StorageUsage');
export type WorkTurnContextInput = z.infer<typeof WorkTurnContext>;
export const STAGE_RESULTS: Record<z.infer<typeof WorkStage>, z.infer<typeof TurnResult>['type'][]> = {
  plan: ['plan', 'blocked', 'question'],
  make: ['ready_for_review', 'blocked', 'question'],
  review: ['verdict', 'blocked', 'question'],
  finish: ['ready_for_review', 'blocked', 'question'],
};

/** What the owner is asked to decide while the item waits for them. */
export const WorkPending = z.strictObject({
  kind: z.enum(['approve_plan', 'ready', 'question', 'blocked', 'turn_failed', 'limit', 'repeated_finding', 'approval_pending']),
  detail: z.string().max(4000).default(''),
});
export const WorkTurnView = z.strictObject({
  id: EntityId, round: z.number().int(), stage: WorkStage, role: WorkRole, participantId: EntityId, taskId: EntityId,
  state: z.enum(['open', 'done', 'failed', 'cancelled']), result: TurnResult.nullable(), reason: z.string().nullable(),
  createdAt: z.iso.datetime(), finishedAt: z.iso.datetime().nullable(),
});
export const WorkItemView = z.strictObject({
  id: EntityId, roomId: EntityId, title: z.string(), brief: z.string(), acceptance: z.array(z.string()),
  playbook: Playbook, playbookVersion: z.number().int(), makerId: EntityId.nullable(), reviewerIds: z.array(EntityId),
  planFirst: z.boolean(), finishInstruction: z.string().nullable(), limits: WorkLimits,
  state: WorkState, stage: WorkStage.nullable(), round: z.number().int(), paused: z.boolean(), pending: WorkPending.nullable(),
  used: z.strictObject({turns: z.number().int(), seconds: z.number(), costUsd: z.number()}),
  currentParticipantId: EntityId.nullable(), lastResult: z.string().nullable(),
  /** The latest briefing for the owner, shown above the technical detail. */
  briefing: StoredBriefing.nullable().default(null),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
}).openapi('WorkItem');
export const WorkEventView = z.strictObject({id: EntityId, type: z.string(), detail: z.record(z.string(), z.unknown()), createdAt: z.iso.datetime()});
export const WorkDetail = z.strictObject({item: WorkItemView, turns: z.array(WorkTurnView), events: z.array(WorkEventView)});
export const WorkDecision = z.strictObject({
  decision: z.enum(['accept', 'send_back', 'answer', 'stop']),
  note: z.string().trim().max(6000).default(''),
}).refine(v => v.decision !== 'send_back' || v.note.length > 0, 'Sending back needs a note');
export const WorkNote = z.strictObject({note: text(6000)});
export const WorkExtend = z.strictObject({rounds: z.number().int().min(1).max(WORK_LIMIT_MAXIMUMS.rounds).optional(), turns: z.number().int().min(1).max(WORK_LIMIT_MAXIMUMS.turns).optional(), seconds: z.number().int().min(60).max(WORK_LIMIT_MAXIMUMS.seconds).optional(), costUsd: z.number().min(0).max(10000).optional()})
  .refine(v => Object.keys(v).length > 0, 'Extend at least one limit');
export const WorkReassign = z.strictObject({role: WorkRole, participantId: EntityId, previousId: EntityId.optional()});
export const WorkControl = z.strictObject({paused: z.boolean()});

export type WorkItem = z.infer<typeof WorkItemView>;
export type WorkTurn = z.infer<typeof WorkTurnView>;
export type TurnResultInput = z.infer<typeof TurnResult>;
export type WorkItemInput = z.infer<typeof WorkItemCreate>;
