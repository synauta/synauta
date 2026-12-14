// SPDX-License-Identifier: AGPL-3.0-only
// v0.4 Dispatch: work items in a room, across the workspace, and their detail.
import { useCallback, useEffect, useState } from 'react';
import type { Room, RoomParticipant, TurnResultInput, WorkItem, WorkTurn } from '@synauta/contracts';
import { api, errorText } from './api.js';

type WorkEvent = {id: string; type: string; detail: Record<string, unknown>; createdAt: string};
type Detail = {item: WorkItem; turns: WorkTurn[]; events: WorkEvent[]};

const STATE: Record<WorkItem['state'], string> = {
  queued: 'Queued', working: 'Working', waiting_for_agent: 'Waiting for agent', waiting_for_you: 'Waiting for you',
  ready_for_you: 'Ready for you', finishing: 'Finishing', accepted: 'Accepted', stopped: 'Stopped', failed: 'Failed',
};
const PENDING: Record<string, string> = {
  approve_plan: 'Approve plan', ready: 'Ready for you', question: 'Question', blocked: 'Blocked', turn_failed: 'Turn failed',
  limit: 'Limit reached', repeated_finding: 'Repeated finding', approval_pending: 'Approval requested',
};
const PLAYBOOK = {make_and_review: 'Make and review', review: 'Review'} as const;
const waits = (item: WorkItem) => item.state === 'waiting_for_you' || item.state === 'ready_for_you';
const minutes = (s: number) => s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;
const ago = (iso: string) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };

function useWork(path: string, every = 5000) {
  const [items, setItems] = useState<WorkItem[] | null>(null);
  const load = useCallback(async () => { setItems(await api<WorkItem[]>(path)); }, [path]);
  useEffect(() => {
    let alive = true;
    const read = () => api<WorkItem[]>(path).then(value => { if (alive) setItems(value); }, () => {});
    void read(); const timer = setInterval(read, every);
    return () => { alive = false; clearInterval(timer); };
  }, [path, every]);
  return [items, load] as const;
}

function WorkRow({item, names, open}: {item: WorkItem; names: Map<string, string>; open: () => void}) {
  const holder = item.currentParticipantId ? names.get(item.currentParticipantId) : null;
  return <button className={`work-row ${waits(item) ? 'waiting' : ''}`} onClick={open}>
    <span className="work-row-title"><strong>{item.title}</strong><small>{PLAYBOOK[item.playbook]}{item.stage ? ` · ${item.stage}` : ''} · round {item.round}{holder ? ` · ${holder}` : ''}</small></span>
    <span className="work-row-meta"><span className={`work-state ${item.state}`}>{item.pending ? PENDING[item.pending.kind] : STATE[item.state]}{item.paused ? ' · paused' : ''}</span>
      <small>{item.lastResult ?? 'No result yet'} · {minutes(item.used.seconds)}{item.used.costUsd ? ` · $${item.used.costUsd.toFixed(2)}` : ''}</small></span>
  </button>;
}

/** The room's Work panel: its work items and New work. */
export function RoomWork({room, participants, openRoomMessage}: {room: Room; participants: RoomParticipant[]; openRoomMessage?: () => void}) {
  const [items, reload] = useWork(`/v1/rooms/${room.id}/work`);
  const [view, setView] = useState<'list' | 'new' | string>('list');
  const names = new Map(participants.map(p => [p.id, p.displayName]));
  if (view === 'new') return <NewWork room={room} participants={participants} cancel={() => setView('list')} created={id => { void reload(); setView(id); }}/>;
  if (view !== 'list') return <WorkItemDetail id={view} participants={participants} back={() => { void reload(); setView('list'); }} {...openRoomMessage ? {openRoom: openRoomMessage} : {}}/>;
  return <div className="work-panel">
    <div className="work-panel-head"><p className="muted">One brief, carried between a maker and a reviewer until it is ready for you.</p>
      {room.mode === 'collaborative' && room.status === 'active' && <button className="primary" onClick={() => setView('new')}>New work</button>}</div>
    {room.mode !== 'collaborative' && <p className="notice">Work items need a collaborative room.</p>}
    {items === null ? <p className="muted">Loading…</p> : items.length === 0 ? <p className="muted">No work items in this room yet.</p>
      : <div className="work-list">{items.map(item => <WorkRow key={item.id} item={item} names={names} open={() => setView(item.id)}/>)}</div>}
  </div>;
}

