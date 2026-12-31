// SPDX-License-Identifier: AGPL-3.0-only
// C1: what a room's authorization table answers for one action, and what an agent is told about it.
import type { Pool, PoolClient } from 'pg';
import { AUTHORIZATION_ROWS, AuthorizationRow, type AuthorizationValue, authorizationValue, exceptionTarget, ExceptionCreate, ExceptionView, FinishTarget, LEVEL_LABELS, publicText, RoomAuthorization, VALUE_LABELS } from '@synauta/contracts';
import { NOT_APPROVAL, ownerOnly } from './assistant.js';
import { DomainError } from './errors.js';

type Row = Record<string, unknown>;
export type Target = {target: string; version?: string};

export const authorizationOf = (room: Row) => RoomAuthorization.parse({level: room.authorization_level, rows: room.authorization_rows});

/** The table's answer. An exception counts only while its row asks, for exactly this target, and until it is withdrawn. */
export async function authorized(db: Pool | PoolClient, room: Row, row: AuthorizationRow, {itemId = null, targets = []}: {itemId?: string | null; targets?: Target[]} = {}): Promise<AuthorizationValue> {
  const value = authorizationValue(authorizationOf(room), row);
  if (value !== 'ask' || !targets.length) return value;
  const found = await db.query(`SELECT 1 FROM authorization_exceptions e JOIN jsonb_to_recordset($4::jsonb) AS t(target text, version text) ON t.target=e.target AND e.version IS NOT DISTINCT FROM t.version
    WHERE e.room_id=$1 AND e.row=$2 AND (e.work_item_id IS NULL OR e.work_item_id=$3) AND e.withdrawn_at IS NULL LIMIT 1`, [room.id, row, itemId, JSON.stringify(targets)]);
  return found.rowCount ? 'automatic' : 'ask';
}

