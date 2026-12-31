// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { boolean, check, doublePrecision, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

// The owner's governance rules: each save is an immutable, numbered revision.
export const workspaceGovernance = pgTable('workspace_governance', {
  id: uuid('id').defaultRandom().primaryKey(), ownerId: uuid('owner_id').notNull().references(() => owners.id),
  activeRevisionId: uuid('active_revision_id'), createdAt: timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),
}, t => [uniqueIndex('workspace_governance_owner').on(t.ownerId)]);
export const governanceRevisions = pgTable('governance_revisions', {
  id: uuid('id').defaultRandom().primaryKey(), ownerId: uuid('owner_id').notNull().references(() => owners.id),
  number: integer('number').notNull(), document: text('document').notNull(),
  snapshot: jsonb('snapshot').notNull(), activatedAt: timestamp('activated_at',{withTimezone:true}).defaultNow().notNull(),
}, t => [uniqueIndex('governance_revision_number').on(t.ownerId,t.number)]);
export const governanceEvents = pgTable('governance_events', {
  id: uuid('id').defaultRandom().primaryKey(), ownerId: uuid('owner_id').notNull().references(() => owners.id),
  revisionId: uuid('revision_id').references(() => governanceRevisions.id), kind: text('kind').notNull(), detail: jsonb('detail').notNull(),
  createdAt: timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),
}, t => [index('governance_events_owner').on(t.ownerId,t.createdAt)]);
export const councilSessions = pgTable('council_sessions', {
  id:uuid('id').defaultRandom().primaryKey(),ownerId:uuid('owner_id').notNull().references(()=>owners.id),roomId:uuid('room_id').notNull().references(()=>rooms.id),
  revisionId:uuid('revision_id').notNull().references(()=>governanceRevisions.id),taskId:uuid('task_id').notNull().references(()=>tasks.id),
  reservedBudgetUsd:numeric('reserved_budget_usd',{precision:18,scale:8}),
  requestKey:text('request_key').notNull(),requestHash:text('request_hash').notNull(),agenda:jsonb('agenda').notNull(),agents:jsonb('agents').notNull(),
  createdAt:timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),
},t=>[uniqueIndex('council_request_key').on(t.ownerId,t.requestKey),uniqueIndex('council_task').on(t.taskId)]);
export const governanceDecisions = pgTable('governance_decisions', {
  id:uuid('id').defaultRandom().primaryKey(),ownerId:uuid('owner_id').notNull().references(()=>owners.id),sessionId:uuid('session_id').notNull().references(()=>councilSessions.id),
  revisionId:uuid('revision_id').notNull().references(()=>governanceRevisions.id),roomId:uuid('room_id').notNull().references(()=>rooms.id),runId:uuid('run_id').references(()=>runs.id),
  classificationInput:jsonb('classification_input').notNull().default({}),
  requestKey:text('request_key').notNull(),goal:text('goal').notNull(),statement:text('statement').notNull(),rationale:text('rationale').notNull(),dissent:jsonb('dissent').notNull(),
  level:text('level').notNull(),rule:text('rule').notNull(),status:text('status').notNull(),malformed:boolean('malformed').notNull().default(false),
  createdAt:timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),
},t=>[uniqueIndex('governance_decision_key').on(t.sessionId,t.requestKey),index('governance_decision_owner').on(t.ownerId,t.createdAt),check('governance_decision_level',sql`${t.level} IN ('L0','L1','L2','L3')`),check('governance_decision_status',sql`${t.status} IN ('recorded','pending','approved','rejected','asked')`)]);
export const decisionActions = pgTable('decision_actions', {
  id:uuid('id').defaultRandom().primaryKey(),ownerId:uuid('owner_id').notNull().references(()=>owners.id),decisionId:uuid('decision_id').notNull().references(()=>governanceDecisions.id),
  action:text('action').notNull(),reason:text('reason').notNull(),createdAt:timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),
},t=>[uniqueIndex('decision_first_action').on(t.decisionId)]);
export const decisionQuestionResolutions = pgTable('decision_question_resolutions', {
  decisionId:uuid('decision_id').primaryKey().references(()=>governanceDecisions.id),ownerId:uuid('owner_id').notNull().references(()=>owners.id),
  reason:text('reason').notNull(),createdAt:timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),
});
export const decisionExports = pgTable('decision_exports', {
  decisionId:uuid('decision_id').primaryKey().references(()=>governanceDecisions.id),ownerId:uuid('owner_id').notNull().references(()=>owners.id),
  markdown:text('markdown').notNull(),sha256:text('sha256').notNull(),createdAt:timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),
});
export const approvalRequests = pgTable('approval_requests', {
  id:uuid('id').defaultRandom().primaryKey(),ownerId:uuid('owner_id').notNull().references(()=>owners.id),
  roomId:uuid('room_id').notNull().references(()=>rooms.id),taskId:uuid('task_id').notNull().references(()=>tasks.id),rootTaskId:uuid('root_task_id').notNull().references(()=>tasks.id),
  requesterId:uuid('requester_id').notNull().references(()=>participantTemplates.id),participantId:uuid('participant_id').notNull().references(()=>roomParticipants.id),
  sourceRunId:uuid('source_run_id').notNull().references(()=>runs.id),revisionId:uuid('revision_id').notNull().references(()=>governanceRevisions.id),
  requesterName:text('requester_name').notNull(),requestKey:text('request_key').notNull(),requestHash:text('request_hash').notNull(),request:jsonb('request').notNull(),payloadHash:text('payload_hash').notNull(),rule:text('rule').notNull(),
  urgency:text('urgency').notNull(),status:text('status').notNull().default('pending'),expiresAt:timestamp('expires_at',{withTimezone:true}).notNull(),createdAt:timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),
  decidedAt:timestamp('decided_at',{withTimezone:true}),reason:text('reason'),consumedAt:timestamp('consumed_at',{withTimezone:true}),consumedRunId:uuid('consumed_run_id').references(()=>runs.id),consumedFence:integer('consumed_fence'),
  resumedAt:timestamp('resumed_at',{withTimezone:true}),continuationRunId:uuid('continuation_run_id').references(()=>runs.id),
},t=>[uniqueIndex('approval_request_key').on(t.sourceRunId,t.requestKey),index('approval_owner_inbox').on(t.ownerId,t.status,t.expiresAt),
  uniqueIndex('approval_task_parked').on(t.taskId).where(sql`${t.resumedAt} IS NULL AND ${t.status} <> 'withdrawn'`),
  check('approval_status',sql`${t.status} IN ('pending','approved','rejected','expired','withdrawn')`),check('approval_urgency',sql`${t.urgency} IN ('normal','urgent')`),check('approval_payload_hash',sql`${t.payloadHash} ~ '^[a-f0-9]{64}$'`)]);
// One agent step waiting for the owner's answer. Details are visible only to the owner.
export const stepApprovals = pgTable('step_approvals', {
  id:uuid('id').defaultRandom().primaryKey(),ownerId:uuid('owner_id').notNull().references(()=>owners.id),
  roomId:uuid('room_id').notNull().references(()=>rooms.id),runId:uuid('run_id').notNull().references(()=>runs.id),
  participantId:uuid('participant_id').notNull().references(()=>roomParticipants.id),runnerId:uuid('runner_id').notNull().references(()=>runners.id),
  fencingToken:integer('fencing_token').notNull(),requestKey:uuid('request_key').notNull(),
  title:text('title').notNull(),detail:text('detail').notNull(),options:jsonb('options').notNull(),
  programExpiresAt:timestamp('program_expires_at',{withTimezone:true}),
  status:text('status').notNull().default('pending'),optionId:text('option_id'),
  createdAt:timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),expiresAt:timestamp('expires_at',{withTimezone:true}).notNull(),
  decidedAt:timestamp('decided_at',{withTimezone:true}),
  /** When the owner chose "Do not allow" for a step that nobody had answered. */
  refusedAt:timestamp('refused_at',{withTimezone:true}),
},t=>[uniqueIndex('step_approval_key').on(t.runId,t.requestKey),index('step_approval_pending').on(t.ownerId,t.status),
  check('step_approval_status',sql`${t.status} IN ('pending','selected','lapsed','expired','cancelled')`)]);
