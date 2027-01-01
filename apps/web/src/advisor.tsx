// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Advice, AdvisorInput, RoomParticipant } from '@synauta/contracts';
import { api, ApiError, errorText } from './api.js';
import { permissionText, type PermissionText } from './permission-text.js';

type Target = Extract<AdvisorInput, {op: 'ask'}>['target'];
type Thread = Advice['conversations'][number];
type Names = Map<string, string>;
type Words = PermissionText['frame']['advisor'];
const EN = permissionText().frame.advisor;
/** Synauta's own fixed messages from the server, in the card's language. Names, questions and agent replies stay as they are. */
const say = (w: Words, text: string) => w.server[text] ?? text;
type Props = {roomId: string; /** The disclosure's name and its words, in the card's language. */ label?: string; words?: Words} & (
  | {kind: Target['kind']; id: string; history?: boolean; explain?: boolean}
  | {kind: 'room'; id?: never; history?: never; explain?: never}
  | {kind: 'history'; id?: never; history?: never; explain?: never}
);

export function Discussion({thread, names, words: w = EN}: {thread: Thread; names: Names; words?: Words}) {
  const l = w.labels, waiting = thread.participantId ? names.get(thread.participantId) ?? w.theAgent : w.theAgent;
  return <div className="advisor-thread">
    <strong>{thread.question}</strong>
    {thread.events.map((event, i) => {
      const name = event.participantId && names.get(event.participantId);
      const label = {
        owner: event.mode === 'explain' ? l.explainTo(name || w.theAgent) : l.owner,
        advisor: l.advisor + ' · ' + (name || w.agent),
        // Never taken for independent advice: it comes from the agent whose work the card is.
        explanation: l.explanation + ' · ' + (name || w.agent) + ' · ' + l.notIndependent,
        selection: name ? l.selection + ' · ' + name : l.selection,
        failure: l.failure, withdrawn: l.withdrawn, decision: event.ownerDecision ? l.decision : l.outcome,
      }[event.type];
      return <div className={'advisor-event event-' + event.type} key={i}>
        <strong>{label}</strong> <time dateTime={event.at}>{new Date(event.at).toLocaleString(w.locale)}</time>
        <div>{['failure', 'withdrawn', 'selection'].includes(event.type) ? say(w, event.text) : event.text}</div>
      </div>;
    })}
    {thread.pending && <p role="status">{thread.started ? w.answering(waiting) : w.notStarted(waiting)}{w.keepsWaiting}</p>}
  </div>;
}

/** Opening a disclosure reads the authoritative selection and all waits for this target.
 * Keep all advisor activity independent of the enclosing decision's form and busy state. */
export function Advisor(props: Props) {
  const [open, setOpen] = useState(false);
  const label = props.label ?? (props.kind === 'room' ? 'Room advisor' : props.kind === 'history' || props.history ? 'Advisor history' : props.explain ? 'Ask this agent' : 'Ask an advisor');
  return <details className="advisor" onToggle={e => {
    setOpen(e.currentTarget.open);
    if (e.currentTarget.open && props.kind !== 'room' && props.kind !== 'history' && !props.history && window.matchMedia('(max-width: 650px)').matches) {
      e.currentTarget.scrollIntoView({block: 'start'});
    }
  }}>
    <summary>{label}</summary>
    {open && <AdvisorPanel key={[props.roomId, props.kind, props.id, label].join('/')} {...props}/>}
  </details>;
}

