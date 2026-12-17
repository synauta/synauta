// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.1 work plans. A plan holds a goal and proposed work items. The owner selects
// items and starts them; selected items run one at a time, in order. The next item
// starts when the owner accepts the previous one; an item that is stopped or fails,
// or cannot start, pauses the plan for the owner. Each started item is an ordinary
// work item, so turns, gates, limits and accounting are the work item's own.
import type { PoolClient } from 'pg';
import { StoredBriefing, WorkItemCreate, WorkPlanCreate, WorkPlanView, type WorkItemInput } from '@synauta/contracts';
import type { z } from '@hono/zod-openapi';
import { DomainError } from './errors.js';
import type { WorkStore } from './work-store.js';
import { briefingMessage, systemBriefing, type StoredBriefingValue, type SystemStop } from './briefing.js';

type Row = Record<string, unknown>;
const iso = (v: unknown) => v instanceof Date ? v.toISOString() : String(v);
/** Work item states in which the item still needs a turn or the owner. */
const OPEN = ['queued', 'working', 'waiting_for_agent', 'finishing', 'waiting_for_you', 'ready_for_you'];

export class WorkPlanStore {
  constructor(readonly work: WorkStore) {}
  get store() { return this.work.store; }

  private async plan(c: PoolClient, id: string, lock = true) {
    const row = (await c.query<Row>(`SELECT * FROM work_plans WHERE id=$1 AND owner_id=$2${lock ? ' FOR UPDATE' : ''}`, [id, this.store.ownerId])).rows[0];
    if (!row) throw new DomainError('work_plan_not_found', 404);
    return row;
  }
  private async items(c: PoolClient | null, planId: unknown) {
    return (await (c ?? this.store.pool).query<Row>(`SELECT pi.*,w.state AS item_state,w.title AS item_title,w.briefing AS item_briefing FROM work_plan_items pi LEFT JOIN work_items w ON w.id=pi.work_item_id
      WHERE pi.plan_id=$1 ORDER BY pi.position,pi.created_at`, [planId])).rows;
  }
  private async view(c: PoolClient | null, row: Row) {
    const items = await this.items(c, row.id);
    // The plan's own briefing when it is paused; otherwise that of its current item while the item waits for the owner.
    const waiting = items.find(i => i.work_item_id && ['waiting_for_you', 'ready_for_you'].includes(String(i.item_state)) && i.item_briefing);
    const briefing = row.state === 'paused' && row.briefing ? row.briefing : ['running', 'paused'].includes(String(row.state)) && waiting ? waiting.item_briefing : null;
    return WorkPlanView.parse({id: row.id, roomId: row.room_id, title: row.title, goal: row.goal, state: row.state, pending: row.pending ?? null, briefing: briefing ? StoredBriefing.parse(briefing) : null,
      items: items.map(i => ({id: i.id, position: i.position, spec: i.spec, selected: i.selected, workItemId: i.work_item_id ?? null,
        status: i.work_item_id ? i.item_state : i.selected ? 'selected' : 'proposed'})),
      createdAt: iso(row.created_at), updatedAt: iso(row.updated_at)});
  }
  private async set(c: PoolClient, plan: Row, state: string, pending: string | null = null, briefing: StoredBriefingValue | null = null) {
    await c.query('UPDATE work_plans SET state=$2,pending=$3,briefing=$4,updated_at=now() WHERE id=$1', [plan.id, state, pending, briefing ? JSON.stringify(briefing) : null]);
    Object.assign(plan, {state, pending, briefing});
  }
  /** Pauses the plan for the owner with a briefing built from what is known, posted to the room first. */
  private async pause(c: PoolClient, plan: Row, pending: string, stop: SystemStop) {
    const briefing = systemBriefing(stop, String(plan.title), await this.work.language(c, plan.room_id));
    await this.set(c, plan, 'paused', pending, briefing);
    await this.store.append(c, String(plan.room_id), 'system', 'Work plan', briefingMessage('plan', String(plan.title), briefing));
  }
  private async say(c: PoolClient, plan: Row, text: string) {
    await this.store.append(c, String(plan.room_id), 'system', 'Work plan', `Work plan "${plan.title}": ${text}`);
  }
  /** Runs fn under the room lock, after settling what already happened in the room. */
  private async locked(id: string, fn: (c: PoolClient, room: Row, plan: Row) => Promise<void>) {
    return this.store.transaction(async c => {
      const roomId = String((await this.plan(c, id, false)).room_id);
      const room = await this.store.room(c, roomId, true);
      await this.work.tasks.reconcile(c, roomId);
      const plan = await this.plan(c, id);
      await fn(c, room, plan);
      return this.view(c, await this.plan(c, id, false));
    });
  }
  private async item(c: PoolClient, plan: Row, itemId: string) {
    const row = (await c.query<Row>('SELECT * FROM work_plan_items WHERE id=$1 AND plan_id=$2 FOR UPDATE', [itemId, plan.id])).rows[0];
    if (!row) throw new DomainError('work_plan_item_not_found', 404);
    return row;
  }
  private open(plan: Row) {
    if (plan.state === 'stopped') throw new DomainError('work_plan_stopped', 409);
  }

