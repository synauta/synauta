// SPDX-License-Identifier: AGPL-3.0-only
import { DecisionFrame } from './decision-card.js';
import { CardOptions, CardPart, LongText } from './owner-card.js';
import { useDecisionRevision, submitDecision } from './decision-state.js';
import { useEffect, useRef, useState } from 'react';
import type { Approval } from '@synauta/contracts';
import { api, errorText } from './api.js';
type Page={items:Approval[];nextCursor:string|null};
const base='/v1/governance/approvals';
export function ApprovalInbox({pending,selectedId,openRoom}:{pending:Approval[];selectedId:string|null;openRoom:(id:string)=>void}) {
  const revision = useDecisionRevision();
  const [page,setPage]=useState<Page>({items:[],nextCursor:null}),[selected,setSelected]=useState<Approval|null>(null);
  const [history,setHistory]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true);
  const pages=useRef(1),epoch=useRef(0),working=useRef(false),section=useRef<HTMLElement>(null);
  async function read() {
    if (!history) return {items:pending,nextCursor:null};
    const items:Approval[]=[];let cursor:string|null=null;
    for(let i=0;i<pages.current;i++){
      const result:Page=await api(`${base}?history=${history}${cursor?`&cursor=${cursor}`:''}`);items.push(...result.items);cursor=result.nextCursor;if(!cursor)break;
    }
    return {items,nextCursor:cursor};
  }
  useEffect(()=>{
    let alive=true,inFlight=false;epoch.current++;
    setSelected(previous => previous?.id === selectedId ? previous : null);
    const refresh=async()=>{
      if(inFlight||working.current)return;inFlight=true;const generation=epoch.current;
      try{const [next,detail]=await Promise.all([read(),selectedId?api<Approval>(`${base}/${selectedId}`):Promise.resolve(null)]);if(alive&&generation===epoch.current){setPage(next);setSelected(detail);setError('');setLoading(false);}}
      catch(e){if(alive&&generation===epoch.current){setError(errorText(e));setLoading(false);}}finally{inFlight=false;}
    };
    void refresh();const timer=setInterval(()=>void refresh(),5000);

    return()=>{alive=false;clearInterval(timer);};
  },[history,selectedId,revision,pending]);
  useEffect(() => {
    if (selectedId && selected?.id === selectedId) {
      const card = section.current?.querySelector<HTMLElement>('.approval-card');
      card?.focus();
      card?.scrollIntoView({block:'start'});
    }
  }, [selectedId,selected?.id]);
  async function decide(id:string,action:'approve'|'reject',reason:string) {
    working.current=true;epoch.current++;setBusy(true);setError('');
    try{
      const updated=await api<Approval>(`${base}/${id}/actions`,'POST',{action,reason});setSelected(updated);window.location.hash='approval='+id;setPage(await read());
    }catch(e){setError(errorText(e));throw e;}finally{working.current=false;setBusy(false);}
  }
  async function more(){working.current=true;epoch.current++;setBusy(true);pages.current++;try{setPage(await read());}catch(e){pages.current--;setError(errorText(e));}finally{working.current=false;setBusy(false);}}
  return <section ref={section} className="governance-card" id="approval-inbox" aria-label="Action approvals">
    <h2>Action approvals</h2><p>Review specific actions requested by your agents. Approval applies once to the exact parameters below. Your agent keeps its own tools and permissions.</p>
    <p className="small-note">Waiting tasks release execution capacity. Decided requests resume through the room queue. This does not approve unrelated actions or replace an agent’s terminal permissions.</p>
    <label className="check"><input type="checkbox" checked={history} onChange={e=>{pages.current=1;setHistory(e.target.checked);}}/> Include decided requests</label>
    {error&&<p role="alert" className="notice error-notice">{error}</p>}{loading&&<p>Loading approvals…</p>}
    {!loading&&!page.items.length&&<p>{history?'No approval requests yet.':'No pending approval requests.'}</p>}
    {selected&&<ApprovalCard key={selected.id} approval={selected} busy={busy} decide={decide} openRoom={openRoom}/>}
    {page.items.filter(row=>row.id!==selected?.id).map(row=><ApprovalCard key={row.id} approval={row} busy={busy} decide={decide} openRoom={openRoom}/>)}
    {page.nextCursor&&<button disabled={busy} onClick={()=>void more()}>Load more requests</button>}
  </section>;
}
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
