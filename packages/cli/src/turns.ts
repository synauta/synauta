// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.1 P3: a work turn's time limit and the time it has left, for the CLI.

/** `--turn-hours` as seconds: from 0.1 to 24 hours. */
export function turnSeconds(hours: string) {
  const value = Number(hours);
  if (!Number.isFinite(value) || value < 0.1 || value > 24) throw new Error('--turn-hours must be a number of hours from 0.1 to 24');
  return Math.round(value * 3600);
}
type Detail = {item: {turn?: {pausedUntil?: string | undefined; deadlineAt: string; controls: boolean} | null}} & Record<string, unknown>;
/** Adds the running turn's time left to a work item, in words, as the web shows it. */
export function withTimeLeft<T extends Detail>(detail: T, now = Date.now()): T & {timeLeft?: string} {
  const turn = detail.item.turn;
  if (!turn) return detail;
  const resume = Math.max(now, Date.parse(turn.pausedUntil ?? '') || 0);
  const ms = Date.parse(turn.deadlineAt) - resume, minutes = Math.floor(ms / 60000);
  const words = ms <= 0 ? 'Time is up' : minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min left` : minutes >= 1 ? `${minutes} min left` : `${Math.ceil(ms / 1000)} s left`;
  return {...detail, timeLeft: `${words} (${resume > now ? 'paused for approval' : 'until ' + turn.deadlineAt})${turn.controls ? '' : '; the agent\'s connector cannot take more time or guidance'}`};
}
