// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import type { DecisionRecordView, DecisionExportView, GovernanceDecision } from '@synauta/contracts';
import { api, errorText } from './api.js';

export function DecisionRecordPanel({decision}:{decision:GovernanceDecision}) {
  const [record,setRecord]=useState<DecisionRecordView|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const base=`/v1/governance/decisions/${decision.id}`;
  async function action() {setBusy(true);setError('');try{setRecord(await api<DecisionRecordView>(base));}catch(e){setError(errorText(e));}finally{setBusy(false);}}
  async function download() {setBusy(true);setError('');try {
    const result=await api<DecisionExportView>(base+'/export','POST');
    const url=URL.createObjectURL(new Blob([result.markdown],{type:'text/markdown;charset=utf-8'})),link=document.createElement('a');
    link.href=url;link.download=result.filename;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    setRecord(await api<DecisionRecordView>(base));
  }catch(e){setError(errorText(e));}finally{setBusy(false);}}
  return <details onToggle={event=>{if(event.currentTarget.open&&!record&&!busy)void action();}}><summary>Peer reviews &amp; record</summary>
    {error&&<p role="alert">{error}</p>}
    {decision.classificationInput.reviewOf&&<p className="small-note">Peer review of decision <code>{decision.classificationInput.reviewOf}</code></p>}
    {record&&<>
      <h4>Linked peer reviews</h4>{record.reviews.length?record.reviews.map(review=><article key={review.id}><strong>{review.statement}</strong><p className="preserve-lines">{review.rationale}</p>{review.dissent.map((text,index)=><p key={index}>Dissent: {text}</p>)}<p className="small-note">Decision {review.id} · Run {review.runId}</p></article>):<p>No linked peer review yet. Selecting a reviewer for Council does not count as a review of this decision.</p>}
      <p className="small-note">Export freezes a final decision and its current evidence once. Later reviews remain available here; repeated downloads preserve the original bytes.</p>
      {decision.status==='pending'&&<small>Decide first to download the final record.</small>}
      <div className="governance-actions"><button disabled={busy||decision.status==='pending'} onClick={()=>void download()}>Download Markdown record</button><button disabled={busy} onClick={()=>void action()}>Refresh evidence</button></div>
      {record.export&&<p className="small-note">Exported {new Date(record.export.createdAt).toLocaleString()} · SHA-256 <code>{record.export.sha256}</code></p>}
    </>}
  </details>;
}
