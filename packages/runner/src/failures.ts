// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.2: what the connector tells the server about a failed turn: a documented code and, for a few
// codes, an exit code, a signal name or an error code such as ENOENT. No text is sent: Synauta words
// the reason from these values. Error messages, agent output and stderr are only matched here to
// pick the code; they are neither sent nor logged.
import { failureReason, parseFailureReport, type FailureReportInput } from '@synauta/contracts';

/** An error that already knows its failure report, for executors that can tell what went wrong. */
export class ReportedFailure extends Error {
  constructor(readonly report: FailureReportInput, options?: {cause?: unknown}) { super(failureReason(report), options); this.name = 'ReportedFailure'; }
}

/** The report of an agent process that exited during a turn: its exit code or signal, nothing else. */
export function agentExited(exitCode: number | null, signal: string | null): FailureReportInput {
  return parseFailureReport({code: 'agent_exited', ...(signal ? {signal} : typeof exitCode === 'number' ? {exitCode} : {})}) ?? {code: 'agent_exited'};
}

const ERRNO = /^E[A-Z0-9]{2,15}$/;
type Link = {message: string; code: string; syscall: string; report?: FailureReportInput};
type FailureCodeValue = FailureReportInput['code'];

function chain(error: unknown): Link[] {
  const links: Link[] = [];
  for (let current = error, depth = 0; current && depth < 6; depth++) {
    const value = current as {message?: unknown; code?: unknown; syscall?: unknown; cause?: unknown};
    links.push({
      message: typeof value.message === 'string' ? value.message : String(current),
      code: typeof value.code === 'string' || typeof value.code === 'number' ? String(value.code) : '',
      syscall: typeof value.syscall === 'string' ? value.syscall : '',
      ...(current instanceof ReportedFailure ? {report: current.report} : {}),
    });
    current = value.cause;
  }
  return links;
}

/**
 * The failure report for a turn that ended with `error`, or null when the server already knows why
 * (cancelled by the owner or the server, out of time). Messages are only matched, never sent.
 */
export function classifyFailure(error: unknown, abortReason?: string): FailureReportInput | null {
  if (abortReason === 'runner_stopped') return {code: 'connector_stopping'};
  if (abortReason === 'connection_lost') return {code: 'server_unreachable'};
  if (abortReason) return null;
  const links = chain(error);
  const reported = links.find(link => link.report)?.report;
  if (reported) return parseFailureReport(reported) ?? {code: reported.code};
  const text = links.map(link => link.message).join('\n');
  const codes = links.map(link => link.code).filter(code => ERRNO.test(code));
  const template = (code: FailureCodeValue, errno?: string): FailureReportInput => parseFailureReport({code, ...(errno ? {errno} : {})}) ?? {code};
  const exhausted = codes.find(code => ['ENOMEM', 'ENOSPC', 'EDQUOT'].includes(code));
  if (exhausted || /out of memory|heap out of memory|no space left/i.test(text)) return template('resource_exhausted', exhausted);
  if (links.some(link => link.syscall.startsWith('spawn')) || /process failed to start/i.test(text)) return template('agent_start_failed', codes[0]);
  if (/\b(not (signed|logged) in|login required|please (log|sign) ?in|unauthori[sz]ed|authentication (failed|required)|invalid api key|401\b)/i.test(text)) return template('agent_auth_required');
  if (/\b(rate.?limit|too many requests|usage limit|quota|429\b)/i.test(text)) return template('agent_rate_limited');
  if (/\b(overloaded|service unavailable|model not found|model .*unavailable|503\b|529\b)/i.test(text)) return template('agent_unavailable');
  if (/repository (binding|mapping)|not a git repository/i.test(text)) return template('repository_unavailable');
  if (/unsupported acp protocol|json-?rpc|parse error|invalid params|initialization failed/i.test(text)) return template('agent_protocol_error');
  return template('adapter_failed');
}
