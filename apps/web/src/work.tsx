// SPDX-License-Identifier: AGPL-3.0-only
// v0.4 Dispatch: work items in a room, across the workspace, and their detail.
import { navigate } from './work-navigation.js';
import { Code } from './work-code.js';
import { Advisor } from './advisor.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FINISH_BRANCHES, checkCommit, credentialInUrl, outputIdentity, type FinishIntegrationInput, type FinishTargetInput, type Room, type RoomParticipant, type TurnResultInput, type WorkItem, type WorkItemInput, type WorkPlan, type WorkTurn } from '@synauta/contracts';
import { api, errorText } from './api.js';
import { DelegationField, delegationLabel, decisionDetail } from './delegation.js';
import { NumberInput } from './number-input.js';
import { BriefingCard, TechnicalDetail } from './briefing.js';
import { ActedBy, type Actor } from './acted-by.js';
import { useDecision, useDecisionDraft, useDecisionRevision } from './decision-state.js';
import { DecisionCardView, DecisionFrame, legacyItemCard } from './decision-card.js';
import { MissedSteps, PermissionNote } from './permission-card.js';
import { StepApprovalCard, usePendingSteps } from './step-approvals.js';
import { SignInPanel, useCountdown } from './sign-in.js';
import { costText } from './billing.js';
import { ConnectorUpgrade, timeLeft } from './work-status.js';
import { WorkApproval } from './approval-inbox.js';
import { itemWaits as waits, itemStep, planProgress, pendingWork, roomWork, roomWorkBar, type PlanGroup, type WorkTarget } from './room-work.js';

type WorkEvent = {id: string; type: string; detail: Record<string, unknown>; actor?: Actor; createdAt: string};
type Detail = {item: WorkItem; turns: WorkTurn[]; events: WorkEvent[]};

export const STATE: Record<WorkItem['state'], string> = {
  queued: 'Queued', working: 'Working', waiting_for_agent: 'Waiting for agent', waiting_for_you: 'Waiting for you',
  ready_for_you: 'Awaiting acceptance', finishing: 'Finishing', accepted: 'Accepted', stopped: 'Stopped', failed: 'Failed',
};
const PENDING: Record<string, string> = {
  approve_plan: 'Approve item plan', ready: 'Awaiting acceptance', question: 'Question', blocked: 'Blocked', turn_failed: 'Turn failed',
  limit: 'Limit reached', repeated_finding: 'Repeated finding', approval_pending: 'Approval requested',
  review_proposal: 'Proposed items to review', approve_split: 'Split to approve', with_lead: 'With the lead', checks_blocking: 'Checks block completion', finish_unassigned: 'Finish needs an agent', finish_no_source: 'Nothing to integrate', finish_conflict: 'Finish stopped', sign_in: 'Sign-in needed', permission: 'Permission needed',
};
const PLAYBOOK = {make_and_review: 'Make and review', review: 'Review', plan: 'Planning', lead: 'Lead'} as const;
type Outcome = NonNullable<WorkItem['outcome']>;
/** How a work item or plan stands for the owner (P2). */
export const OUTCOME: Record<Outcome, string> = {completed: 'Completed', blocked: 'Blocked', needs_you: 'Needs you', ended_unmet: 'Ended unmet'};
function OutcomeBadge({outcome}: {outcome: Outcome | null}) {
  return outcome ? <span className={`work-outcome ${outcome}`}>{OUTCOME[outcome]}</span> : null;
}
/** The criteria an owner's acceptance would mark as met by their judgement: not met or not checked. */
export function unmetCriteria(item: Pick<WorkItem, 'criteria'>) {
  return item.criteria.filter(c => c.status !== 'met');
}
const CRITERION: Record<WorkItem['criteria'][number]['status'], string> = {met: 'Met', not_met: 'Not met', not_checked: 'Not checked'};
/** The server's work item limits when an item leaves them out (WORK_LIMIT_DEFAULTS). */
const WORK_LIMIT_DEFAULTS = {rounds: 4, turns: 12, seconds: 3 * 3600} as const;
const minutes = (s: number) => s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;
const ago = (iso: string) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };

function useWork(path: string, every = 5000) {
  const revisionId = useDecisionRevision();
  const [items, setItems] = useState<WorkItem[] | null>(null);
  const load = useCallback(async () => { setItems(await api<WorkItem[]>(path)); }, [path]);
  useEffect(() => {
    if (!path) { setItems(null); return; }
    let alive = true;
    const read = () => api<WorkItem[]>(path).then(value => { if (alive) setItems(value); }, () => {});
    void read(); const timer = setInterval(read, every);
    return () => { alive = false; clearInterval(timer); };
  }, [path, every, revisionId]);
  return [items, load] as const;
}

export function WorkRow({item, names, open}: {item: WorkItem; names: Map<string, string>; open: () => void}) {
  const holder = names.get(item.currentParticipantId ?? item.lastParticipantId ?? '') ?? item.turnAgent;
  return <button className={`work-row ${waits(item) ? 'waiting' : ''}`} onClick={open}>
    <span className="work-row-title"><strong><Code code={item.questionCode ?? item.code}/>{item.title}</strong><small>{[item.planTitle, item.stage ? `Turn · ${item.stage} · round ${item.round}` : `round ${item.round}`, holder, item.playbook === 'make_and_review' ? '' : PLAYBOOK[item.playbook]].filter(Boolean).join(' · ')}</small>
      {item.upgradeConnector && <ConnectorUpgrade compact name={item.upgradeConnector}/>}
      {item.pending?.kind === 'turn_failed' && <small>{item.pending.detail}</small>}</span>
    <span className="work-row-meta"><span><OutcomeBadge outcome={item.outcome}/> <span className={`work-state ${item.state}`}>{item.pending ? PENDING[item.pending.kind] : itemState(item)}{item.paused ? ' · paused' : ''}</span></span>
      <small>{item.lastResult ?? 'No result yet'} · {minutes(item.used.seconds)}{costText(item.used) ? ` · ${costText(item.used)}` : ''}</small></span>
  </button>;
}

type RoomView = {kind: 'list'} | {kind: 'new-item'} | {kind: 'new-plan'} | {kind: 'plan'; id: string} | {kind: 'item'; id: string; plan?: string};
const viewOf = (target: WorkTarget | null | undefined): RoomView => target ? target.kind === 'plan' ? {kind: 'plan', id: target.id} : {kind: 'item', id: target.id} : {kind: 'list'};

function useRoomPlans(roomId: string, every = 5000) {
  const revisionId = useDecisionRevision();
  const [plans, setPlans] = useState<WorkPlan[] | null>(null);
  const load = useCallback(async () => setPlans(await api<WorkPlan[]>(`/v1/rooms/${roomId}/plans`)), [roomId]);
  useEffect(() => {
    let alive = true;
    if (!roomId) return;
    const read = () => api<WorkPlan[]>(`/v1/rooms/${roomId}/plans`).then(value => { if (alive) setPlans(value); }, () => { if (alive) setPlans(p => p ?? []); });
    void read(); const timer = setInterval(read, every);
    return () => { alive = false; clearInterval(timer); };
  }, [roomId, every, revisionId]);
  return [plans, load] as const;
}

const WAIT: Record<string, string> = {
  waiting_for_parallel_place: 'the room is at its limit of independent items at the same time', waiting_for_agent: 'its agent is working on something else',
  waiting_for_connector: 'its agent\'s computer is at its limit', waiting_for_repository: 'another turn uses the repository',
  waiting_for_item: 'its last turn is not known to have stopped', waiting_for_plan_time: 'running turns hold the rest of the plan\'s time',
  agent_on_item: 'its agent is working on another item',
  room_busy: 'another turn runs in this room', waiting_for_room: 'another turn runs in this room', room_paused: 'the room is paused',
};
/** An item's state, and for a queued one what it waits for when that is known. */
export const itemState = (item: Pick<WorkItem, 'state' | 'waitReason'>) =>
  STATE[item.state] + (item.state === 'queued' && item.waitReason && WAIT[item.waitReason] ? `: ${WAIT[item.waitReason]}` : '');
/**
 * How far a plan is, in one line: items accepted, what is under way with its step, what is queued, the next milestone.
 * `items` are the room's work items, for the step each item under way is at.
 */
export function planProgressText(plan: WorkPlan, items: readonly WorkItem[] = []) {
  const p = planProgress(plan);
  const line = (list: typeof p.current) => list.map(i => { const w = items.find(x => x.id === i.workItemId); return `${i.code}${w?.stage ? ` (${w.stage} ${w.round})` : ''} ${i.spec.title}`; }).join(', ');
  const now = line(p.current.filter(i => i.status !== 'queued')), queued = line(p.current.filter(i => i.status === 'queued'));
  return [`${p.accepted} of ${p.total} selected item${p.total === 1 ? '' : 's'} accepted`, now ? `now ${now}` : '', queued ? `queued ${queued}` : '', p.nextMilestone ? `next milestone ${p.nextMilestone.code}` : ''].filter(Boolean).join(' · ');
}
function PlanRow({plan, items, open}: {plan: WorkPlan; items: readonly WorkItem[]; open: () => void}) {
  return <button className={`work-row plan-row ${plan.state === 'paused' || plan.waitingFor ? 'waiting' : ''}`} onClick={open}>
    <span className="work-row-title"><strong><Code code={plan.code}/>{plan.title}</strong><small>Plan · {planProgressText(plan, items)}</small></span>
    <span className="work-row-meta"><span><OutcomeBadge outcome={plan.outcome}/> <span className="work-state">{planNeeds(plan)}</span></span></span></button>;
}

function PlanGroupView({group: {plan, items: under}, all, names, setView}: {group: PlanGroup; all: readonly WorkItem[]; names: Map<string, string>; setView: (v: RoomView) => void}) {
  return <div className="work-plan-group"><PlanRow plan={plan} items={all} open={() => setView({kind: 'plan', id: plan.id})}/>
    {under.length > 0 && <div className="work-list work-plan-items">{under.map(i => <WorkRow key={i.id} item={i} names={names} open={() => setView({kind: 'item', id: i.id, plan: plan.id})}/>)}</div>}</div>;
}

/**
 * The room's Work panel, one list: what waits for you first, then each plan with its items under way, then single
 * work items. A plan's planning and lead turns open from the plan. One-off tasks and schedules open from the foot.
 */
export function RoomWork({room, participants, openRoomMessage, initial = null, openTasks}: {room: Room; participants: RoomParticipant[]; openRoomMessage?: () => void; initial?: WorkTarget | null; openTasks?: () => void}) {
  const [items, reload] = useWork(`/v1/rooms/${room.id}/work`);
  const [plans, reloadPlans] = useRoomPlans(room.id);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [view, setLocal] = useState<RoomView>(() => viewOf(initial));
  const setView = (next: RoomView) => {
    if (next.kind === 'item' || next.kind === 'plan') navigate(`#room=${room.id}&${next.kind}=${next.id}`);
    else if (next.kind === 'list' && initial) navigate('#room='+room.id+'&work');
    else setLocal(next);
  };
  const names = new Map(participants.map(p => [p.id, p.displayName]));
  const list = () => { void reload(); void reloadPlans(); setView({kind: 'list'}); };
  if (view.kind === 'new-item') return <NewWork room={room} participants={participants} cancel={list} created={id => { void reload(); setView({kind: 'item', id}); }}/>;
  if (view.kind === 'new-plan') return <NewPlan room={room} participants={participants} cancel={list} created={id => { void reloadPlans(); setView({kind: 'plan', id}); }}/>;
  if (view.kind === 'plan') return <PlanDetail id={view.id} participants={participants} items={items ?? []} back={list} openItem={id => setView({kind: 'item', id, plan: view.id})}/>;
  if (view.kind === 'item') { const from = view.plan ?? items?.find(i => i.id === view.id)?.planId; return <WorkItemDetail id={view.id} participants={participants} back={from ? () => setView({kind: 'plan', id: from}) : list} backLabel={from ? '← Plan' : '← Room work'} {...openRoomMessage ? {openRoom: openRoomMessage} : {}}/>; }
  const active = room.status === 'active', collaborative = room.mode === 'collaborative';
  const work = items && plans ? roomWork(items, plans) : null;
  return <div className="work-panel">
    <div className="work-panel-head"><p className="muted">A plan carries a goal through work items. A work item carries one brief between a maker and a reviewer until it is ready for you.</p>
      {active && <span className="work-panel-actions"><button className="primary" onClick={() => setView({kind: 'new-plan'})}>New plan</button>{collaborative && <button onClick={() => setView({kind: 'new-item'})}>New work item</button>}</span>}</div>
    {!collaborative && <p className="notice">Work items need a collaborative room.</p>}
    {work === null ? <p className="muted">Loading…</p> : <>
      {work.waiting.length > 0 && <section className="work-section"><h3>Needs you</h3>
        <RoomDecisions waiting={work.waiting} {...{expanded, setExpanded}} open={target => setView(viewOf(target))}/></section>}
      <section className="work-section"><h3>Plans</h3>{work.plans.length === 0 ? <p className="muted">{work.waiting.some(w => w.kind === 'plan') ? 'No other plans.' : 'No plans yet. A plan turns a goal into work items, proposed by a planner or added by you.'}</p>
        : <div className="work-list">{work.plans.map(g => <PlanGroupView key={g.plan.id} group={g} all={items ?? []} names={names} setView={setView}/>)}</div>}</section>
      <section className="work-section"><h3>Standalone work items</h3>{work.single.length === 0 ? <p className="muted">No standalone work items.</p>
        : <div className="work-list">{work.single.map(item => <WorkRow key={item.id} item={item} names={names} open={() => setView({kind: 'item', id: item.id})}/>)}</div>}</section>
    </>}
    <Advisor roomId={room.id} kind="history"/>
    {openTasks && <div className="work-panel-foot"><button className="text-button" onClick={openTasks}>One-off tasks and schedules</button><small className="muted">Ask one agent once, or on a schedule, without a reviewer.</small></div>}
  </div>;
}

