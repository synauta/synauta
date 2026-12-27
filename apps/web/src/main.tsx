// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { Advisor } from './advisor.js';
import {connectorNotice} from './agent-directory-state.js';
import { parseCode, RoomPatch, type CodeTarget, type GrantSettings } from '@synauta/contracts';
import { GrantField, DelegationField } from './delegation.js';
import { NumberInput } from './number-input.js';
import { StrictMode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { billingLabel } from './billing.js';
import type { FormEvent, ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Markdown } from './markdown.js';
import { Code, codeHash, RoomCodes } from './work-code.js';
import { failureReportText } from './failure-report.js';
import { ContitextRoomChoice, ContitextRoomSettings, ContitextSettings, RecordQuestion, SaveToProject } from './contitext.js';
import { RoomProject } from './room-project.js';
import { AccountMenu } from './account-menu.js';
import { InboxPanel, useInbox, inboxCount } from './inbox.js';
import { ActivityLink, activityFor, AnnouncementAction } from './room-present.js';
import { checkNames, useRoomWork } from './work.js';
import { roomLine, RoomPanel } from './room-panel.js';
import { ownerWaits, roomStatus } from './waits.js';
import { refreshDecisions } from './decision-state.js';
import type { WorkTarget } from './room-work.js';
import { destination, navigate } from './work-navigation.js';
import { roomFeed } from './room-feed.js';
import { TaskDiscussion } from './task-discussion.js';
import { roomEntries } from './room-entries.js';
import { DEFAULT_ROOM_LIMITS } from '@synauta/contracts/defaults';
import { describeRoomRules, roomTemplate, type RoomTemplateId } from '@synauta/contracts/room-templates';
import { NEW_ROOM_TEMPLATE, RoomRulesField } from './room-rules.js';
import { BriefingLanguageField } from './briefing.js';
import type { Attachment, Chain, Limits, Message, Model, Room, RoomParticipant, Run, RunDetailView as RunDetail, RunnerInfo, Task, WorkStatus } from '@synauta/contracts';
import { api, ApiError, errorText, request, setCsrf } from './api.js';
import {About, VersionNotices, useVersions} from './version.js';
import { NetworkStatus } from './network.js';
import { retireBrowserFeatures } from './retire-browser-features.js';
import { AttachmentList, KnownFiles, saveBlob } from './attachments.js';
import { ConnectComputer } from './connect.js';
import { DeviceApproval, pendingDevice, rememberDevice } from './device.js';
import { ActedBy, OwnerName } from './acted-by.js';
import { AccessSettings, LoginApproval, pendingLogin, rememberLogin } from './access.js';
import {RunHolds,RepositorySettings} from './concurrency.js';
import { AgentDirectory } from './agent-directory.js';
import { Login } from './auth.js';
import { TurnSteps, WorkProgress } from './work-status.js';
import { browserLabel } from './format.js';
import { GovernancePanel } from './governance.js';
import { takeApprovalReturn } from './approval-navigation.js';
import { RoomTasks } from './tasks.js';
import type { Session } from './auth.js';
import './style.css';

type RoomState = {workStatus?:WorkStatus[];room: Room; participants: RoomParticipant[]; runs: Run[]; chains: Chain[]; tasks?: Pick<Task,'id'|'title'|'participantId'|'triggerMessageId'|'state'|'reason'|'upgradeConnector'|'dueAt'|'startBy'|'scheduleId'>[]};
type Panel = 'about' | 'contitext' | 'tasks' | 'login' | 'access' | 'room' | 'settings' | 'models' | 'participant' | 'pairing' | 'device' | null;
const time = (date: string) => new Date(date).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
const label = (value: string) => ({agent_offline:'Agent is offline; others in the room can reply first',agent_on_item:'Agent is working on an item; others in the room can reply first',council_connector_upgrade_required:'Council needs a connector with governance support',governance_tightened:'Stopped because governance became more restrictive',connector_draining:'Connector is finishing current work before an upgrade',waiting_for_fair_turn:'Waiting for this room’s turn',waiting_for_repository:'Waiting for repository',waiting_for_agent:'Waiting for agent capacity',waiting_for_connector:'Waiting for connection capacity',waiting_for_room:'Waiting for another turn in this room',waiting_for_parallel_place:'Waiting for a place: the room is at its limit of independent items at the same time',waiting_for_item:'Waiting until the last turn of this work item is known to have stopped',waiting_for_plan_time:'Waiting for time of the plan that running turns hold',repository_mapping_required:'Waiting for a local repository mapping',repository_binding_required:'Repository binding needs owner configuration',runner_restarted:'Connector restarted — previous execution was not replayed',run_timeout:'Execution time limit reached',chain_duration_limit:'Workflow execution budget exhausted',task_family_duration_limit:'Workflow execution budget exhausted',runner_upgrade_required:'Connector upgrade required — run synauta runner upgrade on the agent computer',owner_stopped:'Stopped by owner',runner_stopped:'Connector stopped',connection_lost:'Connection lost — check the agent before retrying',runner_cancelled:'Connector cancelled without a specific reason',lease_expired:'Connection lease expired — outcome uncertain'}[value] ?? value.replaceAll('_', ' '));
// Small inline icons keep each room on one line.
function ModeIcon({mode}: {mode: Room['mode']}) {
  return mode === 'collaborative'
    ? <svg className="room-mode" viewBox="0 0 16 16" aria-hidden="true"><circle cx="5" cy="6" r="2.2"/><circle cx="11" cy="6" r="2.2"/><path d="M1.5 13c.4-2.2 1.8-3.3 3.5-3.3s3.1 1.1 3.5 3.3M7.5 13c.4-2.2 1.8-3.3 3.5-3.3s3.1 1.1 3.5 3.3"/></svg>
    : <svg className="room-mode" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="5.5" r="2.4"/><path d="M3.5 13.5c.5-2.6 2.2-4 4.5-4s4 1.4 4.5 4"/></svg>;
}
function PinIcon() { return <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 2h4l-.6 4.2L12 8.5H4l2.6-2.3zM8 8.5V14"/></svg>; }
function Mark() { return <svg className="mark" viewBox="0 0 32 32" aria-hidden="true"><path d="M5 7h10v10H5zM17 15h10v10H17z" fill="currentColor"/><path d="M17 7h10v6H17zM5 19h10v6H5z" fill="currentColor" opacity=".4"/></svg>; }
function Modal({title, close, children, wide=false}: {title: string; close: () => void; children: ReactNode; wide?: boolean}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className={`modal${wide ? ' modal-wide' : ''}`} aria-label={title} onCancel={close}><header><h2>{title}</h2><button className="icon-button" aria-label="Close dialog" onClick={close}>×</button></header>{children}</dialog>;
}

/** Whether the room's panel has no column of its own beside the conversation. */
function useNarrow() {
  const query = '(max-width:1100px)', [narrow, setNarrow] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query), change = () => setNarrow(media.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  return narrow;
}
function App() {
  const [route, setRoute] = useState(() => destination(location.hash));
  const kind = route?.kind;
  const target = (name: string) => kind === name ? route?.id ?? null : null;
  const digestId = target('digest'), approvalId = target('approval'), decisionId = target('decision');
  const taskId = target('task'), scheduleId = target('schedule'), turnRun = target('turn');
  const governanceTab = kind === 'digest' || kind === 'rules' || kind === 'goals' ? kind : null;
  const page = governanceTab ? 'governance' : kind === 'inbox' || approvalId || decisionId ? 'inbox' : null;
  const workTarget: WorkTarget | null = (kind === 'plan' || kind === 'item') && route?.id ? {kind, id:route.id} : null;

  const [session, setSession] = useState<Session | null>(null);
  const [me,setMe]=useState('');
  const inbox = useInbox(Boolean(session));
  const waiting = inboxCount(inbox);
  useEffect(()=>{if(session)void api<{name:string}>('/v1/me').then(value=>setMe(value.name),()=>{});},[session]);
  const [authLoading, setAuthLoading] = useState(true);
  const versions = useVersions(Boolean(session));
  const [rooms, setRooms] = useState<Room[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [connections, setConnections] = useState<RunnerInfo[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const {plans: roomPlans, items: roomItems, loaded: roomLoaded} = useRoomWork(selected);
  const [state, setState] = useState<RoomState | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const feed = useRef<ReturnType<typeof roomFeed> | null>(null);
  // Earlier messages load when the reader scrolls near the top; the view keeps its place.
  const [hasEarlier, setHasEarlier] = useState(false);
  const keepPlace = useRef<number | null>(null);
  const jumpToMessage = useRef<number | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [connection, setConnection] = useState<'connecting' | 'live' | 'reconnecting'>('connecting');
  const [deviceId, setDeviceId] = useState<string | null>(pendingDevice);
  const [loginId, setLoginId] = useState<string | null>(pendingLogin);
  const [panel, setPanel] = useState<Panel>(() => pendingLogin() ? 'login' : pendingDevice() ? 'device' : null);
  function closeLogin() { rememberLogin(null); setLoginId(null); setPanel(null); if(window.location.hash.startsWith('#login=')) history.replaceState(null,'',window.location.pathname); }
  function closeDevice() { rememberDevice(null); setDeviceId(null); setPanel(null); if(window.location.hash.startsWith('#device=')) history.replaceState(null,'',window.location.pathname); }
  const [pairingReplaces, setPairingReplaces] = useState<{id: string; name: string} | null>(null);
  function connectAgent(replaces: {id: string; name: string} | null = null) { setPairingReplaces(replaces); setPanel('pairing'); }
  const openWork = (target: WorkTarget|null = null) => navigate('#room='+selected+'&'+(target ? target.kind+'='+target.id : 'work'));
  const leavePanel = () => navigate(selected ? '#room='+selected : '#rooms');
  const [runDetails, setRunDetails] = useState<RunDetail | null>(null);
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
  const narrow = useNarrow();
  // On a narrow screen the room's panel is one line until it is opened; what a link names opens it.
  const expanded = narrow && ['work', 'item', 'plan', 'participants', 'turn'].includes(kind ?? '') && route?.room === selected;
  const roomMain = useRef<HTMLElement>(null), chatPlace = useRef<{message: string; offset: number} | null>(null);
  const [projectSaves, setProjectSaves] = useState(0);
  const projectSaved = () => setProjectSaves(n => n + 1);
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
    const visit = () => {
      const next = destination(location.hash);
      if (!next) return;
      // The Work page is gone: its bare address opens the rooms.
      if (next.kind === 'work' && !next.room && !next.id) { history.replaceState(null, '', '#rooms'); next.kind = 'rooms'; }
      setRoute(next);
      setMobileRooms(false);
      setPanel(null);
      setRunDetails(null);
      if (next.room) {
        setSelected(next.room);
        if (['tasks','schedules','task','schedule'].includes(next.kind)) setPanel('tasks');
        if (next.kind === 'settings') setPanel('settings');
      }
    };
    if (location.hash) visit();
    window.addEventListener('hashchange', visit);
    return () => window.removeEventListener('hashchange', visit);
  },[]);
  useEffect(() => {
    const open = () => { if(window.location.hash.startsWith('#login=')) { const pending=pendingLogin(); if(pending) {setLoginId(pending);setPanel('login');} } if(window.location.hash.startsWith('#device=')) { const pending=pendingDevice(); if(pending) {setDeviceId(pending);setPanel('device');} } };
    window.addEventListener('hashchange', open);
    return () => window.removeEventListener('hashchange', open);
  }, []);
  // The set changes only with the codes, so messages are not rendered again with every refresh of the rooms.
  const codeList = rooms.map(room => room.code).join(' ');
  const roomCodes = useMemo(() => new Set(codeList.split(' ').filter(Boolean)), [codeList]);
  // A code in a link or in the search opens what it stands for, in its room.
  useEffect(() => {
    if (!session || route?.kind !== 'code') return;
    let alive = true;
    void api<CodeTarget>('/v1/codes/' + route.id).then(found => {
      if (!alive) return;
      const to = found.itemId ? `&item=${found.itemId}` : found.planId ? `&plan=${found.planId}` : '';
      window.history.replaceState(null, '', `#room=${found.roomId}${to}`);
      window.dispatchEvent(new Event('hashchange'));
    }, e => { if (alive) setError(e instanceof ApiError && e.status === 404 ? `Nothing has the code ${route.id}.` : errorText(e)); });
    return () => { alive = false; };
  }, [session, route]);
  // A link to a work item from the former Work page opens the item in its room.
  const oldWork = kind === 'work' && !route?.room ? route?.id : undefined;
  useEffect(() => {
    if (!session || !oldWork) return;
    let alive = true;
    const open = (hash: string) => { window.history.replaceState(null, '', hash); window.dispatchEvent(new Event('hashchange')); };
    void api<{item: {roomId: string}}>('/v1/work/' + oldWork).then(({item}) => { if (alive) open(`#room=${item.roomId}&item=${oldWork}`); },
      e => { if (alive) { open('#rooms'); setError(e instanceof ApiError && e.status === 404 ? 'This work item does not exist, or you cannot open it.' : errorText(e)); } });
    return () => { alive = false; };
  }, [session, oldWork]);
  async function refresh() {
    const [newRooms, newModels, newConnections] = await Promise.all([api<Room[]>('/v1/rooms'), api<Model[]>('/v1/models'), api<RunnerInfo[]>('/v1/runners')]);
    setRooms(newRooms); setModels(newModels); setConnections(newConnections);
    const target = destination(location.hash)?.room;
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
  // Returning from Contitext sign-in: show the result in Settings.
  useEffect(() => { if (new URLSearchParams(window.location.search).has('contitext')) setPanel('about'); }, []);
  useEffect(() => {
    setState(null); setMessages([]); setDrafts({}); setHasEarlier(false); stickToBottom.current = true;
    if (!selected || !session) return;
    setConnection('connecting');
    const current = roomFeed<RoomState>(selected, {
      connection: setConnection,
      messages: incoming => { if (incoming.some(m => m.authorKind === 'system')) refreshDecisions(); setMessages(previous => [...new Map([...previous, ...incoming].map(message => [message.id, message])).values()].sort((a, b) => a.seq - b.seq)); },
      state: value => {
        setState(value);
        setRunDetails(current=>{const run=current ? value.runs.find(r=>r.id===current.id) : undefined;return current ? run ? {...current,...run} : current : null;});
        setRooms(previous => previous.map(room => room.id === value.room.id ? value.room : room));
        setDrafts(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => value.runs.some(run => run.id === id && run.status === 'running'))));
      },
      draft: draft => setDrafts(previous => ({...previous, [draft.runId]: draft.text})),
      unauthorized: () => { setSession(null); setCsrf(''); },
      earlier: setHasEarlier,
    });
    feed.current = current;
    return () => { current.close(); if (feed.current === current) feed.current = null; };
  }, [selected, session]);
  useEffect(() => {
    if (route?.kind === 'message' && route.room === selected) {
      jumpToMessage.current = Number(route.id);
      stickToBottom.current = false;
    }
  }, [route, selected, session]);
  useEffect(() => {
    if (panel || jumpToMessage.current === null || state?.room.id !== selected) return;
    const element = document.getElementById(`message-${jumpToMessage.current}`);
    // A linked message older than the loaded page: load earlier pages until it appears.
    if (!element) { if (hasEarlier && messages.length && messages[0]!.seq > jumpToMessage.current) void feed.current?.earlier(); return; }
    const discussion = element.closest('details'); if (discussion) discussion.open = true;
    // Smooth scrolling from the top can trigger pagination and interrupt the jump.
    element.scrollIntoView({block:'center',behavior:'instant'}); jumpToMessage.current = null;
  }, [messages, panel, route, selected, state?.room.id, hasEarlier]);
  useLayoutEffect(() => {
    const element = transcript.current;
    if (keepPlace.current === null || !element) return;
    element.style.scrollBehavior = 'auto'; element.scrollTop += element.scrollHeight - keepPlace.current; element.style.scrollBehavior = '';
    keepPlace.current = null;
  }, [messages]);
  function earlierOnScroll(element: HTMLDivElement) {
    if (!hasEarlier || keepPlace.current !== null || element.scrollTop > 300) return;
    keepPlace.current = element.scrollHeight;
    // The layout effect restores the place once the earlier messages render; nothing arrived, nothing to restore.
    void feed.current?.earlier()?.then(count => { if (!count) keepPlace.current = null; });
  }
  function closeTasks(seq?: number) {
    if (seq !== undefined) { jumpToMessage.current = seq; stickToBottom.current = false; }
    leavePanel(); feed.current?.refresh();
  }
  // Opening or refreshing a room lands on the latest message at once; only a short
  // step, such as a new reply, scrolls smoothly.
  // While the panel is open above it, the conversation keeps its place, whatever arrives; closing shows that place again.
  const opened = useRef(expanded); opened.current = expanded;
  function notePlace() {
    const element = transcript.current;
    if (!element || opened.current) return;
    const top = element.getBoundingClientRect().top;
    const first = [...element.querySelectorAll<HTMLElement>('[id^="message-"]')].find(m => m.getBoundingClientRect().bottom > top);
    chatPlace.current = first ? {message: first.id, offset: first.getBoundingClientRect().top - top} : null;
  }
  useLayoutEffect(() => {
    const element = transcript.current;
    if (expanded) { if (roomMain.current) roomMain.current.scrollTop = 0; return; }
    const place = chatPlace.current, message = place && document.getElementById(place.message);
    if (!element || !message || jumpToMessage.current !== null) return;
    element.style.scrollBehavior = 'auto';
    element.scrollTop += message.getBoundingClientRect().top - element.getBoundingClientRect().top - place.offset;
    element.style.scrollBehavior = '';
  }, [expanded]);
  function toLatest() {
    const element = transcript.current;
    if (!stickToBottom.current || !element || opened.current) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    if (distance <= element.clientHeight) { element.scrollTo({top: element.scrollHeight, behavior: 'smooth'}); return; }
    element.style.scrollBehavior = 'auto'; element.scrollTop = element.scrollHeight; element.style.scrollBehavior = '';
  }
  useEffect(toLatest, [messages, drafts]);
  // Coming back from the Inbox, Goals or a panel recreates the transcript with
  // the same messages: show the latest one again, unless a message link is open.
  const attachTranscript = useCallback((element: HTMLDivElement | null) => {
    transcript.current = element;
    if (!element || jumpToMessage.current !== null) return;
    stickToBottom.current = true;
    element.style.scrollBehavior = 'auto'; element.scrollTop = element.scrollHeight; element.style.scrollBehavior = '';
  }, []);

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
  const files = useMemo(() => new Map(messages.flatMap(m => m.attachments ?? []).map(file => [file.id, file])), [messages]);
  const hasOfflineAgent=state?.participants.some(p=>!p.retired && p.enabled && !p.available);
  // A refused connection can remain offline across retries without a room event.
  useEffect(()=>{
    if(!session || !selected || !hasOfflineAgent)return;
    let active=true;
    const update=()=>{if(document.visibilityState==='visible')void api<RunnerInfo[]>('/v1/runners').then(rows=>{if(active)setConnections(rows);}).catch(()=>{});};
    update();
    const timer=window.setInterval(update,15000);
    return ()=>{active=false;window.clearInterval(timer);};
  },[session,selected,hasOfflineAgent]);
  const turnVisible = Boolean(turnRun && state?.room.id === selected && state.runs.some(run => run.id === turnRun && ['running','queued'].includes(run.status)));
  useEffect(() => {
    if (kind === 'participants') { const members = document.getElementById('room-members'); members?.focus(); members?.scrollIntoView({block: 'start'}); }
    if (!turnVisible) return;
    const entry = document.getElementById('run-'+turnRun);
    entry?.focus();
    entry?.scrollIntoView({block:'center'});
  }, [turnRun, turnVisible, kind, route]);
  if (authLoading) return <main className="login-screen"><Mark/><p>Opening your workspace…</p></main>;
  if (!session) return <main className="login-screen"><section className="login-card"><div className="brand"><Mark/><span>Synauta</span></div><h1>Think together.<br/>Keep the conversation.</h1><p className="muted">A shared room for your questions and independent perspectives.</p><Login onLogin={() => { window.location.replace('/'); }}/>{error && <p role="alert" className="error">{error}</p>}<p className="login-foot">Your workspace. Your agents. Your conversation.</p></section><div className="login-art" aria-hidden="true"><div className="orbit orbit-one"/><div className="orbit orbit-two"/><div className="orbit orbit-three"/><span>Different minds.<br/>One shared context.</span></div></main>;

  const room = state?.room.id === selected ? state.room : undefined;
  // A reply that has arrived replaces its live draft even before the next room state.
  const replied = new Set(messages.map(message => message.runId).filter(Boolean));
  const active = state?.runs.filter(run => (run.status === 'running' || run.status === 'queued') && !replied.has(run.id)) ?? [];
  const pausedChains = state?.chains.filter(chain => chain.status === 'paused') ?? [];
  const fragment = /(?:^|\s)@([a-z0-9_-]*)$/.exec(text.slice(0, caret));
  // Tell the sender before sending that a mentioned agent is offline.
  // A retired integration keeps its name in history but is no longer a member anyone can use.
  const seats = state?.participants.filter(p => !p.retired) ?? [];
  const offlineMentions = seats.filter(p => p.enabled && !p.available && (new RegExp(`(^|\\s)@(${p.handle}|all)(?![A-Za-z0-9_-])`).test(text)));
  const suggestions = fragment ? ['all', ...seats.filter(p => p.enabled).map(p => p.handle)].filter(handle => handle.startsWith(fragment[1] ?? '')) : [];
  const filtered = rooms.filter(item => (showArchived || item.status === 'active') && `${item.code} ${item.title}`.toLowerCase().includes(search.trim().toLowerCase()));
  const searched = parseCode(search);
  const openRoomFromPage = (id:string) => navigate('#room='+id);
  const governance = governanceTab
    ? <GovernancePanel key={governanceTab} rooms={rooms} digestId={digestId} initialTab={governanceTab} close={leavePanel} openRoom={openRoomFromPage}/>
    : page === 'inbox'
      ? <InboxPanel data={inbox} approvalId={approvalId} decisionId={decisionId} close={leavePanel} openRoom={openRoomFromPage}
          openWork={id => { const item = inbox.items.find(i => i.id === id); navigate(item ? '#room='+item.roomId+'&item='+id : '#work='+id); }} openPlan={(roomId,planId) => navigate('#room='+roomId+'&plan='+planId)}/> : null;
  const mine = selected ? ownerWaits(inbox, selected).length : 0;
  const roomButtons = room && <><button onClick={() => void action(exportRoom)} disabled={busy}>Export</button><button onClick={() => navigate('#room='+selected+'&settings')}>Room settings</button></>;
  const toolbar = room && <div className="room-toolbar"><span className={`mode-chip ${room.mode}`}>{room.mode === 'collaborative' ? 'Collaborative' : 'Human-led'}</span><span className="muted">{seats.filter(p => p.enabled).length} participants</span><div className="spacer"/>{room.status === 'archived' ? <span>Archived room</span> : <button className="small-button" disabled={busy} onClick={() => void action(async () => { await api(`/v1/rooms/${room.id}`, 'PATCH', {paused: !room.paused}); })}>{room.paused ? 'Resume room' : 'Pause room'}</button>}{active.length > 0 && <button className="danger-outline" disabled={busy} onClick={() => void action(async () => { for (const chain of new Set(active.map(run => run.chainId))) await api(`/v1/rooms/${selected}/chains/${chain}/stop`, 'POST'); })}>Stop replies</button>}</div>;
  const members = <section className="panel-section panel-members" aria-label="Members"><h2 id="room-members" tabIndex={-1}>Members <span>{seats.length+1}</span></h2>
      {turnRun && state?.room.id === selected && !turnVisible && <p role="status">This turn is no longer running.</p>}
      <div className="seat-list"><div className="seat"><span className="avatar owner-avatar">Y</span><div><strong>You</strong><small>Workspace owner</small><span className={`seat-status ${mine ? 'waiting' : ''}`}>{mine ? `${mine} decision${mine === 1 ? '' : 's'}` : 'Following'}</span></div></div>{state && seats.map((participant, index) => { const notice=participant.enabled && !participant.available && connectorNotice(models.find(m=>m.id===participant.modelId),connections); const activity = activityFor(roomItems, participant.id);
      const latest = active.find(run => run.participantId === participant.id && run.id === turnRun)
        ?? active.find(run => run.participantId === participant.id && run.status === 'running')
        ?? active.find(run => run.participantId === participant.id);
      return <div className={`seat ${!participant.enabled ? 'disabled' : ''}`} key={participant.id}><span className="avatar model-avatar">{participant.handle.slice(0, 2).toUpperCase()}</span><div><strong>{participant.displayName}</strong><small>@{participant.handle}</small>{notice && <small role="status">{notice}</small>}<small className="agent-browser">{browserLabel(models.find(model => model.id === participant.modelId)?.browser)}</small><small className="agent-billing-label">{billingLabel(models.find(model => model.id === participant.modelId))}</small><span className={`seat-status ${latest?.status ?? ''}`}>{!participant.enabled ? 'Disabled' : !participant.available ? 'Offline' : latest?.status === 'running' ? latest.cancelRequested ? 'Stopping' : 'Replying' : latest?.status === 'queued' ? latest.errorCode ? label(latest.errorCode) : 'Queued' : activity.some(i => i.state === 'waiting_for_you' || i.state === 'ready_for_you') ? 'Waiting for you' : activity.length ? 'Assigned' : 'Idle'}</span>
      {activity.map(item => <ActivityLink key={item.id} item={item} open={openWork}/>)}
      {latest && <div tabIndex={-1} id={'run-'+latest.id}>
        <button className="small-button" onClick={() => void action(async () => setRunDetails(await api<RunDetail>(`/v1/runs/${latest.id}`)))}>Run details</button>
        <WorkProgress status={state.workStatus?.find(w=>w.runId===latest.id)} changed={refresh}/>
      </div>}
      <div className="seat-actions"><button className="small-button" disabled={busy} onClick={() => void action(async () => { await api(`/v1/rooms/${selected}/participants/${participant.id}`, 'PATCH', {enabled: !participant.enabled}); })}>{participant.enabled ? 'Disable' : 'Enable'}</button><button className="small-button" disabled={busy || index === 0} onClick={() => void action(async () => { const previous = seats[index - 1]; if (previous) { await api(`/v1/rooms/${selected}/participants/${participant.id}`, 'PATCH', {position: Math.max(0, previous.position - 1)}); await api(`/v1/rooms/${selected}/participants/${previous.id}`, 'PATCH', {position: participant.position + 1}); } })}>Move earlier</button></div></div></div>; })}</div><button className="add-participant" onClick={() => { setPanel('participant'); void refresh().catch(() => undefined); }} disabled={room?.status === 'archived'}>+ Add agent</button><div className="room-info"><div className="eyebrow">HOW THIS ROOM WORKS</div><p>{room?.mode === 'collaborative' ? 'Participants may invite another response. Follow-ups share a limit, and you can stop the conversation at any time.' : 'You choose who replies. Mention a participant, or use @all to hear from everyone in order.'}</p><dl><div><dt>Follow-ups per allowance</dt><dd>{room?.limits.maxFollowups ?? 3}</dd></div><div><dt>Calls per allowance</dt><dd>{room?.limits.maxInvocations ?? 32}</dd></div><div><dt>Execution per reply</dt><dd>{(room?.limits.maxRunSeconds ?? 3600)/60} min</dd></div><div><dt>Workflow execution allowance</dt><dd>{(room?.limits.maxChainSeconds ?? 14400)/3600} h</dd></div><div><dt>Follow-up window</dt><dd>{room?.limits.maxChainMinutes ?? 120} min</dd></div><div><dt>Cost limit (metered agents)</dt><dd>{room?.limits.maxChainCostUsd == null ? 'None' : `$${room.limits.maxChainCostUsd}`}</dd></div></dl><p className="small-note">Subscription, own-hardware and unset agents use time and reply limits only. Provider charges may exceed estimates.</p></div></section>;
  const panelView = room && <RoomPanel key={room.id} room={room} participants={seats} items={roomItems} plans={roomPlans} loaded={roomLoaded} inbox={inbox} target={route?.room === room.id ? workTarget : null} narrow={narrow} members={members}
    project={<RoomProject key={`${room.id}:${room.contitextProject}`} room={room} changes={projectSaves} settings={() => navigate('#room='+selected+'&settings')}/>}
    controls={narrow && <section className="panel-section" aria-label="Room"><h2>Room</h2>{toolbar}<div className="form-actions">{roomButtons}</div><button onClick={leavePanel}>Back to the conversation</button></section>}/>;
  const statusLine = room && <button type="button" className={`room-line ${mine ? 'waiting' : ''}`} aria-expanded={expanded} onClick={() => { if (expanded) leavePanel(); else openWork(); }}>
    <span>{roomLoaded && inbox.loaded ? roomLine(mine, roomPlans, roomItems) : 'Loading…'}</span><span>{expanded ? 'Close' : 'Open'}<span aria-hidden="true">{expanded ? ' ▴' : ' ▾'}</span></span></button>;
  return <OwnerName.Provider value={me || 'you'}><RoomCodes.Provider value={roomCodes}><KnownFiles.Provider value={files}><div className="workspace">
    <VersionNotices info={versions} hasDraft={Boolean(text || pending || uploading || busy || panel || Object.values(draftFiles).some(files=>files.length))}/>
    {mobileRooms && <div className="sidebar-backdrop" aria-hidden="true" onClick={() => setMobileRooms(false)}/>}
    <aside className={`sidebar ${mobileRooms ? 'mobile-open' : ''}`}>
      <div className="brand"><Mark/><span>Synauta</span><button className="mobile-only icon-button" aria-label="Close rooms" onClick={() => setMobileRooms(false)}>×</button></div>
      <div className="sidebar-heading"><span>Rooms</span><span className="sidebar-actions"><button className="icon-button" aria-label="Refresh rooms" title="Refresh rooms" onClick={() => void action(refresh)}>↻</button><button className="icon-button new-room" aria-label="New room" title="New room" onClick={() => { setMobileRooms(false); setPanel('room'); }}>+</button></span></div>
      <label className="search"><span className="sr-only">Find a room</span><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Find a room or a code"/></label>
      {searched?.ref && <button className="sidebar-tool" onClick={() => navigate(codeHash(search.trim()))}>Open {search.trim().toUpperCase()}</button>}
      <nav aria-label="Rooms">{filtered.map(item => { const state = item.status === 'archived' ? 'Archived' : item.paused ? 'Paused' : item.mode === 'collaborative' ? 'Collaborative' : 'Human-led'; const status = inbox.loaded ? roomStatus(inbox, item.id) : null; return <div key={item.id} className={`room-row ${item.id === selected ? 'selected' : ''} ${item.status === 'archived' || item.paused ? 'inactive' : ''}`}>
        <button className="room-link" title={`${item.title} · ${state}`} aria-current={item.id === selected ? 'page' : undefined} onClick={() => { openRoomFromPage(item.id); }}><span className="room-code">{item.code}</span><span className="room-title">{item.title}{status && <><span className="sr-only">, </span><small className={`room-status ${status.kind}`}>{status.text}</small></>}</span><span className="sr-only">, {state}</span>{item.paused && item.status === 'active' ? <span className="room-state" aria-hidden="true">Ⅱ</span> : <ModeIcon mode={item.mode}/>}</button>
        <button className={`room-pin ${item.pinned ? 'pinned' : ''}`} aria-label={item.pinned ? `Unpin ${item.title}` : `Pin ${item.title}`} title={item.pinned ? 'Unpin' : 'Pin to top'} aria-pressed={item.pinned} onClick={() => void action(async () => { await api(`/v1/rooms/${item.id}`, 'PATCH', {pinned: !item.pinned}); await refresh(); })}><PinIcon/></button>
      </div>; })}{!filtered.length && <p className="sidebar-empty">Your next conversation starts here.</p>}</nav>
      <div className="sidebar-bottom"><label className="check"><input type="checkbox" checked={showArchived} onChange={event => setShowArchived(event.target.checked)}/> Show archived</label>
        <button className="sidebar-tool" onClick={()=>{navigate('#inbox');}}>Inbox{waiting>0&&<span className="count">{waiting}</span>}</button>
        <button className="sidebar-tool" onClick={()=>{navigate('#goals');}}>Goals &amp; Council</button>
        <AccountMenu name={me || 'Workspace owner'} status={storageStatus} signOut={() => void action(async () => { await api('/auth/logout', 'POST'); setSession(null); setCsrf(''); })} items={[
          {label:'Agents & connections',onSelect:()=>setPanel('models')},
          {label:'Governance rules',onSelect:()=>{navigate('#rules');}},
          {label:'Contitext',onSelect:()=>setPanel('contitext')},
          {label:'Access',onSelect:()=>setPanel('access')},
          ...session.accountUrl?[{label:'Account settings',href:session.accountUrl}]:[],
          {label:'About Synauta',onSelect:()=>setPanel('about')},
        ].map(item=>{const select='onSelect' in item?item.onSelect:undefined;return select?{...item,onSelect:()=>{setMobileRooms(false);select();}}:item;})}/>
      </div>
    </aside>
    {governance ? <main className="room-main governance-shell">{governance}</main> : <main className="room-main" ref={roomMain}>
      <header className="room-header"><button className="mobile-only icon-button" aria-label="Open rooms" onClick={() => setMobileRooms(true)}>☰</button><div><div className="eyebrow">SHARED CONVERSATION</div><h1><Code code={room?.code}/>{room?.title ?? (selected ? 'Opening room…' : 'A place to think together')}</h1></div><div className="header-actions">{room && <><span className={`connection ${connection}`} role="status">{connection === 'live' ? 'Live' : connection === 'connecting' ? 'Connecting' : 'Reconnecting'}</span>{!narrow && roomButtons}</>}</div></header>
      {error && <div className="notice error-notice" role="alert"><span>{error}</span><button className="text-button" onClick={() => setError('')}>Dismiss</button></div>}
      {!selected ? <section className="welcome"><div className="welcome-glyph"><Mark/></div><div className="eyebrow">MAKE ROOM FOR ANOTHER PERSPECTIVE</div><h2>Start with a question.<br/>Build on each answer.</h2><p>Create a room, connect your agents, and let the conversation stay in one place.</p><button className="primary" onClick={() => setPanel('room')}>Create your first room</button></section> : <>
        {narrow ? statusLine : toolbar}
        {expanded && panelView}
        {room && <RecordQuestion key={'record-'+room.id} room={room} changed={refresh}/>}
        {room?.paused && <div className="notice pause-notice">Room paused. The current reply can finish; queued replies will wait.</div>}
        {pausedChains.map(chain => <div className="notice pause-notice" key={chain.id}><div><strong>Conversation limit reached</strong><span>{label(chain.reason ?? 'limit reached')} · {chain.invocations} calls · {chain.followups} follow-ups</span></div><button disabled={busy} onClick={() => void action(async () => { await api(`/v1/rooms/${selected}/chains/${chain.id}/continue`, 'POST', undefined, crypto.randomUUID()); })}>Continue with new allowance</button><button className="small-button" disabled={busy} onClick={() => void action(async () => { await api(`/v1/rooms/${selected}/chains/${chain.id}/stop`, 'POST'); })}>Stop chain</button></div>)}
        <NetworkStatus/><div className="transcript" ref={attachTranscript} onLoadCapture={toLatest} onScroll={() => { const element = transcript.current; if (element && !opened.current) { notePlace(); stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 120; earlierOnScroll(element); } }} aria-label="Conversation transcript">
          <div className="transcript-inner">{hasEarlier ? <p className="earlier-note" role="status">Scroll up for earlier messages</p> : <div className="room-intro"><span className="intro-hash">#</span><h2>{room?.title ?? 'Your conversation'}</h2><p>Everyone here shares the same conversation. Start a reply with a mention.</p></div>}
          {roomEntries(messages).map(entry => entry.kind==='task' ? <TaskDiscussion key={`task-${entry.taskId}`} entry={entry} task={state?.tasks?.find(t=>t.id===entry.taskId)} openTask={()=>{navigate('#room='+selected+'&task='+entry.taskId);}} actions={message => <SaveToProject room={room} item={message} saved={projectSaved} refresh={refresh}/>}/> : ((message: Message) => <article key={message.id} className={`message ${message.authorKind}`} id={`message-${message.seq}`}><div className={`avatar ${message.actor ? 'model-avatar' : message.authorKind === 'human' ? 'owner-avatar' : message.authorKind === 'system' ? 'system-avatar' : 'model-avatar'}`}>{message.actor ? message.actor.name.slice(0, 2).toUpperCase() : message.authorKind === 'human' ? 'Y' : message.authorKind === 'system' ? '·' : message.author.slice(0, 2).toUpperCase()}</div><div className="message-content"><div className="message-meta"><strong>{message.actor ? <ActedBy actor={message.actor} lead=""/> : message.authorKind === 'human' ? 'You' : state?.participants.find(p => p.handle === message.author)?.displayName ?? message.author}</strong>{message.actor && <span className="kind-label">ASSISTANT</span>}{message.authorKind === 'participant' && <span className="kind-label">{models.find(m=>m.id===state?.participants.find(p=>p.handle===message.author)?.modelId)?.kind === 'agent' ? 'AGENT' : 'MODEL'}</span>}<time dateTime={message.createdAt}>{time(message.createdAt)}</time><a href={`#message-${message.seq}`} className="message-number" title={message.id}>#{message.seq}</a>{message.late && <span className="late-badge">Late reply</span>}{message.runId && <button className="small-button run-link" onClick={() => void action(async () => setRunDetails(await api<RunDetail>(`/v1/runs/${message.runId}`)))}>Run details</button>}<SaveToProject room={room} item={message} saved={projectSaved} refresh={refresh}/></div><div className="markdown"><Markdown text={message.body}/></div><AnnouncementAction message={message} items={roomItems} plans={roomPlans}/>{message.authorKind==='system' && message.author==='Task' && <div className="task-transcript-card"><strong>{label(state?.tasks?.find(t=>t.triggerMessageId===message.id)?.state ?? 'task')}</strong><span>{label(state?.tasks?.find(t=>t.triggerMessageId===message.id)?.reason ?? '')}</span><button className="small-button" onClick={()=>{const task=state?.tasks?.find(t=>t.triggerMessageId===message.id);navigate('#room='+selected+'&'+(task?'task='+task.id:'tasks'));}}>Open task</button></div>}<AttachmentList files={message.attachments ?? []}/></div></article>)(entry.message))}
          {active.filter(run => run.status === 'running').map(run => <article className="message participant streaming" key={run.id}><div className="avatar model-avatar">{state?.participants.find(p => p.id === run.participantId)?.handle.slice(0, 2).toUpperCase()}</div><div className="message-content"><div className="message-meta"><strong>{state?.participants.find(p => p.id === run.participantId)?.displayName}</strong><span className="thinking">{run.cancelRequested ? 'Stopping…' : 'Replying…'}</span><button className="small-button" disabled={busy} onClick={() => void action(async () => { await api(`/v1/runs/${run.id}/stop`, 'POST'); })}>Stop reply</button></div><div className="markdown">{drafts[run.id] ? <Markdown text={drafts[run.id]!}/> : <span className="typing" aria-label="Waiting for reply"><i/><i/><i/></span>}</div></div></article>)}
          </div>
        </div>
        <form className="composer-wrap" onSubmit={event => void send(event)} onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }} onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); void uploadFiles(Array.from(event.dataTransfer.files)); } }}><div className="composer-box">
          {suggestions.length > 0 && !pending && <div className="mentions" role="listbox" aria-label="Mention suggestions">{suggestions.map(handle => <button type="button" key={handle} role="option" aria-selected="false" onClick={() => mention(handle)}><strong>@{handle}</strong><span>{handle === 'all' ? 'Everyone, in room order' : state?.participants.find(p => p.handle === handle)?.displayName}</span></button>)}</div>}
          <div className="attachment-capabilities">{(draftFiles[selected]?.length ?? 0) > 0 && seats.filter(seat => seat.enabled).map(seat => { const model = models.find(model => model.id === seat.modelId); return <span key={seat.id}>@{seat.handle}: {model?.imageInput ? 'can view images' : 'cannot view images'} · {model?.fileInput ? 'can read text files' : 'cannot read files'}</span>; })}</div><div className="draft-attachments">{(draftFiles[selected] ?? []).map(file => <span key={file.id}>{file.filename}<button type="button" disabled={busy || !!pending || uploading} aria-label={`Remove ${file.filename}`} onClick={() => void action(async () => { draftRevision.current++; await api(`/v1/attachments/${file.id}`, 'DELETE'); setDraftFiles(previous => ({...previous, [selected]: (previous[selected] ?? []).filter(item => item.id !== file.id)})); })}>×</button></span>)}</div>
          <label className="sr-only" htmlFor="composer">Message</label><textarea ref={composer} id="composer" onPaste={event => { const images = Array.from(event.clipboardData.files); if (images.length) { event.preventDefault(); void uploadFiles(images); } }} value={text} disabled={Boolean(pending) || room?.status === 'archived'} onChange={event => { setText(event.target.value); setCaret(event.target.selectionStart); }} onSelect={event => setCaret(event.currentTarget.selectionStart)} onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); } }} placeholder="Message the room. Mention @someone or @all…" maxLength={16000}/>
          <div className="attachment-controls"><input className="sr-only" ref={picker} type="file" multiple aria-label="Choose attachments" onChange={event => { void uploadFiles(Array.from(event.target.files ?? [])); event.target.value = ''; }}/><input className="sr-only" ref={camera} type="file" accept="image/*" capture="environment" aria-label="Take a photo" onChange={event => { void uploadFiles(Array.from(event.target.files ?? [])); event.target.value = ''; }}/><button type="button" disabled={busy || !!pending || uploading || room?.status === 'archived'} onClick={() => picker.current?.click()}>Attach files</button><button type="button" disabled={busy || !!pending || uploading || room?.status === 'archived'} onClick={() => camera.current?.click()}>Camera</button><button type="button" disabled={busy || !!pending || uploading} onClick={() => void action(async () => { const revision = ++draftRevision.current; const files = await api<Attachment[]>(`/v1/rooms/${selected}/attachments`); if (revision === draftRevision.current) setDraftFiles(previous => ({...previous, [selected]: files})); })}>Recover uploads</button><small>{uploading ? 'Uploading…' : `Up to ${room?.limits.maxAttachmentMb ?? 20} MB each · paste or drop files`}</small></div>
          <div className="composer-footer"><span>{pending ? `Saved message for ${rooms.find(item => item.id === pending.room)?.title ?? 'another room'}. Retry uses its original destination.` : offlineMentions.length ? `${offlineMentions.map(p => '@' + p.handle).join(', ')} ${offlineMentions.length === 1 ? 'is' : 'are'} offline. Others will reply first; an offline agent's reply is skipped after 10 minutes.` : ''}</span><button className="primary" type="submit" disabled={busy || uploading || (!pending && !text.trim() && !draftFiles[selected]?.length) || room?.status === 'archived'}>{busy ? 'Sending…' : pending ? 'Retry saved message' : 'Send message'}</button></div>
        </div><div className="composer-hint"><span>{active.filter(run => run.status === 'queued').length ? `${active.filter(run => run.status === 'queued').length} replies queued` : 'A message without mentions is saved as a note.'}</span><span>⌘ / Ctrl + Enter to send</span></div></form>
      </>}
    </main>}
    {!narrow && !governance && panelView && <aside className="room-panel" aria-label="Room panel">{panelView}</aside>}
    {panel === 'about' && <Modal title="About Synauta" close={()=>setPanel(null)}><About info={versions}/></Modal>}
    {panel === 'contitext' && <Modal title="Contitext" close={()=>setPanel(null)}><ContitextSettings/></Modal>}
    {panel === 'room' && <Modal title="Create a room" close={() => setPanel(null)}><RoomForm save={async value => { const created = await api<Room>('/v1/rooms', 'POST', value); await refresh(); openRoomFromPage(created.id); }}/></Modal>}
    {panel === 'tasks' && room && <Modal title="One-off tasks and schedules" wide close={()=>closeTasks()}><RoomTasks back={()=>openWork()} key={room.id+(taskId??scheduleId??kind)} initialSchedules={kind==='schedules'} initialScheduleId={scheduleId} initialTaskId={taskId} showMessage={closeTasks} room={room} participants={seats} messages={messages}/></Modal>}
    {panel === 'settings' && room && <Modal title="Room settings" close={leavePanel}><RoomForm room={room} save={async value => { await api(`/v1/rooms/${room.id}`, 'PATCH', value); await refresh(); leavePanel(); }}/><Advisor key={"advisor-"+room.id} roomId={room.id} kind="room"/><RepositorySettings key={room.id} room={room} changed={refresh}/><ContitextRoomSettings key={'ct-'+room.id} room={room} changed={refresh}/></Modal>}
    {panel === 'models' && <Modal title="Agents & connections" close={() => setPanel(null)}><AgentDirectory changed={refresh} connect={replaces => connectAgent(replaces ?? null)} openRun={id=>void action(async()=>{setRunDetails(await api<RunDetail>(`/v1/runs/${id}`));setPanel(null);})}/></Modal>}
    {panel === 'participant' && selected && <Modal title="Add an agent" close={() => setPanel(null)}><ParticipantForm handles={state?.participants.map(p => p.handle) ?? []} models={models.filter(item => item.enabled && !item.retired && connections.some(c => c.status === 'active' && item.executionTarget === 'runner:'+c.id))} nextPosition={(state?.participants.at(-1)?.position ?? -10) + 10} save={async value => { await api(`/v1/rooms/${selected}/participants`, 'POST', value); setPanel(null); }} openModels={() => connectAgent()}/></Modal>}
    {panel === 'login' && loginId && <Modal title="Approve a sign-in" close={closeLogin}><LoginApproval id={loginId} done={closeLogin} openAccess={() => {closeLogin();setPanel('access');}}/></Modal>}
    {panel === 'access' && <Modal title="Access" close={()=>setPanel(null)}><AccessSettings/></Modal>}
    {panel === 'device' && deviceId && <Modal title="Connect a computer" close={closeDevice}><DeviceApproval id={deviceId} done={async () => {await refresh();closeDevice();setPanel('models');}}/></Modal>}
    {panel === 'pairing' && <Modal title={pairingReplaces ? 'Reconnect '+pairingReplaces.name : 'Add agents'} close={() => setPanel(null)}><ConnectComputer replaces={pairingReplaces}/></Modal>}
    {runDetails && <Modal title="Run details" close={() => setRunDetails(null)}><RunHolds key={runDetails.id} runId={runDetails.id} changed={refresh}/><dl className="run-details"><div><dt>Status</dt><dd>{label(runDetails.status)}</dd></div><div><dt>Started</dt><dd>{runDetails.startedAt ? new Date(runDetails.startedAt).toLocaleString() : 'Waiting'}</dd></div><div><dt>Waiting time</dt><dd>{runDetails.waitingSeconds != null ? `${runDetails.waitingSeconds.toFixed(1)}s` : '—'}</dd></div><div><dt>Execution time</dt><dd>{runDetails.executionSeconds != null ? `${runDetails.executionSeconds.toFixed(1)}s` : '—'}</dd></div>{runDetails.status==='running' && <div><dt>Execution time remaining</dt><dd>{runDetails.executionRemainingSeconds != null ? `${runDetails.executionRemainingSeconds.toFixed(1)}s` : '—'}</dd></div>}<div><dt>Input / output tokens</dt><dd>{runDetails.usage?.inputTokens ?? 'unknown'} / {runDetails.usage?.outputTokens ?? 'unknown'}</dd></div><div><dt>Reported cost</dt><dd>{runDetails.usage?.costUsd != null ? `$${runDetails.usage.costUsd.toFixed(6)}` : 'Unmetered'}</dd></div><div><dt>Reserved estimate</dt><dd>{runDetails.reservedCostUsd != null ? `$${runDetails.reservedCostUsd}` : 'Not configured'}</dd></div><div><dt>Context through message</dt><dd>{runDetails.contextUptoSeq ?? 'Not dispatched'}</dd></div><div><dt>Run ID</dt><dd className="mono">{runDetails.id}</dd></div>{runDetails.errorCode && <div><dt>Result</dt><dd>{label(runDetails.errorCode)}</dd></div>}{failureReportText(runDetails) && <div><dt>Connector report</dt><dd className="failure-report">{failureReportText(runDetails)}</dd></div>}</dl>{runDetails.activity && <div className="run-activity"><TurnSteps activity={runDetails.activity} open/></div>}{['failed','cancelled','interrupted'].includes(runDetails.status) && <div className="modal-actions"><p className="small-note">Retry requests another reply from the connected agent. Its own runtime and billing policies apply.</p><button className="primary" disabled={busy} onClick={() => void action(async () => { await api(`/v1/runs/${runDetails.id}/retry`, 'POST', undefined, crypto.randomUUID()); setRunDetails(null); })}>Retry this participant</button></div>}</Modal>}
  </div></KnownFiles.Provider></RoomCodes.Provider></OwnerName.Provider>;
}