  async create(roomId: string, raw: z.input<typeof WorkPlanCreate>) {
    const input = WorkPlanCreate.parse(raw);
    return this.store.transaction(async c => {
      const room = await this.store.room(c, roomId, true);
      if (room.status !== 'active') throw new DomainError('room_not_active', 409);
      for (const spec of input.items) await this.work.validate(c, room, spec);
      const plan = (await c.query<Row>('INSERT INTO work_plans(owner_id,room_id,title,goal) VALUES ($1,$2,$3,$4) RETURNING *', [this.store.ownerId, roomId, input.title, input.goal])).rows[0]!;
      for (const [index, spec] of input.items.entries()) await c.query('INSERT INTO work_plan_items(plan_id,position,spec) VALUES ($1,$2,$3)', [plan.id, index + 1, JSON.stringify(spec)]);
      await this.say(c, plan, `proposed with ${input.items.length} work item${input.items.length === 1 ? '' : 's'}. Nothing starts until the owner selects items.`);
      return this.view(c, plan);
    });
  }
  async list(roomId: string) {
    const rows = (await this.store.pool.query<Row>('SELECT * FROM work_plans WHERE owner_id=$1 AND room_id=$2 ORDER BY created_at DESC LIMIT 50', [this.store.ownerId, roomId])).rows;
    return Promise.all(rows.map(r => this.view(null, r)));
  }
  /** Paused plans of the workspace: each waits for the owner to resume or stop it. */
  async waiting() {
    const rows = (await this.store.pool.query<Row>("SELECT * FROM work_plans WHERE owner_id=$1 AND state='paused' ORDER BY updated_at DESC LIMIT 50", [this.store.ownerId])).rows;
    return Promise.all(rows.map(r => this.view(null, r)));
  }
  async get(id: string) {
    const row = (await this.store.pool.query<Row>('SELECT * FROM work_plans WHERE id=$1 AND owner_id=$2', [id, this.store.ownerId])).rows[0];
    if (!row) throw new DomainError('work_plan_not_found', 404);
    return this.view(null, row);
  }
  async addItem(id: string, spec: WorkItemInput) {
    return this.locked(id, async (c, room, plan) => {
      this.open(plan);
      await this.work.validate(c, room, spec);
      const position = Number((await c.query<{n: number}>('SELECT coalesce(max(position),0)+1 AS n FROM work_plan_items WHERE plan_id=$1', [plan.id])).rows[0]!.n);
      await c.query('INSERT INTO work_plan_items(plan_id,position,spec) VALUES ($1,$2,$3)', [plan.id, position, JSON.stringify(spec)]);
    });
  }
  /** Changes an item that has not started: its content, or whether it is selected. */
  async updateItem(id: string, itemId: string, change: {spec?: WorkItemInput | undefined; selected?: boolean | undefined}) {
    return this.locked(id, async (c, room, plan) => {
      this.open(plan);
      const item = await this.item(c, plan, itemId);
      if (item.work_item_id) throw new DomainError('work_plan_item_started', 409);
      if (change.spec) { await this.work.validate(c, room, change.spec); await c.query('UPDATE work_plan_items SET spec=$2 WHERE id=$1', [item.id, JSON.stringify(change.spec)]); }
      if (change.selected !== undefined) await c.query('UPDATE work_plan_items SET selected=$2 WHERE id=$1', [item.id, change.selected]);
      if (change.selected) await this.advance(c, room, plan);
    });
  }
  async removeItem(id: string, itemId: string) {
    return this.locked(id, async (c, _room, plan) => {
      this.open(plan);
      const item = await this.item(c, plan, itemId);
      if (item.work_item_id) throw new DomainError('work_plan_item_started', 409);
      await c.query('DELETE FROM work_plan_items WHERE id=$1', [item.id]);
    });
  }
  /** Selects items and runs the plan: the first selected item that has not started starts now, unless one is open. */
  async start(id: string, itemIds: string[]) {
    return this.locked(id, async (c, room, plan) => {
      this.open(plan);
      for (const itemId of itemIds) {
        const item = await this.item(c, plan, itemId);
        if (!item.work_item_id) await c.query('UPDATE work_plan_items SET selected=true WHERE id=$1', [item.id]);
      }
      const selected = (await this.items(c, plan.id)).filter(i => i.selected && !i.work_item_id).length;
      await this.say(c, plan, `the owner selected ${selected} item${selected === 1 ? '' : 's'} to run in order. Each starts when the owner accepts the one before.`);
      await this.set(c, plan, 'running');
      await this.advance(c, room, plan);
    });
  }
  async control(id: string, action: 'pause' | 'resume' | 'stop') {
    return this.locked(id, async (c, room, plan) => {
      this.open(plan);
      if (action === 'stop') {
        await this.set(c, plan, 'stopped');
        await this.say(c, plan, 'stopped by the owner. No further items start; an item already running continues until the owner stops or accepts it.');
      } else if (action === 'pause') {
        if (plan.state !== 'running') throw new DomainError('work_plan_not_running', 409);
        await this.pause(c, plan, 'Paused by the owner. Resume to start the next selected item when the current one is accepted.', {reason: 'plan_paused'});
      } else {
        if (plan.state !== 'paused') throw new DomainError('work_plan_not_paused', 409);
        await this.set(c, plan, 'running');
        await this.say(c, plan, 'resumed by the owner.');
        await this.advance(c, room, plan);
      }
    });
  }

