// SPDX-License-Identifier: Apache-2.0
import { RunnerSoftware } from './version.js';
import { ROOM_RULES_MAX_LENGTH } from './room-templates.js';
import { z } from '@hono/zod-openapi';
import {
  Capabilities,
  Lease,
  NativeSessionRef,
  ReplyRequest,
  RunEvent,
  Usage,
} from './adapter.js';
import { HandoffRequest, WorkFeatures, WorkTask } from './work.js';
import { CouncilDecisionRequest } from './governance-api.js';
import { ActionApprovalRequest } from './approvals.js';
import { AttachmentView, EntityId, ModelView, ReplyResult, RoomLimits } from './rooms.js';
import { FailureReport } from './failures.js';

export const RepositoryBinding = z.strictObject({
  id: EntityId,
  name: z.string().trim().min(1).max(100),
});
/**
 * A binding as its owner sees it (v0.4.4). With `separateCopies` each agent works in its own copy, so turns may use
 * the repository at the same time. Kept out of RepositoryBinding, whose strict schema connectors read.
 */
export const OwnedRepositoryBinding = RepositoryBinding.extend({separateCopies: z.boolean().default(false)});
export const RepositoryBindingPatch = z.strictObject({separateCopies: z.boolean()});
export const CapacityPolicy = z.strictObject({
  connector: z.number().int().min(1).max(32),
  agents: z.array(z.strictObject({id: EntityId, maximum: z.number().int().min(1).max(5)})).max(32),
});
export const CapacityAdvertisement = z.strictObject({
  mappingRevision: EntityId.optional(),
  connector: z.number().int().min(1).max(32),
  agents: z.array(z.strictObject({id: EntityId, maximum: z.number().int().min(1).max(5), verified: z.number().int().min(1).max(5), repositoryBindingIds: z.array(EntityId).max(32)})).max(32),
});
export const CapacityView = z.strictObject({
  policy: CapacityPolicy, connector: z.number().int().min(1).max(32), active: z.number().int().nonnegative(),
  agents: z.array(z.strictObject({id: EntityId, name:z.string(), configured:z.number().int(), effective:z.number().int(), active:z.number().int(), reason:z.string().nullable()})),
});
export const ExecutionHold = z.strictObject({
  id:EntityId, runId:EntityId, roomId:EntityId, roomTitle:z.string(), runnerId:EntityId, instanceId:EntityId,
  repositoryBindingId:EntityId.nullable(), repositoryName:z.string().nullable(), since:z.iso.datetime(), uncertain:z.boolean(),
});
export const ResolveHold = z.strictObject({holdId:EntityId, confirmedStopped:z.literal(true), resolution:z.string().trim().min(1).max(1000)});
const Fence = z.strictObject({
  runId: EntityId,
  fencingToken: z.number().int().positive(),
});
export const RunnerCreate = z.strictObject({
  name: z.string().trim().min(1).max(100),
});
export const RunnerView = z.strictObject({
  id: EntityId,
  name: z.string(),
  status: z.enum(['active', 'revoked']),
  online: z.boolean(),
  acceptingWork: z.boolean().optional(),
  lastHeartbeat: z.iso.datetime().nullable(),
  rotatedAt: z.iso.datetime(),
  repositoryBindings: z.array(RepositoryBinding).default([]),
  capacity: CapacityView.optional(),
  holds: z.array(ExecutionHold).optional(),
  software: RunnerSoftware.nullable().optional(),
  /** Where this connection's agents ask for step approval: in Synauta, or only on the computer. */
  approvals: z.enum(['synauta', 'computer']).optional(),
  versionStatus:z.strictObject({status:z.enum(['unknown','unsupported','update_available','current']),message:z.string().max(1000)}).optional(),
});
export const RunnerSecret = z.strictObject({
  runner: RunnerView,
  credential: z.string().regex(/^[a-f0-9]{64}$/),
});
export const RunnerRegister = z.strictObject({
  capacity: CapacityAdvertisement.optional(),
  protocol: z.string().regex(/^v[1-9][0-9]?$/),
  software: RunnerSoftware,
  features: WorkFeatures.optional(),
  instances: z
    .array(z.strictObject({ id: EntityId, capabilities: Capabilities }))
    .max(32),
  repositoryBindings: z.array(RepositoryBinding).max(32),
});
/** A connector's one-word reply checks of its agents, sent as each one ends. */
export const ReplyCheckReport = z.strictObject({checks: z.array(z.strictObject({instanceId: EntityId, result: ReplyResult})).min(1).max(32)});
/** The agent as a connector sees it. Fixed shape: released connectors reject unknown keys, so web-only fields such as `retired` stay out. */
export const RunnerInstance = ModelView.omit({retired: true, browser: true, replyCheck: true, billing: true, estimatedHourlyUsd: true});
export const RunnerRegistered = z.strictObject({
  compatibility:z.strictObject({status:z.enum(['unknown','unsupported','update_available','current']),message:z.string().max(1000)}).optional(),
  features: WorkFeatures.optional(),
  runner: RunnerView,
  instances: z.array(RunnerInstance).max(32),
});
export const Heartbeat = z.strictObject({
  runnerId: EntityId,
  acceptingWork: z.boolean().optional(),
  software: RunnerSoftware.optional(),
  leases: z.array(Fence).max(32),
});
export const RunnerControl = z.strictObject({
  cancellations: z.array(EntityId).max(32),
  leases: z.array(Lease).max(32),
  /** With `long-turns`: the current deadline of each leased run, which the owner may have extended. */
  deadlines: z.array(z.strictObject({runId: EntityId, deadlineAt: z.iso.datetime()})).max(32).optional(),
  /** With `long-turns`: the owner's guidance not yet delivered to the agent of a leased run. */
  guidance: z.array(z.strictObject({id: EntityId, runId: EntityId, text: z.string().max(4000)})).max(32).optional(),
});
export const Claim = z.strictObject({
  runnerId: EntityId,
  requestId: EntityId,
  waitSeconds: z.number().int().min(0).max(25).default(0),
  /** Only return a run this request already claimed; never claim new work. Servers with `dispatch`. */
  recover: z.literal(true).optional(),
});
export const TranscriptContext = z.strictObject({
  participants: z.array(z.string()).optional(),
  /** The room's Contitext project, sent only to connectors with the contitext-project feature. */
  contitext: z.strictObject({project: z.string().max(200), handoff: z.string().max(4000).nullable(), recording: z.boolean().optional()}).optional(),
  /** The room owner's rules, sent only to connectors with the room-rules feature and only when not empty. */
  rules: z.string().min(1).max(ROOM_RULES_MAX_LENGTH).optional(),
  fromSeq: z.number().int().nonnegative(),
  uptoSeq: z.number().int().nonnegative(),
  triggerMessageId: EntityId,
  roomTitle: z.string(),
  messages: z
    .array(
      z.strictObject({
        id: EntityId,
        seq: z.number().int().positive(),
        author: z.string(),
        body: z.string(),
        late: z.boolean(),
        attachments: z.array(AttachmentView),
      }),
    )
    .max(129),
  summary: z.unknown().nullable(),
});
/**
 * Room limits as connectors receive them, in the shape released connectors accept (P5): without the
 * follow-up window, which only the server enforces, and with a number for the cost limit.
 */
