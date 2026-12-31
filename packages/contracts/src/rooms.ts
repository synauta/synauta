// SPDX-License-Identifier: Apache-2.0
import { z } from '@hono/zod-openapi';
import { DEFAULT_ROOM_LIMITS as defaults } from './defaults.js';
import { ROOM_RULES_MAX_LENGTH, ROOM_TEMPLATE_IDS } from './room-templates.js';
import { BRIEFING_LANGUAGE_PATTERN, DEFAULT_BRIEFING_LANGUAGE } from './briefing-language.js';
import { publicText } from './public-text.js';
import { FailureReportView } from './failures.js';
import { RoomCode } from './codes.js';

export const EntityId = z.uuid();
export const Handle = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/).refine(value => value !== 'all', 'Reserved handle');
export const RequestKey = z.string().regex(/^[a-zA-Z0-9:_-]{1,128}$/);
export const ExecutionTarget = z.union([z.literal('server'), z.string().regex(/^runner:[0-9a-f-]{36}$/)]);
const HistoricModelFields = z.strictObject({name: z.string().trim().min(1).max(100), kind: z.enum(['model', 'agent']).default('model'), adapter: z.enum(['openai-compatible', 'claude-agent', 'codex', 'external-agent']).default('openai-compatible'), executionTarget: ExecutionTarget.default('server'), providerRef: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/), model: z.string().min(1).max(200), imageInput: z.boolean().default(false), fileInput: z.boolean().default(false), estimatedRunCostUsd: z.number().finite().min(0.000001).max(100).nullable().default(null)});
// Only externally operated agents can be registered. Historical rows remain readable.
export const ModelCreate = z.strictObject({name: z.string().trim().min(1).max(100), kind: z.literal('agent').default('agent'), adapter: z.literal('external-agent').default('external-agent'), executionTarget: z.string().regex(/^runner:[0-9a-f-]{36}$/), providerRef: z.literal('external').default('external'), model: z.literal('external').default('external'), imageInput: z.boolean().default(false), fileInput: z.boolean().default(false), estimatedRunCostUsd: z.null().default(null)});
/**
 * How an agent is paid for (P5): a subscription, a metered API, the owner's own hardware, or unknown.
 * Only metered agents count against cost limits; the others are limited by time and turns.
 */
export const Billing = z.enum(['subscription', 'metered', 'own_hardware', 'unknown']);
export const ModelPatch = z.strictObject({imageInput: z.boolean().optional(), fileInput: z.boolean().optional(), name: z.string().trim().min(1).max(100).regex(/^[^\p{Cc}]+$/u).optional(), enabled: z.boolean().optional(),
  /** How the agent is paid for, and for a metered agent its estimated price per hour of work (P5). Set by the owner. */
  billing: Billing.optional(), estimatedHourlyUsd: z.number().finite().min(0).max(10000).nullable().optional()});
/** `retired`: the integration this was made with is no longer supported (for example the server-run models before 0.0.5). It cannot be enabled, added or used; its past messages keep their author. */
/**
 * A browser tool configured in the agent's own harness (P4), as the connector found it in the agent's settings.
 * Synauta runs no browser: this only describes what the agent can use on its own computer.
 * visible: the window shows (not headless); persistentProfile: sign-ins are kept between runs. Null when unknown.
 */
export const BrowserTool = z.strictObject({
  tool: z.enum(['playwright', 'chrome-devtools', 'browsermcp', 'puppeteer']),
  visible: z.boolean().nullable(), persistentProfile: z.boolean().nullable(),
}).openapi('BrowserTool');
/**
 * What the agent did when its connector last asked it for a one-word reply. Fixed values only: the
 * agent's own error text stays on its computer.
 */
