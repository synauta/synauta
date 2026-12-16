// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import type { Limits, Message } from '@synauta/contracts';
import { DomainError } from './errors.js';

export interface ContextSummary {
  version: 1; fromSeq: number; uptoSeq: number; omittedMessages: number;
  excerpts: {id: string; seq: number; author: string; excerpt: string}[];
}
export interface PreparedContext {
  contitext?: {project: string; handoff: string | null};
  /** The room owner's rules, for connectors with the room-rules feature. */
  rules?: string;
  participants?: string[]; fromSeq: number; uptoSeq: number; triggerMessageId: string; roomTitle: string;
  messages: Pick<Message, 'id' | 'seq' | 'author' | 'body' | 'late' | 'attachments'>[]; summary: ContextSummary | null;
}
/**
 * An explicit owner retry asks the same triggering message again. Room notices that an earlier
 * attempt was cancelled or failed stay in the transcript; without a note an agent reads them as
 * applying to the retry too. Mark only system notices written by the retried attempts, after
 * the trigger, so they read as history. Cancelling the retry itself is delivered separately.
 * The short prefix survives when the notice is only an excerpt in a compacted summary. Only the
 * earlier attempt's stop no longer applies; what a notice says about that attempt's outcome
 * (for example an unknown external result) still holds.
 */
export const RETRY_PREFIX = '[Earlier attempt; owner retried] ';
export const RETRY_NOTE = 'Retry note: this notice is about an earlier attempt at the triggering message. The owner has since retried that message explicitly and this turn is the retry, so that attempt being cancelled or failing does not stop this turn. What the notice says about the earlier attempt and its outcome still holds.';
export function markRetriedAttemptNotices(messages: Message[], retriedRunIds: ReadonlySet<string>, triggerSeq: number): Message[] {
  if (!retriedRunIds.size) return messages;
  return messages.map(message => message.authorKind === 'system' && message.seq > triggerSeq && message.runId && retriedRunIds.has(message.runId)
    ? {...message, body: `${RETRY_PREFIX}${message.body}\n\n(${RETRY_NOTE})`} : message);
}
export function buildContext(title: string, uptoSeq: number, recent: Message[], trigger: Message, limits: Limits): PreparedContext {
  // A conservative byte budget leaves room for provider chat framing. It is not a tokenizer.
  const budget = Math.min(64000, limits.maxInputTokens - 2048);
  const toMessage = ({id, seq, author, body, late, attachments}: Message) => ({id, seq, author, body, late, attachments: attachments ?? []});
  const byId = new Map(recent.map(message => [message.id, message]));
  byId.set(trigger.id, trigger);
  const ordered = [...byId.values()].sort((a, b) => a.seq - b.seq);
  const kept = [toMessage(trigger)];
  if (Buffer.byteLength(JSON.stringify(kept)) > budget / 2) throw new DomainError('trigger_exceeds_context_budget');
  let used = Buffer.byteLength(JSON.stringify(kept));
  const excluded: Message[] = [];
  for (const message of [...ordered].reverse()) {
    if (message.id === trigger.id) continue;
    const size = Buffer.byteLength(JSON.stringify(toMessage(message)));
    if (used + size <= budget * 0.7) { kept.push(toMessage(message)); used += size; }
    else excluded.push(message);
  }
  kept.sort((a, b) => a.seq - b.seq);
  const omitted = Math.max(0, uptoSeq - kept.length);
  const summary: ContextSummary | null = omitted > 0 ? {
    version: 1, fromSeq: 1, uptoSeq, omittedMessages: omitted,
    // Excerpts are a derived index, not a claim to summarize unseen or unresolved discussion.
    excerpts: excluded.slice(0, 12).map(({id, seq, author, body}) => ({id, seq, author, excerpt: body.slice(0, 96)}))
  } : null;
  const result: PreparedContext = {fromSeq: summary ? 1 : kept[0]!.seq, uptoSeq, triggerMessageId: trigger.id, roomTitle: title, messages: kept, summary};
  while (Buffer.byteLength(JSON.stringify(result)) > budget && summary?.excerpts.length) summary.excerpts.pop();
  if (Buffer.byteLength(JSON.stringify(result)) > budget) throw new DomainError('context_budget_exceeded');
  return result;
}
