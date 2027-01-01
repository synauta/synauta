// SPDX-License-Identifier: AGPL-3.0-only
import { useSyncExternalStore } from 'react';
import { ApiError, errorText } from './api.js';

// Only drafts and in-flight writes live here. The server owns the decision and its history.
const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
};
const notify = () => listeners.forEach(listener => listener());
let revision = 0;
const version = () => revision;
export const useDecisionRevision = () => useSyncExternalStore(subscribe, version, version);
/** Reads every list of waits again, on this page's own action or when the room reports a change. */
export function refreshDecisions() {
  revision++;
  notify();
}

/**
 * Waits answered from this page a moment ago. They leave every list and count at once, before the next read confirms it.
 * The mark ends by itself, so a wait that the server still reports comes back.
 */
const settled = new Map<string, number>();
const SETTLED_MS = 20_000;
export const isSettled = (waitId: string, now = Date.now()) => (settled.get(waitId) ?? 0) > now;

const saving = new Set<string>();
const drafts = new Map<string, string>();
export function useDecisionDraft(key: string) {
  const current = () => drafts.get(key) ?? '';
  const value = useSyncExternalStore(subscribe, current, current);
  return [value, (next: string) => {
    if (next) drafts.set(key, next);
    else drafts.delete(key);
    notify();
  }] as const;
}

/**
 * Acquire synchronously, including a second click before React commits disabled controls. `settles` is the wait that this
 * write answers; a write that leaves the owner's answer open, such as pausing the item, names none.
 */
export async function submitDecision(key: string, write: () => Promise<unknown>, settles?: string) {
  if (saving.has(key)) return false;
  saving.add(key);
  notify();
  try {
    await write();
    if (settles) settled.set(settles, Date.now() + SETTLED_MS);
    drafts.delete(key);
    for (const name of drafts.keys()) if (name.startsWith(key + '/')) drafts.delete(name);
    refreshDecisions();
    return true;
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      if (e.code === 'decision_closed_or_changed') {
        drafts.delete(key);
        // A refresh can remove the submitting card, so the explanation must outlive it.
        window.alert('This decision has closed or changed. Your action was not applied.');
      }
      refreshDecisions();
    }
    throw e;
  } finally {
    saving.delete(key);
    notify();
  }
}

export function useDecision(key: string) {
  const current = () => saving.has(key);
  const busy = useSyncExternalStore(subscribe, current, current);
  const [note, setNote] = useDecisionDraft(key);
  const run = async (write: () => Promise<unknown>, setError: (message: string) => void, settles?: string) => {
    setError('');
    try { return await submitDecision(key, write, settles); }
    catch (e) { setError(errorText(e)); return false; }
  };
  return {note, setNote, busy, run};
}
