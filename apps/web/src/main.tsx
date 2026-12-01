import { StrictMode, useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { DEFAULT_ROOM_LIMITS } from '@synauta/contracts/defaults';
import type { Attachment, Chain, Limits, Message, Model, Room, RoomParticipant, Run, RunnerInfo } from '@synauta/contracts';
import { api, ApiError, errorText, request, setCsrf } from './api.js';
import { InstallApp, NetworkStatus } from './install.js';
import { AttachmentList, saveBlob } from './attachments.js';
import { RunnerSettings } from './runners.js';
import { Login, Passkeys } from './auth.js';
import { Notifications, PushSync } from './notifications.js';
import { signOutWithPush, notificationRoom } from './push-client.js';
import type { Session } from './auth.js';
import './style.css';

type RoomState = {room: Room; participants: RoomParticipant[]; runs: Run[]; chains: Chain[]};
type Panel = 'room' | 'settings' | 'models' | 'participant' | 'security' | 'runners' | 'notifications' | null;
const time = (date: string) => new Date(date).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
const label = (value: string) => value.replaceAll('_', ' ');
function Mark() { return <svg className="mark" viewBox="0 0 32 32" aria-hidden="true"><path d="M5 7h10v10H5zM17 15h10v10H17z" fill="currentColor"/><path d="M17 7h10v6H17zM5 19h10v6H5z" fill="currentColor" opacity=".4"/></svg>; }
function Modal({title, close, children}: {title: string; close: () => void; children: ReactNode}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className="modal" aria-label={title} onCancel={close}><header><h2>{title}</h2><button className="icon-button" aria-label="Close dialog" onClick={close}>×</button></header>{children}</dialog>;
}
function Markdown({text}: {text: string}) {
  return <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{img: ({alt}) => <span className="muted">[Image: {alt ?? 'attachment'}]</span>, a: ({href, children}) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>}}>{text}</ReactMarkdown>;
}

