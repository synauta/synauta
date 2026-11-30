import { z } from '@hono/zod-openapi';

export const EntityId = z.uuid();
export const Handle = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/).refine(value => value !== 'all', 'Reserved handle');
export const RequestKey = z.string().regex(/^[a-zA-Z0-9:_-]{1,128}$/);
export const ModelCreate = z.strictObject({name: z.string().trim().min(1).max(100), providerRef: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/), model: z.string().min(1).max(200)});
export const ModelView = ModelCreate.extend({id: EntityId, enabled: z.boolean()}).openapi('Model');
export const RoomLimits = z.strictObject({
  maxRunSeconds: z.number().int().min(1).max(600).default(600),
  maxInputTokens: z.number().int().min(4096).max(200000).default(200000),
  maxOutputTokens: z.number().int().min(1).max(16000).default(16000)
});
export const RoomCreate = z.strictObject({title: z.string().trim().min(1).max(200), limits: RoomLimits.optional()});
export const RoomView = z.strictObject({id: EntityId, title: z.string(), status: z.enum(['active', 'archived']), mode: z.literal('human_only'), limits: RoomLimits, createdAt: z.iso.datetime()}).openapi('Room');
export const ParticipantAdd = z.strictObject({modelId: EntityId, handle: Handle, displayName: z.string().trim().min(1).max(100), position: z.number().int().min(0).max(1000).default(0)});
export const ParticipantView = ParticipantAdd.extend({id: EntityId, roomId: EntityId, enabled: z.boolean()}).openapi('RoomParticipant');
export const MessagePost = z.strictObject({body: z.string().trim().min(1).max(16000)});
export const MessageView = z.strictObject({id: EntityId, roomId: EntityId, seq: z.number().int().positive(), authorKind: z.enum(['human', 'participant', 'system']), author: z.string(), body: z.string(), replyTo: EntityId.nullable(), runId: EntityId.nullable(), late: z.boolean(), createdAt: z.iso.datetime()}).openapi('Message');
export const ModelRunStatus = z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted']);
export const ModelUsage = z.strictObject({inputTokens: z.number().int().nonnegative().nullable(), outputTokens: z.number().int().nonnegative().nullable(), costUsd: z.number().nonnegative().nullable()});
export const RunView = z.strictObject({
  id: EntityId, roomId: EntityId, participantId: EntityId, triggerMessageId: EntityId, chainId: EntityId, parentRunId: EntityId.nullable(),
  status: ModelRunStatus, contextFromSeq: z.number().int().nullable(), contextUptoSeq: z.number().int().nullable(),
  usage: ModelUsage.nullable(), metering: z.enum(['metered', 'unmetered']), errorCode: z.string().nullable(),
  resultMessageId: EntityId.nullable(), createdAt: z.iso.datetime()
}).openapi('Run');
export const MessageAccepted = z.strictObject({message: MessageView, runs: z.array(RunView), replayed: z.boolean()}).openapi('MessageAccepted');
export const HistoryView = z.strictObject({messages: z.array(MessageView), nextAfterSeq: z.number().int().nonnegative(), hasMore: z.boolean()}).openapi('History');
export const HistoryQuery = z.object({after: z.coerce.number().int().min(0).max(2147483647).default(0), limit: z.coerce.number().int().min(1).max(200).default(100)});
export const IdParam = z.object({id: EntityId});
export const RequestHeaders = z.object({'idempotency-key': RequestKey});
export type Model = z.infer<typeof ModelView>;
export type Room = z.infer<typeof RoomView>;
export type RoomParticipant = z.infer<typeof ParticipantView>;
export type Message = z.infer<typeof MessageView>;
export type Run = z.infer<typeof RunView>;
export type Limits = z.infer<typeof RoomLimits>;
