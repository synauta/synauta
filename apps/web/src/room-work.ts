// SPDX-License-Identifier: AGPL-3.0-only
// A room's work as the owner sees it: one list with what waits for the owner first, plans with their items, and
// single work items. A plan's planning and lead turns belong to the plan and are opened from it.
import type { WorkItem, WorkPlan } from '@synauta/contracts';

/** What the Work panel opens: a plan or a work item. */
export interface WorkTarget { kind: 'plan' | 'item'; id: string }

type PlanItem = WorkPlan['items'][number];
const OWNER = new Set<string>(['waiting_for_you', 'ready_for_you']);
/** Plan item statuses of work under way: started and neither accepted nor ended. */
const UNDER_WAY = new Set<string>(['queued', 'working', 'waiting_for_agent', 'waiting_for_you', 'ready_for_you', 'finishing']);

/** Whether a work item waits for the owner. */
export const itemWaits = (item: Pick<WorkItem, 'state'>) => OWNER.has(item.state);
/** Whether a plan waits for the owner: paused, or with a proposal, a split, blocked items or acceptance to decide. */
export const planWaits = (plan: Pick<WorkPlan, 'state' | 'waitingFor'>) => plan.state === 'paused' || plan.waitingFor != null;
/** Planning and lead turns are shown with their plan, not as work items of their own. */
const ownWork = (item: WorkItem) => item.playbook !== 'plan' && item.playbook !== 'lead';

export interface PlanGroup { plan: WorkPlan; items: WorkItem[] }
/** Each entry is listed once: what waits for the owner is not repeated under Plans or Single work items. */
export interface RoomWorkList {
  /** Plans (with their items under way) and work items waiting for the owner, plans first. */
  waiting: ({kind: 'plan'} & PlanGroup | {kind: 'item'; item: WorkItem})[];
  /** The other plans, each with its work items under way, in plan order. */
  plans: PlanGroup[];
  /** Work items that belong to no plan of this room and do not wait for the owner. */
  single: WorkItem[];
}

export function roomWork(items: readonly WorkItem[], plans: readonly WorkPlan[]): RoomWorkList {
  const own = items.filter(ownWork), ids = new Set(plans.map(p => p.id));
  const waitingItems = own.filter(itemWaits), waits = new Set(waitingItems.map(i => i.id));
  const group = (plan: WorkPlan): PlanGroup => {
    const position = new Map(plan.items.filter(i => i.workItemId).map(i => [i.workItemId!, i.position]));
    return {plan, items: own.filter(i => i.planId === plan.id && UNDER_WAY.has(i.state) && !waits.has(i.id)).sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0))};
  };
  return {
    waiting: [...plans.filter(planWaits).map(plan => ({kind: 'plan' as const, ...group(plan)})), ...waitingItems.map(item => ({kind: 'item' as const, item}))],
    plans: plans.filter(p => !planWaits(p)).map(group),
    single: own.filter(i => (!i.planId || !ids.has(i.planId)) && !waits.has(i.id)),
  };
}

/** Where a work item is, as the owner follows it: "#10 · make 1", or "make 1" outside a plan. */
export const itemStep = (item: Pick<WorkItem, 'planPosition' | 'stage' | 'round'>) =>
  [item.planPosition ? `#${item.planPosition}` : '', item.stage ? `${item.stage} ${item.round}` : ''].filter(Boolean).join(' · ');

export interface PlanProgress { accepted: number; total: number; current: PlanItem[]; nextMilestone: PlanItem | null }
/** How far a plan is: selected items accepted, the items under way and the next milestone not yet accepted. */
export function planProgress(plan: WorkPlan): PlanProgress {
  const counted = plan.items.filter(i => i.selected && !i.replacedBy.length);
  return {
    accepted: counted.filter(i => i.status === 'accepted').length, total: counted.length,
    current: plan.items.filter(i => i.workItemId && UNDER_WAY.has(i.status)),
    nextMilestone: counted.find(i => i.milestone && i.status !== 'accepted') ?? null,
  };
}

/**
 * The bar above a room's conversation: what waits for the owner, or else the plans that are running. Nothing when
 * neither, so a room without plans looks as before.
 */
export function roomWorkBar(items: readonly WorkItem[], plans: readonly WorkPlan[]) {
  const list = roomWork(items, plans);
  return {waiting: list.waiting, running: list.waiting.length ? [] : plans.filter(p => p.state === 'running')};
}
