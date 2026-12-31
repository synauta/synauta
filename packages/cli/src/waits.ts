// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.4: what waits for the owner, with the command for each way out. The same things as on the Inbox page.
import { createHash } from 'node:crypto';
import { readyQuestion, type StepApproval, type WaitingRequestItem, type WorkItem, type WorkPlan } from '@synauta/contracts';
import { short, type Command, type Pages } from './answer.js';

/** What an assistant's sign-in may do; null for the owner's own. */
export type Access = {startPlans: boolean; acceptWork: boolean} | null;
export interface Look {run: Command; page: Pages; access: Access; rooms?: Map<string, string>}
type Permission = 'start_plans' | 'accept_work';
/** One way out. Without a command, `needs` says which permission is missing or that only the owner can do it. */
export interface Exit {do: string; /** A ready answer: its number for --choose, and the whole text it sends. */ number?: number; sends?: string; finding?: string; recommended?: true; leadsTo?: string; command?: string; needs?: string; link?: string}
/** The steps of an item that nobody answered, with their details: several can have the same title. They were not done, and nothing here can allow them. */
const missed = (item: WorkItem) => item.missedSteps?.length ? {missedSteps: item.missedSteps.slice(0, 10).map(s => short(s.detail ? `${s.title}: ${s.detail}` : s.title, 300))} : {};
export interface Wait {
  /** Names this very wait: it changes when the same thing waits again. For --seen and --wait. */
  id: string;
  kind: 'item' | 'plan' | 'step' | 'action' | 'decision'; /** What to call it: "WEB-23 Q2" is this question of the item. */ code?: string; title: string; room?: string; where?: string; needs: string; question: string; /** What the owner does before answering. */ steps?: string[];
  choices?: string[]; /** Shows all of a step, action or Council decision. */ read?: string; recommendation?: string; byDefault?: string; briefing?: object; exits: Exit[]; link: string; since: string;
}

const OWNER = new Set<string>(['waiting_for_you', 'ready_for_you']);
export const itemWaits = (item: Pick<WorkItem, 'state'>) => OWNER.has(item.state);
/**
 * What the Inbox page lists of work items and plans. The same rule as `pendingWork` in the web app's room-work.ts; a
 * test compares the two.
 */
export function pendingWork(items: readonly WorkItem[], plans: readonly WorkPlan[]) {
  const own = (i: WorkItem) => i.playbook !== 'plan' && i.playbook !== 'lead';
  return {
    waitingItems: items.filter(i => itemWaits(i) && (own(i) || i.pending || i.decision) && i.pending?.kind !== 'approval_pending' && i.pending?.kind !== 'with_lead'),
    waitingPlans: plans.filter(p => {
      if (p.decision || p.state === 'paused' || p.waitingFor === 'acceptance') return true;
      if (p.waitingFor === 'blocked') return endedItems(p).length > 0;
      if (p.waitingFor === 'proposal') return !items.some(i => i.id === p.planningItemId);
      if (p.waitingFor === 'lead') return !items.some(i => p.leadItems.some(l => l.id === i.id && itemWaits(l)));
      if (p.waitingFor === 'split') return !items.some(i => i.planId === p.id && i.pending?.kind === 'approve_split');
      return false;
    }),
  };
}
const endedItems = (plan: WorkPlan) => plan.items.filter(i => ['failed', 'stopped'].includes(i.status) && !i.replacedBy.length);

const key = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 10);
/** Accepting can waive the blocking checks, so the wait is another one when any of their readings changes. */
const readings = (item: WorkItem) => item.blockingChecks.map(c => JSON.stringify([c.outputKey, c.name, c.status, c.observedAt, c.revision])).sort();
/** An assistant does not get the card of a sign-in, so the number of the question tells a refreshed one from the one before. */
export const itemKey = (item: WorkItem) => key('item', item.id, item.decision?.decisionId ?? [item.pending ?? item.state, item.questionCode], readings(item), item.decision?.options.flatMap(o => o.reasons ?? []));
/** The blocking checks by name, and how many are not listed. */
export const blockingNames = (item: WorkItem, max: number) => [...item.blockingChecks.slice(0, max).map(c => `${c.name}: ${c.status}`), ...item.blockingChecks.length > max ? [`and ${item.blockingChecks.length - max} more: work show --full lists all`] : []];
export const planKey = (plan: WorkPlan) => key('plan', plan.id, plan.decision?.decisionId ?? [plan.state, plan.waitingFor, endedItems(plan).map(i => i.workItemId)]);

