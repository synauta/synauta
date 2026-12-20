// SPDX-License-Identifier: Apache-2.0
// v0.4.2: failure report codes, labels and the reason sanitizer. Browser-safe: no schema imports.
// The schemas are in failures.ts.

/** Documented failure codes. Unknown codes are rejected, not passed through. */
export const FAILURE_CODES = [
  'agent_exited', 'agent_start_failed', 'agent_auth_required', 'agent_rate_limited', 'agent_unavailable',
  'agent_protocol_error', 'adapter_failed', 'repository_unavailable', 'connector_stopping',
  'connector_upgrading', 'server_unreachable', 'resource_exhausted', 'other',
] as const;
export type FailureCodeValue = typeof FAILURE_CODES[number];

/** Run end codes caused by the connector, where the room says that no report was received if there is none. */
export const CONNECTOR_END_CODES = ['lease_expired', 'connection_lost', 'runner_stopped', 'runner_cancelled', 'runner_restarted', 'adapter_failed'] as const;

export const FAILURE_REASON_MAX = 160;
/** The most failure reports the server keeps per run; later ones still consume the event sequence. */
export const FAILURE_REPORTS_PER_RUN = 20;

// Control, format (including bidirectional overrides and zero-width), line and paragraph separators.
export const UNSAFE_FAILURE_TEXT = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const UNSAFE_ALL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** Short labels for the owner, by code. */
export const FAILURE_LABELS: Record<FailureCodeValue, string> = {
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

/**
 * Makes untrusted text safe to keep as a failure reason: one line of plain text, at most
 * FAILURE_REASON_MAX characters, with credential-like strings and local paths masked. Defense in
 * depth, not a general secret detector; connectors send templated reasons. Returns null when nothing
 * is left.
 */
export function sanitizeFailureReason(value: string): string | null {
  let text = value.normalize('NFKC').replace(UNSAFE_ALL, ' ');
  text = text
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----.*?(?:-----END [^-]*PRIVATE KEY-----|$)/g, '[redacted]')
    .replace(/\b(Bearer|Basic|Token)\s+[^\s]+/gi, '$1 [redacted]')
    .replace(/\b(?:sk-|sk_|rk_|gh[pousr]_|github_pat_|npm_|xox[abprs]-|glpat-|AKIA)[A-Za-z0-9_-]{6,}/g, '[redacted]')
    .replace(/((?:api[_-]?key|access[_-]?key|token|secret|password|passwd|pwd|auth|credential)s?\s*[:=]\s*)[^\s,;]+/gi, '$1[redacted]')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s]*/gi, url => {
      try { const u = new URL(url); return `${u.protocol}//${u.host}${u.username || u.password ? ' [redacted]' : ''}`; } catch { return '[link]'; }
    })
    .replace(/(?:~\/|\/(?:Users|home|root|tmp|private|var|etc|opt|mnt|Volumes|workspace)\/|[A-Za-z]:\\|\\\\)[^\s]*/g, '[local path]')
    .replace(/\b[A-Za-z0-9+/_-]{32,}={0,2}/g, '[redacted]')
    .replace(/[<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;
  const chars = [...text];
  return chars.length > FAILURE_REASON_MAX ? `${chars.slice(0, FAILURE_REASON_MAX - 1).join('').trimEnd()}…` : text;
}

/** Escapes text so Markdown shows it literally: no links, images, emphasis, headings or HTML. */
export function escapeMarkdown(value: string): string {
  return value.replace(/[\\`*_{}[\]()#+\-.!|<>~&:]/g, ch => `\\${ch}`);
}

/** The owner-facing label of a code; unknown codes get a generic label. */
export function failureLabel(code: string): string {
  return (FAILURE_LABELS as Record<string, string>)[code] ?? FAILURE_LABELS.other;
}
