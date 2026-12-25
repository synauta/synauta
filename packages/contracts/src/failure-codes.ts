// SPDX-License-Identifier: Apache-2.0
// v0.4.2: failure report codes, their parameters and the reasons Synauta words from them.
// Browser-safe: no schema imports; the schemas are in failures.ts.
//
// A report carries no free text. It is a documented code and, for a few codes, a number or a
// name from a fixed pattern (an exit code, a signal name, an error code such as ENOENT). The
// reason shown to the owner is always worded here, from those values, so nothing the agent wrote,
// read or was asked can reach the room, the server's storage or its logs through a report.

/** Documented failure codes. Unknown codes are rejected, not passed through. */
export const FAILURE_CODES = [
  'unsupported_model', 'room_tools_start_failed', 'agent_exited', 'agent_start_failed', 'agent_auth_required', 'agent_rate_limited', 'agent_unavailable',
  'agent_protocol_error', 'adapter_failed', 'repository_unavailable', 'connector_stopping',
  'connector_upgrading', 'server_unreachable', 'resource_exhausted', 'other',
] as const;
export type FailureCodeValue = typeof FAILURE_CODES[number];

/** Run end codes caused by the connector, where the room says that no report was received if there is none. */
export const CONNECTOR_END_CODES = ['lease_expired', 'connection_lost', 'runner_stopped', 'runner_cancelled', 'runner_restarted', 'adapter_failed'] as const;

/** The most failure reports the server keeps per run; later ones still consume the event sequence. */
export const FAILURE_REPORTS_PER_RUN = 20;

/**
 * Parameters a code may carry. Names come from closed lists of real POSIX signal and error names, so
 * a word that merely looks like one (an uppercase word from the turn) is never accepted.
 */
export const FAILURE_SIGNALS = [
  'SIGABRT', 'SIGALRM', 'SIGBREAK', 'SIGBUS', 'SIGFPE', 'SIGHUP', 'SIGILL', 'SIGINT', 'SIGKILL', 'SIGPIPE',
  'SIGPROF', 'SIGQUIT', 'SIGSEGV', 'SIGSYS', 'SIGTERM', 'SIGTRAP', 'SIGUSR1', 'SIGUSR2', 'SIGVTALRM', 'SIGXCPU', 'SIGXFSZ',
] as const;
/** Error names an agent command can fail to start with. */
export const START_ERRNOS = ['ENOENT', 'EACCES', 'EPERM', 'ENOEXEC', 'ENOTDIR', 'EISDIR', 'ELOOP', 'ENAMETOOLONG', 'E2BIG', 'ETXTBSY', 'EAGAIN', 'EMFILE', 'ENFILE', 'ENOMEM', 'EINVAL', 'EBUSY'] as const;
/** Error names for a computer out of memory, disk space, quota or file handles. */
export const EXHAUSTED_ERRNOS = ['ENOMEM', 'ENOSPC', 'EDQUOT', 'EMFILE', 'ENFILE'] as const;
export const FAILURE_ERRNOS = [...new Set([...START_ERRNOS, ...EXHAUSTED_ERRNOS])] as readonly string[];
export const EXIT_CODE_MIN = -2147483648;
export const EXIT_CODE_MAX = 4294967295;
/** Which parameters each code may carry; any other combination is rejected. */
export const FAILURE_PARAMETERS: Record<FailureCodeValue, readonly ('exitCode' | 'signal' | 'errno')[]> = {
  unsupported_model: [], room_tools_start_failed: [],
  agent_exited: ['exitCode', 'signal'],
  agent_start_failed: ['errno'],
  resource_exhausted: ['errno'],
  agent_auth_required: [], agent_rate_limited: [], agent_unavailable: [], agent_protocol_error: [], adapter_failed: [],
  repository_unavailable: [], connector_stopping: [], connector_upgrading: [], server_unreachable: [], other: [],
};

/** A report as data: a code and its parameters, no text. */
export interface FailureFacts { code: string; exitCode?: number | undefined; signal?: string | undefined; errno?: string | undefined }

/** Short labels for the owner, by code. */
export const FAILURE_LABELS: Record<FailureCodeValue, string> = {
  unsupported_model: 'Unsupported model',
  room_tools_start_failed: 'Room tools could not start',
  agent_exited: 'Agent process exited',
  agent_start_failed: 'Agent could not start',
  agent_auth_required: 'Agent needs a sign-in on its computer',
  agent_rate_limited: 'Agent was rate limited',
  agent_unavailable: 'Agent or its model is unavailable',
  agent_protocol_error: 'Agent protocol error',
  adapter_failed: 'Agent adapter failed',
  repository_unavailable: 'Repository unavailable',
  connector_stopping: 'Connector was stopped',
  connector_upgrading: 'Connector is upgrading',
  server_unreachable: 'Server unreachable from the connector',
  resource_exhausted: 'Out of memory or disk space',
  other: 'Other connector failure',
};

const REASONS: Record<FailureCodeValue, string> = {
  unsupported_model: 'The agent does not support the selected model. Choose a supported model on the agent computer before retrying',
  room_tools_start_failed: 'Room tools could not start. Check Node.js and the agent’s MCP settings on the agent computer, restart the connector, then retry',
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

const isCode = (code: string): code is FailureCodeValue => (FAILURE_CODES as readonly string[]).includes(code);

/** Whether a report's parameters are allowed for its code and come from its closed lists. */
export function validFailureFacts(facts: FailureFacts): boolean {
  if (!isCode(facts.code)) return false;
  const allowed = FAILURE_PARAMETERS[facts.code];
  if (facts.exitCode !== undefined && (!allowed.includes('exitCode') || !Number.isInteger(facts.exitCode) || facts.exitCode < EXIT_CODE_MIN || facts.exitCode > EXIT_CODE_MAX)) return false;
  if (facts.signal !== undefined && (!allowed.includes('signal') || !(FAILURE_SIGNALS as readonly string[]).includes(facts.signal))) return false;
  // A process ends either with an exit code or by a signal, never both.
  if (facts.signal !== undefined && facts.exitCode !== undefined) return false;
  if (facts.errno !== undefined && (!allowed.includes('errno') || !((facts.code === 'agent_start_failed' ? START_ERRNOS : EXHAUSTED_ERRNOS) as readonly string[]).includes(facts.errno))) return false;
  return true;
}

/**
 * The reason shown to the owner, worded by Synauta from the code and its validated parameters.
 * Invalid or unknown reports get the generic reason.
 */
export function failureReason(facts: FailureFacts): string {
  if (!validFailureFacts(facts)) return REASONS.other;
  const code = facts.code as FailureCodeValue;
  if (code === 'agent_exited') {
    if (facts.signal) return `Agent process was ended by ${facts.signal} during the turn`;
    if (facts.exitCode !== undefined) return `Agent process exited with code ${facts.exitCode} during the turn`;
  }
  if (facts.errno) return `${REASONS[code]} (${facts.errno})`;
  return REASONS[code];
}

/** Escapes text so Markdown shows it literally: no links, images, emphasis, headings or HTML. */
export function escapeMarkdown(value: string): string {
  return value.replace(/[\\`*_{}[\]()#+\-.!|<>~&:]/g, ch => `\\${ch}`);
}

/** The owner-facing label of a code; unknown codes get a generic label. */
export function failureLabel(code: string): string {
  return isCode(code) ? FAILURE_LABELS[code] : FAILURE_LABELS.other;
}