export const ReplyResult = z.enum(['replied', 'sign_in', 'model', 'outdated', 'timeout', 'failed']);
export const ReplyCheck = z.strictObject({result: ReplyResult, checkedAt: z.iso.datetime()}).openapi('ReplyCheck');
export const ModelView = HistoricModelFields.extend({id: EntityId, enabled: z.boolean(), available: z.boolean().default(true), retired: z.boolean().default(false),
  /** The agent's browser tool as its connector last reported it (P4); null when none was found or not reported. */
  browser: BrowserTool.nullable().default(null),
  /** The last reply check its connector reported; null when none was, or once the agent replied in a room after a failed one. */
  replyCheck: ReplyCheck.nullable().default(null),
  billing: Billing.default('unknown'), estimatedHourlyUsd: z.number().nonnegative().nullable().default(null)}).openapi('Model');
export const RoomLimits = z.strictObject({
  maxAttachmentMb: z.number().int().min(1).max(20).default(defaults.maxAttachmentMb),
  maxRunSeconds: z.number().int().min(1).max(86400).default(defaults.maxRunSeconds),
  maxInputTokens: z.number().int().min(4096).max(200000).default(defaults.maxInputTokens),
  maxOutputTokens: z.number().int().min(1).max(16000).default(defaults.maxOutputTokens),
  maxFollowups: z.number().int().min(0).max(20).default(defaults.maxFollowups),
  maxInvocations: z.number().int().min(1).max(100).default(defaults.maxInvocations),
  maxChainSeconds: z.number().int().min(1).max(86400).default(defaults.maxChainSeconds),
  /** Agent follow-ups may be invited only this long after the chain started, besides their count (P5). */
  maxChainMinutes: z.number().int().min(1).max(1440).default(defaults.maxChainMinutes),
  /** A cost limit for metered agents only; null means none (P5). Other agents are limited by time and turns. */
  maxChainCostUsd: z.number().finite().min(0.000001).max(100).nullable().default(defaults.maxChainCostUsd)
});
export const RoomMode = z.enum(['human_only', 'collaborative']);
/**
 * P10: how long a decision that can be undone waits for the owner before Synauta takes its default,
 * in minutes; while one waits, other work of a plan goes on. Null: every decision waits for the owner.
 */
export const DECIDE_AFTER_DEFAULT = 240;
export const DecideAfter = z.number().int().min(15).max(10080).nullable();
/** The owner's rules for every turn in the room, as Markdown text. Empty means no rules. */
export const RoomRules = z.string().trim().max(ROOM_RULES_MAX_LENGTH);
/** The template the rules started from; the text may have been edited since. Null when unknown or written from scratch. */
export const RoomRulesTemplate = z.union([z.enum(ROOM_TEMPLATE_IDS), EntityId]);
export const TemplateVersion = z.int().positive();
export const TemplateScope = z.enum(['site', 'mine']);
const templateText = (max: number) => z.string().trim().max(max).refine(value => !/[\uD800-\uDFFF]/u.test(value) && !value.includes('\0'));
export const TemplateContent = z.strictObject({
  name: templateText(120).min(1), description: templateText(500), rules: templateText(ROOM_RULES_MAX_LENGTH),
});
export const TemplateFile = TemplateContent.extend({format: z.literal('synauta.room-template.v1')});
export const TemplateView = TemplateContent.extend({
  id: RoomRulesTemplate, scope: TemplateScope, version: TemplateVersion, archived: z.boolean(), createdAt: z.iso.datetime(),
});
/** The language of briefings for the owner (P6), as a BCP 47 tag. Code, commits, docs and agent handoffs keep the project's language. */
export const BriefingLanguage = z.string().trim().regex(BRIEFING_LANGUAGE_PATTERN, 'Use a language tag such as en or zh-CN');
/** A check's name as the room compares it: cleaned for the room, whitespace collapsed, in lower case. */
export function checkNameKey(name: string): string {
  return publicText(name, 200).replace(/\s+/g, ' ').toLowerCase();
}
/** At most this many check names the owner marks as not required, in a room, plan or item (Q2). */
export const CHECKS_NOT_REQUIRED_MAX = 40;
/** Check names the owner does not require: cleaned, each at most 200 characters, each once. */
export const ChecksNotRequired = z.array(z.string().trim().min(1).max(200)).max(CHECKS_NOT_REQUIRED_MAX)
  .refine(v => new Set(v.map(checkNameKey)).size === v.length, 'Duplicate check name');
