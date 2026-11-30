import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

// Authentication identity is a non-secret subject reference, never a bearer token.
export const owners = pgTable('owners', {
  id: uuid('id').defaultRandom().primaryKey(),
  displayName: text('display_name').notNull(),
  authIdentity: text('auth_identity').notNull().unique(),
  passkeys: jsonb('passkeys').default([]).notNull(),
  createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull()
}, table => [check('owners_passkeys_array', sql`jsonb_typeof(${table.passkeys}) = 'array' AND jsonb_array_length(${table.passkeys}) <= 16`), check('owners_display_name_length', sql`char_length(${table.displayName}) between 1 and 100`)]);

export const participantTemplates = pgTable('participant_templates', {
  id: uuid('id').defaultRandom().primaryKey(), ownerId: uuid('owner_id').notNull().references(() => owners.id),
  imageInput: boolean('image_input').default(false).notNull(), fileInput: boolean('file_input').default(false).notNull(),
  name: text('name').notNull(), kind: text('kind').default('model').notNull(), adapter: text('adapter').default('openai-compatible').notNull(),
  providerRef: text('provider_ref').notNull(), model: text('model').notNull(), enabled: boolean('enabled').default(true).notNull(), estimatedRunCostUsd: numeric('estimated_run_cost_usd', {precision: 18, scale: 8})
}, t => [check('model_only_templates', sql`${t.kind} = 'model' AND ${t.adapter} = 'openai-compatible'`)]);
export const rooms = pgTable('rooms', {
  id: uuid('id').defaultRandom().primaryKey(), ownerId: uuid('owner_id').notNull().references(() => owners.id), title: text('title').notNull(),
  status: text('status').default('active').notNull(), paused: boolean('paused').default(false).notNull(), mode: text('mode').default('human_only').notNull(), limits: jsonb('limits').notNull(),
  nextSeq: integer('next_seq').default(0).notNull(), nextRunSeq: integer('next_run_seq').default(0).notNull(),
  summary: jsonb('summary'), summaryUptoSeq: integer('summary_upto_seq'), createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull()
}, t => [check('rooms_status', sql`${t.status} IN ('active','archived')`), check('rooms_mode', sql`${t.mode} IN ('human_only','collaborative')`)]);
export const roomParticipants = pgTable('room_participants', {
  id: uuid('id').defaultRandom().primaryKey(), roomId: uuid('room_id').notNull().references(() => rooms.id),
  templateId: uuid('template_id').notNull().references(() => participantTemplates.id), handle: text('handle').notNull(), displayName: text('display_name').notNull(),
  position: integer('position').notNull(), enabled: boolean('enabled').default(true).notNull()
}, t => [uniqueIndex('room_handle_unique').on(t.roomId, t.handle), check('participant_handle', sql`${t.handle} ~ '^[a-z][a-z0-9_-]{0,31}$' AND ${t.handle} <> 'all'`)]);
export const messages = pgTable('messages', {
  id: uuid('id').defaultRandom().primaryKey(), roomId: uuid('room_id').notNull().references(() => rooms.id), seq: integer('seq').notNull(),
  authorKind: text('author_kind').notNull(), author: text('author').notNull(), body: text('body').notNull(),
  replyTo: uuid('reply_to'), runId: uuid('run_id'), late: boolean('late').default(false).notNull(),
  requestKey: text('request_key'), requestHash: text('request_hash'), createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull()
}, t => [uniqueIndex('messages_room_seq').on(t.roomId, t.seq), uniqueIndex('messages_request_key').on(t.roomId, t.requestKey), check('messages_author_kind', sql`${t.authorKind} IN ('human','participant','system')`)]);
export const runs = pgTable('runs', {
  id: uuid('id').defaultRandom().primaryKey(), roomId: uuid('room_id').notNull().references(() => rooms.id), participantId: uuid('participant_id').notNull().references(() => roomParticipants.id),
  triggerMessageId: uuid('trigger_message_id').notNull().references(() => messages.id), chainId: uuid('chain_id').notNull(), parentRunId: uuid('parent_run_id'),
  idempotencyKey: text('idempotency_key').notNull().unique(), queueSeq: integer('queue_seq').notNull(), status: text('status').default('queued').notNull(),
  contextFromSeq: integer('context_from_seq'), contextUptoSeq: integer('context_upto_seq'), contextSnapshot: jsonb('context_snapshot'),
  leaseExpiresAt: timestamp('lease_expires_at', {withTimezone: true}), fencingToken: integer('fencing_token').default(0).notNull(),
  usage: jsonb('usage'), metering: text('metering').default('unmetered').notNull(), errorCode: text('error_code'), resultMessageId: uuid('result_message_id'),
  chainState: jsonb('chain_state'), cancelRequested: boolean('cancel_requested').default(false).notNull(), reservedCostUsd: numeric('reserved_cost_usd', {precision: 18, scale: 8}),
  createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull(), startedAt: timestamp('started_at', {withTimezone: true}), finishedAt: timestamp('finished_at', {withTimezone: true})
}, t => [uniqueIndex('runs_room_order').on(t.roomId, t.queueSeq), uniqueIndex('one_running_run_per_room').on(t.roomId).where(sql`${t.status} = 'running'`), index('runs_dispatch').on(t.status, t.roomId, t.queueSeq),
  check('runs_status', sql`${t.status} IN ('queued','running','succeeded','failed','cancelled','interrupted')`)]);
export const runEvents = pgTable('run_events', {
  id: uuid('id').defaultRandom().primaryKey(), runId: uuid('run_id').notNull().references(() => runs.id), type: text('type').notNull(), payload: jsonb('payload').notNull(),
  createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull()
});

export const attachments = pgTable('attachments', {
  id: uuid('id').defaultRandom().primaryKey(), ownerId: uuid('owner_id').notNull().references(() => owners.id),
  roomId: uuid('room_id').notNull().references(() => rooms.id), messageId: uuid('message_id').references(() => messages.id),
  direction: text('direction').default('in').notNull(), filename: text('filename').notNull(), mediaType: text('media_type').notNull(),
  size: integer('size').notNull(), sha256: text('sha256'), storageKey: uuid('storage_key').notNull().unique(),
  state: text('state').default('uploading').notNull(), createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull()
}, t => [index('attachments_message').on(t.messageId), index('attachments_owner').on(t.ownerId),
  check('attachment_size', sql`${t.size} >= 0 AND ${t.size} <= 20971520`),
  check('attachment_direction', sql`${t.direction} IN ('in','out')`),
  check('attachment_state', sql`${t.state} IN ('uploading','ready') AND (${t.state} <> 'ready' OR (${t.sha256} IS NOT NULL AND ${t.sha256} ~ '^[a-f0-9]{64}$'))`),
  check('attachment_link_ready', sql`${t.messageId} IS NULL OR ${t.state} = 'ready'`),
  check('attachment_filename', sql`char_length(${t.filename}) BETWEEN 1 AND 255`)]);
