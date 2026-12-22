// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react';
import type { StepApproval } from '@synauta/contracts';
import { api, ApiError, errorText } from './api.js';

/** One agent step waiting for the owner. The buttons are the agent's own options. */
export function StepApprovalCard({item, showRoom = false, openRoom, done}: {item: StepApproval; showRoom?: boolean; openRoom?: (id: string) => void; done: () => void | Promise<void>}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function choose(optionId: string) {
    setBusy(true); setError('');
    try { await api(`/v1/step-approvals/${item.id}/decide`, 'POST', {optionId}); await done(); }
    catch (e) {
      // The run ended, the time ran out or the agent moved on: nothing left to answer.
      if (e instanceof ApiError && e.code === 'step_approval_closed') { window.alert('This request already ended, so the agent did not use your answer.'); await done(); }
      else setError(errorText(e));
    } finally { setBusy(false); }
  }
  return <section className="step-approval" aria-label={`Approval for ${item.agentName}`}>
    <strong>{item.agentName} asks for approval</strong>
    {showRoom && <p className="small-note">Room: {item.roomTitle}{openRoom && <> <button className="small-button" onClick={() => openRoom(item.roomId)}>Open room</button></>}</p>}
    <p className="step-approval-title">{item.title}</p>
    {item.detail && <details open={item.detail.length <= 400}><summary>Details</summary><pre className="step-approval-detail">{item.detail}</pre></details>}
    <div className="step-approval-actions">{item.options.map(option =>
      <button key={option.optionId} className={option.kind.startsWith('allow') ? 'primary' : ''} disabled={busy} onClick={() => void choose(option.optionId)}>{option.name}</button>)}</div>
    <p className="small-note">Only this step waits; other agents keep working. Unanswered by {new Date(item.expiresAt).toLocaleString()}, the step is declined.</p>
    {error && <p role="alert" className="error">{error}</p>}
  </section>;
}

/** Every pending agent step, across rooms, refreshed every few seconds. */
export function usePendingSteps(interval = 5000) {
  const [items, setItems] = useState<StepApproval[]>([]);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let alive = true;
    const read = () => void api<StepApproval[]>('/v1/step-approvals').then(value => { if (alive) setItems(value); }, () => {});
    read(); const timer = setInterval(read, interval);
    return () => { alive = false; clearInterval(timer); };
  }, [interval, version]);
  return [items, () => setVersion(v => v + 1)] as const;
}

export function StepApprovalList({openRoom}: {openRoom: (id: string) => void}) {
  const [items, reload] = usePendingSteps();
  return <section className="governance-card" aria-label="Agent steps waiting for approval">
    <h2>Agent steps</h2>
    <p>Steps your agents asked you to approve while they work. Your choice is passed to the agent; it keeps its own tools and permissions.</p>
    {items.length ? items.map(item => <StepApprovalCard key={item.id} item={item} showRoom openRoom={openRoom} done={reload}/>) : <p className="small-note">No agent steps are waiting.</p>}
  </section>;
}

/** A short notice wherever you are, so a waiting step is never missed. */
export function StepApprovalBanner({openRoom}: {openRoom: (id: string) => void}) {
  const [items] = usePendingSteps(10000);
  const first = items[0];
  if (!first) return null;
  return <div className="notice step-approval-banner" role="status">
    {items.length === 1 ? `${first.agentName} is waiting for your approval in ${first.roomTitle}.` : `${items.length} agent steps are waiting for your approval.`}
    {' '}<button className="small-button" onClick={() => openRoom(first.roomId)}>Review</button>
  </div>;
}