/** What waits for you in this room, or how its running plans stand, above the conversation. */
export function RoomWorkBar({bar, items, open}: {
  bar: ReturnType<typeof roomWorkBar>; items: WorkItem[]; open: (target: WorkTarget) => void;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);

  const {waiting} = bar;
  const [all, setAll] = useState(false);
  if (!waiting.length && !bar.running.length) return null;
  return <div className={`notice work-bar ${waiting.length ? 'waiting room-decisions' : ''}`}>{waiting.length ? <>
    <strong>Needs you</strong>
    <RoomDecisions {...{waiting, expanded, setExpanded, open}}/>
    </>
    : <span className="work-bar-entries">{bar.running.slice(0, all ? undefined : 2).map(plan => <button key={plan.id} className="text-button" onClick={() => open({kind: 'plan', id: plan.id})}>Plan <Code code={plan.code}/>“{plan.title}”: {planProgressText(plan, items)}</button>)}{bar.running.length > 2 && <button onClick={() => setAll(!all)}>{all ? 'Show fewer' : 'Show all'}</button>}</span>}
  </div>;
}

type Waiting = ReturnType<typeof roomWork>['waiting'];
export function RoomDecisions({waiting, expanded, setExpanded, open}: {
  waiting: Waiting; expanded: string | null; setExpanded: (id: string | null) => void;
  open: (target: WorkTarget) => void;
}) {
  return waiting.map(w => {
    const id = w.kind === 'plan' ? w.plan.id : w.item.id;
    return <div key={id}>
      <button type="button" className="text-button" aria-expanded={expanded === id} onClick={() => setExpanded(expanded === id ? null : id)}>
        {w.kind === 'plan' ? `Plan ${w.plan.code} “${w.plan.title}” · ${planNeeds(w.plan)}` : `${w.item.questionCode ?? w.item.code} ${w.item.title} · ${w.item.pending ? PENDING[w.item.pending.kind] : STATE[w.item.state]}`}
      </button>
      {expanded === id && (w.kind === 'plan'
        ? <PlanInboxItem plan={w.plan} openPlan={() => open({kind: 'plan', id})}/>
        : <WorkInboxItem item={w.item} openPlan={(_, planId) => open({kind: 'plan', id: planId})} openWork={() => open({kind: 'item', id})}/>)}
    </div>;
  });
}

export function DecisionLinks({waiting, open}: {waiting: Waiting; open: (target: WorkTarget) => void}) {
  if (!waiting.length) return null;
  return <section aria-label="Needs you">{waiting.map(w => {
    const target = w.kind === 'plan' ? w.plan : w.item;
    return <div key={target.id}>{target.title} · {target.decision?.question ?? (w.kind === 'plan' ? planNeeds(w.plan) : w.item.pending?.detail)}
      <button className="small-button" onClick={() => open({kind: w.kind, id: target.id})}>Open decision</button>
    </div>;
  })}</section>;
}

/** What each agent in the room works on, as "#10 · make 1", for the participants panel. */
export function useRoomWorkSteps(roomId: string | null) {
  const [items] = useWork(roomId ? `/v1/rooms/${roomId}/work` : '', 10000);
  const current = (items ?? []).filter(i => i.roomId === roomId);
  const [plans] = useRoomPlans(roomId ?? '', 10000);
  const roomPlans = (plans ?? []).filter(p => p.roomId === roomId);
  return {plans:roomPlans, bar:roomWorkBar(current, roomPlans), items:current};
}

/** The workspace Work page, waiting-for-you first. */
/** The agents of a room, for choosing who does the work. */
function useParticipants(roomId: string | undefined) {
  const [participants, setParticipants] = useState<RoomParticipant[]>([]);
  useEffect(() => { if (roomId) void api<RoomParticipant[]>(`/v1/rooms/${roomId}/participants`).then(setParticipants, () => setParticipants([])); }, [roomId]);
  return participants;
}
export function WorkPage({rooms, close, openRoom, initialId = null}: {rooms: Room[]; close: () => void; openRoom: (id: string) => void; initialId?: string | null}) {
  const [items] = useWork('/v1/work', 10000);
  const selected = initialId;
  const [participants, setParticipants] = useState<RoomParticipant[]>([]);
  const item = items?.find(i => i.id === selected);
  const roomId = item?.roomId;
  useEffect(() => { if (roomId) void api<RoomParticipant[]>(`/v1/rooms/${roomId}/participants`).then(setParticipants, () => setParticipants([])); }, [roomId]);
  const title = new Map(rooms.map(r => [r.id, r.title]));
  return <section className="governance-page" aria-label="Work">
    <header className="governance-header"><div><div className="eyebrow">YOUR WORKSPACE</div><h1>Work</h1></div><button onClick={close}>Back to rooms</button></header>
    {selected ? <>{item && <button onClick={() => openRoom(item.roomId)}>Room · {title.get(item.roomId)}</button>}
      <WorkItemDetail id={selected} participants={participants} back={() => navigate('#work')}/></> : <>
      <p>Every work item across your rooms. Items waiting for you come first; start new work from Room work.</p>
      {items === null ? <p className="muted">Loading…</p> : items.length === 0 ? <p className="muted">No work items yet.</p>
        : <div className="work-list">{items.filter(i => i.playbook !== 'plan' && i.playbook !== 'lead').map(i => <div key={i.id}><div className="work-room">{title.get(i.roomId) ?? 'Room'}</div><WorkRow item={i} names={new Map()} open={() => navigate('#work='+i.id)}/></div>)}</div>}
    </>}
  </section>;
}

/**
 * One work item waiting for the owner in the Inbox: where it is, then its briefing and the decision itself, so the
 * owner answers here without opening the item.
 */
export function WorkInboxItem({item, room, openWork, openPlan, initialPlan}: {openPlan?: ((roomId: string, planId: string) => void) | undefined; initialPlan?: WorkPlan | undefined; item: WorkItem; room?: string; openWork: (id: string) => void; changed?: () => void}) {
  const status = item.pending ? PENDING[item.pending.kind] : STATE[item.state];
  const participants = useParticipants(item.roomId);
  // Where the item is, so the owner knows which room and plan item asks: "Synauta 0.4.2 · #10 · make 2".
  const where = [room, item.planTitle, itemStep(item), participants.find(p => p.id === (item.currentParticipantId ?? item.lastParticipantId))?.displayName ?? item.turnAgent].filter(Boolean).join(' · ');
  return <div className="inbox-item inbox-act"><div className="inbox-act-head">{where && <div className="work-room">{where}</div>}<strong><Code code={item.questionCode ?? item.code}/>{item.title}</strong> <OutcomeBadge outcome={item.outcome}/> <span className={`work-state ${item.state}`}>{status}</span>
    <small className="muted"> · waiting since {ago(item.updatedAt)}</small> <button className="small-button" onClick={() => openWork(item.id)}>{item.playbook === 'plan' ? 'Open planning turn' : item.playbook === 'lead' ? 'Open lead turn' : 'Open work item'}</button>
      {item.planId && openPlan && <button className="small-button" onClick={() => openPlan(item.roomId, item.planId!)}>Open plan</button>}</div>
    <WorkItemDetail id={item.id} initial={item} {...initialPlan ? {initialPlan} : {}} participants={participants} back={() => openWork(item.id)} gateOnly/></div>;
}
/** Work items and work plans waiting for the owner, for the Inbox. */
export function WorkInbox({items, plans, openWork, openRoom, openPlan}: {items: WorkItem[]; plans: WorkPlan[]; openWork: (id: string) => void; openRoom?: (id: string) => void; openPlan?: (roomId: string, planId: string) => void}) {
  const [rooms, setRooms] = useState<Map<string, string>>(new Map());
  useEffect(() => { void api<Room[]>('/v1/rooms').then(list => setRooms(new Map(list.map(room => [room.id, room.title]))), () => {}); }, []);
  const {waitingItems: waiting, waitingPlans: visiblePlans} = pendingWork(items, plans);
  if (!waiting.length && !visiblePlans.length) return null;
  return <>
    {waiting.length > 0 && <section className="inbox-section"><h2>Work items</h2>{waiting.map(item => <WorkInboxItem key={item.id} item={item} openPlan={openPlan} initialPlan={plans.find(p => p.id === item.planId)} {...rooms.has(item.roomId) ? {room: rooms.get(item.roomId)!} : {}} openWork={openWork}/>)}</section>}
    {visiblePlans.length > 0 && <section className="inbox-section"><h2>Plans</h2>{visiblePlans.map(plan => <PlanInboxItem key={plan.id} plan={plan} {...rooms.has(plan.roomId) ? {room: rooms.get(plan.roomId)!} : {}} {...openRoom ? {openRoom} : {}} {...openPlan ? {openPlan} : {}}/>)}</section>}
  </>;
}
export function PlanInboxItem({plan, room, openRoom, openPlan}: {plan: WorkPlan; room?: string; openRoom?: (id: string) => void; openPlan?: (roomId: string, planId: string) => void}) {
  const open = () => openPlan ? openPlan(plan.roomId, plan.id) : openRoom?.(plan.roomId);
  const participants = useParticipants(plan.roomId);
  return <div className="inbox-item inbox-act"><div className="inbox-act-head">{room && <div className="work-room">{room}</div>}<strong><Code code={plan.code}/>{plan.title}</strong> <OutcomeBadge outcome={plan.outcome}/> <span className="work-state paused">{planNeeds(plan)}</span>
    <small className="muted"> · {plan.state === 'paused' ? 'paused' : 'updated'} {ago(plan.updatedAt)}</small> {(openPlan || openRoom) && <button className="small-button" onClick={open}>Open plan</button>}</div>
    <PlanDetail id={plan.id} initial={plan} participants={participants} back={open} openItem={open} gateOnly/></div>;
}

function NewWork({room, participants, cancel, created}: {room: Room; participants: RoomParticipant[]; cancel: () => void; created: (id: string) => void}) {
  return <ItemForm participants={participants} cancel={cancel} submitLabel="Start work" busyLabel="Starting…" submit={async body => created((await api<WorkItem>(`/v1/rooms/${room.id}/work`, 'POST', body)).id)}/>;
}

/** The fields of a work item: for starting one now, or for proposing or editing one in a plan. */
function ItemForm({participants, initial, cancel, submit, submitLabel, busyLabel}: {participants: RoomParticipant[]; initial?: WorkItemInput; cancel: () => void; submit: (body: object) => Promise<void>; submitLabel: string; busyLabel: string}) {
  const agents = participants.filter(p => p.enabled);
  const [title, setTitle] = useState(initial?.title ?? ''), [brief, setBrief] = useState(initial?.brief ?? ''), [acceptance, setAcceptance] = useState(initial?.acceptance.join('\n') ?? '');
  const [playbook, setPlaybook] = useState<'make_and_review' | 'review'>(initial?.playbook ?? 'make_and_review');
  const [maker, setMaker] = useState(initial?.makerId ?? agents[0]?.id ?? ''), [reviewer, setReviewer] = useState(initial?.reviewerIds[0] ?? agents[1]?.id ?? ''), [second, setSecond] = useState(initial?.reviewerIds[1] ?? '');
  const [planFirst, setPlanFirst] = useState(initial?.planFirst ?? false), [finish, setFinish] = useState(initial?.finishInstruction ?? '');
  const [repository, setRepository] = useState(initial?.finishTarget?.repository ?? '');
  const [rounds, setRounds] = useState(initial?.limits.rounds ?? 4), [turns, setTurns] = useState(initial?.limits.turns ?? 12), [hours, setHours] = useState((initial?.limits.seconds ?? 10800) / 3600), [turnHours, setTurnHours] = useState((initial?.limits.turnSeconds ?? 7200) / 3600);
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true); setError('');
    try {
      await submit({title, brief, acceptance: acceptance.split('\n').map(s => s.trim()).filter(Boolean), playbook,
        ...(playbook === 'make_and_review' ? {makerId: maker, planFirst, finishInstruction: finish.trim() || null,
          finishTarget: finish.trim() && repository.trim() ? {kind: 'repository', repository: repository.trim(), branch: FINISH_BRANCHES[0]} : null} : {}),
        reviewerIds: [reviewer, ...(playbook === 'review' && second ? [second] : [])], limits: {rounds, turns, seconds: Math.round(hours * 3600), turnSeconds: Math.round(turnHours * 3600)}});
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const pick = (value: string, set: (v: string) => void, exclude: string[], optional = false) => <select value={value} onChange={e => set(e.target.value)} required={!optional}>
    {optional && <option value="">None</option>}
    {agents.filter(a => !exclude.includes(a.id) || a.id === value).map(a => <option key={a.id} value={a.id}>{a.displayName} (@{a.handle})</option>)}
  </select>;
  return <form className="settings-form work-form" onSubmit={e => { e.preventDefault(); void send(); }}>
    <label>Title<input value={title} onChange={e => setTitle(e.target.value)} maxLength={200} required placeholder="What should get done"/></label>
    <label>Brief<textarea value={brief} onChange={e => setBrief(e.target.value)} maxLength={20000} rows={7} required placeholder="Context, constraints, where the work lives, what good looks like"/></label>
    <label>Acceptance criteria <small>(one per line, optional)</small><textarea value={acceptance} onChange={e => setAcceptance(e.target.value)} rows={3}/></label>
    <fieldset><legend>Playbook</legend>
      <label className="check"><input type="radio" checked={playbook === 'make_and_review'} onChange={() => setPlaybook('make_and_review')}/> Make and review: a maker works, a reviewer checks, until approved</label>
      <label className="check"><input type="radio" checked={playbook === 'review'} onChange={() => setPlaybook('review')}/> Review: one or two reviewers check existing work</label>
    </fieldset>
    {playbook === 'make_and_review' && <label>Maker{pick(maker, setMaker, [reviewer])}</label>}
    <label>Reviewer{pick(reviewer, setReviewer, [maker, second].filter(Boolean))}</label>
    {playbook === 'review' && <label>Second reviewer <small>(optional)</small>{pick(second, setSecond, [reviewer], true)}</label>}
    {playbook === 'make_and_review' && <>
      <label className="check"><input type="checkbox" checked={planFirst} onChange={e => setPlanFirst(e.target.checked)}/> Ask the maker for a plan first, and wait for my approval</label>
      <label>Finish instruction <small>(optional, carried out by the maker after you accept)</small><input value={finish} onChange={e => setFinish(e.target.value)} maxLength={2000} placeholder="For example: open a pull request"/></label>
      <label>Finish target repository <small>(optional; the maker integrates the accepted branch into {FINISH_BRANCHES[0]}, never into main)</small><input value={repository} onChange={e => setRepository(e.target.value)} maxLength={300} disabled={!finish.trim()} placeholder="For example: example/app"/></label>
    </>}
    <fieldset className="work-limits"><legend>Limits</legend>
      <label>Review rounds<NumberInput min={1} max={12} value={rounds} onValue={value => setRounds(value)}/></label>
      <label>Turns<NumberInput min={1} max={40} value={turns} onValue={value => setTurns(value)}/></label>
      <label>Execution hours<NumberInput min={0.1} max={24} step="any" value={hours} onValue={value => setHours(value)}/></label>
      <label>Hours per turn<NumberInput min={0.1} max={24} step="any" value={turnHours} onValue={value => setTurnHours(value)}/></label>
    </fieldset>
    <p className="muted">Each agent keeps its own tools and permissions. Agents need a connector from Synauta 0.4 or later.</p>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="form-actions"><button type="button" onClick={cancel}>Cancel</button><button className="primary" disabled={busy || agents.length < (playbook === 'review' ? 1 : 2)}>{busy ? busyLabel : submitLabel}</button></div>
  </form>;
}

