// SPDX-License-Identifier: AGPL-3.0-only
// What an agent is doing during a turn, for the room (P6): its tool calls by kind, title and status,
// and its own plan. Thoughts, tool inputs and outputs, and file contents are never sent.
import { homedir } from 'node:os';
import { realpathSync } from 'node:fs';
import type * as acp from '@agentclientprotocol/sdk';
import { ACTIVITY_KINDS, publicWorkSummary, type ActivityStepInput, type ActivityUpdateInput } from '@synauta/contracts';
import { printable } from './permissions.js';

type Kind = ActivityStepInput['kind'];
/** One event at most this often; the last change is never held back longer. */
const INTERVAL = 1000;

/**
 * A step title the room can see: printable, one line, the working directory shown as `.` and the
 * home directory as `~`, other local paths and anything that looks like a secret redacted, at most 200 characters.
 */
export function stepTitle(title: string, cwd: string, home = homedir()) {
  let text = printable(title).replace(/\s+/g, ' ').trim();
  for (const dir of variants(cwd)) text = text.replaceAll(dir + '/', './').replaceAll(dir, '.');
  for (const dir of variants(home)) text = text.replaceAll(dir + '/', '~/').replaceAll(dir, '~');
  // The same redaction as public progress reports, which also hides any other local path.
  return text ? publicWorkSummary(text).slice(0, 200) : '';
}
function variants(dir: string) {
  const list = new Set<string>();
  for (const value of [dir, (() => { try { return realpathSync(dir); } catch { return dir; } })()]) if (value && value !== '/') list.add(value.replace(/\/+$/, ''));
  return [...list].sort((a, b) => b.length - a.length);
}

/** Collects steps from ACP session updates and sends them in batches. Sending failures never affect the turn. */
export class ActivityRelay {
  private readonly steps = new Map<string, ActivityStepInput>();
  private readonly changed = new Set<string>();
  /** Calls of kind think: never shown. */
  private readonly private = new Set<string>();
  /** Calls whose public kind the agent named; only their titles are shown. */
  private readonly classified = new Set<string>();
  /** Titles of calls, held until their kind is known. */
  private readonly titles = new Map<string, string>();
  private plan: ActivityUpdateInput['plan'];
  private session: ActivityUpdateInput['session'];
  private hidden = 0;
  private reportedHidden = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private last = 0;
  private sending = Promise.resolve();
  private closed = false;
  constructor(private readonly send: (update: ActivityUpdateInput) => Promise<void>, private readonly cwd: string) {}

  /** Takes a session update; returns true when it was a step or plan. */
  update(update: acp.SessionUpdate): boolean {
    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      const kind = (ACTIVITY_KINDS as readonly string[]).includes(update.kind ?? '') ? update.kind as Kind : undefined;
      if (update.toolCallId.length > 100 || this.private.has(update.toolCallId)) return true;
      const prior = this.steps.get(update.toolCallId);
      // A thinking step's title can carry private reasoning: leave it and every later update for it out.
      if (kind === 'think') {
        this.private.add(update.toolCallId); this.titles.delete(update.toolCallId);
        // Its title was never shown (see below); a step already listed stays as a thinking step without a title.
        if (prior) { this.steps.set(prior.id, {...prior, kind: 'think', title: ''}); this.changed.add(prior.id); this.schedule(); }
        return true;
      }
      // An update for a call this relay never saw, without its kind, is not shown: it may belong to a thinking step.
      if (!prior && update.sessionUpdate === 'tool_call_update' && !kind) return true;
      // A title is shown only once the agent named a public kind for the call; until then it is kept here, unsent.
      if (kind) this.classified.add(update.toolCallId);
      if (update.title != null) this.titles.set(update.toolCallId, stepTitle(update.title, this.cwd));
      const title = this.classified.has(update.toolCallId) ? this.titles.get(update.toolCallId) ?? '' : '';
      const step: ActivityStepInput = {id: update.toolCallId, kind: kind ?? prior?.kind ?? 'other', title, status: update.status ?? prior?.status ?? 'pending'};
      if (prior && JSON.stringify(prior) === JSON.stringify(step)) return true;
      // Bounded: the oldest finished steps drop off locally; the server keeps the latest 200.
      if (!prior && this.steps.size >= 500) { const oldest = [...this.steps.keys()].find(id => !this.changed.has(id)); if (oldest) { this.steps.delete(oldest); this.titles.delete(oldest); this.classified.delete(oldest); } }
      this.steps.set(step.id, step); this.changed.add(step.id); this.schedule();
      return true;
    }
    if (update.sessionUpdate === 'plan') {
      this.plan = update.entries.slice(0, 50).map(entry => ({content: stepTitle(entry.content, this.cwd), status: entry.status}));
      this.schedule();
      return true;
    }
    return false;
  }
  started(session: NonNullable<ActivityUpdateInput['session']>) { this.session = session; this.schedule(); }
  notices(count: number) { if (count !== this.hidden) { this.hidden = count; this.schedule(); } }
  private schedule() {
    if (this.closed || this.timer) return;
    this.timer = setTimeout(() => { this.timer = undefined; void this.flush(); }, Math.max(0, INTERVAL - (Date.now() - this.last)));
  }
  /** Sends what changed since the last event. */
  flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    const ids = [...this.changed].slice(-50); this.changed.clear();
    const update: ActivityUpdateInput = {steps: ids.map(id => this.steps.get(id)!).filter(Boolean),
      ...(this.plan ? {plan: this.plan} : {}), ...(this.session ? {session: this.session} : {}), ...(this.hidden !== this.reportedHidden ? {hiddenNotices: this.hidden} : {})};
    this.plan = undefined; this.session = undefined; this.reportedHidden = this.hidden;
    if (!update.steps.length && Object.keys(update).length === 1) return this.sending;
    this.last = Date.now();
    this.sending = this.sending.then(() => this.send(update)).catch(() => {});
    return this.sending;
  }
  /** Sends the last changes and stops. */
  async close() { await this.flush(); this.closed = true; await this.sending; }
}
