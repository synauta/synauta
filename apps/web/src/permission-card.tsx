// SPDX-License-Identifier: AGPL-3.0-only
// One card for a step that needs the owner's permission, whether the agent's program still waits or nobody answered.
import type { ReactNode } from 'react';
import type { MissedStep, StepApproval, WorkItem } from '@synauta/contracts';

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
/** The steps of the last turn that nobody answered. None of them can be allowed from here. */
export function MissedSteps({steps, asked = false}: {steps: readonly MissedStep[]; /** The card asks about something else first. */ asked?: boolean}) {
  if (!steps.length) return null;
  return <div className="missed-steps" role="group" aria-label="Steps nobody answered">
    <ul>{steps.map(step => <li key={step.id}><PermissionStep title={step.title} detail={step.detail}/></li>)}</ul>
    {asked && <p className="small-note">Nobody answered in time, so {steps.length === 1 ? 'the step was' : 'these steps were'} not done.{' When the work goes on, the agent can ask you again. What you write here does not allow a step.'}</p>}
  </div>;
}
export const NOTE_ALLOWS_NOTHING = 'A note does not allow the step.';
export function PermissionNote({children}: {children: ReactNode}) {
  return <details className="permission-note"><summary>Add a note</summary>{children}<p className="small-note">{NOTE_ALLOWS_NOTHING}</p></details>;
}