/** An edited item keeps what the form does not show: its references and its cost allowance. */
function keepUnshown(spec: WorkItemInput, body: Partial<WorkItemInput>) {
  return {...body, messageIds: spec.messageIds, attachmentIds: spec.attachmentIds, limits: {...spec.limits, ...body.limits}};
}

const PLAN_STATE: Record<WorkPlan['state'], string> = {draft: 'Not started', running: 'Running', paused: 'Paused', done: 'Done', completed: 'Completed', stopped: 'Stopped'};
const ITEM_STATUS = (status: WorkPlan['items'][number]['status']) => status === 'proposed' ? 'Proposed' : status === 'selected' ? 'Selected, waiting its turn' : status === 'blocked' ? 'Blocked' : STATE[status];
/** Runs a stopped or failed plan item again, after the owner picks its agents. */
function RerunItem({planId, item, participants, busy, act}: {planId: string; item: WorkPlan['items'][number]; participants: RoomParticipant[]; busy: boolean; act: (fn: () => Promise<unknown>) => Promise<void>}) {
  const [open, setOpen] = useState(false);
  const [maker, setMaker] = useState(item.spec.makerId ?? ''), [reviewer, setReviewer] = useState(item.spec.reviewerIds[0] ?? '');
  const agents = participants.filter(p => p.enabled);
  const review = item.spec.playbook === 'review';
  if (!open) return <div className="form-actions"><button className="primary" disabled={busy} onClick={() => setOpen(true)}>Run {item.code} again…</button></div>;
  const reviewers = [reviewer, ...item.spec.reviewerIds.slice(1)].filter((v, n, all) => v && all.indexOf(v) === n);
  const choose = (value: string, set: (v: string) => void, label: string) => <label>{label}<select value={value} onChange={e => set(e.target.value)}>
    {agents.map(p => <option key={p.id} value={p.id}>{p.displayName} (@{p.handle})</option>)}</select></label>;
  return <form className="work-gate rerun-form" onSubmit={e => { e.preventDefault(); void act(() => api(`/v1/plans/${planId}/items/${item.id}/rerun`, 'POST', agents.length ? {...review ? {} : {makerId: maker}, reviewerIds: reviewers} : {})).then(() => setOpen(false)); }}>
    <strong>Run {item.code} again</strong>
    <small className="muted">The earlier attempt stays in the history. Items that depend on this one wait for it again.</small>
    {agents.length > 0 && <div className="rerun-agents">{!review && choose(maker, setMaker, 'Maker')}{choose(reviewer, setReviewer, 'Reviewer')}</div>}
    {!review && maker && reviewers.includes(maker) && <p className="error">The maker cannot also review the work.</p>}
    <div className="form-actions"><button type="button" onClick={() => setOpen(false)}>Cancel</button><button className="primary" disabled={busy || (!review && reviewers.includes(maker))}>Run work item again</button></div>
  </form>;
}
/** Why a plan is in the Inbox. */
export function planNeeds(plan: WorkPlan) {
  if (plan.waitingFor === 'proposal' && plan.proposalReady === false) return 'Planner needs you';
  return plan.waitingFor ? {paused: 'Paused', proposal: 'Proposal to review', split: 'Split to approve', lead: 'The lead needs you', blocked: 'Items blocked', acceptance: 'Ready to accept'}[plan.waitingFor] : PLAN_STATE[plan.state];
}
/** Turns, time and cost across a plan's work items. */
export function planTotals(plan: WorkPlan) {
  const cost = costText(plan.totals);
  return `${plan.totals.turns} turn${plan.totals.turns === 1 ? '' : 's'}, ${minutes(plan.totals.seconds)} of ${minutes(plan.limits.seconds)}${cost ? `, ${cost}` : ''}${plan.limits.costUsd != null ? ` (metered $${plan.totals.meteredUsd.toFixed(2)} of $${plan.limits.costUsd})` : ''}`;
}

/** The allowance form's starting values (P5): one more hour than now, and the current cost limit. */
function planExtension(plan: WorkPlan) {
  return {hours: Math.min(336, Math.max(plan.limits.seconds, plan.totals.seconds) / 3600 + 1), cost: plan.limits.costUsd == null ? '' : String(plan.limits.costUsd)};
}
/** What the plan asked of the owner (P10). */
export function planMeasures(plan: WorkPlan) {
  const m = plan.measures;
  return `Asked you ${m.decisions} decision${m.decisions === 1 ? '' : 's'} · waited ${minutes(m.waitedSeconds)} for you · agents worked ${minutes(m.workedSeconds)}`;
}
function AutonomyField({value, change, disabled = false}: {value: WorkPlan['autonomy']; change: (v: WorkPlan['autonomy']) => void; disabled?: boolean}) {
  return <label>Ask me<select value={value} disabled={disabled} onChange={e => change(e.target.value as WorkPlan['autonomy'])}>
    <option value="milestones">At milestones: approved reviews accept items; I decide at milestones and on what only I can decide</option>
    <option value="every_step">At every step: plans, approved reviews and repeated findings come to me</option></select></label>;
}
/** The plan's lead (P10, experimental and off unless the owner chooses one): an agent that integrates accepted work, turns findings into items and settles items out of rounds. */
function LeadField({plan, participants, busy, save}: {plan: WorkPlan; participants: RoomParticipant[]; busy: boolean; save: (lead: {participantId: string; integration: string} | null) => Promise<void>}) {
  const [lead, setLead] = useState(plan.leadId ?? ''), [integration, setIntegration] = useState(plan.integration);
  const changed = lead !== (plan.leadId ?? '') || (Boolean(lead) && integration.trim() !== plan.integration);
  return <form className="plan-lead" onSubmit={e => { e.preventDefault(); void save(lead ? {participantId: lead, integration: integration.trim()} : null); }}>
    <label>Lead: integrates accepted work, turns findings into items, settles items that run out of rounds<select value={lead} onChange={e => setLead(e.target.value)}>
      <option value="">No lead</option>{participants.filter(p => p.enabled).map(p => <option key={p.id} value={p.id}>{p.displayName} (@{p.handle})</option>)}</select></label>
    {lead && <label>How the lead integrates accepted work<textarea rows={2} maxLength={4000} value={integration} onChange={e => setIntegration(e.target.value)} placeholder="For example: merge each accepted branch into release/next and run the tests"/></label>}
    <button disabled={busy || !changed}>Save lead</button></form>;
}
/** Check names, one per line, as the owner types them (Q2). */
export function checkNames(text: string): string[] {
  const seen = new Set<string>(), names: string[] = [];
  // One name per line: names can contain commas, such as "CI / test (macos, node 26)".
  for (const n of text.split('\n').map(s => s.trim()).filter(Boolean)) { const key = n.replace(/\s+/g, ' ').toLowerCase(); if (!seen.has(key)) { seen.add(key); names.push(n.slice(0, 200)); } }
  return names.slice(0, 40);
}
/** External checks the owner does not require, for a plan's items or one item (Q2): every other reported check is required. */
function NotRequiredField({names, busy, save, scope}: {names: string[]; busy: boolean; save: (names: string[]) => Promise<void>; scope: string}) {
  const [value, setValue] = useState(names.join('\n'));
  const changed = checkNames(value).join('\n') !== names.join('\n');
  return <form className="plan-milestone" onSubmit={e => { e.preventDefault(); void save(checkNames(value)); }}>
    <label>External checks not required for {scope} <small>(one name per line, in addition to inherited exemptions)</small><textarea rows={2} maxLength={9000} value={value} onChange={e => setValue(e.target.value)} placeholder="For example: license/cla"/></label>
    <button disabled={busy || !changed}>Save checks</button></form>;
}
function MilestoneField({item, busy, save}: {item: WorkPlan['items'][number]; busy: boolean; save: (milestone: string | null) => Promise<void>}) {
  const [value, setValue] = useState(item.milestone ?? '');
  return <form className="plan-milestone" onSubmit={e => { e.preventDefault(); void save(value.trim() || null); }}>
    <label>Milestone: what you can try once this item is accepted (the plan pauses there)<input value={value} maxLength={1000} onChange={e => setValue(e.target.value)} placeholder="Not a milestone"/></label>
    <button disabled={busy || value.trim() === (item.milestone ?? '')}>Save milestone</button></form>;
}

function NewPlan({room, participants, cancel, created}: {room: Room; participants: RoomParticipant[]; cancel: () => void; created: (id: string) => void}) {
  const [title, setTitle] = useState(''), [goal, setGoal] = useState(''), [planner, setPlanner] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [autonomy, setAutonomy] = useState<WorkPlan['autonomy']>('milestones');
  const agents = participants.filter(p => p.enabled);
  return <form className="settings-form work-form" onSubmit={e => { e.preventDefault(); setBusy(true); setError(''); void api<WorkPlan>(`/v1/rooms/${room.id}/plans`, 'POST', {title, goal, autonomy, ...planner ? {planner: {participantId: planner}} : {}}).then(p => created(p.id), x => setError(errorText(x))).finally(() => setBusy(false)); }}>
    <label>Title<input value={title} onChange={e => setTitle(e.target.value)} maxLength={200} required placeholder="What this plan achieves"/></label>
    <label>Goal or plan document<textarea value={goal} onChange={e => setGoal(e.target.value)} maxLength={20000} rows={8} required={Boolean(planner)} placeholder="The goal in your words, or paste the plan document"/></label>
    <label>Load a plan document from a text file<input type="file" accept=".md,.txt,text/plain,text/markdown" onChange={e => { const file = e.target.files?.[0]; if (file) void file.text().then(text => setGoal(text.slice(0, 20000))); }}/></label>
    <label>Planner<select value={planner} onChange={e => setPlanner(e.target.value)}>
      <option value="">No planner: I add the items myself</option>
      {agents.map(p => <option key={p.id} value={p.id}>{p.displayName} (@{p.handle})</option>)}</select></label>
    {room.delegation?.enabled ? <p>Room delegation applies. <button type="button" onClick={() => navigate('#room='+room.id+'&settings')}>Room settings</button></p> : <AutonomyField value={autonomy} change={setAutonomy}/>}
    <p className="muted">{planner ? 'The planner reads the goal and proposes the work items, with a briefing for you. You then edit, select and start them, or ask for a revision. Planning is a turn with the same limits as other work.' : 'Add work items to the plan next.'} Nothing starts until you select items and start them.</p>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="form-actions"><button type="button" onClick={cancel}>Cancel</button><button className="primary" disabled={busy}>Create plan</button></div>
  </form>;
}

// A planner can also stop with a question or a sign-in before proposing anything.


