// SPDX-License-Identifier: AGPL-3.0-only
// P10 decision cards: what to decide, the options with what each leads to, and a recommendation.
import type { ReactNode } from 'react';
import type { WorkItem } from '@synauta/contracts';

type DecisionCard = NonNullable<WorkItem['decision']>;
type Action = DecisionCard['options'][number]['action'];
/** Options that need a note from the owner. */
export const NEEDS_NOTE: Action[] = ['send_back', 'revise'];

export function DecisionCardView({card, busy, note, choose, requireAnswer, requireWaiver, secondaryActions}: {secondaryActions?: ReactNode; requireAnswer?: boolean; requireWaiver?: boolean; card: DecisionCard; busy: boolean; note: string; choose: (action: Action, label: string) => void}) {
  const options = card.options.map((o, i) => {
    const missing = !note.trim() && (NEEDS_NOTE.includes(o.action) ? 'Write a note first'
      : o.action === 'answer' && requireAnswer ? 'Write or choose an answer first'
      : o.action === 'accept' && requireWaiver ? 'Explain why you waive the checks first' : '');
    return <li key={i}>
      <button type="button" className={i === 0 ? 'primary' : o.action === 'stop' ? 'danger-outline' : ''} disabled={busy || !!missing}
        title={missing || undefined} onClick={() => choose(o.action, o.label)}>{o.label}</button>
      <small className="muted">{missing && <strong>{missing}. </strong>}{o.leadsTo}</small></li>;
  });
  return <div className="decision-card">
    <p className="decision-question"><strong>{card.question}</strong></p>
    {card.recommendation && <p className="decision-recommendation">Recommended: {card.recommendation}</p>}
    {card.byDefault && <p className="decision-default small-note">If you do not answer by {new Date(card.byDefault.at).toLocaleString()}, Synauta chooses "{card.byDefault.label}". Change this in Room settings.</p>}
    {busy && <span role="status">Saving decision…</span>}
    {options.length > 0 && <ul className="decision-options">{options.slice(0, 2)}</ul>}
    {(options.length > 2 || secondaryActions) && <details><summary>More actions</summary>
      {options.length > 2 && <ul className="decision-options">{options.slice(2)}</ul>}
      {secondaryActions}
    </details>}
  </div>;
}
