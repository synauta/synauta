// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import type { DecisionRecordView, DecisionExportView, GovernanceDecision } from '@synauta/contracts';
import { api, errorText } from './api.js';

export function DecisionRecordPanel({decision}:{decision:GovernanceDecision}) {
  const [record,setRecord]=useState<DecisionRecordView|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const base=`/v1/governance/decisions/${decision.id}`;
  async function action(path='') {setBusy(true);setError('');try{setRecord(await api<DecisionRecordView>(base+path,path?'POST':'GET',path==='/publish'?{expectedDestination:record?.configuredDestination}:undefined));}catch(e){setError(errorText(e));}finally{setBusy(false);}}
  async function download() {setBusy(true);setError('');try {
    const result=await api<DecisionExportView>(base+'/export','POST');
    const url=URL.createObjectURL(new Blob([result.markdown],{type:'text/markdown;charset=utf-8'})),link=document.createElement('a');
    link.href=url;link.download=result.filename;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    setRecord(await api<DecisionRecordView>(base));
  }catch(e){setError(errorText(e));}finally{setBusy(false);}}
  const proposal=decision.classificationInput.proposal;
  return <details onToggle={event=>{if(event.currentTarget.open&&!record&&!busy)void action();}}><summary>Proposal, peer reviews &amp; record</summary>
    {error&&<p role="alert">{error}</p>}
    {decision.classificationInput.reviewOf&&<p className="small-note">Peer review of decision <code>{decision.classificationInput.reviewOf}</code></p>}
    {proposal&&<><p>Proposed file changes at <code>{proposal.baseCommit.slice(0,12)}</code></p><ul>{proposal.affectedFiles.map(file=><li key={file}><code>{file}</code></li>)}</ul>
      {proposal.pullRequest?<><p>PR reference: {proposal.pullRequest.repository} #{proposal.pullRequest.number}</p><button disabled={busy} onClick={()=>void action('/verify-proposal')}>Check PR reference</button><p className="small-note">Verification checks the referenced commits and files. It does not approve or activate governance.</p></>:<p className="small-note">No PR reference supplied. The agent can open a proposal using its own Git permissions.</p>}
    </>}
    {record&&<>
      {record.proposalCheck?.error&&<p role="status">PR check needs attention: {record.proposalCheck.error.replaceAll('_',' ')}</p>}
      {record.proposalCheck?.evidence&&<p>Verified at {new Date(record.proposalCheck.evidence.checkedAt).toLocaleString()}: <a href={record.proposalCheck.evidence.url} target="_blank" rel="noreferrer">PR #{record.proposalCheck.evidence.number}</a> · {record.proposalCheck.evidence.state}{record.proposalCheck.evidence.draft?' · draft':''}</p>}
      <h4>Linked peer reviews</h4>{record.reviews.length?record.reviews.map(review=><article key={review.id}><strong>{review.statement}</strong><p className="preserve-lines">{review.rationale}</p>{review.dissent.map((text,index)=><p key={index}>Dissent: {text}</p>)}<p className="small-note">Decision {review.id} · Run {review.runId}</p></article>):<p>No linked peer review yet. Selecting a reviewer for Council does not count as a review of this decision.</p>}
      <p className="small-note">Export freezes a final decision and its current evidence once. Later reviews remain available here; repeated downloads preserve the original bytes.</p>
      <div className="governance-actions"><button disabled={busy||decision.status==='pending'} onClick={()=>void download()}>Download Markdown record</button><button disabled={busy} onClick={()=>void action()}>Refresh evidence</button></div>
      {record.export&&<p className="small-note">Export: {record.export.status} · SHA-256 <code>{record.export.sha256}</code>{record.export.lastError?` · ${record.export.lastError.replaceAll('_',' ')}`:''}</p>}
      {record.writerConfigured?<><p className="small-note">Publish destination: <code>{record.configuredDestination}</code>. The record includes this decision and bounded review excerpts; repository readers can see it.</p><button disabled={busy||decision.status==='pending'||record.export?.status==='sent'} onClick={()=>void action('/publish')}>{record.export?.status==='failed'?'Retry Git record':'Publish record to this Git destination'}</button></>:<p className="small-note">Git projection is not configured. Markdown download works without Git write access.</p>}
      {record.export?.destination&&record.export.status==='sent'&&<p><a href={record.export.destination} target="_blank" rel="noreferrer">Open published record</a></p>}
    </>}
  </details>;
}
