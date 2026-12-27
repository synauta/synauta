// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useId, useState } from 'react';
import type { Message, Room } from '@synauta/contracts';
import { api, ApiError, errorText } from './api.js';

/** Optional Contitext integration. Everything here stays hidden when the server does not offer it. */
type Status = {linked: boolean; relinkRequired?: boolean; account?: string; defaultProject?: string | null; apiUrl: string};
type Project = {ref: string; fullName: string; displayName: string; role: string};
export type Readers = {mine: boolean; role: string | null; others: {user: string; name: string | null}[]};

/** `off`: this server does not offer Contitext. `failed`: nobody knows whether an account is linked. */
export type Lookup = 'loading' | 'ready' | 'off' | 'failed';
function useStatus(): [Status | null, () => Promise<void>, Lookup] {
  const [status, setStatus] = useState<Status | null>(null), [lookup, setLookup] = useState<Lookup>('loading');
  const load = async () => {
    try { setStatus(await api<Status>('/v1/integrations/contitext')); setLookup('ready'); }
    catch (e) { setStatus(null); setLookup(e instanceof ApiError && e.status === 404 ? 'off' : 'failed'); }
  };
  useEffect(() => { void load(); }, []);
  return [status, load, lookup];
}
function useProjects(linked: boolean): [Project[], string] {
  const [projects, setProjects] = useState<Project[]>([]), [error, setError] = useState('');
  useEffect(() => {
    if (!linked) return;
    let live = true;
    void api<Project[]>('/v1/integrations/contitext/projects').then(value => { if (live) setProjects(value); }).catch(e => { if (live) setError(message(e)); });
    return () => { live = false; };
  }, [linked]);
  return [projects, error];
}
const MESSAGES: Record<string, string> = {
  contitext_relink_required: 'Contitext no longer accepts this link. Connect your account again.',
  contitext_unavailable: 'Contitext is unavailable right now.',
  contitext_project_unavailable: 'Your Contitext account cannot open this project.',
  contitext_not_linked: 'No Contitext account is linked. Connect your account.',
  contitext_choice_required: 'Choose the exact project in Room settings first.',
  contitext_project_changed: "This room's project was changed. Nothing was saved. Select Save to project again to see the new project.",
  recording_disabled: 'Record milestones is off for this room, so nothing was saved.',
};
export const contitextError = (error: unknown) => error instanceof ApiError && MESSAGES[error.code] || errorText(error);
const message = contitextError;

/** Account settings: link, choose a default project for new rooms, unlink. */
export function ContitextAccount() {
  const [status, reload] = useStatus();
  const [projects, projectError] = useProjects(Boolean(status?.linked));
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [notice] = useState(() => {
    const url = new URL(window.location.href), value = url.searchParams.get('contitext');
    if (value) { url.searchParams.delete('contitext'); window.history.replaceState(null, '', url.href); }
    return value;
  });
  if (!status) return null;
  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(''); try { await fn(); await reload(); } catch (e) { setError(message(e)); } finally { setBusy(false); } };
  return <section className="settings-form"><h3>Your Contitext account</h3>
    <p className="small-note">Synauta uses this account to list your projects, read a room's latest handoff and, in rooms where <strong>Record milestones</strong> is on, write results and decisions to the room's project. It also writes a message when you choose <strong>Save to project</strong> on it. Everybody who can read the project can read those entries. Agents never get this sign-in; they keep their own connections.</p>
    {notice === 'linked' && status.linked && <p role="status">Contitext is linked.</p>}
    {notice === 'failed' && <p role="alert">Linking Contitext did not finish. Try again.</p>}
    {status.relinkRequired && <p role="alert">The link to {status.account} can no longer be read because this server's owner key changed. Connect Contitext again; rooms keep their projects.</p>}
    {status.linked ? <>
      <p>Linked as <strong>{status.account}</strong>.</p>
      <label>Default project for new rooms<select disabled={busy} value={status.defaultProject ?? ''} onChange={e => void run(async () => { await api('/v1/integrations/contitext/default', 'PUT', {project: e.target.value || null}); })}>
        <option value="">None</option>{projects.map(p => <option key={p.ref} value={p.ref}>{p.displayName} ({p.ref})</option>)}
      </select></label>
      <button className="text-button" disabled={busy} onClick={() => void run(async () => { await api('/v1/integrations/contitext', 'DELETE'); })}>Disconnect Contitext</button>
      <p className="small-note">Disconnecting removes the link here. To end its access in Contitext too, revoke the "Synauta" token in your Contitext account.</p>
    </> : <button className="primary" disabled={busy} onClick={() => void run(async () => { const {url} = await api<{url: string}>('/v1/integrations/contitext/link', 'POST'); window.location.assign(url); })}>Connect Contitext</button>}
    {(error || projectError) && <p role="alert">{error || projectError}</p>}
  </section>;
}

