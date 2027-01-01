// SPDX-License-Identifier: AGPL-3.0-only
// What became of the steps an agent asked permission for: answered, refused, or answered by nobody. The records decide
// it, never the agent's own words: many programs report a request that nobody answered as a refusal.
import type { PoolClient } from 'pg';
import { StepRecordView, type MissedStep, type StepRecord as StepRecordShown } from '@synauta/contracts';
import type { RoomStore } from './store.js';
import { finishStepWait } from './step-clock.js';
import { closeAdvice } from './advisor-history.js';

type Row = Record<string, unknown>;
type Db = Pick<PoolClient, 'query'>;
type Option = {optionId: string; name: string; kind: string};

const TIMED_OUT = "coalesce(q.error_code,'') IN ('run_timeout','chain_duration_limit','task_family_duration_limit','work_time_limit')";
/** A pending request that can no longer be answered. */
export const STEP_OVER = `s.status='pending' AND (q.status<>'running' OR q.cancel_requested OR q.lease_expires_at<=clock_timestamp() OR s.expires_at<=clock_timestamp() OR q.fencing_token<>s.fencing_token)`;
/** Stopped, out of time, or ended by itself: only the first is `cancelled`, and none of them is a refusal. */
const END = `CASE WHEN (q.cancel_requested OR q.status='cancelled') AND NOT ${TIMED_OUT} THEN 'cancelled'
  WHEN s.program_expires_at<=s.expires_at AND s.expires_at<=clock_timestamp() THEN 'lapsed'
  WHEN ${TIMED_OUT} OR (q.status='running' AND s.expires_at<=clock_timestamp()) THEN 'expired' ELSE 'lapsed' END`;

export const allows = (row: Row) => row.status === 'selected' && Boolean((row.options as Option[]).find(o => o.optionId === row.option_id)?.kind.startsWith('allow'));
export const isUnanswered = (status: unknown) => status === 'lapsed' || status === 'expired';

/** Ends requests of a room that nobody can answer any more. The caller holds the room's lock. `where` starts at $2. */
export async function closeSteps(store: RoomStore, c: PoolClient, roomId: string, where = 'true', params: unknown[] = []) {
  const rows = (await c.query<Row>(`UPDATE step_approvals s SET status=${END},decided_at=clock_timestamp() FROM runs q
    WHERE q.id=s.run_id AND s.room_id=$1 AND ${STEP_OVER} AND ${where} RETURNING s.*`, [roomId, ...params])).rows;
  for (const row of rows) await recordEnd(store, c, row);
}
/** Closes one pending request because the agent's program went on without an answer. The caller holds the room's lock. */
export async function lapseSteps(store: RoomStore, c: PoolClient, where: string, params: unknown[]) {
  const rows = (await c.query<Row>(`UPDATE step_approvals s SET status='lapsed',decided_at=clock_timestamp() WHERE s.status='pending' AND ${where} RETURNING s.*`, params)).rows;
  for (const row of rows) await recordEnd(store, c, row);
}
/**
 * The room keeps that nobody answered, once per step and run: some programs try the same step several times. Another
 * step with the same title gets its own message.
 */
async function recordEnd(store: RoomStore, c: PoolClient, row: Row) {
  await finishStepWait(c, row.id);
  await closeAdvice(c, row.id, String(row.status), '', false);
  if (!isUnanswered(row.status)) return;
  const name = (await c.query<{display_name: string}>('SELECT display_name FROM room_participants WHERE id=$1', [row.participant_id])).rows[0]?.display_name;
  const body = `${name} asked: ${String(row.title).slice(0, 200)}. Nobody answered in time, so the step was not done.`;
  if ((await c.query(`SELECT 1 FROM step_approvals s WHERE s.run_id=$1 AND s.id<>$2 AND s.title=$3 AND s.detail=$4 AND s.status IN ('lapsed','expired')
    AND EXISTS (SELECT 1 FROM messages WHERE run_id=$1 AND author_kind='system' AND body=$5) LIMIT 1`, [row.run_id, row.id, row.title, row.detail, body])).rowCount) return;
  await store.append(c, String(row.room_id), 'system', 'Approval', body, {runId: String(row.run_id)});
}

export type StepRecord = {id: string; turnId: string; title: string; detail: string; status: string; allowed: boolean; refusedLater: boolean};
/**
 * The steps still open after `turnId`, and those the owner refused, from the records in the order they were asked. The
 * same title and details are the same step: a program that tries again asks with both. The title alone is not enough,
 * because many programs use one for every step of a kind, such as "Write file". An Allow settles a step. A refusal
 * stands until the owner allows the step, also when a later request for it gets no answer.
 */
export function stepOutcomes<T extends StepRecord>(records: readonly T[], turnId: string): {missed: T[]; refused: T[]} {
  const missed = new Map<string, T>(), refused = new Map<string, T>();
  for (const r of records) {
    const step = JSON.stringify([r.title, r.detail]);
    if (r.status === 'selected' || r.refusedLater) {
      missed.delete(step);
      if (r.allowed) refused.delete(step); else refused.set(step, r);
    } else if (isUnanswered(r.status) && r.turnId === turnId && !refused.has(step)) missed.set(step, r);
  }
  return {missed: [...missed.values()], refused: [...refused.values()]};
}
export type ItemSteps = {missed: (MissedStep & {participantId: string})[]; refused: {title: string; detail: string; participantId: string}[]};
/**
 * The missed and refused steps of a work item, as they stand after its last turn that did anything. With `turn`, as they
 * stand for that turn: from the earlier turns of its role.
 */
