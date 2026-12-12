// SPDX-License-Identifier: AGPL-3.0-only
// Approving a computer that ran `synauta connect`. The link survives signing in.
import { useEffect, useState } from 'react';
import type { DeviceRequest, Model } from '@synauta/contracts';
import { api, errorText } from './api.js';

const storageKey = 'synauta.pending-device';
export function rememberDevice(id: string | null) {
  try { if (id) sessionStorage.setItem(storageKey, id); else sessionStorage.removeItem(storageKey); } catch { /* Browser storage is optional. */ }
}
export function pendingDevice() {
  const match = /^#device=([a-f0-9-]{36})$/.exec(window.location.hash);
  if (match?.[1]) { rememberDevice(match[1]); return match[1]; }
  try { const id = sessionStorage.getItem(storageKey); return id && /^[a-f0-9-]{36}$/.test(id) ? id : null; } catch { return null; }
}
const KIND = {codex: 'Codex', claude: 'Claude Code', hermes: 'Hermes', custom: 'Custom ACP'} as const;
export function DeviceApproval({id, done}: {id: string; done: () => Promise<void>}) {
  const [request, setRequest] = useState<DeviceRequest | null>(null);
  const [models, setModels] = useState<Model[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const value = await api<DeviceRequest>(`/v1/device-requests/${id}`);
        const listed = value.status === 'approved' ? await api<Model[]>('/v1/models') : [];
        if (active) { setRequest(value); setModels(listed); setError(''); }
      } catch (e) { if (active) setError(errorText(e)); }
    }
    void load(); const timer = window.setInterval(() => void load(), 3000);
    return () => { active = false; clearInterval(timer); };
  }, [id]);
  async function action(fn: () => Promise<void>) { setBusy(true); setError(''); try { await fn(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } }
  if (!request) return <div className="settings-form pairing-flow">{error ? <p className="error" role="alert">{error === 'device request not found' ? 'This connection request was not found. It may belong to another account. Run the connect command again.' : error}</p> : <p role="status">Loading…</p>}</div>;
  return <div className="settings-form pairing-flow">
    {request.status === 'waiting' && <>
      {request.connectionId ? <p>Your connected computer <strong>{request.deviceName}</strong> asks to add these agents:</p> : <><p>A computer asks to connect these agents to your Synauta:</p><p>Computer: <strong>{request.deviceName}</strong></p></>}
      <ul>{request.agents.map(agent => <li key={agent.localId}>{agent.name} · {KIND[agent.kind]}</li>)}</ul>
      <p>Compare this fingerprint with the one in that computer's terminal:</p><p className="pairing-fingerprint mono">{request.fingerprint}</p>
      <label className="pairing-confirm"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/>I ran the connect command on this computer, and the fingerprint matches its terminal.</label>
      <p className="small-note">Approve only a computer you are setting up right now. Never approve a link someone else sent you: it would let their computer receive room work assigned to these agents.</p>
      <div className="modal-actions">
        <button className="primary" disabled={busy || !confirmed} onClick={() => void action(async () => setRequest(await api<DeviceRequest>(`/v1/device-requests/${id}/approve`, 'POST', {fingerprint: request.fingerprint})))}>Approve this computer</button>
        <button disabled={busy} onClick={() => void action(async () => setRequest(await api<DeviceRequest>(`/v1/device-requests/${id}/reject`, 'POST', {})))}>Reject</button>
      </div>
    </>}
    {request.status === 'approved' && <>
      <p>{request.connectionId ? <>The agents were added to <strong>{request.deviceName}</strong>. The terminal restarts its connection to start them.</> : <><strong>{request.deviceName}</strong> is connected. The terminal finishes by starting the connection in the background; it keeps running after you close the terminal or restart.</>}</p>
      <ul>{request.agents.map(agent => { const model = models.find(m => m.name === agent.name); return <li key={agent.localId}>{agent.name}: <strong>{model?.available ? 'Connected' : 'Starting…'}</strong></li>; })}</ul>
      <p>Add these agents to a room and mention one to check that it replies.</p>
      <button className="primary" disabled={busy} onClick={() => void action(done)}>Open agents &amp; connections</button>
    </>}
    {(request.status === 'rejected' || request.status === 'expired') && <p role="status">This connection request is {request.status}. Run the connect command on that computer again.</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}