function AdvisorPanel({roomId, kind, id, history, explain, words: w = EN}: Props) {
  const [names, setNames] = useState<Names>(new Map());
  const [view, setView] = useState<Advice>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [offset, setOffset] = useState(0);
  const version = useRef(0);
  const target = kind === 'room' || kind === 'history' ? null : {kind, id};
  const path = `/v1/rooms/${roomId}`;
  const request = useCallback(async (body: AdvisorInput) => {
    const current = ++version.current;
    const writing = body.op !== 'read' && body.op !== 'history';
    if (writing) setSaving(true);
    try {
      const data = await api<Advice>(path + '/advisor', 'POST', body);
      if (version.current !== current) return false;
      setView(data);
      setError('');
      return true;
    } catch (e) {
      if (version.current === current) {
        const problem = e instanceof ApiError && (e.body as {problem?: unknown} | null)?.problem;
        setError(typeof problem === 'string' ? say(w, problem) : errorText(e));
      }
      return false;
    } finally {
      if (writing) setSaving(false);
    }
  }, [path]);
  const read = useCallback(() => request(kind === 'history' ? {op: 'history', offset}
    : kind === 'room' ? {op: 'read'} : {op: 'read', target: {kind, id}}), [request, kind, id, offset]);

  useEffect(() => {
    void api<RoomParticipant[]>(path + '/participants').then(people =>
      setNames(new Map(people.map(p => [p.id, p.displayName + ' @' + p.handle]))), () => {});
    void read();
  }, [read, path]);

  const active = view?.conversations.find(t => t.decisionId === view.decisionId && !t.closed);
  useEffect(() => {
    if (saving || error || !view?.decisionId) return;
    const refresh = () => { if (document.visibilityState === 'visible') void read(); };
    const timer = window.setTimeout(refresh, active?.pending ? 2000 : 6000);
    document.addEventListener('visibilitychange', refresh);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', refresh); };
  }, [view, active, saving, error, read]);

  const changePage = (page: number) => { setView(undefined); setOffset(page); };
  return <div className="advisor-body">
    {error ? <div role="alert">{w.failed} {error} <button type="button" onClick={() => void read()}>{w.retry}</button></div>
      : !view ? <span role="status">{w.loading}</span> : saving && <span role="status">{w.saving}</span>}
    {view && <>
      {history && !view.conversations.length && <p>{w.none}</p>}
      {active && <Discussion thread={active} names={names} words={w}/>}
      {!history && (kind === 'room' || view.decisionId) && <AdvisorControls key={controlsKey(view, active)} {...{view, names, active, saving, request, target, explain, words: w}}/>}
      {!history && target && !view.decisionId && <p>{w.noDecision}</p>}
      {view.conversations.filter(t => t !== active).map(t => view.decisionId
        ? <details key={t.decisionId}><summary>{w.earlier} · {t.question}</summary><Discussion thread={t} names={names} words={w}/></details>
        : <Discussion key={t.decisionId} thread={t} names={names} words={w}/>)}
      {kind === 'history' && <>
        {!view.conversations.length && <p>No more saved discussions.</p>}
        {offset > 0 && <button type="button" onClick={() => changePage(offset - 10)}>Newer discussions</button>}
        {view.conversations.length === 10 && <button type="button" onClick={() => changePage(offset + 10)}>Older discussions</button>}
      </>}
    </>}
  </div>;
}

/** A failure or withdrawal that arrives while the panel is open starts the controls afresh, so the question is back in
 * the box with Ask again. While a question waits its box is disabled, so no edit is lost. */
export function controlsKey(view: Advice, active: Thread | undefined) {
  return view.decisionId + ':' + (active?.events.filter(e => e.type === 'failure' || e.type === 'withdrawn').length ?? 0);
}

