// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.2: what a run's connector last reported about a failure, as plain text for the room.
// Always rendered as text, never through Markdown; the server has sanitized the reason already.
import { CONNECTOR_END_CODES, failureLabel, sanitizeFailureReason } from '@synauta/contracts/failure-codes';

type Report = {code: string; reason: string} | null | undefined;

const CONNECTOR_ENDS: readonly string[] = CONNECTOR_END_CODES;

/**
 * The connector's report for a run that did not succeed, or a fallback when it ended because of its
 * connector without one. Null for runs where a report does not apply.
 */
export function failureReportText(run: {status: string; errorCode?: string | null; failureReport?: Report}): string | null {
  if (run.status === 'succeeded' || run.status === 'queued') return null;
  const report = run.failureReport;
  if (report) return `${failureLabel(report.code)}: ${sanitizeFailureReason(report.reason) ?? failureLabel(report.code)}`;
  if (run.status === 'running' || !CONNECTOR_ENDS.includes(run.errorCode ?? '')) return null;
  return 'The connector did not report a reason before it stopped.';
}
