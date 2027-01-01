// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.1 P3 and P6: what a running work turn shows the owner, and what the owner can do to it without
// stopping it. Steps arrive from the connector by kind, title and status; the owner's guidance goes back
// to the connector with its heartbeat. Both need a connector that negotiated `long-turns`.
import type { PoolClient } from 'pg';
import { actorOf } from './assistant.js';
import { ACTIVITY_STEP_LIMIT, GuidanceView, TurnActivity, publicWorkSummary, type ActivityUpdateInput, type Guidance, type TurnActivityView } from '@synauta/contracts';

type Row = Record<string, unknown>;
const iso = (v: unknown) => v instanceof Date ? v.toISOString() : String(v);
export const LONG_TURNS = 'long-turns';
/** At most this much guidance per turn. */
export const GUIDANCE_LIMIT = 20;

export const hasLongTurns = (row: Row) => Array.isArray(row.runner_features) && (row.runner_features as string[]).includes(LONG_TURNS);
const empty = (): TurnActivityView => ({steps: [], plan: [], session: null, hiddenNotices: 0});
export function activityView(value: unknown, limit = ACTIVITY_STEP_LIMIT): TurnActivityView | null {
  if (!value) return null;
  const parsed = TurnActivity.safeParse(value);
  if (!parsed.success) return null;
  return {...parsed.data, steps: parsed.data.steps.slice(-limit)};
}
/**
 * Merges an update into a run's activity: a known step changes in place, a new one is added, and only the
 * latest steps are kept. Titles pass the public-progress redaction again, whatever the connector did.
 */
export function mergeActivity(current: unknown, update: ActivityUpdateInput, at = new Date()): TurnActivityView {
  const value = activityView(current) ?? empty();
  const steps = [...value.steps];
  for (const step of update.steps) {
    const safe = {...step, title: step.title ? publicWorkSummary(step.title).slice(0, 200) : ''};
    const index = steps.findIndex(s => s.id === step.id);
    if (index >= 0) steps[index] = {...safe, at: steps[index]!.at};
    else steps.push({...safe, at: at.toISOString()});
  }
  return {
    steps: steps.slice(-ACTIVITY_STEP_LIMIT),
    plan: update.plan ? update.plan.map(entry => ({...entry, content: publicWorkSummary(entry.content).slice(0, 200)})) : value.plan,
    session: update.session ?? value.session,
    hiddenNotices: update.hiddenNotices ?? value.hiddenNotices,
  };
}

/** The running run of a work item's open turn, if any. */
export async function runningTurn(c: PoolClient, itemId: unknown, lock = false): Promise<Row | undefined> {
  return (await c.query<Row>(`SELECT q.*,p.handle FROM work_turns w JOIN task_attempts a ON a.task_id=w.task_id JOIN runs q ON q.chain_id=a.chain_id JOIN room_participants p ON p.id=q.participant_id
    WHERE w.work_item_id=$1 AND w.state='open' AND q.status='running' AND NOT q.cancel_requested ORDER BY q.started_at DESC LIMIT 1${lock ? ' FOR UPDATE OF q' : ''}`, [itemId])).rows[0];
}
export function runningTurnView(row: Row | undefined) {
  if (!row || !(row.deadline_at instanceof Date) || !(row.started_at instanceof Date)) return null;
  return {runId: String(row.id), participantId: String(row.participant_id), startedAt: iso(row.started_at), deadlineAt: iso(row.deadline_at), ...(row.step_pause_until ? {pausedUntil: iso(row.step_pause_until)} : {}), controls: hasLongTurns(row)};
}

/** Guidance for these runs, newest last. Pending guidance of a run that ended was never given: it shows as expired. */
export async function guidanceFor(c: Pick<PoolClient, 'query'>, runs: Row[]): Promise<Map<string, Guidance[]>> {
  const map = new Map<string, Guidance[]>();
  if (!runs.length) return map;
  const running = new Set(runs.filter(r => r.status === 'running').map(r => String(r.id)));
  const rows = (await c.query<Row>('SELECT * FROM run_guidance WHERE run_id=ANY($1::uuid[]) ORDER BY created_at,id', [runs.map(r => r.id)])).rows;
  for (const g of rows) {
    const list = map.get(String(g.run_id)) ?? [];
    list.push(GuidanceView.parse({...actorOf(g), id: g.id, text: g.text, state: g.state === 'pending' && !running.has(String(g.run_id)) ? 'expired' : g.state, createdAt: iso(g.created_at), deliveredAt: g.delivered_at ? iso(g.delivered_at) : null}));
    map.set(String(g.run_id), list.slice(-GUIDANCE_LIMIT));
  }
  return map;
}
