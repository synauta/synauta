// SPDX-License-Identifier: AGPL-3.0-only
import {useEffect,useState} from 'react';

import type {WorkItem,CapacityPolicy,ExecutionHold,OwnedRepositoryBinding,Room,RunnerInfo} from '@synauta/contracts';
import {DecisionCardView} from './decision-card.js';
import {useDecision} from './decision-state.js';
import {answerText, ReadyAnswers} from './ready-answers.js';
import {CopyCommand} from './connector-install.js';
import {api,errorText} from './api.js';
type Hold=typeof ExecutionHold._output;
type Binding=typeof OwnedRepositoryBinding._output;
export function HoldSummary({hold,openRun}:{hold:Hold;openRun?:(id:string)=>void}) {
  return <div className="execution-hold"><strong>{hold.repositoryName??'Execution capacity'} · {hold.uncertain?'Outcome uncertain':'In use'}</strong><p>{hold.roomTitle} · Since {new Date(hold.since).toLocaleString()}</p><p className="mono">Run {hold.runId}</p>{openRun&&<button onClick={()=>openRun(hold.runId)}>Run details</button>}</div>;
}
type Blocker = NonNullable<WorkItem['executionHold']>;
export function holdMessage(hold: Blocker) {
  const {language, resource, runId, computer} = hold;
  if (answerText(language).lang === 'zh') {
    const name = {room: '房间', agent: '代理', connector: '连接', repository: '仓库'}[resource];
    return {title: `${name}仍被占用 · ${computer}`, reason: `${computer} 上的运行 ${runId} 结果未知，仍占用${name}。`};
  }
  return {title: `Execution hold · ${computer}`, reason: `Run ${runId} on ${computer} ended with an unknown outcome and still holds the ${resource}.`};
}