  /** Starts the next selected item when none is open. Caller holds the room lock and the plan row. */
  private async advance(c: PoolClient, room: Row, plan: Row) {
    if (plan.state !== 'running') return;
    const items = await this.items(c, plan.id);
    if (items.some(i => i.work_item_id && OPEN.includes(String(i.item_state)))) return;
    const selected = items.filter(i => i.selected);
    const next = selected.find(i => !i.work_item_id);
    if (!next) {
      await this.set(c, plan, 'done');
      const left = items.filter(i => !i.selected).length;
      await this.say(c, plan, `all selected items have ended.${left ? ` ${left} proposed item${left === 1 ? ' is' : 's are'} not selected; select ${left === 1 ? 'it' : 'them'} to continue.` : ''}`);
      return;
    }
    const spec = WorkItemCreate.parse(next.spec);
    const number = selected.indexOf(next) + 1;
    // A failed start leaves no partial work item behind.
    await c.query('SAVEPOINT work_plan_item');
    let started: Row;
    try { started = await this.work.createIn(c, room, spec); }
    catch (error) {
      if (!(error instanceof DomainError)) throw error;
      await c.query('ROLLBACK TO SAVEPOINT work_plan_item');
      await this.pause(c, plan, `Item ${number} "${spec.title}" could not start (${error.code}). Check its roles and agents, then resume the plan.`, {reason: 'plan_item_cannot_start', item: spec.title, number, code: error.code});
      return;
    }
    await c.query('RELEASE SAVEPOINT work_plan_item');
    await c.query('UPDATE work_plan_items SET work_item_id=$2 WHERE id=$1', [next.id, started.id]);
    await this.say(c, plan, `item ${number} of ${selected.length} started: "${spec.title}".`);
  }
  /** Called when a work item ends. Caller holds the room lock. */
  async afterItem(c: PoolClient, item: Row) {
    const link = (await c.query<Row>('SELECT plan_id FROM work_plan_items WHERE work_item_id=$1', [item.id])).rows[0];
    if (!link) return;
    const plan = await this.plan(c, String(link.plan_id));
    if (plan.state !== 'running') return;
    if (item.state === 'accepted') { await this.advance(c, await this.store.room(c, String(plan.room_id)), plan); return; }
    await this.pause(c, plan, `"${item.title}" ended as ${item.state}. Resume to continue with the next selected item, or stop the plan.`, {reason: 'plan_item_ended', item: String(item.title), state: item.state === 'failed' ? 'failed' : 'stopped'});
  }
}
