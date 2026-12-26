// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react';
import type { Room } from '@synauta/contracts';
import { api, ApiError, errorText } from './api.js';

/** Optional Contitext integration. Everything here stays hidden when the server does not offer it. */
type Status = {linked: boolean; relinkRequired?: boolean; account?: string; defaultProject?: string | null; apiUrl: string};
type Project = {ref: string; fullName: string; displayName: string; role: string};
type Handoff = {project: string; displayName: string; summary: string | null; nextAction: string | null; author: string | null; at: string | null};

function useStatus(): [Status | null, () => Promise<void>] {
  const [status, setStatus] = useState<Status | null>(null);
  const load = async () => { try { setStatus(await api<Status>('/v1/integrations/contitext')); } catch { setStatus(null); } };
  useEffect(() => { void load(); }, []);
  return [status, load];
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
const message = (error: unknown) => error instanceof ApiError && error.message === 'contitext_relink_required' ? 'Contitext no longer accepts this link. Connect again.' : error instanceof ApiError && error.message === 'contitext_unavailable' ? 'Contitext is unavailable right now.' : errorText(error);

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
    <p className="small-note">Synauta reads the latest handoff and writes milestones when recording is on. People with access to the project can read those entries. Agents keep their own connections.</p>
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

/** Room settings: choose this room's project, or none. Hidden until the account is linked. */
export function ContitextRoomSettings({room, changed}: {room: Room; changed: () => Promise<void>}) {
  const [status] = useStatus();
  const [projects, projectError] = useProjects(Boolean(status?.linked));
  const [error, setError] = useState('');
  if (!status?.linked) return null;
  const current = room.contitextProject ?? '';
  const known = projects.some(p => p.ref === current);
  return <section className="settings-form"><h3>Contitext project (optional integration)</h3>
    <p>Agents in this room are told which project to use with their own Contitext connections. The room shows its latest handoff.</p>
    <label>Project<select value={current} onChange={e => { setError(''); void api(`/v1/rooms/${room.id}`, 'PATCH', {contitextProject: e.target.value || null}).then(changed).catch(x => setError(message(x))); }}>
      <option value="">None</option>{current && !known && <option value={current}>{current}</option>}
      {projects.map(p => <option key={p.ref} value={p.ref}>{p.displayName} ({p.ref})</option>)}
    </select></label>
    {(error || projectError) && <p role="alert">{error || projectError}</p>}
  </section>;
}

/** A compact strip under the room header with the project's latest handoff. */
export function ContitextBanner({room}: {room: Room}) {
  const [handoff, setHandoff] = useState<Handoff | null>(null), [error, setError] = useState(''), [open, setOpen] = useState(false);
  const load = (fresh = false) => api<Handoff | null>(`/v1/rooms/${room.id}/contitext${fresh ? '?fresh=1' : ''}`).then(value => { setHandoff(value); setError(''); }).catch(e => setError(message(e)));
  useEffect(() => { setHandoff(null); setError(''); if (room.contitextProject) void load(); }, [room.id, room.contitextProject]);
  if (!room.contitextProject) return null;
  return <div className="notice contitext-banner">
    <div><strong>Contitext · {handoff?.displayName ?? room.contitextProject}</strong>
      {error ? <span> {error}</span> : handoff?.summary ? <span> {open ? handoff.summary : handoff.summary.split('\n')[0]!.slice(0, 160)}</span> : handoff && <span> No handoff yet.</span>}
      {open && handoff?.nextAction && <p><strong>Next:</strong> {handoff.nextAction}</p>}
      {open && handoff?.at && <p className="small-note">{handoff.author ?? 'Unknown'} · {new Date(handoff.at).toLocaleString()}</p>}
    </div>
    <div>{handoff?.summary && <button className="text-button" onClick={() => setOpen(!open)}>{open ? 'Less' : 'More'}</button>}<button className="text-button" onClick={() => void load(true)}>Refresh</button></div>
  </div>;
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
      <p className="small-note">A room linked to a project tells its agents which project to use, and shows the project's latest handoff at the top.</p>
    </section>
    <ContitextAccount/>
  </>;
}
