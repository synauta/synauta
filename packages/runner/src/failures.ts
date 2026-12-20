// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.2: what the connector tells the server about a failed turn. The report is a documented code
// and a reason built from a fixed template: error messages, agent output and stderr stay in the
// local log and are never sent. Only error codes such as ENOENT, exit codes and signal names are
// filled into the templates.
import { sanitizeFailureReason, type FailureCodeValue, type FailureReportInput } from '@synauta/contracts';

/** An error that already knows its failure report, for executors that can tell what went wrong. */
export class ReportedFailure extends Error {
  constructor(readonly report: FailureReportInput, options?: {cause?: unknown}) { super(report.reason, options); this.name = 'ReportedFailure'; }
}

/** The report of an agent process that exited during a turn. */
export function agentExited(exitCode: number | null, signal: string | null): FailureReportInput {
  const how = signal && /^SIG[A-Z0-9]{1,10}$/.test(signal) ? `was ended by ${signal}` : typeof exitCode === 'number' && Number.isInteger(exitCode) ? `exited with code ${exitCode}` : 'exited';
  return {code: 'agent_exited', reason: `Agent process ${how} during the turn`};
}

const TEMPLATES: Record<FailureCodeValue, string> = {
  agent_exited: 'Agent process exited during the turn',
  agent_start_failed: 'Agent command could not be started',
  agent_auth_required: 'Agent reports that it needs a sign-in on its computer',
  agent_rate_limited: 'Agent provider reported a rate or usage limit',
  agent_unavailable: 'Agent or its model is unavailable',
  agent_protocol_error: 'Agent sent a message the connector could not use',
  adapter_failed: 'Agent turn failed in the connector adapter',
  repository_unavailable: 'Repository for this room is not available on the agent computer',
  connector_stopping: 'Connector was stopped on the agent computer',
  connector_upgrading: 'Connector stopped for an upgrade',
  server_unreachable: 'Connector could not reach Synauta during the turn',
  resource_exhausted: 'Agent computer ran out of memory or disk space',
  other: 'Connector failure',
};

const ERRNO = /^E[A-Z0-9]{2,15}$/;
type Link = {message: string; code: string; syscall: string; report?: FailureReportInput};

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
  if (abortReason === 'runner_stopped') return {code: 'connector_stopping', reason: TEMPLATES.connector_stopping};
  if (abortReason === 'connection_lost') return {code: 'server_unreachable', reason: TEMPLATES.server_unreachable};
  if (abortReason) return null;
  const links = chain(error);
  const reported = links.find(link => link.report)?.report;
  if (reported) {
    const reason = sanitizeFailureReason(reported.reason);
    return {code: reported.code, reason: reason ?? TEMPLATES[reported.code]};
  }
  const text = links.map(link => link.message).join('\n');
  const codes = links.map(link => link.code).filter(code => ERRNO.test(code));
  const template = (code: FailureCodeValue, detail = ''): FailureReportInput => ({code, reason: TEMPLATES[code] + detail});
  if (codes.some(code => ['ENOMEM', 'ENOSPC', 'EDQUOT'].includes(code)) || /out of memory|heap out of memory|no space left/i.test(text)) return template('resource_exhausted');
  if (links.some(link => link.syscall.startsWith('spawn')) || /process failed to start/i.test(text)) return template('agent_start_failed', codes[0] ? ` (${codes[0]})` : '');
  if (/\b(not (signed|logged) in|login required|please (log|sign) ?in|unauthori[sz]ed|authentication (failed|required)|invalid api key|401\b)/i.test(text)) return template('agent_auth_required');
  if (/\b(rate.?limit|too many requests|usage limit|quota|429\b)/i.test(text)) return template('agent_rate_limited');
  if (/\b(overloaded|service unavailable|model not found|model .*unavailable|503\b|529\b)/i.test(text)) return template('agent_unavailable');
  if (/repository (binding|mapping)|not a git repository/i.test(text)) return template('repository_unavailable');
  if (/unsupported acp protocol|json-?rpc|parse error|invalid params|initialization failed/i.test(text)) return template('agent_protocol_error');
  return template('adapter_failed');
}
