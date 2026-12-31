// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.6: a plan changes while it runs. An agent in its turn, or the owner, asks with a reason. The plan maker writes only
// the change and the plan reviewer reviews only the change, as turns of a planning work item. The server decides from the
// fields it touches whether the owner must agree. Only the items it is about and what depends on them wait. A turn that
// already runs is never cancelled: its result is kept and is used, or its item starts over, once the change is decided.
import type { Pool, PoolClient } from 'pg';
import type { z } from '@hono/zod-openapi';
import type { PlanChangeRequest } from '@synauta/contracts';
import { CHANGE_QUESTIONS, type DecisionCard, type GoalPage, goalPageProblem, PlanChange, type PlanChangePart, type PlanChangeView, planTarget, type ProposedItem, proposalProblem, type TurnResultInput, WORK_PLAN_MAX_ITEMS, WorkItemCreate, type WorkItemInput, WorkPlanLimits } from '@synauta/contracts';
import { actorOf, assistant, marked, needs, stamp, who } from './assistant.js';
import { authorized } from './authorization.js';
import { builtInLanguage } from './briefing.js';
import { DomainError } from './errors.js';
import { recordDecision } from './milestones.js';
import { itemLabel, type WorkPlanStore } from './work-plan-store.js';

type Row = Record<string, unknown>;
type Change = z.infer<typeof PlanChange>;
type Part = z.infer<typeof PlanChangePart>;
type Page = z.infer<typeof GoalPage>;
type Request = z.infer<typeof PlanChangeRequest> & {split?: Proposed[]; add?: Proposed[]};
type Proposed = z.infer<typeof ProposedItem>;
/** `waits`: a started item got a new dependency, so its next turn waits for that. */
type Touched = {id: string; workItemId: string | null; what: 'changed' | 'depends' | 'removed' | 'split'; waits?: boolean};
type Refusal = {by: string; reason: string; recommendation: string};
/** What the change's work item does next: another planning turn with this carry, the review, the owner, or it ends. */
export type ChangeStep = {step: 'write' | 'review' | 'owner' | 'applied' | 'refused'; text: string};

const ENDED = ['accepted', 'stopped', 'failed'];
const UNDECIDED = ['queued', 'open'];
const iso = (v: unknown) => v instanceof Date ? v.toISOString() : String(v);
const criteria = (list: readonly string[]) => list.map((a, i) => `${i + 1}. ${a}`).join('\n');
const itemText = (s: WorkItemInput) => `${s.brief}${s.acceptance.length ? `\n\nAcceptance criteria:\n${criteria(s.acceptance)}` : ''}`;
const invalid = (problem: string) => new DomainError('change_invalid', 409, {problem});
const find = (rows: Row[], name: string) => rows.find(r => r.id === name || r.code === name) ?? rows.find(r => r.key === name);
const parked = (r: Row) => r.item_state === 'queued' && Boolean(r.item_has_next);
const notice = (parts: Part[]) => `The plan changed for this item. Its brief and criteria are up to date below; your earlier work is kept, so go on from it.\n\n${partsText(parts.filter(p => p.item))}`;
/** The goal page's fields, named as on the page. */
const PAGE: Record<keyof Page, string> = {outcomes: 'What you can use', excluded: 'Left out', decisions: 'Decisions for you', inputs: 'What to provide', signIns: 'Sign-ins', authorizations: 'Authorizations needed',
  personalTests: 'Tests on your phone or account', commands: 'Expected commands', time: 'Expected time', cost: 'Expected cost'};
const pageText = (page: Page, fields: (keyof Page)[]) => fields.map(f => {
  const value = page[f];
  return `${PAGE[f]}: ${typeof value === 'string' ? value : value.map(v => typeof v === 'string' ? v : `${v.use} (${v.deliveredBy.map(d => `${d.item}, criterion ${d.criterion}`).join('; ')})`).join('; ') || 'None'}`;
}).join('\n');
/** What only the owner decides comes first: the text can be cut. */
const partsText = (parts: Part[]) => [...parts].sort((a, b) => Number(Boolean(a.item)) - Number(Boolean(b.item))).map(p => `${p.item ? `${p.item}: ` : ''}${p.kind.replace('_', ' ')}${p.before ? `\nBefore: ${p.before}` : ''}${p.after ? `\n${p.before ? 'After: ' : ''}${p.after}` : ''}`).join('\n\n');

export class PlanChanges {
  constructor(readonly plans: WorkPlanStore) {}
  private get work() { return this.plans.work; }

  /** The undecided change that a planning work item writes, if it is one. */
  async of(c: Pool | PoolClient, workItemId: unknown) {
    return (await c.query<Row>("SELECT * FROM work_plan_changes WHERE work_item_id=$1 AND state='open'", [workItemId])).rows[0];
  }
  async undecided(c: PoolClient, planId: unknown) {
    return Boolean((await c.query("SELECT 1 FROM work_plan_changes WHERE plan_id=$1 AND state IN ('queued','open')", [planId])).rowCount);
  }
  /** Whether a plan takes reviewed changes: the owner confirmed it, and its maker and reviewer have connectors that know them. */
  async available(c: PoolClient, plan: Row | undefined) {
    if (!plan?.confirmed || !plan.reviewer_id || plan.state === 'stopped') return false;
    try { for (const id of [plan.planner_id, plan.reviewer_id]) await this.work.planParticipant(c, String(plan.room_id), String(id), 'plan-changes'); return true; }
    catch (error) { if (error instanceof DomainError) return false; throw error; }
  }
  /** The results that a turn of a change may end with. Once the owner decided to make it, nobody can refuse it. */
  allowed(change: Row, stage: unknown) {
    return [stage === 'review' ? 'verdict' : 'change', ...change.insisted ? [] : ['change_refused'], 'blocked', 'question'] as TurnResultInput['type'][];
  }