export const approvalEvents = pgTable('approval_events', {
  id:uuid('id').defaultRandom().primaryKey(),approvalId:uuid('approval_id').notNull().references(()=>approvalRequests.id),ownerId:uuid('owner_id').notNull().references(()=>owners.id),
  action:text('action').notNull(),actorKind:text('actor_kind').notNull(),actorId:text('actor_id').notNull(),channel:text('channel').notNull(),detail:jsonb('detail').notNull(),createdAt:timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),
},t=>[uniqueIndex('approval_event_once').on(t.approvalId,t.action)]);
export const goalProgress = pgTable('goal_progress', {
  id:uuid('id').defaultRandom().primaryKey(),ownerId:uuid('owner_id').notNull().references(()=>owners.id),revisionId:uuid('revision_id').notNull().references(()=>governanceRevisions.id),
  decisionId:uuid('decision_id').references(()=>governanceDecisions.id),
  goal:text('goal').notNull(),status:text('status').notNull(),note:text('note').notNull(),createdAt:timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),
},t=>[uniqueIndex('goal_progress_decision').on(t.decisionId),index('goal_progress_owner').on(t.ownerId,t.createdAt),check('goal_progress_status',sql`${t.status} IN ('on_track','at_risk','blocked','done')`)]);

// Authentication identity is a non-secret subject reference, never a bearer token.
/** A workspace's optional link to a Contitext account; the token is encrypted at rest. */
export const contitextLinks = pgTable('contitext_links', {
  ownerId: uuid('owner_id').primaryKey().references(() => owners.id, {onDelete: 'cascade'}),
  connectionId: uuid('connection_id').defaultRandom().notNull().unique(),
  apiUrl: text('api_url').notNull(),
  account: text('account').notNull(),
  token: text('token').notNull(),
  defaultProject: text('default_project'),
  createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull(),
});
/** OAuth clients this server registered with an authorization server (RFC 7591). */
export const oauthClients = pgTable('oauth_clients', {
  issuer: text('issuer').notNull(),
  redirectUri: text('redirect_uri').notNull(),
  clientId: text('client_id').notNull(),
  createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull(),
}, t => [uniqueIndex('oauth_clients_issuer_redirect').on(t.issuer, t.redirectUri)]);
/** Browser sign-ins; `id` is the SHA-256 of the cookie value. */
export const browserSessions = pgTable('browser_sessions', {
  id: text('id').primaryKey(),
  ownerId: uuid('owner_id').references(() => owners.id, {onDelete: 'cascade'}),
  csrf: text('csrf').notNull(),
  /** Changes when the owner key changes, which ends every saved sign-in. */
  keyTag: text('key_tag').notNull(),
  authenticatedAt: timestamp('authenticated_at', {withTimezone: true}).notNull(),
  expiresAt: timestamp('expires_at', {withTimezone: true}).notNull(),
}, t => [index('browser_sessions_expiry').on(t.expiresAt)]);
export const owners = pgTable('owners', {
  id: uuid('id').defaultRandom().primaryKey(),
  displayName: text('display_name').notNull(),
  authIdentity: text('auth_identity').notNull().unique(),
  passkeys: jsonb('passkeys').default([]).notNull(),
  createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull()
}, table => [check('owners_passkeys_array', sql`jsonb_typeof(${table.passkeys}) = 'array' AND jsonb_array_length(${table.passkeys}) <= 16`), check('owners_display_name_length', sql`char_length(${table.displayName}) between 1 and 100`)]);

export const loginIdentities = pgTable('login_identities', {
  id: uuid('id').defaultRandom().primaryKey(),
  issuer: text('issuer').notNull(), subject: text('subject').notNull(),
  ownerId: uuid('owner_id').notNull().references(() => owners.id),
  createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull()
}, t => [uniqueIndex('login_issuer_subject').on(t.issuer, t.subject), uniqueIndex('login_owner_issuer').on(t.ownerId, t.issuer)]);

