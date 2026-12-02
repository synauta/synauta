// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
export interface Draft { runId: string; text: string }
export class RunStreams {
  private readonly drafts = new Map<string, {roomId: string; text: string}>();
  private readonly listeners = new Map<string, Set<(draft: Draft) => void>>();
  append(roomId: string, runId: string, text: string) {
    const prior = this.drafts.get(runId)?.text ?? '';
    const value = (prior + text).slice(0, 65536);
    this.drafts.set(runId, {roomId, text: value});
    for (const listener of this.listeners.get(roomId) ?? []) listener({runId, text: value});
  }
  finish(runId: string) { this.drafts.delete(runId); }
  current(roomId: string): Draft[] { return [...this.drafts].filter(([, value]) => value.roomId === roomId).map(([runId, value]) => ({runId, text: value.text})); }
  subscribe(roomId: string, fn: (draft: Draft) => void) {
    const listeners = this.listeners.get(roomId) ?? new Set(); listeners.add(fn); this.listeners.set(roomId, listeners);
    return () => { listeners.delete(fn); if (!listeners.size) this.listeners.delete(roomId); };
  }
}
