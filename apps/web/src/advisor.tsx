// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Advice, AdvisorInput, RoomParticipant } from '@synauta/contracts';
import { api, ApiError, errorText } from './api.js';

type Target = Extract<AdvisorInput, {op: 'ask'}>['target'];
type Thread = Advice['conversations'][number];
type Names = Map<string, string>;
type Props = {roomId: string; /** The disclosure's name, in the card's language. */ label?: string} & (
  | {kind: Target['kind']; id: string; history?: boolean; explain?: boolean}
  | {kind: 'room'; id?: never; history?: never; explain?: never}
  | {kind: 'history'; id?: never; history?: never; explain?: never}
);

export function Discussion({thread, names}: {thread: Thread; names: Names}) {
  const waiting = thread.participantId ? names.get(thread.participantId) ?? 'The agent' : 'The agent';
  return <div className="advisor-thread">
    <strong>{thread.question}</strong>
    {thread.events.map((event, i) => {
      const name = event.participantId && names.get(event.participantId);
      const label = {
        owner: event.mode === 'explain' ? 'Your question to ' + (name ?? 'the agent') + ' · explanation only' : 'Your question',
        advisor: 'Advisor · ' + (name ?? 'Agent'),
        // Never taken for independent advice: it comes from the agent whose work the card is.
        explanation: 'From the agent whose work this is · ' + (name ?? 'Agent') + ' · not independent advice',
        selection: name ? 'Advisor selection · ' + name : 'Advisor selection',
        failure: 'Help unavailable', withdrawn: 'Withdrawn', decision: event.ownerDecision ? 'Your decision' : 'Outcome',
      }[event.type];
      return <div className={'advisor-event event-' + event.type} key={i}>
        <strong>{label}</strong> <time dateTime={event.at}>{new Date(event.at).toLocaleString()}</time>
        <div>{event.text}</div>
      </div>;
    })}
    {thread.pending && <p role="status">{thread.started ? waiting + ' is answering.' : waiting + ' has not started yet.'} The card keeps waiting for you, and you can still decide now.</p>}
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

function AdvisorPanel({roomId, kind, id, history, explain}: Props) {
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
    const refresh = () => { if (document.visibilityState === 'visible') void read(); };
    const timer = window.setTimeout(refresh, active?.pending ? 2000 : 6000);
    document.addEventListener('visibilitychange', refresh);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', refresh); };
  }, [view, active, saving, error, read]);

  const changePage = (page: number) => { setView(undefined); setOffset(page); };
  return <div className="advisor-body">
    {error ? <div role="alert">Could not update advice. {error} <button type="button" onClick={() => void read()}>Retry</button></div>
      : !view ? <span role="status">Loading advisor…</span> : saving && <span role="status">Saving…</span>}
    {view && <>
      {history && !view.conversations.length && <p>No discussion yet.</p>}
      {active && <Discussion thread={active} names={names}/>}
      {!history && (kind === 'room' || view.decisionId) && <AdvisorControls key={controlsKey(view, active)} {...{view, names, active, saving, request, target, explain}}/>}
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

/** A failure or withdrawal that arrives while the panel is open starts the controls afresh, so the question is back in
 * the box with Ask again. While a question waits its box is disabled, so no edit is lost. */
export function controlsKey(view: Advice, active: Thread | undefined) {
  return view.decisionId + ':' + (active?.events.filter(e => e.type === 'failure' || e.type === 'withdrawn').length ?? 0);
}

export function AdvisorControls({view, names, active, saving, request, target, explain = false}: {
  view: Advice; names: Names; active: Thread | undefined; saving: boolean;
  request: (body: AdvisorInput) => Promise<boolean>; target: Target | null; explain?: boolean | undefined;
}) {
  const last = active?.events.at(-1);
  const asked = active?.events.findLast(e => e.type === 'owner');
  // After a failure or a withdrawal the question stays in the box, ready to ask again.
  const failed = Boolean(!active?.pending && asked && (last?.type === 'failure' || last?.type === 'withdrawn'));
  const [question, setQuestion] = useState(failed ? asked!.text : '');
  const {decisionId, selected, candidates} = view;
  const mode = explain ? 'explain' as const : 'advice' as const;
  const name = (id: string) => names.get(id) ?? 'Agent ' + id.slice(0, 8);
  const pending = Boolean(active?.pending);
  const disabled = saving || pending;
  const busy = (id: string | null | undefined) => candidates.find(a => a.participantId === id)?.busy ?? null;
  async function ask(participantId: string) {
    if (target && decisionId && await request({op: 'ask', target, decisionId, participantId, question: question.trim(), mode})) setQuestion('');
  }
  const resend = (participantId: string, as = mode) => {
    if (target && decisionId) void request({op: 'resend', target, decisionId, participantId, mode: as}).then(ok => ok && setQuestion(''));
  };
  const withdraw = target && decisionId && pending && <button type="button" disabled={saving} onClick={() => void request({op: 'withdraw', target, decisionId})}>Withdraw question</button>;
  const again = (participantId: string | null | undefined) => failed && participantId && question.trim() === asked!.text &&
    <button type="button" className="primary" disabled={disabled} onClick={() => resend(participantId)}>Ask again</button>;
  const box = (to: string | null | undefined, label: string) => <>
    <label>{label}<textarea rows={3} maxLength={4000} disabled={disabled} value={question} onChange={e => setQuestion(e.target.value)}/></label>
    {!question.trim() && <small>Write a question to send it.</small>}
    {again(to) || <button type="button" disabled={disabled || !to || !question.trim()} onClick={() => to && void ask(to)}>Send question</button>}
  </>;
  if (explain) {
    const source = view.source;
    return <>
      <p>Ask {source ? name(source) : 'the agent'} what it means. It only explains: its reply is not independent advice and not an answer to the card. The card keeps waiting for you and no work starts.</p>
      {view.sourceReason && <p role="status">{source && name(source) + ' · '}{view.sourceReason}.</p>}
      {source && !view.sourceReason && view.sourceBusy && <p role="status">{name(source)} is busy now: {view.sourceBusy}. Your question waits until it is free.
        {view.free && <> For an independent opinion now, {name(view.free)} is free under Ask an advisor.</>}</p>}
      {withdraw}
      {source && !view.sourceReason && box(source, 'Question for ' + name(source))}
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
    <p>{target ? 'Ask another agent for an independent opinion on this decision. Only you can decide. Never share passwords or codes.'
      : 'Automatic prefers the planner. Without a planner it tries a reviewer, then another available agent. Among them it prefers one that is free. Changes save immediately.'}</p>
    {unavailable && <p role="status">No eligible advisor. Connect another room agent or try again later.</p>}
    {target && !unavailable && view.reason && <p role="status">{choice && name(choice) + ' · '}{view.reason}. Choose an available agent.</p>}
    {target && selected && !pending && busy(selected) && <p role="status">{name(selected)} is busy: {busy(selected)}.
      {free ? <> {name(free)} is free now. <button type="button" disabled={disabled} onClick={() => select(free)}>Ask {name(free)} instead</button></>
        : ' No other agent is free now, so your question waits for it.'}</p>}
    {target && pending && holder && <div className="advisor-move" role="group" aria-label="Move the waiting question">
      {withdraw}
      {others.map(a => <button type="button" key={a.participantId} disabled={saving} onClick={() => resend(a.participantId, 'advice')}>
        Give it to {name(a.participantId)}{a.busy ? ' (busy)' : ''}</button>)}
    </div>}
    <label>{target ? 'Advisor for this decision' : 'Default advisor'}
      <select value={choice ?? ''} disabled={disabled || (unavailable && !choice)} onChange={e => select(e.target.value || null)}>
        <option value="">{target && view.roomDefault ? 'Use room default' : 'Automatic'}</option>
        {candidates.map(a => <option key={a.participantId} value={a.participantId} disabled={!!a.reason}>
          {name(a.participantId)}{a.reason ? ' — ' + a.reason : a.busy ? ' — busy' : ''}
        </option>)}
      </select>
    </label>
    {target && !unavailable && box(selected, selected ? 'Question for ' + name(selected) : 'Advisor question')}
    {candidates.some(a => a.reason) && <details><summary>Unavailable agents</summary>
      {candidates.filter(a => a.reason).map(a => <p key={a.participantId}>{name(a.participantId)} · {a.reason}</p>)}
    </details>}
  </>;
}
