// SPDX-License-Identifier: AGPL-3.0-only
// Whether an agent's program still waits for the owner's answer to a step. Some programs cancel their request when they
// stop waiting; others, such as Hermes, only go on. What they send next then shows it.
import type * as acp from '@agentclientprotocol/sdk';

export type WaitingStep = {
  toolCallId: string;
  /** When the program asked, in epoch milliseconds. */
  since: number;
  /** Aborts once the program no longer waits. */
  gone: AbortController;
  /** Settles when the request is closed everywhere. */
  done?: Promise<void>;
  /** Nobody answered, which is not a refusal. */
  unanswered?: boolean};

/** Text written before the request can arrive just after it, so text this soon does not show that the program went on. */
export const LATE_TEXT_MS = 2000;

/** `waitSeconds`: how long this program waits for permission, where setup could read it. */
export function wentOn(update: acp.SessionUpdate, step: WaitingStep, waitSeconds?: number | null, now = Date.now()): boolean {
  const waited = now - step.since;
  switch (update.sessionUpdate) {
    // The model writes or thinks again only once it has the step's outcome.
    case 'agent_message_chunk': case 'agent_thought_chunk': return waited > LATE_TEXT_MS;
    case 'tool_call': case 'tool_call_update':
      if (update.toolCallId === step.toolCallId && (update.status === 'completed' || update.status === 'failed')) return true;
      // Another tool can run beside the one that waits, unless the program's own wait is over.
      return Boolean(waitSeconds) && waited >= waitSeconds! * 1000;
    default: return false;
  }
}