export function PlanDetail({id, participants, back, openItem, gateOnly = false, initial, items}: {items?: WorkItem[] | undefined; id: string; participants: RoomParticipant[]; back: () => void; openItem: (id: string) => void; gateOnly?: boolean; initial?: WorkPlan}) {
  const revisionId = useDecisionRevision();
  const [plan, setPlan] = useState<WorkPlan | null>(initial ?? null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<'new' | string | null>(null), [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState('');
  const decisionId = plan?.decision?.decisionId;
  const {note: revision, setNote: setRevision, busy, run} = useDecision(decisionId ?? 'plan/' + id);
  const [answer, setAnswer] = useDecisionDraft((decisionId ?? 'plan/' + id) + '/answer');
  const [extend, setExtend] = useState<{hours: number; cost: string} | null>(null);
  const reading = useRef(0);
  const load = useCallback(async () => {
    const version = ++reading.current;
    const value = await api<WorkPlan>(`/v1/plans/${id}`);
    if (version === reading.current) setPlan(value);
  }, [id]);
  useEffect(() => { void load().catch(e => setError(errorText(e))); const t = setInterval(() => void load().catch(() => {}), 4000); return () => clearInterval(t); }, [load, revisionId]);
  useEffect(() => setExtend(null), [decisionId]);
  const act = async (fn: () => Promise<unknown>) => {
    await run(fn, setError);
  };
  if (!plan) return gateOnly ? <p className="muted">{error || 'Loading…'}</p> : <div className="work-detail"><button className="text-button" onClick={back}>← Room work</button>{error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>}</div>;
  const name = (pid?: string | null) => pid ? participants.find(p => p.id === pid)?.displayName ?? 'Agent' : '—';
  const editable = plan.state !== 'stopped';
  const item = editing && editing !== 'new' ? plan.items.find(i => i.id === editing) : undefined;
  // The item being edited was removed or started elsewhere: never save it as a new item.
  if (editing && editing !== 'new' && (!item || item.workItemId)) return <div className="work-detail"><button className="text-button" onClick={() => setEditing(null)}>← {plan.title}</button>
    <p className="error" role="alert">This item was removed or has started since you began editing it. Your changes were not saved.</p></div>;
  if (editing) return <div className="work-detail"><button className="text-button" onClick={() => setEditing(null)}>← {plan.title}</button><h2>{item ? 'Edit item' : 'Add item'}</h2>
    <ItemForm participants={participants} {...item ? {initial: item.spec} : {}} cancel={() => setEditing(null)} submitLabel={item ? 'Save item' : 'Add item'} busyLabel="Saving…"
      submit={async body => { setPlan(item ? await api<WorkPlan>(`/v1/plans/${id}/items/${item.id}`, 'PATCH', {spec: keepUnshown(item.spec, body as Partial<WorkItemInput>)}) : await api<WorkPlan>(`/v1/plans/${id}/items`, 'POST', body)); setEditing(null); }}/></div>;
  const selection = planSelection(plan, checked, editable), startable = selection.checked;
  // What the plan asks of the owner, and its allowance form: shown on the plan page and, alone, in the Inbox.
  // Items that ended without being accepted: the owner can run each again, with other agents if needed.
  const ended = plan.items.filter(i => (i.status === 'stopped' || i.status === 'failed') && !i.replacedBy.length);
  const revisionNeeded = plan.decision?.options.some(o => o.action === 'revise');
  const planningWait = plan.planningWait ?? (plan.waitingFor === 'proposal' ? plan.planningItemId : null);
  // A paused plan can still queue items for resume. An active proposal
  // already has its selection form inside the planning item's card.
  const showSelection = !planningWait || plan.state === 'paused';
  const derived = planningWait || plan.items.some(i => ['waiting_for_you', 'ready_for_you'].includes(i.status)) || plan.waitingFor === 'lead' || plan.waitingFor === 'split';
  const planGate = (plan.decision || ended.length > 0 || (!derived && (plan.pending || plan.briefing))) && <div className="work-gate">
      {plan.decision ? <DecisionFrame kind="plan" id={plan.id} roomId={plan.roomId} decisionId={decisionId} busy={busy} step={planNeeds(plan)}
        evidence={plan.briefing && <BriefingCard briefing={plan.briefing} name={name}/>}>
      {revisionNeeded && <textarea aria-label="Changes for the planner" value={revision} onChange={e => setRevision(e.target.value)} rows={2} maxLength={6000} placeholder="Write a note to ask for changes"/>}
      {plan.decision?.options.some(o => o.action === 'answer') && <textarea className="decision-note" value={answer} onChange={e => setAnswer(e.target.value)} rows={2} maxLength={6000} placeholder="Answer in your own words, then choose the option it is closest to"/>}
      {!extend && <DecisionCardView roomId={plan.roomId} card={plan.decision} busy={busy}
        secondaryActions={plan.decision.options.some(o => o.action === 'answer') &&
          <button disabled={busy} onClick={() => void act(() => api(`/v1/plans/${id}/control`, 'POST', {action: 'resume', decisionId}))}>Resume without answering</button>} note={revision} choose={(action, label) => {
        if (action === 'answer') void act(() => api(`/v1/plans/${id}/answer`, 'POST', {note: answer.trim() ? `${label}: ${answer.trim()}` : label, decisionId, ...plan.leadQuestionId ? {questionId: plan.leadQuestionId} : {}}));
        else if (action === 'resume' || action === 'accept') void act(() => api(`/v1/plans/${id}/control`, 'POST', {action, decisionId}));
        else if (action === 'stop') { if (window.confirm('Stop this plan? No further items start.')) void act(() => api(`/v1/plans/${id}/control`, 'POST', {action: 'stop', decisionId})); }
        else if (action === 'revise') void act(() => api(`/v1/plans/${id}/revise`, 'POST', {note: revision, decisionId}));
        else if (action === 'extend') setExtend(planExtension(plan));
      }}/>}
      </DecisionFrame> : !derived && plan.briefing && <BriefingCard briefing={plan.briefing} name={name}/>}
      {editable && ended.length > 0 && <div className="plan-ended">{ended.map(i => <div key={i.id} className="plan-ended-item">
        <span><Code code={i.code}/>{i.spec.title} <span className={`work-state ${i.status}`}>{ITEM_STATUS(i.status)}</span></span>
        <RerunItem planId={id} item={i} participants={participants} busy={busy} act={act}/></div>)}</div>}
      {plan.pending && (!derived || plan.decision) && (plan.briefing ? <TechnicalDetail open><p className="pre">{plan.pending}</p></TechnicalDetail> : <p className="pre">{plan.pending}</p>)}</div>;
  const planExtend = extend && <form className="work-gate" onSubmit={e => { e.preventDefault(); void act(() => api(`/v1/plans/${id}/extend`, 'POST', {decisionId, seconds: Math.round(extend.hours * 3600), costUsd: extend.cost.trim() ? Number(extend.cost) : null})).then(() => setExtend(null)); }}>
      <strong>Plan allowance</strong>
      <div className="work-limits"><label>Execution hours<NumberInput min={0.1} max={336} step="any" value={extend.hours} onValue={value => setExtend({...extend, hours: value})}/></label>
        <label>Cost limit for metered agents (USD)<input type="number" min={0} max={100000} step="any" value={extend.cost} placeholder="No limit" onChange={e => setExtend({...extend, cost: e.target.value})}/></label></div>
      <p className="small-note">The allowance covers every item of the plan, its planning and its lead. Only metered agents count against a cost limit.</p>
      <div className="form-actions"><button className="primary" disabled={busy}>Save allowance</button><button type="button" disabled={busy} onClick={() => setExtend(null)}>Cancel</button></div>
    </form>;
  // Reuse the item's gate, including its advisor target. A summary has no separate vote.
  const waitingItems = gateOnly && plan.decision ? [] : [...new Set([
    ...planningWait ? [planningWait] : [],
    ...(plan.leadItems ?? []).filter(i => waits(i)).map(i => i.id),
    ...(!gateOnly || plan.waitingFor === 'split' ? plan.items.flatMap(i =>
      i.workItemId && ['waiting_for_you', 'ready_for_you'].includes(i.status) ? [i.workItemId] : []) : []),
  ])];
  const itemGates = waitingItems.map(itemId => <WorkItemDetail key={itemId} id={itemId} participants={participants} initialPlan={plan} initial={items?.find(i => i.id === itemId)}
    gateOnly back={() => openItem(itemId)}/>);
  const hasGate = Boolean(planGate || planExtend || waitingItems.length);
  if (gateOnly) return <div className="inbox-gate">{error && <p className="error" role="alert">{error}</p>}{planGate}{planExtend}{itemGates}{!hasGate && <p className="muted">Done. The plan continues.</p>}</div>;
  const toggle = (itemId: string) => setChecked(prev => toggleChecked(prev, itemId));
  return <div className="work-detail">
    <div className="work-detail-head"><button className="text-button" onClick={back}>← Room work</button></div>
    <h2>Plan · <Code code={plan.code}/>{plan.title}</h2>
    <p className="muted"><OutcomeBadge outcome={plan.outcome}/> {PLAN_STATE[plan.state]} · {planProgressText(plan, items)} · {plan.items.length} in total · Used {planTotals(plan)}{plan.plannerId ? ` · Planner ${name(plan.plannerId)}` : ''}</p>
    <p className="muted plan-measures">{planMeasures(plan)}</p>
    {planGate}{planExtend}{itemGates}
    <strong>Room delegation · applies to all plans in this room</strong>
    <DelegationField value={plan.delegation} disabled={busy} change={delegation => void act(() => api(`/v1/rooms/${plan.roomId}`, 'PATCH', {delegation}))}/>
    {editable && <label><input type="checkbox" checked={Boolean(plan.finalApproval)} disabled={busy}
      onChange={e => { const finalApproval = e.target.checked; void act(() => api(`/v1/plans/${id}`, 'PATCH', {finalApproval})); }}/> Ask me for final approval after every selected item is completed</label>}
    {editable && !plan.delegation?.enabled && <AutonomyField value={plan.autonomy} disabled={busy} change={autonomy => void act(() => api(`/v1/plans/${id}`, 'PATCH', {autonomy}))}/>}
    {Boolean(plan.roomChecksNotRequired?.length) && <p className="muted">Room checks not required: {plan.roomChecksNotRequired?.join(', ')}.</p>}
    {editable && <NotRequiredField key={plan.checksNotRequired.join('\n')} names={plan.checksNotRequired} busy={busy} scope="this plan's items" save={checksNotRequired => act(() => api(`/v1/plans/${id}`, 'PATCH', {checksNotRequired}))}/>}
    {editable && <details className="work-brief" open={Boolean(plan.leadId)}><summary>Experimental: a lead for this plan</summary>
      <p className="muted">Off unless you choose one. Without a lead, rules and reviews decide what they can and you decide the rest. A lead takes over part of your judgment and holds the plan while it works.</p>
      <LeadField key={`${plan.leadId}:${plan.integration}`} plan={plan} participants={participants} busy={busy} save={lead => act(() => api(`/v1/plans/${id}`, 'PATCH', {lead}))}/></details>}
    {plan.leadItems.length > 0 && <p className="muted plan-lead-turns">Lead turns: {plan.leadItems.slice(0, 3).map((l, n) => <span key={l.id}>{n ? ', ' : ''}<button type="button" className="small-button" onClick={() => openItem(l.id)}>{ITEM_STATUS(l.state)}</button></span>)}</p>}
    {plan.actor && <p className="small-note"><ActedBy lead="Written or changed by" actor={plan.actor}/>.</p>}
    {plan.goal && <details className="work-brief"><summary>Goal</summary><p className="pre">{plan.goal}</p></details>}
    {!plan.decision && <Advisor kind="plan" roomId={plan.roomId} id={plan.id} history/>}
    {error && <p className="error" role="alert">{error}</p>}
    {plan.plannerId && editable && !revisionNeeded && !planningWait && plan.briefing?.reason !== 'plan_milestone' && <form className="work-note" onSubmit={e => { e.preventDefault(); void act(() => api(`/v1/plans/${id}/revise`, 'POST', {note: revision, decisionId})); }}>
      <textarea value={revision} onChange={e => setRevision(e.target.value)} rows={2} maxLength={6000} placeholder="What the planner should change. Items you edited, selected or started are kept."/>
      {!revision.trim() && <small>Write a note to request a revision.</small>}
      <button disabled={busy || !revision.trim()}>Ask for a revision</button>
      {plan.planningItemId && <button type="button" onClick={() => openItem(plan.planningItemId!)}>Open planning turn</button>}
    </form>}
    {plan.planningItemId && (planningWait || plan.briefing?.reason === 'plan_milestone') &&
      <button type="button" onClick={() => openItem(plan.planningItemId!)}>Open planning turn</button>}
    {editable && showSelection && <PlanSelectionBar selection={selection} busy={busy} selectAll={() => setChecked(prev => checkAll(prev, selection))} unselectAll={() => setChecked(prev => uncheckAll(prev, selection))}/>}
    <div className="work-actions">
      {busy && <span role="status">Saving plan…</span>}
      {editable && showSelection && !startable.length && <small>{selection.selectable.length ? 'Select an item to start it.' : 'Add an item to start more work.'}</small>}
      {editable && showSelection && <button className="primary" disabled={busy || !startable.length} onClick={() => void act(async () => { await api(`/v1/plans/${id}/start`, 'POST', {itemIds: startable.map(i => i.id)}); setChecked(new Set()); })}>Start selected{startable.length ? ` (${startable.length})` : ''}</button>}
      {editable && <details><summary>{plan.decision || waitingItems.length ? 'Plan controls' : 'More actions'}</summary><div className="work-actions">
      <button disabled={busy} onClick={() => setEditing('new')}>Add item</button>
      {!extend && !plan.decision?.options.some(o => o.action === 'extend') && <button disabled={busy} onClick={() => setExtend(planExtension(plan))}>Edit plan allowance</button>}
      {plan.state === 'running' && <button disabled={busy} onClick={() => void act(() => api(`/v1/plans/${id}/control`, 'POST', {action: 'pause'}))}>Pause plan</button>}
      {plan.state === 'paused' && !plan.decision && <button disabled={busy} onClick={() => void act(() => api(`/v1/plans/${id}/control`, 'POST', {action: 'resume'}))}>Resume plan</button>}
      {plan.waitingFor === 'acceptance' && !plan.decision && <button className="primary" disabled={busy} onClick={() => void act(() => api(`/v1/plans/${id}/control`, 'POST', {action: 'accept'}))}>Accept plan</button>}
      {plan.state !== 'draft' && !plan.decision?.options.some(o => o.action === 'stop') && <button className="danger-outline" disabled={busy} onClick={() => { if (window.confirm('Stop this plan? No further items start. An item already running continues until you accept or stop it.')) void act(() => api(`/v1/plans/${id}/control`, 'POST', {action: 'stop', decisionId})); }}>Stop plan</button>}
      </div></details>}
    </div>
    <ol className="plan-items">{plan.items.map(i => <li key={i.id} className={`plan-item ${i.status}`}>
      <div className="plan-item-head">
        {showSelection && selection.selectable.includes(i) ? <input type="checkbox" aria-label={`Select ${i.spec.title}`} checked={checked.has(i.id)} onChange={() => toggle(i.id)}/> : <span className="plan-item-mark" aria-hidden="true">{i.status === 'accepted' ? '✓' : i.workItemId ? '•' : i.selected ? '○' : ''}</span>}
        <button className="text-button plan-item-title" onClick={() => setOpen(open === i.id ? null : i.id)}><strong><Code code={i.code}/>{i.spec.title}</strong></button>
        <span><OutcomeBadge outcome={i.outcome}/> <span className={`work-state ${i.status}`}>{ITEM_STATUS(i.status)}</span></span>
      </div>
      <small className="muted">{i.spec.playbook === 'review' ? 'Review' : `Maker ${name(i.spec.makerId)}`} · Reviewer {i.spec.reviewerIds.map(name).join(', ')}{i.spec.planFirst ? ' · plan first' : ''}{dependencies(plan, i)}{i.independent ? ' · runs independently' : ''}{i.origin === 'planner' ? ' · proposed by the planner' : i.origin === 'split' ? ' · from a split' : i.origin === 'lead' ? ' · added by the lead' : ''}{i.waived ? ' · others go on without it' : ''}{i.milestone ? ' · milestone' : ''}</small>
      {i.actor && <small className="plan-item-actor"><ActedBy lead="Added or changed by" actor={i.actor}/>.{!i.workItemId && ' Check it before you start it.'}</small>}
      {i.blockedBy && <small className="muted plan-item-blocked">Waiting: {i.blockedBy}</small>}
      {editable && (i.status === 'stopped' || i.status === 'failed') && <RerunItem planId={id} item={i} participants={participants} busy={busy} act={act}/>}
      {open === i.id && <div className="plan-item-body"><p className="pre">{i.spec.brief}</p>
        {i.spec.acceptance.length > 0 && <><strong>Acceptance criteria</strong><ul>{i.spec.acceptance.map(a => <li key={a}>{a}</li>)}</ul></>}
        {i.spec.finishInstruction && <p><strong>Finish instruction:</strong> {i.spec.finishInstruction}</p>}
        {i.spec.finishTarget && <p><strong>Finish target:</strong> <FinishTargetText target={i.spec.finishTarget}/></p>}
        <p className="muted">Limits: {i.spec.limits.rounds ?? WORK_LIMIT_DEFAULTS.rounds} rounds, {i.spec.limits.turns ?? WORK_LIMIT_DEFAULTS.turns} turns, {minutes(i.spec.limits.seconds ?? WORK_LIMIT_DEFAULTS.seconds)}</p>
        {!i.workItemId && editable && <DependencyFields plan={plan} item={i} busy={busy} save={change => act(() => api(`/v1/plans/${id}/items/${i.id}`, 'PATCH', change))}/>}
        {editable && !['accepted', 'stopped', 'failed'].includes(i.status) ? <MilestoneField item={i} busy={busy} save={milestone => act(() => api(`/v1/plans/${id}/items/${i.id}`, 'PATCH', {milestone}))}/>
          : i.milestone && <p><strong>Milestone:</strong> {i.milestone}</p>}
        <div className="form-actions">
          {i.workItemId && <button onClick={() => openItem(i.workItemId!)}>Open work item</button>}
          {!i.workItemId && editable && <button disabled={busy} onClick={() => setEditing(i.id)}>Edit</button>}
          {!i.workItemId && i.selected && editable && <button disabled={busy} onClick={() => void act(() => api(`/v1/plans/${id}/items/${i.id}`, 'PATCH', {selected: false}))}>Unselect</button>}
          {!i.workItemId && editable && <button className="danger-outline" disabled={busy} onClick={() => { if (window.confirm(`Remove "${i.spec.title}" from the plan?`)) void act(() => api(`/v1/plans/${id}/items/${i.id}`, 'DELETE')); }}>Remove</button>}
        </div></div>}
    </li>)}</ol>
    {plan.items.length === 0 && <p className="muted">No items yet. Add the work items this goal needs.</p>}
    <PlanHistory plan={plan}/>
  </div>;
}

type PlanItem = WorkPlan['items'][number];
const PLAN_EVENT: Record<string, string> = {created: 'Plan created', changed: 'Plan changed', extended: 'Allowance changed', item_added: 'Item added', item_changed: 'Item changed', item_rerun: 'Item run again', item_removed: 'Item removed',
  started: 'Items started', paused: 'Paused', resumed: 'Resumed', stopped: 'Stopped', accepted: 'Plan accepted', revision_asked: 'Revision asked', answered: 'Question answered'};
/** What was done to a plan and by whom, latest first (v0.4.4). Work the server did by itself is not in it. */
export function PlanEvents({events, plan}: {events: WorkEvent[]; plan: Pick<WorkPlan, 'items'>}) {
  const about = (e: WorkEvent) => e.type === 'started' && Array.isArray(e.detail.itemIds)
    ? plan.items.filter(i => (e.detail.itemIds as unknown[]).includes(i.id)).map(i => `${i.code} ${i.spec.title}`).join(', ')
    : String(e.detail.title ?? e.detail.note ?? '');
  return <ol className="plan-history">{events.slice().reverse().map(e => <li key={e.id}><strong>{PLAN_EVENT[e.type] ?? e.type.replaceAll('_', ' ')}</strong>{about(e) && <span>: {about(e)}</span>}
    <small className="muted">{e.actor ? <ActedBy actor={e.actor}/> : 'by you'} · {ago(e.createdAt)}</small></li>)}</ol>;
}
function PlanHistory({plan}: {plan: WorkPlan}) {
  const [open, setOpen] = useState(false), [events, setEvents] = useState<WorkEvent[] | null>(null), [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void api<WorkEvent[]>(`/v1/plans/${plan.id}/history`).then(value => { if (alive) { setEvents(value); setError(''); } }, e => { if (alive) setError(errorText(e)); });
    return () => { alive = false; };
  }, [open, plan.id, plan.updatedAt]);
  return <details className="work-brief" onToggle={e => setOpen(e.currentTarget.open)}><summary>History</summary>
    {error ? <p className="error" role="alert">{error}</p> : !events ? <p className="muted">Loading…</p> : events.length ? <PlanEvents events={events} plan={plan}/> : <p className="muted">No changes are recorded. Plans made before Synauta 0.4.4 have no earlier history.</p>}
  </details>;
}
/**
 * The owner's choice of items to start. Any item not yet selected or started can be checked by itself; checks
 * left on items that were selected, started or removed since are ignored, so Start selected sends each item once.
 * Select all and Unselect all act only on proposed items: the planner's, unedited, not selected or started.
 * Items the owner added or edited, and items from a split or the lead, are kept and chosen one by one.
 */
export interface PlanSelection {selectable: PlanItem[]; proposed: PlanItem[]; checked: PlanItem[]; state: 'none' | 'some' | 'all'}
export function planSelection(plan: WorkPlan, checked: ReadonlySet<string>, editable = plan.state !== 'stopped'): PlanSelection {
  const selectable = editable ? plan.items.filter(i => !i.workItemId && !i.selected && !i.replacedBy?.length) : [];
  const proposed = selectable.filter(i => i.origin === 'planner' && !i.edited);
  const on = proposed.filter(i => checked.has(i.id)).length;
  return {selectable, proposed, checked: selectable.filter(i => checked.has(i.id)), state: !on ? 'none' : on === proposed.length ? 'all' : 'some'};
}
export const toggleChecked = (prev: ReadonlySet<string>, itemId: string) => { const next = new Set(prev); if (next.has(itemId)) next.delete(itemId); else next.add(itemId); return next; };
/** Checks every proposed item and keeps the owner's own checks; kept and ineligible items are never added. */
export const checkAll = (prev: ReadonlySet<string>, selection: PlanSelection) => new Set(selection.selectable.filter(i => prev.has(i.id) || selection.proposed.includes(i)).map(i => i.id));
/** Clears the checks on proposed items only. Nothing is sent to the server, so no item's status or content changes. */
export const uncheckAll = (prev: ReadonlySet<string>, selection: PlanSelection) => new Set(selection.selectable.filter(i => prev.has(i.id) && !selection.proposed.includes(i)).map(i => i.id));
/** Select all / Unselect all for the proposed items the owner can still start, with how many are checked. */
export function PlanSelectionBar({selection, busy, selectAll, unselectAll}: {selection: PlanSelection; busy: boolean; selectAll: () => void; unselectAll: () => void}) {
  const total = selection.proposed.length;
  if (!total) return null;
  const on = selection.checked.filter(i => selection.proposed.includes(i)).length, others = selection.checked.length - on;
  return <div className="plan-selection" role="group" aria-label="Choose proposed items to start">
    <button type="button" disabled={busy || selection.state === 'all'} onClick={selectAll}>Select all ({total})</button>
    <button type="button" disabled={busy || selection.state === 'none'} onClick={unselectAll}>Unselect all</button>
    <span className="muted" aria-live="polite">{selection.state === 'none' ? `None of ${total} proposed items chosen` : selection.state === 'all' ? `All ${total} proposed items chosen` : `${on} of ${total} proposed items chosen`}{others ? `, and ${others} other${others === 1 ? '' : 's'} you chose` : ''}</span>
  </div>;
}
/** "Depends on WEB-1, WEB-3": the codes of an item's dependencies, in plan order. */
export function dependencies(plan: WorkPlan, item: PlanItem) {
  const codes = plan.items.filter(i => item.dependsOn.includes(i.id)).map(i => i.code);
  return codes.length ? ` · depends on ${codes.join(', ')}` : '';
}
/** Which items must be accepted first, and whether the item may run beside the one-at-a-time order. */
function DependencyFields({plan, item, busy, save}: {plan: WorkPlan; item: PlanItem; busy: boolean; save: (change: {dependsOn?: string[]; independent?: boolean}) => Promise<void>}) {
  const [deps, setDeps] = useState<string[]>(item.dependsOn);
  const others = plan.items.filter(i => i.id !== item.id);
  return <fieldset className="plan-dependencies"><legend>Depends on</legend>
    {others.length === 0 ? <p className="muted">No other items.</p> : others.map(o => <label key={o.id} className="check"><input type="checkbox" checked={deps.includes(o.id)} onChange={e => setDeps(e.target.checked ? [...deps, o.id] : deps.filter(d => d !== o.id))}/> <Code code={o.code}/>{o.spec.title}</label>)}
    <label className="check"><input type="checkbox" checked={item.independent} disabled={busy} onChange={e => void save({independent: e.target.checked})}/> Can run independently: start as soon as its dependencies are accepted, beside other items made by other agents</label>
    <button type="button" disabled={busy || JSON.stringify([...deps].sort()) === JSON.stringify([...item.dependsOn].sort())} onClick={() => void save({dependsOn: deps})}>Save dependencies</button>
  </fieldset>;
}

/**
 * Items proposed by a planner or a split, in full: approving them can start work with exactly these
 * instructions. Dependencies are named by title, from the proposal or from the plan.
 */
export function ProposedList({items, plan}: {items: Extract<TurnResultInput, {type: 'proposal'}>['items']; plan?: WorkPlan | null | undefined}) {
  const named = (dep: string) => items.find(i => i.key === dep)?.title ?? plan?.items.find(i => i.id === dep)?.spec.title ?? 'an item of the plan';
  return <ol className="proposed-items">{items.map(i => <li key={i.key}><strong>{i.title}</strong> <small className="muted">{i.maker ? `@${i.maker} makes` : 'review'}, {i.reviewers.map(r => `@${r}`).join(', ')} review{i.planFirst ? ', plan first' : ''}{i.independent ? ', can run independently' : ''}</small>
    <p className="pre">{i.brief}</p>
    {i.acceptance.length > 0 && <><strong>Acceptance criteria</strong><ul>{i.acceptance.map(a => <li key={a}>{a}</li>)}</ul></>}
    {i.finishInstruction && <p><strong>Finish instruction:</strong> {i.finishInstruction}</p>}
    {i.finishTarget && <p><strong>Finish target:</strong> <FinishTargetText target={i.finishTarget}/></p>}
    {i.dependsOn.length > 0 && <p><strong>Depends on:</strong> {i.dependsOn.map(named).map(t => `"${t}"`).join(', ')}</p>}</li>)}</ol>;
}

function ResultView({result, plan, acceptance = []}: {result: TurnResultInput; plan?: WorkPlan | null | undefined; acceptance?: string[]}) {
  switch (result.type) {
    case 'plan': return <div className="work-result"><strong>Plan</strong><p className="pre">{result.plan}</p></div>;
    case 'ready_for_review': return <div className="work-result"><strong>{result.integration ? 'Integrated' : 'Ready for review'}</strong><p className="pre">{result.summary}</p>{result.integration && <IntegrationView integration={result.integration}/>}{result.checks && <p className="muted pre">Checked: {result.checks}</p>}<Outputs outputs={result.outputs} checks={resultChecks(result)}/></div>;
    case 'verdict': return <div className="work-result"><strong>{result.verdict === 'approve' ? 'Approved' : 'Changes requested'}</strong><p className="pre">{result.summary}</p>
      {result.findings.length > 0 && <ul className="findings">{result.findings.map((f, i) => <li key={i}><span className={`severity ${f.severity}`}>{f.severity}</span>{f.location && <code>{f.location}</code>} {f.description}{f.repeated && <em> (repeated)</em>}</li>)}</ul>}
      {result.criteria && result.criteria.length > 0 && <Criteria criteria={result.criteria.map(c => ({criterion: acceptance[c.criterion - 1] ?? `Criterion ${c.criterion}`, status: c.status, reason: c.reason}))}/>}<Outputs outputs={result.outputs} checks={resultChecks(result)}/></div>;
    case 'blocked': return <div className="work-result"><strong>Blocked</strong><p className="pre">{result.reason}</p><p className="muted pre">Needed: {result.needed}</p></div>;
    case 'question': return <div className="work-result"><strong>Question</strong><p className="pre">{result.question}</p>{result.options.length > 0 && <ol>{result.options.map(o => <li key={o}>{o}</li>)}</ol>}</div>;
    case 'proposal': return <div className="work-result"><strong>Proposed items</strong>{result.summary && <p className="pre">{result.summary}</p>}<ProposedList items={result.items} plan={plan}/></div>;
    case 'split': return <div className="work-result"><strong>Proposed split</strong><p className="pre">{result.reason}</p><ProposedList items={result.items} plan={plan}/></div>;
    case 'lead': return <div className="work-result"><strong>Lead</strong><p className="pre">{result.summary}</p>{result.guidance && <p className="pre"><strong>Guidance for the maker:</strong> {result.guidance}</p>}
      {result.items.length > 0 && <><p><strong>Added items</strong></p><ProposedList items={result.items} plan={plan}/></>}{result.ask && <p className="pre"><strong>Asked you:</strong> {result.ask.question}</p>}<Outputs outputs={result.outputs}/></div>;
  }
}
const DECIDED: Record<string, string> = {accept: 'Accepted', send_back: 'Sent back', answer: 'Answered', stop: 'Stopped', ask_again: 'Had the agent ask again', refuse_step: 'Refused a step'};
/** What an assistant decided or changed about a work item (v0.4.4); its notes are among the notes. */
export function AssistantEvents({events, name}: {events: WorkEvent[]; name: (id: string | null) => string}) {
  const shown = events.filter(e => e.actor && e.type !== 'note');
  const label = (e: WorkEvent) => e.type === 'decision' ? DECIDED[String(e.detail.decision)] ?? 'Decided'
    : e.type === 'reassigned' ? `Made ${name(String(e.detail.participantId))} the ${String(e.detail.role)}`
    : e.type === 'guidance' ? 'Added guidance to the running turn' : e.type.charAt(0).toUpperCase() + e.type.slice(1).replaceAll('_', ' ');
  return shown.length ? <div className="work-notes"><strong>Decisions and changes by an assistant</strong>
    {shown.map(e => <p key={e.id}>{label(e)} <small className="muted"><ActedBy actor={e.actor!}/> · {ago(e.createdAt)}</small></p>)}</div> : null;
}
/** Each acceptance criterion with its status and reason (P2). */
export function Criteria({criteria}: {criteria: {criterion: string; status: WorkItem['criteria'][number]['status']; reason: string; by?: string; actor?: Actor | undefined}[]}) {
  return <table className="work-criteria"><thead><tr><th>Criterion</th><th>Status</th><th>Reason</th></tr></thead><tbody>
    {criteria.map((c, i) => <tr key={i}><td>{c.criterion}</td><td><span className={`criterion ${c.status}`}>{CRITERION[c.status]}</span>{c.by === 'owner' ? <small className="muted"> {c.actor ? <ActedBy actor={c.actor}/> : 'by you'}</small> : null}</td><td className="pre">{c.reason}</td></tr>)}
  </tbody></table>;
}
type Output = WorkItem['outputs'][number];
export function FinishTargetText({target}: {target: FinishTargetInput}) {
  return <><code>{target.repository}</code>, branch <code>{target.branch}</code></>;
}
const METHODS: Record<FinishIntegrationInput['method'], string> = {merge: 'merge', squash: 'squash merge', rebase: 'rebase', fast_forward: 'fast-forward'};
/** What a finish integrated where (Q2), as its agent reported it. */
export function IntegrationView({integration: i}: {integration: FinishIntegrationInput}) {
  return <dl className="integration">
    <dt>Target</dt><dd><FinishTargetText target={i.target}/></dd>
    <dt>From</dt><dd><code>{i.sourceBranch}</code> at <code>{i.sourceRevision.slice(0, 12)}</code></dd>
    <dt>Integrated commit</dt><dd><code>{i.integratedRevision}</code> ({METHODS[i.method]}{i.sameTreeAsSource ? ', same tree as the accepted commit' : ''}{i.reconciled ? ', found already on the target: not merged again' : ''})</dd>
    {i.pullRequest && !credentialInUrl(i.pullRequest) && <><dt>Pull request</dt><dd><a href={i.pullRequest} target="_blank" rel="noreferrer">{i.pullRequest}</a></dd></>}
  </dl>;
}
const FINISH_STATE: Record<NonNullable<WorkItem['finishStatus']>['state'], string> = {queued: 'Queued', running: 'Running', blocked: 'Blocked', failed: 'Failed', succeeded: 'Succeeded'};
const ATTEMPT: Record<NonNullable<WorkItem['finishStatus']>['attempts'][number]['outcome'], string> = {integrated: 'Integrated', checks_blocking: 'Checks block', blocked: 'Stopped', question: 'Question', failed: 'Ended without a result', rejected: 'Result not accepted'};
/** Where the finish stands (finish-recovery): its state, issues with required checks first, what to do next, and earlier attempts. */
export function FinishStatusPanel({status}: {status: NonNullable<WorkItem['finishStatus']>}) {
  return <div className={`work-section finish-status finish-${status.state}`}>
    <strong>Finish: {FINISH_STATE[status.state]}</strong>{status.attempt > 1 && <small className="muted"> · attempt {status.attempt}</small>}
    {status.issues.length > 0 && <ul className="finish-issues">{status.issues.map((i, n) => <li key={n} className={`finish-issue ${i.kind}`}>{i.kind === 'check' && <span className="severity high">required check</span>} {i.text}</li>)}</ul>}
    <p><strong>Next:</strong> {status.next}</p>
    {status.attempts.length > 0 && <details><summary>{status.attempts.length < status.attempt ? `Recent finish attempts (last ${status.attempts.length} of ${status.attempt})` : `Finish attempts (${status.attempts.length})`}</summary>
      <ol>{status.attempts.map(a => <li key={a.attempt} value={a.attempt}>{ATTEMPT[a.outcome]}: {a.detail}</li>)}</ol></details>}
  </div>;
}
/** An output in words, for one that cannot be a link: a file path, a branch or a commit. */
export function outputText(o: Output) {
  return o.kind === 'commit' ? `${o.repository}${o.branch ? ` ${o.branch}` : ''} @ ${o.commit.slice(0, 12)}` : o.kind === 'branch' ? `${o.repository} · branch ${o.branch}`
    : o.kind === 'file' ? `${o.label ? `${o.label}: ` : ''}${o.path}` : o.kind === 'attachment' ? 'Attached file' : o.label ?? o.url;
}
/** Outputs, each with its external checks when any were reported (Q2): `checks[i]` belongs to `outputs[i]`. */
export function Outputs({outputs, checks = [], blockingListed = false}: {outputs: Output[]; checks?: CheckRow[][]; blockingListed?: boolean}) {
  if (!outputs.length) return null;
  return <ul className="outputs">{outputs.map((o, i) => <li key={i}><OutputLink output={o}/>{checks[i]?.length ? <ExternalChecks checks={checks[i]} blockingListed={blockingListed}/> : null}</li>)}</ul>;
}
function OutputLink({output: o}: {output: Output}) {
  return o.kind === 'attachment' ? <a href={`/v1/attachments/${o.attachmentId}`} className="button" download>Download attached file</a>
    // A stored URL with a credential is never linked or shown (Q2).
    : (o.kind === 'link' || o.kind === 'pull_request') && credentialInUrl(o.url) ? <span className="muted">{o.kind === 'pull_request' ? 'Pull request' : 'Link'} hidden: its URL carries a credential</span>
    : o.kind === 'link' || o.kind === 'pull_request' ? <a href={o.url} target="_blank" rel="noopener noreferrer" className="button">Open {o.kind === 'pull_request' && !o.label ? `Pull request ${o.url}` : outputText(o)}</a>
      : <><small className="muted">{o.kind === 'file' ? 'File' : o.kind === 'branch' ? 'Branch' : 'Commit'}</small> <code>{outputText(o)}</code></>;
}

/** An external check as the room shows it: from one result, or the item's latest report with whether it is current (Q2). */
export type CheckRow = {name: string; system?: string | null | undefined; status: WorkItem['externalChecks'][number]['status']; url?: string | null | undefined; revision?: string | null | undefined;
  observedAt: string; summary?: string | null | undefined; reportedBy?: 'maker' | 'reviewer'; current?: boolean; staleReason?: string | null;
  /** The commit is named only by a shortened id: the check cannot be matched to a commit. */
  commitUnknown?: boolean;
  /** Q2: whether the owner requires it, whether it blocks completion and why, the report it replaced, and the owner's waiver. */
  required?: boolean; blocking?: boolean; blockingReason?: string | null;
  supersedes?: {status: CheckRow['status']; observedAt: string; reportedBy: 'maker' | 'reviewer'; round: number} | null;
  supersededBy?: {status: CheckRow['status']; observedAt: string; reportedBy: 'maker' | 'reviewer'; round: number} | null;
  waived?: {note: string; at: string; status: CheckRow['status']} | null;
  /** What the check's system says about when it runs the check, and why the check no longer blocks after a merge. */
  applicability?: WorkItem['externalChecks'][number]['applicability'] | undefined; settled?: WorkItem['externalChecks'][number]['settled']};
export const CHECK_STATUS: Record<CheckRow['status'], string> = {failing: 'Failing', unavailable: 'Unavailable', pending: 'Pending', cancelled: 'Cancelled', not_applicable: 'Does not run here', passing: 'Passing'};
const CHECK_ORDER = Object.keys(CHECK_STATUS) as CheckRow['status'][];
/** A result's external checks, by output. */
export function resultChecks(result: Extract<TurnResultInput, {type: 'ready_for_review' | 'verdict'}>): CheckRow[][] {
  return result.outputs.map((o, i) => (result.externalChecks ?? []).filter(c => c.output === i + 1).map(c => {
    // Commits match by full id only: a shortened id leaves the check's commit unknown.
    const {ran, unknown} = checkCommit(o, c);
    return {...c, revision: ran, commitUnknown: unknown};
  }).sort((a, b) => CHECK_ORDER.indexOf(a.status) - CHECK_ORDER.indexOf(b.status)));
}
/** The item's external checks for its outputs, and those of outputs it no longer lists. */
export function itemChecks(item: Pick<WorkItem, 'outputs'> & Partial<Pick<WorkItem, 'externalChecks' | 'outputKeys'>>): {byOutput: CheckRow[][]; earlier: {outputs: Output[]; checks: CheckRow[][]}} {
  // A server before 0.4.2 sends no external checks.
  const all = item.externalChecks ?? [];
  // The server sends each output's and check's key; a server that sent none is grouped by the same identity here.
  const keyed = item.outputKeys?.length === item.outputs.length && all.every(c => c.outputKey);
  const keyOf = (c: (typeof all)[number]) => keyed ? c.outputKey : outputIdentity(c.output);
  const ids = keyed ? item.outputKeys! : item.outputs.map(outputIdentity), earlier = new Map<string, Output>();
  for (const c of all) { const id = keyOf(c); if (!ids.includes(id) && !earlier.has(id)) earlier.set(id, c.output); }
  const of = (id: string) => all.filter(c => keyOf(c) === id);
  return {byOutput: ids.map(of), earlier: {outputs: [...earlier.values()], checks: [...earlier.keys()].map(of)}};
}
/** What the item leaves out beyond its limit of check reports, saying how many of them are current. */
export function hiddenChecksText(hidden: number, current: number): string {
  const parts = [current ? `${current} current` : '', hidden - current ? `${hidden - current} stale` : ''].filter(Boolean).join(', ');
  return `${hidden} more check report${hidden === 1 ? ' is' : 's are'} not shown (${parts}). Failing and pending ones are shown first, the newest first.`;
}
/** Only web links: a check's URL is what an agent reported. */
export function safeCheckUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try { const parsed = new URL(url); return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null; } catch { return null; }
}
/** How many checks stand where, what needs attention first: for example "1 failing, 5 passing · 2 stale". */
export function checksRollup(checks: CheckRow[]): string {
  const counts = CHECK_ORDER.map(s => [s, checks.filter(c => c.status === s).length] as const).filter(([, n]) => n).map(([s, n]) => `${n} ${CHECK_STATUS[s].toLowerCase()}`).join(', ');
  const unknown = checks.filter(c => c.commitUnknown).length, stale = checks.filter(c => c.current === false && !c.commitUnknown).length;
  return `${counts}${stale ? ` · ${stale} stale` : ''}${unknown ? ` · ${unknown} with unknown commit` : ''}`;
}
/** Where a report came from when it replaced an earlier one, for example a passing rerun after a failure (Q2). */
export function supersedesText(s: NonNullable<CheckRow['supersedes']>): string {
  return `Replaces the ${CHECK_STATUS[s.status].toLowerCase()} report read ${new Date(s.observedAt).toLocaleString()} by the ${s.reportedBy} in round ${s.round}.`;
}
/** The owner's acceptance gate lists blocking checks first, before criteria not met (Q2). */
export function BlockingChecks({checks}: {checks: WorkItem['blockingChecks']}) {
  if (!checks?.length) return null;
  return <div className="work-unmet work-blocking"><strong>{checks.length === 1 ? 'A required check blocks completion' : `${checks.length} required checks block completion`}. If you accept now, you waive {checks.length === 1 ? 'it' : 'them'} with your note:</strong>
    <ul>{checks.map((c, i) => { const url = safeCheckUrl(c.url); return <li key={i}><span className={`check-status ${c.status}`}>{c.current ? CHECK_STATUS[c.status] : 'Stale'}</span> {url ? <a href={url} target="_blank" rel="noopener noreferrer" className="button">Open check · {c.name}</a> : c.name} <small className="muted">on {outputText(c.output)}: {c.blockingReason}</small></li>; })}</ul></div>;
}
/** When a check's system runs it, as its configuration at the commit says. */
function Applicability({of: a}: {of: {workflow: string; job: string; runsFor: string[]}}) {
  return <>The job {a.job} in <code>{a.workflow}</code> at that commit runs only for: {a.runsFor.join(', ')}.</>;
}
type SettledCheck = {name: string; integratedRevision: string; reviewedRevision: string; observedAt: string; reportedBy: string; system: string; workflow: string; job: string; runsFor: string[]};
/** The history of checks that do not run after a merge and were settled by their result on the reviewed commit. */
export function SettledChecks({events}: {events: WorkEvent[]}) {
  const shown = events.filter(e => e.type === 'checks_settled');
  return shown.length ? <div className="work-notes"><strong>Checks settled after the merge</strong>
    {shown.flatMap(e => (e.detail.checks as SettledCheck[]).map(c => <p key={`${e.id} ${c.name}`}>{c.name} ({c.system}) does not run on the merged commit <code>{c.integratedRevision.slice(0, 12)}</code>. It passed on the reviewed commit <code>{c.reviewedRevision.slice(0, 12)}</code>, read {new Date(c.observedAt).toLocaleString()} by the {c.reportedBy} and stored at acceptance. <Applicability of={c}/> <small className="muted">{ago(e.createdAt)}</small></p>))}</div> : null;
}
/** An older result that no longer counts: a newer one replaced it, or it is of an earlier version. */
const earlierResult = (c: CheckRow) => !c.blocking && (Boolean(c.supersededBy) || (c.current === false && !c.commitUnknown));
/** A check the owner may have to do something about. Passing, waived and exempt checks are not. */
const needsAttention = (c: CheckRow) => Boolean(c.blocking) || (!earlierResult(c) && !c.waived && c.required !== false && !c.settled
  && (Boolean(c.commitUnknown) || (c.status !== 'passing' && c.status !== 'not_applicable')));
