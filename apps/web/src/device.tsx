// SPDX-License-Identifier: AGPL-3.0-only
// Approving a computer that ran `synauta connect`, first time or to reconnect. The link survives signing in.
import { useEffect, useState } from 'react';
import type { DeviceRequest, Model } from '@synauta/contracts';
import { timeLeftText, useCountdown } from './sign-in.js';
import { api, errorText } from './api.js';
import { replyProblem } from './agent-directory-state.js';

const storageKey = 'synauta.pending-device';
export function rememberDevice(id: string | null) {
  try { if (id) sessionStorage.setItem(storageKey, id); else sessionStorage.removeItem(storageKey); } catch { /* Browser storage is optional. */ }
}
export function pendingDevice() {
  const match = /^#device=([a-f0-9-]{36})$/.exec(window.location.hash);
  if (match?.[1]) { rememberDevice(match[1]); return match[1]; }
  try { const id = sessionStorage.getItem(storageKey); return id && /^[a-f0-9-]{36}$/.test(id) ? id : null; } catch { return null; }
}
const KIND = {codex: 'Codex', claude: 'Claude Code', hermes: 'Hermes', grok: 'Grok Build', custom: 'Custom ACP'} as const;
/** What approving does, shown before the owner approves. */
export function consequence(request: DeviceRequest, reconnects: string | null) {
  if (request.connectionId) return `Adds these agents to ${request.deviceName}. Nothing else on that connection changes.`;
  const target = request.reconnectable.find(item => item.id === reconnects);
  if (target) return `Reconnects ${target.name}: this computer takes its place and its old credential stays revoked. The agents listed above keep their places in your rooms; any other agent of ${target.name} stops working in rooms.`;
  return 'Connects a new computer. These agents can then receive room work you assign to them.';
}
/** A waiting request: the computer, its agents, the fingerprint, the choice of new computer or reconnect, and what approving does. */
export function DeviceDecision({request, busy, approve, reject, renew}: {request: DeviceRequest; busy: boolean; approve: (reconnects: string | null) => void; reject: () => void; renew?: () => void}) {
  const [confirmed, setConfirmed] = useState(false);
  const [reconnects, setReconnects] = useState<string | null>(request.reconnects?.id ?? null);
  const now = useCountdown(request.approvalExpiresAt);
  const left = request.approvalExpiresAt ? timeLeftText(request.approvalExpiresAt, now) : null;
  if (request.status === 'expired' || (request.approvalExpiresAt && !left)) return <>
    <p role="status">Approval for {request.deviceName} expired. Nothing was connected.</p>
    <button type="button" className="primary owner-action" disabled={busy} onClick={renew}>Renew approval</button>
  </>;
  return <>
    {left && <p role="timer" aria-label="Approval time remaining">Expires in {left}</p>}
    {request.connectionId ? <p>Your connected computer <strong>{request.deviceName}</strong> asks to add these agents:</p> : <><p>A computer asks to connect these agents to your Synauta:</p><p>Computer: <strong>{request.deviceName}</strong></p></>}
    <ul>{request.agents.map(agent => <li key={agent.localId}>{agent.name} · {KIND[agent.kind]}</li>)}</ul>
    {!request.connectionId && request.reconnectable.length > 0 && <fieldset className="device-choice">
      <legend>Is this a new computer, or one you disconnected?</legend>
      <label className="pairing-confirm"><input type="radio" name="device-reconnects" checked={reconnects === null} onChange={() => setReconnects(null)}/>A new computer</label>
      {request.reconnectable.map(item => <label key={item.id} className="pairing-confirm"><input type="radio" name="device-reconnects" checked={reconnects === item.id} onChange={() => setReconnects(item.id)}/>Reconnects {item.name}{request.reconnects?.id === item.id && ' (this computer says it was connected as this one)'}</label>)}
    </fieldset>}
    <p className="device-consequence"><strong>{consequence(request, reconnects)}</strong></p>
    <p>Compare this fingerprint with the one in that computer's terminal:</p><p className="pairing-fingerprint mono">{request.fingerprint}</p>
    <label className="pairing-confirm"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/>I ran the connect command on this computer, and the fingerprint matches its terminal.</label>
    <p className="small-note">Approve only a computer you are setting up right now. Never approve a link someone else sent you: it would let their computer receive room work assigned to these agents.</p>
    <div className="modal-actions">
      <button className="primary" disabled={busy || !confirmed} onClick={() => approve(reconnects)}>{reconnects ? 'Approve and reconnect' : 'Approve this computer'}</button>
      <button disabled={busy} onClick={reject}>Deny</button>
    </div>
  </>;
}
/** The approved agents: starting, connected, or unable to reply and why. */
export function ConnectedAgents({request, models}: {request: DeviceRequest; models: Model[]}) {
  const agents = request.agents.map(agent => ({...agent, model: models.find(m => m.name === agent.name)}));
  const failed = agents.filter(agent => replyProblem(agent.model)).length;
  return <>
    <ul>{agents.map(({localId, name, model}) => { const problem = replyProblem(model); return <li key={localId}>{name}: <strong>{problem ? 'Did not reply' : model?.available ? 'Connected' : 'Starting…'}</strong>{problem && <><br/><small>{problem}</small></>}</li>; })}</ul>
    {failed ? <p className="notice" role="status">{failed === 1 ? 'One agent is' : `${failed} agents are`} connected but cannot reply yet. After fixing it, run the check command shown in that terminal, or mention the agent in a room.</p>
      : <p>Add these agents to a room and mention one to check that it replies.</p>}
  </>;
}
export function DeviceApproval({id, done}: {id: string; done: () => Promise<void>}) {
  const [request, setRequest] = useState<DeviceRequest | null>(null);
  const [models, setModels] = useState<Model[]>([]);
  const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    if (busy || error) return;
    let timer: number;
    let opening = true;
    async function load() {
      try {
        const path = `/v1/device-requests/${id}`;
        const value = opening ? await api<DeviceRequest>(path + '/open', 'POST', {}) : await api<DeviceRequest>(path);
        opening = false;
        const listed = value.status === 'approved' ? await api<Model[]>('/v1/models') : [];
        if (active) { setRequest(value); setModels(listed); timer = window.setTimeout(() => void load(), 3000); }
      } catch (e) { if (active) setError(errorText(e)); }
    }
    void load();
    return () => { active = false; clearTimeout(timer); };
  }, [id, busy, error]);
  async function action(fn: () => Promise<void>) { setBusy(true); setError(''); try { await fn(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } }
  if (error || request?.id !== id) return <div className="settings-form pairing-flow">{error ? <p className="error" role="alert">{error === 'device request not found' ? 'This connection request was not found. It may belong to another account. Run the connect command again.' : error}</p> : <p role="status">Loading…</p>}{error && <button className="owner-action" onClick={() => setError('')}>Try again</button>}</div>;
  return <div className="settings-form pairing-flow">
    {(request.status === 'waiting' || request.status === 'expired') && <DeviceDecision key={request.approvalExpiresAt} request={request} busy={busy}
      renew={() => void action(async () => setRequest(await api<DeviceRequest>(`/v1/device-requests/${id}/renew`, 'POST', {})))}
      approve={reconnects => void action(async () => setRequest(await api<DeviceRequest>(`/v1/device-requests/${id}/approve`, 'POST', {fingerprint: request.fingerprint, reconnects, approvalExpiresAt: request.approvalExpiresAt})))}
      reject={() => void action(async () => setRequest(await api<DeviceRequest>(`/v1/device-requests/${id}/reject`, 'POST', {})))}/>}
    {request.status === 'approved' && <>
      <p>{request.connectionId ? <>The agents were added to <strong>{request.deviceName}</strong>. The terminal restarts its connection to start them.</>
        : request.reconnects ? <><strong>{request.reconnects.name}</strong> is reconnected. The agents listed below keep their places in your rooms; its other agents no longer work in rooms. The terminal finishes by starting the connection in the background.</>
        : <><strong>{request.deviceName}</strong> is connected. The terminal finishes by starting the connection in the background; it keeps running after you close the terminal or restart.</>}</p>
      <ConnectedAgents request={request} models={models}/>
      <button className="primary" disabled={busy} onClick={() => void action(done)}>Open agents &amp; connections</button>
    </>}
    {request.status === 'rejected' && <p role="status">This connection request was denied. Nothing was connected.</p>}
  </div>;
}
