// SPDX-License-Identifier: Apache-2.0
import { z } from '@hono/zod-openapi';
export * from './rooms.js';
import { BrowserTool } from './rooms.js';
import { WorkReport } from './work.js';
import { TurnResult } from './dispatch.js';
import { ActivityUpdate } from './turns.js';
import { FailureReport } from './failures.js';

export const API_VERSION = 'v1' as const;
export const ROOMS_VERSION = '0.4.6' as const;
const id = z.uuid();
const seq = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const key = z.string().min(1).max(200);
export const RunStatus = z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted']);
export const Capabilities = z.strictObject({
  imageInput: z.boolean().default(false), fileInput: z.boolean().default(false), fileOutput: z.boolean().default(false),
  tools: z.boolean(), nativeSessions: z.boolean(), streaming: z.boolean(),
  cancellation: z.boolean(), usage: z.boolean(), readOnlyEnforced: z.boolean(),
  /** Sent only with the `browser-tools` feature: older servers reject unknown capability fields. Null: none found. */
  browser: BrowserTool.nullable().optional(),
  /** Program measurements only. Neither changes work capacity or authorizes a step. */
  permissionWaitSeconds: z.number().int().positive().nullable().optional(),
  parallelAdvice: z.boolean().optional(),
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
  WorkReport.extend({type:z.literal('work_status')}),
  z.strictObject({type: z.literal('delta'), text: z.string().max(65536)}),
  z.strictObject({type: z.literal('tool_activity'), tool: key, phase: z.enum(['started', 'finished'])}),
  z.strictObject({type: z.literal('usage'), usage: Usage}),
  z.strictObject({type: z.literal('final'), text: z.string().max(1048576)}),
  z.strictObject({type: z.literal('error'), error: RedactedError}), ReplyRequest,
  // v0.4: the structured result that ends a work item turn.
  z.strictObject({type: z.literal('turn_result'), result: TurnResult}),
  // v0.4.1, with `long-turns`: the agent's steps during the turn, and which owner guidance it received.
  ActivityUpdate.extend({type: z.literal('activity')}),
  z.strictObject({type: z.literal('guidance_delivered'), ids: z.array(id).min(1).max(16)}),
  // v0.4.3, with `failure-reports`: why the turn is failing, sent as soon as the connector knows. The latest valid one is kept.
  z.strictObject({type: z.literal('failure_report'), report: FailureReport}),
]);
export const RunInput = z.strictObject({
  runId: id, roomId: id, participantId: id, idempotencyKey: key,
  context: ContextRange, messages: z.array(z.strictObject({seq, author: key, body: z.string().max(1048576)})).max(1000),
  maxOutputTokens: z.number().int().positive().max(200000), repositoryBindingId: id.nullable()
});
export const StatusResponse = z.strictObject({apiVersion: z.literal(API_VERSION), version: z.literal(ROOMS_VERSION), milestone: z.literal('external-agents')}).openapi('Status');
export const HealthResponse = z.strictObject({status: z.enum(['ok', 'unavailable'])}).openapi('Health');
export const ErrorResponse = z.strictObject({error: z.string()}).openapi('Error');