export const participantTemplates = pgTable('participant_templates', {
  id: uuid('id').defaultRandom().primaryKey(), ownerId: uuid('owner_id').notNull().references(() => owners.id),
  imageInput: boolean('image_input').default(false).notNull(), fileInput: boolean('file_input').default(false).notNull(),
  /** v0.4.1 (P4): the agent's browser tool as its connector reported it; null when none or not reported. */
  browser: jsonb('browser'),
  /** v0.4.4: the agent's last one-word reply check, {result, checkedAt}; null when none was reported. */
  replyCheck: jsonb('reply_check'),
  /** v0.4.1 (P5): how the owner pays for the agent, and for a metered agent its estimated price per hour of work. */
  billing: text('billing').default('unknown').notNull(), estimatedHourlyUsd: numeric('estimated_hourly_usd', {precision: 18, scale: 8}),
  name: text('name').notNull(), kind: text('kind').default('model').notNull(), adapter: text('adapter').default('openai-compatible').notNull(),
  executionTarget: text('execution_target').default('server').notNull(),
  providerRef: text('provider_ref').notNull(), model: text('model').notNull(), enabled: boolean('enabled').default(true).notNull(), estimatedRunCostUsd: numeric('estimated_run_cost_usd', {precision: 18, scale: 8})
}, t => [check('template_billing', sql`${t.billing} IN ('subscription','metered','own_hardware','unknown')`), check('template_adapter_kind', sql`(${t.kind} = 'model' AND ${t.adapter} = 'openai-compatible') OR (${t.kind} = 'agent' AND ${t.adapter} IN ('claude-agent','codex','external-agent') AND ${t.executionTarget} <> 'server')`)]);
export const rooms = pgTable('rooms', {
  advisorId: uuid('advisor_id'),
  /** The room's short code, the first part of every work code. The database gives both (migration 0073). */
  code: text('code').default('').notNull(), nextRef: integer('next_ref').default(1).notNull(), nextPlanRef: integer('next_plan_ref').default(1).notNull(),
  contitextConnection: uuid('contitext_connection'),
  recordMilestones: boolean('record_milestones'),
  contitextBinding: uuid('contitext_binding').defaultRandom().notNull(),
  /** v0.4.4: turns that may run at once when plan items are independent. */
  parallelItems: integer('parallel_items').default(3).notNull(),
  id: uuid('id').defaultRandom().primaryKey(), ownerId: uuid('owner_id').notNull().references(() => owners.id), title: text('title').notNull(),
  status: text('status').default('active').notNull(), paused: boolean('paused').default(false).notNull(), pinned: boolean('pinned').default(false).notNull(), mode: text('mode').default('human_only').notNull(), limits: jsonb('limits').notNull(),
  nextSeq: integer('next_seq').default(0).notNull(), nextRunSeq: integer('next_run_seq').default(0).notNull(),
  repositoryBindingId: uuid('repository_binding_id'), contitextProject: text('contitext_project'), rules: text('rules').notNull().default(''), rulesTemplate: text('rules_template'), rulesTemplateVersion: integer('rules_template_version'), briefingLanguage: text('briefing_language').notNull().default('en'),
  // C1: the room's level, and only the rows whose value differs from it.
  authorizationLevel: text('authorization_level').notNull().default('balanced'), authorizationRows: jsonb('authorization_rows').notNull().default({}),
  checksNotRequired: jsonb('checks_not_required').default([]).notNull(),
  // P10: minutes a decision that can be undone waits for the owner; null: every decision waits.
  decideAfterMinutes: integer('decide_after_minutes').default(240), summary: jsonb('summary'), summaryUptoSeq: integer('summary_upto_seq'), createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull()
}, t => [check('rooms_parallel_items', sql`${t.parallelItems} BETWEEN 1 AND 6`), check('rooms_authorization_level', sql`${t.authorizationLevel} IN ('careful','balanced','hands_off')`), check('rooms_status', sql`${t.status} IN ('active','archived')`), check('rooms_mode', sql`${t.mode} IN ('human_only','collaborative')`)]);
/** C1: one exact target for which an Ask me row of a room, or of one work item, is automatic. */
export const authorizationExceptions = pgTable('authorization_exceptions', {
  id: uuid('id').defaultRandom().primaryKey(), roomId: uuid('room_id').notNull().references(() => rooms.id),
  workItemId: uuid('work_item_id').references((): AnyPgColumn => workItems.id), row: text('row').notNull(), target: text('target').notNull(), version: text('version'),
  allowedBy: text('allowed_by').notNull(), createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull(), withdrawnAt: timestamp('withdrawn_at', {withTimezone: true}),
}, t => [index('authorization_exceptions_room').on(t.roomId), check('authorization_exceptions_row', sql`${t.row} IN ('own_work','run','accept','share','change_plan','architecture','dependency','spend','release','publish','delete')`)]);
/** Every code a room has or had: a code keeps finding its room and is never given to another. */
export const roomCodes = pgTable('room_codes', {
  ownerId: uuid('owner_id').notNull().references(() => owners.id), code: text('code').notNull(),
  roomId: uuid('room_id').notNull().references(() => rooms.id),
}, t => [primaryKey({columns: [t.ownerId, t.code]}), check('room_codes_code', sql`${t.code} ~ '^[A-Z][A-Z0-9]{1,4}$'`)]);
export const roomParticipants = pgTable('room_participants', {
  id: uuid('id').defaultRandom().primaryKey(), roomId: uuid('room_id').notNull().references(() => rooms.id),
  templateId: uuid('template_id').notNull().references(() => participantTemplates.id), handle: text('handle').notNull(), displayName: text('display_name').notNull(),
  position: integer('position').notNull(), enabled: boolean('enabled').default(true).notNull()
}, t => [uniqueIndex('room_handle_unique').on(t.roomId, t.handle), check('participant_handle', sql`${t.handle} ~ '^[a-z][a-z0-9_-]{0,31}$' AND ${t.handle} <> 'all'`)]);
export const messages = pgTable('messages', {
  destination: jsonb('destination'),
  id: uuid('id').defaultRandom().primaryKey(), roomId: uuid('room_id').notNull().references(() => rooms.id), seq: integer('seq').notNull(),
  authorKind: text('author_kind').notNull(), author: text('author').notNull(), body: text('body').notNull(),
  replyTo: uuid('reply_to'), runId: uuid('run_id'), late: boolean('late').default(false).notNull(),
  // v0.4.4: the assistant that wrote it for the owner, as {id, name}. Null for everything else, here and in the tables below.
  assistant: jsonb('assistant'),
  requestKey: text('request_key'), requestHash: text('request_hash'), createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull()
}, t => [uniqueIndex('messages_room_seq').on(t.roomId, t.seq), uniqueIndex('messages_request_key').on(t.roomId, t.requestKey), check('messages_author_kind', sql`${t.authorKind} IN ('human','participant','system')`)]);
export const runs = pgTable('runs', {
  id: uuid('id').defaultRandom().primaryKey(), roomId: uuid('room_id').notNull().references(() => rooms.id), participantId: uuid('participant_id').notNull().references(() => roomParticipants.id),
  triggerMessageId: uuid('trigger_message_id').notNull().references(() => messages.id), chainId: uuid('chain_id').notNull(), parentRunId: uuid('parent_run_id'),
  idempotencyKey: text('idempotency_key').notNull().unique(), queueSeq: integer('queue_seq').notNull(), status: text('status').default('queued').notNull(),
  stepPausedAt: timestamp('step_paused_at', {withTimezone:true}),
  stepPauseUntil: timestamp('step_pause_until', {withTimezone:true}),
  stepWaitMs: numeric('step_wait_ms').default('0').notNull(),
  deadlineAt: timestamp('deadline_at', {withTimezone:true}), deadlineReason: text('deadline_reason'), runnerId: uuid('runner_id'), claimRequestId: uuid('claim_request_id'), completionHash: text('completion_hash'), runnerEventSeq: integer('runner_event_seq').default(0).notNull(), runnerCapabilities: jsonb('runner_capabilities'), runnerFeatures: jsonb('runner_features').default([]).notNull(),
  contextFromSeq: integer('context_from_seq'), contextUptoSeq: integer('context_upto_seq'), contextSnapshot: jsonb('context_snapshot'), workReport:jsonb('work_report'), workReportedAt:timestamp('work_reported_at',{withTimezone:true}),
  /** v0.4.4: a turn of an independent plan item, which may run beside the room's other turns. */
  parallel: boolean('parallel').default(false).notNull(),
  /** v0.4.1 (P6): the agent's steps and plan during the run, bounded; never reasoning or tool contents. */
  activity: jsonb('activity'),
  leaseExpiresAt: timestamp('lease_expires_at', {withTimezone: true}), fencingToken: integer('fencing_token').default(0).notNull(),
  usage: jsonb('usage'), metering: text('metering').default('unmetered').notNull(), errorCode: text('error_code'), resultMessageId: uuid('result_message_id'),
  chainState: jsonb('chain_state'), cancelRequested: boolean('cancel_requested').default(false).notNull(), reservedCostUsd: numeric('reserved_cost_usd', {precision: 18, scale: 8}),
  /** v0.4.1 (P5): the agent's billing mode and hourly estimate when the run started; cost limits count only metered runs. */
  billing: text('billing'), hourlyUsd: numeric('hourly_usd', {precision: 18, scale: 8}),
  /** v0.4.2: the latest valid failure report of the run's connector ({code, reason}), sanitized; never turn content. */
  failureReport: jsonb('failure_report'), failureReportedAt: timestamp('failure_reported_at', {withTimezone: true}),
  createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull(), startedAt: timestamp('started_at', {withTimezone: true}), finishedAt: timestamp('finished_at', {withTimezone: true})
}, t => [uniqueIndex('runs_room_order').on(t.roomId, t.queueSeq), uniqueIndex('one_ordinary_run_per_room').on(t.roomId).where(sql`${t.status} = 'running' AND NOT ${t.parallel}`),
  uniqueIndex('one_running_run_per_participant').on(t.participantId).where(sql`${t.status} = 'running'`), index('runs_dispatch').on(t.status, t.roomId, t.queueSeq),
  check('runs_status', sql`${t.status} IN ('queued','running','succeeded','failed','cancelled','interrupted')`),
  check('runs_failure_report_size', sql`${t.failureReport} IS NULL OR octet_length(${t.failureReport}::text) <= 1024`)]);
export const runEvents = pgTable('run_events', {
  id: uuid('id').defaultRandom().primaryKey(), runId: uuid('run_id').notNull().references(() => runs.id), type: text('type').notNull(), payload: jsonb('payload').notNull(),
  createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull()
});

export const attachments = pgTable('attachments', {
  id: uuid('id').defaultRandom().primaryKey(), ownerId: uuid('owner_id').notNull().references(() => owners.id),
  roomId: uuid('room_id').notNull().references(() => rooms.id), messageId: uuid('message_id').references(() => messages.id),
  runId: uuid('run_id').references(() => runs.id), uploadKey: uuid('upload_key'),
  direction: text('direction').default('in').notNull(), filename: text('filename').notNull(), mediaType: text('media_type').notNull(),
  size: integer('size').notNull(), sha256: text('sha256'), storageKey: uuid('storage_key').notNull().unique(),
  assistant: jsonb('assistant'),
  state: text('state').default('uploading').notNull(), createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull()
}, t => [uniqueIndex('attachments_run_upload').on(t.runId,t.uploadKey), index('attachments_message').on(t.messageId), index('attachments_owner').on(t.ownerId),
  check('attachment_size', sql`${t.size} >= 0 AND ${t.size} <= 20971520`),
  check('attachment_direction', sql`${t.direction} IN ('in','out')`),
  check('attachment_state', sql`${t.state} IN ('uploading','ready') AND (${t.state} <> 'ready' OR (${t.sha256} IS NOT NULL AND ${t.sha256} ~ '^[a-f0-9]{64}$'))`),
  check('attachment_link_ready', sql`${t.messageId} IS NULL OR ${t.state} = 'ready'`),
  check('attachment_filename', sql`char_length(${t.filename}) BETWEEN 1 AND 255`)]);