  /** The items that a change holds: those it names or touches that can still wait, and everything that depends on them. */
  private affected(rows: Row[], change: Row) {
    const ids = [...change.items as string[], ...(change.touched as Touched[]).map(t => t.id)], out = new Set<Row>();
    for (const id of ids) {
      const row = rows.find(r => r.id === id);
      if (!row || out.has(row)) continue;
      ids.push(...(row.replaced_by as string[] | null) ?? []);
      if (ENDED.includes(String(row.item_state)) || row.item_stage === 'finish') continue;
      out.add(row);
      ids.push(...rows.filter(r => (r.depends_on as string[]).includes(id)).map(r => String(r.id)));
    }
    return out;
  }
  /** Marks a plan's items for the schedule: `held` by an undecided change, or `waits` for a dependency they got after they started. */
  async mark(c: Pool | PoolClient, planId: unknown, rows: Row[]) {
    const changes = (await c.query<Row>("SELECT state,items,touched FROM work_plan_changes WHERE plan_id=$1 AND state IN ('queued','open','applied')", [planId])).rows;
    for (const change of changes) {
      if (change.state !== 'applied') { for (const row of this.affected(rows, change)) row.held = true; continue; }
      for (const t of change.touched as Touched[]) {
        const row = t.waits ? rows.find(r => r.id === t.id && r.work_item_id === t.workItemId) : undefined;
        if (!row || ENDED.includes(String(row.item_state)) || row.item_paused) continue;
        const met = (id: string): boolean => {
          const d = rows.find(r => r.id === id), into = (d?.replaced_by as string[] | null) ?? [];
          return !d || (into.length ? into.every(met) : d.item_state === 'accepted' || Boolean(d.waived));
        };
        row.unmet = !(row.depends_on as string[]).every(met);
        row.waits = parked(row);
      }
    }
    return rows;
  }
  /** Whether a started item's next step has to wait for a change, or for a dependency that a change gave it. */
  async holds(c: PoolClient, workItemId: unknown) {
    const planId = await this.plans.planOf(c, workItemId);
    const row = planId ? (await this.plans.items(c, planId)).find(r => r.work_item_id === workItemId) : undefined;
    return Boolean(row?.held || row?.unmet);
  }
  /** What a change did to an item after its turn began, so that the turn's result is not used as it is. */
  async since(c: PoolClient, turn: Row) {
    const rows = (await c.query<{touched: Touched[]; parts: Part[]}>("SELECT touched,parts FROM work_plan_changes WHERE state='applied' AND decided_at>$2 AND touched @> $1::jsonb ORDER BY decided_at DESC", [JSON.stringify([{workItemId: turn.work_item_id}]), turn.created_at])).rows;
    const row = rows.find(r => r.touched.some(t => t.workItemId === turn.work_item_id && t.what !== 'depends'));
    return row ? {what: row.touched.find(t => t.workItemId === turn.work_item_id)!.what, text: notice(row.parts)} : null;
  }