export async function itemSteps(db: Db, itemId: unknown, turn?: Row): Promise<ItemSteps> {
  const last = (await db.query<Row>(`SELECT w.id,w.role FROM work_turns w WHERE w.work_item_id=$1 AND w.state<>'open' AND ($2::uuid IS NULL OR w.id<>$2) AND ($3::text IS NULL OR w.role=$3)
    AND (w.result IS NOT NULL OR EXISTS (SELECT 1 FROM step_approvals s JOIN runs q ON q.id=s.run_id JOIN task_attempts a ON a.chain_id=q.chain_id WHERE a.task_id=w.task_id AND s.participant_id=w.participant_id))
    ORDER BY w.created_at DESC,w.id DESC LIMIT 1`, [itemId, turn?.id ?? null, turn?.role ?? null])).rows[0];
  if (!last) return {missed: [], refused: []};
  const rows = (await db.query<Row>(`SELECT s.*,w.id AS turn_id,p.display_name FROM work_turns w JOIN task_attempts a ON a.task_id=w.task_id JOIN runs q ON q.chain_id=a.chain_id
    JOIN step_approvals s ON s.run_id=q.id AND s.participant_id=w.participant_id JOIN room_participants p ON p.id=s.participant_id
    WHERE w.work_item_id=$1 AND w.role=$2 AND ($3::uuid IS NULL OR w.id<>$3) ORDER BY s.created_at,s.id`, [itemId, last.role, turn?.id ?? null])).rows;
  const {missed, refused} = stepOutcomes(rows.map(row => ({id: String(row.id), turnId: String(row.turn_id), title: String(row.title), detail: String(row.detail), status: String(row.status), allowed: allows(row), refusedLater: row.refused_at !== null, row})), String(last.id));
  return {missed: missed.map(({row}) => ({id: String(row.id), title: String(row.title), detail: String(row.detail), agentName: String(row.display_name), endedAt: (row.decided_at as Date).toISOString(), participantId: String(row.participant_id)})),
    refused: refused.map(({row}) => ({title: String(row.title), detail: String(row.detail), participantId: String(row.participant_id)}))};
}

/** What was recorded about every step of an item's turns, by turn, for its history. */
export async function turnSteps(db: Db, itemId: unknown): Promise<Map<string, StepRecordShown[]>> {
  const rows = (await db.query<Row>(`SELECT s.*,w.id AS turn_id,p.display_name FROM work_turns w JOIN task_attempts a ON a.task_id=w.task_id JOIN runs q ON q.chain_id=a.chain_id
    JOIN step_approvals s ON s.run_id=q.id AND s.participant_id=w.participant_id JOIN room_participants p ON p.id=s.participant_id
    WHERE w.work_item_id=$1 ORDER BY s.created_at,s.id`, [itemId])).rows;
  const turns = new Map<string, StepRecordShown[]>();
  for (const row of rows) {
    const outcome = row.status === 'pending' ? 'open' : row.status === 'cancelled' ? 'stopped' : isUnanswered(row.status) ? row.refused_at ? 'refused_later' : 'unanswered' : allows(row) ? 'allowed' : 'refused';
    const turn = String(row.turn_id), shown = turns.get(turn) ?? [];
    shown.push(StepRecordView.parse({id: row.id, title: row.title, detail: row.detail, agentName: row.display_name, outcome,
      askedAt: (row.created_at as Date).toISOString(), endedAt: row.decided_at ? (row.decided_at as Date).toISOString() : null}));
    turns.set(turn, shown);
  }
  return turns;
}

const line = (title: string, detail = '') => `- ${JSON.stringify(title)}${detail ? ` (${detail.length > 300 ? detail.slice(0, 300) + '…' : detail})` : ''}`;
/** As many whole lines as fit, and how many are left out. */
function listed(lines: string[], max: number) {
  let used = 0;
  // Without their details, steps with one title read the same.
  lines = [...new Set(lines)];
  const shown = lines.filter((text, i) => (used += text.length + 1) <= max || i === 0);
  return [...shown, ...shown.length < lines.length ? [`- and ${lines.length - shown.length} more`] : []].join('\n');
}
/** What the next turn is told about permission. A step's details go only to the agent that asked. */
export function stepsForAgent({missed, refused}: ItemSteps, participantId: string): string {
  const named = (s: {title: string; detail: string; participantId: string}) => line(s.title, s.participantId === participantId ? s.detail : '');
  return [
    refused.length ? `The owner refused these steps:\n${listed(refused.map(named), 2500)}\nDo not try them again, in any form. Find another way, or end with "blocked" and say that you cannot continue without them.` : '',
    missed.length ? `Nobody answered these permission requests in time, so the steps were not done:\n${listed(missed.map(named), 1800)}\nThis was not a refusal, even if your program reported one. If you still need a step, do it again now: your program asks the owner again. Only the owner's answer to that new request allows it; a note or an answer in text does not.` : '',
  ].filter(Boolean).join('\n\n');
}
