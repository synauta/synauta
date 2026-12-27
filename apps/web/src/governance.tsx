// SPDX-License-Identifier: AGPL-3.0-only
import { DecisionFrame } from './decision-card.js';
import { CardOptions, CardPart, LongText } from './owner-card.js';
import { useDecisionRevision, submitDecision } from './decision-state.js';
import { useEffect, useState } from 'react';
import { navigate } from './work-navigation.js';
import type { DecisionRecordView, GovernanceState, GovernanceDecisionPage, GovernanceDecision, GoalProgressEntry, Room, RoomParticipant, CouncilSession } from '@synauta/contracts';
import { api, errorText, ApiError } from './api.js';
import { DecisionRecordPanel } from './decision-record.js';
import { DigestPanel } from './digests.js';
import { CouncilOperations } from './council-operations.js';
type Overview=GovernanceState;
type Decision=GovernanceDecision;

export function GovernancePanel({rooms,close,openRoom,digestId=null,initialTab='goals'}:{rooms:Room[];close:()=>void;openRoom:(id:string)=>void;digestId?:string|null;initialTab?:'goals'|'council'|'digest'|'rules'}) {
  const [overview,setOverview]=useState<Overview|null>(null);
  const [progress,setProgress]=useState<GoalProgressEntry[]>([]);
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
  const [roomId,setRoomId]=useState(''),[participants,setParticipants]=useState<RoomParticipant[]>([]),[mapping,setMapping]=useState<Record<string,string>>({});
  async function refresh() {
    const [state,latest]=await Promise.all([api<Overview>('/v1/governance'),api<GoalProgressEntry[]>('/v1/governance/progress')]);
    setOverview(state);setProgress(latest);
  }
  const decisionRevision = useDecisionRevision();
  useEffect(()=>{void refresh().catch(e=>setError(errorText(e)));},[decisionRevision]);
  useEffect(()=>{
    let current=true;setParticipants([]);setMapping({});
    if(roomId)void api<RoomParticipant[]>(`/v1/rooms/${roomId}/participants`).then(rows=>{if(current)setParticipants(rows.filter(row=>!row.retired));}).catch(e=>{if(current)setError(errorText(e));});
    return()=>{current=false;};
  },[roomId]);
  async function act(fn:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await fn();await refresh();}catch(e){setError(errorText(e));}finally{setBusy(false);}}
  const revision=overview?.revision;
  const [tab,setTab]=useState<'goals'|'council'|'digest'|'rules'>(initialTab);
  return <section className="governance-page" aria-label="Goals and governance">
    <header className="governance-header"><div><div className="eyebrow">YOUR WORKSPACE</div><h1>Goals &amp; Council</h1></div><button onClick={close}>Back to rooms</button></header>
    <p>Shared goals, Councils with your agents, and the daily digest. <button onClick={() => navigate('#inbox')}>Open Inbox</button></p>
    <div className="task-tabs governance-tabs" role="tablist" aria-label="Goals and governance">
      {([["goals","Goals"],["council","Council"],["digest","Daily digest"],["rules","Rules"]] as const).map(([id,label])=><button key={id} role="tab" aria-selected={tab===id} onClick={()=>setTab(id)}>{label}</button>)}
    </div>
    {error&&<p role="alert" className="notice error-notice">{error}</p>}{notice&&<p role="status" className="notice">{notice}</p>}
    {tab==="goals"&&(!overview?<p>Loading governance…</p>:!revision?<p className="governance-card">No goals yet. Set them under <strong>Rules</strong>.</p>:<>
      {revision&&<><section className="governance-card"><h2>Goals</h2><div className="governance-goals">{revision.snapshot.goals.map(goal=><GoalCard key={goal.id} goal={goal} progress={progress.find(row=>row.goal===goal.id)} busy={busy} save={(status,note)=>act(async()=>{await api('/v1/governance/progress','POST',{goal:goal.id,status,note});})}/>)}</div></section></>}
    </>)}
    {tab==="rules"&&(!overview?<p>Loading governance…</p>:<>
      <RulesCard overview={overview} saved={async()=>{await refresh();setNotice('Rules saved. New Councils use this version.');}}/>
    </>)}
    {tab==="council"&&(!overview?<p>Loading governance…</p>:!revision?<p className="governance-card">Set up rules under <strong>Rules</strong> before starting a Council.</p>:<>
      <section className="governance-card"><h2>Start a Council</h2><p>A Council is a planning and review task in an existing room. Selected agents discuss the agenda. Decisions do not authorize external execution.</p>
        <label>Room<select value={roomId} onChange={event=>setRoomId(event.target.value)}><option value="">Select a room</option>{rooms.filter(room=>room.status==='active'&&!room.paused).map(room=><option key={room.id} value={room.id}>{room.title}</option>)}</select></label>
        <div className="governance-form">{revision.snapshot.roles.agents.map(role=><label key={role.id}>{role.id} · {role.roles.join(', ')}<select value={mapping[role.id]??''} onChange={event=>setMapping({...mapping,[role.id]:event.target.value})}><option value="">Not selected</option>{participants.filter(p=>p.enabled).map(p=><option key={p.id} value={p.id}>{p.displayName}{p.available?'':' (offline)'}</option>)}</select></label>)}</div>
        <p className="small-note">Choose at least two distinct agents, including a proposer and a reviewer. Connectors need governance support. Offline agents use the existing 24-hour wait. Maximum {revision.snapshot.charter.council.max_session_minutes} minutes of execution; unreported agent costs remain unknown.</p>
        <button className="primary" disabled={busy||!roomId||Object.values(mapping).filter(Boolean).length<2} onClick={()=>void act(async()=>{const started=await api<CouncilSession>('/v1/council/sessions','POST',{roomId,agents:Object.entries(mapping).filter(([,id])=>id).map(([role,participantId])=>({role,participantId}))},crypto.randomUUID());setNotice('Council task queued. Open its room to follow the discussion.');openRoom(started.roomId);})}>Start Council task</button>
        <CouncilOperations revision={revision} roomId={roomId} mapping={mapping} openRoom={openRoom}/>
      </section>
    </>)}
    {tab==="digest"&&<DigestPanel selectedId={digestId}/>}
  </section>;
}
export function DecisionCard({decision,busy,decide:save,openRoom}:{decision:Decision;busy:boolean;decide:(action:'approve'|'reject'|'ask'|'resolve',reason:string)=>Promise<void>;openRoom:(id:string)=>void}) {
  const decide = (action: 'approve' | 'reject' | 'ask' | 'resolve', reason: string) =>
    submitDecision(decision.id, () => save(action, reason), decision.id).catch(() => {/* The surrounding list shows the error; the card stays. */});
  const [reason,setReason]=useState('');
  return <article className="governance-decision" id={'decision-'+decision.id} tabIndex={-1}><div className="governance-header"><strong>{decision.level} · {decision.status}</strong><button onClick={()=>openRoom(decision.roomId)}>Open room</button></div><h3>{decision.statement}</h3><CardPart heading="Why"><LongText text={decision.rationale}/></CardPart>{decision.dissent.length>0&&<div><strong>Dissent</strong>{decision.dissent.map((text,i)=><p key={i}>{text}</p>)}</div>}<p className="small-note">Goal: {decision.goal} · Rule: {decision.rule} · {new Date(decision.createdAt).toLocaleString()}</p><p className="small-note">Category: {decision.classificationInput.category} · Estimated cost: {decision.classificationInput.estimatedCostUsd===null?'Unknown':`$${decision.classificationInput.estimatedCostUsd}`} · Changes governance: {decision.classificationInput.changesGovernance?'Yes':'No'}</p>{decision.malformed&&<p role="status">This proposal has an unknown category or goal. Ask the agent for a corrected decision before approval.</p>}<details><summary>Traceability</summary><p className="small-note">Revision: {decision.revisionId}<br/>Session: {decision.sessionId}<br/>Run: {decision.runId??'None'}</p></details>
    {decision.question&&<div><strong>Owner question{decision.question.resolvedAt?' · Resolved':''}</strong><p>{decision.question.text}</p>{decision.question.resolution&&<p>Resolution: {decision.question.resolution}</p>}<p>{decision.answers.length} linked responses. Review their decision IDs and rationale in this Inbox.</p>{decision.answers.map(id=><p className="small-note" key={id}>Response: {id}</p>)}{!decision.question.resolvedAt&&<><label>Resolution note<textarea value={reason} maxLength={2000} onChange={event=>setReason(event.target.value)}/></label>{!reason.trim()&&<small>Write a resolution first.</small>}<button disabled={busy||!reason.trim()} onClick={()=>void decide('resolve',reason)}>Resolve question</button></>}</div>}
    {decision.classificationInput.answersAsk&&<p className="small-note">Answers owner question: {decision.classificationInput.answersAsk}</p>}
    <DecisionRecordPanel decision={decision}/>
    <DecisionFrame kind="council" roomId={decision.roomId} id={decision.id} pending={decision.status==='pending'} step="Approve, reject or ask for more information" busy={busy}>
    {decision.status==='pending'&&<><label>Reason or question<textarea value={reason} maxLength={2000} onChange={event=>setReason(event.target.value)}/></label><CardOptions busy={busy} options={[
      {key:'approve',label:'Approve decision',leadsTo:'The decision is recorded as approved. This does not run anything.',tone:'primary',...decision.malformed?{missing:'Ask for a corrected decision first'}:{},choose:()=>void decide('approve',reason)},
      {key:'reject',label:'Reject',leadsTo:'The decision is recorded as rejected.',choose:()=>void decide('reject',reason)},
      {key:'ask',label:'Ask for more',leadsTo:'Your question goes to the Council, and the decision stays open for its answer.',...reason.trim()?{}:{missing:'Write a question first'},choose:()=>void decide('ask',reason)}]}/></>}
    </DecisionFrame>
  </article>;
}