/** P10: what happens while a decision waits for the owner. */
function DecideAfterField({value, onChange}: {value: number | null; onChange: (minutes: number | null) => void}) {
  const choices: [number | null, string][] = [[60, 'Decide for me after 1 hour'], [240, 'Decide for me after 4 hours'], [720, 'Decide for me after 12 hours'], [1440, 'Decide for me after 24 hours'], [null, 'Always wait for me']];
  const known = choices.some(([m]) => m === value);
  return <label>When I do not answer<select value={value === null ? 'wait' : String(value)} onChange={e => onChange(e.target.value === 'wait' ? null : Number(e.target.value))}>
    {!known && value !== null && <option value={String(value)}>Decide for me after {value} minutes</option>}
    {choices.map(([m, label]) => <option key={label} value={m === null ? 'wait' : String(m)}>{label}</option>)}</select>
    <small className="small-note">Unless you choose to always wait: while one item of a plan that asks at milestones waits for you, the items that do not depend on it go on, one at a time. After the time you choose, Synauta takes the default of a decision that can be undone: it runs a failed turn again once, approves a maker's plan, and continues after a milestone. Accepting work, extending limits, answering questions and approving actions always wait for you.</small></label>;
}
function RoomForm({room, save}: {room?: Room; save: (value: {code?: string; contitextProject?: string | null; standingGrants?: GrantSettings[]; checksNotRequired: string[]; delegation: Room['delegation']; title: string; mode: Room['mode']; limits: Limits; rules: string; rulesTemplate: RoomTemplateId | null; briefingLanguage: string; decideAfterMinutes: number | null; parallelItems: number; status?: Room['status']}) => Promise<void>}) {
  const [code, setCode] = useState(room?.code ?? '');
  const [project, setProject] = useState<string | null>();
  const [parallelItems, setParallelItems] = useState(room?.parallelItems ?? 3);
  const [briefingLanguage, setBriefingLanguage] = useState(room?.briefingLanguage ?? 'en');
  const [checks, setChecks] = useState((room?.checksNotRequired ?? []).join('\n'));
  const [grantsEdited, setGrantsEdited] = useState(false);
  const [standingGrants, setGrants] = useState<GrantSettings[]>(() =>
    (room?.standingGrants ?? []).map(({repository, base, actions}) => ({repository, base, actions})));
  const [delegation, setDelegation] = useState(room?.delegation);
  const [decideAfter, setDecideAfter] = useState<number | null>(room ? room.decideAfterMinutes : 240);
  const [rules, setRules] = useState(room ? room.rules : roomTemplate(NEW_ROOM_TEMPLATE).rules);
  // Rooms from before the template was recorded get it from their text on the next save.
  const [base, setBase] = useState<RoomTemplateId | null>(room ? room.rulesTemplate ?? describeRoomRules(room.rules, null).templateId : NEW_ROOM_TEMPLATE);
  const [title, setTitle] = useState(room?.title ?? ''); const [mode, setMode] = useState<Room['mode']>(room?.mode ?? 'human_only'); const [limits, setLimits] = useState<Limits>(room?.limits ?? {...DEFAULT_ROOM_LIMITS}); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const fields: {key: Exclude<keyof Limits, 'maxChainCostUsd'>; name: string; min: number; max: number; step?: string; scale?: number}[] = [{key:'maxAttachmentMb',name:'Attachment size (MB)',min:1,max:20},{key:'maxRunSeconds',name:'Execution minutes per reply',min:1/60,max:1440,step:'any',scale:60},{key:'maxChainSeconds',name:'Execution hours per workflow allowance',min:1/3600,max:24,step:'any',scale:3600},{key:'maxFollowups',name:'Agent follow-ups',min:0,max:20},{key:'maxChainMinutes',name:'Follow-up window (minutes)',min:1,max:1440},{key:'maxInvocations',name:'Total reply requests',min:1,max:100},{key:'maxInputTokens',name:'Input token limit',min:4096,max:200000},{key:'maxOutputTokens',name:'Output token limit',min:1,max:16000}];
  async function submit(status?: Room['status']) {
    if (grantsEdited && !RoomPatch.safeParse({standingGrants}).success) {
      setError('Use a unique owner/repository name and select at least one action per repository.');
      return;
    }
    const lines = checks.split('\n').map(line => line.trim()).filter(Boolean);
    if (lines.length > 40 || lines.some(line => line.length > 200)) {
      setError('Enter up to 40 check names, each up to 200 characters.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await save({/* Always explicit for a new room: the server's default must not apply without being shown. */ ...(room ? {} : {contitextProject: project ?? null}), ...(code && code !== room?.code ? {code} : {}), ...(grantsEdited ? {standingGrants} : {}), checksNotRequired: checkNames(checks), delegation, title, mode, limits, rules,
        rulesTemplate: rules.trim() ? base : null, briefingLanguage, decideAfterMinutes: decideAfter, parallelItems, ...(status ? {status} : {})});
    } catch (e) { setError(e instanceof ApiError && e.code === 'room_code_taken' ? `Another of your rooms has or had the code ${code}. Choose another one.` : errorText(e)); } finally { setBusy(false); }
  }
  return <form onSubmit={event => { event.preventDefault(); void submit(); }} className="settings-form"><label>Room name<input value={title} onChange={event => setTitle(event.target.value)} required maxLength={200} autoFocus placeholder="A question worth exploring"/></label><label>Room code<small>2 to 5 letters and digits. Work in this room is named by it, for example {code || 'WEB'}-23. {room ? 'After a change the old code still opens the same work.' : 'Leave it empty for a suggestion from the name.'}</small><input value={code} onChange={event => setCode(event.target.value.toUpperCase())} required={Boolean(room)} minLength={2} maxLength={5} pattern="[A-Z][A-Z0-9]{1,4}" title="2 to 5 letters and digits, starting with a letter"/></label><label>Conversation mode<select value={mode} onChange={event => setMode(event.target.value as Room['mode'])}><option value="human_only">Human-led — you choose who replies</option><option value="collaborative">Collaborative — bounded agent replies</option></select></label>{!room && <ContitextRoomChoice value={project} onChange={setProject}/>}<p className="small-note">Each agent keeps its own tools, credentials and permissions. Repository access is not required to join the conversation.</p><RoomRulesField rules={rules} setRules={setRules} base={base} setBase={setBase} existing={Boolean(room)}/><BriefingLanguageField value={briefingLanguage} onChange={setBriefingLanguage}/><DelegationField value={delegation} change={setDelegation}/>
    <GrantField value={standingGrants} change={grants => { setGrantsEdited(true); setGrants(grants); }} enabled={!!delegation?.enabled} integrate={!!delegation?.integrate}/>
    <label>External checks not required for this room
      <small>One name per line, up to 40. Applies to new and existing work, including work awaiting acceptance. Plans and items can add their own exemptions.</small>
      <textarea rows={3} maxLength={9000} value={checks} onChange={e => setChecks(e.target.value)}/>
    </label>
    <label>Independent items at the same time
      <input type="number" min={1} max={6} required value={parallelItems} onChange={e => setParallelItems(Number(e.target.value))}/>
      <small>For plan items that can run independently, made by different agents. Conversation replies and all other turns run beside them, one at a time. 1 runs every turn in the room one at a time.</small>
    </label>
    {!delegation?.enabled && <DecideAfterField value={decideAfter} onChange={setDecideAfter}/>}<details open={Boolean(room)}><summary>Conversation limits</summary><p className="small-note">Limits apply to each human-started chain. Continue grants another allowance. Tighter limits apply immediately and may stop an active reply. Higher limits apply to new chains and explicit continuations.</p><p className="small-note">Queueing, offline waiting and gaps between replies do not use execution time. Agent initialization and permission prompts in the agent terminal do. Task retries and handoffs share the original workflow budget. Long tasks require an updated connector.</p><button type="button" onClick={()=>setLimits(previous=>({...previous,maxRunSeconds:3600,maxChainSeconds:14400}))}>Apply development preset</button><p className="small-note">Sets 60 minutes per reply and 4 hours per workflow. Save changes to apply.</p><div className="field-grid">{fields.map(field => <label key={field.key}>{field.name}<NumberInput min={field.min} max={field.max} step={field.step ?? 1} value={limits[field.key]/(field.scale ?? 1)} required onValue={value => setLimits(previous => ({...previous,[field.key]:field.scale ? Math.round(value*field.scale) : value}))}/></label>)}<label>Cost limit for metered agents (USD)<input type="number" min={0.000001} max={100} step="any" value={limits.maxChainCostUsd ?? ''} placeholder="No limit" onChange={event => setLimits(previous => ({...previous,maxChainCostUsd:event.target.value.trim() ? Number(event.target.value) : null}))}/></label></div><p className="small-note">Agents may ask each other for follow-ups only within the window after a chain starts, and up to their number. A cost limit counts only agents you mark as metered, and applies only when you set one.</p></details>{error && <p role="alert" className="error">{error}</p>}<div className="modal-actions">{room && <button type="button" className="text-button danger" disabled={busy} onClick={() => void submit(room.status === 'archived' ? 'active' : 'archived')}>{room.status === 'archived' ? 'Restore room' : 'Archive room'}</button>}<button className="primary" disabled={busy}>{busy ? 'Saving…' : room ? 'Save changes' : 'Create room'}</button></div></form>;
}
function ParticipantForm({models, handles, nextPosition, save, openModels}: {models: Model[]; handles: string[]; nextPosition: number; save: (value: {modelId: string; handle: string; displayName: string; position: number}) => Promise<void>; openModels: () => void}) {
  const suggestHandle = (name: string) => { const base=(name.toLowerCase().replace(/[^a-z0-9_-]/g,'').replace(/^[^a-z]+/,'').slice(0,24) || 'agent'); let handle=base; for(let n=2;handles.includes(handle) || handle==='all';n++)handle=base+'-'+n; return handle; };
  const [model, setModel] = useState(models[0]?.id ?? ''); const [handle, setHandle] = useState(suggestHandle(models[0]?.name ?? 'agent')); const [name, setName] = useState(models[0]?.name ?? ''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  if (!models.length) return <div className="empty-modal"><p>Connect an existing agent, then bring it into this room. Repository access is not required to discuss.</p><button className="primary" onClick={openModels}>Connect an existing agent</button></div>;
  return <form className="settings-form" onSubmit={event => { event.preventDefault(); setBusy(true);setError('');void save({modelId:model,handle,displayName:name,position:Math.min(nextPosition,1000)}).catch(e => setError(errorText(e))).finally(() => setBusy(false)); }}><button type="button" onClick={openModels}>Connect an existing agent</button><label>Registered agent<select value={model} onChange={event => { setModel(event.target.value);const nextName=models.find(item => item.id === event.target.value)?.name ?? '';setName(nextName);setHandle(suggestHandle(nextName)); }}>{models.map(item => <option key={item.id} value={item.id}>{item.name}{item.available ? ' · Connected' : ' · Offline'}</option>)}</select></label>{models.find(item => item.id === model)?.available === false && <p className="offline-note" role="status">This agent's computer is offline. It can join now, and replies once its connection runs again: on that computer, run <code>synauta acp start</code>.</p>}<label>Name in this room<input value={name} onChange={event => setName(event.target.value)} required maxLength={100}/></label><label>Mention handle<input value={handle} onChange={event => setHandle(event.target.value)} required pattern="[a-z][a-z0-9_\-]{0,31}" maxLength={32} placeholder="reviewer"/></label><p className="small-note">Use lowercase letters, numbers, underscores or hyphens. Mention this participant with @{handle || 'reviewer'}.</p>{error && <p className="error" role="alert">{error}</p>}<div className="modal-actions"><button className="primary" disabled={busy}>{busy ? 'Adding…' : 'Add to room'}</button></div></form>;
}
try { const destination=takeApprovalReturn(window.sessionStorage);if(destination&&!window.location.hash)history.replaceState(null,'',window.location.pathname+window.location.search+destination); } catch { /* Navigation never requires browser storage. */ }
createRoot(document.getElementById('root')!).render(<StrictMode><App/></StrictMode>);

void retireBrowserFeatures();

/** "Storage: 1.2 GB of 2 GB used" for the account menu. */
async function storageStatus() {
  const usage = await api<{usedBytes: number; limitBytes: number; files: number}>('/v1/storage');
  const size = (n: number) => n >= 1024 ** 3 ? `${Number((n / 1024 ** 3).toFixed(1))} GB` : n >= 1024 ** 2 ? `${Math.round(n / 1024 ** 2)} MB` : `${Math.ceil(n / 1024)} KB`;
  return `Storage: ${size(usage.usedBytes)} of ${size(usage.limitBytes)} used`;
}