/** Absent on older rooms. The master switch preserves each individual preference. */
export const RoomDelegation = z.strictObject({
  enabled: z.boolean().default(false),
  acceptReview: z.boolean().default(true),
  extendLimits: z.boolean().default(true),
  retryFailure: z.boolean().default(true),
  repeatFinding: z.boolean().default(true),
  scopedSplit: z.boolean().default(true),
  optionalChecks: z.boolean().default(true),
  integrate: z.boolean().default(true),
});
export type Delegation = z.infer<typeof RoomDelegation>;
export type DelegationRule = Exclude<keyof Delegation, 'enabled'>;
export const DELEGATION_LABELS: Record<keyof Delegation, string> = {
  enabled: 'Room delegation',
  acceptReview: 'Accept reviewed work',
  extendLimits: 'Extend item limits',
  retryFailure: 'Retry a failed turn',
  repeatFinding: 'Continue a repeated finding',
  scopedSplit: 'Approve a split',
  optionalChecks: 'Honor optional checks',
  integrate: 'Integrate into a non-production destination',
};
// One owner-selected set per repository. Changing its scope replaces its revision.
export const GrantAction = z.enum(['createBranch', 'pushBranch', 'openReview', 'integrate']);
export const GRANT_LABELS = {
  createBranch: 'Create the item’s review branch',
  pushBranch: 'Push the item’s review branch',
  openReview: 'Open its review into next',
  integrate: 'Integrate the accepted revision into next',
};
const repositoryName = z.string().max(200).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
  .refine(v => publicText(v, 200) === v && !v.includes('..'), 'Use a repository name without credentials');
const GrantScope = z.strictObject({
  repository: repositoryName, base: z.literal('next'),
  actions: z.array(GrantAction).min(1).max(4).refine(a => new Set(a).size === a.length),
});
export type GrantSettings = z.infer<typeof GrantScope>;
const GrantList = z.array(GrantScope).max(10).refine(list => new Set(list.map(g => g.repository)).size === list.length);
export const StandingGrants = z.array(GrantScope.extend({revision: EntityId})).max(10);
export const GrantUse = z.strictObject({
  revision: EntityId, action: GrantAction, repository: repositoryName, base: z.literal('next'),
  branch: z.string().max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/),
  commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/).optional(),
});
export type GrantUseInput = z.infer<typeof GrantUse>;

