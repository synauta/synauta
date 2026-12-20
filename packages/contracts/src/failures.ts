// SPDX-License-Identifier: Apache-2.0
// v0.4.2: why a turn failed, as its connector last reported it. A report is a stable code and a short
// reason that says what went wrong, never what the agent was working on: no turn content, no
// credentials, no raw exception text. Connectors build the reason from a template per code; the
// server sanitizes it again and keeps the latest valid report of a run, so the room can say why a
// turn failed even after its connector exited or lost its lease. See docs/acp.md, "Failure reports".
import { z } from '@hono/zod-openapi';

import { FAILURE_CODES, FAILURE_REASON_MAX, UNSAFE_FAILURE_TEXT, sanitizeFailureReason } from './failure-codes.js';
export * from './failure-codes.js';

export const FailureCode = z.enum(FAILURE_CODES);

/** What a connector sends: a documented code and one short line. */
export const FailureReport = z.strictObject({
  code: FailureCode,
  reason: z.string().min(1).max(FAILURE_REASON_MAX).refine(v => !UNSAFE_FAILURE_TEXT.test(v), 'Use one line of plain text').refine(v => v.trim().length > 0, 'Reason required'),
}).openapi('FailureReport');
export type FailureReportInput = z.infer<typeof FailureReport>;
/** A report as the server keeps and shows it. */
export const FailureReportView = FailureReport.extend({reportedAt: z.iso.datetime()}).openapi('FailureReportView');
export type FailureReportValue = z.infer<typeof FailureReportView>;

/** Sanitizes a report; null when its code is unknown or its reason is empty after sanitizing. */
export function sanitizeFailureReport(value: {code: string; reason: string}): FailureReportInput | null {
  const code = FailureCode.safeParse(value.code);
  const reason = sanitizeFailureReason(value.reason);
  return code.success && reason ? {code: code.data, reason} : null;
}