const git: Record<string, string> = {createBranch: 'Create the item’s review branch', pushBranch: 'Push the item’s review branch', openReview: 'Open its review'};
/** A target in words. */
function targetText(target: string, plan: string | null) {
  const [kind, ...parts] = target.split(':'), last = parts.at(-1);
  if (kind === 'command') return `Repository command · ${last}`;
  if (kind === 'plan') return plan ?? 'A plan of this room';
  if (kind === 'approach') return `Start on the maker’s plan for an item of ${plan ?? 'a plan of this room'}`;
  if (kind === 'repository') return `${parts.slice(0, -1).join(':')} → ${last}`;
  if (kind === 'git') return `${git[parts[0]!] ?? parts[0]}: ${parts.slice(1, -1).join(':')} → ${last}`;
  return `${parts.join(':')}${kind === 'test' ? ' (test environment, not a release)' : ''}`;
}
export async function exceptions(db: Pool | PoolClient, roomId: string): Promise<ExceptionView[]> {
  // An allowance for one work item ends with the item.
  const rows = (await db.query<Row>(`SELECT e.*,r.code||'-'||p.ref||' '||p.title AS plan,work_code(i.room_id,i.ref) AS item_code,b.id AS binding_id,b.name AS repository FROM authorization_exceptions e JOIN rooms r ON r.id=e.room_id LEFT JOIN work_plans p ON e.target IN ('plan:'||p.id,'approach:'||p.id)
    LEFT JOIN work_items i ON i.id=e.work_item_id LEFT JOIN repository_bindings b ON e.target LIKE 'command:'||b.id||':%'
    WHERE e.room_id=$1 AND e.withdrawn_at IS NULL AND (i.id IS NULL OR i.state NOT IN ('accepted','stopped','failed')) ORDER BY e.created_at,e.id`, [roomId])).rows;
  return rows.map(e => ExceptionView.parse({id: e.id, row: e.row, target: targetText(String(e.target), e.plan as string | null), version: e.version, itemId: e.work_item_id, itemCode: e.item_code ?? null, bindingId: e.binding_id ?? null, repository: e.repository ?? null, allowedBy: e.allowed_by, createdAt: (e.created_at as Date).toISOString()}));
}
/** Only the owner names an exception, and only for a row that asks. Caller holds the room lock. Returns what the room is told. */
export async function addException(c: PoolClient, room: Row, raw: unknown) {
  ownerOnly('change what a room allows');
  const input = ExceptionCreate.parse(raw);
  if (input.row==='own_work') {
    if (input.binding!==room.repository_binding_id || (input.itemId && !(await c.query(
      'SELECT 1 FROM work_items WHERE room_id=$1 AND id=$2',[room.id,input.itemId])).rowCount))
      throw new DomainError('command_scope_mismatch',409);
    await c.query("INSERT INTO authorization_exceptions(room_id,work_item_id,row,target,allowed_by) VALUES ($1,$2,'own_work',$3,'Owner')",
      [room.id,input.itemId??null,exceptionTarget(input)]);
    return 'The owner allowed an exact project command under the room’s own work rule.';
  }
  if (authorizationValue(authorizationOf(room), input.row) !== 'ask') throw new DomainError('authorization_row_not_ask', 409, {message: 'Only an action that asks you can have an exception.'});
  await c.query('INSERT INTO authorization_exceptions(room_id,row,target,version,allowed_by) VALUES ($1,$2,$3,$4,$5)', [room.id, input.row, exceptionTarget(input), input.version ?? null, 'Owner']);
  return `Automatic for one target: ${AUTHORIZATION_ROWS[input.row].label} · ${publicText(targetText(exceptionTarget(input), null), 330)}${input.version ? ` · version ${publicText(input.version, 100)}` : ''}.`;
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

/** What Synauta or the owner starts. A turn that may carry one out is told so by `now`. */
const NOT_THE_AGENTS: AuthorizationRow[] = ['run', 'accept', 'share', 'change_plan'];
const forAgent = (row: AuthorizationRow) => AUTHORIZATION_ROWS[row].label + (row === 'architecture' ? ' (after review: keep it in your own copy until the reviewer approves, and tell the owner about it in your result)' : '');
/** The exceptions that this turn can use: only while the maker works, for rows that ask, in this item's scope. Shared versions and releases wait for the finish. */
async function usable(db: Pool | PoolClient, room: Row, item: Row) {
  if (item.stage !== 'make') return [];
  const settings = authorizationOf(room), finish = FinishTarget.safeParse(item.finish_target).data;
  const rows = (await db.query<{row: AuthorizationRow; target: string}>('SELECT "row",target FROM authorization_exceptions WHERE room_id=$1 AND (work_item_id IS NULL OR work_item_id=$2) AND withdrawn_at IS NULL ORDER BY created_at,id', [room.id, item.id])).rows;
  return rows.filter(e => authorizationValue(settings, e.row) === 'ask' && !NOT_THE_AGENTS.includes(e.row)
    && (e.row === 'own_work' ? finish && e.target === `git:${e.target.split(':')[1]}:${finish.repository}:${finish.branch}` : e.row !== 'release' || e.target.startsWith('test:')))
    .map(e => e.row === 'own_work' ? `${targetText(e.target, null)}, only from the branch work/${String(item.id)}` : `${forAgent(e.row)}: ${publicText(targetText(e.target, null), 330)}`);
}

/** Told to an agent that works on an item: the table's rows for its own steps, the exceptions it can use, and what `now` authorizes in this turn. */
export async function authorizationText(db: Pool | PoolClient, room: Row, item: Row, now: string[]) {
  const settings = authorizationOf(room), named = await usable(db, room, item);
  const of = (value: AuthorizationValue) => AuthorizationRow.options.filter(r => !NOT_THE_AGENTS.includes(r) && authorizationValue(settings, r) === value).map(forAgent).join('; ');
  return [
    'What this room allows. It gives your own program no permission.',
    ...item.stage === 'make' ? [`Automatic, inside this item’s scope: ${of('automatic') || 'nothing'}.`] : [],
    `Not yours to start, unless this turn says "Authorized now": ${NOT_THE_AGENTS.map(r => AUTHORIZATION_ROWS[r].label).join('; ')}.`,
    `Ask the owner: ${of('ask')}. This does not forbid a step that the brief, the room rules or the owner’s notes already allow: take it in the normal way, and your program asks if it must. For any other such step end with "blocked" and say what the owner must approve.`,
    ...of('never') ? [`Not allowed: ${of('never')}.`] : [],
    ...named.length ? [`Automatic for these exact targets only: ${named.slice(0, 10).join('; ')}.`] : [],
    ...now,
    'If your own safety review refuses a step, do not work around it. End with "blocked" and name the step, so that another agent that may do it, or the owner, takes it.',
    NOT_APPROVAL,
  ].join(' ');
}
