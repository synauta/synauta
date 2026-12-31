// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { browserLabel } from './format.js';
import { BillingField } from './billing.js';
import { useEffect, useRef, useState } from 'react';
import { CopyCommand } from './connector-install.js';
import {RUNNER_UPGRADE, runnerCompatibility, UPGRADE_GUIDE} from '@synauta/contracts';
import type { Model, RunnerInfo } from '@synauta/contracts';
import { api, errorText } from './api.js';
import {CapacitySettings,HoldSummary,RepositorySettings} from './concurrency.js';
import { agentStatus, connectionAgents, replyProblem } from './agent-directory-state.js';

/** A name with an inline Rename action. */
export function RenameField({value, label, save}: {value: string; label: string; save: (name: string) => Promise<void>}) {
  const [editing, setEditing] = useState(false); const [name, setName] = useState(value);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  if (!editing) return <span className="rename-field"><strong>{value}</strong><button type="button" className="text-button" aria-label={'Rename '+value} onClick={() => {setName(value);setEditing(true);}}>Rename</button></span>;
  return <form className="rename-field" onSubmit={event => {event.preventDefault();setBusy(true);setError('');void save(name.trim()).then(() => setEditing(false), e => setError(errorText(e))).finally(() => setBusy(false));}}>
    <input aria-label={label} required maxLength={100} value={name} onChange={event => setName(event.target.value)} autoFocus/>
    <button disabled={busy || !name.trim()}>Save</button><button type="button" className="text-button" onClick={() => setEditing(false)}>Cancel</button>
    {error && <p className="error" role="alert">{error}</p>}
  </form>;
}

