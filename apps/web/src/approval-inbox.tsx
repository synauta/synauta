// SPDX-License-Identifier: AGPL-3.0-only
import { DecisionFrame } from './decision-card.js';
import { CardOptions, CardPart, LongText } from './owner-card.js';
import { useDecisionRevision, submitDecision } from './decision-state.js';
import { useEffect, useState } from 'react';
import type { Approval } from '@synauta/contracts';
import { api, errorText } from './api.js';
type Page={items:Approval[];nextCursor:string|null};
const base='/v1/governance/approvals';
/** Actions that were approved, rejected or withdrawn, or that expired. What still waits is in the list above. */
export function EarlierActions({openRoom}: {openRoom: (id: string) => void}) {
  const revision = useDecisionRevision();
  const [page, setPage] = useState<Page | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    void api<Page>(`${base}?history=true`).then(next => { if (alive) { setPage(next); setError(''); } }, e => { if (alive) setError(errorText(e)); });
    return () => { alive = false; };
  }, [revision]);
  async function more(cursor: string) {
    setBusy(true);
    try { const next = await api<Page>(`${base}?history=true&cursor=${cursor}`); setPage(old => ({items: [...old?.items ?? [], ...next.items], nextCursor: next.nextCursor})); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  const decided = page?.items.filter(a => !actionWaits(a)) ?? [];
  return <section className="governance-card" aria-label="Earlier actions"><h2>Actions</h2>
    <p className="small-note">An approval applied once, to the exact parameters below. It is no proof that the action succeeded.</p>
    {error && <p role="alert" className="notice error-notice">{error}</p>}
    {!page ? !error && <p>Loading…</p> : !decided.length && <p className="small-note">No decided actions here.</p>}
    {decided.map(a => <DecidedAction key={a.id} approval={a} openRoom={openRoom}/>)}
    {page?.nextCursor && <button disabled={busy} onClick={() => void more(page.nextCursor!)}>Load more requests</button>}
  </section>;
}
export const actionWaits = (a: Approval) => a.status === 'pending' && Date.parse(a.expiresAt) > Date.now();
/** The record of an action that no longer waits. Nothing on it can be answered. */
export const DecidedAction = ({approval, openRoom}: {approval: Approval; openRoom: (id: string) => void}) => <ApprovalCard approval={approval} busy={false} decide={async () => {}} openRoom={openRoom}/>;

/** A work turn waits on one exact request. Other steps in the room are unrelated. */
export function WorkApproval({id, initial}: {id: string; initial?: Approval}) {
  const revision = useDecisionRevision();
  const [approval, setApproval] = useState<Approval|undefined>(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api<Approval>(`${base}/${id}`).then(setApproval, e => setError(errorText(e)));
  }, [id, revision]);
  async function decide(requestId: string, action: 'approve' | 'reject', reason: string) {
    setBusy(true);
    setError('');
    try { setApproval(await api<Approval>(`${base}/${requestId}/actions`, 'POST', {action, reason})); }
    catch (e) { setError(errorText(e)); throw e; }
    finally { setBusy(false); }
  }
  return <>
    {error && <p role="alert">{error}</p>}
    {approval ? <ApprovalCard approval={approval} busy={busy} decide={decide}/> : !error && <p>Loading action…</p>}
  </>;
}

export function ApprovalCard({approval:a,busy,decide:save,openRoom}:{approval:Approval;busy:boolean;decide:(id:string,action:'approve'|'reject',reason:string)=>Promise<void>;openRoom?:(id:string)=>void}) {
  const decide = (id: string, action: 'approve' | 'reject', reason: string) =>
    submitDecision(id, () => save(id, action, reason), id).catch(() => {/* The surrounding list shows the error; the card stays. */});
  const [reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false);
  const expired=Date.parse(a.expiresAt)<=Date.now(),pending=a.status==='pending'&&!expired;
  return <article tabIndex={-1} className="governance-decision approval-card" aria-label={`Approval: ${a.summary}`}>
    <div className="governance-header"><strong>{a.urgency==='urgent'?'Urgent · ':''}{a.status==='pending'&&expired?'Expired · awaiting return to agent':a.consumedAt?'Approved · consumed once':a.status}</strong>{openRoom&&<button onClick={()=>openRoom(a.roomId)}>Open room</button>}</div>
    <h3>{a.summary}</h3>{a.taskId && <button onClick={() => {location.hash='room='+a.roomId+'&task='+a.taskId;}}>Open task</button>}<CardPart heading="Why the agent asks"><LongText text={a.rationale}/></CardPart>
    <p>Requested by <strong>{a.requesterName}</strong> · Goal: {a.goal}</p><p>Answer by <time dateTime={a.expiresAt}>{new Date(a.expiresAt).toLocaleString()}</time></p>
    <p>Category: {a.category} · Estimated cost: <strong>{a.estimatedCostUsd===null?'Unknown':`$${a.estimatedCostUsd} USD`}</strong> · Changes governance: {a.changesGovernance?'Yes':'No'}</p>
    {a.dissent.length>0&&<div><strong>Dissent</strong>{a.dissent.map((text,i)=><p key={i} className="preserve-lines">{text}</p>)}</div>}
    <strong>Exact action</strong><pre className="approval-payload">{JSON.stringify(a.action,null,2)}</pre>
    <details><summary>Traceability</summary><p className="small-note">Request: {a.id}<br/>Rule: {a.rule}<br/>Revision: {a.revisionId}<br/>Task: {a.taskId}<br/>Payload SHA-256: {a.payloadHash}</p></details>
    {a.reason&&<p className="preserve-lines"><strong>Outcome reason:</strong> {a.reason}</p>}
    {a.status!=='pending'&&<p role="status">{a.consumedAt?`The exact approval was consumed at ${new Date(a.consumedAt).toLocaleString()}. This is not proof the external action succeeded.`:a.status==='withdrawn'?'The request was withdrawn. It grants no permission.':a.continuationRunId?'A continuation is queued or running. Follow it in the room.':a.resumedAt?'Continuation needs attention. Check task details in the room.':'Waiting for the dispatcher to return this outcome to the agent.'}</p>}
    <DecisionFrame kind="action" roomId={a.roomId} id={a.id} pending={pending} step="Review this exact action and approve or reject it" busy={busy}>
    {pending&&<><label>Reason (optional)<textarea value={reason} maxLength={2000} onChange={e=>setReason(e.target.value)}/></label><label className="check"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the exact action and its parameters. Check to enable approval.</label><CardOptions busy={busy} options={[
      {key:'approve',label:'Approve this action once',leadsTo:'The agent may do exactly this action, one time.',tone:'primary',...confirmed?{}:{missing:'Confirm that you reviewed it first'},choose:()=>void decide(a.id,'approve',reason)},
      {key:'reject',label:'Reject action',leadsTo:'The action is not done. The agent is told that you rejected it.',choose:()=>void decide(a.id,'reject',reason)}]}/></>}
    </DecisionFrame>
  </article>;
}
