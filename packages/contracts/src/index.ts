import { z } from '@hono/zod-openapi';
export * from './rooms.js';

export const API_VERSION = 'v1' as const;
export const ROOMS_VERSION = '0.0.3' as const;
const id = z.uuid();
const seq = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const key = z.string().min(1).max(200);
export const RunStatus = z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted']);
export const Capabilities = z.strictObject({
  imageInput: z.boolean().default(false), fileInput: z.boolean().default(false), fileOutput: z.boolean().default(false),
  tools: z.boolean(), nativeSessions: z.boolean(), streaming: z.boolean(),
  cancellation: z.boolean(), usage: z.boolean(), readOnlyEnforced: z.boolean()
}).openapi('Capabilities');
export const Participant = z.strictObject({
  kind: z.enum(['model', 'agent']), adapter: key, capabilities: Capabilities
}).refine(p => p.kind !== 'model' || (!p.capabilities.tools && !p.capabilities.readOnlyEnforced), {
  message: 'Model participants cannot declare repository tools'
});
export const ContextRange = z.strictObject({fromSeq: seq, uptoSeq: seq})
  .refine(r => r.fromSeq <= r.uptoSeq, {message: 'Invalid context range'});
export const NativeSessionRef = z.strictObject({id: key});
export const Usage = z.strictObject({
  inputTokens: seq.optional(), outputTokens: seq.optional(), costUsd: z.number().finite().nonnegative().optional()
});
export const RedactedError = z.strictObject({code: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/), message: z.string().max(500)});
export const Lease = z.strictObject({runId: id, fencingToken: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), expiresAt: z.iso.datetime()});
export const ReplyRequest = z.strictObject({
  type: z.literal('request_reply'), target: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/).refine(t => t !== 'all'), reason: z.string().min(1).max(2000)
});
export const RunEvent = z.discriminatedUnion('type', [
  z.strictObject({type: z.literal('delta'), text: z.string().max(65536)}),
  z.strictObject({type: z.literal('tool_activity'), tool: key, phase: z.enum(['started', 'finished'])}),
  z.strictObject({type: z.literal('usage'), usage: Usage}),
  z.strictObject({type: z.literal('final'), text: z.string().max(1048576)}),
  z.strictObject({type: z.literal('error'), error: RedactedError}), ReplyRequest
]);
const fences = {runId: id, fencingToken: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)};
export const EventPost = z.strictObject({...fences, sequence: seq, event: RunEvent});
export const CompletePost = z.discriminatedUnion('status', [
  z.strictObject({...fences, status: z.literal('succeeded'), text: z.string().max(1048576), nativeSession: NativeSessionRef.nullable(), usage: Usage.nullable()}),
  z.strictObject({...fences, status: z.literal('failed'), error: RedactedError}),
  z.strictObject({...fences, status: z.literal('cancelled')})
]);
export const RunnerRegister = z.strictObject({name: z.string().min(1).max(100), adapters: z.array(Participant).min(1).max(32)});
export const Heartbeat = z.strictObject({runnerId: id, leases: z.array(z.strictObject(fences)).max(100)});
export const RunnerControl = z.strictObject({cancellations: z.array(id).max(100), leases: z.array(Lease).max(100)});
export const Claim = z.strictObject({runnerId: id, waitSeconds: z.number().int().min(0).max(30)});
export const RunInput = z.strictObject({
  runId: id, roomId: id, participantId: id, idempotencyKey: key,
  context: ContextRange, messages: z.array(z.strictObject({seq, author: key, body: z.string().max(1048576)})).max(1000),
  maxOutputTokens: z.number().int().positive().max(200000), repositoryBindingId: id.nullable()
});
export interface StartOptions { roomId: string; participantId: string }
export interface ParticipantAdapter {
  readonly kind: string;
  capabilities(): z.infer<typeof Capabilities>;
  start(options: StartOptions): Promise<z.infer<typeof NativeSessionRef> | null>;
  resume(ref: z.infer<typeof NativeSessionRef>): Promise<boolean>;
  run(input: z.infer<typeof RunInput>, signal: AbortSignal): AsyncIterable<z.infer<typeof RunEvent>>;
}
export const StatusResponse = z.strictObject({apiVersion: z.literal(API_VERSION), version: z.literal(ROOMS_VERSION), milestone: z.literal('web-rooms')}).openapi('Status');
export const HealthResponse = z.strictObject({status: z.enum(['ok', 'unavailable'])}).openapi('Health');
export const ErrorResponse = z.strictObject({error: z.string()}).openapi('Error');