export const runners = pgTable('runners', {
  acceptingWork:boolean('accepting_work').notNull().default(true),
  capacityPolicy:jsonb('capacity_policy').notNull().default({connector:6,agents:[]}),capacityAdvertisement:jsonb('capacity_advertisement'),
  software: jsonb('software'),
  id: uuid('id').defaultRandom().primaryKey(), ownerId: uuid('owner_id').notNull().references(() => owners.id), name: text('name').notNull(),
  credentialHash: text('credential_hash').notNull().unique(), previousHash: text('previous_hash'), previousUntil: timestamp('previous_until', {withTimezone: true}),
  rotatedAt: timestamp('rotated_at', {withTimezone: true}).defaultNow().notNull(), lastHeartbeat: timestamp('last_heartbeat', {withTimezone: true}),
  features: jsonb('features').default([]).notNull(),
  status: text('status').default('active').notNull(), instances: jsonb('instances').default([]).notNull(), repositoryBindings: jsonb('repository_bindings').default([]).notNull()
}, t => [check('runner_status', sql`${t.status} IN ('active','revoked','removed')`)]);
export const nativeSessions = pgTable('native_sessions', {
  participantId: uuid('participant_id').primaryKey().references(() => roomParticipants.id), roomId: uuid('room_id').notNull().references(() => rooms.id),
  ownerId: uuid('owner_id').notNull().references(() => owners.id), runnerId: uuid('runner_id').notNull().references(() => runners.id),
  providerSessionId: text('provider_session_id').notNull(), deliveredUptoSeq: integer('delivered_upto_seq').notNull()
});

export const agentPairings = pgTable('agent_pairings', {
  id: uuid('id').defaultRandom().primaryKey(), ownerId: uuid('owner_id').notNull().references(() => owners.id),
  credentialHash: text('credential_hash').unique(), deviceName: text('device_name'), agents: jsonb('agents').default([]).notNull(),
  status: text('status').default('waiting').notNull(), runnerId: uuid('runner_id').references(() => runners.id), replacesRunnerId: uuid('replaces_runner_id').references(() => runners.id), registrations: jsonb('registrations').default([]).notNull(),
  expiresAt: timestamp('expires_at', {withTimezone: true}).notNull(), createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull()
}, t => [index('agent_pairings_owner').on(t.ownerId),
  check('agent_pairings_status', sql`${t.status} IN ('waiting','review','approved','rejected')`),
  check('agent_pairings_credential_hash', sql`${t.credentialHash} IS NULL OR ${t.credentialHash} ~ '^[a-f0-9]{64}$'`),
  check('agent_pairings_agents', sql`jsonb_typeof(${t.agents}) = 'array' AND jsonb_array_length(${t.agents}) <= 16`)
]);

// A computer's request to connect, before any workspace owns it. Approval in a
// signed-in browser turns it into an approved pairing with the same id.
// previous_agent: the computer's hint at an agent of its earlier connection, resolved only within the approving owner's workspace.
export const deviceRequests = pgTable('device_requests', {
  id: uuid('id').defaultRandom().primaryKey(), credentialHash: text('credential_hash').notNull().unique(), deviceName: text('device_name').notNull(),
  agents: jsonb('agents').notNull(), status: text('status').default('waiting').notNull(), ownerId: uuid('owner_id').references(() => owners.id),
  // Set when an existing connection asks to add agents; approval registers them on it.
  runnerId: uuid('runner_id').references(() => runners.id), registrations: jsonb('registrations').default([]).notNull(),
  previousAgent: uuid('previous_agent'),
  lastPolledAt: timestamp('last_polled_at', {withTimezone: true}),
  approvalExpiresAt: timestamp('approval_expires_at', {withTimezone: true}),
  expiresAt: timestamp('expires_at', {withTimezone: true}).notNull(), createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull()
}, t => [index('device_requests_expiry').on(t.expiresAt),
  check('device_requests_status', sql`${t.status} IN ('waiting','approved','rejected')`),
  check('device_requests_credential_hash', sql`${t.credentialHash} ~ '^[a-f0-9]{64}$'`),
  check('device_requests_agents', sql`jsonb_typeof(${t.agents}) = 'array' AND jsonb_array_length(${t.agents}) BETWEEN 1 AND 16`)
]);

// Push endpoints and subscription keys are private capability data, never public API output.
export const pushSubscriptions = pgTable('push_subscriptions', {
  id: uuid('id').defaultRandom().primaryKey(), ownerId: uuid('owner_id').notNull().references(() => owners.id),
  endpointHash: text('endpoint_hash').notNull().unique(), endpoint: text('endpoint').notNull(),
  p256dh: text('p256dh').notNull(), auth: text('auth').notNull(), publicKey: text('public_key').notNull(),
  generation: uuid('generation').defaultRandom().notNull(),
  expiresAt: timestamp('expires_at', {withTimezone: true}).notNull(), createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull()
}, t => [index('push_subscriptions_owner').on(t.ownerId)]);
export const pushDeliveries = pgTable('push_deliveries', {
  id: uuid('id').defaultRandom().primaryKey(), subscriptionId: uuid('subscription_id').notNull().references(() => pushSubscriptions.id, {onDelete: 'cascade'}),
  eventId: uuid('event_id').notNull().references(() => runEvents.id), roomId: uuid('room_id').notNull().references(() => rooms.id),
  kind: text('kind').notNull(), state: text('state').default('pending').notNull(), attempts: integer('attempts').default(0).notNull(),
  availableAt: timestamp('available_at', {withTimezone: true}).defaultNow().notNull(), leaseUntil: timestamp('lease_until', {withTimezone: true}),
  createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull()
}, t => [uniqueIndex('push_delivery_once').on(t.subscriptionId,t.eventId), index('push_delivery_ready').on(t.state,t.availableAt),
  check('push_delivery_kind', sql`${t.kind} IN ('succeeded','chain_paused','failed','interrupted')`),
  check('push_delivery_state', sql`${t.state} IN ('pending','sending','sent','failed')`),
  check('push_delivery_attempts', sql`${t.attempts} BETWEEN 0 AND 6`)]);