export function RunnerSettings({ changed, connect,openRun }: { changed: () => Promise<void>; connect: (replaces?: {id:string;name:string}) => void;openRun?:(id:string)=>void }) {
  const [command, setCommand] = useState('synauta');
  const [connections, setConnections] = useState<RunnerInfo[]>([]);
  const [agents, setAgents] = useState<Model[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [name, setName] = useState('');
  const [credential, setCredential] = useState('');
  const [connectionId, setConnectionId] = useState('');
  const [agentName, setAgentName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  const revision = useRef(0);
  const [refreshError, setRefreshError] = useState('');
  async function refresh() {
    const requestRevision = ++revision.current;
    const [rows, models] = await Promise.all([api<RunnerInfo[]>('/v1/runners'), api<Model[]>('/v1/models')]);
    if (!mounted.current || requestRevision !== revision.current) return;
    setConnections(rows); setAgents(models); setLoaded(true);
    setRefreshError('');
    setConnectionId(current => rows.some(row => row.id === current && row.status === 'active') ? current : rows.find(row => row.status === 'active')?.id ?? '');
  }
  useEffect(() => { void api<{command:string}>('/v1/connector').then(value => setCommand(value.command), () => {}); }, []);
  useEffect(() => {
    mounted.current = true;
    let polling = false;
    async function poll() {
      if (polling || document.visibilityState === 'hidden') return;
      polling = true;
      try { await refresh(); }
      catch (e) { if (mounted.current) setRefreshError(errorText(e)); }
      finally { polling = false; }
    }
    void poll();
    const timer = window.setInterval(() => void poll(), 5000);
    return () => {mounted.current = false;revision.current++;clearInterval(timer);};
  }, []);
  async function action(fn: () => Promise<void>) {
    setBusy(true); setError('');
    try { await fn(); await refresh(); await changed(); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  // 'certain': the token was rotated after the connector last reported, so it
  // still holds the old one. 'likely': it stopped as a rotation's two-minute
  // grace ran out (a connection stopped that soon after pairing looks the same).
  const staleToken = (connection: RunnerInfo): 'certain' | 'likely' | null => {
    if (connection.status !== 'active' || connection.online || !connection.lastHeartbeat) return null;
    const gap = Date.parse(connection.lastHeartbeat) - Date.parse(connection.rotatedAt);
    return gap < 0 ? 'certain' : gap >= 60000 && gap <= 130000 ? 'likely' : null;
  };
  const card = (connection: RunnerInfo) => {
    const members = connectionAgents(connection, agents);
    const compatibility=connection.versionStatus ?? runnerCompatibility(connection.software);
    return <section className="runner-card" key={connection.id} aria-label={connection.name}>
      <div className="connection-heading"><RenameField value={connection.name} label="Connection name" save={async name => {await api(`/v1/runners/${connection.id}`,'PATCH',{name});await refresh();}}/><span className={`agent-state ${connection.status==='active' && connection.online?'ready':''}`}>{connection.status === 'revoked' ? 'Disconnected' : connection.online ? connection.acceptingWork===false ? 'Finishing work before upgrade' : 'Online' : 'Offline'}</span></div>
      {members.length ? <ul className="connection-agent-list">{members.map(agent=><li key={agent.id} className={agent.enabled?'':'retired'}><RenameField value={agent.name} label="Agent name" save={async name => {await api(`/v1/models/${agent.id}`,'PATCH',{name});await refresh();await changed();}}/><span>{agent.enabled ? agentStatus(agent,connections) : 'Not used by this connection'}</span>{agent.enabled && replyProblem(agent) && <small className="agent-browser">{replyProblem(agent)}</small>}{agent.enabled && <small className="agent-browser">{browserLabel(agent.browser)}</small>}{agent.enabled && <BillingField model={agent} save={async patch => {await api(`/v1/models/${agent.id}`,'PATCH',patch);await refresh();await changed();}}/>}</li>)}</ul> : <p>No agents through this connection yet.</p>}
      <p className="small-note">Agents using the same program on this computer share that program’s account and usage limits, even with separate memory folders.</p>
      {connection.status==='active' && compatibility.status==='unsupported' && <div className="notice" role="status">{RUNNER_UPGRADE}<CopyCommand command="npm install -g synauta@0.4" label="Copy upgrade command"/></div>}
      {connection.status === 'active' && compatibility.status!=='unsupported' && !connection.online && !staleToken(connection) && <div className="notice">Offline. On that computer, run <CopyCommand command={command+' acp start'} label="Copy start command"/>No new approval is needed.</div>}
      {connection.status === 'revoked' && <div className="connection-actions">
        <button className="primary" onClick={() => connect({id:connection.id,name:connection.name})}>Reconnect</button>
        <button disabled={busy} onClick={() => { if (window.confirm('Remove '+connection.name+' from this list? Its agents stay in past conversations but can no longer be added to rooms.')) void action(async () => { await api(`/v1/runners/${connection.id}`, 'DELETE'); }); }}>Remove</button>
        <p className="small-note">Reconnect: run the connect command on that computer and approve it in your browser as reconnecting this one. Its agents keep their places in your rooms.</p>
      </div>}
      {connection.holds?.map(hold=><HoldSummary key={hold.id} hold={hold} {...openRun?{openRun}:{}}/>)}
      {connection.status === 'active' && <>
        {compatibility.status!=='unsupported' && !connection.online && (staleToken(connection)
          ? <p className="notice" role="status">{staleToken(connection) === 'certain'
            ? <>This connection's token was rotated at {new Date(connection.rotatedAt).toLocaleString()}, after its connector last reported, so the connector still has the old token and Synauta will reject it.</>
            : <>If you rotated this connection's token at {new Date(connection.rotatedAt).toLocaleString()}, the connector stopped when the old token expired two minutes later.</>} Save the new token in the connection's <code>credential</code> file on that computer (the connector picks it up without a restart), or disconnect this connection and reconnect the computer with the connect command.</p>
          : null)}
        {connection.status === 'active' && connection.approvals && <div className="small-note">Approvals: {connection.approvals === 'synauta' ? 'answered in Synauta' : 'only in a terminal on that computer; in the background they are declined'}. Replace the example path with your configuration path on that computer, then restart the connector.
          <CopyCommand command={`${command} acp approvals ${connection.approvals === 'synauta' ? 'terminal' : 'synauta'} --config …/acp.json`} label="Copy approvals command template"/></div>}
        <details className="connection-manage"><summary>Manage</summary>
      <div className={`connector-version ${compatibility.status}`}><strong>{connection.software?.host ?? 'Host unknown'}</strong> · {connection.software?.version ?? 'Version unknown'} {compatibility.status!=='unknown' && <>· {compatibility.status.replaceAll('_',' ')}</>}
        <p>{compatibility.message}</p><a className="button" href={UPGRADE_GUIDE} target="_blank" rel="noreferrer">Upgrade instructions</a>
        <p className="small-note">{connection.lastHeartbeat ? `${connection.software ? 'Last reported' : 'Last seen'}: ${new Date(connection.lastHeartbeat).toLocaleString()}` : 'No version heartbeat received.'} This is the running connector, not just the installed package.</p>
      </div>
      <CapacitySettings connection={connection} save={async policy=>{await api(`/v1/runners/${connection.id}/capacity`,'PATCH',policy);await refresh();}}/>
        <details><summary>Advanced: connection token</summary><p className="small-note">Rotation requires updating this computer's saved Synauta connection credential. It affects every agent using this connection.</p><button disabled={busy} onClick={() => { if (window.confirm('Rotate the token of '+connection.name+'? The connector on that computer keeps working for two minutes, then goes offline until you save the new token in its credential file. Rotate only if the token may have leaked.')) void action(async () => { const value = await api<{credential: string}>(`/v1/runners/${connection.id}/rotate`, 'POST', {}); setCredential(value.credential); }); }}>Rotate connection token</button></details>
        <div><button disabled={busy} onClick={() => { if (window.confirm('Disconnect '+connection.name+'? All agents using this connection will stop receiving room work, and pending replies will be cancelled.')) void action(async () => { await api(`/v1/runners/${connection.id}/revoke`, 'POST', {}); }); }}>Disconnect</button></div>
        </details>
      </>}
    </section>;
  };
  const active = connections.filter(connection=>connection.status==='active');
  const historical = connections.filter(connection=>connection.status==='revoked');
  // Agents of removed connections or older integrations.
  const retired = agents.filter(agent=>agent.adapter!=='external-agent' || !connections.some(c=>agent.executionTarget==='runner:'+c.id));
  return <div className="settings-form">
    <div className="directory-intro"><p>Agents you add here can join rooms. They are grouped by the computer they run on.</p>
    <button className="primary" onClick={() => connect()}>Add agents</button></div>
    {!loaded && !error && <p role="status">Loading…</p>}
    {loaded && !active.length && <p>No computers connected yet. Use <strong>Add agents</strong> for a computer where you already use Claude Code, Codex, Hermes, Grok Build or another ACP agent.</p>}
    {active.map(card)}
    {!!historical.length && <details className="historical-connections"><summary>Disconnected ({historical.length})</summary><p>A disconnected computer can be reconnected, keeping its agents in their rooms, or removed from this list.</p>{historical.map(card)}</details>}
    {!!retired.length && <details className="historical-connections"><summary>Retired agents ({retired.length})</summary><p>Kept for past conversations. They cannot be added to rooms.</p><ul className="connection-agent-list">{retired.map(agent=><li key={agent.id}><strong>{agent.name}</strong><span>Retired</span></li>)}</ul></details>}
    {credential && <div className="notice"><p>This token authorizes only the Synauta connection. Give it to your agent's integration; do not upload the agent's own credentials here. After rotation, the old token expires in two minutes: replace the contents of the connection's <code>credential</code> file on that computer with this token before then.</p><input type="password" aria-label="New Synauta connection token" value={credential} readOnly/><button onClick={() => void navigator.clipboard.writeText(credential)}>Copy token</button><button onClick={() => setCredential('')}>Dismiss</button></div>}
    <details><summary>Advanced: manual connection setup</summary>
    <form onSubmit={event => { event.preventDefault(); void action(async () => { const value = await api<{credential: string}>('/v1/runners', 'POST', {name}); setCredential(value.credential); setName(''); }); }}>
      <label>Connection name<input required maxLength={100} value={name} onChange={event => setName(event.target.value)} placeholder="My existing agent integration"/></label>
      <button disabled={busy}>Add connection</button>
    </form>
    <form onSubmit={event => { event.preventDefault(); void action(async () => { await api('/v1/models', 'POST', {name: agentName, executionTarget: 'runner:' + connectionId}); setAgentName(''); }); }}>
      <label>Agent display name<input required maxLength={100} value={agentName} onChange={event => setAgentName(event.target.value)}/></label>
      <label>Connection<select value={connectionId} required onChange={event => setConnectionId(event.target.value)}><option value="">Select a connection</option>{connections.filter(connection => connection.status === 'active').map(connection => <option key={connection.id} value={connection.id}>{connection.name}</option>)}</select></label>
      <p className="small-note">Registration does not start an agent. Its existing harness must connect through the documented room protocol before it can reply.</p>
      <button disabled={busy || !connectionId}>Register existing agent</button>
    </form>
    </details>
    <RepositorySettings changed={changed}/>
    {error && <p className="error" role="alert">{error}</p>}
    {refreshError && <p className="error" role="alert">{refreshError}</p>}
  </div>;
}