function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [providers, setProviders] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [state, setState] = useState<RoomState | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [connection, setConnection] = useState<'connecting' | 'live' | 'reconnecting'>('connecting');
  const [panel, setPanel] = useState<Panel>(null);
  const [runDetails, setRunDetails] = useState<Run | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const [draftFiles, setDraftFiles] = useState<Record<string, Attachment[]>>({});
  const [uploading, setUploading] = useState(false);
  const draftRevision = useRef(0);
  const picker = useRef<HTMLInputElement>(null); const camera = useRef<HTMLInputElement>(null);
  const [caret, setCaret] = useState(0);
  const [pending, setPending] = useState<{room: string; key: string; body: string; attachmentIds: string[]} | null>(null);
  const [search, setSearch] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [mobileRooms, setMobileRooms] = useState(false);
  const [showSeats, setShowSeats] = useState(false);
  const transcript = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const composer = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    void api<Session>('/auth/session').then(async value => { setCsrf(value.csrf); setSession(await api<Session>('/auth/refresh', 'POST')); }).catch(() => {}).finally(() => setAuthLoading(false));
    const expired = () => { setSession(null); setCsrf(''); setError('Your session expired. Sign in to continue.'); };
    window.addEventListener('synauta:unauthorized', expired);
    return () => window.removeEventListener('synauta:unauthorized', expired);
  }, []);
  useEffect(() => {
    const open = () => { const id = notificationRoom(window.location.hash); if (id) { setSelected(id); setMobileRooms(false); } };
    const message = (event: MessageEvent<unknown>) => {
      const data = event.data;
      if (data && typeof data === 'object' && 'type' in data && data.type === 'synauta:open-room' && 'roomId' in data && typeof data.roomId === 'string' && notificationRoom('#room=' + data.roomId)) { setSelected(data.roomId); setMobileRooms(false); window.location.hash = 'room=' + data.roomId; }
    };
    window.addEventListener('hashchange', open); navigator.serviceWorker?.addEventListener('message', message);
    return () => { window.removeEventListener('hashchange', open); navigator.serviceWorker?.removeEventListener('message', message); };
  }, []);
  async function refresh() {
    const [newRooms, newModels, refs] = await Promise.all([api<Room[]>('/v1/rooms'), api<Model[]>('/v1/models'), api<string[]>('/v1/providers')]);
    setRooms(newRooms); setModels(newModels); setProviders(refs);
    const target = notificationRoom(window.location.hash);
    setSelected(current => target && newRooms.some(room => room.id === target) ? target : current ?? newRooms.find(room => room.status === 'active')?.id ?? newRooms[0]?.id ?? null);
  }
  useEffect(() => { if (session) void refresh().catch(e => setError(errorText(e))); }, [session]);
  useEffect(() => {
    if (!session) return;
    const renew = () => { if (document.visibilityState === 'visible') void api<Session>('/auth/refresh', 'POST').catch(e => { if (e instanceof ApiError && e.status === 401) { setSession(null); setCsrf(''); } }); };
    const timer = window.setInterval(renew, 4 * 60 * 1000);
    document.addEventListener('visibilitychange', renew);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', renew); };
  }, [session]);
  useEffect(() => {
    setState(null); setMessages([]); setDrafts({}); stickToBottom.current = true;
    if (!selected || !session) return;
    setConnection('connecting');
    const source = new EventSource(`/v1/rooms/${selected}/events?after=0`);
    source.addEventListener('connected', () => setConnection('live'));
    source.addEventListener('messages', event => {
      const incoming = JSON.parse((event as MessageEvent<string>).data) as Message[];
      setMessages(previous => [...new Map([...previous, ...incoming].map(message => [message.id, message])).values()].sort((a, b) => a.seq - b.seq));
    });
    source.addEventListener('state', event => {
      const value = JSON.parse((event as MessageEvent<string>).data) as RoomState;
      setState(value);
      setRooms(previous => previous.map(room => room.id === value.room.id ? value.room : room));
      setDrafts(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => value.runs.some(run => run.id === id && run.status === 'running'))));
    });
    source.addEventListener('draft', event => { const draft = JSON.parse((event as MessageEvent<string>).data) as {runId: string; text: string}; setDrafts(previous => ({...previous, [draft.runId]: draft.text})); });
    source.onerror = () => {
      setConnection('reconnecting');
      void api<Session>('/auth/session').catch(e => { if (e instanceof ApiError && e.status === 401) { source.close(); setSession(null); setCsrf(''); } });
    };
    return () => source.close();
  }, [selected, session]);
  useEffect(() => { if (stickToBottom.current && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight; }, [messages, drafts]);

  async function action(fn: () => Promise<unknown>) {
    setError(''); setBusy(true);
    try { await fn(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  useEffect(() => {
    if (!selected || !session) return;
    const roomId = selected; const revision = draftRevision.current; let cancelled = false;
    void api<Attachment[]>(`/v1/rooms/${roomId}/attachments`).then(files => { if (!cancelled && revision === draftRevision.current) setDraftFiles(previous => ({...previous, [roomId]: files})); }).catch(e => { if (!cancelled) setError(errorText(e)); });
    return () => { cancelled = true; };
  }, [selected, session]);
  async function uploadFiles(chosen: File[]) {
    if (!selected || pending || busy || uploading || room?.status === 'archived' || !chosen.length) return;
    const roomId = selected; const remaining = 8 - (draftFiles[roomId]?.length ?? 0);
    if (chosen.length > remaining) { setError('A message can include up to eight attachments.'); return; }
    if (chosen.some(file => file.size > (room?.limits.maxAttachmentMb ?? 20) * 1024 * 1024)) { setError(`Each attachment must be at most ${room?.limits.maxAttachmentMb ?? 20} MB.`); return; }
    draftRevision.current++; setUploading(true); setError('');
    try { for (const file of chosen) {
      const saved = await api<Attachment>(`/v1/rooms/${roomId}/attachments`, 'POST', file);
      setDraftFiles(previous => ({...previous, [roomId]: [...(previous[roomId] ?? []), saved]}));
    } } catch (e) { setError(errorText(e)); } finally { setUploading(false); }
  }
  async function send(event?: FormEvent) {
    event?.preventDefault();
    if (!selected || busy || uploading || (!pending && !text.trim() && !draftFiles[selected]?.length)) return;
    const submission = pending ?? {room: selected, body: text.trim(), attachmentIds: (draftFiles[selected] ?? []).map(file => file.id), key: crypto.randomUUID()};
    draftRevision.current++; setPending(submission); setBusy(true); setError('');
    try {
      await api(`/v1/rooms/${submission.room}/messages`, 'POST', {body: submission.body, attachmentIds: submission.attachmentIds}, submission.key);
      setDraftFiles(previous => ({...previous, [submission.room]: []})); setPending(null); setText(''); setCaret(0); stickToBottom.current = true;
    } catch (e) {
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) { setPending(null); setError(errorText(e)); }
      else setError('Send status is unknown. Retry the saved message with the same request key to avoid duplicate replies.');
    } finally { setBusy(false); }
  }
  function mention(handle: string) {
    const prefix = text.slice(0, caret); const start = prefix.lastIndexOf('@');
    const next = `${prefix.slice(0, start)}@${handle} ${text.slice(caret)}`;
    setText(next); const position = start + handle.length + 2; setCaret(position);
    requestAnimationFrame(() => { composer.current?.focus(); composer.current?.setSelectionRange(position, position); });
  }
  async function exportRoom() {
    if (!selected) return;
    const response = await request(`/v1/rooms/${selected}/export`);
    saveBlob(await response.blob(), /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')?.[1] ?? 'room.md');
  }
  if (authLoading) return <main className="login-screen"><Mark/><p>Opening your workspace…</p></main>;
  if (!session) return <main className="login-screen"><section className="login-card"><div className="brand"><Mark/><span>Synauta</span></div><h1>Think together.<br/>Keep the conversation.</h1><p className="muted">A shared room for your questions and independent perspectives.</p><Login onLogin={value => { setCsrf(value.csrf); setSession(value); setError(''); }}/>{error && <p role="alert" className="error">{error}</p>}<p className="login-foot">Your workspace. Your models. Your conversation.</p></section><div className="login-art" aria-hidden="true"><div className="orbit orbit-one"/><div className="orbit orbit-two"/><div className="orbit orbit-three"/><span>Different minds.<br/>One shared context.</span></div></main>;

  const room = state?.room;
  const active = state?.runs.filter(run => run.status === 'running' || run.status === 'queued') ?? [];
  const pausedChains = state?.chains.filter(chain => chain.status === 'paused') ?? [];
  const fragment = /(?:^|\s)@([a-z0-9_-]*)$/.exec(text.slice(0, caret));
  const suggestions = fragment ? ['all', ...(state?.participants.filter(p => p.enabled).map(p => p.handle) ?? [])].filter(handle => handle.startsWith(fragment[1] ?? '')) : [];
  const filtered = rooms.filter(item => (showArchived || item.status === 'active') && item.title.toLowerCase().includes(search.toLowerCase()));
  return <div className="workspace">
    <aside className={`sidebar ${mobileRooms ? 'mobile-open' : ''}`}>
      <div className="brand"><Mark/><span>Synauta</span><button className="mobile-only icon-button" aria-label="Close rooms" onClick={() => setMobileRooms(false)}>×</button></div>
      <div className="workspace-label">YOUR WORKSPACE</div>
      <button className="primary new-room" onClick={() => setPanel('room')}>+ New room</button>
      <label className="search"><span className="sr-only">Find a room</span><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Find a room"/></label>
      <div className="sidebar-heading"><span>Rooms</span><button className="text-button" onClick={() => void action(refresh)}>Refresh</button></div>
      <nav aria-label="Rooms">{filtered.map(item => <button key={item.id} className={`room-link ${item.id === selected ? 'selected' : ''}`} onClick={() => { setSelected(item.id); window.location.hash = 'room=' + item.id; setMobileRooms(false); }}><span className="room-symbol">#</span><span>{item.title}<small>{item.status === 'archived' ? 'Archived' : item.paused ? 'Paused' : item.mode === 'collaborative' ? 'Collaborative' : 'Human-led'}</small></span></button>)}{!filtered.length && <p className="sidebar-empty">Your next conversation starts here.</p>}</nav>
      <div className="sidebar-bottom"><PushSync/><InstallApp/><button className="sidebar-tool" onClick={() => setPanel('notifications')}>Notifications</button><label className="check"><input type="checkbox" checked={showArchived} onChange={event => setShowArchived(event.target.checked)}/> Show archived</label><button className="sidebar-tool" onClick={() => setPanel('models')}>Model library <span>{models.length}</span></button><button className="sidebar-tool" onClick={() => setPanel('runners')}>Runners and agents</button><button className="sidebar-tool" onClick={() => setPanel('security')}>Passkeys</button><div className="owner"><span className="avatar owner-avatar">Y</span><span>You<small>Workspace owner</small></span><button className="text-button" onClick={() => void action(async () => { const removed = await signOutWithPush(); setSession(null); setCsrf(''); if (!removed) setError('Signed out. Notification cleanup was incomplete; turn off notifications in your browser settings.'); })}>Sign out</button></div></div>
    </aside>
    <main className="room-main">
      <header className="room-header"><button className="mobile-only icon-button" aria-label="Open rooms" onClick={() => setMobileRooms(true)}>☰</button><div><div className="eyebrow">SHARED CONVERSATION</div><h1>{room?.title ?? (selected ? 'Opening room…' : 'A place to think together')}</h1></div><div className="header-actions">{room && <><span className={`connection ${connection}`} role="status">{connection === 'live' ? 'Live' : connection === 'connecting' ? 'Connecting' : 'Reconnecting'}</span><button onClick={() => void action(exportRoom)} disabled={busy}>Export</button><button onClick={() => setPanel('settings')}>Room settings</button><button className="seats-toggle" onClick={() => setShowSeats(!showSeats)}>Participants</button></>}</div></header>
      {error && <div className="notice error-notice" role="alert"><span>{error}</span><button className="text-button" onClick={() => setError('')}>Dismiss</button></div>}
      {!selected ? <section className="welcome"><div className="welcome-glyph"><Mark/></div><div className="eyebrow">MAKE ROOM FOR ANOTHER PERSPECTIVE</div><h2>Start with a question.<br/>Build on each answer.</h2><p>Create a room, bring in your models, and let the conversation stay in one place.</p><button className="primary" onClick={() => setPanel('room')}>Create your first room</button></section> : <>
        {room && <div className="room-toolbar"><span className={`mode-chip ${room.mode}`}>{room.mode === 'collaborative' ? 'Collaborative' : 'Human-led'}</span><span className="muted">{state?.participants.filter(p => p.enabled).length ?? 0} participants</span><div className="spacer"/>{room.status === 'archived' ? <span>Archived room</span> : <button className="text-button" disabled={busy} onClick={() => void action(async () => { await api(`/v1/rooms/${room.id}`, 'PATCH', {paused: !room.paused}); })}>{room.paused ? 'Resume room' : 'Pause room'}</button>}{active.length > 0 && <button className="danger-outline" disabled={busy} onClick={() => void action(async () => { for (const chain of new Set(active.map(run => run.chainId))) await api(`/v1/rooms/${selected}/chains/${chain}/stop`, 'POST'); })}>Stop replies</button>}</div>}
        {room?.paused && <div className="notice pause-notice">Room paused. The current reply can finish; queued replies will wait.</div>}
        {pausedChains.map(chain => <div className="notice pause-notice" key={chain.id}><div><strong>Conversation limit reached</strong><span>{label(chain.reason ?? 'limit reached')} · {chain.invocations} calls · {chain.followups} follow-ups</span></div><button disabled={busy} onClick={() => void action(async () => { await api(`/v1/rooms/${selected}/chains/${chain.id}/continue`, 'POST', undefined, crypto.randomUUID()); })}>Continue with new allowance</button><button className="text-button" disabled={busy} onClick={() => void action(async () => { await api(`/v1/rooms/${selected}/chains/${chain.id}/stop`, 'POST'); })}>Stop chain</button></div>)}
        <NetworkStatus/><div className="transcript" ref={transcript} onScroll={() => { const element = transcript.current; if (element) stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 120; }} aria-label="Conversation transcript">
          <div className="transcript-inner"><div className="room-intro"><span className="intro-hash">#</span><h2>{room?.title ?? 'Your conversation'}</h2><p>Everyone here shares the same conversation. Start a reply with a mention.</p></div>
          {messages.map(message => <article key={message.id} className={`message ${message.authorKind}`} id={`message-${message.seq}`}><div className={`avatar ${message.authorKind === 'human' ? 'owner-avatar' : message.authorKind === 'system' ? 'system-avatar' : 'model-avatar'}`}>{message.authorKind === 'human' ? 'Y' : message.authorKind === 'system' ? '·' : message.author.slice(0, 2).toUpperCase()}</div><div className="message-content"><div className="message-meta"><strong>{message.authorKind === 'human' ? 'You' : state?.participants.find(p => p.handle === message.author)?.displayName ?? message.author}</strong>{message.authorKind === 'participant' && <span className="kind-label">{models.find(m=>m.id===state?.participants.find(p=>p.handle===message.author)?.modelId)?.kind === 'agent' ? 'AGENT' : 'MODEL'}</span>}<time dateTime={message.createdAt}>{time(message.createdAt)}</time><a href={`#message-${message.seq}`} className="message-number" title={message.id}>#{message.seq}</a>{message.late && <span className="late-badge">Late reply</span>}{message.runId && <button className="text-button run-link" onClick={() => void action(async () => setRunDetails(await api<Run>(`/v1/runs/${message.runId}`)))}>Run details</button>}</div><div className="markdown"><Markdown text={message.body}/></div><AttachmentList files={message.attachments ?? []}/></div></article>)}
          {active.filter(run => run.status === 'running').map(run => <article className="message participant streaming" key={run.id}><div className="avatar model-avatar">{state?.participants.find(p => p.id === run.participantId)?.handle.slice(0, 2).toUpperCase()}</div><div className="message-content"><div className="message-meta"><strong>{state?.participants.find(p => p.id === run.participantId)?.displayName}</strong><span className="thinking">{run.cancelRequested ? 'Stopping…' : 'Replying…'}</span><button className="text-button" disabled={busy} onClick={() => void action(async () => { await api(`/v1/runs/${run.id}/stop`, 'POST'); })}>Stop</button></div><div className="markdown">{drafts[run.id] ? <Markdown text={drafts[run.id]!}/> : <span className="typing" aria-label="Waiting for reply"><i/><i/><i/></span>}</div></div></article>)}
          </div>
        </div>
        <form className="composer-wrap" onSubmit={event => void send(event)} onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }} onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); void uploadFiles(Array.from(event.dataTransfer.files)); } }}><div className="composer-box">
          {suggestions.length > 0 && !pending && <div className="mentions" role="listbox" aria-label="Mention suggestions">{suggestions.map(handle => <button type="button" key={handle} role="option" aria-selected="false" onClick={() => mention(handle)}><strong>@{handle}</strong><span>{handle === 'all' ? 'Everyone, in room order' : state?.participants.find(p => p.handle === handle)?.displayName}</span></button>)}</div>}
          <div className="attachment-capabilities">{(draftFiles[selected]?.length ?? 0) > 0 && state?.participants.filter(seat => seat.enabled).map(seat => { const model = models.find(model => model.id === seat.modelId); return <span key={seat.id}>@{seat.handle}: {model?.imageInput ? 'can view images' : 'cannot view images'} · {model?.fileInput ? 'can read text files' : 'cannot read files'}</span>; })}</div><div className="draft-attachments">{(draftFiles[selected] ?? []).map(file => <span key={file.id}>{file.filename}<button type="button" disabled={busy || !!pending || uploading} aria-label={`Remove ${file.filename}`} onClick={() => void action(async () => { draftRevision.current++; await api(`/v1/attachments/${file.id}`, 'DELETE'); setDraftFiles(previous => ({...previous, [selected]: (previous[selected] ?? []).filter(item => item.id !== file.id)})); })}>×</button></span>)}</div>
          <label className="sr-only" htmlFor="composer">Message</label><textarea ref={composer} id="composer" onPaste={event => { const images = Array.from(event.clipboardData.files); if (images.length) { event.preventDefault(); void uploadFiles(images); } }} value={text} disabled={Boolean(pending) || room?.status === 'archived'} onChange={event => { setText(event.target.value); setCaret(event.target.selectionStart); }} onSelect={event => setCaret(event.currentTarget.selectionStart)} onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); } }} placeholder="Ask a question, share a thought, or mention @someone…" maxLength={16000}/>
          <div className="attachment-controls"><input className="sr-only" ref={picker} type="file" multiple aria-label="Choose attachments" onChange={event => { void uploadFiles(Array.from(event.target.files ?? [])); event.target.value = ''; }}/><input className="sr-only" ref={camera} type="file" accept="image/*" capture="environment" aria-label="Take a photo" onChange={event => { void uploadFiles(Array.from(event.target.files ?? [])); event.target.value = ''; }}/><button type="button" disabled={busy || !!pending || uploading || room?.status === 'archived'} onClick={() => picker.current?.click()}>Attach files</button><button type="button" disabled={busy || !!pending || uploading || room?.status === 'archived'} onClick={() => camera.current?.click()}>Camera</button><button type="button" disabled={busy || !!pending || uploading} onClick={() => void action(async () => { const revision = ++draftRevision.current; const files = await api<Attachment[]>(`/v1/rooms/${selected}/attachments`); if (revision === draftRevision.current) setDraftFiles(previous => ({...previous, [selected]: files})); })}>Recover uploads</button><small>{uploading ? 'Uploading…' : `Up to ${room?.limits.maxAttachmentMb ?? 20} MB each · paste or drop files`}</small></div>
          <div className="composer-footer"><span>{pending ? `Saved message for ${rooms.find(item => item.id === pending.room)?.title ?? 'another room'}. Retry uses its original destination.` : 'Use @all for a reply from each participant.'}</span><button className="primary" type="submit" disabled={busy || uploading || (!pending && !text.trim() && !draftFiles[selected]?.length) || room?.status === 'archived'}>{busy ? 'Sending…' : pending ? 'Retry saved message' : 'Send message'}</button></div>
        </div><div className="composer-hint"><span>{active.filter(run => run.status === 'queued').length ? `${active.filter(run => run.status === 'queued').length} replies queued` : 'A message without mentions is saved as a note.'}</span><span>⌘ / Ctrl + Enter to send</span></div></form>
      </>}
    </main>
    {selected && <aside className={`participants-panel ${showSeats ? 'mobile-open' : ''}`}><header><h2>In this room <span>{state?.participants.length ?? 0}</span></h2><button className="icon-button seats-close" aria-label="Close participants" onClick={() => setShowSeats(false)}>×</button></header><p className="muted">Independent perspectives.<br/>One shared conversation.</p><div className="seat-list"><div className="seat"><span className="avatar owner-avatar">Y</span><div><strong>You</strong><small>Workspace owner</small></div></div>{state?.participants.map((participant, index) => { const latest = state.runs.find(run => run.participantId === participant.id); return <div className={`seat ${!participant.enabled ? 'disabled' : ''}`} key={participant.id}><span className="avatar model-avatar">{participant.handle.slice(0, 2).toUpperCase()}</span><div><strong>{participant.displayName}</strong><small>@{participant.handle}</small><span className={`seat-status ${latest?.status ?? ''}`}>{!participant.enabled ? 'Disabled' : !participant.available ? 'Unavailable' : latest?.status === 'running' ? 'Replying' : latest?.status === 'queued' ? 'Queued' : latest?.status === 'failed' || latest?.status === 'interrupted' ? label(latest.status) : 'Ready'}</span><div className="seat-actions"><button className="text-button" disabled={busy} onClick={() => void action(async () => { await api(`/v1/rooms/${selected}/participants/${participant.id}`, 'PATCH', {enabled: !participant.enabled}); })}>{participant.enabled ? 'Disable' : 'Enable'}</button><button className="text-button" disabled={busy || index === 0} onClick={() => void action(async () => { const previous = state.participants[index - 1]; if (previous) { await api(`/v1/rooms/${selected}/participants/${participant.id}`, 'PATCH', {position: Math.max(0, previous.position - 1)}); await api(`/v1/rooms/${selected}/participants/${previous.id}`, 'PATCH', {position: participant.position + 1}); } })}>Move earlier</button></div></div></div>; })}</div><button className="add-participant" onClick={() => setPanel('participant')} disabled={room?.status === 'archived'}>+ Add participant</button><div className="room-info"><div className="eyebrow">HOW THIS ROOM WORKS</div><p>{room?.mode === 'collaborative' ? 'Participants may invite another response. Follow-ups share a limit, and you can stop the conversation at any time.' : 'You choose who replies. Mention a participant, or use @all to hear from everyone in order.'}</p><dl><div><dt>Follow-ups per allowance</dt><dd>{room?.limits.maxFollowups ?? 3}</dd></div><div><dt>Calls per allowance</dt><dd>{room?.limits.maxInvocations ?? 32}</dd></div><div><dt>Time per reply</dt><dd>{room?.limits.maxRunSeconds ?? 600}s</dd></div><div><dt>Estimated cost allowance</dt><dd>${room?.limits.maxChainCostUsd ?? 2}</dd></div></dl><p className="small-note">Unmetered calls use time and invocation limits. Provider charges may exceed estimates.</p></div></aside>}
    {panel === 'room' && <Modal title="Create a room" close={() => setPanel(null)}><RoomForm save={async value => { const created = await api<Room>('/v1/rooms', 'POST', value); await refresh(); setSelected(created.id); setPanel(null); }}/></Modal>}
    {panel === 'settings' && room && <Modal title="Room settings" close={() => setPanel(null)}><RoomForm room={room} save={async value => { await api(`/v1/rooms/${room.id}`, 'PATCH', value); await refresh(); setPanel(null); }}/></Modal>}
    {panel === 'runners' && <Modal title="Runners and agents" close={() => setPanel(null)}><RunnerSettings changed={refresh}/></Modal>}
    {panel === 'notifications' && <Modal title="Notifications" close={() => setPanel(null)}><Notifications/></Modal>}
    {panel === 'security' && <Modal title="Passkeys" close={() => setPanel(null)}><Passkeys/></Modal>}
    {panel === 'models' && <Modal title="Model library" close={() => setPanel(null)}><ModelForm models={models} providers={providers} update={async (id, patch) => { await api(`/v1/models/${id}`, 'PATCH', patch); await refresh(); }} save={async value => { await api('/v1/models', 'POST', value); await refresh(); }}/></Modal>}
    {panel === 'participant' && selected && <Modal title="Add a participant" close={() => setPanel(null)}><ParticipantForm models={models} nextPosition={(state?.participants.at(-1)?.position ?? -10) + 10} save={async value => { await api(`/v1/rooms/${selected}/participants`, 'POST', value); setPanel(null); }} openModels={() => setPanel('models')}/></Modal>}
    {runDetails && <Modal title="Run details" close={() => setRunDetails(null)}><dl className="run-details"><div><dt>Status</dt><dd>{label(runDetails.status)}</dd></div><div><dt>Started</dt><dd>{runDetails.startedAt ? new Date(runDetails.startedAt).toLocaleString() : 'Waiting'}</dd></div><div><dt>Duration</dt><dd>{runDetails.startedAt && runDetails.finishedAt ? `${((Date.parse(runDetails.finishedAt) - Date.parse(runDetails.startedAt)) / 1000).toFixed(1)}s` : '—'}</dd></div><div><dt>Input / output tokens</dt><dd>{runDetails.usage?.inputTokens ?? 'unknown'} / {runDetails.usage?.outputTokens ?? 'unknown'}</dd></div><div><dt>Reported cost</dt><dd>{runDetails.usage?.costUsd != null ? `$${runDetails.usage.costUsd.toFixed(6)}` : 'Unmetered'}</dd></div><div><dt>Reserved estimate</dt><dd>{runDetails.reservedCostUsd != null ? `$${runDetails.reservedCostUsd}` : 'Not configured'}</dd></div><div><dt>Context through message</dt><dd>{runDetails.contextUptoSeq ?? 'Not dispatched'}</dd></div><div><dt>Run ID</dt><dd className="mono">{runDetails.id}</dd></div>{runDetails.errorCode && <div><dt>Result</dt><dd>{label(runDetails.errorCode)}</dd></div>}</dl>{['failed','cancelled','interrupted'].includes(runDetails.status) && <div className="modal-actions"><p className="small-note">Retry starts a new invocation and may incur another provider charge.</p><button className="primary" disabled={busy} onClick={() => void action(async () => { await api(`/v1/runs/${runDetails.id}/retry`, 'POST', undefined, crypto.randomUUID()); setRunDetails(null); })}>Retry this participant</button></div>}</Modal>}
  </div>;
}