// Operational scheduling state. All mutations serialize on the owning room.
export const taskSchedules = pgTable('task_schedules', {
  id: uuid('id').defaultRandom().primaryKey(), ownerId: uuid('owner_id').notNull().references(()=>owners.id),
  roomId: uuid('room_id').notNull().references(()=>rooms.id), participantId: uuid('participant_id').notNull().references(()=>roomParticipants.id),
  revision: integer('revision').default(1).notNull(), definition: jsonb('definition').notNull(), council:jsonb('council'),
  status: text('status').default('active').notNull(), reason: text('reason'), nextDueAt: timestamp('next_due_at',{withTimezone:true}),
  createdAt: timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),
},t=>[uniqueIndex('council_schedule_owner').on(t.ownerId).where(sql`${t.council} IS NOT NULL AND ${t.status}<>'archived'`),index('task_schedules_due').on(t.status,t.nextDueAt),check('task_schedule_status',sql`${t.status} IN ('active','paused','archived','finished')`),check('task_schedule_revision',sql`${t.revision}>0`)]);
export const scheduleRevisions = pgTable('schedule_revisions', {
  id: uuid('id').defaultRandom().primaryKey(),scheduleId:uuid('schedule_id').notNull().references(()=>taskSchedules.id),revision:integer('revision').notNull(),definition:jsonb('definition').notNull(),
  createdAt:timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),
},t=>[uniqueIndex('schedule_revision_unique').on(t.scheduleId,t.revision)]);
export const tasks = pgTable('tasks', {
  approvalId:uuid('approval_id').references(():AnyPgColumn=>approvalRequests.id),
  parentTaskId:uuid('parent_task_id').references(():AnyPgColumn=>tasks.id),rootTaskId:uuid('root_task_id').references(():AnyPgColumn=>tasks.id),
  sourceRunId:uuid('source_run_id').references(()=>runs.id),handoffKey:uuid('handoff_key'),depth:integer('depth').default(0).notNull(),
  workLimits:jsonb('work_limits'),handoffFailed:boolean('handoff_failed').default(false).notNull(),
  id:uuid('id').defaultRandom().primaryKey(),ownerId:uuid('owner_id').notNull().references(()=>owners.id),roomId:uuid('room_id').notNull().references(()=>rooms.id),
  participantId:uuid('participant_id').notNull().references(()=>roomParticipants.id),scheduleId:uuid('schedule_id').references(()=>taskSchedules.id),revision:integer('revision'),request:jsonb('request').notNull(),
  state:text('state').default('waiting').notNull(),reason:text('reason'),active:boolean('active').default(true).notNull(),
  dueAt:timestamp('due_at',{withTimezone:true}).notNull(),startBy:timestamp('start_by',{withTimezone:true}).notNull(),triggerMessageId:uuid('trigger_message_id').notNull().references(()=>messages.id),
  createdAt:timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),updatedAt:timestamp('updated_at',{withTimezone:true}).defaultNow().notNull(),
},t=>[index('tasks_family').on(t.rootTaskId),uniqueIndex('task_handoff_once').on(t.sourceRunId,t.handoffKey),check('task_depth',sql`${t.depth} BETWEEN 0 AND 4`),index('tasks_room_page').on(t.roomId,t.createdAt,t.id),index('tasks_waiting').on(t.state,t.startBy),uniqueIndex('one_active_schedule_task').on(t.scheduleId).where(sql`${t.active}`),check('tasks_state',sql`${t.state} IN ('waiting','running','awaiting_approval','reply_received','needs_attention','completed','cancelled','missed','skipped')`)]);
export const taskAttempts = pgTable('task_attempts', {
  dueAt:timestamp('due_at',{withTimezone:true}),
  id:uuid('id').defaultRandom().primaryKey(),taskId:uuid('task_id').notNull().references(()=>tasks.id),chainId:uuid('chain_id').notNull().unique(),rootRunId:uuid('root_run_id').notNull().references(()=>runs.id),
  createdAt:timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),
});
export const scheduleOccurrences = pgTable('schedule_occurrences', {
  id:uuid('id').defaultRandom().primaryKey(),scheduleId:uuid('schedule_id').notNull().references(()=>taskSchedules.id),revision:integer('revision').notNull(),
  localKey:text('local_key').notNull(),dueAt:timestamp('due_at',{withTimezone:true}).notNull(),taskId:uuid('task_id').notNull().references(()=>tasks.id),
},t=>[uniqueIndex('schedule_occurrence_unique').on(t.scheduleId,t.dueAt)]);
export const taskEvents = pgTable('task_events', {
  id:uuid('id').defaultRandom().primaryKey(),taskId:uuid('task_id').references(()=>tasks.id),scheduleId:uuid('schedule_id').references(()=>taskSchedules.id),
  type:text('type').notNull(),detail:jsonb('detail').notNull().default({}),createdAt:timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),
},t=>[index('task_events_page').on(t.taskId,t.createdAt,t.id),index('schedule_events_page').on(t.scheduleId,t.createdAt,t.id)]);
export const taskCommands = pgTable('task_commands', {
  id:uuid('id').defaultRandom().primaryKey(),ownerId:uuid('owner_id').notNull().references(()=>owners.id),requestKey:text('request_key').notNull(),requestHash:text('request_hash').notNull(),result:jsonb('result').notNull(),createdAt:timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),
},t=>[uniqueIndex('task_commands_idempotency').on(t.ownerId,t.requestKey)]);

// Admission is serialized per owner; allocations survive an uncertain terminal outcome.
export const repositoryBindings = pgTable('repository_bindings', {
  id:uuid('id').defaultRandom().primaryKey(),ownerId:uuid('owner_id').notNull().references(()=>owners.id),
  name:text('name').notNull(),separateCopies:boolean('separate_copies').default(false).notNull(),createdAt:timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),
},t=>[uniqueIndex('repository_binding_owner_name').on(t.ownerId,t.name)]);
export const executionAllocations = pgTable('execution_allocations', {
  id:uuid('id').defaultRandom().primaryKey(),ownerId:uuid('owner_id').notNull().references(()=>owners.id),
  runId:uuid('run_id').notNull().unique().references(()=>runs.id),roomId:uuid('room_id').notNull().references(()=>rooms.id),
  runnerId:uuid('runner_id').notNull().references(()=>runners.id),instanceId:uuid('instance_id').notNull().references(()=>participantTemplates.id),
  repositoryBindingId:uuid('repository_binding_id').references(()=>repositoryBindings.id),
  parallel:boolean('parallel').default(false).notNull(),sharedRepository:boolean('shared_repository').default(false).notNull(),
  createdAt:timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),releasedAt:timestamp('released_at',{withTimezone:true}),
  resolvedBy:uuid('resolved_by').references(()=>owners.id),resolution:text('resolution'),
},t=>[uniqueIndex('exclusive_repository').on(t.ownerId,t.repositoryBindingId).where(sql`${t.releasedAt} IS NULL AND NOT ${t.sharedRepository}`),uniqueIndex('ordinary_room').on(t.roomId).where(sql`${t.releasedAt} IS NULL AND NOT ${t.parallel}`),index('allocated_capacity').on(t.ownerId,t.runnerId,t.instanceId).where(sql`${t.releasedAt} IS NULL`)]);

// Snapshot of the current fairness round; serialized by the owner admission lock.
export const admissionRounds = pgTable('admission_rounds', {
  ownerId:uuid('owner_id').primaryKey().references(()=>owners.id),
  round:integer('round').notNull().default(0),pending:jsonb('pending').notNull().default([]),
});

// Notification authority stays in the authenticated app. Outbound content is a
// committed, immutable summary with a read-only link, never an approval token.
export const dailyDigests = pgTable('daily_digests', {
  id:uuid('id').defaultRandom().primaryKey(),ownerId:uuid('owner_id').notNull().references(()=>owners.id),date:text('date').notNull(),
  cutoff:timestamp('cutoff',{withTimezone:true}).notNull(),content:jsonb('content').notNull(),createdAt:timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),
},t=>[uniqueIndex('digest_owner_day').on(t.ownerId,t.date),index('digest_owner_cutoff').on(t.ownerId,t.cutoff)]);
export const notificationPreferences = pgTable('notification_preferences', {
  ownerId:uuid('owner_id').primaryKey().references(()=>owners.id),emailTarget:text('email_target'),webhookTarget:text('webhook_target'),emailSince:timestamp('email_since',{withTimezone:true}),webhookSince:timestamp('webhook_since',{withTimezone:true}),
});
export const notificationDeliveries = pgTable('notification_deliveries', {
  id:uuid('id').defaultRandom().primaryKey(),ownerId:uuid('owner_id').notNull().references(()=>owners.id),eventKey:text('event_key').notNull(),kind:text('kind').notNull(),channel:text('channel').notNull(),
  targetKey:text('target_key').notNull(),payload:jsonb('payload').notNull(),status:text('status').default('pending').notNull(),attempts:integer('attempts').default(0).notNull(),
  fence:uuid('fence'),leaseUntil:timestamp('lease_until',{withTimezone:true}),nextAttemptAt:timestamp('next_attempt_at',{withTimezone:true}).defaultNow().notNull(),
  firstAttemptAt:timestamp('first_attempt_at',{withTimezone:true}),lastError:text('last_error'),sentAt:timestamp('sent_at',{withTimezone:true}),createdAt:timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),
},t=>[uniqueIndex('notification_event_channel').on(t.ownerId,t.eventKey,t.channel),index('notification_due').on(t.status,t.nextAttemptAt),
  check('notification_status',sql`${t.status} IN ('pending','sending','sent','failed','cancelled')`),check('notification_channel',sql`${t.channel} IN ('email','webhook')`),check('notification_attempts',sql`${t.attempts} BETWEEN 0 AND 6`)]);

