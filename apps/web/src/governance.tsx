// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { GovernanceState, GovernanceDecisionPage, GovernanceDecision, GoalProgressEntry, Room, RoomParticipant, CouncilSession } from '@synauta/contracts';
import { api, errorText } from './api.js';
import { DecisionRecordPanel } from './decision-record.js';
import { DigestPanel } from './digests.js';
import { CouncilOperations } from './council-operations.js';
import { ApprovalInbox } from './approval-inbox.js';
type Overview=GovernanceState;
type Decision=GovernanceDecision;

export function GovernancePanel({rooms,close,openRoom,approvalId=null,digestId=null}:{rooms:Room[];close:()=>void;openRoom:(id:string)=>void;approvalId?:string|null;digestId?:string|null}) {
  const [overview,setOverview]=useState<Overview|null>(null),[decisions,setDecisions]=useState<Decision[]>([]),[cursor,setCursor]=useState<string|null>(null);
  const [progress,setProgress]=useState<GoalProgressEntry[]>([]);
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
  const [roomId,setRoomId]=useState(''),[participants,setParticipants]=useState<RoomParticipant[]>([]),[mapping,setMapping]=useState<Record<string,string>>({});
  async function refresh() {
    const [state,page,latest]=await Promise.all([api<Overview>('/v1/governance'),api<GovernanceDecisionPage>('/v1/governance/decisions'),api<GoalProgressEntry[]>('/v1/governance/progress')]);
    setOverview(state);setProgress(latest);setDecisions(page.items);setCursor(page.nextCursor);
  }
  useEffect(()=>{void refresh().catch(e=>setError(errorText(e)));},[]);
  useEffect(()=>{
    let current=true;setParticipants([]);setMapping({});
    if(roomId)void api<RoomParticipant[]>(`/v1/rooms/${roomId}/participants`).then(rows=>{if(current)setParticipants(rows);}).catch(e=>{if(current)setError(errorText(e));});
    return()=>{current=false;};
  },[roomId]);
  async function act(fn:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await fn();await refresh();}catch(e){setError(errorText(e));}finally{setBusy(false);}}
  async function configure(event:FormEvent<HTMLFormElement>){event.preventDefault();const form=new FormData(event.currentTarget);await act(async()=>{
    await api('/v1/governance/source','PUT',{provider:'github',repository:String(form.get('repository')),branch:String(form.get('branch')),directory:String(form.get('directory')),workspace:String(form.get('workspace')),installationId:String(form.get('installation')),approvedHumanIds:String(form.get('approvers')).split(',').map(v=>v.trim()).filter(Boolean)});
    setNotice('Source saved. Sync to verify the protected human merge and activate its governance.');
  });}
  const revision=overview?.revision;
  return <section className="governance-page" aria-label="Goals and governance">
    <header className="governance-header"><div><div className="eyebrow">YOUR WORKSPACE</div><h1>Goals &amp; governance</h1></div><button onClick={close}>Back to rooms</button></header>
    <p>Define shared goals, deliberate with your existing agents, and review decisions in one place.</p>
    <DigestPanel selectedId={digestId}/>
    <ApprovalInbox selectedId={approvalId} openRoom={openRoom}/>
    {error&&<p role="alert" className="notice error-notice">{error}</p>}{notice&&<p role="status" className="notice">{notice}</p>}
    {!overview?<p>Loading governance…</p>:<>
      <section className="governance-card"><h2>Governance source</h2>
        {revision?<><p><strong>{revision.snapshot.charter.workspace}</strong> · {revision.snapshot.charter.mission}</p><p className="small-note">Active revision <code>{revision.commit.slice(0,12)}</code> · verified human merge, PR #{revision.pullRequest} · {new Date(revision.activatedAt).toLocaleString()}</p></>:<p>No governance is active. Rooms and existing agents continue to work normally.</p>}
        {overview.lastError&&<p role="alert">Sync needs attention: {overview.lastError.replaceAll('_',' ')}. The previous active revision is preserved.</p>}
        {overview.source&&<button disabled={busy||!overview.configured} onClick={()=>void act(async()=>{await api('/v1/governance/sync','POST');})}>Sync governance</button>}
        {!overview.configured&&<p className="small-note">An operator must configure a GitHub App grant for this workspace before connecting its repository. No agent credentials are used.</p>}
        <details><summary>Connect or change repository</summary><form className="governance-form" key={overview.source?.repository??'new'} onSubmit={event=>void configure(event)}>
          <label>GitHub repository<input required name="repository" placeholder="organization/governance" defaultValue={overview.source?.repository}/></label>
          <label>Protected default branch<input required name="branch" defaultValue={overview.source?.branch??'main'}/></label>
          <label>Directory<input required name="directory" defaultValue={overview.source?.directory??'governance'}/></label>
          <label>Workspace ID in charter<input required name="workspace" defaultValue={overview.source?.workspace}/></label>
          <label>GitHub App installation ID<input required name="installation" inputMode="numeric" defaultValue={overview.source?.installationId}/></label>
          <label>Approved human GitHub user IDs, separated by commas<input required name="approvers" defaultValue={overview.source?.approvedHumanIds.join(', ')}/></label>
          <p className="small-note">These are numeric platform IDs, not usernames or email addresses. Source configuration does not activate a revision.</p>
          <button className="primary" disabled={busy}>Save source configuration</button>
        </form></details>
      </section>
      {revision&&<><section className="governance-card"><h2>Goals</h2><div className="governance-goals">{revision.snapshot.goals.map(goal=><GoalCard key={goal.id} goal={goal} progress={progress.find(row=>row.goal===goal.id)} busy={busy} save={(status,note)=>act(async()=>{await api('/v1/governance/progress','POST',{goal:goal.id,status,note});})}/>)}</div></section>
      <section className="governance-card"><h2>Start a Council</h2><p>A Council is a planning and review task in an existing room. Selected agents discuss the agenda. Decisions do not authorize external execution.</p>
        <label>Room<select value={roomId} onChange={event=>setRoomId(event.target.value)}><option value="">Select a room</option>{rooms.filter(room=>room.status==='active'&&!room.paused).map(room=><option key={room.id} value={room.id}>{room.title}</option>)}</select></label>
        <div className="governance-form">{revision.snapshot.roles.agents.map(role=><label key={role.id}>{role.id} · {role.roles.join(', ')}<select value={mapping[role.id]??''} onChange={event=>setMapping({...mapping,[role.id]:event.target.value})}><option value="">Not selected</option>{participants.filter(p=>p.enabled).map(p=><option key={p.id} value={p.id}>{p.displayName}{p.available?'':' (offline)'}</option>)}</select></label>)}</div>
        <p className="small-note">Choose at least two distinct agents, including a proposer and a reviewer. Connectors need governance support. Offline agents use the existing 24-hour wait. Maximum {revision.snapshot.charter.council.max_session_minutes} minutes of execution; unreported agent costs remain unknown.</p>
        <button className="primary" disabled={busy||!roomId||Object.values(mapping).filter(Boolean).length<2} onClick={()=>void act(async()=>{const started=await api<CouncilSession>('/v1/council/sessions','POST',{roomId,agents:Object.entries(mapping).filter(([,id])=>id).map(([role,participantId])=>({role,participantId}))},crypto.randomUUID());setNotice('Council task queued. Open its room to follow the discussion.');openRoom(started.roomId);})}>Start Council task</button>
        <CouncilOperations revision={revision} roomId={roomId} mapping={mapping} openRoom={openRoom}/>
      </section></>}
      <section className="governance-card"><div className="governance-header"><h2>Decision Inbox</h2><button disabled={busy} onClick={()=>void act(refresh)}>Refresh</button></div><p className="small-note">Approve a planning decision, reject it, or ask for more information. This queue does not approve agent terminal permissions or execute proposed actions.</p>
        {!decisions.length&&<p>No decisions yet. A Council agent can propose one during its room task.</p>}
        {decisions.map(decision=><DecisionCard key={decision.id} decision={decision} busy={busy} openRoom={openRoom} decide={(action,reason)=>act(async()=>{if(action==='resolve')await api(`/v1/governance/decisions/${decision.id}/resolve-question`,'POST',{reason});else await api(`/v1/governance/decisions/${decision.id}/actions`,'POST',{action,reason});})}/>)}
        {cursor&&<button disabled={busy} onClick={()=>{setBusy(true);void api<GovernanceDecisionPage>(`/v1/governance/decisions?cursor=${cursor}`).then(page=>{setDecisions(previous=>[...previous,...page.items]);setCursor(page.nextCursor);}).catch(e=>setError(errorText(e))).finally(()=>setBusy(false));}}>Load older decisions</button>}
      </section>
    </>}
  </section>;
}
function DecisionCard({decision,busy,decide,openRoom}:{decision:Decision;busy:boolean;decide:(action:'approve'|'reject'|'ask'|'resolve',reason:string)=>Promise<void>;openRoom:(id:string)=>void}) {
  const [reason,setReason]=useState('');
  return <article className="governance-decision"><div className="governance-header"><strong>{decision.level} · {decision.status}</strong><button onClick={()=>openRoom(decision.roomId)}>Open room</button></div><h3>{decision.statement}</h3><p className="preserve-lines">{decision.rationale}</p>{decision.dissent.length>0&&<div><strong>Dissent</strong>{decision.dissent.map((text,i)=><p key={i}>{text}</p>)}</div>}<p className="small-note">Goal: {decision.goal} · Rule: {decision.rule} · {new Date(decision.createdAt).toLocaleString()}</p><p className="small-note">Category: {decision.classificationInput.category} · Estimated cost: {decision.classificationInput.estimatedCostUsd===null?'Unknown':`$${decision.classificationInput.estimatedCostUsd}`} · Changes governance: {decision.classificationInput.changesGovernance?'Yes':'No'}</p>{decision.malformed&&<p role="status">This proposal has an unknown category or goal. Ask the agent for a corrected decision before approval.</p>}<details><summary>Traceability</summary><p className="small-note">Revision: {decision.revisionId}<br/>Session: {decision.sessionId}<br/>Run: {decision.runId??'None'}</p></details>
    {decision.question&&<div><strong>Owner question{decision.question.resolvedAt?' · Resolved':''}</strong><p>{decision.question.text}</p>{decision.question.resolution&&<p>Resolution: {decision.question.resolution}</p>}<p>{decision.answers.length} linked responses. Review their decision IDs and rationale in this Inbox.</p>{decision.answers.map(id=><p className="small-note" key={id}>Response: {id}</p>)}{!decision.question.resolvedAt&&<><label>Resolution note<textarea value={reason} maxLength={2000} onChange={event=>setReason(event.target.value)}/></label><button disabled={busy||!reason.trim()} onClick={()=>void decide('resolve',reason)}>Resolve question</button></>}</div>}
    {decision.classificationInput.answersAsk&&<p className="small-note">Answers owner question: {decision.classificationInput.answersAsk}</p>}
    <DecisionRecordPanel decision={decision}/>
    {decision.status==='pending'&&<><label>Reason or question<textarea value={reason} maxLength={2000} onChange={event=>setReason(event.target.value)}/></label><div className="governance-actions"><button className="primary" disabled={busy||decision.malformed} onClick={()=>void decide('approve',reason)}>Approve decision</button><button disabled={busy} onClick={()=>void decide('reject',reason)}>Reject</button><button disabled={busy||!reason.trim()} onClick={()=>void decide('ask',reason)}>Ask for more</button></div></>}
  </article>;
}