/** v0.4.4: how many turns may run at once in a room when its plan items are independent; 1: one at a time. */
export const PARALLEL_ITEMS_DEFAULT = 3;
export const ParallelItems = z.number().int().min(1).max(6);
export const RoomCreate = z.strictObject({agentIds: z.array(EntityId).max(16).optional(), code: RoomCode.optional(), parallelItems: ParallelItems.optional(), standingGrants: GrantList.optional(), checksNotRequired: ChecksNotRequired.optional(), delegation: RoomDelegation.optional(), decideAfterMinutes: DecideAfter.optional(), contitextProject: z.string().trim().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)?$/).nullable().optional(), title: z.string().trim().min(1).max(200), repositoryBindingId: EntityId.nullable().default(null), limits: RoomLimits.optional(), mode: RoomMode.default('human_only'), rules: RoomRules.optional(), rulesTemplateVersion: TemplateVersion.optional(), rulesTemplate: RoomRulesTemplate.nullable().default(null), briefingLanguage: BriefingLanguage.default(DEFAULT_BRIEFING_LANGUAGE)}).transform(input => ({...input, rules: input.rules ?? (input.rulesTemplate ? undefined : '')}));
/** A Contitext project reference: NAME for your own project, OWNER/NAME for a shared one. */
export const ContitextProjectRef = z.string().trim().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)?$/);
export const RoomPatch = z.strictObject({code: RoomCode.optional(), recordMilestones: z.boolean().optional(),parallelItems: ParallelItems.optional(), standingGrants: GrantList.optional(), checksNotRequired: ChecksNotRequired.optional(), delegation: RoomDelegation.optional(), decideAfterMinutes: DecideAfter.optional(), contitextProject: ContitextProjectRef.nullable().optional(), rules: RoomRules.optional(), rulesTemplateVersion: TemplateVersion.optional(), rulesTemplate: RoomRulesTemplate.nullable().optional(), briefingLanguage: BriefingLanguage.optional(), repositoryBindingId: EntityId.nullable().optional(),title: z.string().trim().min(1).max(200).optional(), limits: RoomLimits.optional(), mode: RoomMode.optional(), paused: z.boolean().optional(), pinned: z.boolean().optional(), status: z.enum(['active', 'archived']).optional()});
export const RoomView = z.strictObject({/** The first part of the codes of its work. */ code: z.string().default(''), recordMilestones: z.boolean().nullable().optional(),id: EntityId, parallelItems: ParallelItems.default(PARALLEL_ITEMS_DEFAULT), standingGrants: StandingGrants.optional(), title: z.string(), checksNotRequired: ChecksNotRequired.optional(), delegation: RoomDelegation.optional(), repositoryBindingId: EntityId.nullable().default(null), contitextProject: z.string().nullable().default(null), rules: z.string().default(''), rulesTemplateVersion: TemplateVersion.optional(), rulesTemplate: RoomRulesTemplate.nullable().default(null), briefingLanguage: z.string().default(DEFAULT_BRIEFING_LANGUAGE), decideAfterMinutes: DecideAfter.default(DECIDE_AFTER_DEFAULT), status: z.enum(['active', 'archived']), paused: z.boolean().default(false), pinned: z.boolean().default(false), mode: RoomMode, limits: RoomLimits, createdAt: z.iso.datetime(), lastActivityAt: z.iso.datetime().optional()}).openapi('Room');
export const ParticipantAdd = z.strictObject({modelId: EntityId, handle: Handle, displayName: z.string().trim().min(1).max(100), position: z.number().int().min(0).max(1000).default(0)});
export const ParticipantView = ParticipantAdd.extend({id: EntityId, roomId: EntityId, enabled: z.boolean(), available: z.boolean().default(true), retired: z.boolean().default(false)}).openapi('RoomParticipant');
export const ParticipantPatch = z.strictObject({displayName: z.string().trim().min(1).max(100).optional(), position: z.number().int().min(0).max(1000).optional(), enabled: z.boolean().optional()});
export const AttachmentView = z.strictObject({
  id: EntityId, roomId: EntityId, messageId: EntityId.nullable(), direction: z.enum(['in', 'out']), filename: z.string().min(1).max(255),
  mediaType: z.string().min(1).max(100), size: z.number().int().nonnegative().max(20 * 1024 * 1024), sha256: z.string().regex(/^[a-f0-9]{64}$/), createdAt: z.iso.datetime()
}).openapi('Attachment');
export type Attachment = z.infer<typeof AttachmentView>;
export const MessagePost = z.strictObject({body: z.string().trim().max(16000), attachmentIds: z.array(EntityId).max(8).default([])})
  .refine(value => value.body.length > 0 || value.attachmentIds.length > 0, 'Message or attachment required')
  .refine(value => new Set(value.attachmentIds).size === value.attachmentIds.length, 'Duplicate attachments');
/** The owner's assistant that did something for the owner (v0.4.4). Only its records carry it, so older clients read all others as before. */
export const AssistantActor = z.strictObject({kind: z.literal('assistant'), id: EntityId, name: z.string()}).openapi('AssistantActor');
export const MessageView = z.strictObject({
  /** Set when the owner's assistant made or changed this; absent for everything else (v0.4.4). */
  actor: AssistantActor.optional(),
  destination: z.strictObject({kind: z.enum(['item', 'plan', 'approval']), id: EntityId}).optional(),
  taskId: EntityId.optional(), taskTitle: z.string().optional(), id: EntityId, roomId: EntityId, seq: z.number().int().positive(), authorKind: z.enum(['human', 'participant', 'system']), author: z.string(), body: z.string(), replyTo: EntityId.nullable(), runId: EntityId.nullable(), late: z.boolean(), attachments: z.array(AttachmentView).default([]), createdAt: z.iso.datetime()}).openapi('Message');
