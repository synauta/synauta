// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.6: changes of a running plan, as the owner reads them and asks for one.
import { useState } from 'react';
import type { PlanChangeItem, WorkPlan } from '@synauta/contracts';
import { ActedBy } from './acted-by.js';
import { ago } from './work.js';

const STEP: Record<PlanChangeItem['step'], string> = {queued: 'Waits for the change before it', writing: 'Being written', review: 'In review', owner: 'Waits for you', applied: 'Applied', refused: 'Refused', declined: 'Not made'};
const PART: Record<PlanChangeItem['parts'][number]['kind'], string> = {added: 'Added', removed: 'Removed', split: 'Split', title: 'Title', brief: 'Brief', criteria: 'Criteria', dependencies: 'Dependencies', goal: 'Goal', goal_page: 'Goal page', budget: 'Budget'};
const UNDECIDED = ['queued', 'writing', 'review', 'owner'];

/** Each change: who asked, why, what changed, who reviewed it, and what waited. */
export function PlanChanges({plan, name, openItem}: {plan: Pick<WorkPlan, 'changes'>; name: (id: string | null) => string; openItem: (id: string) => void}) {
  if (!plan.changes?.length) return null;
  const open = plan.changes.filter(c => UNDECIDED.includes(c.step)).length;
  return <details className="work-brief plan-changes" open={open > 0}><summary>Changes of the plan ({plan.changes.length}{open ? `, ${open} open` : ''})</summary>
    <ol>{plan.changes.map(c => <li key={c.id}>
      <p><strong>{STEP[c.step]}</strong>{c.summary ? `: ${c.summary}` : ''}{c.changesGoal && c.step !== 'refused' ? ' Your decision: it touches what you were promised, the goal or the budget.' : ''}</p>
      <p className="pre">{c.requestedBy ? `${name(c.requestedBy)} asked` : c.actor ? 'Asked' : 'You asked'}{c.actor && <> <ActedBy actor={c.actor}/></>} {ago(c.createdAt)}: {c.reason}{c.evidence ? `\nNew evidence: ${c.evidence}` : ''}</p>
      {c.parts.length > 0 && <ul>{c.parts.map((p, i) => <li key={i}><strong>{PART[p.kind]}</strong>{p.item && ` · ${p.item}`}
        {p.before && <p className="pre"><span className="muted">Before:</span> {p.before}</p>}{p.after && <p className="pre"><span className="muted">{p.before ? 'After:' : ''}</span> {p.after}</p>}</li>)}</ul>}
      {c.refusals.map((r, i) => <p key={i} className="pre">Refused by {name(r.by)}: {r.reason}{`\nRecommendation: ${r.recommendation}`}</p>)}
      <small className="muted">{c.reviewedBy ? `Reviewed by ${name(c.reviewedBy)}` : UNDECIDED.includes(c.step) ? 'Not reviewed yet' : 'Not reviewed'}{c.waited.length ? ` · ${UNDECIDED.includes(c.step) ? 'Waiting' : 'Waited'}: ${c.waited.join(', ')}` : UNDECIDED.includes(c.step) ? ' · Nothing waits' : ' · Nothing waited'}</small>
      {c.workItemId && <button type="button" className="small-button" onClick={() => openItem(c.workItemId!)}>Open the change</button>}
    </li>)}</ol></details>;
}

/** The owner asks for a change; the plan maker writes it and the plan's reviewer reviews it. */
export function AskForChange({busy, ask, about}: {busy: boolean; ask: (note: string) => Promise<unknown>; about?: string}) {
  const [note, setNote] = useState('');
  return <form className="work-note" onSubmit={e => { e.preventDefault(); void ask(note.trim()).then(() => setNote('')); }}>
    <textarea aria-label="Change of the plan" value={note} onChange={e => setNote(e.target.value)} rows={2} maxLength={6000} placeholder={about ?? 'What should change in the plan, and why'}/>
    <small>The planner writes only this change and the plan's reviewer reviews it. Only the items it affects wait.</small>
    <button disabled={busy || !note.trim()}>Ask for a change</button>
  </form>;
}