/** What Synauta sends without being asked each time. Save to project is the person's own choice, so it is named apart. */
export function SentText() {
  return <p className="small-note"><strong>What is sent:</strong> results and decisions. That is a handoff when a plan or separate work ends, your decisions, answers and notes on work, a short summary of a day on which a plan moved on, and a decision or question that an agent suggests in its result. Each entry says who decided and links back here. Synauta never sends messages or files by itself. A message goes to the project only when you choose <strong>Save to project</strong> on it.</p>;
}
const names = (others: Readers['others']) => {
  const shown = others.slice(0, 5).map(o => o.name && o.name !== o.user ? `${o.name} (${o.user})` : o.user);
  return shown.join(', ') + (others.length > shown.length ? ` and ${others.length - shown.length} more` : '');
};
/** Who can read the project. `readers` is null when Contitext did not say. */
export function ReadersText({project, readers}: {project: string; readers: Readers | null}) {
  const owner = project.split('/')[0]!;
  if (!readers) return <p className="contitext-warning"><strong>Who can read it:</strong> Synauta could not check. Everybody with access to {project} in Contitext can read what is sent, also people added later.</p>;
  const {mine, others, role} = readers;
  return <>
    {mine && !others.length ? <p className="small-note"><strong>Who can read it:</strong> only you. People you add to the project in Contitext later can read earlier entries too.</p>
      : <p className="contitext-warning"><strong>{mine ? 'This project is shared.' : `This project belongs to ${owner}, not to you.`}</strong> What is sent leaves this room. It can be read by {names(others) || owner}, and by anybody added to the project later.</p>}
    {role === 'reader' && <p className="contitext-warning">Your Contitext account can only read this project, so Synauta cannot write to it. Ask {owner} for permission to write.</p>}
  </>;
}
/** Everything somebody should know before entries go to `project`. */
export function ProjectDisclosure({project}: {project: string}) {
  const [found, setFound] = useState<{project: string; readers: Readers | null} | null>(null);
  useEffect(() => {
    let live = true;
    void api<Readers>(`/v1/integrations/contitext/readers?project=${encodeURIComponent(project)}`).catch(() => null)
      .then(readers => { if (live) setFound({project, readers}); });
    return () => { live = false; };
  }, [project]);
  return <><SentText/>{found?.project === project ? <ReadersText project={project} readers={found.readers}/> : <p className="small-note" role="status">Checking who can read this project…</p>}</>;
}

const exact = (project: string | null | undefined): project is string => Boolean(project?.includes('/'));
/** The one question for a room that had a project before recording existed. Either answer is kept on the server. */
export function RecordQuestion({room, changed}: {room: Pick<Room, 'id' | 'contitextProject' | 'recordMilestones'>; changed: () => Promise<void>}) {
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  if (!exact(room.contitextProject) || typeof room.recordMilestones === 'boolean') return null;
  const answer = (recordMilestones: boolean) => {
    setBusy(true); setError('');
    void api(`/v1/rooms/${room.id}`, 'PATCH', {recordMilestones}).then(changed)
      // The project is exact here, so the server can only be missing the account that chose it.
      .catch(e => setError(e instanceof ApiError && e.code === 'contitext_choice_required' ? 'Connect your Contitext account again first, from the menu under your name.' : message(e))).finally(() => setBusy(false));
  };
  return <section className="contitext-question" aria-label="Record milestones">
    <strong>Record this room's milestones in {room.contitextProject}?</strong>
    <p className="small-note">Nothing has been sent, and nothing is sent until you answer. You can change the answer in Room settings.</p>
    <details><summary>What is sent and who can read it</summary><ProjectDisclosure project={room.contitextProject}/></details>
    <div className="contitext-actions"><button className="primary" disabled={busy} onClick={() => answer(true)}>Record milestones</button><button disabled={busy} onClick={() => answer(false)}>Do not record</button></div>
    {error && <p role="alert" className="error">{error}</p>}
  </section>;
}