/** The workspace Work page, waiting-for-you first. */
export function WorkPage({rooms, close, openRoom, initialId = null}: {rooms: Room[]; close: () => void; openRoom: (id: string) => void; initialId?: string | null}) {
  const [items] = useWork('/v1/work', 10000);
  const [selected, setSelected] = useState<string | null>(initialId);
  const [participants, setParticipants] = useState<RoomParticipant[]>([]);
  const item = items?.find(i => i.id === selected);
  const roomId = item?.roomId;
  useEffect(() => { if (roomId) void api<RoomParticipant[]>(`/v1/rooms/${roomId}/participants`).then(setParticipants, () => setParticipants([])); }, [roomId]);
  const title = new Map(rooms.map(r => [r.id, r.title]));
  return <section className="governance-page" aria-label="Work">
    <header className="governance-header"><div><div className="eyebrow">YOUR WORKSPACE</div><h1>Work</h1></div><button onClick={close}>Back to rooms</button></header>
    {selected && item ? <WorkItemDetail id={selected} participants={participants} back={() => setSelected(null)} openRoom={() => openRoom(item.roomId)}/> : <>
      <p>Every work item across your rooms. Items waiting for you come first; start new work from a room's Work panel.</p>
      {items === null ? <p className="muted">Loading…</p> : items.length === 0 ? <p className="muted">No work items yet.</p>
        : <div className="work-list">{items.map(i => <div key={i.id}><div className="work-room">{title.get(i.roomId) ?? 'Room'}</div><WorkRow item={i} names={new Map()} open={() => setSelected(i.id)}/></div>)}</div>}
    </>}
  </section>;
}

/** Work items waiting for the owner, for the Inbox. */
export function WorkInbox({openWork}: {openWork: (id: string) => void}) {
  const [items] = useWork('/v1/work', 15000);
  const waiting = (items ?? []).filter(waits);
  if (!waiting.length) return null;
  return <section className="inbox-section"><h2>Work items</h2>
    {waiting.map(item => <div className="inbox-item" key={item.id}><div><strong>{item.title}</strong><p>{item.pending ? `${PENDING[item.pending.kind]}: ${item.pending.detail}` : STATE[item.state]}</p><small className="muted">Waiting since {ago(item.updatedAt)}</small></div><button onClick={() => openWork(item.id)}>Open</button></div>)}
  </section>;
}
export async function workWaitingCount() {
  return (await api<WorkItem[]>('/v1/work').catch(() => [])).filter(waits).length;
}

