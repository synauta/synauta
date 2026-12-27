// SPDX-License-Identifier: AGPL-3.0-only
// The one panel of a room: its project and repository, what waits for the owner, its plan and other work, its members.
// A plan or a work item opens in the same place, so the conversation stays where it is.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Room, RoomParticipant, WorkItem, WorkPlan } from '@synauta/contracts';
import { Advisor } from './advisor.js';
import { NeedsYou, type WaitLinks } from './needs-you.js';
import { itemStep, planProgress, roomPlans, singleItems, type WorkTarget } from './room-work.js';
import { ownerWaits, type InboxData } from './waits.js';
import { Code } from './work-code.js';
import { navigate } from './work-navigation.js';
import { ITEM_STATUS, NewPlan, NewWork, OutcomeBadge, PLAN_STATE, PlanDetail, planNeeds, PlanRow, WorkItemDetail, WorkRow } from './work.js';

type PlanItem = WorkPlan['items'][number];

/** The room in one line, for the closed panel on a narrow screen: "Needs you 2 · Plan running 3/6". */
export function roomLine(waiting: number, plans: readonly WorkPlan[], items: readonly WorkItem[]): string {
  const plan = roomPlans(plans).current[0], parts = waiting ? [`Needs you ${waiting}`] : [];
  if (plan) { const p = planProgress(plan); parts.push(`Plan ${PLAN_STATE[plan.state].toLowerCase()} ${p.accepted}/${p.total}`); }
  else if (singleItems(items, plans).live.length) parts.push('Work under way');
  return parts.join(' · ') || 'Quiet';
}

/** Who works on an item or did last, and for one that ended or has not started, its maker. */
function who(item: PlanItem, work: WorkItem | undefined, names: ReadonlyMap<string, string>) {
  const id = work?.currentParticipantId ?? (['accepted', 'stopped', 'failed'].includes(item.status) ? null : work?.lastParticipantId) ?? item.spec.makerId ?? item.spec.reviewerIds[0];
  return (id && names.get(id)) || work?.turnAgent || '';
}
export function PlanSummary({plan, items, names, expanded, toggle, open, openItem}: {
  plan: WorkPlan; items: readonly WorkItem[]; names: ReadonlyMap<string, string>; expanded: boolean; toggle: () => void; open: () => void; openItem: (item: PlanItem) => void;
}) {
  const p = planProgress(plan), id = useId(), work = (i: PlanItem) => items.find(w => w.id === i.workItemId);
  const now = p.current.filter(i => i.status !== 'queued'), next = p.current.find(i => i.status === 'queued') ?? p.next;
  return <article className="plan-summary" aria-label={`Plan: ${plan.title}`}>
    <div className="plan-tags"><span className={`panel-tag ${plan.waitingFor || plan.state === 'paused' ? 'waiting' : plan.state}`}>{planNeeds(plan)}</span> <OutcomeBadge outcome={plan.outcome}/></div>
    <h3><Code code={plan.code}/>{plan.title}</h3>
    {now.map(i => { const w = work(i); return <p key={i.id} className="plan-now"><strong>Now</strong> · <Code code={i.code}/>{i.spec.title}<small>{[who(i, w, names), w && itemStep(w), ITEM_STATUS(i.status)].filter(Boolean).join(' · ')}</small></p>; })}
    {next && <p className="plan-next"><strong>Next</strong> · <Code code={next.code}/>{next.spec.title}<small>{[who(next, work(next), names), next.blockedBy ? `waiting: ${next.blockedBy}` : ''].filter(Boolean).join(' · ')}</small></p>}
    {p.total > 0 && <div className="plan-bar"><progress max={p.total} value={p.accepted} aria-label="Accepted items"/><small>{p.accepted} of {p.total} accepted</small></div>}
    <div className="plan-summary-actions">
      {plan.items.length > 0 && <button type="button" className="text-button" aria-expanded={expanded} aria-controls={id} onClick={toggle}>{expanded ? 'Hide items' : `Show all ${plan.items.length} item${plan.items.length === 1 ? '' : 's'}`}</button>}
      <button type="button" className="text-button" onClick={open}>Open plan</button></div>
    {expanded && <ol className="plan-all" id={id} aria-label="All items of the plan">{plan.items.map(i => <li key={i.id}>
      <button type="button" data-plan-item={i.id} onClick={() => openItem(i)}>
        <span className="plan-all-title"><Code code={i.code}/>{i.spec.title}</span>
        <span className="plan-all-meta"><span className={`panel-tag ${i.status}`}>{ITEM_STATUS(i.status)}</span><small>{who(i, work(i), names)}</small></span></button></li>)}</ol>}
  </article>;
}