// v0.4 Dispatch. A work item carries one brief between roles by a built-in
// playbook; each turn is one room task for one participant.
export const workItems = pgTable('work_items', {
  /** The part of the code after the room's: '23', or the plan's 'P2' for its planning and lead turns. */
  ref: text('ref').default('').notNull(), questions: integer('questions').default(0).notNull(),
  decisionId: uuid('decision_id').defaultRandom().notNull(),
  waitingSince: timestamp('waiting_since', {withTimezone:true}),
  id: uuid('id').defaultRandom().primaryKey(), ownerId: uuid('owner_id').notNull().references(() => owners.id),
  roomId: uuid('room_id').notNull().references(() => rooms.id), title: text('title').notNull(), brief: text('brief').notNull(),
  acceptance: jsonb('acceptance').default([]).notNull(), playbook: text('playbook').notNull(), playbookSnapshot: jsonb('playbook_snapshot').notNull(),
  makerId: uuid('maker_id').references(() => roomParticipants.id), reviewerIds: jsonb('reviewer_ids').notNull(),
  planFirst: boolean('plan_first').default(false).notNull(), finishInstruction: text('finish_instruction'),
  references: jsonb('references').default({}).notNull(), limits: jsonb('limits').notNull(),
  state: text('state').notNull(), stage: text('stage'), round: integer('round').default(1).notNull(), paused: boolean('paused').default(false).notNull(),
  // The turn to start when the owner answers, resumes or extends.
  pending: jsonb('pending'), nextTurn: jsonb('next_turn'),
  // The latest briefing for the owner (P6): written by an agent, or by the system from what is known.
  briefing: jsonb('briefing'), createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull(), updatedAt: timestamp('updated_at', {withTimezone: true}).defaultNow().notNull(),
  // P2: how the item stands for the owner, and each acceptance criterion's status from the last verdict or the owner's acceptance.
  outcome: text('outcome'), criteria: jsonb('criteria').default([]).notNull(),
  // Q2: names of external checks the owner does not require for this item, and checks the owner waived when accepting.
  checksNotRequired: jsonb('checks_not_required').default([]).notNull(), checkWaivers: jsonb('check_waivers').default([]).notNull(),
  // Q2: where the finish integrates the accepted result, and the reviewed branch and commit pinned when the item was accepted.
  finishTarget: jsonb('finish_target'), finishSourceBranch: text('finish_source_branch'), acceptedRevision: text('accepted_revision'),
  // Q2: the reviewed branch-and-commit pairs the finish may integrate, and the checks required on a new integrated commit; null until accepted.
  finishSources: jsonb('finish_sources'), finishRequiredChecks: jsonb('finish_required_checks'),
  assistant: jsonb('assistant'),
}, t => [index('work_items_room').on(t.roomId), index('work_items_ref').on(t.roomId, t.ref), index('work_items_owner_state').on(t.ownerId, t.state),
  check('work_items_outcome', sql`${t.outcome} IS NULL OR ${t.outcome} IN ('completed','blocked','needs_you','ended_unmet')`),
  check('work_items_playbook', sql`${t.playbook} IN ('make_and_review','review','plan','lead')`),
  check('work_items_state', sql`${t.state} IN ('queued','working','waiting_for_agent','waiting_for_you','ready_for_you','finishing','accepted','stopped','failed')`),
  check('work_items_stage', sql`${t.stage} IS NULL OR ${t.stage} IN ('plan','make','review','finish','planning','lead')`)]);
export const workTurns = pgTable('work_turns', {
  id: uuid('id').defaultRandom().primaryKey(), workItemId: uuid('work_item_id').notNull().references(() => workItems.id),
  taskId: uuid('task_id').notNull().unique().references(() => tasks.id), round: integer('round').notNull(), stage: text('stage').notNull(), role: text('role').notNull(),
  participantId: uuid('participant_id').notNull().references(() => roomParticipants.id), state: text('state').default('open').notNull(),
  result: jsonb('result'), reason: text('reason'), createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull(), finishedAt: timestamp('finished_at', {withTimezone: true}),
  // What the previous step or the owner handed to this turn.
  issueSignIn: text('issue_sign_in'),
  carry: text('carry').default('').notNull(),
  // The briefing language given to the agent for this turn (P6); later room changes apply to later turns.
  briefingLanguage: text('briefing_language'),
}, t => [index('work_turns_item').on(t.workItemId),
  // Only one turn of a work item runs at a time.
  uniqueIndex('work_turns_one_open').on(t.workItemId).where(sql`${t.state} = 'open'`),
  check('work_turns_state', sql`${t.state} IN ('open','done','failed','cancelled')`)]);
