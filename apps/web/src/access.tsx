// SPDX-License-Identifier: AGPL-3.0-only
// v0.4: approving `synauta login` from the CLI, and Account → Access.
// v0.4.4: an assistant's sign-in, whose rooms and permissions the owner chooses on both pages.
import { useCallback, useEffect, useState } from 'react';
import type { Room } from '@synauta/contracts';
import { api, errorText } from './api.js';
import { quote } from './connect.js';
import { CopyCommand } from './connector-install.js';

type LoginRequest = {redirect?:string; id: string; name: string; code: string; status: 'waiting' | 'approved' | 'delivered' | 'rejected' | 'expired'; scope?: 'assistant'; computer?: string; expiresAt: string};
type Creation = {agentIds:string[]; projects:string[]};
type AccessToken = {createRooms?: Creation | null; id: string; name: string; scope: 'manage' | 'assistant'; computer?: string; rooms?: string[]; startPlans?: boolean; acceptWork?: boolean; createdAt: string; lastUsedAt: string | null; expiresAt: string | null; current: boolean};
const storageKey = 'synauta.pending-login';
export function rememberLogin(id: string | null) {
  try { if (id) sessionStorage.setItem(storageKey, id); else sessionStorage.removeItem(storageKey); } catch { /* Browser storage is optional. */ }
}
/** A `#login=` link survives signing in first. */
export function pendingLogin() {
  const match = /^#login=((?:mcp-)?[a-f0-9-]{36})$/.exec(window.location.hash);
  if (match?.[1]) { rememberLogin(match[1]); return match[1]; }
  try { const id = sessionStorage.getItem(storageKey); return id && /^(?:mcp-)?[a-f0-9-]{36}$/.test(id) ? id : null; } catch { return null; }
}
const date = (iso: string | null) => iso ? new Date(iso).toLocaleString() : 'Never';

/** The command that signs an assistant in. */
export const loginCommand = (command: string, origin: string) => `${command} login ${quote(origin)} --assistant`;