/** One Council decision outside the Inbox, with the same card and the same actions. */
export function CouncilDecision({decision,openRoom}:{decision:Decision;openRoom:(id:string)=>void}) {
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  return <>{error&&<p role="alert" className="error">{error}</p>}<DecisionCard decision={decision} busy={busy} openRoom={openRoom} decide={async(action,reason)=>{
    setBusy(true);setError('');
    try{await api(`/v1/governance/decisions/${decision.id}/${action==='resolve'?'resolve-question':'actions'}`,'POST',action==='resolve'?{reason}:{action,reason});}
    catch(e){setError(errorText(e));throw e;}finally{setBusy(false);}
  }}/></>;
}

function GoalCard({goal,progress,busy,save}:{goal:NonNullable<GovernanceState['revision']>['snapshot']['goals'][number];progress:GoalProgressEntry|undefined;busy:boolean;save:(status:GoalProgressEntry['status'],note:string)=>Promise<void>}) {
  const [status,setStatus]=useState<GoalProgressEntry['status']>('on_track'),[note,setNote]=useState('');
  return <article><h3>{goal.title}</h3><p>{goal.outcome}</p><p className="small-note">Success measure: {goal.measure}</p><p className="small-note">{goal.priority} priority · {goal.owner}{goal.due?` · Due ${goal.due}`:''}</p><code>{goal.id}</code>
    {progress?<><p><strong>{progress.status.replaceAll('_',' ')}</strong> · {new Date(progress.recordedAt).toLocaleString()}</p><p className="preserve-lines">{progress.note}</p><p className="small-note">{progress.decisionId?`Council observation · Decision ${progress.decisionId}`:'Owner observation'}. Progress does not change the goal definition.</p></>:<p>No progress recorded yet.</p>}
    <details><summary>Record progress</summary><form onSubmit={event=>{event.preventDefault();void save(status,note);}}><label>Status<select value={status} onChange={event=>setStatus(event.target.value as GoalProgressEntry['status'])}><option value="on_track">On track</option><option value="at_risk">At risk</option><option value="blocked">Blocked</option><option value="done">Done</option></select></label><label>Progress note<textarea required maxLength={4000} value={note} onChange={event=>setNote(event.target.value)}/></label><button disabled={busy||!note.trim()}>Save progress</button></form></details>
  </article>;
}

