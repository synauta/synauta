// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Advice, AdvisorInput, RoomParticipant } from '@synauta/contracts';
import { api, ApiError, errorText } from './api.js';

type Target = Extract<AdvisorInput, {op: 'ask'}>['target'];
type Thread = Advice['conversations'][number];
type Names = Map<string, string>;
type Props = {roomId: string} & (
  | {kind: Target['kind']; id: string; history?: boolean}
  | {kind: 'room'; id?: never; history?: never}
  | {kind: 'history'; id?: never; history?: never}
);

export function Discussion({thread, names}: {thread: Thread; names: Names}) {
  return <div className="advisor-thread">
    <strong>{thread.question}</strong>
    {thread.events.map((event, i) => {
      const name = event.participantId && names.get(event.participantId);
      const label = {
        owner: 'Your question', advisor: 'Advisor · ' + (name ?? 'Agent'),
        selection: name ? 'Advisor selection · ' + name : 'Advisor selection',
        failure: 'Advice unavailable', decision: event.ownerDecision ? 'Your decision' : 'Outcome',
      }[event.type];
      return <div className={'advisor-event event-' + event.type} key={i}>
        <strong>{label}</strong> <time dateTime={event.at}>{new Date(event.at).toLocaleString()}</time>
        <div>{event.text}</div>
      </div>;
    })}
    {thread.pending && <p role="status">Waiting for advice. You can still decide now.</p>}
  </div>;
}

/** Opening a disclosure reads the authoritative selection and all waits for this target.
 * Keep all advisor activity independent of the enclosing decision's form and busy state. */
export function Advisor(props: Props) {
  const [open, setOpen] = useState(false);
  const label = props.kind === 'room' ? 'Room advisor' : props.kind === 'history' || props.history ? 'Advisor history' : 'Ask advisor';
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

function AdvisorPanel({roomId, kind, id, history}: Props) {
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
        setError(typeof problem === 'string' ? problem : errorText(e));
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
    const timer = window.setTimeout(() => void read(), active?.pending ? 2000 : 6000);
    return () => clearTimeout(timer);
  }, [view, active, saving, error, read]);

  const changePage = (page: number) => { setView(undefined); setOffset(page); };
  return <div className="advisor-body">
    {error ? <div role="alert">Could not update advice. {error} <button type="button" onClick={() => void read()}>Retry</button></div>
      : !view ? <span role="status">Loading advisor…</span> : saving && <span role="status">Saving…</span>}
    {view && <>
      {history && !view.conversations.length && <p>No discussion yet.</p>}
      {active && <Discussion thread={active} names={names}/>}
      {!history && (kind === 'room' || view.decisionId) && <AdvisorControls key={view.decisionId} {...{view, names, active, saving, request, target}}/>}
      {!history && target && !view.decisionId && <p>No decision is waiting here.</p>}
      {view.conversations.filter(t => t !== active).map(t => view.decisionId
        ? <details key={t.decisionId}><summary>Earlier discussion · {t.question}</summary><Discussion thread={t} names={names}/></details>
        : <Discussion key={t.decisionId} thread={t} names={names}/>)}
      {kind === 'history' && <>
        {!view.conversations.length && <p>No more saved discussions.</p>}
        {offset > 0 && <button type="button" onClick={() => changePage(offset - 10)}>Newer discussions</button>}
        {view.conversations.length === 10 && <button type="button" onClick={() => changePage(offset + 10)}>Older discussions</button>}
      </>}
    </>}
  </div>;
}

export function AdvisorControls({view, names, active, saving, request, target}: {
  view: Advice; names: Names; active: Thread | undefined; saving: boolean;
  request: (body: AdvisorInput) => Promise<boolean>; target: Target | null;
}) {
  const [question, setQuestion] = useState('');
  const {decisionId, selected, candidates} = view;
  const unavailable = !candidates.some(a => !a.reason);
  const choice = target ? active?.override ?? selected ?? view.roomDefault : view.roomDefault;
  const disabled = saving || Boolean(active?.pending);
  const name = (id: string) => names.get(id) ?? 'Agent ' + id.slice(0, 8);
  const select = (participantId: string | null) => {
    if (!target) void request({op: 'room', participantId});
    else if (decisionId) void request({op: 'select', target, decisionId, participantId});
  };
  async function ask() {
    if (target && decisionId && selected && await request({op: 'ask', target, decisionId, participantId: selected, question: question.trim()})) setQuestion('');
  }
  return <>
    <p>{target ? 'Ask here for advice on this decision. Only you can decide. Never share passwords or codes.'
      : 'Automatic prefers the planner. Without a planner it tries a reviewer, then another available agent. Changes save immediately.'}</p>
    {unavailable && <p role="status">No eligible advisor. Connect another room agent or try again later.</p>}
    {target && !unavailable && view.reason && <p role="status">{choice && name(choice) + ' · '}{view.reason}. Choose an available agent.</p>}
    <label>{target ? 'Advisor for this decision' : 'Default advisor'}
      <select value={choice ?? ''} disabled={disabled || (unavailable && !choice)} onChange={e => select(e.target.value || null)}>
        <option value="">{target && view.roomDefault ? 'Use room default' : 'Automatic'}</option>
        {candidates.map(a => <option key={a.participantId} value={a.participantId} disabled={!!a.reason}>
          {name(a.participantId)}{a.reason && ' — ' + a.reason}
        </option>)}
      </select>
    </label>
    {target && !unavailable && <>
      <label>{selected ? 'Question for ' + name(selected) : 'Advisor question'}<textarea rows={3} maxLength={4000} disabled={disabled} value={question} onChange={e => setQuestion(e.target.value)}/></label>
      {!question.trim() && <small>Write a question to send it.</small>}
      <button type="button" disabled={disabled || !selected || !question.trim()} onClick={() => void ask()}>Send question</button>
    </>}
    {candidates.some(a => a.reason) && <details><summary>Unavailable agents</summary>
      {candidates.filter(a => a.reason).map(a => <p key={a.participantId}>{name(a.participantId)} · {a.reason}</p>)}
    </details>}
  </>;
}
