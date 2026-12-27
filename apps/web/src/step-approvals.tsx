// SPDX-License-Identifier: AGPL-3.0-only
import { Code } from './work-code.js';
import { DecisionFrame } from './decision-card.js';
import { liveStep, PermissionStep } from './permission-card.js';
import { useDecisionRevision, submitDecision } from './decision-state.js';
import { useEffect, useState } from 'react';
import type { StepApproval } from '@synauta/contracts';
import { api, ApiError, errorText } from './api.js';

/** Why the server refused an answer that came too late. */
export function closedText(e: ApiError) {
  const said = (e.body as {message?: unknown} | null)?.message;
  return typeof said === 'string' && said ? said : 'This request already ended, so the agent did not use your answer.';
}

/** One agent step waiting for the owner. The buttons are the agent's own options. */
export function StepApprovalCard({item, showRoom = false, openRoom, done}: {item: StepApproval; showRoom?: boolean; openRoom?: (id: string) => void; done: () => void | Promise<void>}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [, refresh] = useState(0);
  useEffect(() => {
    const timer = window.setTimeout(() => refresh(v => v + 1), Math.max(0, Date.parse(item.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [item.expiresAt]);
  if (!liveStep(item)) return <p role="status">This request has ended. No further answer is possible.</p>;
  const program = item.programExpiresAt;
  async function choose(optionId: string) {
    setBusy(true); setError('');
    try { await submitDecision(item.id, () => api(`/v1/step-approvals/${item.id}/decide`, 'POST', {optionId})); await done(); }
    catch (e) {
      // The run ended, the time ran out or the agent moved on: nothing left to answer.
      if (e instanceof ApiError && e.code === 'step_approval_closed') { window.alert(closedText(e)); await done(); }
      else setError(errorText(e));
    } finally { setBusy(false); }
  }
  // Keep one-off choices visible ahead of standing permissions.
  const options = [...item.options].sort((a, b) => Number(a.kind.endsWith('_always')) - Number(b.kind.endsWith('_always')))
    .map((option, i) => <button key={option.optionId} className={option.kind.startsWith('allow') ? 'primary' : ''}
      disabled={busy} onClick={() => void choose(option.optionId)}>
        {item.options.some(o => o.optionId !== option.optionId && o.name === option.name) ? `${i + 1}. ${option.name}` : option.name}
      </button>);
  return <section className="step-approval" aria-label={`Approval for ${item.agentName}`}>
    <strong>{item.agentName} asks for approval</strong>
    {item.itemTitle && <p className="small-note">For <Code code={item.itemCode}/>“{item.itemTitle}”</p>}
    {showRoom && <p className="small-note">Room: {item.roomTitle}{openRoom && <> <button className="small-button" onClick={() => openRoom(item.roomId)}>Open room</button></>}</p>}
    <PermissionStep title={item.title} detail={item.detail}/>
    <DecisionFrame kind="step" id={item.id} roomId={item.roomId} step="Choose whether to allow this step" busy={busy}>
    <div className="step-approval-actions">{options.slice(0, 2)}
      {options.length > 2 && <details><summary>More actions</summary>{options.slice(2)}</details>}</div>
    <p className="small-note">Turn paused. {program
      ? <>The program stops waiting at <time dateTime={program}>{new Date(program).toLocaleString()}</time>. </>
      : 'The program may stop waiting at any time. '}
      {(!program || Date.parse(program) > Date.parse(item.expiresAt)) && <>Synauta can wait until <time dateTime={item.expiresAt}>{new Date(item.expiresAt).toLocaleString()}</time> at most. </>}
      Without an answer, the step is not done. That is not a refusal: the agent can ask again.</p>
    {error && <p role="alert" className="error">{error}</p>}
    </DecisionFrame>
  </section>;
}

/** Every pending agent step, across rooms, refreshed every few seconds. */
export function usePendingSteps(enabled: boolean, interval = 5000) {
  const [items, setItems] = useState<StepApproval[]>([]);
  const revision = useDecisionRevision();
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const read = () => void api<StepApproval[]>('/v1/step-approvals').then(value => { if (alive) setItems(value); }, () => {});
    read(); const timer = setInterval(read, interval);
    return () => { alive = false; clearInterval(timer); };
  }, [enabled, interval, version, revision]);
  useEffect(() => {
    if (!items.length) return;
    const next = Math.min(...items.map(item => Date.parse(item.expiresAt)));
    const timer = window.setTimeout(() => setItems(current => current.filter(item => liveStep(item))), Math.max(0, next - Date.now()));
    return () => window.clearTimeout(timer);
  }, [items]);
  return [items.filter(item => liveStep(item)), () => setVersion(v => v + 1)] as const;
}

export function StepApprovalList({items, reload, openRoom}: {items: StepApproval[]; reload: () => void; openRoom: (id: string) => void}) {
  return <section className="governance-card" aria-label="Agent steps waiting for approval">
    <h2>Agent steps</h2>
    <p>Steps your agents asked you to approve while they work. Your choice is passed to the agent; it keeps its own tools and permissions.</p>
    {items.length ? items.map(item => <StepApprovalCard key={item.id} item={item} showRoom openRoom={openRoom} done={reload}/>) : <p className="small-note">No agent steps are waiting.</p>}
  </section>;
}

/** Link from the participant panel to the same live decision above the conversation. */
export function openStep(id: string) {
  const card = document.getElementById('step-' + id);
  if (card instanceof HTMLDetailsElement) {
    card.open = true;
    card.querySelector('summary')?.focus();
    card.scrollIntoView({block: 'nearest'});
  }
}

export function StepApprovalBanner({items, reload, roomId, openRoom}: {items: StepApproval[]; reload: () => void; roomId: string; openRoom: (id: string) => void}) {
  const other = items.find(item => item.roomId !== roomId);
  if (!items.length) return null;
  return <div className="notice step-approval-banner room-decisions">
    {items.filter(item => item.roomId === roomId).map(item => <details id={'step-' + item.id} key={item.id}>
      <summary>{item.agentName} needs approval · <Code code={item.itemCode}/>{item.title}</summary>
      <StepApprovalCard item={item} done={reload}/>
    </details>)}
    {other && <button className="small-button" onClick={() => openRoom(other.roomId)}>Review steps in {other.roomTitle}</button>}
  </div>;
}