/** The same explicit confirmation in Run details and on a blocking hold's card. */
export function ResolveHold({hold, changed}: {hold: Blocker | Pick<Hold,'id'|'runId'>; changed?: () => Promise<void>}) {
  const [confirmed,setConfirmed] = useState(false), [error,setError] = useState('');
  const key = 'hold/' + hold.id, {busy,run,note,setNote} = useDecision(key);
  const language = 'language' in hold ? hold.language : 'en', zh = answerText(language).lang === 'zh';
  const message = 'language' in hold ? holdMessage(hold).reason : '';
  const question = !message ? 'Release this hold?' : zh ? '解除占用，让排队的工作继续吗？' : 'Release the hold so queued work can continue?';
  const label = zh ? '确认解除' : 'Confirm release';
  const text = zh ? '已在代理的电脑上确认工作停止，并核对了相关改动。' : 'I verified the work stopped and reviewed its changes.';
  const send = async (resolution: string) => {
    if (!confirmed) return;
    if (await run(() => api(`/v1/runs/${hold.runId}/resolve-hold`, 'POST', {holdId:hold.id, confirmedStopped:confirmed, resolution}), setError, hold.id)) await changed?.();
  };
  return <div lang={language}>
    <DecisionCardView card={{question, options:[], recommendation:null, byDefault:null}} busy={busy} note={note} choose={()=>{}}
      body={<>
        {message && <p className="pre">{message}</p>}
        <p>{zh ? '请先检查代理的电脑。解除占用不会停止外部进程，也不会撤销改动。' : 'Check the agent computer first. Releasing the hold does not stop an external process or undo its work.'}</p>
        <label className="concurrency-confirm"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/>
          {zh ? '我已确认外部工作已停止，并核对了相关改动。' : 'I confirm the external work has stopped and its changes are reconciled.'}</label>
      </>}
      answers={<ReadyAnswers answers={[{number:1, label, text, recommended:false}]} draftKey={key} language={language} note={note} setNote={setNote}
        busy={busy || !confirmed} grantsNote={false} send={resolution=>void send(resolution)} maxLength={1000}/>}/>
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}
export function RunHolds({runId,changed}:{runId:string;changed:()=>Promise<void>}) {
  const [holds,setHolds]=useState<Hold[]>([]),[error,setError]=useState(''),[selected,setSelected]=useState<string|null>(null);
  useEffect(()=>{
    let live=true,pending=false;
    const load=async()=>{if(pending)return;pending=true;try{const next=await api<Hold[]>(`/v1/runs/${runId}/holds`);if(live)setHolds(next);}catch(e){if(live)setError(errorText(e));}finally{pending=false;}};
    void load();const timer=setInterval(()=>{if(document.visibilityState==='visible')void load();},5000);return()=>{live=false;clearInterval(timer);};
  },[runId]);
  return <section aria-label="Execution resources">{holds.map(hold=><div key={hold.id}>
    <HoldSummary hold={hold}/>
    {hold.uncertain && (selected !== hold.id
      ? <button onClick={()=>setSelected(hold.id)}>{hold.repositoryBindingId?'Resolve repository hold':'Resolve execution hold'}</button>
      : <><ResolveHold hold={hold} changed={async()=>{setHolds(old=>old.filter(h=>h.id!==hold.id));setSelected(null);await changed();}}/>
        <button type="button" onClick={()=>setSelected(null)}>Cancel</button></>)}
  </div>)}{error&&<p className="error" role="alert">{error}</p>}</section>;
}
export function CapacitySettings({connection,save}:{connection:RunnerInfo;save:(policy:typeof CapacityPolicy._output)=>Promise<void>}) {
  const cap=connection.capacity;
  const [editing,setEditing]=useState(false),[policy,setPolicy]=useState(cap?.policy),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  if(!cap)return null;
  return <section aria-label="Concurrency limits"><h4>Concurrent work</h4><p>Connection: {cap.active} occupied / {cap.connector} effective slots (configured {cap.policy.connector}). Uncertain runs keep their slots until reconciled.</p><ul>{cap.agents.map(a=><li key={a.id}><strong>{a.name}</strong>: {a.active} occupied / {a.effective} effective (configured {a.configured}). {a.reason}</li>)}</ul>{!editing?<button onClick={()=>{setPolicy({connector:cap.policy.connector,agents:cap.agents.map(a=>({id:a.id,maximum:a.configured}))});setEditing(true);}}>Edit concurrency limits</button>:policy&&<form className="settings-form" onSubmit={e=>{e.preventDefault();setBusy(true);void save(policy).then(()=>setEditing(false)).catch(e=>setError(errorText(e))).finally(()=>setBusy(false));}}><label>Connection maximum<input type="number" min={1} max={32} required value={policy.connector} onChange={e=>setPolicy({...policy,connector:Number(e.target.value)})}/></label>{policy.agents.map(agent=><label key={agent.id}>{cap.agents.find(a=>a.id===agent.id)?.name} maximum<input type="number" min={1} max={5} required value={agent.maximum} onChange={e=>setPolicy({...policy,agents:policy.agents.map(a=>a.id===agent.id?{...a,maximum:Number(e.target.value)}:a)})}/></label>)}<p className="small-note">Lowering a limit does not cancel current work. Local configuration and verified integration capability may set a lower effective limit.</p><button disabled={busy}>Save limits</button><button type="button" onClick={()=>setEditing(false)}>Cancel</button></form>}{error&&<p className="error" role="alert">{error}</p>}</section>;
}
export function RepositorySettings({room,changed}:{room?:Room;changed:()=>Promise<void>}) {
  const [bindings,setBindings]=useState<Binding[]>([]),[selected,setSelected]=useState(room?.repositoryBindingId??''),[name,setName]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  useEffect(()=>{let live=true;void api<Binding[]>('/v1/repository-bindings').then(v=>{if(live)setBindings(v);}).catch(e=>{if(live)setError(errorText(e));});return()=>{live=false;};},[]);
  const action=async(fn:()=>Promise<void>)=>{setBusy(true);setError('');try{await fn();await changed();}catch(e){setError(errorText(e));}finally{setBusy(false);}};
  return <section className="settings-form" id={room ? 'room-repository' : undefined}><h3>Repository bindings</h3><p>Use the same binding for the same checkout across rooms, agents and connections. Only one run can use that binding at a time, unless each agent works in its own copy. Local paths stay on the agent computer.</p>{room&&<form onSubmit={e=>{e.preventDefault();void action(async()=>{await api(`/v1/rooms/${room.id}`,'PATCH',{repositoryBindingId:selected||null});});}}><label>Room repository<select value={selected} onChange={e=>setSelected(e.target.value)}><option value="">Unbound — no repository protection</option>{bindings.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label><p className="small-note">Changes are blocked while this room has queued, running or unresolved work. An unbound room can discuss work, but its agent tools are not restricted by Synauta.</p><button disabled={busy}>Save repository binding</button></form>}<ul>{bindings.map(b=><li key={b.id}><strong>{b.name}</strong><CopyCommand command={b.id} label="Copy binding ID"/><label className="check"><input type="checkbox" checked={b.separateCopies} disabled={busy} onChange={e=>{const separateCopies=e.target.checked;void action(async()=>{await api(`/v1/repository-bindings/${b.id}`,'PATCH',{separateCopies});setBindings(await api<Binding[]>('/v1/repository-bindings'));});}}/> Each agent works in its own copy, so several can use it at once</label></li>)}</ul><form onSubmit={e=>{e.preventDefault();void action(async()=>{await api('/v1/repository-bindings','POST',{name});setBindings(await api<Binding[]>('/v1/repository-bindings'));setName('');});}}><label>New binding name<input required maxLength={100} value={name} onChange={e=>setName(e.target.value)} placeholder="Project checkout"/></label><button disabled={busy}>Create repository binding</button></form><p className="small-note">Copy its ID into the connector's private repository mapping, then restart the connector. <a href="https://github.com/synauta/synauta/blob/main/docs/runners.md#repository-bindings-and-concurrency" target="_blank" className="button" rel="noreferrer">Configuration guide</a></p>{error&&<p className="error" role="alert">{error}</p>}</section>;
}