/** The ways out this sign-in has: a command, or who can do it and where. */
function exit(look: Look, link: string, text: {do: string; leadsTo?: string | undefined}, command: string, needs: Permission[] = [], ownerOnly = false): Exit {
  const base = {do: text.do, ...text.leadsTo ? {leadsTo: text.leadsTo} : {}};
  if (look.access && ownerOnly) return {...base, needs: 'the owner', link};
  const missing = look.access ? needs.filter(n => !(n === 'start_plans' ? look.access!.startPlans : look.access!.acceptWork)) : [];
  return missing.length ? {...base, needs: `the permission ${missing.join(' and ')}, or the owner`, link} : {...base, command};
}
/**
 * The commands to offer next for what waits. What only the owner decides is read first: a program that follows `next`
 * never approves by itself.
 */
export const nextFor = (wait: Wait | undefined) => !wait ? [] : wait.read ? [wait.read] : wait.exits.flatMap(e => e.command ?? []).slice(0, 8);
/** What an assistant needs to have items of a plan run; the same rule as the server's. */
export const startNeeds = (plan: Pick<WorkPlan, 'acceptsReviewed' | 'leadId' | 'proposalReady'> | undefined): Permission[] =>
  !plan || plan.acceptsReviewed || plan.leadId || plan.proposalReady ? ['start_plans', 'accept_work'] : ['start_plans'];

const shortBriefing = (b: WorkItem['briefing']) => b ? {done: short(b.done, 600), problems: short(b.problems, 600), decision: short(b.decision, 600), next: short(b.next, 400)} : undefined;
/** The code of a plan's item. An older server has none: then its number in the plan. */
export const itemCode = (i: WorkPlan['items'][number]) => i.code ?? `#${i.position}`;
/** The step an item is at: "make 1". */
export const step = (i: Pick<WorkItem, 'code' | 'planPosition' | 'stage' | 'round'>) => [!i.code && i.planPosition ? `#${i.planPosition}` : '', i.stage ? `${i.stage} ${i.round}` : ''].filter(Boolean).join(' · ');
/** Gates where accepting does not accept the work itself, so blocking checks do not matter. */
const NOT_THE_WORK = ['approve_plan', 'approve_split', 'review_proposal', 'confirm_goal', 'plan_change'];

