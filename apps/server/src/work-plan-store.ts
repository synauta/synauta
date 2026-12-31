// SPDX-License-Identifier: AGPL-3.0-only
// A plan maker and reviewer prepare the goal and items. The owner confirms
// the reviewed plan before work starts. Older plans keep their original gates.
// Selected items run one at a time, in order, unless
// the owner marks them independent; an item with dependencies starts when they are
// accepted (see plan-schedule.ts). An item that ends without being accepted holds only
// its dependants; when nothing else can run, the plan pauses for the owner. A running
// plan changes through a small review (see plan-changes.ts); without a plan reviewer a
// maker's split waits for the owner. Each started item is an ordinary work item, so turns, gates, limits and
// accounting are the work item's own; planning runs as a work item too.
import {decidedBy, planTransition, recordDecision} from './milestones.js';
import { closeAdvice } from './advisor-history.js';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { named, publicText, planTarget, LEAD_MAX_ITEMS, StoredBriefing, WORK_PLAN_MAX_ITEMS, type WorkOutcome, WorkItemCreate, WorkPlanCreate, goalProblem, type WorkPlanExtend, WorkPlanEventView, WorkPlanLimits, WorkPlanView, proposalProblem, type ProposedItem, type TurnResultInput, type WorkItemInput } from '@synauta/contracts';
import type { z } from '@hono/zod-openapi';
import { DomainError } from './errors.js';
import { authorized } from './authorization.js';
import { actorOf, assistant, limitsWithin, marked, needs, NOT_APPROVAL, ownerOnly, planLimitsWithin, restamp, says, stamp, textBy, visibleRooms, who } from './assistant.js';
import type { WorkStore } from './work-store.js';
import { briefingMessage, quoted, systemBriefing, type StoredBriefingValue, type SystemStop } from './briefing.js';
import { combinedOutcome } from './outcome.js';
import { checkDecision, identifyDecision, planCard, planDefault, withDefault } from './decision-card.js';
import { PlanChanges } from './plan-changes.js';
import { CIRCLE, schedule, scheduleCycle, type ScheduleItem } from './plan-schedule.js';

type Row = Record<string, unknown>;
const required = (i: Row) => Boolean(i.selected || i.work_item_id);
const requiredLeaf = (i: Row) => required(i) && !(i.replaced_by as string[] | null)?.length;
type Proposed = z.infer<typeof ProposedItem>;
type Outcome = z.infer<typeof WorkOutcome>;
const iso = (v: unknown) => v instanceof Date ? v.toISOString() : String(v);
/** Work item states in which the item still needs a turn or the owner. */
const OPEN = ['queued', 'working', 'waiting_for_agent', 'finishing', 'waiting_for_you', 'ready_for_you'];
const WAITING = ['waiting_for_you', 'ready_for_you'];
type References = {messageIds?: string[]; attachmentIds?: string[]; planningItemIds?: string[];
  /** Work items that a change removed from the plan: their cost still counts. */
  removedItemIds?: string[];
  /** P10: the lead's work items, the plan items handed to the lead, and the work items it settled once. */
  leadItemIds?: string[]; leadDone?: string[]; settled?: string[];
  /** The owner's answer to the lead, for its next turn. */
  answer?: {carry: string; itemId: string | null; itemTitle: string}};
type LeadCall = {reason: 'accepted' | 'out_of_rounds' | 'owner_answered'; itemId: string | null; itemTitle: string};
/** The lead's question; itemId is the item out of rounds it asks about, which waits for the answer. */
type LeadAsk = {id?: string; question: string; options: string[]; recommendation: string; itemId?: string | null; itemTitle?: string};

/** A duration in hours or minutes, for the owner. */
const duration = (seconds: number) => seconds % 3600 === 0 ? `${seconds / 3600} h` : `${Math.round(seconds / 60)} min`;
/**
 * What is left of a plan's allowance (P5): execution seconds, and the cost limit for metered agents when the
 * owner set one. `timeStop` holds every turn; `costStop` holds only turns of metered agents (see `planStop`).
 */
export function planAllowance(limits: z.infer<typeof WorkPlanLimits>, used: {seconds: number; meteredUsd: number}) {
  const secondsLeft = limits.seconds - used.seconds;
  type Stop = Extract<SystemStop, {reason: 'plan_limit'}>;
  const timeStop: Stop | null = secondsLeft < 1 ? {reason: 'plan_limit', limit: 'time', value: duration(limits.seconds)} : null;
  const costStop: Stop | null = limits.costUsd != null && used.meteredUsd >= limits.costUsd - 1e-9 ? {reason: 'plan_limit', limit: 'cost', value: `$${limits.costUsd}`} : null;
  return {secondsLeft, timeStop, costStop};
}
/** The plan's stop for a turn of an agent: time for every agent, cost only for a metered one (P5). */
export const planStop = (left: {timeStop: Extract<SystemStop, {reason: 'plan_limit'}> | null; costStop: Extract<SystemStop, {reason: 'plan_limit'}> | null}, metered: boolean) =>
  left.timeStop ?? (metered ? left.costStop : null);

/** A plan item in a text for people: its code and title. */
export const itemLabel = (i: Row) => `${i.code ? `${i.code} ` : ''}${(i.spec as {title: string}).title}`;
const NO_RUN = '00000000-0000-0000-0000-000000000000';
export class WorkPlanStore {
  readonly changes: PlanChanges;
  constructor(readonly work: WorkStore) { this.changes = new PlanChanges(this); }
  get store() { return this.work.store; }

  /** The plan's code. Rows from other queries do not bring it. */
  private async code(c: PoolClient | Pool, plan: Row) {
    return String(plan.code ??= (await c.query<{code: string}>('SELECT work_code($1,$2) AS code', [plan.room_id, plan.ref])).rows[0]!.code);
  }
  private async label(c: PoolClient | Pool, plan: Row) { return `${await this.code(c, plan)} ${String(plan.title)}`; }
  async plan(c: PoolClient, id: string, lock = true) {
    const row = (await c.query<Row>(`SELECT *,work_code(room_id,ref) AS code FROM work_plans WHERE id=$1 AND owner_id=$2${lock ? ' FOR UPDATE' : ''}`, [id, this.store.ownerId])).rows[0];
    if (!row) throw new DomainError('work_plan_not_found', 404);
    return row;
  }
  private async itemCode(c: PoolClient, plan: Row, item: Row) { return `${(await this.code(c, plan)).split('-')[0]}-${item.ref}`; }
  async items(c: PoolClient | null, planId: unknown) {
    const rows = (await (c ?? this.store.pool).query<Row>(`SELECT pi.*,work_code(p.room_id,pi.ref) AS code,w.pending->>'kind' AS item_pending,w.state AS item_state,w.stage AS item_stage,work_code(p.room_id,pi.ref)||' '||w.title AS item_title,w.briefing AS item_briefing,w.outcome AS item_outcome,w.paused AS item_paused,w.next_turn IS NOT NULL AS item_has_next FROM work_plan_items pi JOIN work_plans p ON p.id=pi.plan_id LEFT JOIN work_items w ON w.id=pi.work_item_id
      WHERE pi.plan_id=$1 ORDER BY pi.position,pi.created_at`, [planId])).rows;
    return this.changes.mark(c ?? this.store.pool, planId, rows);
  }
  private scheduleOf(items: Row[], keepGoing = false) {
    return schedule(items.map(asSchedule), keepGoing);
  }

  // P10: the plan keeps going while the owner decides, still one item at a time.