// v0.4.1 work plans: a goal with proposed work items the owner selects and starts.
// Selected items run one after another; each becomes an ordinary work item when it starts.
export const workPlans = pgTable('work_plans', {
  finalApproval: boolean('final_approval').default(false).notNull(),
  ref: text('ref').default('').notNull(),
  decisionId: uuid('decision_id').defaultRandom().notNull(),
  waitingSince: timestamp('waiting_since', {withTimezone:true}),
  id: uuid('id').defaultRandom().primaryKey(), ownerId: uuid('owner_id').notNull().references(() => owners.id),
  roomId: uuid('room_id').notNull().references(() => rooms.id), title: text('title').notNull(), goal: text('goal').default('').notNull(),
  state: text('state').default('draft').notNull(), pending: text('pending'), briefing: jsonb('briefing'),
  // P1 planning: the agent that proposes the items, its current planning work item, and the plan document the agents can read.
  reviewerId: uuid('reviewer_id').references(() => roomParticipants.id), goalPage: jsonb('goal_page'), confirmed: jsonb('confirmed'), version: integer('version').default(1).notNull(),
  exploring: boolean('exploring').default(false).notNull(), decisions: jsonb('decisions').default([]).notNull(),
  plannerId: uuid('planner_id').references(() => roomParticipants.id), planningItemId: uuid('planning_item_id').references(() => workItems.id),
  references: jsonb('references').default({}).notNull(),
  // P10: how often and how long it paused for the owner
  // (pauses the owner made are not counted).
  pausedAt: timestamp('paused_at', {withTimezone: true}),
  pauses: integer('pauses').default(0).notNull(), pausedSeconds: doublePrecision('paused_seconds').default(0).notNull(),
  // P10: the lead that owns the plan's result, how it integrates accepted work, and its open question for the owner.
  leadId: uuid('lead_id').references(() => roomParticipants.id), integration: text('integration').default('').notNull(), leadAsk: jsonb('lead_ask'),
  // Q2: names of external checks the owner does not require for the plan's items.
  checksNotRequired: jsonb('checks_not_required').default([]).notNull(),
  // P5: the plan's allowance across its items (execution seconds, and an optional cost limit for metered agents).
  limits: jsonb('limits').default({}).notNull(),
  // The assistant that last changed it; `text` names the one that wrote the goal or the integration instruction.
  assistant: jsonb('assistant'),
  createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull(), updatedAt: timestamp('updated_at', {withTimezone: true}).defaultNow().notNull(),
}, t => [index('work_plans_room').on(t.roomId), uniqueIndex('work_plans_ref').on(t.roomId, t.ref), check('work_plans_state', sql`${t.state} IN ('draft','running','paused','done','completed','stopped')`)]);
export const workPlanItems = pgTable('work_plan_items', {
  /** Kept when the item moves, changes or runs again. */
  ref: text('ref').default('').notNull(),
  id: uuid('id').defaultRandom().primaryKey(), planId: uuid('plan_id').notNull().references(() => workPlans.id),
  position: integer('position').notNull(), spec: jsonb('spec').notNull(), selected: boolean('selected').default(false).notNull(),
  workItemId: uuid('work_item_id').unique().references(() => workItems.id), createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull(),
  // P1: plan items this one waits for (ids), whether it may run beside the one-at-a-time chain, who proposed it,
  // whether the owner changed it, and whether the owner let its dependants go on without it after it ended unaccepted.
  dependsOn: jsonb('depends_on').default([]).notNull(), independent: boolean('independent').default(false).notNull(),
  origin: text('origin').default('owner').notNull(), edited: boolean('edited').default(false).notNull(), waived: boolean('waived').default(false).notNull(),
  // The proposal's name for the item, so a revision can replace it; and the items an approved split replaced it with.
  key: text('key'), replacedBy: jsonb('replaced_by').default([]).notNull(),
  // P10: what the owner can try once the item is accepted; the plan pauses there. Set when the owner was shown it.
  waitForMe: boolean('wait_for_me').default(false).notNull(), milestone: text('milestone'), milestoneAt: timestamp('milestone_at', {withTimezone: true}),
  // The assistant that last changed it; `text` names the one that wrote its text. Both stay after later changes by the owner.
  assistant: jsonb('assistant'),
}, t => [index('work_plan_items_plan').on(t.planId, t.position), uniqueIndex('work_plan_items_ref').on(t.planId, t.ref), check('work_plan_items_origin', sql`${t.origin} IN ('owner','planner','split','lead')`)]);
// v0.4.6: changes of a running plan. The change's planning work item holds its turns; this row says what was asked and done.
export const workPlanChanges = pgTable('work_plan_changes', {
  id: uuid('id').defaultRandom().primaryKey(), planId: uuid('plan_id').notNull().references(() => workPlans.id),
  // Null while an earlier change is open.
  workItemId: uuid('work_item_id').unique().references(() => workItems.id), sourceItemId: uuid('source_item_id').references(() => workItems.id),
  // The agent that asked; null for the owner or the assistant.
  participantId: uuid('participant_id').references(() => roomParticipants.id), assistant: jsonb('assistant'),
  // The request, with the plan items it names; the earlier refused request that this one repeats.
  request: jsonb('request').notNull(), items: jsonb('items').default([]).notNull(), repeats: uuid('repeats'),
  // The written change, its parts for the page, the items it touches and those that waited.
  change: jsonb('change'), parts: jsonb('parts').default([]).notNull(), touched: jsonb('touched').default([]).notNull(), waited: jsonb('waited').default([]).notNull(),
  refusals: jsonb('refusals').default([]).notNull(), changesGoal: boolean('changes_goal').default(false).notNull(),
  // The owner decided to make it after two refusals.
  insisted: boolean('insisted').default(false).notNull(), reviewerId: uuid('reviewer_id').references(() => roomParticipants.id),
  state: text('state').default('queued').notNull(),
  createdAt: timestamp('created_at', {withTimezone: true}).default(sql`clock_timestamp()`).notNull(), decidedAt: timestamp('decided_at', {withTimezone: true}),
}, t => [index('work_plan_changes_plan').on(t.planId), uniqueIndex('work_plan_changes_one_open').on(t.planId).where(sql`${t.state} = 'open'`),
  check('work_plan_changes_state', sql`${t.state} IN ('queued','open','applied','refused','declined')`)]);
// v0.4.1 (P6): the owner's guidance to a running turn, given to its agent without stopping it.
export const runGuidance = pgTable('run_guidance', {
  id: uuid('id').defaultRandom().primaryKey(), ownerId: uuid('owner_id').notNull().references(() => owners.id),
  runId: uuid('run_id').notNull().references(() => runs.id), workItemId: uuid('work_item_id').references(() => workItems.id),
  text: text('text').notNull(), state: text('state').default('pending').notNull(), assistant: jsonb('assistant'),
  createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull(), deliveredAt: timestamp('delivered_at', {withTimezone: true}),
}, t => [index('run_guidance_run').on(t.runId), check('run_guidance_state', sql`${t.state} IN ('pending','delivered')`)]);
export const workEvents = pgTable('work_events', {
  id: uuid('id').defaultRandom().primaryKey(), workItemId: uuid('work_item_id').notNull().references(() => workItems.id),
  type: text('type').notNull(), detail: jsonb('detail').default({}).notNull(), createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull(),
  assistant: jsonb('assistant'),
}, t => [index('work_events_item').on(t.workItemId)]);
// v0.4.4: what the owner, or an assistant for the owner, did to a plan.
export const workPlanEvents = pgTable('work_plan_events', {
  id: uuid('id').defaultRandom().primaryKey(), planId: uuid('plan_id').notNull().references(() => workPlans.id),
  type: text('type').notNull(), detail: jsonb('detail').default({}).notNull(), assistant: jsonb('assistant'),
  createdAt: timestamp('created_at', {withTimezone: true}).default(sql`clock_timestamp()`).notNull(),
}, t => [index('work_plan_events_plan').on(t.planId)]);

// v0.4: tokens for the CLI, issued by browser approval or by hand. Only a hash is stored.
export const accessTokens = pgTable('access_tokens', {
  id: uuid('id').defaultRandom().primaryKey(), ownerId: uuid('owner_id').notNull().references(() => owners.id),
  name: text('name').notNull(), scope: text('scope').default('manage').notNull(), tokenHash: text('token_hash').notNull().unique(),
  createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull(), lastUsedAt: timestamp('last_used_at', {withTimezone: true}),
  expiresAt: timestamp('expires_at', {withTimezone: true}), revokedAt: timestamp('revoked_at', {withTimezone: true}),
  // v0.4.4: the permissions of an assistant; its rooms are in access_token_rooms.
  startPlans: boolean('start_plans').default(false).notNull(), acceptWork: boolean('accept_work').default(false).notNull(),
  createRooms: jsonb('create_rooms'),
  // The computer an assistant signed in on.
  computer: text('computer'),
}, t => [index('access_tokens_owner').on(t.ownerId),
  check('access_tokens_scope', sql`${t.scope} IN ('manage','assistant')`),
  check('access_tokens_permissions', sql`${t.scope} = 'assistant' OR NOT (${t.startPlans} OR ${t.acceptWork})`),
  check('access_tokens_hash', sql`${t.tokenHash} ~ '^[a-f0-9]{64}$'`)]);
export const accessTokenRooms = pgTable('access_token_rooms', {
  tokenId: uuid('token_id').notNull().references(() => accessTokens.id, {onDelete: 'cascade'}),
  roomId: uuid('room_id').notNull().references(() => rooms.id, {onDelete: 'cascade'}),
  addedAt: timestamp('added_at', {withTimezone: true}).defaultNow().notNull(),
}, t => [primaryKey({columns: [t.tokenId, t.roomId]})]);
// A CLI asks to sign in; a signed-in owner approves it in the browser.
export const loginRequests = pgTable('login_requests', {
  id: uuid('id').defaultRandom().primaryKey(), secretHash: text('secret_hash').notNull().unique(), name: text('name').notNull(),
  status: text('status').default('waiting').notNull(), ownerId: uuid('owner_id').references(() => owners.id),
  tokenId: uuid('token_id').references(() => accessTokens.id),
  // v0.4.4: what the approved token will be, chosen by the owner when approving.
  scope: text('scope').default('manage').notNull(), roomIds: jsonb('room_ids').default([]).notNull(),
  startPlans: boolean('start_plans').default(false).notNull(), acceptWork: boolean('accept_work').default(false).notNull(),
  createRooms: jsonb('create_rooms'),
  computer: text('computer'),
  expiresAt: timestamp('expires_at', {withTimezone: true}).notNull(), createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull(),
}, t => [index('login_requests_expiry').on(t.expiresAt),
  check('login_requests_scope', sql`${t.scope} IN ('manage','assistant')`),
  check('login_requests_status', sql`${t.status} IN ('waiting','approved','delivered','rejected')`),
  check('login_requests_secret_hash', sql`${t.secretHash} ~ '^[a-f0-9]{64}$'`)]);