export const ModelRunStatus = z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted']);
export const ModelUsage = z.strictObject({inputTokens: z.number().int().nonnegative().nullable(), outputTokens: z.number().int().nonnegative().nullable(), costUsd: z.number().nonnegative().nullable()});
export const RunView = z.strictObject({
  id: EntityId, roomId: EntityId, participantId: EntityId, triggerMessageId: EntityId, chainId: EntityId, parentRunId: EntityId.nullable(),
  status: ModelRunStatus, contextFromSeq: z.number().int().nullable(), contextUptoSeq: z.number().int().nullable(),
  usage: ModelUsage.nullable(), metering: z.enum(['metered', 'unmetered']), errorCode: z.string().nullable(),
  resultMessageId: EntityId.nullable(), createdAt: z.iso.datetime(), startedAt: z.iso.datetime().nullable().default(null), finishedAt: z.iso.datetime().nullable().default(null),
  executionRemainingSeconds: z.number().nonnegative().optional(),
  executionSeconds: z.number().nonnegative().optional(), waitingSeconds: z.number().nonnegative().optional(),
  cancelRequested: z.boolean().default(false), reservedCostUsd: z.number().nonnegative().nullable().default(null),
  /** v0.4.2: what the run's connector last reported about a failure; null when it reported none. */
  failureReport: FailureReportView.nullable().default(null)
}).openapi('Run');
/** spentUsd and reservedUsd count metered agents only, as the room's cost limit does (P5); unknownCost: some run reported no cost. */
export const ChainView = z.strictObject({id: EntityId, roomId: EntityId, status: z.enum(['active', 'paused', 'stopped', 'completed']), reason: z.string().nullable(), followups: z.number().int(), invocations: z.number().int(), spentUsd: z.number().nonnegative(), reservedUsd: z.number().nonnegative(), unknownCost: z.boolean(), limits: RoomLimits, startedAt: z.iso.datetime()}).openapi('Chain');
/** A conversation that reached a limit of its room and waits for the owner. `explanation` says which limit in plain words. */
export const PausedChainView = z.strictObject({id: EntityId, pauseId: EntityId, roomId: EntityId, reason: z.string(), explanation: z.string(), followups: z.number().int(), invocations: z.number().int(), pausedAt: z.iso.datetime()}).openapi('PausedChain');
export const MessageAccepted = z.strictObject({message: MessageView, runs: z.array(RunView), replayed: z.boolean()}).openapi('MessageAccepted');
export const HistoryView = z.strictObject({messages: z.array(MessageView), nextAfterSeq: z.number().int().nonnegative(), hasMore: z.boolean()}).openapi('History');
// `before` pages backwards: the latest messages first, then earlier ones on demand. `hasMore` then means earlier messages exist.
export const HistoryQuery = z.object({after: z.coerce.number().int().min(0).max(2147483647).default(0), before: z.coerce.number().int().min(1).max(2147483647).optional(), limit: z.coerce.number().int().min(1).max(200).default(100)});
export const IdParam = z.object({id: EntityId});
export const RequestHeaders = z.object({'idempotency-key': RequestKey});
export type Model = z.infer<typeof ModelView>;
export type Room = z.infer<typeof RoomView>;
export type RoomParticipant = z.infer<typeof ParticipantView>;
export type Message = z.infer<typeof MessageView>;
export type Run = z.infer<typeof RunView>;
export type Chain = z.infer<typeof ChainView>;
export type PausedChain = z.infer<typeof PausedChainView>;
export type Mode = z.infer<typeof RoomMode>;
export type LimitsInput = z.input<typeof RoomLimits>;
export type RoomUpdate = z.infer<typeof RoomPatch>;
export type SeatUpdate = z.infer<typeof ParticipantPatch>;
export type Limits = z.infer<typeof RoomLimits>;