  /** Whether the room's table accepts the plan's reviewed work without the owner (C1). */
  private async acceptsReviewed(c: Pool | PoolClient, room: Row, plan: Row) {
    return await authorized(c, room, 'accept', {targets: [{target: planTarget(String(plan.id))}]}) === 'automatic';
  }
  /** Whether a plan keeps going while the owner decides: when reviewed work is accepted without the owner, unless every decision waits. */
  private async keepsGoing(c: PoolClient, room: Row, plan: Row) {
    return room.decide_after_minutes != null && await this.acceptsReviewed(c, room, plan);
  }
  /**
   * Items of the plan that take the one-at-a-time place: not independent, with a turn queued or under way.
   * An item queued with a saved next turn is held (or paused) and does not take it.
   */
  private occupying(items: Row[], except?: unknown) {
    return items.filter(i => i.work_item_id && String(i.work_item_id) !== String(except ?? '') && !i.independent && !(i.item_state === 'waiting_for_agent' && i.item_pending === 'checks_blocking')
      && (['working', 'waiting_for_agent', 'finishing'].includes(String(i.item_state)) || (i.item_state === 'queued' && !i.item_has_next)));
  }
  /**
   * Whether an answered item's next turn waits because another item of its plan is working (P10): the owner
   * answered while the plan went on without the item, and items still run one at a time.
   */
  async holds(c: PoolClient, item: Row) {
    const link = (await c.query<Row>(`SELECT plan_id,independent FROM work_plan_items WHERE work_item_id=$1`, [item.id])).rows[0];
    // One at a time holds whatever the settings are now: an earlier setting may have let another item start.
    if (!link || link.independent) return false;
    return this.occupying(await this.items(c, link.plan_id), item.id).length > 0;
  }
  /** Starts the first item held for the one-at-a-time place, once that place is free (P10). True when one started. */
  private async releaseHeld(c: PoolClient, room: Row, plan: Row) {
    const items = await this.items(c, plan.id);
    if (this.occupying(items).length) return false;
    const held = items.find(i => i.work_item_id && i.item_state === 'queued' && !i.item_paused && i.item_has_next && !i.independent && !i.held && !i.waits);
    if (!held) return false;
    await this.work.resumeHeld(c, room, String(held.work_item_id));
    return true;
  }
  /** Stopping the planning card also closes its draft. */
  async stopDraft(c: PoolClient, item: Row) {
    const draft = (await c.query<Row>("SELECT * FROM work_plans WHERE planning_item_id=$1 AND reviewer_id IS NOT NULL AND state='draft' FOR UPDATE", [item.id])).rows[0];
    if (!draft) return;
    await this.set(c, draft, 'stopped', null, null, {actor: decidedBy()});
    await this.record(c, draft, 'stopped');
    await this.say(c, draft, `stopped by ${who()}. No work starts.`);
  }
  /** Called when an item's pause frees its plan's one-at-a-time place (P10): an item held behind it goes on. */
  async placeFreed(c: PoolClient, item: Row) {
    const link = (await c.query<Row>('SELECT plan_id FROM work_plan_items WHERE work_item_id=$1', [item.id])).rows[0];
    if (!link) return;
    const plan = await this.plan(c, String(link.plan_id));
    await this.releaseHeld(c, await this.store.room(c, String(plan.room_id)), plan);
  }
  /** Called when a plan item starts waiting for the owner (P10): the plan goes on with what does not depend on it. */
  async itemWaits(c: PoolClient, item: Row) {
    const link = (await c.query<Row>('SELECT plan_id FROM work_plan_items WHERE work_item_id=$1', [item.id])).rows[0];
    if (!link) return;
    const plan = await this.plan(c, String(link.plan_id));
    const room = await this.store.room(c, String(plan.room_id));
    // A held item goes on whatever the setting is now, so a change of setting never strands it.
    if (await this.releaseHeld(c, room, plan)) return;
    if (plan.state !== 'running' || !await this.keepsGoing(c, room, plan)) return;
    // Accepted work goes to the lead and a reached milestone pauses first, as when an item ends.
    if (await this.nextLead(c, room, String(plan.id))) return;
    if (await this.milestone(c, plan)) return;
    await this.advance(c, room, plan);
  }
  /**
   * Each item's outcome (P2): its work item's; blocked while it cannot start; for an item replaced by a
   * split, its parts' together.
   */
  private outcomes(items: Row[], blocked: Map<string, string>) {
    const byId = new Map(items.map(i => [String(i.id), i])), result = new Map<string, Outcome | null>();
    const of = (i: Row, seen: Set<string>): Outcome | null => {
      const id = String(i.id), parts = (i.replaced_by as string[] | null) ?? [];
      if (parts.length && !seen.has(id)) {
        const replacements = parts.map(p => byId.get(p)).filter((p): p is Row => Boolean(p && required(p)));
        return combinedOutcome(replacements.map(p => of(p, new Set([...seen, id]))));
      }
      if (i.work_item_id) return (i.item_outcome as Outcome | null) ?? null;
      return i.selected && blocked.has(id) ? 'blocked' : null;
    };
    for (const i of items) result.set(String(i.id), of(i, new Set()));
    return result;
  }
  /** Whether every selected item is completed, counting an item replaced by a split as its parts (P2). */
  private complete(items: Row[], outcomes: Map<string, Outcome | null>) {
    const selected = items.filter(requiredLeaf);
    return selected.length > 0 && selected.every(i => outcomes.get(String(i.id)) === 'completed');
  }
  /** Refuses a change that leaves items waiting for each other in a circle. Caller rolls back. */
  async checkCycle(c: PoolClient, plan: Row, waits: string[] = []) {
    // A started item with a new dependency waits for it like one that has not started.
    if (scheduleCycle((await this.items(c, plan.id)).map(i => ({...asSchedule(i), ...waits.includes(String(i.id)) ? {started: false} : {}})))) throw new DomainError('work_plan_dependency_cycle', 409);
  }
  async view(c: PoolClient | null, row: Row) {
    const db = (c ?? this.store.pool) as PoolClient;
    const items = await this.items(c, row.id);
    const {blocked} = this.scheduleOf(items);
    const status = (i: Row) => i.work_item_id ? String(i.item_state) : !i.selected ? 'proposed' : blocked.has(String(i.id)) ? 'blocked' : 'selected';
    const planning = row.planning_item_id ? (await db.query<Row>('SELECT state,briefing,pending,decision_id FROM work_items WHERE id=$1', [row.planning_item_id])).rows[0] : undefined;
    const splits = items.filter(i => i.work_item_id && i.item_state === 'waiting_for_you').length
      ? (await db.query('SELECT 1 FROM work_items WHERE id=ANY($1::uuid[]) AND state=\'waiting_for_you\' AND pending->>\'kind\'=\'approve_split\'', [items.map(i => i.work_item_id).filter(Boolean)])).rowCount ?? 0 : 0;
    const outcomes = this.outcomes(items, blocked), complete = this.complete(items, outcomes);
    const refs = (row.references ?? {}) as References;
    // The lead's work items (P10): one that waits for the owner holds the plan.
    const leadRows = refs.leadItemIds?.length ? (await db.query<Row>('SELECT id,title,state,briefing FROM work_items WHERE id=ANY($1::uuid[]) ORDER BY created_at DESC', [refs.leadItemIds])).rows : [];
    const leadWaiting = leadRows.find(r => WAITING.includes(String(r.state)));
    // What the plan needs from the owner, for the Inbox.
    const waitingFor = ['stopped', 'completed'].includes(String(row.state)) ? null : row.state === 'paused' ? 'paused' : planning && WAITING.includes(String(planning.state)) ? 'proposal'
      : splits ? 'split' : leadWaiting ? 'lead' : items.some(i => status(i) === 'blocked') ? 'blocked' : row.state === 'done' && complete ? 'acceptance' : null;
    // How the plan stands (P2): completed automatically or after a requested final approval, ended unmet when it ended with selected work not completed.
    const live = [...outcomes.values()];
    const outcome = row.state === 'completed' ? 'completed' : row.state === 'stopped' || (row.state === 'done' && !complete) ? 'ended_unmet'
      : waitingFor && waitingFor !== 'blocked' ? 'needs_you' : live.includes('needs_you') ? 'needs_you' : waitingFor === 'blocked' || live.includes('blocked') ? 'blocked' : null;
    // The briefing the owner needs first: the plan's own when it is paused; the planner's while its proposal
    // waits; the current item's while that item waits; otherwise where the plan stands.
    const waiting = items.find(i => i.work_item_id && WAITING.includes(String(i.item_state)) && i.item_briefing);
    let briefing: unknown = row.state === 'paused' && row.briefing ? row.briefing
      : planning && WAITING.includes(String(planning.state)) && planning.briefing ? planning.briefing
        : ['running', 'paused'].includes(String(row.state)) && waiting ? waiting.item_briefing : leadWaiting?.briefing ?? null;
    const title = itemLabel;
    if (!briefing && ['running', 'done', 'paused', 'completed'].includes(String(row.state)) && items.some(i => i.selected)) {
      const left = items.filter(i => !required(i));
      const unmet = items.filter(i => requiredLeaf(i) && outcomes.get(String(i.id)) === 'ended_unmet').map(title);
      briefing = systemBriefing({reason: 'plan_status', state: String(row.state), complete, unmet, accepted: items.filter(i => i.item_state === 'accepted').map(title),
        running: items.filter(i => i.work_item_id && OPEN.includes(String(i.item_state))).map(title), blocked: items.filter(i => status(i) === 'blocked').map(title),
        next: items.filter(i => status(i) === 'selected').map(title), left: left.length,
        unselectedParts: left.filter(i => i.origin === 'split').map(title)}, await this.label(db as PoolClient, row), await this.work.language(db, row.room_id), new Date(iso(row.updated_at)));
    }
    const ids = this.workItemIds(refs, items);
    const totals = await this.usage(db, ids);
    const history = ['completed','done','stopped'].includes(String(row.state)) ? (await db.query<Row>(`
      SELECT created_at, detail->>'reason' AS reason FROM work_plan_events WHERE plan_id=$1 AND type='asked'
      UNION ALL SELECT e.created_at, work_code(w.room_id,w.ref)||' · '||coalesce(e.detail->'pending'->>'ask',e.detail->'pending'->>'detail','Review the result')
        FROM work_events e JOIN work_items w ON w.id=e.work_item_id WHERE e.work_item_id=ANY($2::uuid[]) AND e.type='state'
        AND e.detail->>'state' IN ('waiting_for_you','ready_for_you')
      UNION ALL SELECT s.created_at, 'Agent step · '||CASE WHEN $3 THEN 'Permission required from the owner' ELSE s.title END FROM step_approvals s JOIN runs r ON r.id=s.run_id
        JOIN task_attempts a ON a.chain_id=r.chain_id JOIN work_turns t ON t.task_id=a.task_id WHERE t.work_item_id=ANY($2::uuid[])
      ORDER BY created_at`, [row.id, ids, Boolean(assistant())])).rows.map(e => ({at: iso(e.created_at), reason: e.reason})) : undefined;
    // How much the plan asked of the owner (P10): its own pauses, and every stop of its items for the owner.
    const asked = (await db.query<{n: number; s: number}>(`WITH ev AS (SELECT detail->>'state' AS state,created_at,lead(created_at) OVER (PARTITION BY work_item_id ORDER BY created_at,id) AS until
      FROM work_events WHERE type='state' AND work_item_id=ANY($1::uuid[]))
      SELECT count(*)::int AS n,coalesce(sum(extract(epoch FROM coalesce(until,now())-created_at)),0)::float AS s FROM ev WHERE state IN ('waiting_for_you','ready_for_you')`, [ids])).rows[0]!;
    const pausedNow = row.paused_at ? (Date.now() - new Date(iso(row.paused_at)).getTime()) / 1000 : 0;
    // A done plan that waits for the owner's acceptance waits for the owner too.
    const accepting = waitingFor === 'acceptance' ? (Date.now() - new Date(iso(row.waiting_since ?? row.updated_at)).getTime()) / 1000 : 0;
    const measures = {decisions: Number(row.pauses ?? 0) + asked.n + (waitingFor === 'acceptance' ? 1 : 0), waitedSeconds: Math.round(Number(row.paused_seconds ?? 0) + pausedNow + asked.s + accepting), workedSeconds: Math.round(totals.seconds)};
    const language = await this.work.language(db, row.room_id);
    const facts = {state: String(row.state), waitingFor, pending: (row.pending as string | null) ?? null, planner: Boolean(row.planner_id) && !row.reviewer_id && !OPEN.includes(String(planning?.state)), ask: (row.lead_ask as LeadAsk | null) ?? null,
      limit: row.state === 'paused' && (row.briefing as {reason?: string} | null)?.reason === 'plan_limit',
      milestone: row.state === 'paused' && (row.briefing as {reason?: string} | null)?.reason === 'plan_milestone' ? String(row.pending) : null};
    // P10: after a milestone the plan continues by itself once the room's time passes without an answer.
    const settings = (await db.query<Row>('SELECT * FROM rooms WHERE id=$1', [row.room_id])).rows[0]!, after = settings.decide_after_minutes as number | null;
    const by = !(row.reviewer_id && facts.milestone) && after !== null && row.paused_at && !await this.revising(db as PoolClient, row) ? new Date(new Date(iso(row.paused_at)).getTime() + after * 60_000) : null;
    const decision = withDefault(planCard(facts, language), planDefault(facts), by);
    return WorkPlanView.parse({...actorOf(row), code: await this.code(db as PoolClient, row), id: row.id, roomId: row.room_id, title: row.title, goal: row.goal, state: row.state, pending: row.pending ?? null, briefing: briefing ? StoredBriefing.parse(briefing) : null,
      asked: history, ...(planning?.pending as Row | null)?.kind === 'confirm_goal' ? {goalDecisionId: planning?.decision_id} : {},
      ...row.reviewer_id ? {reviewerId: row.reviewer_id, exploring: row.exploring, decisions: row.decisions,
        confirmed: row.confirmed ?? undefined, goalPage: row.goal_page ?? undefined} : {},
      version: row.version, changes: row.reviewer_id ? await this.changes.view(db, row.id, items) : [],
      acceptsReviewed: await this.acceptsReviewed(db, settings, row), roomChecksNotRequired: settings.checks_not_required ?? [], finalApproval: Boolean(row.final_approval), decision: identifyDecision(decision, row.decision_id, row.waiting_since ?? row.paused_at), measures, leadId: row.lead_id ?? null, integration: row.integration ?? '', checksNotRequired: row.checks_not_required ?? [],
      leadItems: leadRows.slice(0, 10).map(r => ({id: r.id, title: r.title, state: r.state})), leadQuestionId: (row.lead_ask as LeadAsk | null)?.id ?? null,
      items: items.map(i => ({...actorOf(i), code: i.code, id: i.id, position: i.position, spec: i.spec, selected: i.selected, workItemId: i.work_item_id ?? null, status: status(i),
        dependsOn: i.depends_on ?? [], independent: i.independent, held: Boolean(i.held), origin: i.origin, edited: i.edited, waived: i.waived, key: i.key ?? undefined, waitForMe: i.wait_for_me, milestone: i.milestone ?? null, replacedBy: i.replaced_by ?? [], blockedBy: blocked.get(String(i.id)) ?? null, outcome: outcomes.get(String(i.id)) ?? null})),
      ...planning && WAITING.includes(String(planning.state)) ? {planningWait: row.planning_item_id} : {},
      proposalReady: waitingFor === 'proposal' && ['review_proposal','confirm_goal'].includes(String((planning?.pending as Row | null)?.kind)),
      plannerId: row.planner_id ?? null, planningItemId: row.planning_item_id ?? null, totals, limits: WorkPlanLimits.parse(row.limits ?? {}), waitingFor, outcome,
      createdAt: iso(row.created_at), updatedAt: iso(row.updated_at)});
  }
  /** The work items whose turns count against the plan's allowance: planning, the lead's and the plan's items. */
  private workItemIds(refs: References, items: Row[]) {
    return [...refs.planningItemIds ?? [], ...refs.removedItemIds ?? [], ...refs.leadItemIds ?? [], ...items.filter(i => i.work_item_id).map(i => String(i.work_item_id))];
  }
  /** Turns, execution and cost across the plan's work items (P5). */
  private async usage(c: PoolClient, ids: string[]) {
    const totals = {turns: 0, seconds: 0, costUsd: 0, estimatedUsd: 0, meteredUsd: 0, unpricedRuns: 0};
    for (const id of ids) {
      const used = await this.work.usage(c, id);
      for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += used[key];
    }
    return totals;
  }
  /**
   * What is left of the plan's allowance for a turn of one of its items (P5), or null when the item is not in a
   * running plan. The plan's planning turns count toward it but are not stopped by it.
   */
  async allowanceFor(c: PoolClient, workItemId: unknown, planId: string | null = null) {
    // A new item's first turn starts before the plan records the item, so the plan is given.
    const plan = (await c.query<Row>(`SELECT * FROM work_plans WHERE owner_id=$2 AND (id=$3 OR id=(SELECT plan_id FROM work_plan_items WHERE work_item_id=$1) OR "references"->'leadItemIds' ? $1::text) FOR UPDATE`, [workItemId, this.store.ownerId, planId])).rows[0];
    if (!plan || !['running', 'paused'].includes(String(plan.state))) return null;
    return {plan, ...await this.left(c, plan)};
  }
  private async left(c: PoolClient, plan: Row) {
    const limits = WorkPlanLimits.parse(plan.limits ?? {});
    const used = await this.usage(c, this.workItemIds((plan.references ?? {}) as References, await this.items(c, plan.id)));
    return {limits, used, ...planAllowance(limits, used)};
  }
  /** Whether running turns hold all the time that is left of the item's plan, so that its next turn has to wait. */
  async timeHeld(c: PoolClient, workItemId: string, runId: string | null, metered: boolean) {
    const plan = (await c.query<Row>(`SELECT * FROM work_plans WHERE owner_id=$2 AND state IN ('running','paused')
      AND (id=(SELECT plan_id FROM work_plan_items WHERE work_item_id=$1) OR "references"->'leadItemIds' ? $1::text)`, [workItemId, this.store.ownerId])).rows[0];
    const committed = plan ? await this.committedSeconds(c, plan, runId ?? NO_RUN) : 0;
    if (!plan || committed <= 0) return false;
    const left = await this.left(c, plan);
    return !left.timeStop && !(metered && left.costStop) && Math.floor(left.secondsLeft - committed) < 1;
  }
  /**
   * Seconds that the plan's running turns other than `runId` may still use before their deadlines (P5). Execution
   * so far is already in the plan's usage; this is what is promised to them on top, so no two turns get the same time.
   */
  async committedSeconds(c: PoolClient, plan: Row, runId: unknown) {
    const ids = this.workItemIds((plan.references ?? {}) as References, await this.items(c, plan.id));
    const row = (await c.query<{seconds: string}>(`SELECT coalesce(sum(greatest(0,extract(epoch FROM q.deadline_at-greatest(clock_timestamp(),q.step_pause_until)))),0)::text AS seconds
      FROM runs q WHERE q.status='running' AND q.id<>$2 AND q.deadline_at IS NOT NULL AND q.chain_id IN (SELECT a.chain_id FROM task_attempts a WHERE a.task_id IN (
        WITH RECURSIVE family AS (SELECT task_id AS id FROM work_turns WHERE work_item_id=ANY($1::uuid[]) UNION SELECT t.id FROM tasks t JOIN family f ON t.parent_task_id=f.id) SELECT id FROM family))`, [ids, runId])).rows[0]!;
    return Number(row.seconds);
  }
  /** The plan's allowance is used up: the plan pauses for the owner to extend it (P5). Running turns go on. */
  async limitReached(c: PoolClient, plan: Row, stop: Extract<SystemStop, {reason: 'plan_limit'}>) {
    if (plan.state !== 'running') return;
    const what = stop.limit === 'time' ? `execution time allowance (${stop.value})` : `cost limit for metered agents (${stop.value})`;
    await this.pause(c, plan, `The plan's ${what} is used up. Extend it to continue, or stop the plan.`, stop);
  }
  /** Raises the plan's allowance (P5). A plan that paused for it continues. */
  async extend(id: string, {decisionId, ...change}: z.infer<typeof WorkPlanExtend>) {
    return this.locked(id, async (c, room, plan) => {
      checkDecision(plan, decisionId);
      this.open(plan);
      const before = WorkPlanLimits.parse(plan.limits ?? {}), after = WorkPlanLimits.parse({...before, ...change});
      await c.query('UPDATE work_plans SET limits=$2,updated_at=now() WHERE id=$1', [plan.id, JSON.stringify(after)]);
      plan.limits = after;
      if (plan.reviewer_id && !plan.confirmed) await c.query("UPDATE work_items SET decision_id=gen_random_uuid() WHERE id=$1 AND pending->>'kind'='confirm_goal'", [plan.planning_item_id]);
      const cost = (v: number | null) => v == null ? 'none' : `$${v}`;
      const changes = [after.seconds !== before.seconds ? `execution time ${duration(before.seconds)} → ${duration(after.seconds)}` : null,
        after.costUsd !== before.costUsd ? `cost limit for metered agents ${cost(before.costUsd)} → ${cost(after.costUsd)}` : null].filter(Boolean);
      await this.record(c, plan, 'extended', {before, after});
      await this.moved(c, plan);
      await this.say(c, plan, changes.length ? `the owner changed the plan's allowance: ${changes.join(', ')}.` : 'the owner kept the plan\'s allowance as it was.');
      // A plan that paused for its allowance continues once it has time left. A cost limit still used up holds
      // only the turns of metered agents, which pause the plan again when they would start.
      if (plan.state === 'paused' && (plan.briefing as {reason?: string} | null)?.reason === 'plan_limit' && !(await this.left(c, plan)).timeStop) {
        await closeAdvice(c, plan.decision_id, 'extend');
        await this.continueRunning(c, room, plan);
      }
    });
  }
  /** Turns of the plan's items that waited for its allowance start again (P5). */
  private async restartHeld(c: PoolClient, room: Row, plan: Row) {
    const ids = this.workItemIds((plan.references ?? {}) as References, await this.items(c, plan.id));
    for (const id of ids) await this.work.restartHeld(c, room, id);
  }
  private async set(c: PoolClient, plan: Row, state: string, pending: string | null = null, briefing: StoredBriefingValue | null = null, decision?: {actor:ReturnType<typeof decidedBy>; reason?:string|undefined}) {
    if (plan.state === 'paused' || plan.state === 'done') await closeAdvice(c, plan.decision_id, state, '', false);
    // A pause for the owner ends: its time counts as time the plan waited for the owner (P10).
    const row = (await c.query<Row>(`UPDATE work_plans SET decision_id=gen_random_uuid(),waiting_since=CASE WHEN $2 IN ('paused','done') THEN now() END,state=$2,pending=$3,briefing=$4,updated_at=now(),
      paused_seconds=paused_seconds+CASE WHEN paused_at IS NOT NULL AND $2<>'paused' THEN extract(epoch FROM now()-paused_at) ELSE 0 END,
      paused_at=CASE WHEN $2='paused' THEN paused_at END WHERE id=$1 RETURNING decision_id,waiting_since,paused_at,paused_seconds`, [plan.id, state, pending, briefing ? JSON.stringify(briefing) : null])).rows[0]!;
    if (state !== plan.state) {
      if (state === 'paused' && briefing?.reason !== 'plan_paused') await this.record(c, plan, 'asked', {reason: pending});
      await planTransition(c,plan,state,state === 'done' || (state === 'paused' && briefing?.reason !== 'plan_paused'), decision?.reason, decision?.actor);
    }
    Object.assign(plan, {state, pending, briefing, ...row});
  }
  /**
   * Pauses the plan for the owner with a briefing built from what is known, posted to the room first.
   * A pause the owner did not ask for is a decision asked of the owner (P10).
   */
  private async pause(c: PoolClient, plan: Row, pending: string, stop: SystemStop) {
    const briefing = systemBriefing(stop, await this.label(c, plan), await this.work.language(c, plan.room_id));
    await this.set(c, plan, 'paused', pending, briefing);
    if (stop.reason !== 'plan_paused') Object.assign(plan, (await c.query<Row>('UPDATE work_plans SET paused_at=now(),pauses=pauses+1 WHERE id=$1 RETURNING paused_at,pauses', [plan.id])).rows[0]);
    await this.store.append(c, String(plan.room_id), 'system', 'Plan', briefingMessage('plan', await this.label(c, plan), briefing), {destination: {kind: 'plan', id: String(plan.id)}});
  }
  async say(c: PoolClient, plan: Row, text: string) {
    await this.store.append(c, String(plan.room_id), 'system', 'Plan', `Plan ${named(await this.code(c, plan), String(plan.title))}: ${text}`, {destination: {kind: 'plan', id: String(plan.id)}});
  }
  /** Keeps what the owner, or an assistant for the owner, did to the plan (v0.4.4). */
  async record(c: PoolClient, plan: Row, type: string, detail: object = {}) {
    const event = await c.query('INSERT INTO work_plan_events(plan_id,type,detail,assistant) VALUES ($1,$2,$3,$4) RETURNING id', [plan.id, type, JSON.stringify(detail), stamp()]);
    return String(event.rows[0].id);
  }
  /** The plan's items or budget changed: a change written for an earlier version is updated before it is reviewed or made. */
  private async moved(c: PoolClient, plan: Row) { await c.query('UPDATE work_plans SET version=version+1 WHERE id=$1', [plan.id]); }
  /** Marks a plan or one of its items as changed by an assistant; the owner's changes leave the mark. */
  private async touch(c: PoolClient, table: 'work_plans' | 'work_plan_items', row: Row, wroteText: boolean) {
    if (!assistant()) return;
    const mark = restamp(row.assistant, wroteText)!;
    await c.query(`UPDATE ${table} SET assistant=$2 WHERE id=$1`, [row.id, mark]);
    row.assistant = JSON.parse(mark);
  }
  /** What was done to the plan, oldest first. */
  async history(id: string) {
    const c = this.store.pool, plan = await this.plan(c as unknown as PoolClient, id, false);
    return (await c.query<Row>('SELECT * FROM (SELECT * FROM work_plan_events WHERE plan_id=$1 ORDER BY created_at DESC,id DESC LIMIT 500) e ORDER BY created_at,id', [plan.id])).rows
      .map(e => WorkPlanEventView.parse({...actorOf(e), id: e.id, type: e.type, detail: e.detail, createdAt: iso(e.created_at)}));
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
  /**
   * What an assistant needs to have items of the plan run: the permission to start, and the one to accept when that
   * follows by itself. A plan whose room accepts reviewed work, or with a lead, accepts it without the owner, and running items
   * accepts a proposal that waits.
   */
  private async needsToRun(c: PoolClient, room: Row, plan: Row, runs = true) {
    needs('start_plans');
    if (runs && (plan.lead_id || (plan.reviewer_id && !plan.confirmed) || await this.acceptsReviewed(c, room, plan) || (plan.planning_item_id && ((await this.work.item(c, String(plan.planning_item_id), false)).pending as Row | null)?.kind === 'review_proposal'))) needs('accept_work');
  }
  private open(plan: Row) {
    if (plan.state === 'stopped') throw new DomainError('work_plan_stopped', 409);
  }
  private async count(c: PoolClient, plan: Row) {
    return Number((await c.query<{n: string}>('SELECT count(*)::text AS n FROM work_plan_items WHERE plan_id=$1', [plan.id])).rows[0]!.n);
  }

  async create(roomId: string, raw: z.input<typeof WorkPlanCreate>) {
    const input = WorkPlanCreate.parse(raw);
    return this.store.transaction(async c => {
      const room = await this.store.room(c, roomId, true);
      if (room.status !== 'active') throw new DomainError('room_not_active', 409);
      const limits = WorkPlanLimits.parse(input.limits);
      planLimitsWithin(limits);
      if (room.mode !== 'collaborative') throw new DomainError('work_needs_collaborative_room', 409);
      const {participantId, reviewerId, messageIds, attachmentIds} = input.planner;
      if (reviewerId === participantId) throw new DomainError('work_role_conflict', 409);
      for (const id of [participantId, reviewerId]) await this.work.planParticipant(c, roomId, id);
      let decisions: string[] = [];
      if (input.previousPlanId) {
        const previous = (await c.query<Row>('SELECT * FROM work_plans WHERE id=$1 AND room_id=$2', [input.previousPlanId, roomId])).rows[0];
        if (!previous?.exploring || previous.state !== 'completed' || !input.goal) throw new DomainError('work_plan_not_complete', 409);
        const ids = this.workItemIds(previous.references as References, await this.items(c, previous.id));
        const notes = (await c.query<{note: string; by: string | null}>(`SELECT detail->>'note' AS note,assistant->>'name' AS by
          FROM work_events WHERE work_item_id=ANY($1::uuid[]) AND type='note' ORDER BY created_at`, [ids])).rows;
        decisions = [...previous.decisions as string[], marked(textBy(previous) ?? null, String(previous.goal)), ...notes.map(n => marked(n.by, n.note))];
      }
      const refs: References = {messageIds, attachmentIds, planningItemIds: []};
      const plan = (await c.query<Row>('INSERT INTO work_plans(owner_id,room_id,title,goal,planner_id,"references",limits,assistant,reviewer_id,exploring,decisions) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *',
        [this.store.ownerId, roomId, input.title, input.goal, participantId, JSON.stringify(refs), JSON.stringify(limits), restamp(null, true), reviewerId, input.exploring ?? false, JSON.stringify(decisions)])).rows[0]!;
      await this.record(c, plan, 'created', {participantId, reviewerId});
      if (input.lead) await this.setLead(c, room, plan, input.lead);
      await this.startPlanning(c, room, plan, '');
      return this.view(c, plan);
    });
  }
  /** Starts a planning work item for the plan's planner. Caller holds the room lock and the plan row. */
  private async startPlanning(c: PoolClient, room: Row, plan: Row, note: string) {
    if (!plan.planner_id) throw new DomainError('work_plan_no_planner', 409);
    const handle = (await c.query<{handle: string}>('SELECT handle FROM room_participants WHERE id=$1', [plan.planner_id])).rows[0]?.handle ?? 'planner';
    const brief = [plan.goal ? String(plan.goal) : 'The goal is in the plan document attached to this work item.',
      plan.exploring ? 'Find and compare options against the owner’s priorities. Leave the choice to the owner. Further rounds of comparison are normal.' : '',
      (plan.decisions as string[]).length ? 'Earlier goals and answers, as context only. Keep decisions unless the owner changed them.\n' + (plan.decisions as string[]).join('\n') : '',
    ].filter(Boolean).join('\n\n');
    if (brief.length > 20000) throw new DomainError('work_plan_context_too_long', 409);
    await this.openPlanning(c, room, plan, {title: `Plan: ${plan.title}`, brief, carry: note ? says('The owner asks for a revision:\n', note) : '', textBy: textBy(plan)});
    await this.say(c, plan, note ? `${who()} asked @${handle} to revise the proposed items.` : `@${handle} is planning the work items.`);
  }
  /** Gives the plan's maker and reviewer a planning work item: for the plan itself, or for a change of it. Returns its id. */
  async openPlanning(c: PoolClient, room: Row, plan: Row, input: {title: string; brief: string; carry: string; textBy: string | null; questions?: readonly string[]}) {
    const refs = (plan.references ?? {}) as References;
    const row = await this.work.createPlanning(c, room, {...input, title: input.title.slice(0, 200), ref: String(plan.ref), plannerId: String(plan.planner_id), reviewerId: plan.reviewer_id as string | null, messageIds: refs.messageIds ?? [], attachmentIds: refs.attachmentIds ?? []});
    const next = {...refs, planningItemIds: [...refs.planningItemIds ?? [], String(row.id)]};
    await c.query('UPDATE work_plans SET planning_item_id=$2,"references"=$3,updated_at=now() WHERE id=$1', [plan.id, row.id, JSON.stringify(next)]);
    Object.assign(plan, {planning_item_id: row.id, references: next});
    return String(row.id);
  }
  async list(roomId: string) {
    const rows = (await this.store.pool.query<Row>('SELECT * FROM work_plans WHERE owner_id=$1 AND room_id=$2 ORDER BY created_at DESC LIMIT 50', [this.store.ownerId, roomId])).rows;
    return Promise.all(rows.map(r => this.view(null, r)));
  }
  /**
   * Plans of the workspace that need the owner: paused, with a proposal or a split to review, or with
   * items blocked by an item that ended without being accepted.
   */
  async waiting() {
    const rows = (await this.store.pool.query<Row>(`SELECT p.* FROM work_plans p LEFT JOIN work_items w ON w.id=p.planning_item_id WHERE p.owner_id=$1 AND ($2::uuid[] IS NULL OR p.room_id=ANY($2))
      AND (p.state IN ('paused','running','done') OR w.state IN ('waiting_for_you','ready_for_you')) ORDER BY p.updated_at DESC LIMIT 100`, [this.store.ownerId, visibleRooms()])).rows;
    return (await Promise.all(rows.map(r => this.view(null, r)))).filter(v => v.waitingFor).slice(0, 50);
  }
  async get(id: string) {
    const row = (await this.store.pool.query<Row>('SELECT * FROM work_plans WHERE id=$1 AND owner_id=$2', [id, this.store.ownerId])).rows[0];
    if (!row) throw new DomainError('work_plan_not_found', 404);
    return this.view(null, row);
  }
  private async finalApproval(c: PoolClient, plan: Row, required: boolean) {
    ownerOnly('choose final plan approval');
    await c.query('UPDATE work_plans SET final_approval=$2 WHERE id=$1', [plan.id, required]);
    plan.final_approval = required;
  }
  /** Changes the plan's settings. */
  async update(id: string, change: {finalApproval?: boolean | undefined; lead?: {participantId: string; integration: string} | null | undefined; checksNotRequired?: string[] | undefined}) {
    return this.locked(id, async (c, room, plan) => {
      if (change.checksNotRequired !== undefined) ownerOnly('change which checks are required');
      // Beyond a draft, a lead lets work be accepted without the owner.
      if (plan.state !== 'draft' && change.lead !== undefined) needs('accept_work');
      this.open(plan);
      await this.record(c, plan, 'changed', change);
      await this.touch(c, 'work_plans', plan, Boolean(change.lead?.integration));
      if (change.finalApproval !== undefined) await this.finalApproval(c, plan, change.finalApproval);
      if (change.lead !== undefined) await this.setLead(c, room, plan, change.lead);
      // Q2: check names the plan's items do not require; an item already waiting for the owner shows the change when it is read.
      if (change.checksNotRequired !== undefined) {
        await c.query('UPDATE work_plans SET checks_not_required=$2::jsonb,updated_at=now() WHERE id=$1', [plan.id, JSON.stringify(change.checksNotRequired)]);
        await this.say(c, plan, change.checksNotRequired.length ? `the owner set these external checks as not required for its items: ${change.checksNotRequired.map(n => publicText(n, 200)).join(', ')}.` : 'the owner cleared the plan’s optional checks. Room and item settings still apply.');
      }
    });
  }
  async addItem(id: string, spec: WorkItemInput) {
    return this.locked(id, async (c, room, plan) => {
      this.open(plan);
      if (plan.reviewer_id && !plan.confirmed) throw new DomainError('work_plan_review_required', 409);
      if (await this.count(c, plan) >= WORK_PLAN_MAX_ITEMS) throw new DomainError('work_plan_full', 409);
      limitsWithin(room, spec);
      await this.work.validate(c, room, spec);
      const position = Number((await c.query<{n: number}>('SELECT coalesce(max(position),0)+1 AS n FROM work_plan_items WHERE plan_id=$1', [plan.id])).rows[0]!.n);
      await c.query('INSERT INTO work_plan_items(plan_id,position,spec,assistant) VALUES ($1,$2,$3,$4)', [plan.id, position, JSON.stringify(spec), restamp(null, true)]);
      const event = await this.record(c, plan, 'item_added', {title: spec.title});
      await this.moved(c, plan);
      if (plan.state !== 'draft') await recordDecision(c,plan,'plan',event,'Added to scope: '+spec.title,spec.brief);
      await this.touch(c, 'work_plans', plan, false);
    });
  }
  /** Changes an item that has not started: its content, its selection, its dependencies, or whether it is independent. */
  async updateItem(id: string, itemId: string, change: {spec?: WorkItemInput | undefined; selected?: boolean | undefined; dependsOn?: string[] | undefined; independent?: boolean | undefined; milestone?: string | null | undefined; waitForMe?: boolean | undefined}) {
    return this.locked(id, async (c, room, plan) => {
      this.open(plan);
      if (plan.reviewer_id && !plan.confirmed) throw new DomainError('work_plan_review_required', 409);
      const item = await this.item(c, plan, itemId);
      // Beyond a draft, selecting an item starts it, and changing or unselecting a selected one changes what runs.
      if (plan.state !== 'draft' && (item.selected || change.selected !== undefined)) await this.needsToRun(c, room, plan, change.selected !== false);
      if (change.spec) limitsWithin(room, change.spec, item.spec as WorkItemInput);
      const event = await this.record(c, plan, 'item_changed', {itemId, title: (change.spec ?? item.spec as WorkItemInput).title, fields: Object.keys(change).filter(k => change[k as keyof typeof change] !== undefined)});
      await this.touch(c, 'work_plan_items', item, Boolean(change.spec || change.milestone));
      if (change.spec || change.dependsOn || change.independent !== undefined) await this.moved(c, plan);
      const previous = item.spec as WorkItemInput;
      const revised = change.spec;
      const scope = [
        revised && revised.title !== previous.title && 'Renamed to '+revised.title,
        revised && revised.brief !== previous.brief && revised.brief,
        revised && JSON.stringify(revised.acceptance) !== JSON.stringify(previous.acceptance) && 'Acceptance: '+revised.acceptance.join(', '),
        change.selected !== undefined && change.selected !== item.selected && (change.selected ? 'Selected' : 'Unselected')
      ].filter(Boolean);
      if (plan.state !== 'draft' && scope.length) await recordDecision(c,plan,'plan',event,'Changed scope: '+previous.title,scope.join(' — '));
      // A milestone can be set until the item ends: it applies when the item is accepted (P10).
      if (change.milestone !== undefined) {
        if (item.work_item_id && !OPEN.includes(String((await c.query<Row>('SELECT state FROM work_items WHERE id=$1', [item.work_item_id])).rows[0]?.state))) throw new DomainError('work_plan_item_ended', 409);
        // The owner's milestone: a revision by the planner keeps the item.
        await c.query('UPDATE work_plan_items SET milestone=$2,wait_for_me=$3,edited=true WHERE id=$1', [item.id, change.milestone || null, change.waitForMe ?? (item.milestone ? item.wait_for_me : !plan.reviewer_id)]);
        if (Object.keys(change).every(k => k === 'milestone' || k === 'waitForMe' || change[k as keyof typeof change] === undefined)) return;
      }
      if (item.work_item_id) throw new DomainError('work_plan_item_started', 409);
      // A changed item is the owner's: a revision by the planner keeps it.
      if (change.spec) { await this.work.validate(c, room, change.spec); await c.query('UPDATE work_plan_items SET spec=$2,edited=true WHERE id=$1', [item.id, JSON.stringify(change.spec)]); }
      if (change.dependsOn) {
        const items = await this.items(c, plan.id);
        if (change.dependsOn.some(d => d === item.id || !items.some(i => i.id === d))) throw new DomainError('work_plan_dependency_invalid', 409);
        await c.query('UPDATE work_plan_items SET depends_on=$2,edited=true WHERE id=$1', [item.id, JSON.stringify(change.dependsOn)]);
      }
      if (change.independent !== undefined) await c.query('UPDATE work_plan_items SET independent=$2,edited=true WHERE id=$1', [item.id, change.independent]);
      if (change.selected !== undefined) await c.query('UPDATE work_plan_items SET selected=$2 WHERE id=$1', [item.id, change.selected]);
      // Dependencies, order and selection together must leave no item waiting in a circle.
      await this.checkCycle(c, plan);
      // Selecting an item in a done or completed plan reopens it: it runs again under the same completion policy.
      if (change.selected && ['done', 'completed'].includes(String(plan.state))) {
        await this.say(c, plan, `${who()} selected ${named(await this.itemCode(c, plan, item), (item.spec as {title: string}).title)}. The plan runs again and completes once every selected item is completed and any requested final approval is given.`);
        await this.set(c, plan, 'running');
      }
      await this.advance(c, room, plan);
    });
  }
  /**
   * Runs an item again that ended without being accepted (stopped or failed): its earlier work item stays in the
   * history, and the item is selected afresh, so the owner can change its agents first and its dependants wait for it.
   */
  async rerunItem(id: string, itemId: string, agents: {makerId?: string | undefined; reviewerIds?: string[] | undefined} = {}) {
    return this.locked(id, async (c, room, plan) => {
      this.open(plan);
      const item = await this.item(c, plan, itemId);
      const state = item.work_item_id ? String((await c.query<Row>('SELECT state FROM work_items WHERE id=$1', [item.work_item_id])).rows[0]?.state) : null;
      await this.needsToRun(c, room, plan);
      if (!state || !['stopped', 'failed'].includes(state)) throw new DomainError('work_plan_item_not_ended', 409);
      await this.record(c, plan, 'item_rerun', {itemId, title: (item.spec as WorkItemInput).title, ...agents});
      await this.touch(c, 'work_plan_items', item, false);
      if (agents.makerId || agents.reviewerIds) {
        const spec = {...item.spec as WorkItemInput, ...agents.makerId ? {makerId: agents.makerId} : {}, ...agents.reviewerIds ? {reviewerIds: agents.reviewerIds} : {}};
        await this.work.validate(c, room, spec);
        await c.query('UPDATE work_plan_items SET spec=$2,edited=true WHERE id=$1', [item.id, JSON.stringify(spec)]);
      }
      await c.query('UPDATE work_plan_items SET work_item_id=NULL,selected=true,waived=false WHERE id=$1', [item.id]);
      await this.say(c, plan, `${who()} runs ${named(await this.itemCode(c, plan, item), (item.spec as {title: string}).title)} again.`);
      // Running it again answers the pause its end caused, so the plan goes on.
      if (plan.state !== 'running') await this.set(c, plan, 'running');
      await this.advance(c, room, plan);
    });
  }
  async removeItem(id: string, itemId: string) {
    return this.locked(id, async (c, room, plan) => {
      this.open(plan);
      if (plan.reviewer_id && !plan.confirmed) throw new DomainError('work_plan_review_required', 409);
      const item = await this.item(c, plan, itemId);
      // Beyond a draft, removing an item that a selected one waits for lets that one start.
      if (plan.state !== 'draft' && (item.selected || (await this.items(c, plan.id)).some(i => i.selected && (i.depends_on as string[]).includes(itemId)))) needs('start_plans');
      if (item.work_item_id) throw new DomainError('work_plan_item_started', 409);
      const title = (item.spec as WorkItemInput).title;
      const event = await this.record(c, plan, 'item_removed', {itemId, title});
      await this.moved(c, plan);
      if (plan.state !== 'draft') await recordDecision(c,plan,'plan',event,'Removed from scope',title);
      await this.touch(c, 'work_plans', plan, false);
      await c.query('DELETE FROM work_plan_items WHERE id=$1', [item.id]);
      await this.forget(c, plan, [String(item.id)]);
      await this.advance(c, room, plan);
    });
  }
  /** Removes deleted items from the other items' dependencies. */
  async forget(c: PoolClient, plan: Row, ids: string[]) {
    if (!ids.length) return;
    await c.query(`UPDATE work_plan_items SET depends_on=(SELECT coalesce(jsonb_agg(d),'[]'::jsonb) FROM jsonb_array_elements(depends_on) d WHERE NOT (d #>> '{}' = ANY($2::text[])))
      WHERE plan_id=$1 AND depends_on ?| $2::text[]`, [plan.id, ids]);
  }
  /**
   * Selects items and runs the plan: every selected item whose turn has come starts now. A paused
   * plan keeps its pause: the items are selected and start when the owner resumes.
   */
  async start(id: string, itemIds: string[], decisionId?: string, finalApproval?: boolean) {
    return this.locked(id, async (c, room, plan) => {
      await this.needsToRun(c, room, plan);
      if (plan.reviewer_id && !plan.confirmed) {
        const planning = await this.work.item(c, String(plan.planning_item_id));
        if (plan.state !== 'draft' || !decisionId || !plan.goal_page || planning.state !== 'waiting_for_you' ||
          (planning.pending as Row | null)?.kind !== 'confirm_goal') throw new DomainError('work_plan_review_required', 409);
        checkDecision(planning, decisionId);
        const items = await this.items(c, plan.id);
        if (items.length !== itemIds.length || !items.every(i => itemIds.includes(String(i.id)))) throw new DomainError('work_plan_review_required', 409);
        const confirmed = {version: 1, goal: plan.goal, page: plan.goal_page, limits: plan.limits};
        await c.query('UPDATE work_plans SET confirmed=$2 WHERE id=$1', [plan.id, JSON.stringify(confirmed)]);
        await this.record(c, plan, 'confirmed', confirmed);
        await this.work.decideIn(c, room, planning, 'accept', '');
      } else if (decisionId) {
        const planning = plan.planning_item_id ? await this.work.item(c, String(plan.planning_item_id)) : null;
        if (!planning || (planning.pending as Row | null)?.kind !== 'review_proposal' || plan.state === 'paused') {
          throw new DomainError('decision_closed_or_changed', 409);
        }
        checkDecision(planning, decisionId);
      }
      this.open(plan);
      this.store.refreshProject(room, true);
      const additions:string[] = [];
      for (const itemId of itemIds) {
        const item = await this.item(c, plan, itemId);
        if (plan.state !== 'draft' && !item.selected && !item.work_item_id) additions.push((item.spec as WorkItemInput).title);
        if (!item.work_item_id) await c.query('UPDATE work_plan_items SET selected=true WHERE id=$1', [item.id]);
      }
      await this.checkCycle(c, plan);
      const selected = (await this.items(c, plan.id)).filter(i => i.selected && !i.work_item_id).length;
      // A completed plan stays completed unless something new is selected.
      if (plan.state === 'completed' && !selected) return;
      if (finalApproval !== undefined) await this.finalApproval(c, plan, finalApproval);
      const event = await this.record(c, plan, 'started', {itemIds, finalApproval});
      if (additions.length) await recordDecision(c,plan,'plan',event,'Expanded the plan',additions.join(', '));
      if (plan.state === 'paused') { await this.say(c, plan, `${who()} selected ${selected} item${selected === 1 ? '' : 's'}. The plan is paused; they start when it is resumed.`); return; }
      await this.say(c, plan, `${who()} selected ${selected} item${selected === 1 ? '' : 's'} to run. Each starts when the owner accepts the one before, or as soon as its dependencies are accepted when it can run independently.`);
      await this.set(c, plan, 'running');
      await this.advance(c, room, plan);
      // Record the owner's proposal decision before releasing the room lock or returning the plan.
      if (plan.state === 'running' && plan.planning_item_id) {
        const planning = await this.work.item(c, String(plan.planning_item_id));
        if (planning.state === 'waiting_for_you' && (planning.pending as Row | null)?.kind === 'review_proposal') {
          await this.work.decideIn(c, room, planning, 'accept', '');
        }
      }
    });
  }
  /**
   * Whether a milestone pause is due for its default, checked again under the lock: still the same kind of pause,
   * a room that decides, the time passed, and no revision the owner asked for.
   */
  private async milestoneDue(c: PoolClient, plan: Row) {
    if (plan.reviewer_id || plan.state !== 'paused' || plan.lead_ask || (plan.briefing as {reason?: string} | null)?.reason !== 'plan_milestone' || !plan.paused_at) return false;
    const room = (await c.query<Row>('SELECT decide_after_minutes,status FROM rooms WHERE id=$1', [plan.room_id])).rows[0];
    if (room?.status !== 'active' || room.decide_after_minutes === null || room.decide_after_minutes === undefined) return false;
    if (Date.now() - new Date(iso(plan.paused_at)).getTime() < Number(room.decide_after_minutes) * 60_000) return false;
    return !await this.revising(c, plan);
  }
  /** Whether the planner is revising the plan at the owner's request. */
  private async revising(c: PoolClient, plan: Row) {
    return Boolean(plan.planning_item_id && (await c.query(`SELECT 1 FROM work_items WHERE id=$1 AND state IN ('queued','working','waiting_for_agent')`, [plan.planning_item_id])).rowCount);
  }
  /** P10: continues each plan of this owner paused at a milestone for longer than its room's time. */
  async takeDefaults() {
    const due = (await this.store.pool.query<{id: string}>(`SELECT p.id FROM work_plans p JOIN rooms r ON r.id=p.room_id
      WHERE r.owner_id=$1 AND p.state='paused' AND p.reviewer_id IS NULL AND p.lead_ask IS NULL AND p.briefing->>'reason'='plan_milestone' AND r.status='active'
        AND r.decide_after_minutes IS NOT NULL AND p.paused_at <= now() - make_interval(mins => r.decide_after_minutes)`, [this.store.ownerId])).rows;
    for (const {id} of due) await this.control(id, 'resume', true).catch(error => { if (!(error instanceof DomainError)) throw error; });
  }
  async control(id: string, action: 'pause' | 'resume' | 'stop' | 'accept', byDefault = false, decisionId?: string, stopReason?: string) {
    return this.locked(id, async (c, room, plan) => {
      checkDecision(plan, decisionId);
      // A default is taken only while the plan still waits at the milestone it was due for.
      if (byDefault && !await this.milestoneDue(c, plan)) return;
      const minutes = byDefault && plan.paused_at ? Math.round((Date.now() - new Date(iso(plan.paused_at)).getTime()) / 60_000) : 0;
      this.open(plan);
      if (action === 'resume') needs('start_plans');
      if (action === 'accept') needs('accept_work');
      if (!byDefault) await this.record(c, plan, {pause: 'paused', resume: 'resumed', stop: 'stopped', accept: 'accepted'}[action], action === 'stop' && stopReason ? {reason:stopReason} : {});
      await closeAdvice(c, plan.decision_id, byDefault ? 'automatic resume' : action, '', !byDefault);
      if (action === 'accept') {
        // A plan held for explicit approval must still have every selected item completed.
        const items = await this.items(c, plan.id);
        if (plan.state !== 'done' || !this.complete(items, this.outcomes(items, this.scheduleOf(items).blocked))) throw new DomainError('work_plan_not_complete', 409);
        await this.set(c, plan, 'completed', null, null, {actor:decidedBy()});
        await this.say(c, plan, `accepted by ${who()}. The plan is completed.`);
      } else if (action === 'stop') {
        if (plan.reviewer_id && !plan.confirmed) {
          const planning = await this.work.item(c, String(plan.planning_item_id));
          if (OPEN.includes(String(planning.state))) await this.work.decideIn(c, room, planning, 'stop', stopReason ?? '');
        }
        await this.set(c, plan, 'stopped', null, null, {actor:decidedBy(),reason:stopReason});
        await this.release(c, plan);
        await this.changes.stop(c, plan);
        // Items already running continue; one held for its turn is among them (P10).
        await this.releaseHeld(c, room, plan);
        await this.say(c, plan, `stopped by ${who()}. No further items start; items already running continue until the owner stops or accepts them.`);
      } else if (action === 'pause') {
        if (plan.state !== 'running') throw new DomainError('work_plan_not_running', 409);
        await this.pause(c, plan, `Paused by ${who()}. Resume to start the next selected items when their turn comes.`, {reason: 'plan_paused', by: assistant()?.name});
      } else {
        if (plan.state !== 'paused') throw new DomainError('work_plan_not_paused', 409);
        // Items that ended without being accepted no longer hold their dependants; continuing after a milestone
        // only continues: what ended meanwhile is decided when the plan pauses for it.
        const milestone = (plan.briefing as {reason?: string} | null)?.reason === 'plan_milestone';
        const leadPause = ['plan_lead_ask', 'plan_lead_cannot_start'].includes(String((plan.briefing as {reason?: string} | null)?.reason));
        const waived = milestone || leadPause ? 0 : (await c.query<Row>(`UPDATE work_plan_items pi SET waived=true FROM work_items w WHERE w.id=pi.work_item_id AND pi.plan_id=$1 AND NOT pi.waived AND w.state IN ('stopped','failed') RETURNING pi.id`, [plan.id])).rowCount ?? 0;
        const asked = plan.lead_ask as LeadAsk | null;
        if (asked) {
          await c.query('UPDATE work_plans SET lead_ask=NULL WHERE id=$1', [plan.id]);
          plan.lead_ask = null;
          if (asked.itemId) await this.work.escalateFromLead(c, asked.itemId);
        }
        await this.say(c, plan, `${byDefault ? `no answer after ${minutes} minutes at the milestone, so Synauta continued the plan, as the room's settings allow. Pause it to stop the next items.` : milestone ? `continued by ${who()} after the milestone.` : asked ? `resumed by ${who()} without answering the lead's question.` : `resumed by ${who()}.`}${waived ? ` Items that waited for work that ended without being accepted now go on without it.` : ''}`);
        await this.continueRunning(c, room, plan);
      }
    });
  }
  /** The plan runs again: turns that waited for it start, then the lead, a milestone or the next items. */
  private async continueRunning(c: PoolClient, room: Row, plan: Row) {
    await this.set(c, plan, 'running');
    await this.restartHeld(c, room, plan);
    // A held turn that still may not start pauses the plan again, through its own copy of the row.
    Object.assign(plan, (await c.query<Row>('SELECT decision_id,state,pending,briefing,paused_at,pauses FROM work_plans WHERE id=$1', [plan.id])).rows[0]);
    if (plan.state !== 'running') return;
    // Work accepted while the plan was paused goes to the lead; a milestone reached meanwhile is shown now.
    if (await this.nextLead(c, room, String(plan.id))) return;
    if (await this.milestone(c, plan)) return;
    await this.advance(c, room, plan);
  }
  /** Asks the planner to propose the items again, with the owner's note (P1), or for a reviewed change once work runs. */
  async revise(id: string, note: string, decisionId?: string) {
    return this.locked(id, async (c, room, plan) => {
      if (!plan.reviewer_id) checkDecision(plan, decisionId);
      this.open(plan);
      if (plan.reviewer_id && plan.confirmed) { await this.ownerAsks(c, room, plan, note); return; }
      if (!plan.planner_id) throw new DomainError('work_plan_no_planner', 409);
      const event = await this.record(c, plan, 'revision_asked', {note});
      await recordDecision(c,plan,'plan',event,'Requested plan changes',note);
      const planning = plan.planning_item_id ? await this.work.item(c, String(plan.planning_item_id)) : null;
      if (planning && OPEN.includes(String(planning.state))) {
        if (plan.reviewer_id) checkDecision(planning, decisionId);
        if (planning.state !== 'waiting_for_you') throw new DomainError('work_plan_planning_active', 409);
        await this.work.decideIn(c, room, planning, 'send_back', note);
        return;
      }
      await closeAdvice(c, plan.decision_id, 'revise', note);
      // Revision leaves a milestone paused. The old resume button must still expire.
      await c.query('UPDATE work_plans SET decision_id=gen_random_uuid() WHERE id=$1', [plan.id]);
      await this.startPlanning(c, room, plan, note);
    });
  }

  /** The owner, or an assistant, asks for a change of a running plan. `workItemId`: the accepted item whose result they comment on. */
  async ownerAsks(c: PoolClient, room: Row, plan: Row, note: string, workItemId?: string) {
    for (const id of [plan.planner_id, plan.reviewer_id]) await this.work.planParticipant(c, String(plan.room_id), String(id), 'plan-changes');
    const about = workItemId ? (await this.items(c, plan.id)).find(i => i.work_item_id === workItemId) : undefined;
    await this.changes.ask(c, room, plan, {reason: note, items: about ? [String(about.id)] : [], evidence: note}, {participantId: null, ...workItemId ? {sourceItemId: workItemId} : {}});
  }
  /** After a change was asked for or decided: a finished plan with new work runs again, and the items whose turn has come start. */
  async goOn(c: PoolClient, room: Row, planId: unknown) {
    const plan = await this.plan(c, String(planId));
    if (['done', 'completed'].includes(String(plan.state)) && (await this.items(c, plan.id)).some(i => i.selected && !i.work_item_id)) await this.set(c, plan, 'running');
    if (plan.state === 'paused' && (plan.briefing as {reason?: string} | null)?.reason === 'plan_limit' && !(await this.left(c, plan)).timeStop) await this.continueRunning(c, room, plan);
    else await this.advance(c, room, plan);
  }

  /** Starts every selected item whose turn has come. Caller holds the room lock and the plan row. */
  private async advance(c: PoolClient, room: Row, plan: Row) {
    // An item held while another worked goes first once the place is free (P10).
    if (await this.releaseHeld(c, room, plan)) return;
    if (plan.state !== 'running') return;
    for (;;) {
      // While the lead integrates accepted work, the next items wait for it (P10).
      if (await this.leadOpen(c, plan)) return;
      const items = await this.items(c, plan.id);
      const {startable, blocked} = this.scheduleOf(items, await this.keepsGoing(c, room, plan));
      const selected = items.filter(required);
      if (!startable.length) {
        if (items.some(i => i.work_item_id && !i.waits && OPEN.includes(String(i.item_state))) || await this.changes.undecided(c, plan.id)) return;
        if (selected.some(i => blocked.has(String(i.id)))) {
          const ended = items.filter(i => i.work_item_id && ['stopped', 'failed'].includes(String(i.item_state)) && !i.waived);
          const titles = selected.filter(i => blocked.has(String(i.id))).map(itemLabel);
          const first = ended[0], circle = selected.some(i => blocked.get(String(i.id)) === CIRCLE);
          await this.pause(c, plan, `${first ? `${quoted(String(first.item_title))} ended as ${first.item_state}. ` : ''}${titles.length} item${titles.length === 1 ? '' : 's'} cannot start: ${titles.slice(0, 5).map(quoted).join(', ')}. ${circle ? 'Some wait for each other in a circle: change their dependencies or order, or unselect one. ' : ''}Resume to let ${titles.length === 1 ? 'it' : 'them'} go on without the ended work, change ${titles.length === 1 ? 'its' : 'their'} dependencies, or stop the plan.`,
            {reason: 'plan_blocked', ended: ended.map(i => ({title: String(i.item_title), state: String(i.item_state)})), blocked: titles, circle});
          return;
        }
        const left = items.length - selected.length;
        const outcomes = this.outcomes(items, blocked);
        if (this.complete(items, outcomes) && !plan.final_approval) {
          if (plan.lead_ask || (plan.planning_item_id && (await c.query('SELECT 1 FROM work_items WHERE id=$1 AND state=ANY($2::text[])', [plan.planning_item_id, OPEN])).rowCount)) return;
          await this.set(c, plan, 'completed');
          await this.say(c, plan, 'every selected item is completed. The plan is completed.');
          return;
        }
        await this.set(c, plan, 'done');
        const unmet = items.filter(i => requiredLeaf(i) && outcomes.get(String(i.id)) !== 'completed').map(i => quoted(String(i.item_title)));
        if (!unmet.length) await this.record(c, plan, 'asked', {reason: 'Accept the completed plan'});
        await this.say(c, plan, `all selected items have ended. ${unmet.length ? `${unmet.length} ended unmet: ${unmet.slice(0, 5).join(', ')}${unmet.length > 5 ? ', …' : ''}. The plan cannot complete with them; add items for what is left, or stop the plan.` : 'Every one is completed: accept the plan to complete it.'}${left ? ` ${left} proposed item${left === 1 ? ' is' : 's are'} not selected. Only selected work counts toward completion.` : ''}`);
        return;
      }
      // No new item starts once the plan's time is used up (P5). A used-up cost limit holds only an item whose
      // first agent is metered: its first turn refuses to start below.
      const {timeStop} = await this.left(c, plan);
      if (timeStop) { await this.limitReached(c, plan, timeStop); return; }
      const next = items.find(i => i.id === startable[0])!;
      if (next.work_item_id) {
        // What a change made it wait for is accepted: the started item goes on.
        await this.work.resumeHeld(c, room, String(next.work_item_id));
        Object.assign(plan, await this.plan(c, String(plan.id)));
        if (plan.state !== 'running' || (await this.items(c, plan.id)).some(i => i.id === next.id && i.waits)) return;
        continue;
      }
      const spec = WorkItemCreate.parse(next.spec);
      const number = selected.indexOf(next) + 1;
      // A failed start leaves no partial work item behind.
      await c.query('SAVEPOINT work_plan_item');
      let started: Row;
      try { started = await this.work.createIn(c, room, spec, true, String(plan.id), String(next.ref), textBy(next)); }
      catch (error) {
        if (!(error instanceof DomainError)) throw error;
        await c.query('ROLLBACK TO SAVEPOINT work_plan_item');
        const left = error.code === 'work_plan_allowance_used_up' ? await this.left(c, plan) : null;
        const stop = left ? left.timeStop ?? left.costStop : null;
        if (stop) { await this.limitReached(c, plan, stop); return; }
        await this.pause(c, plan, `${quoted(itemLabel(next))} could not start (${error.code}). Check its roles and agents, then resume the plan.`, {reason: 'plan_item_cannot_start', item: itemLabel(next), number, code: error.code});
        return;
      }
      await c.query('RELEASE SAVEPOINT work_plan_item');
      await c.query('UPDATE work_plan_items SET work_item_id=$2 WHERE id=$1', [next.id, started.id]);
      await this.say(c, plan, `item ${number} of ${selected.length} started: ${quoted(itemLabel(next))}.`);
      // The new item may already have ended (for example, out of allowance at once): look again.
    }
  }
  /** Called when a work item ends. Caller holds the room lock. */
  async afterItem(c: PoolClient, item: Row) {
    if (item.playbook === 'lead') { await this.leadEnded(c, item); return; }
    if (item.playbook === 'plan') {
      await this.changes.ended(c, item);
      // The last selected item may have finished while this revision was open.
      // A planner has no work_plan_items row and ending it never selects new work.
      const plan = (await c.query<Row>("SELECT * FROM work_plans WHERE planning_item_id=$1 AND state='running' FOR UPDATE", [item.id])).rows[0];
      if (plan) {
        const items = await this.items(c, plan.id);
        if (this.complete(items, this.outcomes(items, this.scheduleOf(items).blocked))) {
          await this.advance(c, await this.store.room(c, String(plan.room_id)), plan);
        }
      }
      return;
    }
    const link = (await c.query<Row>('SELECT plan_id,waived,milestone FROM work_plan_items WHERE work_item_id=$1', [item.id])).rows[0];
    if (!link) return;
    const plan = await this.plan(c, String(link.plan_id));
    if (plan.state !== 'running') {
      // A paused plan starts no new items, but one held for the one-at-a-time place was already running (P10).
      await this.releaseHeld(c, await this.store.room(c, String(plan.room_id)), plan);
      return;
    }
    const items = await this.items(c, plan.id);
    if (item.state !== 'accepted' && !link.waived) {
      const {blocked} = this.scheduleOf(items);
      const held = items.filter(i => blocked.has(String(i.id)) && i.selected).length;
      await this.say(c, plan, `${named(await this.work.code(c, item), String(item.title))} ended as ${item.state}.${held ? ` ${held} item${held === 1 ? ' that depends' : 's that depend'} on it wait${held === 1 ? 's' : ''}; other items go on.` : ''}`);
    }
    const room = await this.store.room(c, String(plan.room_id));
    // An item held while this one worked goes on first: it was already running, so a milestone does not hold it (P10).
    if (await this.releaseHeld(c, room, plan)) {
      // Going on may have stopped it for the owner again and paused the plan: read the plan again.
      Object.assign(plan, await this.plan(c, String(plan.id)));
      if (plan.state !== 'running') return;
    }
    // Accepted work goes to the plan's lead first; a milestone waits until the lead has integrated it (P10).
    if (await this.nextLead(c, room, String(plan.id))) return;
    // A milestone: the plan pauses for the owner to try the result (P10). Running items go on.
    if (await this.milestone(c, plan)) return;
    await this.advance(c, room, plan);
  }

  // P10: the plan's lead.

  /** Sets or removes the plan's lead. Work accepted before is not handed to a new lead. */
  private async setLead(c: PoolClient, room: Row, plan: Row, lead: {participantId: string; integration: string} | null) {
    if (lead) {
      if (room.mode !== 'collaborative') throw new DomainError('work_needs_collaborative_room', 409);
      await this.work.participant(c, String(room.id), lead.participantId, 'lead');
    }
    const refs = (plan.references ?? {}) as References;
    const changed = String(plan.lead_id ?? '') !== String(lead?.participantId ?? '');
    // A new lead is handed only work accepted after it; the same lead keeps what it has not seen yet.
    const accepted = changed ? (await this.items(c, plan.id)).filter(i => i.item_state === 'accepted').map(i => String(i.id)) : [];
    const next = {...refs, leadDone: [...new Set([...refs.leadDone ?? [], ...accepted])]};
    await c.query('UPDATE work_plans SET lead_id=$2,integration=$3,"references"=$4,updated_at=now() WHERE id=$1', [plan.id, lead?.participantId ?? null, lead?.integration ?? '', JSON.stringify(next)]);
    Object.assign(plan, {lead_id: lead?.participantId ?? null, integration: lead?.integration ?? '', references: next});
    // Items out of rounds and a question of the former lead go to the owner; its open turn no longer counts.
    if (changed) await this.release(c, plan);
    if (!lead) { if (changed) await this.say(c, plan, `${who()} removed the plan's lead. Accepted work is no longer integrated by an agent.`); return; }
    const handle = (await c.query<{handle: string}>('SELECT handle FROM room_participants WHERE id=$1', [lead.participantId])).rows[0]?.handle ?? 'lead';
    await this.say(c, plan, `${changed ? `${who()} made @${handle} the plan's lead.` : `${who()} changed how the lead integrates accepted work.`} After each accepted item the lead integrates it${lead.integration && !assistant() ? ` (${lead.integration.slice(0, 200)})` : ''}, turns findings that still need work into new items and settles items that run out of rounds; it asks the owner only what only the owner can decide.`);
  }
  /** Whether a plan item's plan has a lead (P10). */
  async hasLead(c: PoolClient, workItemId: unknown) {
    return Boolean((await c.query('SELECT 1 FROM work_plan_items pi JOIN work_plans p ON p.id=pi.plan_id WHERE pi.work_item_id=$1 AND p.lead_id IS NOT NULL', [workItemId])).rowCount);
  }
  /**
   * Whether an item out of review rounds goes to the plan's lead (P10): once per item, in a plan with a lead.
   * Returns the plan's id; the caller parks the item and calls nextLead.
   */
  async leadSettles(c: PoolClient, item: Row) {
    const plan = (await c.query<Row>('SELECT p.* FROM work_plan_items pi JOIN work_plans p ON p.id=pi.plan_id WHERE pi.work_item_id=$1 FOR UPDATE OF p', [item.id])).rows[0];
    if (!plan?.lead_id || ['stopped', 'completed'].includes(String(plan.state))) return null;
    const refs = (plan.references ?? {}) as References;
    if ((refs.settled ?? []).includes(String(item.id))) return null;
    await c.query('UPDATE work_plans SET "references"=$2 WHERE id=$1', [plan.id, JSON.stringify({...refs, settled: [...refs.settled ?? [], String(item.id)]})]);
    return String(plan.id);
  }
  /**
   * Gives what waits for a lead that no longer leads to the owner (P10): items out of rounds, the lead's
   * question, and its open turn, which is stopped.
   */
  private async release(c: PoolClient, plan: Row) {
    const parked = (await c.query<{id: string}>(`SELECT w.id FROM work_plan_items pi JOIN work_items w ON w.id=pi.work_item_id WHERE pi.plan_id=$1 AND w.state='waiting_for_agent' AND w.pending->>'kind'='with_lead'`, [plan.id])).rows;
    for (const p of parked) await this.work.escalateFromLead(c, p.id);
    const refs = (plan.references ?? {}) as References;
    if (refs.answer) { const next = {...refs}; delete next.answer; await c.query('UPDATE work_plans SET "references"=$2 WHERE id=$1', [plan.id, JSON.stringify(next)]); plan.references = next; }
    const open = refs.leadItemIds?.length ? (await c.query<{id: string}>('SELECT id FROM work_items WHERE id=ANY($1::uuid[]) AND state=ANY($2::text[])', [refs.leadItemIds, OPEN])).rows : [];
    for (const o of open) await this.work.stopIn(c, o.id);
    if (plan.lead_ask && plan.state === 'paused') {
      await c.query('UPDATE work_plans SET lead_ask=NULL WHERE id=$1', [plan.id]);
      plan.lead_ask = null;
      await this.set(c, plan, 'paused', 'The lead that asked no longer leads the plan. Resume the plan to continue.', plan.briefing as StoredBriefingValue | null);
    }
  }
  private async leadOpen(c: PoolClient, plan: Row) {
    const ids = ((plan.references ?? {}) as References).leadItemIds ?? [];
    return ids.length > 0 && Boolean((await c.query('SELECT 1 FROM work_items WHERE id=ANY($1::uuid[]) AND state=ANY($2::text[])', [ids, OPEN])).rowCount);
  }
  /**
   * Calls the plan's lead when it has something to do and no lead turn is open (P10): first an item out of
   * rounds, which holds its maker; then the items accepted since the lead last looked. Returns whether a
   * lead turn is open, so the plan waits for it.
   */
  async nextLead(c: PoolClient, room: Row, planId: string): Promise<boolean> {
    const plan = await this.plan(c, planId);
    if (!plan.lead_id || ['stopped', 'completed'].includes(String(plan.state))) { if (!plan.lead_id || plan.state === 'stopped') await this.release(c, plan); return false; }
    if (await this.leadOpen(c, plan)) return true;
    // The lead does not take turns while the owner holds the plan; it goes on when the plan resumes.
    if (plan.state === 'paused') return false;
    const refs = (plan.references ?? {}) as References;
    // First the owner's answer, then an item out of rounds, which holds its maker, then accepted work.
    if (refs.answer) {
      const {answer, ...rest} = refs;
      return this.startLead(c, room, plan, {reason: 'owner_answered', itemId: answer.itemId, itemTitle: answer.itemTitle}, answer.carry, [], rest);
    }
    const stuck = (await c.query<Row>(`SELECT w.id,work_code(w.room_id,w.ref)||' '||w.title AS title FROM work_plan_items pi JOIN work_items w ON w.id=pi.work_item_id WHERE pi.plan_id=$1 AND w.state='waiting_for_agent' AND w.pending->>'kind'='with_lead' ORDER BY w.updated_at LIMIT 1`, [plan.id])).rows[0];
    if (stuck) return this.startLead(c, room, plan, {reason: 'out_of_rounds', itemId: String(stuck.id), itemTitle: String(stuck.title)}, '');
    const done = new Set(refs.leadDone ?? []);
    const accepted = (await this.items(c, plan.id)).filter(i => i.item_state === 'accepted' && !done.has(String(i.id)));
    if (!accepted.length) return false;
    return this.startLead(c, room, plan, {reason: 'accepted', itemId: null, itemTitle: accepted.map(i => String(i.item_title)).join(', ').slice(0, 200)}, '',
      accepted.map(i => String(i.work_item_id)), {...refs, leadDone: [...done, ...accepted.map(i => String(i.id))]});
  }
  /** What the latest reviews of work items said, for the lead's brief. */
  private async reviews(c: PoolClient, workItemIds: string[]) {
    // Each reviewer's latest verdict, and the latest outputs of the maker and the finish.
    const rows = (await c.query<Row>(`SELECT DISTINCT ON (w.work_item_id,w.stage,CASE WHEN w.stage='review' THEN w.participant_id END) work_code(i.room_id,i.ref)||' '||i.title AS title,w.stage,w.result FROM work_turns w JOIN work_items i ON i.id=w.work_item_id
      WHERE w.work_item_id=ANY($1::uuid[]) AND w.state='done' AND (w.stage='review' AND w.result->>'type'='verdict' OR w.stage IN ('make','finish') AND w.result->>'type'='ready_for_review')
      ORDER BY w.work_item_id,w.stage,CASE WHEN w.stage='review' THEN w.participant_id END,w.created_at DESC`, [workItemIds])).rows;
    const where = (o: {kind: string; url?: string; path?: string; repository?: string; branch?: string; commit?: string; label?: string; attachmentId?: string}) => o.url ?? o.path
      ?? (o.commit ? `${o.repository ?? ''}${o.branch ? ` ${o.branch}` : ''} @${o.commit}`.trim() : o.branch ? `${o.repository ?? ''} ${o.branch}`.trim() : o.label ?? (o.attachmentId ? `attachment ${o.attachmentId}` : o.kind));
    // Every item gets its share of the brief, so none is cut off.
    const share = Math.max(300, Math.floor(9000 / Math.max(1, rows.length)));
    return rows.map(r => {
      const v = r.result as {verdict?: string; summary?: string; findings?: {severity: string; description: string}[]; outputs?: Parameters<typeof where>[0][]};
      const outs = v.outputs?.length ? `\nOutputs: ${v.outputs.slice(0, 8).map(where).join('; ')}` : '';
      if (r.stage !== 'review') return `${quoted(String(r.title))} (${r.stage === 'finish' ? 'finish' : 'maker'}): ${String(v.summary ?? '').slice(0, 400)}${outs}`.slice(0, share);
      return `${quoted(String(r.title))} (review: ${v.verdict ?? 'reviewed'}): ${String(v.summary ?? '').slice(0, 600)}${v.findings?.length ? `\nFindings: ${v.findings.slice(0, 8).map(f => `[${f.severity}] ${f.description.slice(0, 200)}`).join('; ')}` : ''}${outs}`.slice(0, share);
    }).join('\n\n');
  }
  private async startLead(c: PoolClient, room: Row, plan: Row, call: LeadCall, carry: string, accepted: string[] = [], refsAfter: References = (plan.references ?? {}) as References) {
    const integration = String(plan.integration ?? '') || 'The plan gives no integration instruction: check that the accepted work fits together and is where the plan needs it.';
    const task = call.reason === 'accepted'
      ? [`Accepted: ${call.itemTitle}.`, `Integrate this work as the plan says: ${integration}`, 'Then read the reviews below: findings that still need work become new items ("items"); add only work the goal needs and that the plan does not already have.',
        await this.reviews(c, accepted)]
      : call.reason === 'out_of_rounds'
        ? [`${quoted(call.itemTitle)} ran out of review rounds: its maker and reviewer did not settle a finding.`, 'Read its latest review and the maker\'s work in the room. Give the maker "guidance" that settles the finding; it gets two more rounds. Leave guidance null when only the owner can decide, and ask.',
          await this.reviews(c, call.itemId ? [call.itemId] : [])]
        : [`The owner answered your question (below). Go on with it: integrate, add items${call.itemId ? `, or settle ${quoted(call.itemTitle)} with guidance for its maker` : ''} as it says.`];
    const brief = [`Goal of the plan:\n${String(plan.goal || plan.title).slice(0, 6000)}`, ...task.filter(Boolean),
      'Ask the owner ("ask") only what only the owner can decide, such as a choice between goals, money, or anything outside the room; the plan pauses for it. Do not publish, deploy to production, merge into a protected branch, delete data or message other people unless the owner\'s notes approve it. ' + NOT_APPROVAL].join('\n\n');
    await c.query('SAVEPOINT work_plan_lead');
    let row: Row;
    try {
      row = await this.work.createLead(c, room, {ref: String(plan.ref), title: `Lead: ${plan.title}`.slice(0, 200), brief, leadId: String(plan.lead_id), carry, textBy: textBy(plan), lead: {...call, planId: String(plan.id)}});
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      await c.query('ROLLBACK TO SAVEPOINT work_plan_lead');
      if (call.itemId && call.reason === 'out_of_rounds') { await this.work.escalateFromLead(c, call.itemId); return false; }
      // Accepted work or the owner's answer stays for the lead: the plan waits rather than go on without it.
      if (plan.state === 'running' || plan.state === 'done') await this.pause(c, plan, `The plan's lead could not take a turn (${error.code}). Check its agent and resume, or change the lead.`, {reason: 'plan_lead_cannot_start', code: error.code});
      return true;
    }
    await c.query('RELEASE SAVEPOINT work_plan_lead');
    // What the lead was handed is recorded only once its turn exists.
    const next = {...refsAfter, leadItemIds: [...refsAfter.leadItemIds ?? [], String(row.id)]};
    await c.query('UPDATE work_plans SET "references"=$2,updated_at=now() WHERE id=$1', [plan.id, JSON.stringify(next)]);
    plan.references = next;
    // The lead's item may already have ended (for example, it could not start).
    return OPEN.includes(String(row.state));
  }
  /** A lead turn ended (P10): an item it did not settle goes to the owner, and the plan moves on. */
  private async leadEnded(c: PoolClient, item: Row) {
    const call = ((item.references ?? {}) as {lead?: LeadCall & {planId: string}}).lead;
    if (!call) return;
    const plan = (await c.query<Row>('SELECT * FROM work_plans WHERE id=$1 FOR UPDATE', [call.planId])).rows[0];
    // An item the lead did not settle goes to the owner, unless the lead asked the owner about it.
    if (call.itemId && (plan?.lead_ask as LeadAsk | null)?.itemId !== call.itemId) await this.work.escalateFromLead(c, call.itemId);
    if (!plan || plan.state !== 'running') return;
    const room = await this.store.room(c, String(plan.room_id));
    if (await this.nextLead(c, room, String(plan.id))) return;
    if (await this.milestone(c, plan)) return;
    await this.advance(c, room, plan);
  }
  /** Checks a lead's result against the plan; the agent can correct it within its turn. */
  async checkLead(c: PoolClient, workItemId: string, result: Extract<TurnResultInput, {type: 'lead'}>) {
    const context = await this.planningContext(c, workItemId, 'lead');
    if (!context) throw new DomainError('not_a_work_plan_turn', 409);
    if (proposalProblem(result.items, {participants: context.participants, existing: context.items.map(i => i.id), room: context.room})) throw new DomainError('proposal_invalid', 409);
  }
  /**
   * Applies a lead's result (P10): new items join the plan selected, guidance settles the item out of rounds,
   * and a question pauses the plan for the owner. Caller holds the room lock; the plan moves on when the
   * lead's item ends.
   */
  async applyLead(c: PoolClient, room: Row, leadItem: Row, result: Extract<TurnResultInput, {type: 'lead'}>, participantId: string) {
    const call = ((leadItem.references ?? {}) as {lead?: LeadCall & {planId: string}}).lead;
    if (!call) return;
    const plan = (await c.query<Row>('SELECT * FROM work_plans WHERE id=$1 FOR UPDATE', [call.planId])).rows[0];
    if (!plan) return;
    const handle = (await c.query<{handle: string}>('SELECT handle FROM room_participants WHERE id=$1', [participantId])).rows[0]?.handle ?? 'lead';
    // A lead that no longer leads the plan, or whose turn was reassigned, changes nothing.
    if (String(plan.lead_id ?? '') !== participantId || String(leadItem.maker_id) !== participantId) { await this.say(c, plan, `@${handle} no longer leads the plan; its result was not applied.`); return; }
    let added: string[] = [], skipped: string[] = [];
    // In a reviewed plan the lead's new items are a change that the plan's maker and reviewer see first.
    if (result.items.length && !plan.confirmed && !['stopped', 'completed'].includes(String(plan.state))) {
      // An item whose prerequisite left the plan meanwhile is left out with what needs it; the rest run in dependency order.
      const ids = new Set((await this.items(c, plan.id)).map(i => String(i.id)));
      const {out: listed, skipped: gone} = await this.specs(c, plan.room_id, ordered(result.items.filter(i => i.dependsOn.every(d => ids.has(d) || result.items.some(x => x.key === d)))), result.items);
      gone.push(...result.items.filter(i => !listed.some(o => o.item === i) && !gone.includes(i.title)).map(i => i.title));
      const out = listed;
      const fits = out.slice(0, Math.max(0, WORK_PLAN_MAX_ITEMS - await this.count(c, plan)));
      const position = Number((await c.query<{n: number}>('SELECT coalesce(max(position),0)+1 AS n FROM work_plan_items WHERE plan_id=$1', [plan.id])).rows[0]!.n);
      await this.insert(c, plan, fits, position, 'lead', {selected: true});
      added = fits.map(f => f.item.title); skipped = [...gone, ...out.slice(fits.length).map(o => o.item.title)];
      // A completed plan has new work again.
      if (added.length && plan.state === 'done') await this.set(c, plan, 'running');
    } else if (plan.confirmed && !await this.changes.available(c, plan)) skipped = result.items.map(i => i.title);
    let settled = false;
    if (call.itemId && result.guidance) settled = await this.work.settleByLead(c, room, call.itemId, result.guidance);
    // A question about an item out of rounds keeps the item for the lead until the owner answers.
    const asking = Boolean(result.ask) && !['stopped', 'completed'].includes(String(plan.state)) && !plan.lead_ask;
    await this.say(c, plan, `the lead @${handle} ${call.itemId ? (settled ? `settled ${quoted(call.itemTitle)}` : asking ? `asks the owner about ${quoted(call.itemTitle)}` : `could not settle ${quoted(call.itemTitle)}; the owner decides`) : 'reported'}: ${result.summary.slice(0, 400)}${added.length ? ` Added ${added.length} item${added.length === 1 ? '' : 's'}: ${added.map(t => `"${t}"`).join(', ')}.` : ''}${skipped.length ? ` Left out because their roles are not available or the plan is full: ${skipped.map(t => `"${t}"`).join(', ')}.` : ''}`);
    if (asking && result.ask) {
      const ask: LeadAsk = {...result.ask, id: randomUUID(), itemId: settled ? null : call.itemId, itemTitle: call.itemTitle};
      await c.query('UPDATE work_plans SET lead_ask=$2 WHERE id=$1', [plan.id, JSON.stringify(ask)]);
      plan.lead_ask = ask;
      // A plan the owner already holds keeps its pause; the question shows with it.
      if (plan.state === 'paused') await this.say(c, plan, `the lead asks: ${result.ask.question}`);
      else await this.pause(c, plan, result.ask.question, {reason: 'plan_lead_ask', question: result.ask.question, options: result.ask.options, recommendation: result.ask.recommendation});
    }
  }
  /** The owner answers the lead's question (P10): the plan continues and the lead goes on with the answer. */
  async answer(id: string, note: string, questionId?: string, decisionId?: string) {
    return this.locked(id, async (c, room, plan) => {
      checkDecision(plan, decisionId);
      this.open(plan);
      const ask = plan.lead_ask as LeadAsk | null;
      if (!ask || plan.state !== 'paused') throw new DomainError('work_plan_no_question', 409);
      needs('start_plans');
      // An answer given to an earlier question does not answer this one.
      if (questionId && ask.id && questionId !== ask.id) throw new DomainError('work_plan_question_changed', 409);
      const event = await this.record(c, plan, 'answered', {note});
      await recordDecision(c,plan,'plan',event,'Answered: '+ask.question.slice(0,800),note);
      await closeAdvice(c, plan.decision_id, 'answer', note);
      const refs = {...(plan.references ?? {}) as References, answer: {carry: `The lead asked: ${ask.question}\n\n${says('The owner answered: ', note)}`.slice(0, 8000), itemId: ask.itemId ?? null, itemTitle: ask.itemTitle ?? ''}};
      await c.query('UPDATE work_plans SET lead_ask=NULL,"references"=$2 WHERE id=$1', [plan.id, JSON.stringify(refs)]);
      Object.assign(plan, {lead_ask: null, references: refs});
      await this.set(c, plan, 'running');
      await this.say(c, plan, `${who()} answered the lead: ${marked(assistant()?.name, note.slice(0, 400))}`);
      // The lead goes on with the answer as soon as its current turn, if any, ends.
      if (await this.nextLead(c, room, String(plan.id))) return;
      if (await this.milestone(c, plan)) return;
      await this.advance(c, room, plan);
    });
  }
  /** What a lead turn needs beyond the plan: how to integrate, and why it is called (P10). */
  async leadContext(c: PoolClient, workItemId: string) {
    const item = (await c.query<Row>('SELECT "references" FROM work_items WHERE id=$1', [workItemId])).rows[0];
    const call = ((item?.references ?? {}) as {lead?: LeadCall & {planId: string}}).lead;
    if (!call) return undefined;
    const plan = (await c.query<Row>('SELECT integration FROM work_plans WHERE id=$1', [call.planId])).rows[0];
    return {integration: String(plan?.integration ?? '').slice(0, 4000), reason: call.reason, itemTitle: call.itemTitle.slice(0, 200)};
  }

  /**
   * Pauses a running plan at the first accepted milestone the owner has not been shown, and marks it shown
   * (P10). Running items go on. Returns whether it paused.
   */
  private async milestone(c: PoolClient, plan: Row) {
    if (plan.state !== 'running') return false;
    const items = await this.items(c, plan.id);
    // A split reaches its milestone when its selected parts are complete.
    const outcomes = this.outcomes(items, new Map());
    for (const reached of items) {
      if (!reached.milestone || reached.milestone_at || outcomes.get(String(reached.id)) !== 'completed') continue;
      await c.query('UPDATE work_plan_items SET milestone_at=now() WHERE id=$1', [reached.id]);
      if (!reached.wait_for_me) {
        await this.say(c, plan, `${itemLabel(reached)} is ready to try. ${reached.milestone} Work continues.`);
        continue;
      }
      const next = items.filter(i => i.selected && !i.work_item_id).slice(0, 3).map(itemLabel);
      await this.pause(c, plan, String(reached.milestone), {reason: 'plan_milestone', item: itemLabel(reached), tryout: String(reached.milestone), next});
      return true;
    }
    return false;
  }

  // P1 planning and splitting.

  /** The plan a started work item belongs to, if any. */
  async planOf(c: PoolClient, workItemId: unknown) {
    return (await c.query<Row>('SELECT plan_id FROM work_plan_items WHERE work_item_id=$1', [workItemId])).rows[0]?.plan_id as string | undefined;
  }
  /** The room's participants as a planner sees them: who can take a work role. */
  async participants(c: PoolClient, roomId: unknown) {
    const rows = (await c.query<Row>(`SELECT p.id,p.handle,p.display_name,p.enabled,t.kind,t.enabled AS template_enabled,r.features AS runner_features,r.status AS runner_status FROM room_participants p JOIN participant_templates t ON t.id=p.template_id
      LEFT JOIN runners r ON 'runner:'||r.id::text=t.execution_target AND r.owner_id=t.owner_id WHERE p.room_id=$1 ORDER BY p.position`, [roomId])).rows;
    return rows.map(r => ({id: String(r.id), handle: String(r.handle), name: String(r.display_name).slice(0, 100), agent: r.kind === 'agent',
      canWork: r.kind === 'agent' && Boolean(r.enabled) && Boolean(r.template_enabled) && r.runner_status === 'active' && Array.isArray(r.runner_features) && r.runner_features.includes('dispatch')}));
  }
  /** Items a revision keeps: the owner's, edited, selected or started. */
  private kept(i: Row) {
    return i.origin !== 'planner' || Boolean(i.edited) || Boolean(i.selected) || Boolean(i.work_item_id);
  }
  /**
   * What a revision does to the plan's items. Proposed items the owner has not changed, selected or
   * started are replaced, except where a kept or newly proposed item depends on one: a new item with
   * the same key takes its place, otherwise it stays.
   */
  private revision(rows: Row[], proposed: Proposed[]) {
    const byId = new Map(rows.map(r => [String(r.id), r])), keys = new Set(proposed.map(p => p.key));
    const removable = new Set(rows.filter(r => !this.kept(r)).map(r => String(r.id)));
    const remap = new Map<string, string>(), preserve = new Set<string>();
    const queue: string[][] = [...rows.filter(r => !removable.has(String(r.id))).map(r => (r.depends_on as string[]) ?? []), ...proposed.map(p => p.dependsOn)];
    while (queue.length) for (const dep of queue.pop()!) {
      if (!removable.has(dep) || remap.has(dep) || preserve.has(dep)) continue;
      const key = byId.get(dep)!.key as string | null;
      if (key && keys.has(key)) remap.set(dep, key);
      else { preserve.add(dep); queue.push((byId.get(dep)!.depends_on as string[]) ?? []); }
    }
    return {remove: [...removable].filter(id => !preserve.has(id)), remap};
  }
  /** The plan's items after a revision or a split, for checking before anything changes. New items are `new:<key>`. */
  private simulate(rows: Row[], proposed: Proposed[], change: {remove?: string[]; remap?: Map<string, string>; split?: {original: Row}}) {
    const id = (dep: string) => change.remap?.has(dep) ? `new:${change.remap.get(dep)}` : proposed.some(p => p.key === dep) ? `new:${dep}` : dep;
    const remove = new Set(change.remove ?? []), original = change.split?.original;
    const items = rows.filter(r => !remove.has(String(r.id))).map(r => ({...asSchedule(r), dependsOn: asSchedule(r).dependsOn.map(id),
      ...original && r.id === original.id ? {replacedBy: proposed.map(p => `new:${p.key}`)} : {}}));
    const added = proposed.map((p): ScheduleItem => ({id: `new:${p.key}`, title: p.title, selected: original ? Boolean(original.selected) : false, started: false, state: null,
      dependsOn: [...original ? (original.depends_on as string[]) ?? [] : [], ...p.dependsOn.map(id)], independent: p.independent || Boolean(original?.independent), waived: false}));
    // A split's parts take the original's place in the order.
    if (original) { const at = items.findIndex(i => i.id === original.id) + 1; return [...items.slice(0, at), ...added, ...items.slice(at)]; }
    // A revised item takes the place of the removed item with its key; another new item goes just before
    // the first item that depends on it, or last. So the order still fits the dependencies.
    const byKey = new Map(added.map(a => [a.id.slice(4), a])), placed = new Set<string>();
    const order: ScheduleItem[] = rows.flatMap(r => {
      if (!remove.has(String(r.id))) return [items.find(i => i.id === String(r.id))!];
      const replacement = r.key ? byKey.get(String(r.key)) : undefined;
      if (!replacement || placed.has(replacement.id)) return [];
      placed.add(replacement.id); return [replacement];
    });
    // Other new items go last, in the planner's order. Old items keep their order among themselves; each new
    // item comes as early as what it waits for allows (an item replaced by a split stands for its parts), and
    // what a new item needs comes as early as that item would.
    order.push(...added.filter(a => !placed.has(a.id)));
    const byId = new Map(order.map(i => [i.id, i])), isNew = (i: string) => i.startsWith('new:'), olds = order.filter(i => !isNew(i.id));
    const expand = (id: string, seen = new Set<string>()): string[] => {
      const i = byId.get(id);
      if (!i) return [];
      if (!i.replacedBy?.length || seen.has(id)) return [id];
      seen.add(id);
      return [id, ...i.replacedBy.flatMap(r => expand(r, seen))];
    };
    // Waiting for one part of a split means coming after the whole split: its parts run one after another.
    const partOf = new Map(order.flatMap(i => (i.replacedBy ?? []).map(r => [r, i.id] as const)));
    const whole = (id: string): string => partOf.has(id) ? whole(partOf.get(id)!) : id;
    const waits = (i: ScheduleItem) => [...new Set(i.dependsOn.flatMap(d => [...expand(d), ...expand(whole(d))]))].filter(d => d !== i.id && byId.has(d));
    const after = new Map(olds.slice(1).map((i, n) => [i.id, olds[n]!.id]));
    const at = new Map(order.map((i, n) => [i.id, n])), rank = new Map(at);
    // An old item moves only to come before a new item that needs it, and then what it waits for moves with it.
    const pulled = () => new Set(olds.filter(i => rank.get(i.id)! < at.get(i.id)!).map(i => i.id));
    let needs = new Map<string, string[]>();
    for (let moved = new Set<string>(), again = true; again;) {
      needs = new Map(order.map(i => [i.id, waits(i).filter(d => isNew(d) || isNew(i.id) || moved.has(i.id))]));
      for (let changed = true; changed;) {
        changed = false;
        for (const i of order) for (const d of [...needs.get(i.id)!, ...after.has(i.id) ? [after.get(i.id)!] : []])
          if (rank.get(i.id)! < rank.get(d)!) { rank.set(d, rank.get(i.id)!); changed = true; }
      }
      const now = pulled();
      again = now.size > moved.size;
      moved = now;
    }
    const done = new Set<string>(), sorted: ScheduleItem[] = [];
    const ready = (i: ScheduleItem) => needs.get(i.id)!.every(d => done.has(d));
    const first = (list: ScheduleItem[]) => list.sort((x, y) => rank.get(x.id)! - rank.get(y.id)! || at.get(x.id)! - at.get(y.id)!)[0];
    while (sorted.length < order.length) {
      const rest = order.filter(i => !done.has(i.id));
      // What waits in a circle keeps the order; the cycle check refuses the change.
      const next = first(rest.filter(i => ready(i) && (!after.has(i.id) || done.has(after.get(i.id)!)))) ?? first(rest.filter(ready)) ?? rest[0]!;
      sorted.push(next); done.add(next.id);
    }
    return sorted;
  }
  /** The plan a planning or split turn works on, with the room's participants (P1). */
  async planningContext(c: PoolClient, workItemId: string, kind: 'planning' | 'split' | 'lead' | 'change') {
    const planId = kind === 'planning' || kind === 'change' ? (await c.query<Row>('SELECT id FROM work_plans WHERE planning_item_id=$1', [workItemId])).rows[0]?.id
      : kind === 'lead' ? (await c.query<Row>(`SELECT "references"->'lead'->>'planId' AS id FROM work_items WHERE id=$1`, [workItemId])).rows[0]?.id : await this.planOf(c, workItemId);
    if (!planId) return undefined;
    const plan = (await c.query<Row>('SELECT * FROM work_plans WHERE id=$1', [planId])).rows[0]!;
    const items = kind === 'planning' && plan.reviewer_id ? [] : await this.items(c, planId);
    const {blocked} = this.scheduleOf(items);
    const participants = (await this.participants(c, plan.room_id)).map(({id: _id, ...p}) => { void _id; return p; });
    const kept = kind === 'planning' ? items.filter(i => this.kept(i)) : items;
    return {goal: String(plan.goal).slice(0, 20000), participants: participants.slice(0, 64),
      items: items.slice(0, WORK_PLAN_MAX_ITEMS).map(i => ({id: String(i.id), ...i.key ? {key: String(i.key)} : {}, // A planner proposes some of these again, so its titles stay as they are.
        title: (kind === 'planning' && !this.kept(i) ? String((i.spec as {title: string}).title) : itemLabel(i)).slice(0, 200),
        status: i.work_item_id ? String(i.item_state) : !i.selected ? 'proposed' : blocked.has(String(i.id)) ? 'blocked' : 'selected', kept: kind !== 'planning' || this.kept(i), dependsOn: (i.depends_on as string[]) ?? []})),
      // A split keeps the original item in the plan, so its parts need room of their own; a lead adds to the plan.
      version: Number(plan.version), room: Math.max(0, Math.min(kind === 'lead' ? LEAD_MAX_ITEMS : WORK_PLAN_MAX_ITEMS, WORK_PLAN_MAX_ITEMS - kept.length))};
  }
  /** Checks a proposal or split against the room and the plan; the agent can correct it within its turn. */
  async checkProposal(c: PoolClient, workItemId: string, result: Extract<TurnResultInput, {type: 'proposal' | 'split'}>) {
    const context = await this.planningContext(c, workItemId, result.type === 'proposal' ? 'planning' : 'split');
    if (!context) throw new DomainError('not_a_work_plan_turn', 409);
    // New items may depend on any item of the plan; a revision keeps the ones they need.
    if (proposalProblem(result.items, {participants: context.participants, existing: context.items.map(i => i.id), room: WORK_PLAN_MAX_ITEMS})) throw new DomainError('proposal_invalid', 409);
    const source = (await c.query<Row>(result.type === 'proposal' ? 'SELECT id AS plan_id,reviewer_id FROM work_plans WHERE planning_item_id=$1' : 'SELECT plan_id FROM work_plan_items WHERE work_item_id=$1', [workItemId])).rows[0]!;
    if (result.type === 'proposal' && source.reviewer_id) {
      const problem = goalProblem(result);
      if (problem) throw new DomainError('proposal_invalid', 409, {problem});
    }
    const rows = await this.items(c, source.plan_id);
    // A new item cannot wait for the item it replaces: that item goes, and the wait would point at the new item itself.
    if (result.type === 'proposal' && result.items.some(p => p.dependsOn.some(d => rows.some(r => String(r.id) === d && r.key === p.key && !this.kept(r))))) throw new DomainError('proposal_invalid', 409);
    const after = result.type === 'proposal' ? this.simulate(rows, result.items, this.revision(rows, result.items))
      : this.simulate(rows, result.items, {split: {original: rows.find(r => r.work_item_id === workItemId)!}});
    if (after.length > WORK_PLAN_MAX_ITEMS || scheduleCycle(after)) throw new DomainError('proposal_invalid', 409);
  }
  /** Proposed items as plan item specs; an item whose roles are no longer available is left out. */
  async specs(c: PoolClient, roomId: unknown, items: Proposed[], all: Proposed[] = items) {
    const people = await this.participants(c, roomId);
    const id = (handle: string) => people.find(p => p.handle === handle && p.canWork)?.id;
    const out: {item: Proposed; spec: WorkItemInput}[] = [], skipped: string[] = [];
    for (const item of items) {
      const makerId = item.maker ? id(item.maker) : undefined, reviewerIds = item.reviewers.map(id);
      const spec = (!item.maker || makerId) && reviewerIds.every(Boolean) ? WorkItemCreate.safeParse({title: item.title, brief: item.brief, acceptance: item.acceptance,
        playbook: item.maker ? 'make_and_review' : 'review', ...makerId ? {makerId} : {}, reviewerIds, planFirst: item.planFirst, finishInstruction: item.finishInstruction, finishTarget: item.finishTarget}) : null;
      if (spec?.success) out.push({item, spec: spec.data}); else skipped.push(item.title);
    }
    // An item that depends on one left out is left out too: it must not run without its prerequisite.
    for (let changed = true; changed;) {
      changed = false;
      const gone = new Set(all.filter(i => !out.some(o => o.item === i)).map(i => i.key));
      for (const [n, o] of [...out.entries()].reverse()) if (o.item.dependsOn.some(d => gone.has(d))) { out.splice(n, 1); skipped.push(o.item.title); changed = true; }
    }
    return {out, skipped};
  }
  /** Inserts proposed items at a position and resolves their dependencies; returns their ids by key. */
  async insert(c: PoolClient, plan: Row, list: {item: Proposed; spec: WorkItemInput}[], position: number, origin: 'planner' | 'split' | 'lead', extra: {selected?: boolean; dependsOn?: string[]; independent?: boolean; remap?: Map<string, string>} = {}) {
    const ids = new Map<string, string>();
    for (const [n, {item, spec}] of list.entries()) {
      const row = (await c.query<{id: string}>('INSERT INTO work_plan_items(plan_id,position,spec,selected,independent,origin,key,milestone,wait_for_me) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id',
        [plan.id, position + n, JSON.stringify(spec), extra.selected ?? false, item.independent || Boolean(extra.independent), origin, item.key, item.milestone ?? null, item.waitForMe ?? !plan.reviewer_id])).rows[0]!;
      ids.set(item.key, row.id);
    }
    const resolve = (d: string) => ids.get(d) ?? (extra.remap?.has(d) ? ids.get(extra.remap.get(d)!) : undefined) ?? d;
    for (const {item} of list) {
      const deps = [...new Set([...extra.dependsOn ?? [], ...item.dependsOn.map(resolve)])];
      const known = (await c.query<{id: string}>('SELECT id::text FROM work_plan_items WHERE plan_id=$1 AND id::text=ANY($2::text[])', [plan.id, deps])).rows.map(r => r.id);
      await c.query('UPDATE work_plan_items SET depends_on=$2 WHERE id=$1', [ids.get(item.key), JSON.stringify(deps.filter(d => known.includes(d)))]);
    }
    return ids;
  }
  /** Points dependencies on one item at others instead. */
  private async rewire(c: PoolClient, plan: Row, from: string, to: string[]) {
    await c.query(`UPDATE work_plan_items SET depends_on=(SELECT coalesce(jsonb_agg(DISTINCT d),'[]'::jsonb) FROM (SELECT d FROM jsonb_array_elements(depends_on) d WHERE d #>> '{}' <> $2 UNION ALL SELECT to_jsonb(x) FROM unnest($3::text[]) x) s)
      WHERE plan_id=$1 AND depends_on ? $2`, [plan.id, from, to]);
  }
  /** The largest leading part of a proposal that can be added, with what it changes and the plan's order after it. */
  private async fit(c: PoolClient, plan: Row, rows: Row[], items: Proposed[]) {
    const ids = new Set(rows.map(r => String(r.id)));
    for (let take = items.slice(0, WORK_PLAN_MAX_ITEMS); ;) {
      const {out} = await this.specs(c, plan.room_id, take, items), added = out.map(o => o.item);
      const change = this.revision(rows, added);
      // The plan changed after the proposal was checked: an item whose prerequisite is gone, or that would wait for
      // itself, is left out with what needs it.
      const stale = added.filter(a => a.dependsOn.some(d => change.remap.get(d) === a.key || (!ids.has(d) && !added.some(x => x.key === d))));
      if (stale.length) { take = take.filter(t => !stale.includes(t)); continue; }
      const order = this.simulate(rows, added, change);
      if (!take.length || (order.length <= WORK_PLAN_MAX_ITEMS && !scheduleCycle(order))) return {out, ...change, order};
      take = take.slice(0, -1);
    }
  }
  /**
   * Writes a planner's proposal into its plan. Proposed items the owner has not changed, selected or
   * started are replaced, except those that kept or new items depend on (see revision). Caller holds the room lock.
   */
  async applyProposal(c: PoolClient, planning: Row, result: Extract<TurnResultInput, {type: 'proposal'}>) {
    const plan = (await c.query<Row>('SELECT * FROM work_plans WHERE planning_item_id=$1 FOR UPDATE', [planning.id])).rows[0];
    if (!plan || plan.state === 'stopped') return;
    const rows = await this.items(c, plan.id);
    // What the revision keeps and replaces follows from the items that can really be added. Proposed items are
    // left out from the last while the plan would be too long or circular: it was checked whole, but roles may be gone.
    const {out, remove, remap, order} = await this.fit(c, plan, rows, result.items);
    const skipped = result.items.filter(i => !out.some(o => o.item === i)).map(i => i.title);
    if (plan.reviewer_id && skipped.length) return false;
    const position = Number((await c.query<{n: number}>('SELECT coalesce(max(position),0)+1 AS n FROM work_plan_items WHERE plan_id=$1', [plan.id])).rows[0]!.n);
    const ids = await this.insert(c, plan, out, position, 'planner', {remap});
    // Items that depended on a replaced item depend on its replacement (see revision).
    for (const [old, key] of remap) await this.rewire(c, plan, old, [ids.get(key)!]);
    if (remove.length) await c.query('DELETE FROM work_plan_items WHERE id=ANY($1::uuid[])', [remove]);
    // The new items take their places in the order (see simulate), so the order still fits the dependencies.
    for (const [n, i] of order.entries()) {
      const id = i.id.startsWith('new:') ? ids.get(i.id.slice(4)) : i.id;
      if (id) await c.query('UPDATE work_plan_items SET position=$2 WHERE id=$1', [id, n + 1]);
    }
    await this.forget(c, plan, remove);
    await c.query('UPDATE work_plans SET updated_at=now() WHERE id=$1', [plan.id]);
    if (plan.reviewer_id) {
      await c.query('UPDATE work_plans SET goal_page=$2 WHERE id=$1', [plan.id, JSON.stringify(result.goalPage)]);
      await this.say(c, plan, 'the reviewer approved the plan. Confirm the goal and budget to start work.');
      return true;
    }
    const kept = rows.length - remove.length;
    await this.say(c, plan, `the planner proposed ${out.length} item${out.length === 1 ? '' : 's'}${kept ? `; ${kept} existing item${kept === 1 ? ' is' : 's are'} kept` : ''}.${skipped.length ? ` Left out because their roles are no longer available, the plan is full or they no longer fit its dependencies: ${skipped.map(t => `"${t}"`).join(', ')}.` : ''} Review them, then select and start the ones to run.`);
  }

  /**
   * Replaces a plan item with new ones. They take its place in the order and its dependencies; the original stands for all
   * of them, so items that waited for it wait for every selected part. Caller holds the room lock. Returns their ids.
   */
  async replace(c: PoolClient, plan: Row, original: Row, out: {item: Proposed; spec: WorkItemInput}[]) {
    // Other new items may have moved it.
    const position = Number((await c.query<Row>('SELECT position FROM work_plan_items WHERE id=$1', [original.id])).rows[0]!.position);
    await c.query('UPDATE work_plan_items SET position=position+$3 WHERE plan_id=$1 AND position>$2', [plan.id, position, out.length]);
    const added = [...(await this.insert(c, plan, out, position + 1, 'split', {selected: Boolean(original.selected), dependsOn: (original.depends_on as string[]) ?? [], independent: Boolean(original.independent)})).values()];
    // The parts repeat the text of the item they come from.
    if (textBy(original)) await c.query('UPDATE work_plan_items SET assistant=$2 WHERE id=ANY($1::uuid[])', [added, JSON.stringify(original.assistant)]);
    await this.rewire(c, plan, String(original.id), added);
    await c.query('UPDATE work_plan_items SET waived=true,replaced_by=$2 WHERE id=$1', [original.id, JSON.stringify(added)]);
    return added;
  }
  /** The owner approved a split in a plan without a reviewer. Caller holds the room lock. */
  async approveSplit(c: PoolClient, workItem: Row, result: Extract<TurnResultInput, {type: 'split'}>) {
    const plan = await this.plan(c, String(await this.planOf(c, workItem.id)));
    // The plan may have changed while the split waited: refuse a split whose dependencies or roles are gone.
    await this.checkProposal(c, String(workItem.id), result).catch(error => { throw error instanceof DomainError ? new DomainError('split_out_of_date', 409) : error; });
    const {out, skipped} = await this.specs(c, plan.room_id, result.items);
    if (!out.length || skipped.length) throw new DomainError('split_out_of_date', 409);
    const items = await this.items(c, plan.id);
    // The original stays in the plan: the parts need room beside everything there now, owner additions included.
    if (items.length + out.length > WORK_PLAN_MAX_ITEMS) throw new DomainError('work_plan_full', 409);
    const added = await this.replace(c, plan, items.find(i => i.work_item_id === workItem.id)!, out);
    // The parts' dependencies may have changed since the maker proposed them.
    await this.checkCycle(c, plan);
    await this.moved(c, plan);
    const parts = (await this.items(c, plan.id)).filter(i => added.includes(String(i.id))).map(i => quoted(itemLabel(i)));
    await this.say(c, plan, `${who()} approved splitting ${named(await this.work.code(c, workItem), String(workItem.title))} into ${out.length} items: ${parts.join(', ')}.`);
    return added;
  }
}

/** Proposed items with each one after the items it depends on among them, otherwise in the given order. */
function ordered(items: Proposed[]) {
  const out: Proposed[] = [], placed = new Set<string>(), keys = new Set(items.map(i => i.key));
  while (out.length < items.length) {
    const next = items.find(i => !placed.has(i.key) && i.dependsOn.every(d => !keys.has(d) || placed.has(d))) ?? items.find(i => !placed.has(i.key))!;
    out.push(next); placed.add(next.key);
  }
  return out;
}

/** A plan item row as the scheduler sees it. */
function asSchedule(i: Row): ScheduleItem {
  const started = Boolean(i.work_item_id) && !i.waits;
  return {id: String(i.id), title: itemLabel(i), selected: Boolean(i.selected), started,
    // A held item leaves its place in the order, unless its turn still runs.
    held: Boolean(i.held) && (!started || (i.item_state === 'queued' && Boolean(i.item_has_next))),
    state: started ? String(i.item_state) : null, dependsOn: (i.depends_on as string[] | null) ?? [], independent: Boolean(i.independent), waived: Boolean(i.waived),
    replacedBy: (i.replaced_by as string[] | null) ?? []};
}
