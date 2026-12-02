// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { useEffect, useState } from 'react';
import type { AgentPairing, Model } from '@synauta/contracts';
import { api, errorText } from './api.js';

const storageKey = 'synauta.pending-pairing';
export function rememberPairing(id: string | null) {
  try { if (id) sessionStorage.setItem(storageKey,id); else sessionStorage.removeItem(storageKey); } catch { /* Browser storage is optional. */ }
}
export function pendingPairing() {
  const match = /^#pairing=([a-f0-9-]{36})$/.exec(window.location.hash);
  if (match?.[1]) { rememberPairing(match[1]); return match[1]; }
  try { const id=sessionStorage.getItem(storageKey); return id && /^[a-f0-9-]{36}$/.test(id) ? id : null; } catch { return null; }
}
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
export function AgentPairingFlow({id, roomId, identify, done}: {id:string|null;roomId:string|null;identify:(id:string)=>void;done:(roomId:string|null)=>Promise<void>}) {
  const [pairing,setPairing] = useState<AgentPairing|null>(null);
  const [code,setCode] = useState(''); const [confirmed,setConfirmed] = useState(false);
  const [models,setModels] = useState<Model[]>([]); const [error,setError] = useState('');
  const [busy,setBusy] = useState(false); const [copied,setCopied] = useState(false);
  useEffect(() => {
    setPairing(null); setConfirmed(false);
    if (!id) return;
    let active=true;
    async function poll() {
      try {
        const value=await api<AgentPairing>(`/v1/agent-pairings/${id}`);
        const models=value.status==='approved' ? await api<Model[]>('/v1/models') : [];
        if(active) {setPairing(value);setModels(models);setError('');}
      } catch(e) {if(active)setError(errorText(e));}
    }
    void poll(); const timer=window.setInterval(()=>void poll(),2000);
    return ()=>{active=false;clearInterval(timer);};
  },[id]);
  async function action(fn:()=>Promise<void>) {setBusy(true);setError('');try{await fn();}catch(e){setError(errorText(e));}finally{setBusy(false);}}
  async function create() {
    const value=await api<{id:string;code:string;expiresAt:string}>('/v1/agent-pairings','POST',{roomId});
    setCode(value.code);setPairing(null);setConfirmed(false);setCopied(false);identify(value.id);
  }
  const command=code ? `synauta acp setup --server ${quote(window.location.origin)} --code ${code}` : '';
  const waiting=!pairing || pairing.status==='waiting';
  return <div className="settings-form pairing-flow">
    <p>Connect an agent on the computer where you already use it. Its account, models, tools, permissions and billing stay with that agent.</p>
    {!id && <><p>Create a code, then run the connection wizard on your agent computer. You can keep this page open on your phone.</p><button className="primary" disabled={busy} onClick={()=>void action(create)}>Create pairing code</button></>}
    {id && waiting && <>
      <h3>1. Run setup on your agent computer</h3>
      {code ? <><p>Pairing code: <strong className="mono">{code}</strong> · expires in 10 minutes</p><pre className="setup-command">{command}</pre><button disabled={busy} onClick={()=>void action(async()=>{await navigator.clipboard.writeText(command);setCopied(true);})}>{copied?'Copied':'Copy setup command'}</button></> : <p>Use the code from the page that started this pairing. If you lost it, cancel this pairing and create a new code.</p>}
      <p className="small-note">Requires a Synauta client with <code>acp setup</code>. Follow the <a href="https://github.com/synauta/synauta/blob/main/docs/agent-setup.md" target="_blank" rel="noreferrer">client setup guide</a>. The earlier configuration alpha does not include this command.</p>
      <p>The wizard lets you select installed agents and their working directories. An ACP adapter must already be installed. No repository is required.</p>
      <p role="status">Waiting for your computer…</p>
    </>}
    {pairing?.status==='review' && <>
      <h3>2. Approve this connection</h3><p>Computer: <strong>{pairing.deviceName}</strong></p>
      <ul>{pairing.agents.map(agent=><li key={agent.localId}>{agent.name} · {agent.kind==='custom'?'Custom ACP':agent.kind==='codex'?'Codex':'Claude'}</li>)}</ul>
      <p>Compare this fingerprint with the one in your terminal:</p><p className="pairing-fingerprint mono">{pairing.fingerprint}</p>
      <label className="pairing-confirm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>The fingerprint and selected agents match my terminal.</label>
      <p className="small-note">Approve only a computer you operate. This grants the connection access to room work assigned to these agents. Commands and working directories stay on that computer.</p>
      <button className="primary" disabled={busy || !confirmed} onClick={()=>void action(async()=>setPairing(await api<AgentPairing>(`/v1/agent-pairings/${id}/approve`,'POST',{fingerprint:pairing.fingerprint})))}>Approve connection</button>
    </>}
    {pairing?.status==='approved' && <>
      <h3>3. Finish in your terminal</h3><p>The connection is authorized. Finish the handshake in your terminal; you can also choose a short real reply check using the agent's existing account.</p>
      <ul>{pairing.registrations.map(agent=><li key={agent.id}>{agent.name}: <strong>{models.find(m=>m.id===agent.id)?.available?'Connected':'Waiting for connection'}</strong></li>)}</ul>
      <p>Keep that terminal open for permission requests. If login is needed, sign in through the agent's usual process and reconnect using the saved command.</p>
      <button className="primary" disabled={busy} onClick={()=>void action(()=>done(pairing.roomId ?? roomId))}>{(pairing.roomId ?? roomId)?'Choose an agent for this room':'Open agent library'}</button>
    </>}
    {pairing && ['rejected','expired','disconnected'].includes(pairing.status) && <><p role="status">This pairing is {pairing.status}. {pairing.status==='disconnected'?'The connection was revoked or its token changed.':'It cannot authorize a new connection.'}</p><button disabled={busy} onClick={()=>void action(create)}>Create a new pairing code</button></>}
    {id && (!pairing || ['waiting','review'].includes(pairing.status)) && <button className="text-button" disabled={busy} onClick={()=>void action(async()=>setPairing(await api<AgentPairing>(`/v1/agent-pairings/${id}/reject`,'POST',{})))}>Cancel pairing</button>}
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}
