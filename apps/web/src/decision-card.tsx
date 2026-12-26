// SPDX-License-Identifier: AGPL-3.0-only
// P10 decision cards: what to decide, the options with what each leads to, and a recommendation.
import { navigate } from './work-navigation.js';
import type { ReactNode } from 'react';
import { Advisor } from './advisor.js';
import type { AdvisorInput, WorkItem } from '@synauta/contracts';

type DecisionCard = NonNullable<WorkItem['decision']>;
type Action = DecisionCard['options'][number]['action'];
/** Options that need a note from the owner. */
export const NEEDS_NOTE: Action[] = ['send_back', 'revise'];

export function DecisionCardView({roomId, card, busy, note, choose, requireAnswer, requireWaiver, secondaryActions, selected, body}: {
  /** Shown between the question and the options, such as the steps nobody answered. */
  body?: ReactNode;
  roomId?: string; selected?: number; secondaryActions?: ReactNode; requireAnswer?: boolean; requireWaiver?: boolean;
  card: DecisionCard; busy: boolean; note: string; choose: (action: Action, label: string) => void;
}) {
  const options = card.options.map((o, i) => {
    const duplicate = card.options.some((other, n) => n !== i && other.label === o.label);
    const missing = o.action === 'start_selected' && !selected ? 'Select an item first' : !note.trim() && (NEEDS_NOTE.includes(o.action) ? 'Write a note first'
      : o.action === 'answer' && requireAnswer ? 'Write or choose an answer first'
      : o.action === 'accept' && requireWaiver ? 'Explain why you waive the checks first' : '');
    return <li key={i}>
      <button type="button" className={i === 0 ? 'primary' : o.action === 'stop' ? 'danger-outline' : ''} disabled={busy || !!missing}
        title={missing || undefined} onClick={() => choose(o.action, o.label)}>{duplicate ? `${i + 1}. ${o.label}` : o.label}</button>
      <small className="muted">{missing && <strong>{missing}. </strong>}{o.leadsTo}</small></li>;
  });
  // A missed step has three short answers; none of them is worth hiding.
  const shown = card.options.some(o => o.action === 'ask_again') ? options.length : 2;
  return <div className="decision-card">
    <p className="decision-question"><strong>{card.question}</strong></p>
    {body}
    {card.recommendation && <p className="decision-recommendation">Recommended: {card.recommendation}</p>}
    {card.byDefault && <p className="decision-default small-note">If you do not answer by {new Date(card.byDefault.at).toLocaleString()}, Synauta chooses "{card.byDefault.label}". {roomId && <button type="button" onClick={() => navigate('#room='+roomId+'&settings')}>Room settings</button>}</p>}
    {options.length > 0 && <ul className="decision-options">{options.slice(0, shown)}</ul>}
    {(options.length > shown || secondaryActions) && <details><summary>More actions</summary>
      {options.length > shown && <ul className="decision-options">{options.slice(shown)}</ul>}
      {secondaryActions}
    </details>}
  </div>;
}

/** Every typed decision uses the same identity for the form, advisor and history. */
export function DecisionFrame({kind, id, roomId, decisionId, pending = true, children, evidence, busy, step}: {
  kind: Extract<AdvisorInput, {op: 'ask'}>['target']['kind']; id: string; roomId: string;
  decisionId?: string | undefined; pending?: boolean; evidence?: ReactNode; children?: ReactNode; busy: boolean; step: string;
}) {
  const key = [kind, id, decisionId ?? id].join('/');
  return <div className="owner-decision" data-decision={key} key={key}>
    {pending && <><strong>Needs you · {step}</strong>{evidence}
      <Advisor kind={kind} roomId={roomId} id={id}/>
    </>}
    <Advisor kind={kind} roomId={roomId} id={id} history/>
    {busy && <span role="status">Saving decision…</span>}
    {children}
  </div>;
}

/** Older item responses omitted the option list. Preserve their controls through
 * the same renderer and dispatch path, including required notes and waivers. */
export function legacyItemCard(item: WorkItem): DecisionCard {
  const option = (action: Action, label: string, leadsTo = '') => ({action, label, leadsTo});
  const blocking = item.blockingChecks?.length ?? 0;
  const accept = option('accept', blocking ? `Waive ${blocking} blocking check${blocking === 1 ? '' : 's'} and accept` : 'Accept work item',
    item.finishInstruction ? 'Then finish: ' + item.finishInstruction : '');
  const back = option('send_back', 'Send back with a note');
  const kind = item.pending?.kind;
  const options = () => {
    switch (kind) {
      case 'approve_plan': return [option('accept', 'Approve item plan'), back];
      case 'approve_split': return [option('accept', 'Split it'), option('send_back', 'Keep it whole')];
      case 'review_proposal': return [option('accept', 'Accept the proposal'), option('send_back', 'Ask for a revision')];
      case 'ready': return [accept, back];
      case 'permission': return [option('ask_again', 'Ask me again'), option('refuse_step', 'Do not allow')];
      case 'limit': return [option('extend', 'Extend item limits'), accept];
      case 'sign_in': return item.signIn ? [
        item.signIn.deferred ? option('renew_sign_in', 'Open sign-in for ' + item.signIn.tool)
          : item.signIn.expired ? option('renew_sign_in', 'Renew sign-in') : option('signed_in', "I've signed in"),
        option('decline_sign_in', "I can't sign in"),
      ] : [];
      default: return item.state === 'ready_for_you' ? [accept, back] :
        [option('answer', kind === 'turn_failed' ? 'Retry turn' : 'Answer and continue'), accept];
    }
  };
  return {question: item.title, recommendation: null, byDefault: null, options: [...options(), option('stop', 'Stop work item')]};
}
