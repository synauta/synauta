// SPDX-License-Identifier: AGPL-3.0-only
// P10 decision cards: what to decide, the options with what each leads to, and a recommendation.
import { navigate } from './work-navigation.js';
import type { ReactNode } from 'react';
import { CardHelp, CardOptions, LongText, type CardOption } from './owner-card.js';
import type { AdvisorInput, WorkItem } from '@synauta/contracts';
import { permissionText, type PermissionText } from './permission-text.js';

type DecisionCard = NonNullable<WorkItem['decision']>;
type Action = DecisionCard['options'][number]['action'];
/** Options that need a note from the owner. */
export const NEEDS_NOTE: Action[] = ['send_back', 'revise'];

/**
 * A decision about a work item or a plan. The question comes first, then what belongs to it (`body`, such as the steps
 * nobody answered), what the owner can write (`input`), and every option once, with what it leads to.
 */
export function DecisionCardView({roomId, card, busy, note, choose, requireAnswer, requireWaiver, secondaryActions, selected, body, input, asked = false, details, answers}: {
  /** What explains the question, folded under it. */
  details?: ReactNode;
  /** The agent's ready answers. They take the place of the option `answer`. */
  answers?: ReactNode;
  /** The briefing above already asks the question. */
  asked?: boolean;
  body?: ReactNode; input?: ReactNode;
  roomId?: string; selected?: number; secondaryActions?: ReactNode; requireAnswer?: boolean; requireWaiver?: boolean;
  card: DecisionCard; busy: boolean; note: string; choose: (action: Action, label: string) => void;
}) {
  const options = card.options.filter(o => (!answers || o.action !== 'answer') && (!o.reasons?.length || note.trim())).map((o, i): CardOption => {
    const missing = o.action === 'start_selected' && !selected ? 'Select an item first' : !note.trim() && (NEEDS_NOTE.includes(o.action) ? 'Write a note first'
      : o.action === 'answer' && requireAnswer ? 'Write or choose an answer first'
      : o.action === 'accept' && requireWaiver ? 'Explain why you waive the checks first' : '');
    return {key: String(i), label: o.label, leadsTo: o.leadsTo, ...missing ? {missing} : {}, ...i === 0 && !answers && o.action !== 'stop' ? {tone: 'primary' as const} : o.action === 'stop' ? {tone: 'danger' as const} : {},
      choose: () => choose(o.action, o.label)};
  });
  return <div className="decision-card">
    {!asked && <div className="decision-question"><LongText text={card.question}/></div>}
    {details}
    {body}
    {card.recommendation && <p className="decision-recommendation">Recommended: {card.recommendation}</p>}
    {card.byDefault && <p className="decision-default small-note">If you do not answer by {new Date(card.byDefault.at).toLocaleString()}, Synauta chooses "{card.byDefault.label}". {roomId && <button type="button" onClick={() => navigate('#room='+roomId+'&settings')}>Room settings</button>}</p>}
    {answers ?? input}
    <CardOptions options={options} busy={busy}/>
    {secondaryActions && <details><summary>More actions</summary>{secondaryActions}</details>}
  </div>;
}

/**
 * What every card has around its content. The identity is the same for the form, the help and the history.
 * `ownerOnly` holds what only the owner may see and use, such as a sign-in page and its code: it is rendered here and
 * nowhere else, never in messages, answers or an agent's text.
 */
export function DecisionFrame({kind, id, roomId, decisionId, pending = true, children, evidence, ownerOnly, busy, step, words = permissionText().frame}: {
  kind: Extract<AdvisorInput, {op: 'ask'}>['target']['kind']; id: string; roomId: string;
  decisionId?: string | undefined; pending?: boolean; evidence?: ReactNode; ownerOnly?: ReactNode; children?: ReactNode; busy: boolean; step: string;
  /** The frame's own words, in the card's language. */ words?: PermissionText['frame'];
}) {
  const key = [kind, id, decisionId ?? id].join('/');
  return <div className="owner-decision" data-decision={key} key={key}>
    {pending && <><strong className="card-step">{words.needsYou} · {step}</strong>{evidence}</>}
    {ownerOnly && <div className="card-owner-only">{ownerOnly}</div>}
    {children}
    {busy && <span role="status">{words.saving}</span>}
    <CardHelp kind={kind} roomId={roomId} id={id} pending={pending} words={words}/>
  </div>;
}

/** Older item responses omitted the option list. Preserve their controls through
 * the same renderer and dispatch path, including required notes and waivers. */
export function legacyItemCard(item: WorkItem): DecisionCard {
  const option = (action: Action, label: string, leadsTo = '') => ({action, label, leadsTo});
  // Only the server card can attest to a submission and offer work acceptance.
  const back = option('send_back', 'Send back with a note');
  const kind = item.pending?.kind;
  const options = () => {
    switch (kind) {
      case 'approve_plan': return [option('accept', 'Approve item plan'), back];
      case 'approve_split': return [option('accept', 'Split it'), option('send_back', 'Keep it whole')];
      case 'review_proposal': return [option('accept', 'Accept the proposal'), option('send_back', 'Ask for a revision')];
      case 'ready': return [back];
      case 'permission': return [option('ask_again', 'Ask me again'), option('refuse_step', 'Do not allow')];
      case 'limit': return [option('extend', 'Extend item limits')];
      case 'sign_in': return item.signIn ? [
        item.signIn.deferred ? option('renew_sign_in', 'Open sign-in for ' + item.signIn.tool)
          : item.signIn.expired ? option('renew_sign_in', 'Renew sign-in') : option('signed_in', "I've signed in"),
        option('decline_sign_in', "I can't sign in"),
      ] : [];
      default: return item.state === 'ready_for_you' ? [back] :
        [option('answer', kind === 'turn_failed' ? 'Retry turn' : 'Answer and continue')];
    }
  };
  return {question: item.title, recommendation: null, byDefault: null, options: [...options(), option('stop', 'Stop work item')]};
}
