// SPDX-License-Identifier: AGPL-3.0-only
// C1: what a room's authorization table answers for one action, and what an agent is told about it.
import type { Pool, PoolClient } from 'pg';
import { AUTHORIZATION_ROWS, AuthorizationRow, type AuthorizationValue, authorizationValue, exceptionTarget, ExceptionCreate, ExceptionView, LEVEL_LABELS, publicText, RoomAuthorization, VALUE_LABELS } from '@synauta/contracts';
import { NOT_APPROVAL, ownerOnly } from './assistant.js';
import { DomainError } from './errors.js';

type Row = Record<string, unknown>;
export type Target = {target: string; version?: string};

export const authorizationOf = (room: Row) => RoomAuthorization.parse({level: room.authorization_level, rows: room.authorization_rows});

/** The table's answer. An exception counts only while its row asks, for exactly this target, and until it is withdrawn. */
export async function authorized(db: Pool | PoolClient, room: Row, row: AuthorizationRow, {itemId = null, targets = []}: {itemId?: string | null; targets?: Target[]} = {}): Promise<AuthorizationValue> {
  const value = authorizationValue(authorizationOf(room), row);
  if (value !== 'ask' || !targets.length) return value;
  const found = await db.query(`SELECT 1 FROM authorization_exceptions e JOIN jsonb_to_recordset($4::jsonb) AS t(target text, version text) ON t.target=e.target AND (e.version IS NULL OR e.version=t.version)
    WHERE e.room_id=$1 AND e.row=$2 AND (e.work_item_id IS NULL OR e.work_item_id=$3) AND e.withdrawn_at IS NULL LIMIT 1`, [room.id, row, itemId, JSON.stringify(targets)]);
  return found.rowCount ? 'automatic' : 'ask';
}

const git: Record<string, string> = {createBranch: 'Create the item’s review branch', pushBranch: 'Push the item’s review branch', openReview: 'Open its review'};
/** A target in words. */
function targetText(target: string, plan: string | null) {
  const [kind, ...parts] = target.split(':'), last = parts.at(-1);
  if (kind === 'plan') return plan ?? 'A plan of this room';
  if (kind === 'repository') return `${parts.slice(0, -1).join(':')} → ${last}`;
  if (kind === 'git') return `${git[parts[0]!] ?? parts[0]}: ${parts.slice(1, -1).join(':')} → ${last}`;
  return parts.join(':');
}
export async function exceptions(db: Pool | PoolClient, roomId: string): Promise<ExceptionView[]> {
  const rows = (await db.query<Row>(`SELECT e.*,r.code||'-'||p.ref||' '||p.title AS plan FROM authorization_exceptions e JOIN rooms r ON r.id=e.room_id LEFT JOIN work_plans p ON 'plan:'||p.id=e.target
    WHERE e.room_id=$1 AND e.withdrawn_at IS NULL ORDER BY e.created_at,e.id`, [roomId])).rows;
  return rows.map(e => ExceptionView.parse({id: e.id, row: e.row, target: targetText(String(e.target), e.plan as string | null), version: e.version, itemId: e.work_item_id, allowedBy: e.allowed_by, createdAt: (e.created_at as Date).toISOString()}));
}
/** Only the owner names an exception, and only for a row that asks. Caller holds the room lock. Returns what the room is told. */
export async function addException(c: PoolClient, room: Row, raw: unknown) {
  ownerOnly('change what a room allows');
  const input = ExceptionCreate.parse(raw);
  if (authorizationValue(authorizationOf(room), input.row) !== 'ask') throw new DomainError('authorization_row_not_ask', 409, {message: 'Only an action that asks you can have an exception.'});
  await c.query('INSERT INTO authorization_exceptions(room_id,row,target,version,allowed_by) VALUES ($1,$2,$3,$4,$5)', [room.id, input.row, exceptionTarget(input), input.version ?? null, 'Owner']);
  return `Automatic for one target: ${AUTHORIZATION_ROWS[input.row].label} · ${publicText(input.target, 300)}${input.version ? ` · version ${publicText(input.version, 100)}` : ''}.`;
}
export async function withdrawException(c: PoolClient, room: Row, id: string) {
  ownerOnly('change what a room allows');
  const found = (await c.query<Row>('UPDATE authorization_exceptions SET withdrawn_at=now() WHERE id=$1 AND room_id=$2 AND withdrawn_at IS NULL RETURNING *', [id, room.id])).rows[0];
  if (!found) throw new DomainError('authorization_exception_not_found', 404);
  return `Withdrawn: ${AUTHORIZATION_ROWS[found.row as AuthorizationRow].label} · ${publicText(targetText(String(found.target), null), 300)}.`;
}
/** What changed between two settings of a room, for its history. */
export function authorizationChanges(before: RoomAuthorization | null, after: RoomAuthorization) {
  if (!before) return [];
  const changes = before.level === after.level ? [] : [`Authorization level: ${LEVEL_LABELS[after.level]}.`];
  for (const row of AuthorizationRow.options) {
    const [was, is] = [authorizationValue(before, row), authorizationValue(after, row)];
    if (was !== is) changes.push(`${AUTHORIZATION_ROWS[row].label}: ${VALUE_LABELS[is]}.`);
  }
  return changes;
}

/** Told to an agent that works on an item: the whole table, the room's exceptions, and what `now` authorizes in this turn. */
export async function authorizationText(db: Pool | PoolClient, room: Row, now: string[]) {
  const settings = authorizationOf(room), list = await exceptions(db, String(room.id));
  const of = (value: AuthorizationValue) => AuthorizationRow.options.filter(r => authorizationValue(settings, r) === value).map(r => AUTHORIZATION_ROWS[r].label).join('; ');
  return [
    'What this room allows. It gives your own program no permission.',
    `Automatic, inside this item’s scope: ${of('automatic') || 'nothing'}.`,
    `Ask the owner: ${of('ask')}. This does not forbid a step that the brief, the room rules or the owner’s notes already allow: take it in the normal way, and your program asks if it must. For any other such step end with "blocked" and say what the owner must approve.`,
    ...of('never') ? [`Not allowed: ${of('never')}.`] : [],
    ...list.length ? [`Automatic for these exact targets only: ${list.slice(0, 10).map(e => `${AUTHORIZATION_ROWS[e.row].label}: ${publicText(e.target, 300)}${e.version ? ` (only version ${publicText(e.version, 100)})` : ''}`).join('; ')}.`] : [],
    ...now,
    'If your own safety review refuses a step, do not work around it. End with "blocked" and name the step, so that another agent that may do it, or the owner, takes it.',
    NOT_APPROVAL,
  ].join(' ');
}