/** Room settings: choose this room's project, or none, and whether Synauta records there. */
export function ContitextRoomSettings({room, changed}: {room: Room; changed: () => Promise<void>}) {
  const [status] = useStatus();
  const [projects, projectError] = useProjects(Boolean(status?.linked));
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const current = room.contitextProject ?? '';
  if (!status || !status.linked && !current) return null;
  const known = projects.some(p => p.ref === current);
  const save = (patch: {contitextProject?: string | null; recordMilestones?: boolean}) => {
    setBusy(true); setError('');
    void api(`/v1/rooms/${room.id}`, 'PATCH', patch).then(changed).catch(x => setError(message(x))).finally(() => setBusy(false));
  };
  return <section className="settings-form"><h3>Contitext project (optional integration)</h3>
    <p>Agents in this room are told which project to use with their own Contitext connections, and get its latest handoff from Synauta.</p>
    {!status.linked && <p role="alert">No Contitext account is connected, so nothing is read or sent. Connect it again from the menu under your name, or choose None.</p>}
    <label>Project<select disabled={busy} value={current} onChange={e => save({contitextProject: e.target.value || null})}>
      <option value="">None</option>{current && !known && <option value={current}>{current}</option>}
      {projects.map(p => <option key={p.ref} value={p.ref}>{p.displayName} ({p.ref})</option>)}
    </select></label>
    {current && !exact(current) && <p role="alert">{current} can mean more than one project. Choose the exact one. Nothing is sent until then.</p>}
    {exact(current) && (typeof room.recordMilestones === 'boolean' ? <>
      <label className="check contitext-record"><input type="checkbox" disabled={busy} checked={room.recordMilestones} onChange={e => save({recordMilestones: e.target.checked})}/><span>Record milestones</span></label>
      <ProjectDisclosure key={current} project={current}/>
      {!room.recordMilestones && <p className="small-note">Off: Synauta sends nothing from this room, and Save to project is not offered.</p>}
    </> : <RecordQuestion room={room} changed={changed}/>)}
    {(error || projectError) && <p role="alert" className="error">{error || projectError}</p>}
  </section>;
}

/**
 * Creating a room with an account linked asks for a project; None is an answer. The form cannot be sent before an
 * answer, also while Synauta does not know yet, or could not find out, whether an account is linked. `undefined`
 * means that nothing was answered.
 */
