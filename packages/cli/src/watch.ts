// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.4: reads what a plan, a work item, a room or the Inbox needs from a person, and waits for the next change.
import type { StepApproval, WaitingRequestItem, WorkItem, WorkPlan } from '@synauta/contracts';
import { named } from '@synauta/contracts';
import { CliError, EXIT, usage } from './answer.js';
import { draftWait, itemWait, itemWaits, pendingWork, planWait, requestWait, step, stepWait, type Look, type Wait } from './waits.js';

export type Get = <T>(path: string, timeout?: number) => Promise<T>;
export type Target = {kind: 'plan' | 'item' | 'room'; id: string};
/** One reading: what waits, whether the work ended, and how far it is. */
export interface Reading {title: string; code?: string | null; link: string; waits: Wait[]; ended: string | null; progress: object; open?: string[]}

const OPEN = new Set<string>(['queued', 'working', 'waiting_for_agent', 'finishing', 'waiting_for_you', 'ready_for_you']);
const RUNNING = new Set<string>(['working', 'finishing']);
const detail = async (get: Get, id: string) => (await get<{item: WorkItem}>(`/v1/work/${id}`)).item;
const requests = async (get: Get) => (await get<{items: WaitingRequestItem[]}>('/v1/governance/waiting')).items;

/** Steps and actions that wait inside these work items. */
async function inside(get: Get, look: Look, roomId: string, waiting: WorkItem[], running: string[]): Promise<Wait[]> {
  const steps = (await get<StepApproval[]>('/v1/step-approvals')).filter(s => s.roomId === roomId);
  const runs = steps.length ? new Set((await Promise.all(running.map(id => detail(get, id)))).map(i => i.turn?.runId)) : new Set();
  const asked = new Set(waiting.filter(i => i.pending?.kind === 'approval_pending').map(i => i.approvalId));
  return [...steps.filter(s => runs.has(s.runId)).map(s => stepWait(s, look)), ...asked.size ? (await requests(get)).filter(r => asked.has(r.id)).map(r => requestWait(r, look)) : []];
}

export async function readPlan(get: Get, look: Look, plan: WorkPlan): Promise<Reading> {
  const ids = [...plan.items.filter(i => i.workItemId && ['waiting_for_you', 'ready_for_you'].includes(i.status)).map(i => i.workItemId!), ...plan.planningWait ? [plan.planningWait] : [], ...plan.leadItems.filter(itemWaits).map(i => i.id)];
  const waiting = await Promise.all([...new Set(ids)].map(id => detail(get, id)));
  const planning = plan.planningItemId && !plan.planningWait && (plan.state === 'draft' || plan.waitingFor === null) ? await detail(get, plan.planningItemId) : null;
  const running = [...plan.items.filter(i => i.workItemId && RUNNING.has(i.status)).map(i => i.workItemId!), ...plan.leadItems.filter(i => RUNNING.has(i.state)).map(i => i.id), ...planning && RUNNING.has(planning.state) ? [planning.id] : []];
  const {waitingItems, waitingPlans} = pendingWork(waiting, [plan]);
  const waits = [...waitingItems.map(i => itemWait(i, look, plan)), ...waitingPlans.map(p => planWait(p, look)), ...await inside(get, look, plan.roomId, waiting, running)];
  if (!waits.length && plan.state === 'draft' && !(planning && OPEN.has(planning.state))) waits.push(draftWait(plan, look));
  const counted = plan.items.filter(i => i.selected && !i.replacedBy.length), current = plan.items.filter(i => i.workItemId && OPEN.has(i.status));
  return {title: plan.title, code: plan.code, link: look.page.plan(plan.roomId, plan.id), waits,
    ended: ['completed', 'stopped'].includes(plan.state) || (plan.state === 'done' && !plan.waitingFor && !waits.length) ? plan.outcome ?? plan.state : null,
    progress: {state: plan.state, accepted: counted.filter(i => i.status === 'accepted').length, selected: counted.length,
      ...planning && OPEN.has(planning.state) ? {planning: planning.state} : {}, current: current.map(i => ({...i.code ? {code: i.code} : {}, item: i.position, title: i.spec.title, status: i.status}))}};
}

export async function readItem(get: Get, look: Look, item: WorkItem): Promise<Reading> {
  const waits = pendingWork([item], []).waitingItems.map(i => itemWait(i, look));
  if (OPEN.has(item.state)) waits.push(...await inside(get, look, item.roomId, [item], item.turn ? [item.id] : []));
  // An item of a paused plan waits for the plan, not for an agent.
  if (!waits.length && item.planId && ['queued', 'waiting_for_agent'].includes(item.state)) {
    const plan = await get<WorkPlan>(`/v1/plans/${item.planId}`);
    if (plan.state === 'paused') waits.push(planWait(plan, look));
  }
  return {title: item.title, code: item.questionCode ?? item.code, link: look.page.item(item.id, item.roomId), waits, ended: OPEN.has(item.state) ? null : item.outcome ?? item.state,
    progress: {state: item.state, ...step(item) ? {step: step(item)} : {}, ...item.waitReason ? {waitReason: item.waitReason} : {}, ...item.paused ? {paused: true} : {}}};
}

