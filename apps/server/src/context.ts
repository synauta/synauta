// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import type { Limits, Message } from '@synauta/contracts';
import { DomainError } from './errors.js';

export interface ContextSummary {
  version: 1; fromSeq: number; uptoSeq: number; omittedMessages: number;
  excerpts: {id: string; seq: number; author: string; excerpt: string}[];
}
export interface PreparedContext {
  contitext?: {project: string; handoff: string | null; recording?: boolean};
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
/** Context fields every turn must carry in full, whatever history fits. */
export type FixedContext = Pick<PreparedContext, 'participants' | 'contitext' | 'rules'>;
export function buildContext(title: string, uptoSeq: number, recent: Message[], trigger: Message, limits: Limits, fixed: FixedContext = {}): PreparedContext {
  // A conservative byte budget leaves room for provider chat framing. It is not a tokenizer.
  const budget = Math.min(64000, limits.maxInputTokens - 2048);
  const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  const toMessage = ({id, seq, author, body, late, attachments}: Message) => ({id, seq, author, body, late, attachments: attachments ?? []});
  const byId = new Map(recent.map(message => [message.id, message]));
  byId.set(trigger.id, trigger);
  const ordered = [...byId.values()].sort((a, b) => a.seq - b.seq);
  const kept = [toMessage(trigger)];
  if (size(kept) > budget / 2) throw new DomainError('trigger_exceeds_context_budget');
  // Room rules, participants and the Contitext reference are reserved before any history is chosen.
  const reserved = Object.values(fixed).some(value => value !== undefined) ? size(fixed) : 0;
  if (fixed.rules && size(kept) + reserved > budget) throw new DomainError('room_rules_exceed_context_budget');
  let used = size(kept);
  const excluded: Message[] = [];
  for (const message of [...ordered].reverse()) {
    if (message.id === trigger.id) continue;
    const bytes = size(toMessage(message));
    if (used + bytes <= budget * 0.7 - reserved) { kept.push(toMessage(message)); used += bytes; }
    else excluded.push(message);
  }
  kept.sort((a, b) => a.seq - b.seq);
  const summarize = (): ContextSummary | null => {
    const omitted = Math.max(0, uptoSeq - kept.length);
    // Excerpts are a derived index, not a claim to summarize unseen or unresolved discussion.
    return omitted > 0 ? {version: 1, fromSeq: 1, uptoSeq, omittedMessages: omitted,
      excerpts: excluded.slice(0, 12).map(({id, seq, author, body}) => ({id, seq, author, excerpt: body.slice(0, 96)}))} : null;
  };
  let summary = summarize();
  const result = (): PreparedContext => ({...fixed, fromSeq: summary ? 1 : kept[0]!.seq, uptoSeq, triggerMessageId: trigger.id, roomTitle: title, messages: kept, summary});
  while (size(result()) > budget && summary?.excerpts.length) summary.excerpts.pop();
  // Still too large: drop the oldest history, never the trigger or the reserved fields.
  while (size(result()) > budget && kept.length > 1) {
    const oldest = kept.findIndex(message => message.id !== trigger.id);
    kept.splice(oldest, 1); summary = summarize(); if (summary) summary.excerpts = [];
  }
  if (size(result()) > budget) throw new DomainError('context_budget_exceeded');
  return result();
}
