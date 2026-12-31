// SPDX-License-Identifier: AGPL-3.0-only
// Grok Build leaves plan mode through its own request instead of ACP's session/request_permission.
// Unanswered, it ends the whole turn as cancelled. Here it becomes an ordinary approval of a step.
import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk';
import { z } from 'zod';
import { APPROVAL_DETAIL_LIMIT } from './permissions.js';

/** ACP puts an underscore before extension methods; both spellings are accepted. */
export const GROK_PLAN_METHODS = ['_x.ai/exit_plan_mode', 'x.ai/exit_plan_mode'] as const;

const plan = z.object({sessionId: z.string(), toolCallId: z.string(), planContent: z.string().nullish()});
/** The request's parameters, also when they are wrapped once more with the method name. */
export const planRequest = z.union([plan, z.object({params: plan}).transform(value => value.params)]);

/** The owner sees the serialized input, where a quote or a line break takes two characters. */
const fits = (plan: string) => APPROVAL_DETAIL_LIMIT - JSON.stringify({plan}).length;
/** The whole plan if the approval view can show it; otherwise its start and a note that it goes on. */
function shownPlan(text: string) {
  if (fits(text) >= 0) return text;
  for (let kept = Math.min(text.length, APPROVAL_DETAIL_LIMIT);;) {
    const shown = `${text.slice(0, kept)}… [${text.length - kept} more characters are not shown. Choose "Keep planning" to get a shorter plan.]`;
    const room = fits(shown);
    if (room >= 0) return shown;
    // One character takes at most six when serialized, so this does not cut more than it has to.
    kept -= Math.ceil(-room / 6);
  }
}
export function planPermission({sessionId, toolCallId, planContent}: z.infer<typeof plan>): RequestPermissionRequest {
  const shown = shownPlan(planContent?.trim() || 'The agent wrote no plan.');
  return {sessionId, toolCall: {toolCallId, title: 'Approve the plan and start the work', rawInput: {plan: shown}},
    options: [{optionId: 'approve', name: 'Approve the plan', kind: 'allow_once'}, {optionId: 'revise', name: 'Keep planning', kind: 'reject_once'}]};
}

/** Only an explicit approval lets Grok leave plan mode. */
export function planAnswer({outcome}: RequestPermissionResponse): {outcome: 'approved'} | {outcome: 'cancelled'; feedback: string} {
  return outcome.outcome === 'selected' && outcome.optionId === 'approve' ? {outcome: 'approved'}
    : {outcome: 'cancelled', feedback: 'The plan was not approved, so do not start the work. Revise the plan if you know what to change. Otherwise end your reply with the plan and what you need from the owner; in a work turn, submit it as a "question" result.'};
}

/** How often one turn goes on after a declined step, so that an agent that keeps asking cannot run on. */
export const MAX_DECLINES = 5;
export function declinedPrompt(title: string, unanswered = false) {
  if (unanswered) return `Nobody answered the permission request for this step in time, so it did not run: ${JSON.stringify(title)}. This was not a refusal. Continue the rest of the work without it. If you cannot, end a work turn with a "blocked" result that names the step: the owner can then have you ask again.`;
  return `This step was not approved and did not run: ${JSON.stringify(title)}. Do not try it again or reach the same effect another way. Continue the rest of the work without it. If you cannot, say what you need from the owner; in a work turn, submit it as a "question" or "blocked" result.`;
}