export function itemWait(item: WorkItem, look: Look, plan?: WorkPlan): Wait {
  const {run} = look, link = look.page.item(item.id, item.roomId), id = itemKey(item), at = ['--item', item.id, '--wait', id] as const;
  const kind = item.pending?.kind ?? 'ready', blocking = NOT_THE_WORK.includes(kind) ? 0 : item.blockingChecks.length;
  const asked = readyQuestion(item);
  // The agent's answers in their order, then every other way out.
  const ready = (asked?.answers ?? []).map((a): Exit => ({do: a.label, number: a.number, sends: a.text, ...a.recommended ? {recommended: true} : {}, command: run('work', 'answer', ...at, '--choose', a.number)}));
  const reasons = (item.decision?.options ?? []).flatMap(o => (o.reasons ?? []).map((r): Exit => {
    const waiver = o.action === 'accept';
    const command = run('work', waiver ? 'accept' : 'send-back', ...at, ...waiver ? ['--waive-checks'] : [], '--choose', r.number);
    return {...exit(look, link, {do: r.label, leadsTo: o.leadsTo}, command, [], waiver), number: r.number, sends: r.text,
      ...o.finding && r === o.reasons?.at(-1) ? {finding: o.finding} : {}};
  }));
  const exits = [...ready, ...reasons, ...(item.decision?.options ?? []).map((o): Exit => {
    const text = {do: o.label, leadsTo: o.leadsTo}, to = (command: string, needs?: Permission[], ownerOnly?: boolean) => exit(look, link, text, command, needs, ownerOnly);
    switch (o.action) {
      case 'accept': return blocking ? to(run('work', 'accept', ...at, '--waive-checks', '--text', 'WHY'), [], true) : to(run('work', 'accept', ...at), ['accept_work']);
      case 'send_back': return to(run('work', 'send-back', ...at, '--text', 'TEXT'));
      case 'answer': return to(run('work', 'answer', ...at, ...kind === 'turn_failed' || kind === 'finish_unassigned' ? [] : ['--text', 'TEXT']));
      case 'ask_again': return to(run('work', 'ask-again', ...at));
      case 'refuse_step': return to(run('work', 'refuse-step', ...at), [], true);
      case 'extend': return to(run('work', 'extend', ...at), [], true);
      case 'signed_in': return to(run('work', 'signed-in', ...at), [], true);
      case 'decline_sign_in': return to(run('work', 'decline-sign-in', ...at), [], true);
      case 'renew_sign_in': return to(run('work', 'renew-sign-in', ...at), [], true);
      case 'start_all': return to(run('plan', 'start', '--plan', item.planId ?? 'ID', '--wait', id), ['start_plans', 'accept_work']);
      case 'start_selected': return to(run('plan', 'start', '--plan', item.planId ?? 'ID', '--items', '1,2', '--wait', id), ['start_plans', 'accept_work']);
      default: return to(run('work', 'stop', '--item', item.id));
    }
  })];
  if (look.access && kind === 'sign_in' && !exits.length) exits.push({do: 'Sign in on the item\'s card', needs: 'the owner', link});
  const room = look.rooms?.get(item.roomId), where = [item.planTitle ?? plan?.title, step(item)].filter(Boolean).join(' · ');
  return {id, kind: 'item', ...item.code ? {code: item.questionCode ?? item.code} : {}, title: item.title, ...room ? {room} : {}, ...where ? {where} : {}, needs: kind, question: [item.decision?.notice, item.decision?.question || item.pending?.detail || item.title].filter(Boolean).join(' '),
    ...asked?.steps.length ? {steps: asked.steps} : {}, ...item.pending?.options?.length ? {choices: item.pending.options} : {}, ...item.decision?.recommendation ? {recommendation: item.decision.recommendation} : {},
    ...item.decision?.byDefault ? {byDefault: `${item.decision.byDefault.label} at ${item.decision.byDefault.at}`} : {},
    ...blocking ? {blockingChecks: blockingNames(item, item.decision?.options.some(o => o.action === 'accept') ? blocking : 10)} : {}, ...missed(item),
    ...item.briefing ? {briefing: shortBriefing(item.briefing)!} : {}, exits, link, since: item.updatedAt};
}