type Issue={path:string;message:string};
function RulesCard({overview,saved}:{overview:Overview;saved:()=>Promise<void>}) {
  const revision=overview.revision;
  const [editing,setEditing]=useState(false),[text,setText]=useState(''),[issues,setIssues]=useState<Issue[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  function open(){setText(revision?.document??overview.template);setIssues([]);setError('');setEditing(true);}
  async function save(){setBusy(true);setIssues([]);setError('');try{
    await api('/v1/governance','PUT',{document:text,expectedRevisionId:revision?.id??null});setEditing(false);await saved();
  }catch(e){
    const body=e instanceof ApiError&&e.body&&typeof e.body==='object'&&'issues' in e.body?(e.body as {issues:Issue[]}).issues:null;
    if(body)setIssues(body);else setError(e instanceof ApiError&&e.code==='governance_changed'?'The rules were changed elsewhere. Close the editor and open it again to see the latest version.':errorText(e));
  }finally{setBusy(false);}}
  return <section className="governance-card"><h2>Rules</h2>
    {revision?<><p>{revision.snapshot.charter.mission}</p><p className="small-note">Version {revision.number} · saved {new Date(revision.activatedAt).toLocaleString()} · {revision.snapshot.goals.length} goals · {revision.snapshot.policies.rules.length} decision rules</p></>
      :<p>No rules yet. Rooms and agents work normally without them. Add rules to set goals, decision levels and Council roles.</p>}
    {!editing?<button className={revision?undefined:'primary'} onClick={open}>{revision?'Edit rules':'Set up rules'}</button>:<>
      <p className="small-note">Only you can change these rules. Each save becomes a new version; Councils keep the version they started with, and stricter rules stop Councils started under looser ones.</p>
      <label>Rules<textarea className="governance-rules" spellCheck={false} rows={28} value={text} onChange={event=>setText(event.target.value)}/></label>
      {issues.length>0&&<div role="alert"><strong>Not saved. Fix these first:</strong><ul>{issues.map((issue,i)=><li key={i}>{issue.path?<code>{issue.path}</code>:null} {issue.message}</li>)}</ul></div>}
      {error&&<p role="alert">{error}</p>}
      <div className="governance-actions"><button className="primary" disabled={busy||!text.trim()} onClick={()=>void save()}>Save rules</button><button disabled={busy} onClick={()=>setEditing(false)}>Cancel</button></div>
    </>}
  </section>;
}

/** Planning decisions waiting for the owner: approve, reject or ask. */
export function DecisionInbox({pending, selectedId, openRoom}:{pending:Decision[];selectedId:string|null;openRoom:(id:string)=>void}) {
  const [decisions,setDecisions]=useState<Decision[]>([]),[cursor,setCursor]=useState<string|null>(null);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [selected, setSelected] = useState<Decision|null>(null);
  async function refresh(){const page=await api<GovernanceDecisionPage>('/v1/governance/decisions');setDecisions(page.items);setCursor(page.nextCursor);}
  const decisionRevision = useDecisionRevision();
  useEffect(()=>{void refresh().catch(e=>setError(errorText(e)));},[decisionRevision]);
  useEffect(() => {
    let alive = true;
    setSelected(previous => previous?.id === selectedId ? previous : null);
    if (selectedId) void api<DecisionRecordView>('/v1/governance/decisions/'+selectedId)
      .then(record => { if (alive) setSelected(record.decision); }, e => { if (alive) setError(errorText(e)); });
    return () => { alive = false; };
  }, [selectedId, decisionRevision, pending]);
  useEffect(() => {
    if (selected) document.getElementById('decision-'+selected.id)?.focus();
  }, [selected?.id]);
  // The history can outlive a wait. Only the live queue contributes actionable rows.
  const rows = new Map([...pending, ...decisions.filter(d => d.status !== 'pending')].map(d => [d.id, d]));
  if (selected) rows.delete(selected.id);
  async function save(fn:()=>Promise<void>){setBusy(true);setError('');try{await fn();await refresh();}catch(e){setError(errorText(e));throw e;}finally{setBusy(false);}}
  const act=(fn:()=>Promise<void>)=>save(fn).catch(()=>{});
  return <section className="governance-card"><div className="governance-header"><h2>Decisions</h2><button disabled={busy} onClick={()=>void act(refresh)}>Refresh</button></div><p className="small-note">Approve a planning decision from a Council, reject it, or ask for more information. This does not run anything.</p>
    {error&&<p role="alert" className="notice error-notice">{error}</p>}
    {!rows.size&&!selected&&<p className="small-note">No decisions yet. A Council agent can propose one during its room task.</p>}
    {[...selected ? [selected] : [], ...rows.values()].map(decision=><DecisionCard key={decision.id} decision={decision} busy={busy} openRoom={openRoom} decide={(action,reason)=>save(async()=>{if(action==='resolve')await api(`/v1/governance/decisions/${decision.id}/resolve-question`,'POST',{reason});else await api(`/v1/governance/decisions/${decision.id}/actions`,'POST',{action,reason});})}/>)}
    {cursor&&<button disabled={busy} onClick={()=>{setBusy(true);void api<GovernanceDecisionPage>(`/v1/governance/decisions?cursor=${cursor}`).then(page=>{setDecisions(previous=>[...previous,...page.items]);setCursor(page.nextCursor);}).catch(e=>setError(errorText(e))).finally(()=>setBusy(false));}}>Load older decisions</button>}
  </section>;
}
