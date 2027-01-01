// SPDX-License-Identifier: AGPL-3.0-only
// The parts every card for the owner is built from, in the room and in the Inbox: a decision about work, a step or an
// action to allow, a Council decision. Each option is shown once, as its button, with what it leads to beside it.
import { useId, useState, type ReactNode } from 'react';
import { Advisor } from './advisor.js';
import type { AdvisorInput } from '@synauta/contracts';
import { permissionText, type PermissionText } from './permission-text.js';

/** Where a long text is cut for its summary: after a sentence if one ends late enough, otherwise between words. */
export function summaryOf(text: string, limit = 280): string | null {
  const lines = text.split('\n');
  if (text.length <= limit * 1.25 && lines.length <= 6) return null;
  const start = lines.slice(0, 6).join('\n').slice(0, limit);
  const sentence = Math.max(...['. ', '! ', '? ', '。', '！', '？', '\n'].map(end => start.lastIndexOf(end) + (start.includes(end) ? end.trimEnd().length : 0)));
  const word = start.lastIndexOf(' ');
  return start.slice(0, sentence >= limit / 2 ? sentence : word >= limit / 2 ? word : start.length).trimEnd();
}
/** A text with its summary first; the full text opens in place. */
export function LongText({text, limit}: {text: string; limit?: number}) {
  const [full, setFull] = useState(false), id = useId(), summary = summaryOf(text, limit);
  if (summary === null) return <p className="pre">{text}</p>;
  return <div className="long-text"><p className="pre" id={id}>{full ? text : `${summary} …`}</p>
    <button type="button" className="text-button" lang="en" aria-expanded={full} aria-controls={id} onClick={() => setFull(!full)}>{full ? 'Show summary' : 'Show full text'}</button></div>;
}

/** One part of a card, under its heading. */
export function CardPart({heading, children}: {heading: string; children: ReactNode}) {
  return <div className="card-part"><strong>{heading}</strong>{children}</div>;
}

export interface CardOption {
  key: string; label: string;
  /** What happens after choosing it, shown before it is chosen. */
  leadsTo: string;
  /** What is missing before it can be chosen. */
  missing?: string; tone?: 'primary' | 'danger'; choose: () => void;
}
export function CardOptions({options, busy}: {options: readonly CardOption[]; busy: boolean}) {
  const id = useId();
  if (!options.length) return null;
  return <ul className="decision-options">{options.map((o, i) => {
    const same = options.some((other, n) => n !== i && other.label === o.label);
    return <li key={o.key}>
      <button type="button" className={o.tone === 'primary' ? 'primary' : o.tone === 'danger' ? 'danger-outline' : ''} disabled={busy || Boolean(o.missing)}
        title={o.missing || undefined} aria-describedby={`${id}-${i}`} onClick={o.choose}>{same ? `${i + 1}. ${o.label}` : o.label}</button>
      <small className="muted" id={`${id}-${i}`}>{o.missing && <strong>{o.missing}. </strong>}{o.leadsTo}</small></li>;
  })}</ul>;
}

type Target = Extract<AdvisorInput, {op: 'ask'}>['target']['kind'];
/** The one place on a card for help with it. Help never decides, and nothing asked here answers the card. */
export function CardHelp({kind, id, roomId, pending, words = permissionText().frame}: {kind: Target; id: string; roomId: string; pending: boolean; words?: PermissionText['frame']}) {
  return <div className="card-help" role="group" aria-label={words.help}>
    {pending && <Advisor kind={kind} roomId={roomId} id={id} explain label={words.explain} words={words.advisor}/>}
    {pending && <Advisor kind={kind} roomId={roomId} id={id} label={words.ask} words={words.advisor}/>}
    <Advisor kind={kind} roomId={roomId} id={id} history label={words.history} words={words.advisor}/>
  </div>;
}