  /** Why a request cannot be made now, or null; and the refused request that it repeats. */
  private async request(c: PoolClient, plan: Row, request: Request, participantId: string | null) {
    const rows = await this.plans.items(c, plan.id), items: string[] = [];
    for (const name of request.items) {
      const row = find(rows, name);
      if (!row) throw invalid(`the plan has no item "${name}"`);
      if (!items.includes(String(row.id))) items.push(String(row.id));
    }
    const last = (await c.query<Row>(`SELECT * FROM work_plan_changes WHERE plan_id=$1 AND participant_id IS NOT DISTINCT FROM $2 AND items @> $3::jsonb AND items <@ $3::jsonb
      AND (items<>'[]' OR request->>'reason'=$4) ORDER BY created_at DESC LIMIT 1`, [plan.id, participantId, JSON.stringify(items), request.reason])).rows[0];
    if (last && participantId && last.state === 'declined' && last.repeats) throw invalid('the owner kept the plan after this change was refused twice');
    if (last && participantId && UNDECIDED.includes(String(last.state))) throw invalid('this change was already asked for and is not decided yet');
    const before = last?.request as Request | undefined;
    if (last?.state === 'refused' && (!request.evidence || [before?.reason, before?.evidence].includes(request.evidence))) throw invalid('this change was refused: ask once more only with "evidence" that is new');
    if (last?.state === 'refused' && before?.affectsGoal) request.affectsGoal = true;
    return {items, repeats: last?.state === 'refused' ? String(last.id) : null};
  }
  /** The request that a turn's result brings: asked for beside it, a maker's split, or a lead's new items. */
  private requestOf(result: TurnResultInput, own: string | undefined): Request | null {
    const asked = 'planChange' in result ? result.planChange : undefined;
    if (result.type === 'split') return {reason: result.reason, items: [own!], evidence: result.reason, split: result.items};
    if (result.type === 'lead' && result.items.length) return {...asked ?? {reason: result.summary.slice(0, 4000), items: [], evidence: result.summary.slice(0, 4000)}, add: result.items};
    // An agent that cannot go on without the change waits for it.
    return asked ? {...asked, items: [...asked.items, ...result.type === 'blocked' && own ? [own] : []]} : null;
  }
  private async source(c: PoolClient, workItemId: unknown) {
    const row = (await c.query<Row>(`SELECT p.id,pi.id AS own FROM work_items w LEFT JOIN work_plan_items pi ON pi.work_item_id=w.id JOIN work_plans p ON p.id=coalesce(pi.plan_id,(w."references"->'lead'->>'planId')::uuid) WHERE w.id=$1`, [workItemId])).rows[0];
    return row && {plan: await this.plans.plan(c, String(row.id)), own: row.own as string | undefined};
  }
  /** Whether an agent on this work item may ask for a change. */
  async offered(c: PoolClient, workItemId: unknown) { return this.available(c, (await this.source(c, workItemId))?.plan); }
  /** Checks an agent's request within its turn. */
  async checkRequest(c: PoolClient, workItemId: string, participantId: string, result: TurnResultInput) {
    const from = await this.source(c, workItemId), request = from && this.requestOf(result, from.own);
    const able = from && await this.available(c, from.plan);
    if (request && able) await this.request(c, from.plan, request, participantId);
    else if ('planChange' in result && result.planChange) throw new DomainError('result_not_allowed_for_stage', 409);
  }
  /** Takes the request that came with a result, when its turn has ended. Returns whether there is one now. */
  async take(c: PoolClient, room: Row, item: Row, turn: Row, result: TurnResultInput) {
    const from = await this.source(c, item.id), request = from && this.requestOf(result, from.own);
    if (!request || !await this.available(c, from.plan)) return false;
    try { await this.ask(c, room, from.plan, request, {participantId: String(turn.participant_id), sourceItemId: String(item.id)}); return true; }
    catch (error) {
      // The plan moved on since the turn checked it, for example the item it names is gone.
      if (!(error instanceof DomainError) || error.code !== 'change_invalid') throw error;
      await this.plans.say(c, from.plan, `a change that an agent asked for was not taken: ${(error.details as {problem: string}).problem}.`);
      return false;
    }
  }
  /** Records a request and starts it, or queues it behind the change that is open. Caller holds the room lock and the plan row. */
  async ask(c: PoolClient, room: Row, plan: Row, request: Request, from: {participantId: string | null; sourceItemId?: string}) {
    const {items, repeats} = await this.request(c, plan, request, from.participantId);
    // A split or a lead's items have no evidence besides their reason.
    if (!repeats && request.evidence === request.reason) delete request.evidence;
    await c.query('INSERT INTO work_plan_changes(plan_id,source_item_id,participant_id,assistant,request,items,repeats) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [plan.id, from.sourceItemId ?? null, from.participantId, from.participantId ? null : stamp(), JSON.stringify(request), JSON.stringify(items), repeats]);
    await this.plans.record(c, plan, 'change_asked', {reason: request.reason});
    const by = from.participantId ? `@${await this.handle(c, from.participantId)}` : who();
    await this.plans.say(c, plan, `${by} asks for a change of the plan: ${marked(from.participantId ? null : assistant()?.name, request.reason.slice(0, 600))} Only the items it affects wait.`);
    await this.hold(c, room, plan);
    await this.next(c, room, plan);
    await this.plans.goOn(c, room, plan.id);
  }
  private async handle(c: PoolClient, id: unknown) {
    return (await c.query<{handle: string}>('SELECT handle FROM room_participants WHERE id=$1', [id])).rows[0]?.handle ?? 'agent';
  }
  /** Takes back turns of held items that no agent started, and keeps what each undecided change made wait. */
  private async hold(c: PoolClient, room: Row, plan: Row) {
    const rows = await this.plans.items(c, plan.id);
    for (const r of rows) if (r.held && r.work_item_id) await this.work.park(c, room, String(r.work_item_id));
    for (const change of (await c.query<Row>("SELECT * FROM work_plan_changes WHERE plan_id=$1 AND state IN ('queued','open')", [plan.id])).rows)
      await c.query('UPDATE work_plan_changes SET waited=$2 WHERE id=$1', [change.id, JSON.stringify([...new Set([...change.waited as string[], ...[...this.affected(rows, change)].map(itemLabel)])])]);
  }
  /** Starts the oldest request once no other change is open. One whose maker or reviewer is not available stays queued. */
  async next(c: PoolClient, room: Row, plan: Row) {
    const change = (await c.query<Row>("SELECT * FROM work_plan_changes WHERE plan_id=$1 AND state IN ('queued','open') ORDER BY state='open' DESC,created_at LIMIT 1", [plan.id])).rows[0];
    if (!change || change.state === 'open' || !await this.available(c, plan)) return;
    const request = change.request as Request, rows = await this.plans.items(c, plan.id);
    const earlier = change.repeats ? (await c.query<Row>('SELECT refusals FROM work_plan_changes WHERE id=$1', [change.repeats])).rows[0]?.refusals as Refusal[] : [];
    const about = rows.filter(r => (change.items as string[]).includes(String(r.id)));
    const share = Math.floor(9000 / Math.max(1, about.length));
    const words = (text: string) => change.participant_id ? text : marked(actorOf(change).actor?.name, text);
    const brief = [`A change of the running plan, asked for by ${change.participant_id ? `@${await this.handle(c, change.participant_id)}` : actorOf(change).actor ? 'the assistant' : 'the owner'}:\n${words(request.reason)}`,
      request.evidence ? `${change.repeats ? 'New evidence, after an earlier refusal' : 'Evidence'}:\n${words(request.evidence)}` : '',
      ...earlier.map(r => `The earlier refusal:\n${r.reason}`),
      request.affectsGoal ? 'It was said to change the goal: the owner decides about it.' : '',
      request.split ? `The maker proposes these parts, as JSON:\n${JSON.stringify(request.split)}` : '', request.add ? `Proposed new items, as JSON:\n${JSON.stringify(request.add)}` : '',
      ...about.map(r => `${itemLabel(r)}${r.key ? ` (key ${r.key})` : ''} now:\n${itemText(r.spec as WorkItemInput)}`.slice(0, share)),
      'Change only what the request needs. Everything else in the plan stays as it is and goes on.', `Goal of the plan:\n${String(plan.goal)}`.slice(0, 3000), `Goal page:\n${JSON.stringify(plan.goal_page)}`.slice(0, 5000)].filter(Boolean).join('\n\n').slice(0, 20000);
    const item = await this.plans.openPlanning(c, room, plan, {title: `Plan change: ${plan.title}`, brief, carry: '', textBy: actorOf(change).actor?.name ?? null, questions: CHANGE_QUESTIONS});
    await c.query("UPDATE work_plan_changes SET state='open',work_item_id=$2 WHERE id=$1", [change.id, item]);
  }

  /** Whether the owner must agree: what the goal page names, the goal and the budget are the owner's, whatever the change is called. */
  private ownersPart(plan: Row, rows: Row[], change: Change, touched: Touched[]) {
    const names = ((plan.goal_page as Page | null)?.outcomes ?? []).flatMap(o => o.deliveredBy.map(d => d.item));
    const promised = rows.filter(r => names.includes(String(r.key))).map(r => String(r.id));
    for (const id of promised) promised.push(...(rows.find(r => r.id === id)?.replaced_by as string[] | null) ?? []);
    return Boolean(change.goal || change.goalPage || change.limits) || touched.some(t => promised.includes(t.id))
      // Removing what a promised item waits for changes that item's dependencies.
      || rows.some(r => promised.includes(String(r.id)) && touched.some(t => t.what === 'removed' && (r.depends_on as string[]).includes(t.id)));
  }
  /** Writes a change into the plan. Throws `change_invalid` with the reason; the caller rolls back. */
  private async write(c: PoolClient, plan: Row, change: Change) {
    const {plans} = this, rows = await plans.items(c, plan.id), parts: Part[] = [], touched: Touched[] = [], refs = plan.references as {removedItemIds?: string[]};
    const target = (name: string, removing = false) => {
      const row = find(rows, name);
      if (!row) throw invalid(`the plan has no item "${name}"`);
      if (touched.some(t => t.id === row.id)) throw invalid(`"${name}" is changed twice`);
      if (row.item_state === 'accepted' || row.item_stage === 'finish') throw invalid(`${itemLabel(row)} is accepted: add an item for what is still needed`);
      if ((row.replaced_by as string[]).length) throw invalid(`${itemLabel(row)} was split: change its parts`);
      if (!removing && ENDED.includes(String(row.item_state))) throw invalid(`${itemLabel(row)} has ended: remove it, or add an item`);
      return row;
    };
    const touch = (row: Row, what: Touched['what'], waits = false) => touched.push({id: String(row.id), workItemId: row.work_item_id as string | null, what, ...waits ? {waits} : {}});
    const removed = change.remove.map(name => { const row = target(name, true); touch(row, 'removed'); return row; });
    const participants = await plans.participants(c, plan.room_id), left = rows.filter(r => !removed.includes(r));
    const all = [...change.add, ...change.split.flatMap(s => s.into)], keys = new Set(all.map(i => i.key));
    if (keys.size < all.length) throw invalid('every new item needs its own key');
    /** Checks new items and names what they depend on by id. */
    const fresh = async (items: Proposed[], known: Row[]) => {
      const problem = proposalProblem(items, {participants, existing: known.flatMap(r => [r.id, r.code, r.key].filter(Boolean).map(String)), room: WORK_PLAN_MAX_ITEMS - left.length - all.length + items.length});
      if (problem) throw invalid(problem);
      const {out, skipped} = await plans.specs(c, plan.room_id, items.map(i => ({...i, dependsOn: i.dependsOn.map(d => items.some(x => x.key === d) ? d : String(find(known, d)!.id))})));
      if (skipped.length) throw invalid(`"${skipped[0]}" cannot be an item: check its text and roles`);
      return out;
    };
    const last = Math.max(0, ...rows.map(r => Number(r.position)));
    const added = await plans.insert(c, plan, await fresh(change.add, left), last + 1, 'planner', {selected: true});
    parts.push(...change.add.map(i => ({kind: 'added' as const, item: i.title, before: '', after: itemText(i as unknown as WorkItemInput)})));
    for (const u of change.update) {
      const row = target(u.item), item = itemLabel(row), old = row.spec as WorkItemInput, before = parts.length;
      const next = WorkItemCreate.safeParse({...old, ...u.title ? {title: u.title} : {}, ...u.brief ? {brief: u.brief} : {}, ...u.acceptance ? {acceptance: u.acceptance} : {}});
      if (!next.success) throw invalid(`${item}: ${next.error.issues[0]?.message}`);
      if (next.data.title !== old.title) parts.push({kind: 'title', item, before: old.title, after: next.data.title});
      if (next.data.brief !== old.brief) parts.push({kind: 'brief', item, before: old.brief, after: next.data.brief});
      if (JSON.stringify(next.data.acceptance) !== JSON.stringify(old.acceptance)) parts.push({kind: 'criteria', item, before: criteria(old.acceptance), after: criteria(next.data.acceptance)});
      const text = parts.length > before, deps = u.dependsOn && [...new Set(u.dependsOn.map(d => {
        const id = added.get(d) ?? find(left, d)?.id;
        if (!id || id === row.id) throw invalid(`${item} cannot depend on "${d}"`);
        return String(id);
      }))];
      const now = await plans.items(c, plan.id), labels = (ids: string[]) => ids.map(id => itemLabel(now.find(r => r.id === id)!)).join(', ') || 'Nothing';
      const moved = Boolean(deps && [...deps].sort().join() !== [...row.depends_on as string[]].sort().join());
      if (moved) parts.push({kind: 'dependencies', item, before: labels(row.depends_on as string[]), after: labels(deps!)});
      if (!text && !moved) continue;
      await c.query('UPDATE work_plan_items SET spec=$2,depends_on=$3 WHERE id=$1', [row.id, JSON.stringify(next.data), JSON.stringify(moved ? deps : row.depends_on)]);
      touch(row, text ? 'changed' : 'depends', moved && Boolean(row.work_item_id));
    }
    for (const s of change.split) {
      const row = target(s.item);
      if (s.into.some(i => i.key === row.key)) throw invalid(`"${row.key}" stays the key of the item that is split: give the part another key`);
      await plans.replace(c, plan, row, await fresh(s.into, left.filter(r => r !== row)));
      touch(row, 'split');
      parts.push({kind: 'split', item: itemLabel(row), before: '', after: s.into.map(i => `${i.title}\n${itemText(i as unknown as WorkItemInput)}`).join('\n\n')});
    }
    if (removed.length) {
      await c.query('DELETE FROM work_plan_items WHERE id=ANY($1::uuid[])', [removed.map(r => r.id)]);
      await plans.forget(c, plan, removed.map(r => String(r.id)));
      parts.push(...removed.map(r => ({kind: 'removed' as const, item: itemLabel(r), before: itemText(r.spec as WorkItemInput), after: ''})));
    }
    const after = await plans.items(c, plan.id), page = change.goalPage ?? plan.goal_page as Page | null;
    // A new page must fit whole; the page there now must still fit what this change touched.
    const broken = page && goalPageProblem(page, after.map(r => ({key: String(r.key), acceptance: (r.spec as WorkItemInput).acceptance})), change.goalPage ? undefined : new Set(touched.map(t => String(rows.find(r => r.id === t.id)!.key))));
    if (broken) throw invalid(`${broken}. Send the whole goalPage as it should be after the change`);
    const limits = change.limits && WorkPlanLimits.safeParse({...plan.limits as object, ...change.limits});
    if (limits && !limits.success) throw invalid(`limits: ${limits.error.issues[0]?.message}`);
    if (change.goal && change.goal !== plan.goal) parts.push({kind: 'goal', item: null, before: String(plan.goal), after: change.goal});
    const old = plan.goal_page as Page | null, next = change.goalPage;
    const fields = next ? (Object.keys(PAGE) as (keyof Page)[]).filter(f => !old || pageText(old, [f]) !== pageText(next, [f])) : [];
    if (fields.length) parts.push({kind: 'goal_page', item: null, before: old ? pageText(old, fields) : '', after: pageText(next!, fields)});
    if (limits?.success) { const budget = (l: z.infer<typeof WorkPlanLimits>) => `${Math.round(l.seconds / 360) / 10} h${l.costUsd == null ? '' : `, $${l.costUsd}`}`; parts.push({kind: 'budget', item: null, before: budget(WorkPlanLimits.parse(plan.limits)), after: budget(limits.data)}); }
    if (!parts.length) throw invalid('the change changes nothing');
    await this.order(c, after);
    await plans.checkCycle(c, plan, touched.filter(t => t.waits).map(t => t.id)).catch(error => { throw error instanceof DomainError ? invalid('its items would wait for each other in a circle') : error; });
    const confirmed = plan.confirmed as {version: number}, goals = change.goal || change.goalPage || limits;
    const now = {goal: change.goal ?? plan.goal, page, limits: limits?.data ?? plan.limits};
    await c.query('UPDATE work_plans SET goal=$2,goal_page=$3,limits=$4,confirmed=$5,"references"=$6,version=version+1,updated_at=now() WHERE id=$1', [plan.id, now.goal, JSON.stringify(now.page), JSON.stringify(now.limits),
      JSON.stringify(goals ? {version: confirmed.version + 1, ...now} : confirmed), JSON.stringify({...refs, removedItemIds: [...refs.removedItemIds ?? [], ...removed.flatMap(r => r.work_item_id ? [String(r.work_item_id)] : [])]})]);
    return {parts, touched, changesGoal: this.ownersPart(plan, rows, change, touched)};
  }
  /** Puts what an item waits for before it, a split's parts right after the item they replace, and leaves the rest in order. */
  private async order(c: PoolClient, rows: Row[]) {
    const whole = (id: string): string => { const parent = rows.find(r => (r.replaced_by as string[]).includes(id)); return parent ? whole(String(parent.id)) : id; };
    const seen = new Set<string>(), sorted: string[] = [];
    const place = (top: string) => {
      if (seen.has(top)) return;
      seen.add(top);
      const block = rows.filter(r => whole(String(r.id)) === top);
      for (const d of rows) if (block.some(r => (r.depends_on as string[]).includes(String(d.id)))) place(whole(String(d.id)));
      sorted.push(...block.map(r => String(r.id)));
    };
    for (const r of rows) place(whole(String(r.id)));
    for (const [n, id] of sorted.entries()) await c.query('UPDATE work_plan_items SET position=$2 WHERE id=$1', [id, n + 1]);
  }
  /** Writes a change and takes it back: what it would do, or why it cannot be made. */
  private async rehearse(c: PoolClient, plan: Row, change: Change) {
    await c.query('SAVEPOINT plan_change');
    try { return await this.write(c, plan, change); }
    finally { await c.query('ROLLBACK TO SAVEPOINT plan_change'); }
  }
  /** Checks a written change within its turn. One for an older version goes back to its maker with what moved instead. */
  async checkChange(c: PoolClient, workItemId: string, change: Change) {
    const row = await this.of(c, workItemId), plan = row && await this.plans.plan(c, String(row.plan_id));
    if (!plan) throw new DomainError('work_turn_closed', 409);
    if (change.baseVersion > Number(plan.version)) throw invalid(`the plan is at version ${plan.version}`);
    if (change.baseVersion === Number(plan.version)) await this.rehearse(c, plan, change);
  }

  /** What follows from a turn of a change; null for an ordinary request for corrections. Caller holds the room lock. */
  async result(c: PoolClient, room: Row, item: Row, turn: Row, result: TurnResultInput): Promise<ChangeStep | null> {
    const row = await this.of(c, item.id);
    if (!row) return null;
    const plan = await this.plans.plan(c, String(row.plan_id));
    if (result.type === 'change_refused') return this.refuse(c, room, plan, row, {by: String(turn.participant_id), reason: result.reason, recommendation: result.recommendation});
    // Once anybody said that it changes the goal, it stays so through corrections and newer versions.
    if ((result.type === 'change' || result.type === 'verdict') && result.affectsGoal) {
      row.request = {...row.request as Request, affectsGoal: true};
      await c.query('UPDATE work_plan_changes SET request=$2 WHERE id=$1', [row.id, JSON.stringify(row.request)]);
    }
    if (result.type === 'verdict' && result.verdict !== 'approve') return null;
    if (result.type !== 'change' && result.type !== 'verdict') return null;
    const change = PlanChange.strip().parse(result.type === 'change' ? result : row.change);
    const checked = await this.current(c, plan, row, change);
    if ('step' in checked) return checked;
    const {parts, touched} = checked, changesGoal = checked.changesGoal || Boolean((row.request as Request).affectsGoal);
    await c.query('UPDATE work_plan_changes SET change=$2,parts=$3,touched=$4,changes_goal=$5,reviewer_id=$6 WHERE id=$1', [row.id, JSON.stringify(change), JSON.stringify(parts), JSON.stringify(touched), changesGoal, result.type === 'verdict' ? turn.participant_id : null]);
    if (result.type === 'change') {
      await this.hold(c, room, plan);
      await this.plans.goOn(c, room, plan.id);
      return {step: 'review', text: `Review only this change of the running plan, not the rest of the plan:\n${change.summary}\n\n${partsText(parts)}`};
    }
    const alone = !changesGoal && !room.paused && room.status === 'active' && await authorized(c, room, 'change_plan', {targets: [{target: planTarget(String(plan.id))}]}) === 'automatic';
    if (!alone) return {step: 'owner', text: partsText(parts)};
    return this.apply(c, room, plan, {...row, change, reviewer_id: turn.participant_id}, false);
  }
  /** What a change would do to the plan as it is now, or a new turn for its maker when the plan moved on. */
  private async current(c: PoolClient, plan: Row, row: Row, change: Change) {
    let problem = '';
    if (change.baseVersion === Number(plan.version)) {
      try { return await this.rehearse(c, plan, change); }
      catch (error) { if (!(error instanceof DomainError) || error.code !== 'change_invalid') throw error; problem = (error.details as {problem: string}).problem; }
    }
    const events = problem ? [] : (await c.query<Row>(`SELECT type,detail FROM work_plan_events WHERE plan_id=$1 AND type IN ('item_added','item_changed','item_removed','extended','change_applied')
      ORDER BY created_at DESC,id DESC LIMIT $2`, [plan.id, Math.min(20, Number(plan.version) - change.baseVersion)])).rows.reverse();
    const items = await this.plans.items(c, plan.id), about = new Set([...row.items as string[], ...(row.touched as Touched[]).map(t => t.id), ...events.map(e => (e.detail as {itemId?: string}).itemId)]);
    return {step: 'write' as const, text: [`The plan moved on to version ${plan.version} after this change was written${problem ? `, and the change no longer fits: ${problem}` : ''}. Update the change for that version; the newer plan stays as it is.`,
      ...events.map(e => { const d = e.detail as {title?: string; fields?: string[]; summary?: string}; return `- ${String(e.type).replace('_', ' ')}: ${d.title ?? d.summary ?? ''}${d.fields ? ` (${d.fields.join(', ')})` : ''}`; }),
      ...items.filter(i => about.has(String(i.id))).map(i => `${itemLabel(i)} now:\n${itemText(i.spec as WorkItemInput)}`.slice(0, 2500))].join('\n').slice(0, 7000)};
  }
  private async refuse(c: PoolClient, room: Row, plan: Row, row: Row, refusal: Refusal): Promise<ChangeStep> {
    const earlier = row.repeats ? (await c.query<Row>('SELECT refusals FROM work_plan_changes WHERE id=$1', [row.repeats])).rows[0]!.refusals as Refusal[] : [];
    const refusals = [...earlier, refusal];
    await c.query('UPDATE work_plan_changes SET refusals=$2 WHERE id=$1', [row.id, JSON.stringify(refusals)]);
    if (row.repeats) {
      const request = row.request as Request;
      return {step: 'owner', text: [`Asked for: ${request.reason}`, `New evidence: ${request.evidence}`, ...refusals.map(r => `Refused: ${r.reason}`), `Recommendation: ${refusal.recommendation}`].map(t => t.slice(0, 950)).join('\n\n')};
    }
    await this.plans.record(c, plan, 'change_refused', {reason: refusal.reason});
    await this.plans.say(c, plan, `@${await this.handle(c, refusal.by)} refused the change: ${refusal.reason.slice(0, 600)} It can be asked for once more with new evidence.`);
    await this.settle(c, room, plan, row, 'refused', `The plan stays as it is. The change you asked for was refused: ${refusal.reason}\nYou can ask once more, only with new evidence.`);
    return {step: 'refused', text: ''};
  }
  /** Makes a reviewed change. Caller checked that it may. */
  private async apply(c: PoolClient, room: Row, plan: Row, row: Row, byOwner: boolean): Promise<ChangeStep> {
    const change = PlanChange.parse(row.change), {parts, touched} = await this.write(c, plan, change);
    await c.query('UPDATE work_plan_changes SET parts=$2,touched=$3 WHERE id=$1', [row.id, JSON.stringify(parts), JSON.stringify(touched)]);
    const event = await this.plans.record(c, plan, 'change_applied', {summary: change.summary});
    if (byOwner) await recordDecision(c, plan, 'plan', event, 'Changed the plan', change.summary);
    await this.plans.say(c, plan, `the plan changed${byOwner ? `, as ${who()} decided` : ' after review, as the room allows'}: ${change.summary.slice(0, 800)}`);
    await this.settle(c, room, plan, row, 'applied', 'The change you asked for was made.', async () => {
      for (const t of touched) if (t.workItemId && t.what !== 'depends') await this.work.changed(c, room, t.workItemId, t.what, notice(parts));
    });
    return {step: 'applied', text: ''};
  }
  /** Closes a change: what only waited for it goes on, then the next request starts and the plan moves on. */
  private async settle(c: PoolClient, room: Row, plan: Row, row: Row, state: 'applied' | 'refused' | 'declined', said: string, first?: () => Promise<void>) {
    const waited = (await this.plans.items(c, plan.id)).filter(r => r.held && r.work_item_id).map(r => String(r.work_item_id));
    await c.query('UPDATE work_plan_changes SET state=$2,decided_at=now() WHERE id=$1', [row.id, state]);
    if (row.source_item_id) await this.work.tell(c, String(row.source_item_id), row.participant_id, said);
    await first?.();
    const held = new Set((await this.plans.items(c, plan.id)).filter(r => r.held || r.waits).map(r => String(r.work_item_id)));
    for (const id of waited) if (!held.has(id)) await this.work.restartHeld(c, room, id);
    await this.next(c, room, await this.plans.plan(c, String(plan.id)));
    await this.plans.goOn(c, room, plan.id);
  }
  /** The owner's decision on a change: make it, send it back with a note, or (by stopping its work item) keep the plan. */
  async decide(c: PoolClient, room: Row, item: Row, decision: string, note: string): Promise<ChangeStep> {
    const row = await this.of(c, item.id);
    if (!row || !['accept', 'send_back'].includes(decision)) throw new DomainError('work_decision_not_allowed', 409);
    if (decision === 'send_back') return {step: 'write', text: note || 'The owner asks you to revise the change.'};
    needs('start_plans'); needs('accept_work');
    const plan = await this.plans.plan(c, String(row.plan_id));
    if ((row.refusals as Refusal[]).length && !row.insisted) {
      await c.query('UPDATE work_plan_changes SET insisted=true WHERE id=$1', [row.id]);
      return {step: 'write', text: `The owner read both refusals and decided to make this change. Write it.\n${note}`.trim()};
    }
    const checked = await this.current(c, plan, row, PlanChange.parse(row.change));
    return 'step' in checked ? checked : this.apply(c, room, plan, row, true);
  }
  /** The change's work item ended without a decision on it: the plan stays as it is. */
  async ended(c: PoolClient, item: Row) {
    const row = await this.of(c, item.id);
    if (!row) return;
    const plan = await this.plans.plan(c, String(row.plan_id));
    await this.plans.record(c, plan, 'change_declined', {reason: (row.request as Request).reason});
    await this.plans.say(c, plan, 'the change was not made. The plan stays as it is.');
    await this.settle(c, await this.plans.store.room(c, String(plan.room_id)), plan, row, 'declined', 'The change you asked for was not made. Go on with the plan as it is.');
  }
  /** A stopped plan changes no more. */
  async stop(c: PoolClient, plan: Row) {
    await c.query("UPDATE work_plan_changes SET state='declined',decided_at=now() WHERE plan_id=$1 AND state='queued'", [plan.id]);
    const open = (await c.query<{id: string}>("SELECT work_item_id AS id FROM work_plan_changes WHERE plan_id=$1 AND state='open'", [plan.id])).rows[0];
    if (open) await this.work.stopIn(c, open.id);
  }

  /** The owner's card for a change that needs them. */
  async card(c: Pool | PoolClient, item: Row, language: string): Promise<z.infer<typeof DecisionCard> | null> {
    const row = await this.of(c, item.id);
    if (!row || (item.pending as {kind?: string} | null)?.kind !== 'plan_change') return null;
    const zh = builtInLanguage(language).lang === 'zh', last = row.insisted ? undefined : (row.refusals as Refusal[]).at(-1);
    const option = (action: 'accept' | 'send_back' | 'stop', label: string, leadsTo: string) => ({action, label, leadsTo});
    const keep = zh ? option('stop', '保留原计划', '不做这个改动，等待的工作按原计划继续。') : option('stop', 'Keep the plan', 'The change is not made; what waited goes on as planned.');
    if (last) return {question: zh ? '制作人或审查人两次拒绝了这个计划改动。要做这个改动吗？' : 'A change of the plan was refused twice. Should it be made?', byDefault: null, recommendation: last.recommendation,
      options: [zh ? option('accept', '做这个改动', '制作人写出改动，审查后执行。') : option('accept', 'Make the change', 'The plan maker writes it, and it is reviewed.'), keep]};
    return {question: row.changes_goal ? zh ? '这个计划改动涉及目标、预算或目标页上承诺给你的内容。同意吗？' : 'This change of the plan touches the goal, the budget or something the goal page promises you. Agree to it?' : zh ? '同意这个已审查的计划改动吗？' : 'Agree to this reviewed change of the plan?', byDefault: null,
      recommendation: zh ? '审查人已通过。请先看改动前后的内容。' : 'The reviewer approved it. Read what it changes first.',
      options: [zh ? option('accept', '同意改动', '计划按此更新，受影响的工作继续。') : option('accept', 'Agree', 'The plan is updated and the affected work goes on.'),
        zh ? option('send_back', '附说明退回', '制作人按你的说明修改，再次审查。') : option('send_back', 'Send it back with a note', 'The plan maker revises it for another review.'), keep]};
  }
  /** A plan's changes for its page, newest first. */
  async view(c: Pool | PoolClient, planId: unknown, items: Row[]): Promise<z.infer<typeof PlanChangeView>[]> {
    const rows = (await c.query<Row>(`SELECT x.*,w.state AS item_state,w.stage AS item_stage FROM work_plan_changes x LEFT JOIN work_items w ON w.id=x.work_item_id WHERE x.plan_id=$1 ORDER BY x.created_at DESC LIMIT 50`, [planId])).rows;
    return rows.map(r => {
      const request = r.request as Request;
      return {...actorOf(r), id: String(r.id), step: r.state !== 'open' ? r.state as 'queued' : ['waiting_for_you', 'ready_for_you'].includes(String(r.item_state)) ? 'owner' : r.item_stage === 'review' ? 'review' : 'writing',
        requestedBy: r.participant_id as string | null, reason: request.reason, ...request.evidence ? {evidence: request.evidence} : {},
        items: (r.items as string[]).flatMap(id => { const i = items.find(x => x.id === id); return i ? [itemLabel(i)] : []; }),
        summary: (r.change as Change | null)?.summary ?? null, parts: r.parts as Part[], changesGoal: Boolean(r.changes_goal), reviewedBy: r.reviewer_id as string | null, refusals: r.refusals as Refusal[],
        waited: r.waited as string[], workItemId: r.work_item_id as string | null, createdAt: iso(r.created_at), decidedAt: r.decided_at ? iso(r.decided_at) : null};
    });
  }
}