/** Everything of the Inbox page, in all rooms the sign-in may use or in one. */
export async function readInbox(get: Get, look: Look, room?: string) {
  const [items, plans, steps, asked] = await Promise.all([get<WorkItem[]>(room ? `/v1/rooms/${room}/work` : '/v1/work'), get<WorkPlan[]>(room ? `/v1/rooms/${room}/plans` : '/v1/plans/waiting'), get<StepApproval[]>('/v1/step-approvals'), requests(get)]);
  const here = (x: {roomId: string}) => !room || x.roomId === room, {waitingItems, waitingPlans} = pendingWork(items, plans);
  return {items, plans, waits: [...waitingItems.map(i => itemWait(i, look, plans.find(p => p.id === i.planId))), ...waitingPlans.map(p => planWait(p, look)), ...steps.filter(here).map(s => stepWait(s, look)), ...asked.filter(here).map(r => requestWait(r, look))]};
}

/**
 * A room's work ends when a plan or item that was under way ended since the last reading, or none is under way. Items
 * that a stopped plan left running count by themselves, and the plan is not reported as ended before them.
 */
async function readRoom(get: Get, look: Look, id: string, before?: Reading): Promise<Reading> {
  const {items, plans, waits} = await readInbox(get, look, id), planning = new Set(items.filter(i => i.playbook === 'plan' && OPEN.has(i.state)).map(i => i.id));
  const planned = plans.map(p => ({id: p.id, name: named(p.code, p.title), outcome: p.outcome, open: ['running', 'paused'].includes(p.state) || Boolean(p.planningItemId && planning.has(p.planningItemId)) || p.waitingFor === 'acceptance'}));
  const openPlans = new Set(planned.filter(p => p.open).map(p => p.id)), left = new Set(items.filter(i => OPEN.has(i.state)).map(i => i.planId));
  const ours = [...planned, ...items.filter(i => !i.planId || !openPlans.has(i.planId)).map(i => ({id: i.id, name: named(i.code, i.title), outcome: i.outcome, open: OPEN.has(i.state)}))];
  const open = ours.filter(w => w.open), over = ours.filter(w => !w.open && !left.has(w.id) && before?.open?.includes(w.id));
  return {title: look.rooms?.get(id) ?? 'Room', link: look.page.roomWork(id), waits, open: open.map(w => w.id),
    ended: over.length ? over.map(w => `${w.name} ${w.outcome ?? 'ended'}`).join(', ') : open.length ? null : 'no work is under way',
    progress: {underWay: open.slice(0, 20).map(w => w.name)}};
}

export async function read(get: Get, look: Look, target: Target, before?: Reading): Promise<Reading> {
  if (target.kind === 'plan') return readPlan(get, look, await get<WorkPlan>(`/v1/plans/${target.id}`));
  if (target.kind === 'item') return readItem(get, look, await detail(get, target.id));
  return readRoom(get, look, target.id, before);
}

export const WATCH_MINUTES = 30;
export function watchMinutes(value: string | undefined) {
  const minutes = value === undefined ? WATCH_MINUTES : Number(value);
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 1440) throw usage('--minutes must be a number above 0 and up to 1440');
  return minutes;
}
export interface Watched {result: 'needs_person' | 'ended' | 'time_limit'; reading: Reading; fresh: Wait[]; connectionLost: number}
/**
 * Reads again and again until something new waits for a person, the work ends or the time is up. A lost connection
 * is waited out; only the first reading must succeed, so a wrong address or sign-in is reported at once.
 */
export async function watch(once: (before: Reading | undefined, timeout: number) => Promise<Reading>, options: {minutes: number; seen: string[]; interval?: number}): Promise<Watched> {
  const until = Date.now() + options.minutes * 60000, interval = options.interval ?? 4000;
  let reading: Reading | undefined, lost = false, connectionLost = 0;
  for (;;) {
    let answered = true;
    try { reading = await once(reading, Math.max(1000, Math.min(10000, until - Date.now()))); lost = false; }
    catch (error) {
      if (!reading || !(error instanceof CliError) || error.exit !== EXIT.unreachable) throw error;
      answered = false; if (!lost) connectionLost++; lost = true;
    }
    if (answered) {
      const fresh = reading!.waits.filter(w => !options.seen.includes(w.id));
      if (fresh.length) return {result: 'needs_person', reading: reading!, fresh, connectionLost};
      if (reading!.ended) return {result: 'ended', reading: reading!, fresh, connectionLost};
    }
    const left = until - Date.now();
    if (left <= 0) return {result: 'time_limit', reading: reading!, fresh: [], connectionLost};
    await new Promise(resolve => setTimeout(resolve, Math.min(interval, left)));
  }
}