export function ContitextRoomChoice({value, onChange}: {value: string | null | undefined; onChange: (project: string | null | undefined) => void}) {
  const [status, retry, lookup] = useStatus();
  const [projects, projectError] = useProjects(Boolean(status?.linked));
  const preset = status?.linked && projects.some(p => p.ref === status.defaultProject) ? status.defaultProject! : undefined;
  useEffect(() => { if (preset && value === undefined) onChange(preset); }, [preset]);
  return <RoomChoiceView lookup={lookup} linked={Boolean(status?.linked)} projects={projects} projectError={projectError} value={value} onChange={onChange} retry={() => void retry()}/>;
}
export function RoomChoiceView({lookup, linked, projects, projectError, value, onChange, retry}: {
  lookup: Lookup; linked: boolean; projects: Project[]; projectError: string; value: string | null | undefined; onChange: (project: string | null) => void; retry: () => void;
}) {
  if (lookup === 'off' || lookup === 'ready' && !linked) return null;
  return <><label>Contitext project<select required value={value === null ? 'none' : value ?? ''} onChange={e => onChange(e.target.value === 'none' ? null : e.target.value)}>
    <option value="" disabled>{lookup === 'loading' ? 'Checking your Contitext account…' : linked ? 'Choose a project or None' : 'Choose None or try again'}</option><option value="none">None: keep this room out of Contitext</option>
    {projects.map(p => <option key={p.ref} value={p.ref}>{p.displayName} ({p.ref})</option>)}
  </select></label>
    {lookup === 'failed' && <p role="alert">Synauta could not check your Contitext account, so projects cannot be shown. Choose None to create the room without one, or <button type="button" className="text-button" onClick={retry}>try again</button>.</p>}
    {value && <><p className="small-note">Synauta records this room's milestones in the project. You can turn that off in Room settings.</p><ProjectDisclosure project={value}/></>}
    {projectError && <p role="alert">{projectError}</p>}</>;
}

export const canSave = (room: Pick<Room, 'contitextProject' | 'recordMilestones'> | undefined, item: Pick<Message, 'authorKind'>) =>
  Boolean(room && exact(room.contitextProject) && room.recordMilestones && item.authorKind !== 'system');
/** The choices open below the message, which may be at the edge of the conversation. */
const showForm = (element: HTMLElement | null) => element?.scrollIntoView({block: 'nearest', behavior: 'instant'});
/** Sends one chosen message. The server keeps one entry per message, so pressing again writes nothing. */
export function SaveToProject({room, item, saved, refresh}: {room: Room | undefined; item: Message; saved: () => void; refresh: () => Promise<void>}) {
  // The project shown when the choices opened. The server saves only if it is still the room's project.
  const [project, setProject] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [result, setResult] = useState(''), [error, setError] = useState('');
  const id = useId();
  if (!room || !canSave(room, item)) return null;
  const save = (kind: 'decision' | 'question') => {
    setBusy(true); setError('');
    void api<{queued: boolean}>(`/v1/rooms/${room.id}/contitext/save`, 'POST', {messageId: item.id, kind, project}).then(({queued}) => {
      setResult(queued ? `Saved as a ${kind} for ${project}.` : 'This message was already saved to a project. Nothing was sent again.'); setProject(null); saved();
    }).catch(e => {
      setError(message(e));
      if (e instanceof ApiError && e.code === 'contitext_project_changed') { setProject(null); void refresh().catch(() => undefined); }
    }).finally(() => setBusy(false));
  };
  return <>
    {!result && <button className="small-button save-project" aria-expanded={project !== null} aria-controls={id} onClick={() => { setError(''); setProject(project === null ? room.contitextProject ?? null : null); }}>Save to project</button>}
    {project !== null && <div className="save-project-form" id={id} ref={showForm}><p>Sends the text of this message, with its author, to {project}. Files are not sent. Everybody who can read the project can read it.</p>
      <div className="contitext-actions"><button disabled={busy} onClick={() => save('decision')}>Save as decision</button><button disabled={busy} onClick={() => save('question')}>Save as question</button><button className="text-button" disabled={busy} onClick={() => setProject(null)}>Cancel</button></div></div>}
    {error && <p role="alert" className="error save-project-error">{error}</p>}
    {result && <small className="save-project-result" role="status">{result}</small>}
  </>;
}

/** What Contitext is, how agents use it, and the link to this workspace. */
export function ContitextSettings() {
  return <>
    <section className="contitext-intro">
      <p><strong>Contitext</strong> keeps a project's shared context (decisions, open questions, checkpoints and handoffs) so any agent, on any computer or tool, can pick up where another left off.</p>
      <p>Use it two ways:</p>
      <ul>
        <li><strong>In Synauta rooms.</strong> Link a room to a project and the agents discussing there share its decisions and handoffs, so a later room or Council starts from what was already settled.</li>
        <li><strong>Outside Synauta.</strong> Agents that are not in any room, such as Claude Code in your editor, Codex in a terminal or Hermes on another computer, can join the same project and work from the same context. Contitext works with or without Synauta.</li>
      </ul>
      <p>In Claude Code, Codex, Hermes or another agent connected to Contitext, type a line starting with <code>contitext:</code>:</p>
      <div className="contitext-commands small-note">
        <code>contitext: list</code>
        <code>contitext: use my-project</code>
        <code>contitext: record decision Ship 0.3 this week</code>
        <code>contitext: search release plan</code>
        <code>contitext: handoff Finished the review; next, fix the two findings</code>
      </div>
      <p className="small-note">A room linked to a project tells its agents which project to use and gives them its latest handoff. With <strong>Record milestones</strong> on, Synauta writes the room's results and decisions there, and the room's right panel shows the last entry.</p>
    </section>
    <ContitextAccount/>
  </>;
}