/** What an assistant may use, as the owner chooses it. */
export type AssistantAccess = {createRooms?: Creation | null; rooms: string[]; startPlans: boolean; acceptWork: boolean};
type RoomChoice = Pick<Room, 'id' | 'title' | 'status'>;
const useRooms = (wanted: boolean, failed: (message: string) => void) => {
  const [rooms, setRooms] = useState<RoomChoice[] | null>(null);
  useEffect(() => { if (wanted) void api<Room[]>('/v1/rooms').then(setRooms, e => failed(errorText(e))); }, [wanted, failed]);
  return rooms;
};
export function AssistantLimits() {
  return <div className="assistant-limits">
    <h3>In the rooms you choose, it can</h3>
    <ul><li>read everything, including files</li><li>write messages, send files and save messages to the room’s project</li><li>create and change plans and work items, and add notes and guidance</li><li>answer agents&rsquo; questions, send work back, and pause or stop work</li></ul>
    <h3>It can never</h3>
    <ul><li>see or use your other rooms</li><li>approve a step an agent asks you to allow, or answer an agent&rsquo;s sign-in</li><li>manage sign-ins or connections, or change members, settings or rules after creation</li><li>change what a room may do by itself, or its required checks</li><li>raise a time or cost limit</li><li>give your approval to publish, deploy, delete, spend or message other people</li></ul>
  </div>;
}
function CreationChoices({value, change}: {value:Creation; change:(next:Creation)=>void}) {
  const [agents,setAgents] = useState<{id:string; name:string}[] | null>(null);
  const [projects,setProjects] = useState<string[] | null>(null);
  const [error,setError] = useState('');
  useEffect(() => {
    void api<{agents:{id:string; name:string}[]}>('/v1/room-options').then(r => setAgents(r.agents), () => setError('Could not load agents.'));
    void api<{linked:boolean}>('/v1/integrations/contitext').then(async status =>
      status.linked ? (await api<{fullName:string}[]>('/v1/integrations/contitext/projects')).map(p => p.fullName) : []
    ).then(setProjects, () => setError('Could not load Contitext projects.'));
  },[]);
  const group = (key:keyof Creation, title:string, choices:{id:string; name:string}[] | null) => {
    const selected = value[key];
    const missing = selected.filter(id => !choices?.some(c => c.id === id));
    const all = [...(choices ?? []),...missing.map(id => ({id,name:id + ' (saved)'}))];
    return <div role="group" aria-label={title}><strong>{title}</strong>
      {all.length ? <div className="assistant-rooms">{all.map(({id,name}) => <label key={id}>
        <input type="checkbox" checked={selected.includes(id)} onChange={e => change({...value,
          [key]:e.target.checked ? [...selected,id] : selected.filter(item => item !== id)})}/><span>{name}</span>
      </label>)}</div> : <small>{choices ? 'None available.' : error ? 'Unavailable.' : 'Loading…'}</small>}
    </div>;
  };
  return <>
    <small>Only selected agents and projects may be added. Leave a list empty to allow none.</small>
    {group('agentIds','Agents',agents)}
    {group('projects','Contitext projects',projects?.map(id => ({id,name:id})) ?? null)}
    <small>New rooms with a project record milestones. People with project access can read them.</small>
    {error && <p role="alert" className="error">{error}</p>}
  </>;
}
/** The rooms and permissions of an assistant. An archived room is offered only when the assistant already has it. */
export function AssistantFields({rooms, value, disabled, change}: {rooms: RoomChoice[]; value: AssistantAccess; disabled: boolean; change: (value: AssistantAccess) => void}) {
  const [had] = useState(value.rooms);
  const offered = rooms.filter(r => r.status !== 'archived' || had.includes(r.id));
  return <>
    <fieldset className="assistant-fields" disabled={disabled}><legend>Rooms it may use</legend>
      {offered.length ? <div className="assistant-rooms">{offered.map(r => <label key={r.id}><input type="checkbox" checked={value.rooms.includes(r.id)}
        onChange={e => change({...value, rooms: e.target.checked ? [...value.rooms, r.id] : value.rooms.filter(id => id !== r.id)})}/><span>{r.title}{r.status === 'archived' ? ' (archived)' : ''}</span></label>)}</div>
        : <p>You have no rooms yet. You can allow the assistant to create one below.</p>}
    </fieldset>
    <fieldset className="assistant-fields" disabled={disabled}><legend>It may also</legend>
      <label><input type="checkbox" checked={value.startPlans} onChange={e => change({...value, startPlans: e.target.checked})}/><span><strong>Start plans</strong><small>Start and resume plans and work items, and run an item again. When this is off, it prepares them and you start them.</small></span></label>
      <label><input type="checkbox" checked={value.acceptWork} onChange={e => change({...value, acceptWork: e.target.checked})}/><span><strong>Accept work</strong><small>Accept finished work, proposals and plans for you. When this is off, only you accept them.</small></span></label>
      <small>A plan that accepts work by itself, because its room accepts reviewed work or it has a lead, needs both.</small>
      <label><input type="checkbox" checked={Boolean(value.createRooms)}
        onChange={e => change({...value,createRooms:e.target.checked ? {agentIds:[],projects:[]} : null})}/>
        <span><strong>Create rooms</strong><small>Use a site or personal template and choose a repository. The assistant gets access to each room it creates. Turning this off keeps existing room access.</small></span></label>
      {value.createRooms && <CreationChoices value={value.createRooms} change={createRooms => change({...value,createRooms})}/>}
    </fieldset>
  </>;
}

