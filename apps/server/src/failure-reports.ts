// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.2: the connector's last failure report of a run, as the server keeps and words it.
// Reports are sanitized when they arrive and again when read; reasons are escaped wherever they
// enter Markdown (room messages, briefings). Logs carry the code only, never the reason.
import { CONNECTOR_END_CODES, FailureCode, FailureReportView, escapeMarkdown, failureLabel, sanitizeFailureReport, type FailureReportValue } from '@synauta/contracts';
import type { PoolClient } from 'pg';

type Row = Record<string, unknown>;

/** The report kept on a run row, or null when there is none or it is not valid. */
export function storedFailureReport(row: Row): FailureReportValue | null {
  const value = row.failure_report as {code?: unknown; reason?: unknown} | null | undefined;
  const at = row.failure_reported_at;
  if (!value || typeof value.code !== 'string' || typeof value.reason !== 'string' || !at) return null;
  const clean = sanitizeFailureReport({code: value.code, reason: value.reason});
  if (!clean) return null;
  const parsed = FailureReportView.safeParse({...clean, reportedAt: (at instanceof Date ? at : new Date(String(at))).toISOString()});
  return parsed.success ? parsed.data : null;
}

/** Keeps a report as the run's latest. Callers hold the run's row lock and have checked its lease. */
export async function keepFailureReport(client: PoolClient, runId: string, report: {code: string; reason: string}): Promise<boolean> {
  const clean = sanitizeFailureReport(report);
  if (!clean) return false;
  await client.query('UPDATE runs SET failure_report=$2,failure_reported_at=clock_timestamp() WHERE id=$1', [runId, JSON.stringify(clean)]);
  return true;
}

/** One sentence for a room message or briefing, Markdown-safe; with a fallback when nothing was reported. */
export function failureSentence(report: {code: string; reason: string} | null, lang: 'en' | 'zh' = 'en'): string {
  if (!report) return lang === 'zh' ? '连接器在停止前没有报告原因。' : 'The connector did not report a reason before it stopped.';
  const label = escapeMarkdown(failureLabel(report.code)), reason = escapeMarkdown(report.reason), code = escapeMarkdown(report.code);
  return lang === 'zh' ? `连接器最后报告：${label}（${code}）：${reason}` : `Last report from the connector: ${label} (${code}): ${reason}`;
}

/**
 * The same sentence for text shown both as plain text and as Markdown (briefings): Markdown
 * characters are removed rather than escaped, so it reads the same either way.
 */
export function plainFailureSentence(report: {code: string; reason: string} | null, lang: 'en' | 'zh' = 'en'): string {
  if (!report) return failureSentence(null, lang);
  const plain = (v: string) => v.replace(/[\\`*{}[\]()#|~<>!&]/g, ' ').replace(/(^|\s)[_+\-.:]+|[_]+(?=\s|$)/g, '$1').replace(/\s+/g, ' ').trim();
  const code = FailureCode.safeParse(report.code).success ? report.code : 'other';
  const label = failureLabel(code), reason = plain(report.reason) || label;
  return lang === 'zh' ? `连接器最后报告：${label}（${code}）：${reason}` : `Last report from the connector: ${label} (${code}): ${reason}`;
}

/**
 * The sentence for a run that ended with `code`: the report when there is one, the fallback when the
 * connector caused the end without one, else nothing (time limits and cancellations explain themselves).
 */
export function endSentence(code: string | null | undefined, report: {code: string; reason: string} | null): string {
  if (report) return ' ' + failureSentence(report);
  return (CONNECTOR_END_CODES as readonly string[]).includes(code ?? '') ? ' ' + failureSentence(null) : '';
}
