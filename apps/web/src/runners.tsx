// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { useEffect, useState } from 'react';
import type { RunnerInfo } from '@synauta/contracts';
import { api, errorText } from './api.js';

export function RunnerSettings({ changed, connect }: { changed: () => Promise<void>; connect: () => void }) {
  const [connections, setConnections] = useState<RunnerInfo[]>([]);
  const [name, setName] = useState('');
  const [credential, setCredential] = useState('');
  const [connectionId, setConnectionId] = useState('');
  const [agentName, setAgentName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function refresh() {
    const rows = await api<RunnerInfo[]>('/v1/runners');
    setConnections(rows);
    setConnectionId(current => rows.some(row => row.id === current && row.status === 'active') ? current : rows.find(row => row.status === 'active')?.id ?? '');
  }
  useEffect(() => { void refresh().catch(e => setError(errorText(e))); }, []);
  async function action(fn: () => Promise<void>) {
    setBusy(true); setError('');
    try { await fn(); await refresh(); await changed(); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  return <div className="settings-form">
    <p>Connect an agent you already operate through its own integration. Synauta does not launch agents or configure their models, tools or credentials. An agent can discuss without repository access.</p>
    <button className="primary" onClick={connect}>Connect an existing agent</button>
    {connections.map(connection => <div className="runner-card" key={connection.id}>
      <strong>{connection.name}</strong><span>{connection.status === 'revoked' ? 'Revoked' : connection.online ? 'Online' : 'Offline'}</span>
      {connection.status === 'active' && <div>
        <button disabled={busy} onClick={() => void action(async () => { const value = await api<{credential: string}>(`/v1/runners/${connection.id}/rotate`, 'POST', {}); setCredential(value.credential); })}>Rotate connection token</button>
        <button disabled={busy} onClick={() => { if (window.confirm('Disconnect this agent connection and cancel its pending room replies?')) void action(async () => { await api(`/v1/runners/${connection.id}/revoke`, 'POST', {}); }); }}>Disconnect</button>
      </div>}
    </div>)}
    {credential && <div className="notice"><p>This token authorizes only the Synauta connection. Give it to your agent's integration; do not upload the agent's own credentials here. After rotation, the old token expires in two minutes.</p><input type="password" aria-label="New Synauta connection token" value={credential} readOnly/><button onClick={() => void navigator.clipboard.writeText(credential)}>Copy token</button><button onClick={() => setCredential('')}>Dismiss</button></div>}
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
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}
