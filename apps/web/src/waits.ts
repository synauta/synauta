// SPDX-License-Identifier: AGPL-3.0-only
// Everything that waits for the owner, as one ordered list. The Inbox, a room's panel, the room's status and every
// count are read from it, so they always agree.
import type { Approval, GovernanceDecision, PausedChain, StepApproval, WorkItem, WorkPlan } from '@synauta/contracts';
import { isSettled } from './decision-state.js';
import { pendingWork } from './room-work.js';

export interface InboxData {
  items: WorkItem[]; plans: WorkPlan[]; actions: Approval[]; decisions: GovernanceDecision[]; steps: StepApproval[];
  /** Conversations that reached a limit of their room. */
  limits: PausedChain[];
}
export type Wait = {
  /** Stays the same while the wait changes form: a missed step and the new request for it belong to one item. */
  key: string;
  /** The wait itself. Another wait of the same item has another id. */
  waitId: string; roomId: string; since: string;
} & ({kind: 'hold'; hold: NonNullable<WorkItem['executionHold']>} | {kind: 'step'; step: StepApproval} | {kind: 'item'; item: WorkItem} | {kind: 'plan'; plan: WorkPlan} | {kind: 'action'; action: Approval} | {kind: 'council'; decision: GovernanceDecision} | {kind: 'limit'; limit: PausedChain});

/** When a decision began to wait, as the server says. An older server does not say it: then the last change stands in. */
export function waitingSince(of: {decision?: WorkItem['decision'] | undefined; updatedAt: string}): string {
  const since = (of.decision as {waitingSince?: unknown} | null | undefined)?.waitingSince;
  return typeof since === 'string' ? since : of.updatedAt;
}

/** What waits for the owner, the longest wait first; of one room when `roomId` is given. */
export function ownerWaits(data: InboxData, roomId?: string | null): Wait[] {
  const {waitingItems, waitingPlans} = pendingWork(data.items, data.plans);
  // A single run can block several items, even in different rooms. Scope before deduplicating.
  const holds = new Map<string, Wait>();
  for (const item of data.items) {
    const hold = item.executionHold;
    if (!hold || (roomId != null && item.roomId !== roomId)) continue;
    const since = item.updatedAt, prior = holds.get(hold.id);
    if (!prior || since < prior.since) holds.set(hold.id, {kind: 'hold', hold, key: `hold/${hold.id}`, waitId: hold.id, roomId: item.roomId, since});
  }
  const all: Wait[] = [
    ...holds.values(),
    ...data.steps.map((step): Wait => ({kind: 'step', step, key: step.itemId ? `item/${step.itemId}` : `step/${step.id}`, waitId: step.id, roomId: step.roomId, since: step.createdAt})),
    ...waitingItems.map((item): Wait => ({kind: 'item', item, key: `item/${item.id}`, waitId: item.decision?.decisionId ?? item.id, roomId: item.roomId, since: waitingSince(item)})),
    ...waitingPlans.map((plan): Wait => ({kind: 'plan', plan, key: `plan/${plan.id}`, waitId: plan.decision?.decisionId ?? plan.id, roomId: plan.roomId, since: waitingSince(plan)})),
    ...data.actions.map((action): Wait => ({kind: 'action', action, key: `action/${action.id}`, waitId: action.id, roomId: action.roomId, since: action.createdAt})),
    ...data.decisions.map((decision): Wait => ({kind: 'council', decision, key: `council/${decision.id}`, waitId: decision.id, roomId: decision.roomId, since: decision.createdAt})),
    // A conversation can reach its limit again: each time is a wait of its own.
    ...data.limits.map((limit): Wait => ({kind: 'limit', limit, key: `limit/${limit.id}`, waitId: limit.pauseId, roomId: limit.roomId, since: limit.pausedAt})),
  ];
  return all.filter(w => (roomId == null || w.roomId === roomId) && !isSettled(w.waitId))
    .sort((a, b) => Date.parse(a.since) - Date.parse(b.since) || a.key.localeCompare(b.key));
}

/** A link to one decision, from a notification, a message or the command line. */
export interface WaitLink {kind: 'approval' | 'decision' | 'step'; id: string}
/** The wait that a link names. A step that nobody answered in time goes on as the wait of its work item. */
export function linkedWait(waits: readonly Wait[], link: WaitLink | null): Wait | undefined {
  if (!link) return undefined;
  return waits.find(w => w.waitId === link.id) ?? (link.kind === 'step' ? waits.find(w => w.kind === 'item' && w.item.missedSteps?.some(s => s.id === link.id)) : undefined);
}

/** The wait to show opened: the chosen one while it waits, otherwise the oldest. `null` keeps every one closed. */
export function openedWait(waits: readonly Wait[], chosen: string | null | undefined): string | null {
  if (chosen === null) return null;
  return waits.some(w => w.key === chosen) ? chosen! : waits[0]?.key ?? null;
}

const ACTIVE = new Set<string>(['queued', 'working', 'waiting_for_agent', 'finishing']);
/** A room in plain words: what waits for the owner first, then work under way. */
export function roomStatus(data: InboxData, roomId: string): {kind: 'waiting' | 'running' | 'quiet'; count: number; text: string} {
  const count = ownerWaits(data, roomId).length;
  if (count) return {kind: 'waiting', count, text: `Needs you ${count}`};
  return data.items.some(i => i.roomId === roomId && ACTIVE.has(i.state)) ? {kind: 'running', count: 0, text: 'Running'} : {kind: 'quiet', count: 0, text: 'Quiet'};
}