/** The checks of one output in a sentence, without results that no longer count. */
export function checksSummary(checks: CheckRow[]): string {
  const counted = checks.filter(c => !earlierResult(c)), n = counted.length;
  if (!n) return 'No check result for this version';
  if (counted.every(c => c.status === 'passing' && c.current !== false && !c.commitUnknown)) return n === 1 ? 'The check passed' : `All ${n} checks passed`;
  return `Checks: ${checksRollup(counted)}`;
}
/**
 * External checks of one output (Q2): a sentence, the checks that need attention, and the others folded.
 * `blockingListed`: the card already names the blocking checks above, so they are folded here too.
 */
export function ExternalChecks({checks, blockingListed = false}: {checks: CheckRow[]; blockingListed?: boolean}) {
  const shown = checks.filter(c => needsAttention(c) && !(blockingListed && c.blocking)), earlier = checks.filter(earlierResult);
  const others = checks.filter(c => !shown.includes(c) && !earlier.includes(c));
  const count = (n: number, one: string) => n ? `${n} ${one}${n === 1 ? '' : 's'}` : '';
  return <div className="external-checks"><small className="muted">{checksSummary(checks)}</small>
    {shown.length > 0 && <CheckRows checks={shown}/>}
    {others.length + earlier.length > 0 && <details><summary>Show {[count(others.length, shown.length ? 'other check' : 'check'), count(earlier.length, 'earlier result')].filter(Boolean).join(' and ')}</summary>
      {others.length > 0 && <CheckRows checks={others}/>}
      {earlier.length > 0 && <><small className="muted">Earlier results, which no longer count:</small><CheckRows checks={earlier}/></>}</details>}</div>;
}
/** Each check with its status, name, link, commit, when it was read, and what failed. */
function CheckRows({checks}: {checks: CheckRow[]}) {
  return <ul>
    {checks.map((c, i) => { const url = safeCheckUrl(c.url); return <li key={i} className={c.current === false ? 'stale' : undefined}>
      <span className={`check-status ${c.status}`}>{CHECK_STATUS[c.status]}</span> {url ? <a href={url} target="_blank" rel="noopener noreferrer" className="button">Open check · {c.name}</a> : c.name}
      {c.system && <small className="muted"> · {c.system}</small>}{c.revision ? <> <code>{c.revision.slice(0, 12)}</code></> : c.commitUnknown ? <small className="muted"> · commit unknown</small> : null}
      <small className="muted"> · read {new Date(c.observedAt).toLocaleString()}{c.reportedBy ? ` by the ${c.reportedBy}` : ''}</small>
      {c.commitUnknown ? <> <span className="check-stale">Commit unknown</span></> : c.current === false && <> <span className="check-stale">Stale</span></>}
      {c.required === false && <> <span className="check-stale">Not required</span></>}
      {c.blocking && <> <span className="check-blocking">Blocks completion</span></>}
      {c.summary && <div className="muted pre">{c.summary}</div>}
      {c.applicability && <div className="muted"><Applicability of={c.applicability}/></div>}
      {c.settled && <div className="muted">Settled without asking you: it passed on the reviewed commit <code>{c.settled.reviewedRevision.slice(0, 12)}</code>, as stored when the work was accepted.</div>}
      {c.waived && <div className="muted">Waived by you {new Date(c.waived.at).toLocaleString()} while {c.waived.status}: {c.waived.note}</div>}
      {c.supersedes && c.supersedes.status !== c.status && <div className="muted">{supersedesText(c.supersedes)}</div>}
      {c.supersededBy && <div className="muted">{`Replaced by the ${CHECK_STATUS[c.supersededBy.status].toLowerCase()} report read ${new Date(c.supersededBy.observedAt).toLocaleString()} by the ${c.supersededBy.reportedBy} in round ${c.supersededBy.round}; it no longer blocks.`}</div>}
      {c.commitUnknown && !c.staleReason ? <div className="muted">The commit is named by a shortened id, so this check cannot be matched to a commit.</div>
        : c.current === false && c.staleReason && !c.supersededBy && <div className="muted">{c.staleReason}</div>}
    </li>; })}
  </ul>;
}