function RoomForm({room, save}: {room?: Room; save: (value: {title: string; mode: Room['mode']; limits: Limits; repositoryBindingId: string | null; status?: Room['status']}) => Promise<void>}) {
  const [title, setTitle] = useState(room?.title ?? ''); const [mode, setMode] = useState<Room['mode']>(room?.mode ?? 'human_only'); const [limits, setLimits] = useState<Limits>(room?.limits ?? {...DEFAULT_ROOM_LIMITS}); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const [binding, setBinding] = useState(room?.repositoryBindingId ?? ''); const [bindings, setBindings] = useState<{id:string;name:string}[]>([]);
  useEffect(() => { void api<RunnerInfo[]>('/v1/runners').then(runners => setBindings([...new Map(runners.flatMap(r => r.repositoryBindings).map(b => [b.id,b])).values()])).catch(() => {}); }, []);
  const fields: {key: keyof Limits; name: string; min: number; max: number; step?: string}[] = [{key:'maxAttachmentMb',name:'Attachment size (MB)',min:1,max:20},{key:'maxRunSeconds',name:'Seconds per reply',min:1,max:600},{key:'maxChainSeconds',name:'Seconds per allowance',min:1,max:3600},{key:'maxFollowups',name:'Model follow-ups',min:0,max:20},{key:'maxInvocations',name:'Total model calls',min:1,max:100},{key:'maxInputTokens',name:'Input token limit',min:4096,max:200000},{key:'maxOutputTokens',name:'Output token limit',min:1,max:16000},{key:'maxChainCostUsd',name:'Cost allowance (USD)',min:0.000001,max:100,step:'any'}];
  async function submit(status?: Room['status']) { setBusy(true); setError(''); try { await save({title,mode,limits,repositoryBindingId:binding || null,...(status ? {status} : {})}); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } }
  return <form onSubmit={event => { event.preventDefault(); void submit(); }} className="settings-form"><label>Room name<input value={title} onChange={event => setTitle(event.target.value)} required maxLength={200} autoFocus placeholder="A question worth exploring"/></label><label>Conversation mode<select value={mode} onChange={event => setMode(event.target.value as Room['mode'])}><option value="human_only">Human-led — you choose who replies</option><option value="collaborative">Collaborative — bounded model follow-ups</option></select></label><label>Repository snapshot<select value={binding} onChange={event => setBinding(event.target.value)}><option value="">No repository</option>{binding && !bindings.some(b => b.id === binding) && <option value={binding}>Unavailable binding</option>}{bindings.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label><p className="small-note">Agents can inspect the bound repository’s latest committed revision. Uncommitted changes are excluded. Repository content may be sent to the configured model provider and stored in this room’s transcript.</p><details open={Boolean(room)}><summary>Conversation limits</summary><p className="small-note">Limits apply to each human-started chain. Continue grants another allowance. Tighter limits apply immediately and may stop an active reply. Higher limits apply to new chains and explicit continuations.</p><div className="field-grid">{fields.map(field => <label key={field.key}>{field.name}<input type="number" min={field.min} max={field.max} step={field.step ?? 1} value={limits[field.key]} required onChange={event => setLimits(previous => ({...previous,[field.key]:Number(event.target.value)}))}/></label>)}</div></details>{error && <p role="alert" className="error">{error}</p>}<div className="modal-actions">{room && <button type="button" className="text-button danger" disabled={busy} onClick={() => void submit(room.status === 'archived' ? 'active' : 'archived')}>{room.status === 'archived' ? 'Restore room' : 'Archive room'}</button>}<button className="primary" disabled={busy}>{busy ? 'Saving…' : room ? 'Save changes' : 'Create room'}</button></div></form>;
}
function ModelForm({models, providers, save, update}: {models: Model[]; providers: string[]; update: (id: string, patch: {imageInput?: boolean; fileInput?: boolean}) => Promise<void>; save: (value: {name: string; providerRef: string; model: string; imageInput: boolean; fileInput: boolean; estimatedRunCostUsd: number | null}) => Promise<void>}) {
  const [imageInput, setImageInput] = useState(false); const [fileInput, setFileInput] = useState(false);
  const [name, setName] = useState(''); const [provider, setProvider] = useState(providers[0] ?? ''); const [model, setModel] = useState(''); const [cost, setCost] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  return <><div className="model-library">{models.map(item => <div key={item.id}><strong>{item.name}</strong><span>{item.model}</span><small className="mono">{item.id}</small><small>{item.kind === 'agent' ? 'Agent' : 'Model'} · {item.executionTarget === 'server' ? 'Server' : item.available ? 'Runner online' : 'Runner offline'} · {item.providerRef} · {item.estimatedRunCostUsd == null ? 'Unmetered estimate' : `$${item.estimatedRunCostUsd} reserved per call`}</small><div className="attachment-capabilities"><label><input type="checkbox" checked={item.imageInput} aria-label={`Image input for ${item.name}`} onChange={event => { setError(''); void update(item.id, {imageInput: event.target.checked}).catch(e => setError(errorText(e))); }}/> Images</label><label><input type="checkbox" checked={item.fileInput} aria-label={`Text file input for ${item.name}`} onChange={event => { setError(''); void update(item.id, {fileInput: event.target.checked}).catch(e => setError(errorText(e))); }}/> UTF-8 text files</label></div></div>)}</div><form className="settings-form" onSubmit={event => { event.preventDefault(); setBusy(true); setError(''); void save({name,providerRef:provider,model,imageInput,fileInput,estimatedRunCostUsd:cost ? Number(cost) : null}).then(() => { setName('');setModel('');setCost(''); }).catch(e => setError(errorText(e))).finally(() => setBusy(false)); }}><h3>Register a model</h3>{!providers.length && <p className="notice">Configure a provider on the server to connect your first model.</p>}<label>Display name<input value={name} onChange={event => setName(event.target.value)} required maxLength={100} placeholder="Design reviewer"/></label><label>Provider connection<select value={provider} onChange={event => setProvider(event.target.value)} required><option value="" disabled>Select a connection</option>{providers.map(ref => <option key={ref}>{ref}</option>)}</select></label><label>Model identifier<input value={model} onChange={event => setModel(event.target.value)} required maxLength={200} placeholder="Identifier provided by your gateway"/></label><label className="check"><input type="checkbox" checked={imageInput} onChange={event => setImageInput(event.target.checked)}/> This model accepts images</label><label className="check"><input type="checkbox" checked={fileInput} onChange={event => setFileInput(event.target.checked)}/> Allow reading UTF-8 text files</label><p className="small-note">Enable images only when your model and gateway support vision. Other file types remain downloadable but are not sent as readable content.</p><label>Estimated cost per call (USD, optional)<input type="number" value={cost} onChange={event => setCost(event.target.value)} min={0.000001} max={100} step="any" placeholder="Unknown"/></label><p className="small-note">This estimate reserves budget before each call. Actual charges can differ. Without an estimate, only time, invocation and token limits apply.</p>{error && <p role="alert" className="error">{error}</p>}<div className="modal-actions"><button className="primary" disabled={busy || !providers.length}>{busy ? 'Adding…' : 'Add model'}</button></div></form></>;
}
function ParticipantForm({models, nextPosition, save, openModels}: {models: Model[]; nextPosition: number; save: (value: {modelId: string; handle: string; displayName: string; position: number}) => Promise<void>; openModels: () => void}) {
  const [model, setModel] = useState(models[0]?.id ?? ''); const [handle, setHandle] = useState(''); const [name, setName] = useState(models[0]?.name ?? ''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  if (!models.length) return <div className="empty-modal"><p>Add a model to your library, then bring it into this room.</p><button className="primary" onClick={openModels}>Open model library</button></div>;
  return <form className="settings-form" onSubmit={event => { event.preventDefault(); setBusy(true);setError('');void save({modelId:model,handle,displayName:name,position:Math.min(nextPosition,1000)}).catch(e => setError(errorText(e))).finally(() => setBusy(false)); }}><label>Participant instance<select value={model} onChange={event => { setModel(event.target.value);setName(models.find(item => item.id === event.target.value)?.name ?? ''); }}>{models.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label>Name in this room<input value={name} onChange={event => setName(event.target.value)} required maxLength={100}/></label><label>Mention handle<input value={handle} onChange={event => setHandle(event.target.value)} required pattern="[a-z][a-z0-9_\-]{0,31}" maxLength={32} placeholder="reviewer"/></label><p className="small-note">Use lowercase letters, numbers, underscores or hyphens. Mention this participant with @{handle || 'reviewer'}.</p>{error && <p className="error" role="alert">{error}</p>}<div className="modal-actions"><button className="primary" disabled={busy}>{busy ? 'Adding…' : 'Add to room'}</button></div></form>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><App/></StrictMode>);

if ('serviceWorker' in navigator && import.meta.env.PROD) void navigator.serviceWorker.register('/sw.js').catch(() => {});
