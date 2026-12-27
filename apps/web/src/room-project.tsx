// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useState } from 'react';
import type { Room } from '@synauta/contracts';
import { api } from './api.js';
import { contitextError } from './contitext.js';

export type Recording = {reason: string | null; last: {id: string; kind: string; text: string; at: string} | null};
type Handoff = {displayName: string; summary: string | null; nextAction: string | null; author: string | null; at: string | null};

const KINDS: Record<string, string> = {handoff: 'Handoff', decision: 'Decision', question: 'Question', checkpoint: 'Checkpoint'};
/** Why there is no entry, or why the newest one has not arrived. Null when there is nothing to explain. */
export function recordingReason(reason: string | null): string | null {
  switch (reason) {
    case null: return null;
    case 'choice_required': return 'The saved name can mean more than one project. Choose the exact one in Room settings.';
    case 'sign_in_again': return 'Sign in to Contitext again: connect your account from the menu under your name.';
    case 'undecided': return 'Nothing is sent until you answer whether to record milestones.';
    case 'off': return 'Record milestones is off. Nothing is sent.';
    case 'pending': return 'An entry is waiting to be sent.';
    case 'empty': return 'No entry yet. The first is written when work ends or you decide something.';
    case 'no_write_permission': return 'Your Contitext account has no permission to write to this project.';
    case 'project_unavailable': return 'The project is not available to your Contitext account.';
    default: return 'Contitext cannot be reached. Synauta keeps trying.';
  }
}

export function RoomProjectView({project, repository, recording, handoff, problem, settings}: {
  project: string | null; repository: string | null; recording: Recording | null; handoff: Handoff | null; problem: string; settings: () => void;
}) {
  if (!project && !repository) return null;
  const last = recording?.last;
  // A failed read explains more than "no entry yet", but not more than a failed write.
  const known = recording?.reason && !['empty','pending'].includes(recording.reason) ? recordingReason(recording.reason) : null;
  const reason = known ?? (problem || (recording && recordingReason(recording.reason)));
  return <section className="room-project" aria-label="Project">
    {project && <>
      <div className="room-project-name"><strong>{handoff?.displayName ?? project}</strong><button className="text-button" onClick={settings}>Settings</button></div>
      <small>Contitext{handoff && handoff.displayName !== project ? ` · ${project}` : ''}</small>
      {last && <div className="room-project-entry"><small>Last entry · {KINDS[last.kind] ?? last.kind} · <time dateTime={last.at}>{new Date(last.at).toLocaleString()}</time></small>
        {last.text.length > 160 ? <details><summary>{last.text.slice(0, 140)}…</summary><p>{last.text}</p></details> : <p>{last.text}</p>}</div>}
      {reason && <p className="room-project-reason" role="status">{reason}</p>}
      {handoff?.summary && <details><summary>Latest handoff in the project</summary><p>{handoff.summary}</p>{handoff.nextAction && <p><strong>Next:</strong> {handoff.nextAction}</p>}
        {handoff.at && <small>{handoff.author ?? 'Unknown'} · {new Date(handoff.at).toLocaleString()}</small>}</details>}
    </>}
    {repository && <p className="room-project-repository"><small>Repository</small> {repository}</p>}
  </section>;
}

/** The room's Contitext project and repository. Self-contained, so a later page design can place it elsewhere. */
export function RoomProject({room, changes, settings}: {room: Room; /** Changes when something was just saved. */ changes: number; settings: () => void}) {
  const project = room.contitextProject ?? null, binding = room.repositoryBindingId ?? null;
  const [recording, setRecording] = useState<Recording | null>(null), [handoff, setHandoff] = useState<Handoff | null>(null);
  const [readError, setReadError] = useState(''), [handoffError, setHandoffError] = useState('');
  const [repository, setRepository] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { const value = await api<Recording | null>(`/v1/rooms/${room.id}/contitext/recording`); setReadError(''); return value; }
    catch (e) { setReadError(contitextError(e)); return undefined; }
  }, [room.id]);
  // Entries are written in the background, so look again: soon while one is on its way, otherwise now and then.
  useEffect(() => {
    if (!project) return;
    let live = true, timer: number | undefined;
    const look = async () => {
      const value = document.visibilityState === 'visible' ? await load() : undefined;
      if (!live) return;
      if (value !== undefined) setRecording(value);
      timer = window.setTimeout(() => void look(), value?.reason === 'pending' ? 3000 : 20000);
    };
    void look();
    return () => { live = false; window.clearTimeout(timer); };
  }, [load, project, room.recordMilestones, changes]);
  const lastEntry = recording?.last?.id;
  useEffect(() => {
    if (!project) return;
    let live = true;
    void api<Handoff | null>(`/v1/rooms/${room.id}/contitext`).then(value => { if (live) { setHandoff(value); setHandoffError(''); } })
      .catch(e => { if (live) { setHandoff(null); setHandoffError(contitextError(e)); } });
    return () => { live = false; };
  }, [room.id, project, lastEntry]);
  useEffect(() => {
    if (!binding) return;
    let live = true;
    void api<{id: string; name: string}[]>('/v1/repository-bindings').then(all => { if (live) setRepository(all.find(b => b.id === binding)?.name ?? null); }, () => {});
    return () => { live = false; };
  }, [binding]);
  return <RoomProjectView project={project} repository={binding && repository} recording={recording} handoff={handoff} problem={readError || handoffError} settings={settings}/>;
}
