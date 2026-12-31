// SPDX-License-Identifier: AGPL-3.0-only
// A room's work as the owner sees it: its plans with their items, and single work items. A plan's planning and lead turns belong to the plan and are opened from it.
import type { WorkItem, WorkPlan } from '@synauta/contracts';

/** What the room's panel opens: a plan or a work item. */
export interface WorkTarget { kind: 'plan' | 'item'; id: string }

type PlanItem = WorkPlan['items'][number];
const OWNER = new Set<string>(['waiting_for_you', 'ready_for_you']);
/** Plan item statuses of work under way: started and neither accepted nor ended. */
const UNDER_WAY = new Set<string>(['queued', 'working', 'waiting_for_agent', 'waiting_for_you', 'ready_for_you', 'finishing']);

/** Whether a work item waits for the owner. */
export const itemWaits = (item: Pick<WorkItem, 'state'>) => OWNER.has(item.state);
/** Planning and lead turns are shown with their plan, not as work items of their own. */
const ownWork = (item: WorkItem) => item.playbook !== 'plan' && item.playbook !== 'lead';

/** Plans still going on, the running one first, and those that ended. */
export function roomPlans(plans: readonly WorkPlan[]): {current: WorkPlan[]; ended: WorkPlan[]} {
  const order = ['running', 'paused', 'done', 'draft'];
  const over = (p: WorkPlan) => p.state === 'completed' || p.state === 'stopped';
  return {current: plans.filter(p => !over(p)).sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state)), ended: plans.filter(over)};
}
const ENDED = new Set<string>(['accepted', 'stopped', 'failed']);
/** Work items that belong to no plan of this room, live ones apart from those that ended. */
export function singleItems(items: readonly WorkItem[], plans: readonly WorkPlan[]): {live: WorkItem[]; ended: WorkItem[]} {
  const ids = new Set(plans.map(p => p.id)), single = items.filter(i => ownWork(i) && (!i.planId || !ids.has(i.planId)));
  return {live: single.filter(i => !ENDED.has(i.state)), ended: single.filter(i => ENDED.has(i.state))};
}

/** The step a work item is at: "make 1". Its code stands beside its title. */
export const itemStep = (item: Pick<WorkItem, 'stage' | 'round'>) => item.stage ? `${item.stage} ${item.round}` : '';

export interface PlanProgress { accepted: number; total: number; current: PlanItem[]; /** The first selected item that has not started. */ next: PlanItem | null; nextMilestone: PlanItem | null }
/** How far a plan is: selected items accepted, the items under way and the next milestone not yet accepted. */
export function planProgress(plan: WorkPlan): PlanProgress {
  const counted = plan.items.filter(i => i.selected && !i.replacedBy.length);
  return {
    accepted: counted.filter(i => i.status === 'accepted').length, total: counted.length,
    current: plan.items.filter(i => i.workItemId && UNDER_WAY.has(i.status)),
    next: counted.find(i => !i.workItemId) ?? null,
    nextMilestone: counted.find(i => i.milestone && i.status !== 'accepted') ?? null,
  };
}

/** A plan summarizing a child wait is a route to that item. A separate pause still counts.
 * Action approvals have their own Inbox entry. A lead working alone needs no owner vote. */
export function pendingWork(items: readonly WorkItem[], plans: readonly WorkPlan[], surface: 'room' | 'inbox' = 'inbox') {
  const waitingItems = items.filter(i => itemWaits(i) && (ownWork(i) || i.pending || i.decision)
    && (surface === 'room' || i.pending?.kind !== 'approval_pending') && i.pending?.kind !== 'with_lead');
  const waitingPlans = plans.filter(p => {
    if (p.decision || p.state === 'paused' || p.waitingFor === 'acceptance') return true;
    if (p.waitingFor === 'blocked') return p.items.some(i => ['failed','stopped'].includes(i.status) && !i.replacedBy.length);
    // Older list responses may have only the plan reference. Detail resolves it to the item.
    if (p.waitingFor === 'proposal') return !items.some(i => i.id === p.planningItemId);
    if (p.waitingFor === 'lead') return !items.some(i => p.leadItems?.some(l => l.id === i.id && itemWaits(l)));
    if (p.waitingFor === 'split') return !items.some(i => i.planId === p.id && i.pending?.kind === 'approve_split');
    return false;
  });
  return {waitingItems, waitingPlans};
}
