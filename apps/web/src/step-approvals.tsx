// SPDX-License-Identifier: AGPL-3.0-only
import { Code } from './work-code.js';
import { DecisionFrame } from './decision-card.js';
import { CardOptions, CardPart, type CardOption } from './owner-card.js';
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
    try { await submitDecision(item.id, () => api(`/v1/step-approvals/${item.id}/decide`, 'POST', {optionId}), item.id); await done(); }
    catch (e) {
      // The run ended, the time ran out or the agent moved on: nothing left to answer.
      if (e instanceof ApiError && e.code === 'step_approval_closed') { window.alert(closedText(e)); await done(); }
      else setError(errorText(e));
    } finally { setBusy(false); }
  }
  // One-off choices come before standing permissions.
  const options = [...item.options].sort((a, b) => Number(a.kind.endsWith('_always')) - Number(b.kind.endsWith('_always')))
    .map((option): CardOption => ({key: option.optionId, label: option.name, leadsTo: CHOICE[option.kind], ...option.kind === 'allow_once' ? {tone: 'primary' as const} : {}, choose: () => void choose(option.optionId)}));
  return <section className="step-approval owner-card" aria-label={`Approval for ${item.agentName}`}>
    {showRoom && <p className="small-note">Room: {item.roomTitle}{openRoom && <> <button className="small-button" onClick={() => openRoom(item.roomId)}>Open room</button></>}</p>}
    <DecisionFrame kind="step" id={item.id} roomId={item.roomId} step="Choose whether to allow this step" busy={busy}>
      <CardPart heading="What happened"><p>{item.agentName} asks for approval before this step{item.itemTitle && <>. For <Code code={item.itemCode}/>“{item.itemTitle}”</>}. The turn is paused and nothing of the step is done yet.</p></CardPart>
      <CardPart heading="The exact step"><PermissionStep title={item.title} detail={item.detail}/></CardPart>
      <CardPart heading="Time to answer"><p>{program
        ? <>The program stops waiting at <time dateTime={program}>{new Date(program).toLocaleString()}</time>. </>
        : 'It is not known how long the program waits: it may stop waiting at any time. '}
        {(!program || Date.parse(program) > Date.parse(item.expiresAt)) && <>Synauta can wait until <time dateTime={item.expiresAt}>{new Date(item.expiresAt).toLocaleString()}</time> at most. </>}
        Without an answer, the step is not done. That is not a refusal: the agent can ask again.</p>
        <small className="muted">Asked <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time></small></CardPart>
      <p className="decision-question"><strong>Allow this step?</strong></p>
      <CardOptions options={options} busy={busy}/>
      {error && <p role="alert" className="error">{error}</p>}
    </DecisionFrame>
  </section>;
}
/** What each kind of answer does. The names are the program's own; the program enforces the choice. */
const CHOICE: Record<StepApproval['options'][number]['kind'], string> = {
  allow_once: 'This one step is done, and the turn goes on.',
  allow_always: 'This step is done, and the agent\'s program may do steps like it later without asking you.',
  reject_once: 'This step is not done. The agent is told that you refused it.',
  reject_always: 'This step is not done, and the agent\'s program refuses steps like it later without asking you.',
};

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