function NewWork({room, participants, cancel, created}: {room: Room; participants: RoomParticipant[]; cancel: () => void; created: (id: string) => void}) {
  const agents = participants.filter(p => p.enabled);
  const [title, setTitle] = useState(''), [brief, setBrief] = useState(''), [acceptance, setAcceptance] = useState('');
  const [playbook, setPlaybook] = useState<'make_and_review' | 'review'>('make_and_review');
  const [maker, setMaker] = useState(agents[0]?.id ?? ''), [reviewer, setReviewer] = useState(agents[1]?.id ?? ''), [second, setSecond] = useState('');
  const [planFirst, setPlanFirst] = useState(false), [finish, setFinish] = useState('');
  const [rounds, setRounds] = useState(4), [turns, setTurns] = useState(12), [hours, setHours] = useState(3);
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true); setError('');
    try {
      const body = {title, brief, acceptance: acceptance.split('\n').map(s => s.trim()).filter(Boolean), playbook,
        ...(playbook === 'make_and_review' ? {makerId: maker, planFirst, finishInstruction: finish.trim() || null} : {}),
        reviewerIds: [reviewer, ...(playbook === 'review' && second ? [second] : [])], limits: {rounds, turns, seconds: Math.round(hours * 3600)}};
      created((await api<WorkItem>(`/v1/rooms/${room.id}/work`, 'POST', body)).id);
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const pick = (value: string, set: (v: string) => void, exclude: string[], optional = false) => <select value={value} onChange={e => set(e.target.value)} required={!optional}>
    {optional && <option value="">None</option>}
    {agents.filter(a => !exclude.includes(a.id) || a.id === value).map(a => <option key={a.id} value={a.id}>{a.displayName} (@{a.handle})</option>)}
  </select>;
  return <form className="settings-form work-form" onSubmit={e => { e.preventDefault(); void submit(); }}>
    <label>Title<input value={title} onChange={e => setTitle(e.target.value)} maxLength={200} required placeholder="What should get done"/></label>
    <label>Brief<textarea value={brief} onChange={e => setBrief(e.target.value)} maxLength={20000} rows={7} required placeholder="Context, constraints, where the work lives, what good looks like"/></label>
    <label>Acceptance criteria <small>(one per line, optional)</small><textarea value={acceptance} onChange={e => setAcceptance(e.target.value)} rows={3}/></label>
    <fieldset><legend>Playbook</legend>
      <label className="check"><input type="radio" checked={playbook === 'make_and_review'} onChange={() => setPlaybook('make_and_review')}/> Make and review: a maker works, a reviewer checks, until approved</label>
      <label className="check"><input type="radio" checked={playbook === 'review'} onChange={() => setPlaybook('review')}/> Review: one or two reviewers check existing work</label>
    </fieldset>
    {playbook === 'make_and_review' && <label>Maker{pick(maker, setMaker, [reviewer])}</label>}
    <label>Reviewer{pick(reviewer, setReviewer, [maker, second].filter(Boolean))}</label>
    {playbook === 'review' && <label>Second reviewer <small>(optional)</small>{pick(second, setSecond, [reviewer], true)}</label>}
    {playbook === 'make_and_review' && <>
      <label className="check"><input type="checkbox" checked={planFirst} onChange={e => setPlanFirst(e.target.checked)}/> Ask the maker for a plan first, and wait for my approval</label>
      <label>Finish instruction <small>(optional, carried out by the maker after you accept)</small><input value={finish} onChange={e => setFinish(e.target.value)} maxLength={2000} placeholder="For example: open a pull request"/></label>
    </>}
    <fieldset className="work-limits"><legend>Limits</legend>
      <label>Review rounds<input type="number" min={1} max={12} value={rounds} onChange={e => setRounds(Number(e.target.value))}/></label>
      <label>Turns<input type="number" min={1} max={40} value={turns} onChange={e => setTurns(Number(e.target.value))}/></label>
      <label>Execution hours<input type="number" min={0.1} max={24} step="any" value={hours} onChange={e => setHours(Number(e.target.value))}/></label>
    </fieldset>
    <p className="muted">Each agent keeps its own tools and permissions. Agents need a connector from Synauta 0.4 or later.</p>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="form-actions"><button type="button" onClick={cancel}>Cancel</button><button className="primary" disabled={busy || agents.length < (playbook === 'review' ? 1 : 2)}>{busy ? 'Starting…' : 'Start work'}</button></div>
  </form>;
}

function ResultView({result}: {result: TurnResultInput}) {
  switch (result.type) {
    case 'plan': return <div className="work-result"><strong>Plan</strong><p className="pre">{result.plan}</p></div>;
    case 'ready_for_review': return <div className="work-result"><strong>Ready for review</strong><p className="pre">{result.summary}</p>{result.checks && <p className="muted pre">Checked: {result.checks}</p>}<Outputs outputs={result.outputs}/></div>;
    case 'verdict': return <div className="work-result"><strong>{result.verdict === 'approve' ? 'Approved' : 'Changes requested'}</strong><p className="pre">{result.summary}</p>
      {result.findings.length > 0 && <ul className="findings">{result.findings.map((f, i) => <li key={i}><span className={`severity ${f.severity}`}>{f.severity}</span>{f.location && <code>{f.location}</code>} {f.description}{f.repeated && <em> (repeated)</em>}</li>)}</ul>}<Outputs outputs={result.outputs}/></div>;
    case 'blocked': return <div className="work-result"><strong>Blocked</strong><p className="pre">{result.reason}</p><p className="muted pre">Needed: {result.needed}</p></div>;
    case 'question': return <div className="work-result"><strong>Question</strong><p className="pre">{result.question}</p>{result.options.length > 0 && <ol>{result.options.map(o => <li key={o}>{o}</li>)}</ol>}</div>;
  }
}
function Outputs({outputs}: {outputs: Extract<TurnResultInput, {type: 'ready_for_review'}>['outputs']}) {
  if (!outputs.length) return null;
  return <ul className="outputs">{outputs.map((o, i) => <li key={i}>{o.kind === 'commit' ? <><code>{o.repository}</code>{o.branch ? ` ${o.branch}` : ''} @ <code>{o.commit.slice(0, 12)}</code></> : o.kind === 'attachment' ? <a href={`/v1/attachments/${o.attachmentId}`}>Attached file</a> : <a href={o.url} target="_blank" rel="noopener noreferrer">{o.label ?? o.url}</a>}</li>)}</ul>;
}

