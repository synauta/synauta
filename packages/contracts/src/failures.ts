// SPDX-License-Identifier: Apache-2.0
// v0.4.2: why a turn failed, as its connector last reported it. A report is a documented code and,
// for a few codes, a number or a name from a fixed pattern; it carries no text. Synauta words the
// reason from those values (failureReason), so no turn content, credentials or exception text can
// travel in a report. The server keeps the latest valid report of a run, so the room can say why a
// turn failed even after its connector exited or lost its lease. See docs/acp.md, "Failure reports".
import { z } from '@hono/zod-openapi';
import { EXIT_CODE_MAX, EXIT_CODE_MIN, FAILURE_CODES, FAILURE_ERRNOS, FAILURE_SIGNALS, failureReason, validFailureFacts } from './failure-codes.js';
export * from './failure-codes.js';

export const FailureCode = z.enum(FAILURE_CODES);

/** What a connector sends: a documented code and only the parameters that code allows. */
export const FailureReport = z.strictObject({
  code: FailureCode,
  exitCode: z.number().int().min(EXIT_CODE_MIN).max(EXIT_CODE_MAX).optional(),
  signal: z.enum(FAILURE_SIGNALS).optional(),
  errno: z.string().refine(value => FAILURE_ERRNOS.includes(value), 'Unknown error name').optional(),
}).refine(validFailureFacts, 'Parameter not allowed for this code').openapi('FailureReport');
export type FailureReportInput = z.infer<typeof FailureReport>;
/** A report as the server shows it: the code, the reason Synauta worded from it, and when it arrived. */
export const FailureReportView = z.strictObject({code: FailureCode, reason: z.string().max(200), reportedAt: z.iso.datetime()}).openapi('FailureReportView');
export type FailureReportValue = z.infer<typeof FailureReportView>;

/** Parses a report from untrusted input; null when it is not a valid report. */
export function parseFailureReport(value: unknown): FailureReportInput | null {
  const parsed = FailureReport.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** A stored report as shown: code, worded reason and time. */
export function failureReportView(report: FailureReportInput, reportedAt: string): FailureReportValue {
  return {code: report.code, reason: failureReason(report), reportedAt};
}