export function RoomPanel({room, participants, items, plans, loaded, inbox, target, narrow, project, members, controls}: {
  room: Room; participants: RoomParticipant[]; items: WorkItem[]; plans: WorkPlan[]; loaded: boolean;
  inbox: InboxData & {reloadSteps: () => void; loaded: boolean; error: boolean};
  /** The plan or item that the address names. */
  target: WorkTarget | null; narrow: boolean; project: ReactNode; members: ReactNode; /** The room's own buttons, where the header has no place for them. */ controls?: ReactNode;
}) {
  const [creating, setCreating] = useState<'plan' | 'item' | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  // An item of a plan that has not started has no page of its own: its plan opens at it.
  const [planItem, setPlanItem] = useState<{plan: string; item: string} | null>(null);
  const [parent, setParent] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null), left = useRef<{top: number; planItem: string | null} | null>(null);
  const key = creating ?? (target ? `${target.kind}/${target.id}` : 'overview'), shown = useRef(key);
  const scroller = () => root.current?.closest<HTMLElement>(narrow ? '.room-main' : '.room-panel') ?? null;
  const leave = (item: string | null = null) => { if (key === 'overview') left.current = {top: scroller()?.scrollTop ?? 0, planItem: item}; };
  useEffect(() => { setCreating(null); }, [target?.kind, target?.id]);
  // Coming back shows the same place of the overview; a page that opens starts at its top.
  useLayoutEffect(() => {
    if (shown.current === key) return;
    shown.current = key;
    const element = scroller(), back = key === 'overview' ? left.current : null;
    if (element) element.scrollTop = back?.top ?? 0;
    const at = back?.planItem ? root.current?.querySelector<HTMLElement>(`[data-plan-item="${back.planItem}"]`) : null;
    (at ?? root.current)?.focus({preventScroll: true});
    if (key === 'overview') left.current = null;
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = (to: WorkTarget) => { leave(); navigate(`#room=${room.id}&${to.kind}=${to.id}`); };
  const overview = () => { setCreating(null); setPlanItem(null); setParent(null); navigate(`#room=${room.id}&work`); };
  const openPlan = (id: string) => { setPlanItem(null); setParent(null); go({kind: 'plan', id}); };
  const openItem = (id: string, from: string | null = null) => { setParent(from); go({kind: 'item', id}); };
  const openPlanItem = (plan: WorkPlan, item: PlanItem) => {
    leave(item.id);
    setParent(null);
    if (item.workItemId) navigate(`#room=${room.id}&item=${item.workItemId}`);
    else { setPlanItem({plan: plan.id, item: item.id}); navigate(`#room=${room.id}&plan=${plan.id}`); }
  };
  const page = (content: ReactNode) => <div className="room-panel-page" ref={root} tabIndex={-1}>{content}</div>;
  if (creating === 'plan') return page(<><h2>New plan</h2><NewPlan room={room} participants={participants} cancel={overview} created={openPlan}/></>);
  if (creating === 'item') return page(<><h2>New work item</h2><NewWork room={room} participants={participants} cancel={overview} created={openItem}/></>);
  if (target?.kind === 'plan') return page(<PlanDetail key={`${target.id}:${planItem?.item ?? ''}`} id={target.id} participants={participants} items={items} initialItem={planItem?.plan === target.id ? planItem.item : null}
    back={overview} openItem={id => { const from = plans.find(p => p.id === target.id)?.items.find(i => i.workItemId === id); setPlanItem(from ? {plan: target.id, item: from.id} : null); openItem(id, target.id); }}/>);
  if (target?.kind === 'item') return page(<WorkItemDetail key={target.id} id={target.id} participants={participants}
    back={parent ? () => navigate(`#room=${room.id}&plan=${parent}`) : overview} backLabel={parent ? '← Plan' : '← Room'}/>);

  const names = new Map(participants.map(p => [p.id, p.displayName]));
  const waits = ownerWaits(inbox, room.id), {current, ended} = roomPlans(plans), single = singleItems(items, plans);
  // What waits has its card above and is not listed a second time.
  const others = single.live.filter(i => !waits.some(w => w.key === `item/${i.id}`));
  const links: WaitLinks = {openItem: (_room, id) => openItem(id), openPlan: (_room, id) => openPlan(id), openRoom: () => {}};
  const active = room.status === 'active', collaborative = room.mode === 'collaborative';
  const needs = waits.length > 0 && <section className="panel-section panel-needs" aria-label="Needs you"><h2>Needs you <span>{waits.length}</span></h2>
    <NeedsYou key={room.id} waits={waits} plans={plans} reloadSteps={inbox.reloadSteps} links={links}/></section>;
  const earlier = ended.length + single.ended.length;
  return page(<>
    {inbox.error && <p role="alert" className="small-note">Some requests could not refresh. Showing the last available information.</p>}
    {narrow ? <>{needs}{project}</> : <>{project}{needs}</>}
    {current.length > 0 && <section className="panel-section" aria-label="Current plan"><h2>{current.length > 1 ? 'Current plans' : 'Current plan'}</h2>
      {current.map(plan => <PlanSummary key={plan.id} plan={plan} items={items} names={names} expanded={expanded.has(plan.id)} open={() => openPlan(plan.id)} openItem={item => openPlanItem(plan, item)}
        toggle={() => setExpanded(old => { const next = new Set(old); if (!next.delete(plan.id)) next.add(plan.id); return next; })}/>)}</section>}
    {others.length > 0 && <section className="panel-section" aria-label="Other work"><h2>Other work</h2>
      <div className="work-list">{others.map(item => <WorkRow key={item.id} item={item} names={names} open={() => openItem(item.id)}/>)}</div></section>}
    {!loaded ? <p className="muted">Loading…</p> : !waits.length && !current.length && !others.length && <p className="panel-quiet">Nothing waits for you, and no work is under way.</p>}
    <section className="panel-section panel-more" aria-label="Start and history">
      {active && <div className="form-actions"><button type="button" onClick={() => { leave(); setCreating('plan'); }}>New plan</button>
        {collaborative && <button type="button" onClick={() => { leave(); setCreating('item'); }}>New work item</button>}</div>}
      {!collaborative && <p className="small-note">Work items need a collaborative room.</p>}
      <button type="button" className="text-button" onClick={() => navigate(`#room=${room.id}&tasks`)}>One-off tasks and schedules</button>
      {earlier > 0 && <details><summary>Earlier plans and work ({earlier})</summary><div className="work-list">
        {ended.map(plan => <PlanRow key={plan.id} plan={plan} items={items} open={() => openPlan(plan.id)}/>)}
        {single.ended.map(item => <WorkRow key={item.id} item={item} names={names} open={() => openItem(item.id)}/>)}</div></details>}
      <Advisor roomId={room.id} kind="history"/></section>
    {members}
    {controls}
  </>);
}
