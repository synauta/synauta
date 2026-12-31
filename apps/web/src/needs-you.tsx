// SPDX-License-Identifier: AGPL-3.0-only
// What waits for the owner, as one ordered list of cards: the longest wait first and opened, every other one a line.
// A room's panel and the Inbox show the same cards for the same waits.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { WorkItem, WorkPlan } from '@synauta/contracts';
import { ResolveHold, holdMessage } from './concurrency.js';
import { WorkApproval } from './approval-inbox.js';
import { isSettled, refreshDecisions } from './decision-state.js';
import { CouncilDecision } from './governance.js';
import { LimitCard } from './limit-card.js';
import { itemStep } from './room-work.js';
import { StepApprovalCard } from './step-approvals.js';
import { openedWait, type Wait } from './waits.js';
import { Code } from './work-code.js';
import { ago, OutcomeBadge, PlanDetail, planNeeds, useParticipants, WorkItemDetail } from './work.js';

/** A wait in words: whether it asks for a decision or an approval, what about, and until when. */
export function waitLabel(wait: Wait): {type: 'Approval' | 'Decision'; code: string | null; title: string; deadline: string | null; /** The program can stop waiting earlier; it does not say when. */ unsure?: boolean} {
  switch (wait.kind) {
    case 'hold': return {type: 'Decision', code: null, title: holdMessage(wait.hold).title, deadline: null};
    case 'step': return {type: 'Approval', code: wait.step.itemCode ?? null, title: wait.step.title, deadline: wait.step.programExpiresAt ?? wait.step.expiresAt, unsure: !wait.step.programExpiresAt};
    case 'action': return {type: 'Approval', code: null, title: wait.action.summary, deadline: wait.action.expiresAt};
    case 'item': return {type: wait.item.pending?.kind === 'permission' ? 'Approval' : 'Decision', code: wait.item.questionCode ?? wait.item.code, title: wait.item.title, deadline: null};
    case 'plan': return {type: 'Decision', code: wait.plan.code, title: wait.plan.title, deadline: null};
    case 'council': return {type: 'Decision', code: null, title: wait.decision.statement, deadline: null};
    case 'limit': return {type: 'Decision', code: null, title: 'Conversation limit reached', deadline: null};
  }
}
const clock = (iso: string) => { const at = new Date(iso); return at.toDateString() === new Date().toDateString() ? at.toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'}) : at.toLocaleString([], {dateStyle: 'medium', timeStyle: 'short'}); };

/** Where an item is: its plan and the step it is at. */
const whereOf = (item: WorkItem) => [item.planTitle, itemStep(item)].filter(Boolean).join(' · ');

export interface WaitLinks {
  openItem: (roomId: string, itemId: string) => void;
  openPlan: (roomId: string, planId: string) => void;
  openRoom: (roomId: string) => void;
}
function WaitBody({wait, plans, reloadSteps, links}: {wait: Wait; plans: readonly WorkPlan[]; reloadSteps: () => void; links: WaitLinks}) {
  const participants = useParticipants(wait.kind === 'item' || wait.kind === 'plan' ? wait.roomId : undefined);
  switch (wait.kind) {
    case 'hold': return <ResolveHold key={wait.hold.id} hold={wait.hold}/>;
    case 'step': return <StepApprovalCard item={wait.step} done={reloadSteps}/>;
    case 'action': return <WorkApproval id={wait.action.id} initial={wait.action}/>;
    case 'council': return <CouncilDecision decision={wait.decision}/>;
    case 'limit': return <LimitCard key={wait.waitId} limit={wait.limit} waitId={wait.waitId}/>;
    case 'item': {
      const plan = plans.find(p => p.id === wait.item.planId);
      return <WorkItemDetail id={wait.item.id} initial={wait.item} {...plan ? {initialPlan: plan} : {}} participants={participants} back={() => links.openItem(wait.roomId, wait.item.id)} gateOnly/>;
    }
    case 'plan': return <PlanDetail id={wait.plan.id} initial={wait.plan} participants={participants} back={() => links.openPlan(wait.roomId, wait.plan.id)} openItem={id => links.openItem(wait.roomId, id)} gateOnly/>;
  }
}

export function NeedsYou({waits, plans, rooms, reloadSteps, links, target = null}: {
  /** From `ownerWaits`: already in order. */
  waits: readonly Wait[]; plans: readonly WorkPlan[]; reloadSteps: () => void; links: WaitLinks;
  /** Room titles by id. Given where cards of several rooms stand together. */
  rooms?: ReadonlyMap<string, string>;
  /** The key of the card that a link names: it opens instead of the oldest. */
  target?: string | null;
}) {
  // The card the owner chose or is using stays open when the order changes. Undefined: the oldest is open.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const reached = useRef<string | null>(null);
  const [ended, setEnded] = useState<{key: string; title: string} | null>(null);
  const id = useId(), list = useRef<HTMLUListElement>(null), focused = useRef<string | null>(null), before = useRef<readonly Wait[]>(waits);
  const opened = openedWait(waits, chosen);
  const keys = waits.map(w => w.waitId).join(' ');
  useLayoutEffect(() => {
    const gone = before.current.filter(w => !waits.some(now => now.key === w.key));
    before.current = waits;
    // A card that left: the next oldest opens, and the keyboard goes there when it was in the card.
    if (gone.some(w => w.key === chosen)) setChosen(undefined);
    if (focused.current && gone.some(w => w.key === focused.current)) {
      focused.current = null;
      list.current?.querySelector<HTMLElement>('.wait-head[aria-expanded="true"]')?.focus();
    }
    // A live step that ended without an answer from here: say so until its item asks again.
    const lost = gone.find(w => w.kind === 'step' && !isSettled(w.waitId));
    if (lost) { setEnded({key: lost.key, title: waitLabel(lost).title}); refreshDecisions(); }
  }, [keys]);
  useLayoutEffect(() => {
    if (!target) { reached.current = null; return; }
    if (reached.current === target || !waits.some(w => w.key === target)) return;
    reached.current = target;
    setChosen(target);
    const row = [...list.current?.children ?? []].find((li): li is HTMLElement => li instanceof HTMLElement && li.dataset.key === target);
    row?.querySelector<HTMLElement>('.wait-head')?.focus({preventScroll: true});
    // The card opens first: only then is the page long enough to bring it to the top.
    requestAnimationFrame(() => row?.scrollIntoView({block: 'start'}));
  }, [target, keys]);
  useEffect(() => {
    if (!ended) return;
    const timer = window.setTimeout(() => setEnded(null), 60_000);
    return () => window.clearTimeout(timer);
  }, [ended]);
  const notice = ended && !waits.some(w => w.key === ended.key);
  return <>
    {notice && <p className="wait-ended" role="status">The request “{ended.title}” has ended and can no longer be answered. If the work needs the step, it asks you again here.</p>}
    <ul className="waits" ref={list}>{waits.map(wait => {
      const {type, code, title, deadline, unsure} = waitLabel(wait), open = wait.key === opened, body = `${id}-${wait.key}`;
      const use = () => { focused.current = wait.key; if (open && chosen !== wait.key) setChosen(wait.key); };
      return <li key={wait.key} className={`wait ${open ? 'open' : ''}`} data-wait={wait.waitId} data-key={wait.key} onFocusCapture={() => { focused.current = wait.key; }}
        onBlurCapture={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) focused.current = null; }}>
        <h3><button type="button" className="wait-head" aria-expanded={open} aria-controls={body} onClick={() => setChosen(open ? null : wait.key)}>
          <span className={`wait-type ${type.toLowerCase()}`}>{type}</span>
          <span className="wait-title" title={title}><Code code={code}/>{title}</span>
          {rooms && <span className="wait-room" title={rooms.get(wait.roomId)}>{rooms.get(wait.roomId) ?? 'Room'}</span>}
          <span className="wait-when">{deadline ? `until ${clock(deadline)}${unsure ? ' at most' : ''}` : ago(wait.since)}</span>
        </button></h3>
        {open && <div className="wait-body" id={body} onPointerDownCapture={use} onKeyDownCapture={use} onInputCapture={use}>
          <p className="wait-about muted">{deadline && <span>Waiting since {ago(wait.since)}</span>}
            {wait.kind === 'item' && wait.item.outcome !== 'needs_you' && <OutcomeBadge outcome={wait.item.outcome}/>}{wait.kind === 'plan' && <>{(!wait.plan.decision || wait.plan.outcome !== 'needs_you') && <OutcomeBadge outcome={wait.plan.outcome}/>}<span>{planNeeds(wait.plan)}</span></>}
            {wait.kind === 'item' && whereOf(wait.item) && <span>{whereOf(wait.item)}</span>}
            {wait.kind === 'item' && <button type="button" className="text-button" onClick={() => links.openItem(wait.roomId, wait.item.id)}>{wait.item.playbook === 'plan' ? 'Open planning turn' : wait.item.playbook === 'lead' ? 'Open lead turn' : 'Open work item'}</button>}
            {wait.kind === 'item' && wait.item.planId && <button type="button" className="text-button" onClick={() => links.openPlan(wait.roomId, wait.item.planId!)}>Open plan</button>}
            {wait.kind === 'step' && wait.step.itemId && <button type="button" className="text-button" onClick={() => links.openItem(wait.roomId, wait.step.itemId!)}>Open work item</button>}
            {wait.kind === 'plan' && <button type="button" className="text-button" onClick={() => links.openPlan(wait.roomId, wait.plan.id)}>Open plan</button>}
            {rooms && <button type="button" className="text-button" onClick={() => links.openRoom(wait.roomId)}>Open room</button>}</p>
          <WaitBody key={wait.waitId} wait={wait} plans={plans} reloadSteps={reloadSteps} links={links}/></div>}
      </li>;
    })}</ul>
  </>;
}
