// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react';
import type { CouncilBudgetView, GovernanceState, Schedule } from '@synauta/contracts';
import { api, errorText } from './api.js';

type Revision=NonNullable<GovernanceState['revision']>;
export function CouncilOperations({revision,roomId,mapping,openRoom}:{revision:Revision;roomId:string;mapping:Record<string,string>;openRoom:(id:string)=>void}) {
  const [budget,setBudget]=useState<CouncilBudgetView|null>(null),[schedule,setSchedule]=useState<Schedule|null>(null);
  const [confirmed,setConfirmed]=useState(false),[unavailable,setUnavailable]=useState<'wait'|'skip'>('wait');
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const signature=JSON.stringify(mapping),charter=revision.snapshot.charter;
  const [minute,hour]=charter.council.schedule.split(' '),time=`${hour!.padStart(2,'0')}:${minute!.padStart(2,'0')}`;
  useEffect(()=>{setConfirmed(false);},[roomId,signature,revision.id,unavailable]);
  async function refresh(){const [b,s]=await Promise.all([api<CouncilBudgetView>('/v1/council/budget'),api<Schedule|null>('/v1/council/schedule')]);setBudget(b);setSchedule(s);}
  useEffect(()=>{let active=true;const update=()=>void refresh().catch(e=>{if(active)setError(errorText(e));});update();const timer=setInterval(()=>{if(document.visibilityState==='visible')update();},15000);return()=>{active=false;clearInterval(timer);};},[revision.id]);
  async function act(fn:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await fn();await refresh();}catch(e){setError(errorText(e));}finally{setBusy(false);}}
  return <div aria-label="Council schedule and budget">
    <h3>Daily Council</h3><p>Daily at <strong>{time} · {charter.council.timezone}</strong>, from your rules. Enable it explicitly using the room and agents selected above.</p>
    {schedule&&<div className="notice"><strong>{schedule.status}</strong>{schedule.reason&&<> · {schedule.reason.replaceAll('_',' ')}</>}<p>{schedule.nextDueAt?`Next: ${new Date(schedule.nextDueAt).toLocaleString()}`:'No automatic run pending'}</p><div className="governance-actions"><button onClick={()=>openRoom(schedule.roomId)}>Open Council room</button><button onClick={() => {location.hash='room='+schedule.roomId+'&schedule='+schedule.id;}}>Open schedule history</button><button disabled={busy} onClick={()=>void act(async()=>{await api(`/v1/rooms/${schedule.roomId}/schedules/${schedule.id}/actions`,'POST',{action:schedule.status==='active'?'pause':'resume'},crypto.randomUUID());})}>{schedule.status==='active'?'Pause daily Council':'Resume daily Council'}</button><button disabled={busy} onClick={()=>void act(async()=>{await api(`/v1/rooms/${schedule.roomId}/schedules/${schedule.id}/actions`,'POST',{action:'archive'},crypto.randomUUID());setNotice('Council schedule archived. Running tasks are unchanged.');})}>Archive schedule</button></div></div>}
    <label>When agents are unavailable<select value={unavailable} onChange={e=>setUnavailable(e.target.value as 'wait'|'skip')}><option value="wait">Wait up to 24 hours</option><option value="skip">Skip this occurrence</option></select></label>
    <p className="small-note">One Council schedule per workspace. Each occurrence reads current verified governance. Changed time or timezone pauses the schedule for review. Clock changes use the existing schedule rules: skip a missing local time and run once at a repeated local time.</p>
    <label className="check"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I confirm the daily time, room and selected agents.</label>
    <button disabled={busy||!confirmed||!roomId||Object.values(mapping).filter(Boolean).length<2||Boolean(schedule&&schedule.roomId!==roomId)} onClick={()=>void act(async()=>{await api('/v1/council/schedule','PUT',{roomId,revisionId:revision.id,agents:Object.entries(mapping).filter(([,id])=>id).map(([role,participantId])=>({role,participantId})),unavailable},crypto.randomUUID());setConfirmed(false);setNotice('Daily Council enabled. Review the next run above.');})}>{schedule?'Update and enable daily Council':'Enable daily Council'}</button>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    <h3>Council budget</h3>{budget?<><p>{budget.amountsTruncated&&<span role="alert">Reported costs exceed the supported display range. Amounts below are lower bounds; new Council admission is blocked. </span>}<strong>{budget.month} · UTC</strong> · ${budget.limitUsd.toFixed(2)} monthly allocation limit</p><dl className="council-budget"><dt>Reported by agents</dt><dd>${budget.reportedUsd.toFixed(2)}</dd><dt>Allocated, including reservations</dt><dd>${budget.allocatedUsd.toFixed(2)}</dd><dt>Available for new Council sessions</dt><dd>${budget.remainingUsd.toFixed(2)}</dd><dt>Runs without reported cost</dt><dd>{budget.unknownRuns}</dd><dt>Active sessions</dt><dd>{budget.activeSessions} of {budget.sessions}</dd></dl></>:<p>Loading budget…</p>}
    <p className="small-note">Each new Council reserves up to ${charter.council.max_session_cost_usd.toFixed(2)}. Fully reported, closed sessions release unused allocation. Unknown costs retain the reservation. This is operational planning by session-creation month, not provider billing or a guaranteed spending cap. Subscription agents keep their own accounts and billing.</p>
  </div>;
}