export function planWait(plan: WorkPlan, look: Look): Wait {
  const {run} = look, link = look.page.plan(plan.roomId, plan.id), id = planKey(plan), at = ['--plan', plan.id, '--wait', id] as const;
  const to = (text: {do: string; leadsTo?: string}, command: string, needs?: Permission[], ownerOnly?: boolean) => exit(look, link, text, command, needs, ownerOnly);
  const exits = (plan.decision?.options ?? []).map((option): Exit => {
    const o = {...option, do: option.label};
    switch (o.action) {
      case 'resume': return to(o, run('plan', 'resume', ...at), ['start_plans']);
      case 'accept': return to(o, run('plan', 'accept', ...at), ['accept_work']);
      case 'answer': return to(o, run('plan', 'answer', ...at, '--text', o.label), ['start_plans']);
      case 'revise': return to(o, run('work', 'plan', ...at, '--text', 'TEXT'));
      case 'extend': return to(o, run('plan', 'extend', ...at), [], true);
      default: return to(o, run('plan', 'stop', '--plan', plan.id));
    }
  });
  // One way out for all of them, so that a plan with many ended items stays short.
  const numbers = (list: WorkPlan['items']) => list.map(itemCode).join(', '), ended = endedItems(plan), held = plan.items.filter(i => i.status === 'blocked');
  if (ended.length) exits.push(to({do: `Run ${numbers(ended)} again`, leadsTo: 'One item at a time. It starts afresh; --maker or --reviewer change its agents.'}, run('plan', 'rerun', '--plan', plan.id, '--item', ended[0]!.code ?? ended[0]!.position), startNeeds(plan)));
  if (held.length) exits.push(to({do: `Let ${numbers(held)} go on without waiting`, leadsTo: 'One item at a time.'}, run('plan', 'edit', '--plan', plan.id, '--item', held[0]!.code ?? held[0]!.position, '--after', 'none'), startNeeds(plan)));
  if (!plan.decision && !['stopped', 'completed'].includes(plan.state)) exits.push(to({do: 'Stop plan', leadsTo: 'No further items start.'}, run('plan', 'stop', '--plan', plan.id)));
  const blocked = plan.items.find(i => i.blockedBy)?.blockedBy, room = look.rooms?.get(plan.roomId);
  return {id, kind: 'plan', ...plan.code ? {code: plan.code} : {}, title: plan.title, ...room ? {room} : {}, needs: plan.waitingFor ?? plan.state, question: plan.decision?.question ?? plan.pending ?? (blocked ? `Items wait: ${blocked}` : 'The plan needs a decision.'),
    ...plan.decision?.recommendation ? {recommendation: plan.decision.recommendation} : {}, ...plan.decision?.byDefault ? {byDefault: `${plan.decision.byDefault.label} at ${plan.decision.byDefault.at}`} : {},
    ...plan.briefing ? {briefing: shortBriefing(plan.briefing)!} : {}, exits, link, since: plan.updatedAt};
}
/** A plan nobody has started: only the person who follows it can go on. Not in the Inbox. */
export function draftWait(plan: WorkPlan, look: Look): Wait {
  const link = look.page.plan(plan.roomId, plan.id);
  return {id: key('draft', plan.id, plan.items.map(i => i.id)), kind: 'plan', ...plan.code ? {code: plan.code} : {}, title: plan.title, needs: 'start', question: plan.items.length ? 'The plan has not been started.' : 'The plan has no items and no planner is working on it.',
    exits: plan.items.length ? [exit(look, link, {do: 'Start the plan'}, look.run('plan', 'start', '--plan', plan.id), startNeeds(plan))] : [{do: 'Add an item', command: look.run('plan', 'add', '--plan', plan.id, '--title', 'TITLE', '--brief', 'FILE', '--maker', 'HANDLE', '--reviewer', 'HANDLE')}], link, since: plan.updatedAt};
}

const decide = (look: Look, link: string, id: string, choose: string, label: string, text?: string) =>
  exit(look, link, {do: label}, look.run('inbox', 'decide', '--id', id, '--choose', choose, ...text ? ['--text', text] : []), [], true);
export function stepWait(s: StepApproval, look: Look): Wait {
  const link = look.page.step(s.id);
  return {id: key('step', s.id), kind: 'step', ...s.itemCode ? {code: s.itemCode} : {}, title: s.title, room: s.roomTitle, where: s.agentName, needs: 'approval of a step', ...look.access ? {} : {read: look.run('inbox', 'show', '--id', s.id)}, question: s.detail ? short(s.detail, 600) : 'The agent waits until the owner allows or refuses this step.',
    // An assistant does not see the agent's options.
    exits: s.options.length ? s.options.map((o, i) => decide(look, link, s.id, String(i + 1), o.name)) : [{do: 'Allow or refuse the step', needs: 'the owner', link}],
    byDefault: `Answer by ${s.expiresAt} at the latest. ${s.programExpiresAt ? 'Program deadline: ' + s.programExpiresAt : 'The program may stop waiting earlier.'}`, link, since: s.createdAt};
}
export function requestWait(r: WaitingRequestItem, look: Look): Wait {
  const action = r.kind === 'action', link = action ? look.page.action(r.id) : look.page.decision(r.id), room = look.rooms?.get(r.roomId);
  return {id: key(r.kind, r.id), kind: r.kind, title: r.title, ...room ? {room} : {}, needs: action ? 'approval of an action' : 'a Council decision',
    question: look.access ? 'The owner decides this in Synauta.' : 'Read all of it before you decide.', ...look.access ? {} : {read: look.run('inbox', 'show', '--id', r.id)},
    exits: [decide(look, link, r.id, 'approve', 'Approve'), decide(look, link, r.id, 'reject', 'Reject'), ...action ? [] : [decide(look, link, r.id, 'ask', 'Ask for more', 'QUESTION')]],
    ...r.expiresAt ? {byDefault: `Expires at ${r.expiresAt}`} : {}, link, since: r.createdAt};
}