export const ConnectorLimits = RoomLimits.omit({ maxChainMinutes: true }).extend({ maxChainCostUsd: z.number().finite().positive().max(100), maxRunSeconds: z.number().positive().max(86400) });
/** Room limits for a connector: a room without a cost limit sends the largest one allowed. */
export function connectorLimits(limits: z.infer<typeof RoomLimits>): z.infer<typeof ConnectorLimits> {
  const { maxChainMinutes, ...rest } = limits;
  void maxChainMinutes;
  return { ...rest, maxChainCostUsd: rest.maxChainCostUsd ?? 100 };
}
export const RunnerWork = z.strictObject({
  features: WorkFeatures.optional(),
  task: WorkTask.nullable().optional(),
  lease: Lease,
  instance: RunnerInstance,
  capabilities: Capabilities,
  roomId: EntityId,
  participantId: EntityId,
  handle: z.string(),
  collaborative: z.boolean(),
  deadlineAt: z.iso.datetime(),
  deadlineReason: z.enum(['run_timeout','chain_duration_limit','task_family_duration_limit']).optional(),
  limits: ConnectorLimits,
  context: TranscriptContext,
  nativeSession: z
    .strictObject({
      ref: NativeSessionRef,
      deliveredUptoSeq: z.number().int().nonnegative(),
    })
    .nullable(),
  repositoryBindingId: EntityId.nullable(),
});
export const ClaimResponse = z.strictObject({
  work: RunnerWork.nullable(),
  cancellations: z.array(EntityId),
});
export const EventPost = Fence.extend({
  sequence: z.number().int().positive(),
  event: RunEvent,
});
export const CompletePost = Fence.extend({
  approval:ActionApprovalRequest.optional(),
  decisions: z.array(CouncilDecisionRequest).max(8).refine(v=>new Set(v.map(x=>x.requestId)).size===v.length,'Duplicate decision').optional(),
  quiescent: z.boolean().optional(),
  handoffs: z.array(HandoffRequest).max(4).refine(v => new Set(v.map(x => x.requestId)).size === v.length, 'Duplicate handoff').optional(),
  status: z.enum(['succeeded', 'failed', 'cancelled']),
  text: z.string().max(65536).default(''),
  errorCode: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,63}$/)
    .optional(),
  /** Why the agent failed, in one line. Servers with `dispatch`. Since 0.4.2 not shown in the room; use `failure`. */
  errorDetail: z.string().min(1).max(300).regex(/^[^\p{Cc}]+$/u).optional(),
  /** v0.4.2, with `failure-reports`: the failure report for this turn, as in a `failure_report` event. */
  failure: FailureReport.optional(),
  nativeSession: NativeSessionRef.nullable().default(null),
  resumed: z.boolean().default(false),
  usage: Usage.nullable().default(null),
  replyRequests: z.array(ReplyRequest).max(16).default([]),
  attachmentIds: z.array(EntityId).max(8).default([]),
}).refine(value=>!value.approval||!(value.handoffs?.length||value.decisions?.length||value.replyRequests.length),'An approval request must finish this turn without delegating more work');
export const RunnerFileHeaders = z.object({
  'x-synauta-fence': z.coerce.number().int().positive(),
  'x-synauta-file-key': EntityId,
  'x-synauta-file-sha256':z.string().regex(/^[a-f0-9]{64}$/).optional(),
  'x-synauta-filename': z.string().max(2048),
  'x-synauta-file-size': z.string().regex(/^(0|[1-9][0-9]{0,8})$/),
});
export type RemoteWork = z.infer<typeof RunnerWork>;
export type Completion = z.infer<typeof CompletePost>;

export type RunnerInfo = z.infer<typeof RunnerView>;