export function WorkItemDetail({id, participants, back, openRoom, backLabel = '← Work', gateOnly = false, initial, initialPlan}: {initialPlan?: WorkPlan; id: string; participants: RoomParticipant[]; back: () => void; openRoom?: () => void; backLabel?: string; gateOnly?: boolean; initial?: WorkItem | undefined}) {
  const revisionId = useDecisionRevision();
  // The Inbox already has the item: show its decision at once, then read the rest.
  const [detail, setDetail] = useState<Detail | null>(initial ? {item: initial, turns: [], events: []} : null);
  const [error, setError] = useState('');
  const decisionId = detail?.item.decision?.decisionId;
  const key = decisionId ?? 'item/' + id;
  const {note, setNote, busy, run} = useDecision(key);
  const [chosen, setChosen] = useDecisionDraft(key + '/selection');
  const [extend, setExtend] = useState<{rounds: number; turns: number; hours: number; turnHours?: number} | null>(null);
  const [reassign, setReassign] = useState<{role: 'maker' | 'reviewer' | 'planner' | 'lead'; participantId: string; previousId?: string} | null>(null);
  const [parent, setParent] = useState<WorkPlan | null>(null);
  const plan = initialPlan ?? parent;
  const embedded = Boolean(initialPlan);
  const [refreshError, setRefreshError] = useState('');
  const [steps, reloadSteps] = usePendingSteps(!gateOnly);
  // A slow poll started before renewal must not put the previous card back.
  const reading = useRef(0);
  const load = useCallback(async () => {
    const version = ++reading.current;
    const value = await api<Detail>(`/v1/work/${id}`);
    if (version !== reading.current) return;
    setRefreshError('');
    setDetail(value);
    if (value.item.planId && !embedded) {
      const currentPlan = await api<WorkPlan>(`/v1/plans/${value.item.planId}`).catch(() => null);
      if (version === reading.current) setParent(currentPlan);
    }
  }, [id, embedded]);
  useEffect(() => {
    let active = true;
    let timer: number;
    async function refresh() {
      try { await load(); }
      catch (e) { if (active) setRefreshError(errorText(e)); }
      if (active) timer = window.setTimeout(() => void refresh(), 4000);
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [load, revisionId]);
  const act = async (fn: () => Promise<unknown>) => {
    await run(fn, setError);
  };
  // A deliberate visit to the item opens its deferred sign-in. Merely listing cards
  // (including a plan's embedded children) never starts or renews a request.
  const opened = useRef<string | null>(null);
  const signIn = detail?.item.id === id ? detail.item.signIn : null;
  const now = useCountdown(signIn?.expiresAt);
  const renewSignIn = () => {
    if (signIn) void act(() => api(`/v1/work/${id}/decision`, 'POST',
      {decision: 'answer', decisionId, signIn: {requestId: signIn.requestId, outcome: 'renew'}}));
  };
  useEffect(() => {
    if (!gateOnly && signIn?.deferred && opened.current !== signIn.requestId) {
      opened.current = signIn.requestId;
      renewSignIn();
    }
  }, [gateOnly, signIn?.requestId, signIn?.deferred]);
  useEffect(() => { setReassign(null); setExtend(null); }, [key]);
  if (!detail || detail.item.id !== id || (refreshError && (signIn || detail.item.preparingSignIn))) return <div className={gateOnly ? 'inbox-gate' : 'work-detail'}>
    {!gateOnly && <button className="text-button" onClick={back}>{backLabel}</button>}
    {refreshError ? <p role="alert" className="error">{refreshError}</p> : <p className="muted">Loading…</p>}
  </div>;
  const {item, turns, events} = detail;
  const expired = signIn && (signIn.expired || (signIn.expiresAt && Date.parse(signIn.expiresAt) <= now));
  const checks = itemChecks(item);
  const name = (pid: string | null) => pid ? participants.find(p => p.id === pid)?.displayName ?? 'Agent' : '';
  const open = !['accepted', 'stopped', 'failed'].includes(item.state);
  // Accepting while required checks block waives each of them, with the owner's note (Q2).
  const blocking = item.blockingChecks ?? [];
  const waives = (decision: string) => decision === 'accept' && blocking.length > 0 && !['approve_plan', 'approve_split', 'review_proposal'].includes(String(item.pending?.kind));
  const decide = (decision: 'accept' | 'send_back' | 'answer' | 'stop' | 'ask_again' | 'refuse_step') => waives(decision) && !note.trim()
    ? setError('Add a note saying why you accept with the blocking checks: it is recorded with each waiver.')
    : act(() => api(`/v1/work/${id}/decision`, 'POST', {decisionId, decision, note, ...waives(decision) ? {waiveChecks: blocking.map(c => ({outputKey: c.outputKey, name: c.name, status: c.status, observedAt: c.observedAt, revision: c.revision}))} : {}}));
  // tool-sign-in: the owner answers the request they saw; a newer or ended request is refused by the server.
  const answerSignIn = (outcome: 'completed' | 'declined') => item.signIn && act(() => api(`/v1/work/${id}/decision`, 'POST', {decisionId, decision: 'answer', signIn: {requestId: item.signIn!.requestId, outcome}}));
  // The owner's decision gate: a question, a limit, a review to accept. Extend opens in it, with the gate's note.
  const gate = item.pending != null || item.state === 'ready_for_you';
  const extendForm = extend && <form className={gate ? 'work-extend' : 'work-gate'} onSubmit={e => { e.preventDefault(); void act(() => api(`/v1/work/${id}/extend`, 'POST', {decisionId, rounds: extend.rounds, turns: extend.turns, seconds: Math.round(extend.hours * 3600), turnSeconds: Math.round((extend.turnHours ?? item.limits.turnSeconds / 3600) * 3600), ...note.trim() ? {note: note.trim()} : {}})).then(() => setExtend(null)); }}>
      <strong>Extend limits</strong>{gate && <small className="muted">{note.trim() ? 'Your note above is sent to the agents with the new limits.' : 'Add a note above to give the agents a direction.'}</small>}
      <div className="work-limits"><label title="Each added round adds two turns: a make and a review.">Rounds<NumberInput min={1} max={12} value={extend.rounds} onValue={value => setExtend({...extend, rounds: value, turns: Math.min(40, Math.max(extend.turns, item.limits.turns + 2 * (value - item.limits.rounds)))})}/></label>
        <label>Turns<NumberInput min={1} max={40} value={extend.turns} onValue={value => setExtend({...extend, turns: value})}/></label>
        <label>Hours<NumberInput min={0.1} max={24} step="any" value={extend.hours} onValue={value => setExtend({...extend, hours: value})}/></label>
        <label>Hours per turn<NumberInput min={0.1} max={24} step="any" value={extend.turnHours ?? item.limits.turnSeconds / 3600} onValue={value => setExtend({...extend, turnHours: value})}/></label></div>
      <div className="form-actions"><button type="button" onClick={() => setExtend(null)}>Cancel</button><button className="primary" disabled={busy}>Save limits</button></div>
    </form>;
  const pending = item.pending;
  const decisions = events.filter(e => e.type === 'delegated' || e.type === 'delegation_undone');
  const notes = events.filter(e => e.type === 'note');
  // Reassigning needs an enabled agent in the room that holds no role yet.
  const free = participants.some(p => p.enabled && p.id !== item.makerId && !item.reviewerIds.includes(p.id));
  // Another agent can take over the item, also from its decision in the Inbox.
  const reassignButtons = open && !reassign && <>{free && item.makerId && <button disabled={busy} onClick={() => { const free = participants.find(p => p.enabled && p.id !== item.makerId && !item.reviewerIds.includes(p.id)); setReassign({role: item.playbook === 'plan' ? 'planner' : item.playbook === 'lead' ? 'lead' : 'maker', participantId: free?.id ?? ''}); }}>Reassign {item.playbook === 'plan' ? 'planner' : item.playbook === 'lead' ? 'lead' : 'maker'}</button>}
      {free && item.reviewerIds.length > 0 && <button disabled={busy} onClick={() => { const free = participants.find(p => p.enabled && p.id !== item.makerId && !item.reviewerIds.includes(p.id)); setReassign({role: 'reviewer', participantId: free?.id ?? '', previousId: item.reviewerIds[0]!}); }}>Reassign reviewer</button>}</>;
  const reassignForm = reassign && <form className="work-gate" onSubmit={e => { e.preventDefault(); void act(() => api(`/v1/work/${id}/reassign`, 'POST', {...reassign, decisionId})).then(() => setReassign(null)); }}>
      <strong>Reassign the {reassign.role}</strong>
      <select value={reassign.participantId} onChange={e => setReassign({...reassign, participantId: e.target.value})}>{participants.filter(p => p.enabled && p.id !== item.makerId && !item.reviewerIds.includes(p.id)).map(p => <option key={p.id} value={p.id}>{p.displayName} (@{p.handle})</option>)}</select>
      {!reassign.participantId && <small>Choose an agent first.</small>}
      <div className="form-actions"><button type="button" onClick={() => setReassign(null)}>Cancel</button><button className="primary" disabled={busy || !reassign.participantId}>Reassign</button></div>
    </form>;
  const sharedDecision = gate && pending?.kind !== 'approval_pending' && pending?.kind !== 'with_lead';
  const card = item.decision ?? legacyItemCard(item);
  const permission = pending?.kind === 'permission';
  const repeatsQuestion = pending?.detail === card.question ||
    (pending?.kind === 'question' && pending.options?.length && pending.detail.startsWith(card.question));
  const visibleCard = expired && !item.signIn?.expired
    ? {...card, options: card.options.map(o => o.action === 'signed_in'
      ? {action: 'renew_sign_in' as const, label: 'Renew sign-in', leadsTo: 'Request a fresh sign-in.'} : o)}
    : card;
  const itemActions = open && !extend && !reassign && <div className="work-actions">
      <button disabled={busy} onClick={() => void act(() => api(`/v1/work/${id}/control`, 'POST', {paused: !item.paused, decisionId}))}>{item.paused ? 'Resume work item' : 'Pause work item'}</button>
      {!card.options.some(o => o.action === 'extend') && <button disabled={busy} onClick={() => setExtend({rounds: item.limits.rounds, turns: item.limits.turns, hours: item.limits.seconds / 3600})}>Extend item limits</button>}
      {(!gate || sharedDecision) && reassignButtons}
      {!(pending || item.state === 'ready_for_you') && <button className="danger-outline" disabled={busy} onClick={() => void decide('stop')}>Stop work item</button>}
    </div>;
  const proposal = pending?.kind === 'review_proposal' && plan?.planningItemId === item.id ? plan : null;
  const selected = new Set(chosen.split(',').filter(Boolean));
  const selection = proposal && planSelection(proposal, selected);
  const canStart = card.options.some(o => o.action === 'start_selected');
  const chooseItems = (ids: Set<string>) => setChosen([...ids].join(','));
  // The owner's decision for this item: shown on the item page and, alone, in the Inbox.
  const resultGate = !permission && !['approval_pending', 'approve_plan', 'approve_split', 'review_proposal'].includes(pending?.kind ?? '');
  const itemGate = gate && <div className="work-gate">
      {item.decision?.notice && <p className="decision-notice" role="status"><strong>{item.decision.notice}</strong></p>}
      {!sharedDecision && <strong>{pending ? PENDING[pending.kind] : 'Awaiting acceptance'}</strong>}
      {!permission && item.briefing && <BriefingCard briefing={item.briefing} name={pid => name(pid) || 'the agent'}/>}
      {pending && !permission && pending.kind !== 'approval_pending' && !repeatsQuestion && (item.briefing ? <TechnicalDetail open={pending.kind !== 'checks_blocking' || !blocking.length}><p className="pre">{pending.detail}</p></TechnicalDetail> : <p className="pre">{pending.detail}</p>)}
      {(pending?.kind === 'approve_split' || (pending?.kind === 'review_proposal' && !proposal)) && (() => { const last = turns.filter(t => t.result).at(-1)?.result; return last && (last.type === 'split' || last.type === 'proposal') ? <ProposedList items={last.items} plan={plan}/> : null; })()}
      {resultGate && <BlockingChecks checks={blocking}/>}
      {resultGate && unmetCriteria(item).length > 0 && <div className="work-unmet">
        <strong>If you accept now, you mark these criteria as met yourself:</strong>
        <ul>{unmetCriteria(item).map((c, i) => <li key={i}>{c.criterion} <small className="muted">({CRITERION[c.status].toLowerCase()}: {c.reason})</small></li>)}</ul></div>}
      {pending?.kind === 'approval_pending' ? (item.approvalId
        ? <WorkApproval key={item.approvalId} id={item.approvalId}/>
        : <p role="status"><button onClick={() => navigate('#inbox')}>Open Inbox</button></p>) : pending?.kind === 'with_lead' ? <><p className="muted">The plan's lead is settling the finding. The maker continues with its guidance, or the item comes to you.</p>
        <div className="form-actions">{reassignButtons}<button className="danger-outline" disabled={busy} onClick={() => void decide('stop')}>Stop work item</button></div></> : <>
        <DecisionFrame kind="item" id={id} roomId={item.roomId} decisionId={decisionId} busy={busy} step={pending ? PENDING[pending.kind]! : 'Awaiting acceptance'} evidence={<>
          {gateOnly && item.upgradeConnector && <ConnectorUpgrade name={item.upgradeConnector}/>}
          {gateOnly && item.outputs.length > 0 && <Outputs outputs={item.outputs} checks={checks.byOutput} blockingListed={resultGate && blocking.length > 0}/>}
        </>}>
        {proposal && selection && <>
          {canStart && <PlanSelectionBar selection={selection} busy={busy} selectAll={() => chooseItems(checkAll(selected, selection))} unselectAll={() => chooseItems(uncheckAll(selected, selection))}/>}
          <ol className="inbox-proposed">{selection.selectable.map(i => <li key={i.id}>
            <label>{canStart && <input type="checkbox" checked={selected.has(i.id)} onChange={() => chooseItems(toggleChecked(selected, i.id))}/>}<Code code={i.code}/>{i.spec.title}</label>
            <small>{dependencies(proposal, i)} {i.spec.brief}</small></li>)}</ol>
          {proposal.state === 'paused' && <small>Select work in the paused plan. It starts when you resume the plan.</small>}
        </>}
        {pending?.kind === 'question' && pending.options?.length && !item.signIn ? <div className="answer-options" role="group" aria-label="Answers the agent offers">
          <small className="muted">Pick an answer, add to it if you like, then send it with Answer:</small>
          {pending.options.map((o, i) => <button key={i} type="button" aria-pressed={note === o} className={note === o ? 'selected' : ''} onClick={() => setNote(o)}>{i + 1}. {o}</button>)}</div> : null}
        {item.signIn ? !item.signIn.deferred && <SignInPanel key={item.signIn.requestId} signIn={item.signIn} now={now}/> : !permission && <textarea value={note} onChange={e => setNote(e.target.value)} rows={3} maxLength={6000} placeholder={pending?.kind === 'question' ? 'Your answer' : 'A note for the agents (needed to send back)'}/>}
        {pending?.kind === 'review_proposal' && !proposal ? <p role="status">Loading proposal…</p> : extend ? extendForm :
          <DecisionCardView roomId={item.roomId} body={<MissedSteps steps={item.missedSteps ?? []} asked={!permission}/>} secondaryActions={itemActions} selected={selection?.checked.length ?? 0} card={visibleCard} busy={busy} note={note} requireAnswer={pending?.kind === 'question'} requireWaiver={waives('accept')} choose={action => {
          if (action === 'start_all' || action === 'start_selected') {
            if (!proposal || !selection) return;
            const itemIds = (action === 'start_all' ? selection.selectable : selection.checked).map(i => i.id);
            void act(() => api(`/v1/plans/${proposal.id}/start`, 'POST', {decisionId, itemIds}));
          } else if (action === 'extend') setExtend({rounds: item.limits.rounds + 2, turns: Math.min(40, item.limits.turns + 6), hours: Math.min(24, item.limits.seconds / 3600 + 1)});
          else if (action === 'signed_in') void answerSignIn('completed');
          else if (action === 'decline_sign_in') void answerSignIn('declined');
          else if (action === 'renew_sign_in') renewSignIn();
          else if (action === 'accept' || action === 'send_back' || action === 'answer' || action === 'stop' || action === 'ask_again' || action === 'refuse_step') void decide(action);
        }}/>}
        {permission && !extend && <>
          <PermissionNote><textarea aria-label="Note for the agent" value={note} onChange={e => setNote(e.target.value)} rows={3} maxLength={6000} placeholder="Optional"/></PermissionNote>
          <TechnicalDetail><p className="pre">{pending.detail}</p></TechnicalDetail></>}
        </DecisionFrame></>}
    </div>;
  if (gateOnly) return <div className="inbox-gate">{error && <p className="error" role="alert">{error}</p>}{reassignForm || itemGate || <p className="muted">Done. The work continues.</p>}</div>;
  return <div className="work-detail">
    <div className="work-detail-head"><button className="text-button" onClick={back}>{backLabel}</button>{openRoom && <button className="small-button" onClick={openRoom}>Open room</button>}</div>
    {item.planId && backLabel !== '← Plan' && <button onClick={() => navigate(`#room=${item.roomId}&plan=${item.planId}`)}>Open plan · {item.planTitle ?? plan?.title}</button>}
    {item.planId && backLabel === '← Plan' && item.planTitle && <div className="work-room">Plan · {item.planTitle}</div>}
    <h2>{item.playbook === 'plan' ? 'Planning turn' : item.playbook === 'lead' ? 'Lead turn' : 'Work item'} · <Code code={item.questionCode ?? item.code}/>{item.title}</h2>
    {steps.filter(step => step.itemId === item.id).map(step => <StepApprovalCard key={step.id} item={step} done={reloadSteps}/>)}
    {item.upgradeConnector && <ConnectorUpgrade name={item.upgradeConnector}/>}
    <p className="muted"><OutcomeBadge outcome={item.outcome}/> {item.stage ? `Turn · ${item.stage} · round ${item.round} · ` : ''}{itemState(item)}{item.paused ? ' · paused' : ''} · {PLAYBOOK[item.playbook]}{item.currentParticipantId || item.lastParticipantId ? ` · ${name(item.currentParticipantId ?? item.lastParticipantId!)}` : ''}</p>
    <p className="muted">{item.playbook === 'plan' ? `Planner ${name(item.makerId) || '—'}` : item.playbook === 'lead' ? `Lead ${name(item.makerId)}` : `${item.playbook === 'review' ? '' : 'Maker '+name(item.makerId)+' · '}Reviewer${item.reviewerIds.length > 1 ? 's' : ''} ${item.reviewerIds.map(name).join(', ')}`} · Used {item.used.turns}/{item.limits.turns} turns, {minutes(item.used.seconds)} of {minutes(item.limits.seconds)}{costText(item.used) ? `, ${costText(item.used)}` : ''}{item.limits.costUsd != null ? ` (metered $${item.used.meteredUsd.toFixed(2)} of $${item.limits.costUsd})` : ''}</p>
    {item.turn && <p className="muted">Turn {item.turn.pausedUntil && Date.parse(item.turn.pausedUntil) > Date.now() ? 'paused for approval' : 'running'} · {timeLeft(Date.parse(item.turn.deadlineAt) - Math.max(Date.now(), Date.parse(item.turn.pausedUntil ?? '') || 0))} (up to {minutes(item.limits.turnSeconds)} per turn){item.turn.controls && <button onClick={() => navigate(`#room=${item.roomId}&turn=${item.turn!.runId}`)}>Open running turn</button>}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {item.preparingSignIn && open && <p role="status">Waiting for the agent to start sign-in for {item.preparingSignIn}…</p>}
    {itemGate}
    {!itemGate && <Advisor kind="item" id={id} roomId={item.roomId} history/>}
    {!open && item.briefing && <div className="work-gate done"><BriefingCard briefing={item.briefing} name={pid => name(pid) || 'the agent'}/></div>}
    {extend && !gate && extendForm}
    {reassignForm}
    {!sharedDecision && itemActions && <details open={!gate}><summary>More actions</summary>{itemActions}</details>}
    {open && !(pending || item.state === 'ready_for_you') && <form className="work-note" onSubmit={e => { e.preventDefault(); void act(() => api(`/v1/work/${id}/notes`, 'POST', {note})); }}>
      <textarea value={note} onChange={e => setNote(e.target.value)} rows={2} maxLength={6000} placeholder="Add a note for the next turn"/><button disabled={busy || !note.trim()}>Add note</button>
    </form>}
    {item.actor && <p className="small-note"><ActedBy lead="Created by" actor={item.actor}/>.</p>}
    <details className="work-brief" open={turns.length === 0}><summary>Brief</summary><p className="pre">{item.brief}</p>
      {item.acceptance.length > 0 && <><strong>Acceptance criteria</strong><ul>{item.acceptance.map(a => <li key={a}>{a}</li>)}</ul></>}
      {item.finishInstruction && <p><strong>Finish instruction:</strong> {item.finishInstruction}</p>}
      {item.finishTarget && <p><strong>Finish target:</strong> <FinishTargetText target={item.finishTarget}/>{item.acceptedRevision ? <> · accepted commit <code>{item.acceptedRevision.slice(0, 12)}</code></> : null}</p>}</details>
    {item.finishStatus && <FinishStatusPanel status={item.finishStatus}/>}
    {item.integration && <div className="work-section"><strong>Integrated</strong><IntegrationView integration={item.integration}/></div>}
    {item.criteria.length > 0 && <div className="work-section"><strong>Acceptance criteria</strong><Criteria criteria={item.criteria}/></div>}
    {open && item.playbook !== 'plan' && (item.externalChecks?.length ?? 0) > 0 && <details className="work-brief"><summary>Checks not required for this item{item.itemChecksNotRequired?.length ? ` (${item.itemChecksNotRequired.length})` : ''}</summary>
      <NotRequiredField key={(item.itemChecksNotRequired ?? []).join('\n')} names={item.itemChecksNotRequired ?? []} busy={busy} scope="this item" save={notRequired => act(() => api(`/v1/work/${id}/checks-not-required`, 'PUT', {notRequired}))}/>
      {(item.checksNotRequired?.length ?? 0) > (item.itemChecksNotRequired?.length ?? 0) && <p className="muted">The room or plan also exempts: {item.checksNotRequired.filter(n => !(item.itemChecksNotRequired ?? []).includes(n)).join(', ')}.</p>}</details>}
    {(item.outputs.length > 0 || !open) && item.playbook !== 'plan' && <div className="work-section"><strong>Outputs</strong>{item.outputs.length ? <Outputs outputs={item.outputs} checks={checks.byOutput}/> : <p className="muted">No output linked.</p>}
      {checks.earlier.outputs.length > 0 && <><small className="muted">Checks of outputs reported earlier:</small><Outputs outputs={checks.earlier.outputs} checks={checks.earlier.checks}/></>}
      {(item.externalChecksHidden ?? 0) > 0 && <p className="muted">{hiddenChecksText(item.externalChecksHidden, item.externalChecksHiddenCurrent ?? 0)}</p>}</div>}
    {decisions.length > 0 && <div className="work-notes"><strong>Automatic decisions</strong>
      {decisions.map(e => <p key={e.id}>{e.type === 'delegated' ? delegationLabel(e.detail.rule) : 'Undone by owner'} · {ago(e.createdAt)}
        {e.detail.round != null && <> · round {String(e.detail.round)}</>}
        <small className="muted">{decisionDetail(e.detail)}</small></p>)}
      {decisions.at(-1)?.type === 'delegated' && !decisions.at(-1)?.detail.readOnly && decisions.at(-1)?.detail.rule !== 'standingApproval' && <><button type="button" disabled={busy} onClick={() => void act(() => api(`/v1/work/${id}/undo-delegation`, 'POST', {eventId: decisions.at(-1)!.id}))}>Undo latest decision</button>
        <small>Returns the last automatic step and its related rules to your Inbox if work has not moved on. External changes cannot be undone here.</small></>}
    </div>}
    <SettledChecks events={events}/>
    <AssistantEvents events={events} name={name}/>
    {notes.length > 0 && <div className="work-notes"><strong>Notes</strong>{notes.map(n => <p key={n.id} className="pre">{String(n.detail.note ?? '')} <small className="muted">{ago(n.createdAt)}{n.actor && <> · <ActedBy actor={n.actor}/></>}</small></p>)}</div>}
    <ol className="work-timeline">{turns.slice().reverse().map(turn => <li key={turn.id} className={turn.state}>
      <div className="work-turn-head"><strong>Turn · {turn.stage} · round {turn.round}</strong><span>{name(turn.participantId)} ({turn.role})</span><span className="muted">{turn.state === 'open' ? 'in progress' : turn.state}{turn.reason ? `: ${turn.reason.replaceAll('_', ' ')}` : ''}{turn.finishedAt ? ` · ${minutes((Date.parse(turn.finishedAt) - Date.parse(turn.createdAt)) / 1000)}` : ''}</span></div>
      {turn.failureReport && <p className="failure-report">{turn.failureReport.reason}</p>}
      {turn.result && <ResultView result={turn.result} plan={plan} acceptance={item.acceptance}/>}
    </li>)}</ol>
  </div>;
}
