// SPDX-License-Identifier: AGPL-3.0-only
// `synauta work plan` and `synauta work show --plan` (P1): planning a goal and listing a plan's items.

type Seat = {id: string; handle: string; enabled: boolean};
type PlanItem = {code?: string | null; id: string; position: number; spec: {title: string; makerId?: string | null | undefined; reviewerIds: string[]}; status: string; dependsOn: string[]; independent: boolean; origin: string; blockedBy: string | null; workItemId: string | null; outcome?: string | null};
type Plan = {code?: string | null; id: string; title: string; state: string; outcome?: string | null; waitingFor?: string | null; pending: string | null; briefing: unknown; items: PlanItem[]; totals: unknown; planningItemId: string | null};

/** The participant id of an enabled room participant, by handle. */
export function seatId(seats: Seat[], handle: string) {
  const name = handle.replace(/^@/, ''), found = seats.find(s => s.handle === name && s.enabled);
  if (!found) throw new Error(`No enabled participant @${name} in this room`);
  return found.id;
}

/** The request that creates a plan and asks its planner to propose the items, from a goal or plan document file. */
export function planRequest(goalText: string, plannerId: string, reviewerId: string, title?: string) {
  const goal = goalText.trim();
  if (!goal) throw new Error('The goal file is empty');
  if (goal.length > 20000) throw new Error('The goal file is longer than 20,000 characters');
  return {title: (title ?? goal.split('\n')[0]!.replace(/^#+\s*/, '')).slice(0, 200), goal, planner: {participantId: plannerId, reviewerId}};
}

/** A plan's items as the CLI shows them: in order, with status, outcome, roles and dependencies by position. */
export function planSummary(plan: Plan, seats: Seat[]) {
  const handle = (id?: string | null) => id ? `@${seats.find(s => s.id === id)?.handle ?? id}` : null;
  const position = (id: string) => plan.items.find(i => i.id === id)?.position ?? null;
  return {...plan.code ? {code: plan.code} : {}, id: plan.id, title: plan.title, state: plan.state, outcome: plan.outcome ?? null, waitingFor: plan.waitingFor ?? null, pending: plan.pending, briefing: plan.briefing, totals: plan.totals, planningItemId: plan.planningItemId,
    items: plan.items.map(i => ({...i.code ? {code: i.code} : {}, position: i.position, id: i.id, title: i.spec.title, status: i.status, outcome: i.outcome ?? null, maker: handle(i.spec.makerId), reviewers: i.spec.reviewerIds.map(handle),
      dependsOn: i.dependsOn.map(position), independent: i.independent, origin: i.origin, ...i.blockedBy ? {blockedBy: i.blockedBy} : {}, workItemId: i.workItemId}))};
}