// Browser control is deliberately separate from connector credentials and room events.
export const brokerPins = pgTable('broker_pins', {
  connection: uuid('connection').primaryKey().references(() => runners.id),
  ownerId: uuid('owner_id').notNull().references(() => owners.id),
  generation: text('generation').notNull(), fingerprint: text('fingerprint').notNull(),
  revision: uuid('revision').defaultRandom().notNull()
});
export const browserReservations = pgTable('browser_reservations', {
  lease: uuid('lease').primaryKey(), profile: uuid('profile').notNull().unique(),
  connection: uuid('connection').notNull().references(() => brokerPins.connection, {onDelete: 'cascade'}),
  ownerId: uuid('owner_id').notNull().unique(), room: uuid('room').notNull(),
  instance: uuid('instance').notNull(), seat: uuid('seat').notNull(),
  correlation: uuid('correlation').notNull(), binding: text('binding').notNull(),
  phase: text('phase').notNull(), expires: timestamp('expires', {withTimezone: true}).notNull()
}, t => [check('reservation_phase', sql`${t.phase} IN ('pending','consumed','live')`)]);

// One conversation per occurrence, even when the same item asks the same question again.
export const advisorThreads = pgTable('advisor_threads', {
  decisionId: uuid('decision_id').primaryKey(), roomId: uuid('room_id').notNull().references(() => rooms.id),
  kind: text('kind').notNull(), targetId: uuid('target_id').notNull(), question: text('question').notNull(),
  overrideId: uuid('override_id'), events: jsonb('events').default([]).notNull(), closed: boolean('closed').default(false).notNull(),
  createdAt: timestamp('created_at',{withTimezone:true}).defaultNow().notNull(),
  jobId: uuid('job_id'), runnerId: uuid('runner_id'), participantId: uuid('participant_id'),
  claimed: boolean('claimed').default(false).notNull(), deadline: timestamp('deadline',{withTimezone:true}),
  // 'explain': the agent that asked explains its own card.
  mode: text('mode').default('advice').notNull(),
}, t => [index('advisor_target').on(t.roomId,t.kind,t.targetId), uniqueIndex('advisor_job').on(t.jobId),
  index('advisor_queue').on(t.runnerId).where(sql`${t.jobId} IS NOT NULL`)]);

/** A claimed advice job while its connector may still run it. It counts toward capacity until the connector
 * reports its end or it expires, also after the question was withdrawn, moved or decided. */
export const adviceSessions = pgTable('advice_sessions', {
  jobId: uuid('job_id').primaryKey(), runnerId: uuid('runner_id').notNull(), templateId: uuid('template_id').notNull(),
  // Beside work, where setup confirmed it for the program; otherwise it holds the agent's work place.
  parallel: boolean('parallel').notNull(),
  expiresAt: timestamp('expires_at',{withTimezone:true}).notNull(), endedAt: timestamp('ended_at',{withTimezone:true}),
}, t => [index('advice_sessions_live').on(t.runnerId).where(sql`${t.endedAt} IS NULL`)]);

/** After advice yields to work, the freed connector place is kept for that work until it starts there or this expires. */
export const adviceHolds = pgTable('advice_holds', {
  runnerId: uuid('runner_id').primaryKey(), until: timestamp('until',{withTimezone:true}).notNull(),
});

/** A pending suggestion uses a future due time until a milestone releases it.
 * Event keys also identify a single turn, plan outcome or room/day checkpoint. */
export const contitextOutbox = pgTable('contitext_outbox', {
  id: uuid('id').defaultRandom().primaryKey(),
  roomId: uuid('room_id').notNull().references(() => rooms.id, {onDelete: 'cascade'}),
  binding: uuid('binding').notNull(),
  connection: uuid('connection').notNull(),
  project: text('project').notNull(),
  eventKey: text('event_key').notNull(),
  kind: text('kind').notNull(),
  actor: jsonb('actor').notNull(),
  payload: jsonb('payload').notNull(),
  createdAt: timestamp('created_at', {withTimezone:true}).defaultNow().notNull(),
  dueAt: timestamp('due_at', {withTimezone:true}).defaultNow().notNull(),
  attempts: integer('attempts').default(0).notNull(),
  failure: text('failure'),
  writtenAt: timestamp('written_at', {withTimezone:true}),
  entryId: text('entry_id'),
}, t => [
  uniqueIndex('contitext_event').on(t.roomId, t.eventKey),
  index('contitext_due').on(t.dueAt).where(sql`${t.writtenAt} IS NULL`),
  index('contitext_receipts').on(t.roomId, t.binding, t.writtenAt),
]);

// A separate scope leaves room for team ownership without making a null owner public.
export const roomTemplates = pgTable('room_templates', {
  id: text('id').primaryKey(),
  scope: text('scope').notNull(),
  ownerId: uuid('owner_id').references(() => owners.id),
  version: integer('version').notNull().default(1),
  archived: boolean('archived').notNull().default(false),
}, t => [check('room_template_scope', sql`(${t.scope} = 'site' AND ${t.ownerId} IS NULL) OR (${t.scope} = 'mine' AND ${t.ownerId} IS NOT NULL)`)]);

export const roomTemplateVersions = pgTable('room_template_versions', {
  templateId: text('template_id').notNull().references(() => roomTemplates.id),
  suggestedAuthorization: jsonb('suggested_authorization'),
  version: integer('version').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull(),
  rules: text('rules').notNull(),
  createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull(),
}, t => [primaryKey({columns: [t.templateId, t.version]})]);

// MCP credentials are never API keys. The referenced Access row owns the permissions.
export const mcpClients = pgTable('mcp_clients', {
  id: uuid('id').defaultRandom().primaryKey(), name: text('name').notNull(),
  redirects: text('redirects').array().notNull(), secretHash: text('secret_hash'),
  method: text('method').notNull(), resource: text('resource').notNull(),
  touched: timestamp('touched', {withTimezone:true}).defaultNow().notNull(),
});
export const mcpRequests = pgTable('mcp_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  clientId: uuid('client_id').notNull().references(() => mcpClients.id),
  redirect: text('redirect').notNull(), challenge: text('challenge').notNull(), state: text('state'),
  sessionHash: text('session_hash'), ownerId: uuid('owner_id').references(() => owners.id),
  choices: jsonb('choices'), codeHash: text('code_hash').unique(),
  expiresAt: timestamp('expires_at',{withTimezone:true}).notNull(),
});
export const mcpGrants = pgTable('mcp_grants', {
  id: uuid('id').primaryKey().references(() => accessTokens.id,{onDelete:'cascade'}),
  clientId: uuid('client_id').notNull().references(() => mcpClients.id),
  accessHash: text('access_hash').notNull().unique(), accessUntil: timestamp('access_until',{withTimezone:true}).notNull(),
  refreshHash: text('refresh_hash').notNull().unique(),
});
export const mcpSpent = pgTable('mcp_spent', {
  hash: text('hash').primaryKey(), grantId: uuid('grant_id').notNull().references(() => mcpGrants.id,{onDelete:'cascade'}),
  usedAt: timestamp('used_at',{withTimezone:true}).notNull(),
  retryHash: text('retry_hash'), salt: text('salt').notNull(),
}, t => [index('mcp_spent_grant').on(t.grantId)]);