export function WorkItemDetail({id, participants, back, openRoom}: {id: string; participants: RoomParticipant[]; back: () => void; openRoom?: () => void}) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [note, setNote] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [extend, setExtend] = useState<{rounds: number; turns: number; hours: number} | null>(null);
  const [reassign, setReassign] = useState<{role: 'maker' | 'reviewer'; participantId: string; previousId?: string} | null>(null);
  const load = useCallback(async () => setDetail(await api<Detail>(`/v1/work/${id}`)), [id]);
  useEffect(() => { void load().catch(e => setError(errorText(e))); const t = setInterval(() => void load().catch(() => {}), 4000); return () => clearInterval(t); }, [load]);
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); setError(''); try { await fn(); setNote(''); await load(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } };
  if (!detail) return <div className="work-detail"><button className="text-button" onClick={back}>← Work items</button>{error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>}</div>;
  const {item, turns, events} = detail;
  const name = (pid: string | null) => pid ? participants.find(p => p.id === pid)?.displayName ?? 'Agent' : '';
  const open = !['accepted', 'stopped', 'failed'].includes(item.state);
  const decide = (decision: 'accept' | 'send_back' | 'answer' | 'stop') => act(() => api(`/v1/work/${id}/decision`, 'POST', {decision, note}));
  const pending = item.pending;
  const notes = events.filter(e => e.type === 'note');
  // Reassigning needs an enabled agent in the room that holds no role yet.
  const free = participants.some(p => p.enabled && p.id !== item.makerId && !item.reviewerIds.includes(p.id));
  return <div className="work-detail">
    <div className="work-detail-head"><button className="text-button" onClick={back}>← Work items</button>{openRoom && <button className="text-button" onClick={openRoom}>Open room</button>}</div>
    <h2>{item.title}</h2>
    <p className="muted">{PLAYBOOK[item.playbook]} · {STATE[item.state]}{item.paused ? ' · paused' : ''}{item.stage ? ` · ${item.stage}, round ${item.round}` : ''}{item.currentParticipantId ? ` · ${name(item.currentParticipantId)}` : ''}</p>
    <p className="muted">Maker {name(item.makerId) || '—'} · Reviewer{item.reviewerIds.length > 1 ? 's' : ''} {item.reviewerIds.map(name).join(', ')} · Used {item.used.turns}/{item.limits.turns} turns, {minutes(item.used.seconds)} of {minutes(item.limits.seconds)}{item.used.costUsd ? `, $${item.used.costUsd.toFixed(2)}` : ''}</p>
    {error && <p className="error" role="alert">{error}</p>}
    {(pending || item.state === 'ready_for_you') && <div className="work-gate">
      <strong>{pending ? PENDING[pending.kind] : 'Ready for you'}</strong>{pending && <p className="pre">{pending.detail}</p>}
      {pending?.kind === 'approval_pending' ? <p className="muted">Answer it in the Inbox; the turn continues afterwards.</p> : <>
        <textarea value={note} onChange={e => setNote(e.target.value)} rows={3} maxLength={6000} placeholder={pending?.kind === 'question' ? 'Your answer' : 'A note for the agents (needed to send back)'}/>
        <div className="form-actions">
          {pending?.kind === 'approve_plan' ? <><button className="primary" disabled={busy} onClick={() => void decide('accept')}>Approve plan</button><button disabled={busy || !note.trim()} onClick={() => void decide('send_back')}>Send back</button></>
            : item.state === 'ready_for_you' ? <><button className="primary" disabled={busy} onClick={() => void decide('accept')}>Accept{item.finishInstruction ? ' and finish' : ''}</button><button disabled={busy || !note.trim()} onClick={() => void decide('send_back')}>Send back</button></>
            : pending?.kind === 'limit' ? <><button className="primary" disabled={busy} onClick={() => setExtend({rounds: item.limits.rounds + 2, turns: Math.min(40, item.limits.turns + 6), hours: Math.min(24, item.limits.seconds / 3600 + 1)})}>Extend…</button><button disabled={busy} onClick={() => void decide('accept')}>Accept as is</button></>
            : <><button className="primary" disabled={busy} onClick={() => void decide('answer')}>{pending?.kind === 'turn_failed' ? 'Run the turn again' : 'Answer and continue'}</button><button disabled={busy} onClick={() => void decide('accept')}>Accept as is</button></>}
          <button className="danger-outline" disabled={busy} onClick={() => void decide('stop')}>Stop</button>
        </div></>}
    </div>}
    {extend && <form className="work-gate" onSubmit={e => { e.preventDefault(); void act(() => api(`/v1/work/${id}/extend`, 'POST', {rounds: extend.rounds, turns: extend.turns, seconds: Math.round(extend.hours * 3600)})).then(() => setExtend(null)); }}>
      <strong>Extend limits</strong>
      <div className="work-limits"><label>Rounds<input type="number" min={1} max={12} value={extend.rounds} onChange={e => setExtend({...extend, rounds: Number(e.target.value)})}/></label>
        <label>Turns<input type="number" min={1} max={40} value={extend.turns} onChange={e => setExtend({...extend, turns: Number(e.target.value)})}/></label>
        <label>Hours<input type="number" min={0.1} max={24} step="any" value={extend.hours} onChange={e => setExtend({...extend, hours: Number(e.target.value)})}/></label></div>
      <div className="form-actions"><button type="button" onClick={() => setExtend(null)}>Cancel</button><button className="primary" disabled={busy}>Extend</button></div>
    </form>}
    {reassign && <form className="work-gate" onSubmit={e => { e.preventDefault(); void act(() => api(`/v1/work/${id}/reassign`, 'POST', reassign)).then(() => setReassign(null)); }}>
      <strong>Reassign the {reassign.role}</strong>
      <select value={reassign.participantId} onChange={e => setReassign({...reassign, participantId: e.target.value})}>{participants.filter(p => p.enabled && p.id !== item.makerId && !item.reviewerIds.includes(p.id)).map(p => <option key={p.id} value={p.id}>{p.displayName} (@{p.handle})</option>)}</select>
      <div className="form-actions"><button type="button" onClick={() => setReassign(null)}>Cancel</button><button className="primary" disabled={busy || !reassign.participantId}>Reassign</button></div>
    </form>}
    {open && !extend && !reassign && <div className="work-actions">
      <button disabled={busy} onClick={() => void act(() => api(`/v1/work/${id}/control`, 'POST', {paused: !item.paused}))}>{item.paused ? 'Resume' : 'Pause'}</button>
      <button disabled={busy} onClick={() => setExtend({rounds: item.limits.rounds, turns: item.limits.turns, hours: item.limits.seconds / 3600})}>Extend</button>
      {free && item.makerId && <button disabled={busy} onClick={() => { const free = participants.find(p => p.enabled && p.id !== item.makerId && !item.reviewerIds.includes(p.id)); setReassign({role: 'maker', participantId: free?.id ?? ''}); }}>Reassign maker</button>}
      {free && <button disabled={busy} onClick={() => { const free = participants.find(p => p.enabled && p.id !== item.makerId && !item.reviewerIds.includes(p.id)); setReassign({role: 'reviewer', participantId: free?.id ?? '', previousId: item.reviewerIds[0]!}); }}>Reassign reviewer</button>}
      {!(pending || item.state === 'ready_for_you') && <button className="danger-outline" disabled={busy} onClick={() => void decide('stop')}>Stop</button>}
    </div>}
    {open && !(pending || item.state === 'ready_for_you') && <form className="work-note" onSubmit={e => { e.preventDefault(); void act(() => api(`/v1/work/${id}/notes`, 'POST', {note})); }}>
      <textarea value={note} onChange={e => setNote(e.target.value)} rows={2} maxLength={6000} placeholder="Add a note for the next turn"/><button disabled={busy || !note.trim()}>Add note</button>
    </form>}
    <details className="work-brief" open={turns.length === 0}><summary>Brief</summary><p className="pre">{item.brief}</p>
      {item.acceptance.length > 0 && <><strong>Acceptance criteria</strong><ul>{item.acceptance.map(a => <li key={a}>{a}</li>)}</ul></>}
      {item.finishInstruction && <p><strong>Finish instruction:</strong> {item.finishInstruction}</p>}</details>
    {notes.length > 0 && <div className="work-notes"><strong>Notes</strong>{notes.map(n => <p key={n.id} className="pre">{String(n.detail.note ?? '')} <small className="muted">{ago(n.createdAt)}</small></p>)}</div>}
    <ol className="work-timeline">{turns.slice().reverse().map(turn => <li key={turn.id} className={turn.state}>
      <div className="work-turn-head"><strong>{turn.stage} · round {turn.round}</strong><span>{name(turn.participantId)} ({turn.role})</span><span className="muted">{turn.state === 'open' ? 'in progress' : turn.state}{turn.reason ? `: ${turn.reason.replaceAll('_', ' ')}` : ''}{turn.finishedAt ? ` · ${minutes((Date.parse(turn.finishedAt) - Date.parse(turn.createdAt)) / 1000)}` : ''}</span></div>
      {turn.result && <ResultView result={turn.result}/>}
    </li>)}</ol>
  </div>;
}