/** What decides who gets the access is the site the browser returns to. The name is only the client's own claim, so it comes last. */
export function McpClient({name, redirect}: {name: string; redirect: string}) {
  return <>
    <p>Allow or decline to return to this site:</p>
    <p className="mcp-host"><strong><bdi dir="ltr">{URL.canParse(redirect) ? new URL(redirect).host : 'unknown'}</bdi></strong></p>
    <p className="small-note">Check the whole site name, above all how it ends.</p>
    <p>Full return address:</p>
    <p className="mcp-address mono" tabIndex={0} role="group" aria-label="Full return address"><bdi dir="ltr">{redirect}</bdi></p>
    <p>Client name: <strong><bdi>{name}</bdi></strong> <span className="unverified-badge">unverified</span> Any client can use any name. Synauta has not checked this one.</p>
  </>;
}

type LoginApprovalProps = {id: string; done: () => void; openAccess: () => void};
/** Each request gets a form of its own: another link opened in the same tab never takes over what was chosen or confirmed. */
export function LoginApproval(props: LoginApprovalProps) { return <LoginApprovalForm key={props.id} {...props}/>; }
function LoginApprovalForm({id, done, openAccess}: LoginApprovalProps) {
  const [request, setRequest] = useState<LoginRequest | null>(null);
  const [confirmed, setConfirmed] = useState(false), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [access, setAccess] = useState<AssistantAccess>({rooms: [], startPlans: false, acceptWork: false});
  const assistant = request?.scope === 'assistant';
  const rooms = useRooms(assistant, setError);
  const mcp=id.startsWith('mcp-');
  const path=mcp ? '/v1/mcp-consent/'+id.slice(4) : '/v1/login-requests/'+id;
  useEffect(() => { void api<LoginRequest>(path).then(setRequest, e => setError(errorText(e))); }, [path]);
  // A decided or expired request is not offered again after a reload.
  useEffect(() => { if (request && request.status !== 'waiting') rememberLogin(null); }, [request]);
  const act = async (approve: boolean) => {
    if (!request) return;
    setBusy(true); setError('');
    try {
      if (mcp) {
        const {destination}=await api<{destination:string}>(path,'POST',approve ? {approve,access} : {approve});
        rememberLogin(null);
        window.location.replace(destination);
        return;
      }
      setRequest(await api<LoginRequest>(`/v1/login-requests/${id}/${approve ? 'approve' : 'reject'}`, 'POST', approve ? {code: request.code, ...assistant ? access : {}} : {})); }
    catch (e) {
      // It may have expired or been answered elsewhere since the page opened: show that instead.
      const now = await api<LoginRequest>(path).catch(() => null);
      if (now && now.status !== 'waiting') setRequest(now); else setError(errorText(e));
    } finally { setBusy(false); }
  };
  if (!request) return <div className="settings-form">{error ? <p className="error" role="alert">This sign-in request was not found or has expired. {mcp ? 'Reconnect from your MCP client.' : 'Run synauta login again.'}</p> : <p role="status">Loading…</p>}</div>;
  const missing = assistant && !access.rooms.length && !access.createRooms ? 'Choose a room or turn on Create rooms.' : !confirmed ? mcp ? 'Check the site it returns to and confirm it.' : 'Compare the code and confirm it.' : '';
  return <div className="settings-form">
    {request.status === 'waiting' ? <>
      {assistant ? <>
        <p>An assistant asks to use Synauta for you, with less access than you have.</p>
        {mcp ? <div className="mcp-destination">
          <McpClient name={request.name} redirect={request.redirect ?? ''}/>
          <p>This connection renews automatically. It expires after 30 days without renewal.</p>
        </div> : <p>Assistant: <strong>{request.name}</strong><br/>Computer: <strong>{request.computer ?? 'not given'}</strong></p>}
        <AssistantLimits/>
        {rooms ? <AssistantFields rooms={rooms} value={access} disabled={busy} change={setAccess}/> : <p role="status">Loading your rooms…</p>}
      </> : <>
        <p>A command line asks to sign in to your Synauta as you:</p>
        <p>Computer: <strong>{request.name}</strong></p>
      </>}
      {mcp ? <label className="pairing-confirm"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/>I started this sign-in and recognize the site it returns to.</label> : <>
      <p>Compare this code with the one in that terminal:</p><p className="pairing-fingerprint mono">{request.code}</p>
      <label className="pairing-confirm"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/>{assistant ? 'I expected this request, and the code matches the one the assistant or its terminal shows.' : 'I ran synauta login myself, and the code matches the terminal.'}</label></>}
      <p className="small-note">{assistant ? 'You can change this or revoke it at any time under Account → Access.' : 'The command line will be able to read and manage your rooms, work items and agents until you revoke it under Account → Access.'} Never allow a link someone else sent you.</p>
      {assistant && missing && <p className="small-note" id="login-missing" role="status">{missing}</p>}
      <div className="modal-actions"><button className="primary" disabled={busy || Boolean(missing)} aria-describedby={assistant && missing ? 'login-missing' : undefined} onClick={() => void act(true)}>Allow</button><button disabled={busy} onClick={() => void act(false)}>Decline</button></div>
    </> : request.status === 'approved' || request.status === 'delivered' ? <>
      <p role="status"><strong>{assistant ? `${request.name} now has the access you chose.` : 'Signed in.'}</strong> The terminal finishes on its own; you can close this.</p>
      <div className="modal-actions"><button className="primary" onClick={done}>Done</button>{assistant && <button onClick={openAccess}>Open Access</button>}</div>
    </> : <p role="status">This sign-in request is {request.status}. Run synauta login{assistant ? ' --assistant' : ''} again.</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}

function AssistantRow({token, rooms, busy, act, revoke}: {token: AccessToken; rooms: RoomChoice[]; busy: boolean; act: (fn: () => Promise<void>) => Promise<boolean>; revoke: () => void}) {
  const saved = {createRooms:token.createRooms ?? null, rooms: token.rooms ?? [], startPlans: token.startPlans ?? false, acceptWork: token.acceptWork ?? false};
  const [draft, setDraft] = useState<AssistantAccess | null>(null);
  const titles = rooms.filter(r => saved.rooms.includes(r.id)).map(r => r.title);
  const changeButton = `change-${token.id}`;
  // The form goes away with its buttons: the keyboard continues at the button that opened it.
  const close = () => { setDraft(null); document.getElementById(changeButton)?.focus(); };
  return <li className="assistant-row">
    <div><strong>{token.name}</strong>
      <small>{token.computer ? `On ${token.computer} · ` : ''}last used {date(token.lastUsedAt)} · added {date(token.createdAt)}</small>
      <span>Rooms: {titles.length ? titles.join(', ') : 'none'}</span>
      <span>Create rooms: {saved.createRooms ? 'on' : 'off'} · Start plans: {saved.startPlans ? 'on' : 'off'} · Accept work: {saved.acceptWork ? 'on' : 'off'}</span></div>
    <div className="assistant-actions"><button id={changeButton} aria-expanded={Boolean(draft)} aria-label={`Change ${token.name}`} onClick={() => setDraft(draft ? null : saved)}>Change</button>
      <button className="danger-outline" disabled={busy} aria-label={`Revoke ${token.name}`} onClick={revoke}>Revoke</button></div>
    {draft && <form aria-label={`Access of ${token.name}`} onSubmit={e => { e.preventDefault(); void act(async () => { await api(`/v1/access-tokens/${token.id}`, 'PATCH', draft); }).then(ok => { if (ok) close(); }); }}>
      <AssistantFields rooms={rooms} value={draft} disabled={busy} change={setDraft}/>
      {!draft.rooms.length && !draft.createRooms && <p className="small-note" role="status">Without rooms or Create rooms, this assistant cannot access any room.</p>}
      <div className="modal-actions"><button className="primary" disabled={busy}>Save</button><button type="button" disabled={busy} onClick={close}>Cancel</button></div>
    </form>}
  </li>;
}

export function AccessSettings() {
  const [tokens, setTokens] = useState<AccessToken[] | null>(null);
  const [name, setName] = useState(''), [days, setDays] = useState(''), [secret, setSecret] = useState('');
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [command, setCommand] = useState('synauta');
  const rooms = useRooms(true, setError);
  const load = useCallback(async () => setTokens(await api<AccessToken[]>('/v1/access-tokens')), []);
  useEffect(() => { void load().catch(e => setError(errorText(e))); }, [load]);
  useEffect(() => { void api<{command: string}>('/v1/connector').then(value => setCommand(value.command), () => {}); }, []);
  const act = async (fn: () => Promise<void>) => { setBusy(true); setError(''); try { await fn(); await load(); return true; } catch (e) { setError(errorText(e)); return false; } finally { setBusy(false); } };
  const revoke = (t: AccessToken) => { if (window.confirm(`Revoke ${t.name}? It stops working on its next request.`)) void act(async () => { await api(`/v1/access-tokens/${t.id}`, 'DELETE'); }); };
  const assistants = tokens?.filter(t => t.scope === 'assistant') ?? [], others = tokens?.filter(t => t.scope !== 'assistant') ?? [];
  const add = <><p>Run this on the computer of your assistant, or ask the assistant to run it. Add <code>--name</code> and a name to tell several apart.</p><CopyCommand command={loginCommand(command, window.location.origin)} label="Copy command"/></>;
  return <div className="settings-form">
    <section className="access-section" aria-label="Assistants"><h3>Assistants</h3>
      <p>Programs that use Synauta for you, in rooms you choose or allow them to create. A change applies from their next request.</p>
      {tokens === null || rooms === null ? !error && <p className="muted" role="status">Loading…</p> : assistants.length === 0 ? <><p className="muted">No assistant has access.</p>{add}</> : <>
        <ul className="access-list">{assistants.map(t => <AssistantRow key={t.id} token={t} rooms={rooms} busy={busy} act={act} revoke={() => revoke(t)}/>)}</ul>
        <details><summary>Add an assistant</summary>{add}</details></>}
    </section>
    <section className="access-section" aria-label="Your sign-ins and tokens"><h3>Your sign-ins and tokens</h3>
    <p>Command lines signed in with <code>synauta login</code>, and tokens you issued for scripts. They can do what you can. Revoking one stops it on its next request. Computers that connect agents are listed under Agents &amp; connections.</p>
    {tokens === null ? !error && <p className="muted">Loading…</p> : others.length === 0 ? <p className="muted">Nothing is signed in.</p> :
      <ul className="access-list">{others.map(t => <li key={t.id}><div><strong>{t.name}</strong><small>Created {date(t.createdAt)} · last used {date(t.lastUsedAt)}{t.expiresAt ? ` · expires ${date(t.expiresAt)}` : ''}</small></div>
        <button className="danger-outline" disabled={busy} onClick={() => revoke(t)}>Revoke</button></li>)}</ul>}
    <details><summary>Issue a token for a script</summary>
      <form className="access-issue" onSubmit={e => { e.preventDefault(); void act(async () => { const created = await api<{secret: string}>('/v1/access-tokens', 'POST', {name, expiresInDays: days ? Number(days) : null}); setSecret(created.secret); setName(''); setDays(''); }); }}>
        <label>Name<input value={name} onChange={e => setName(e.target.value)} maxLength={80} required placeholder="For example: nightly report"/></label>
        <label>Expires after (days, optional)<input type="number" min={1} max={3650} value={days} onChange={e => setDays(e.target.value)}/></label>
        <button disabled={busy || !name.trim()}>Issue token</button>
      </form>
      {secret && <div className="notice"><p>Copy this token now; it is not shown again. Use it as <code>Authorization: Bearer …</code>.</p><code className="mono access-secret">{secret}</code><button className="text-button" onClick={() => setSecret('')}>I copied it</button></div>}
    </details>
    </section>
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}
