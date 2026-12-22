// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.2: the connector's last failure report of a run, as the server keeps and words it.
// The server stores only the code and its validated parameters, never text from the connector,
// and words the reason itself when it shows the report. Logs and run events carry the code only.
import { CONNECTOR_END_CODES, escapeMarkdown, failureLabel, failureReportView, parseFailureReport, type FailureReportInput, type FailureReportValue } from '@synauta/contracts';
import type { PoolClient } from 'pg';

type Row = Record<string, unknown>;
/** What the sentences need: a code and the reason Synauta worded for it (FailureReportValue). */
type Shown = {code: string; reason: string};

/** The report kept on a run row, worded for display, or null when there is none or it is not valid. */
export function storedFailureReport(row: Row): FailureReportValue | null {
  const report = parseFailureReport(row.failure_report);
  const at = row.failure_reported_at;
  if (!report || !at) return null;
  return failureReportView(report, (at instanceof Date ? at : new Date(String(at))).toISOString());
}

/**
 * Keeps a validated report as the run's latest: its code and parameters only. Callers hold the
 * run's row lock and have checked its lease against the current time.
 */
export async function keepFailureReport(client: PoolClient, runId: string, value: unknown): Promise<FailureReportInput | null> {
  const report = parseFailureReport(value);
  if (!report) return null;
  await client.query('UPDATE runs SET failure_report=$2,failure_reported_at=clock_timestamp() WHERE id=$1', [runId, JSON.stringify(report)]);
  return report;
}

/** One sentence for a room message, Markdown-escaped; with a fallback when nothing was reported. */
export function failureSentence(report: Shown | null, lang: 'en' | 'zh' = 'en'): string {
  if (!report) return lang === 'zh' ? '连接器在停止前没有报告原因。' : 'The connector did not report a reason before it stopped.';
  const label = escapeMarkdown(failureLabel(report.code)), reason = escapeMarkdown(report.reason), code = escapeMarkdown(report.code);
  return lang === 'zh' ? `连接器最后报告：${label}（${code}）：${reason}` : `Last report from the connector: ${label} (${code}): ${reason}`;
}

/**
 * The same sentence for briefings, which are shown both as plain text and as Markdown. The label,
 * code and reason are all worded by Synauta and contain no Markdown, so nothing is escaped.
 */
export function plainFailureSentence(report: Shown | null, lang: 'en' | 'zh' = 'en'): string {
  if (!report) return failureSentence(null, lang);
  const shown = parseFailureReport({code: report.code}) ? report : {code: 'other', reason: failureLabel('other')};
  const label = failureLabel(shown.code);
  return lang === 'zh' ? `连接器最后报告：${label}（${shown.code}）：${shown.reason}` : `Last report from the connector: ${label} (${shown.code}): ${shown.reason}`;
}

/**
 * The sentence for a run that ended with `code`: the report when there is one, the fallback when the
 * connector caused the end without one, else nothing (time limits and cancellations explain themselves).
 */
export function endSentence(code: string | null | undefined, report: Shown | null): string {
  if (report) return ' ' + failureSentence(report);
  return (CONNECTOR_END_CODES as readonly string[]).includes(code ?? '') ? ' ' + failureSentence(null) : '';
}
