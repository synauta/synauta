// SPDX-License-Identifier: AGPL-3.0-only
// The Inbox: what waits for the owner in every room, as one list of the same cards that each room shows.
import { pollVisible } from './visible-poll.js';
import { useEffect, useRef, useState } from 'react';
import { isSettled, refreshDecisions, useDecisionRevision } from './decision-state.js';
import { api, ApiError, errorText } from './api.js';
import { actionWaits, DecidedAction, EarlierActions } from './approval-inbox.js';
import { CouncilDecision, EarlierCouncilDecisions } from './governance.js';
import { NeedsYou, type WaitLinks } from './needs-you.js';
import { liveStep } from './permission-card.js';
import type { Approval, DecisionRecordView, GovernanceDecision, WorkItem, WorkPlan } from '@synauta/contracts';
import { linkedWait, ownerWaits, type InboxData, type WaitLink } from './waits.js';

/** Everything waiting for the owner, in one place. `link` names one decision: it opens, or its record says that it is over. */
export function InboxPanel({data, rooms, link, close, links}: {data: InboxData & {loaded:boolean; error:boolean; reloadSteps:()=>void}; rooms: ReadonlyMap<string, string>; link: WaitLink | null; close: () => void; links: WaitLinks}) {
  const waits = ownerWaits(data), linked = linkedWait(waits, link), [earlier, setEarlier] = useState(false);
  const last = useRef<{link: string; waitId: string} | null>(null);
  useEffect(() => {
    if (link && linked) last.current = {link: link.id, waitId: linked.waitId};
    // Answered from here: the address no longer names it, and the next card opens.
    else if (link && last.current?.link === link.id && isSettled(last.current.waitId)) {
      window.history.replaceState(null, '', '#inbox');
      window.dispatchEvent(new Event('hashchange'));
    }
  }, [link?.id, linked?.waitId]);
  const answered = last.current?.link === link?.id && last.current && isSettled(last.current.waitId);
  return <section className="governance-page inbox-page" aria-label="Inbox">
    <header className="governance-header"><div><div className="eyebrow">YOUR WORKSPACE</div><h1>Inbox{waits.length > 0 && <span className="inbox-count">{waits.length}</span>}</h1></div><button onClick={close}>Back to rooms</button></header>
    <p>Everything that waits for you, from all rooms. The longest wait is first. The same cards are in each room under <strong>Needs you</strong>.</p>
    {data.error && <p role="alert">Some requests could not refresh. Showing the last available information.</p>}
    {link && !linked && !answered && data.loaded && <LinkedRecord key={link.kind + link.id} link={link} openRoom={links.openRoom}/>}
    <NeedsYou waits={waits} plans={data.plans} rooms={rooms} reloadSteps={data.reloadSteps} links={links} target={data.loaded ? linked?.key ?? null : null}/>
    {!waits.length && <p className="panel-quiet" role="status">{data.loaded ? 'Nothing waits for you.' : 'Loading…'}</p>}
    <details className="inbox-earlier" onToggle={e => setEarlier(e.currentTarget.open)}><summary>Earlier actions and Council decisions</summary>
      {earlier && <><EarlierActions openRoom={links.openRoom}/><EarlierCouncilDecisions openRoom={links.openRoom}/></>}</details>
  </section>;
}

const OVER: Record<Approval['status'], string> = {
  pending: 'This request has expired. Nobody approved it, so the action is not allowed.', expired: 'This request has expired. Nobody approved it, so the action is not allowed.',
  approved: 'You already approved this action.', rejected: 'You already rejected this action.', withdrawn: 'This request was withdrawn. It no longer needs an answer.',
};
const DECIDED: Record<string, string> = {approved: 'You already approved this decision.', rejected: 'You already rejected this decision.', asked: 'You already asked the Council for more about this decision.'};
/** What a link shows when its decision is not in the list: that it is over, and its record. */
function LinkedRecord({link, openRoom}: {link: WaitLink; openRoom: (id: string) => void}) {
  const revision = useDecisionRevision(), asked = useRef(false);
  const [action, setAction] = useState<Approval | null>(null), [decision, setDecision] = useState<GovernanceDecision | null>(null), [error, setError] = useState('');
  useEffect(() => {
    if (link.kind === 'step') return;
    let alive = true;
    // It can be newer than the list: then the list is read again, once, and the card opens there.
    const waits = () => { if (!asked.current) { asked.current = true; refreshDecisions(); } };
    const failed = (e: unknown) => { if (alive) setError(e instanceof ApiError && e.status === 404 ? 'This decision does not exist, or you cannot open it.' : errorText(e)); };
    if (link.kind === 'approval') void api<Approval>(`/v1/governance/approvals/${link.id}`).then(a => { if (!alive) return; if (actionWaits(a)) waits(); else setAction(a); }, failed);
    else void api<DecisionRecordView>(`/v1/governance/decisions/${link.id}`).then(({decision: d}) => { if (!alive) return; if (d.status === 'pending') waits(); else setDecision(d); }, failed);
    return () => { alive = false; };
  }, [link.kind, link.id, revision]);
  if (link.kind === 'step') return <p className="wait-ended" role="status">The request you opened has ended and can no longer be answered. If the work still needs the step, it asks you again here.</p>;
  if (error) return <p className="wait-ended" role="alert">{error}</p>;
  if (!action && !decision) return <p role="status">Opening the decision…</p>;
  return <section className="inbox-linked" aria-label="The decision you opened">
    <p role="status"><strong>{action ? OVER[action.status] : DECIDED[decision!.status] ?? 'This decision no longer waits for you.'}</strong></p>
    {action ? <DecidedAction approval={action} openRoom={openRoom}/> : <CouncilDecision decision={decision!} openRoom={openRoom}/>}
  </section>;
}

export const inboxCount = (data: InboxData) => ownerWaits(data).length;

type Snapshot = InboxData & {roomItems: WorkItem[]; roomPlans: WorkPlan[]};
const empty: Snapshot = {items:[], plans:[], actions:[], decisions:[], limits:[], steps:[], roomItems:[], roomPlans:[]};

/** One visible-page read serves every wait, count and the open room. */
export function useInbox(enabled: boolean, roomId: string | null) {
  const revision = useDecisionRevision();
  const [data,setData] = useState<Snapshot>(empty);
  const [loadedRoom,setLoadedRoom] = useState<string|null|undefined>();
  const [error,setError] = useState(false);
  useEffect(() => {
    if (!enabled) { setData(empty); setLoadedRoom(undefined); return; }
    let alive = true;
    const stop = pollVisible(async () => {
      try {
        const value = await api<Snapshot>('/v1/inbox' + (roomId ? '?roomId='+roomId : ''));
        if (alive) { setData(value); setLoadedRoom(roomId); setError(false); }
      } catch { if (alive) setError(true); }
    });
    return () => { alive=false; stop(); };
  },[enabled,roomId,revision]);
  useEffect(()=>{
    if (!data.steps.length) return;
    const next = Math.min(...data.steps.map(s=>Date.parse(s.expiresAt)));
    const timer = setTimeout(()=>setData(old=>({...old,steps:old.steps.filter(s=>liveStep(s))})),Math.max(0,next-Date.now()));
    return ()=>clearTimeout(timer);
  },[data.steps]);
  const roomLoaded = loadedRoom === roomId;
  return {...data, steps:data.steps.filter(s=>liveStep(s)), actions:data.actions.filter(actionWaits),
    roomItems:roomLoaded ? data.roomItems : [], roomPlans:roomLoaded ? data.roomPlans : [], roomLoaded,
    reloadSteps:refreshDecisions, error, loaded:loadedRoom !== undefined};
}
