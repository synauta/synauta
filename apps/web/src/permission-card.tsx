// SPDX-License-Identifier: AGPL-3.0-only
// One card for a step that needs the owner's permission, whether the agent's program still waits or nobody answered.
import type { ReactNode } from 'react';
import type { MissedStep, StepApproval, StepRecord, WorkItem } from '@synauta/contracts';

/**
 * What needs the owner's permission, for every page that shows it. A work item has one permission: its open request
 * takes the place of the missed step it follows, so both have the same `key`. Only `open` can be allowed.
 */
export type Permission = {key: string; itemId: string | null} & (
  | {state: 'open'; step: StepApproval}
  | {state: 'missed'; item: WorkItem; steps: MissedStep[]});

export function liveStep(step: StepApproval, now = Date.now()) {
  return step.status === 'pending' && Date.parse(step.expiresAt) > now;
}

/** Every permission that waits, once each: open requests first, then the items whose steps nobody answered. */
export function permissions(items: readonly WorkItem[], open: readonly StepApproval[]): Permission[] {
  const key = (itemId: string | null, id: string) => itemId ? `item/${itemId}` : `step/${id}`;
  const live = open.filter(step => liveStep(step)).map((step): Permission => ({key: key(step.itemId, step.id), itemId: step.itemId, state: 'open', step}));
  const missed = items.filter(i => i.pending?.kind === 'permission' && !live.some(p => p.itemId === i.id))
    .map((item): Permission => ({key: key(item.id, item.id), itemId: item.id, state: 'missed', item, steps: item.missedSteps}));
  return [...live, ...missed];
}

export function PermissionStep({title, detail}: {title: string; detail: string}) {
  return <><p className="step-approval-title">{title}</p>
    {detail && <details open={detail.length <= 400}><summary>Details</summary><pre className="step-approval-detail">{detail}</pre></details>}</>;
}
const OUTCOME: Record<StepRecord['outcome'], [string, string]> = {
  open: ['Waiting for you', 'The agent waits for your answer.'],
  allowed: ['You allowed it', ''],
  refused: ['You refused it', ''],
  unanswered: ['Not answered', 'Nobody answered in time, so the step was not done. You did not refuse it.'],
  refused_later: ['Not answered, then refused', 'Nobody answered in time, so the step was not done. You refused it afterwards.'],
  stopped: ['Turn stopped', 'The turn was stopped before you answered, so the step was not done.'],
};
const StepOutcome = ({outcome}: {outcome: StepRecord['outcome']}) => <span className={`step-outcome ${outcome}`}>{OUTCOME[outcome][0]}</span>;

/**
 * The steps of the last turn that nobody answered, and the ones the owner did refuse in it. Each has its own outcome;
 * none of them can be allowed from here.
 */
export function MissedSteps({steps, asked = false, refused = []}: {steps: readonly MissedStep[]; /** The card asks about something else first. */ asked?: boolean; refused?: readonly StepRecord[]}) {
  if (!steps.length) return null;
  return <div className="missed-steps" role="group" aria-label={refused.length ? 'Steps nobody answered, and steps you refused' : 'Steps nobody answered'}>
    <ul>{steps.map(step => <li key={step.id}><StepOutcome outcome="unanswered"/><PermissionStep title={step.title} detail={step.detail}/></li>)}
      {refused.map(step => <li key={step.id}><StepOutcome outcome="refused"/><PermissionStep title={step.title} detail={step.detail}/></li>)}</ul>
    {asked && <p className="small-note">Nobody answered in time, so {steps.length === 1 ? 'the step was' : 'these steps were'} not done.{' When the work goes on, the agent can ask you again. What you write here does not allow a step.'}</p>}
  </div>;
}

/** Steps with the same words and outcome are one row: some programs try a step several times. */
export function stepRows(steps: readonly StepRecord[]): {step: StepRecord; times: number}[] {
  const rows = new Map<string, {step: StepRecord; times: number}>();
  for (const step of steps) {
    const key = JSON.stringify([step.title, step.detail, step.outcome]), row = rows.get(key);
    rows.set(key, {step, times: (row?.times ?? 0) + 1});
  }
  return [...rows.values()];
}
export const unanswered = (steps: readonly StepRecord[] = []) => steps.filter(s => s.outcome === 'unanswered' || s.outcome === 'refused_later');
/** What Synauta recorded about each step of a turn. It stands before the agent's own account of that turn. */
export function RecordedSteps({steps}: {steps: readonly StepRecord[]}) {
  if (!steps.length) return null;
  return <section className="recorded-steps" aria-label="What Synauta recorded about the steps of this turn">
    <strong>Recorded by Synauta</strong>
    <ul>{stepRows(steps).map(({step, times}) => <li key={step.id}><StepOutcome outcome={step.outcome}/> <span className="step-approval-title">{step.title}{times > 1 && ` (asked ${times} times)`}</span>
      {OUTCOME[step.outcome][1] && <small>{OUTCOME[step.outcome][1]}</small>}
      <details><summary>Step details</summary>{step.detail && <pre className="step-approval-detail">{step.detail}</pre>}
        <small>{step.agentName} asked <time dateTime={step.askedAt}>{new Date(step.askedAt).toLocaleString()}</time>{step.endedAt && <> · ended <time dateTime={step.endedAt}>{new Date(step.endedAt).toLocaleString()}</time></>}</small></details></li>)}</ul>
  </section>;
}
/** Says whose words follow, where they can call an unanswered step a refusal. The words themselves stay as they were. */
export function AgentAccount({name, missed}: {name: string; missed: number}) {
  return <p className="agent-account small-note" role="note">{name}'s own words follow.{missed > 0 && <> If they say that you refused or declined {missed === 1 ? 'the step' : 'a step'} marked “Not answered”, that is not what happened: nobody answered in time.</>}</p>;
}
export const NOTE_ALLOWS_NOTHING = 'A note does not allow the step.';
export function PermissionNote({children}: {children: ReactNode}) {
  return <details className="permission-note"><summary>Add a note</summary>{children}<p className="small-note">{NOTE_ALLOWS_NOTHING}</p></details>;
}