function GoalCard({goal,progress,busy,save}:{goal:NonNullable<GovernanceState['revision']>['snapshot']['goals'][number];progress:GoalProgressEntry|undefined;busy:boolean;save:(status:GoalProgressEntry['status'],note:string)=>Promise<void>}) {
  const [status,setStatus]=useState<GoalProgressEntry['status']>('on_track'),[note,setNote]=useState('');
  return <article><h3>{goal.title}</h3><p>{goal.outcome}</p><p className="small-note">Success measure: {goal.measure}</p><p className="small-note">{goal.priority} priority · {goal.owner}{goal.due?` · Due ${goal.due}`:''}</p><code>{goal.id}</code>
    {progress?<><p><strong>{progress.status.replaceAll('_',' ')}</strong> · {new Date(progress.recordedAt).toLocaleString()}</p><p className="preserve-lines">{progress.note}</p><p className="small-note">{progress.decisionId?`Council observation · Decision ${progress.decisionId}`:'Owner observation'}. Progress does not change the goal definition in Git.</p></>:<p>No progress recorded yet.</p>}
    <details><summary>Record progress</summary><form onSubmit={event=>{event.preventDefault();void save(status,note);}}><label>Status<select value={status} onChange={event=>setStatus(event.target.value as GoalProgressEntry['status'])}><option value="on_track">On track</option><option value="at_risk">At risk</option><option value="blocked">Blocked</option><option value="done">Done</option></select></label><label>Progress note<textarea required maxLength={4000} value={note} onChange={event=>setNote(event.target.value)}/></label><button disabled={busy||!note.trim()}>Save progress</button></form></details>
  </article>;
}