export function AdvisorControls({view, names, active, saving, request, target, explain = false, words: w = EN}: {
  view: Advice; names: Names; active: Thread | undefined; saving: boolean;
  request: (body: AdvisorInput) => Promise<boolean>; target: Target | null; explain?: boolean | undefined; words?: Words;
}) {
  const last = active?.events.at(-1);
  const asked = active?.events.findLast(e => e.type === 'owner');
  // After a failure or a withdrawal the question stays in the box, ready to ask again.
  const failed = Boolean(!active?.pending && asked && (last?.type === 'failure' || last?.type === 'withdrawn'));
  const [question, setQuestion] = useState(failed ? asked!.text : '');
  const {decisionId, selected, candidates} = view;
  const mode = explain ? 'explain' as const : 'advice' as const;
  const name = (id: string) => names.get(id) ?? w.agent + ' ' + id.slice(0, 8);
  const pending = Boolean(active?.pending);
  const disabled = saving || pending;
  const busy = (id: string | null | undefined) => candidates.find(a => a.participantId === id)?.busy ?? null;
  async function ask(participantId: string) {
    if (target && decisionId && await request({op: 'ask', target, decisionId, participantId, question: question.trim(), mode})) setQuestion('');
  }
  const resend = (participantId: string, as = mode) => {
    if (target && decisionId) void request({op: 'resend', target, decisionId, participantId, mode: as}).then(ok => ok && setQuestion(''));
  };
  const withdraw = target && decisionId && pending && <button type="button" disabled={saving} onClick={() => void request({op: 'withdraw', target, decisionId})}>{w.withdraw}</button>;
  const again = (participantId: string | null | undefined) => failed && participantId && question.trim() === asked!.text &&
    <button type="button" className="primary" disabled={disabled} onClick={() => resend(participantId)}>{w.again}</button>;
  const box = (to: string | null | undefined, label: string) => <>
    <label>{label}<textarea rows={3} maxLength={4000} disabled={disabled} value={question} onChange={e => setQuestion(e.target.value)}/></label>
    {!question.trim() && <small>{w.write}</small>}
    {again(to) || <button type="button" disabled={disabled || !to || !question.trim()} onClick={() => to && void ask(to)}>{w.send}</button>}
  </>;
  if (explain) {
    const source = view.source;
    return <>
      <p>{w.explain(source ? name(source) : w.theAgent)}</p>
      {view.sourceReason && <p role="status">{source && name(source) + ' · '}{say(w, view.sourceReason)}.</p>}
      {source && !view.sourceReason && view.sourceBusy && <p role="status">{w.busyWaits(name(source), say(w, view.sourceBusy))}{view.free && w.freeElsewhere(name(view.free))}</p>}
      {withdraw}
      {source && !view.sourceReason && box(source, w.questionFor(name(source)))}
    </>;
  }
  const unavailable = !candidates.some(a => !a.reason);
  const choice = target ? active?.override ?? selected ?? view.roomDefault : view.roomDefault;
  const select = (participantId: string | null) => {
    if (!target) void request({op: 'room', participantId});
    else if (decisionId) void request({op: 'select', target, decisionId, participantId});
  };
  const free = view.free;
  const holder = active?.pending ? active.participantId : null;
  const others = candidates.filter(a => !a.reason && a.participantId !== holder);
  return <>
    <p>{target ? w.intro
      : 'Automatic prefers the planner. Without a planner it tries a reviewer, then another available agent. Among them it prefers one that is free. Changes save immediately.'}</p>
    {unavailable && <p role="status">{w.noAdvisor}</p>}
    {target && !unavailable && view.reason && <p role="status">{choice && name(choice) + ' · '}{say(w, view.reason)}. {w.choose}</p>}
    {target && selected && !pending && busy(selected) && <p role="status">{w.busy(name(selected), say(w, busy(selected)!))}
      {free ? <> {w.freeNow(name(free))} <button type="button" disabled={disabled} onClick={() => select(free)}>{w.instead(name(free))}</button></> : w.noneFree}</p>}
    {target && pending && holder && <div className="advisor-move" role="group" aria-label={w.move}>
      {withdraw}
      {others.map(a => <button type="button" key={a.participantId} disabled={saving} onClick={() => resend(a.participantId, 'advice')}>
        {w.giveTo(name(a.participantId), Boolean(a.busy))}</button>)}
    </div>}
    <label>{target ? w.advisorFor : 'Default advisor'}
      <select value={choice ?? ''} disabled={disabled || (unavailable && !choice)} onChange={e => select(e.target.value || null)}>
        <option value="">{target && view.roomDefault ? w.roomDefault : w.automatic}</option>
        {candidates.map(a => <option key={a.participantId} value={a.participantId} disabled={!!a.reason}>
          {name(a.participantId)}{a.reason ? ' — ' + say(w, a.reason) : a.busy ? w.busyMark : ''}
        </option>)}
      </select>
    </label>
    {target && !unavailable && box(selected, selected ? w.questionFor(name(selected)) : w.advisorQuestion)}
    {candidates.some(a => a.reason) && <details><summary>{w.unavailable}</summary>
      {candidates.filter(a => a.reason).map(a => <p key={a.participantId}>{name(a.participantId)} · {say(w, a.reason!)}</p>)}
    </details>}
  </>;
}
