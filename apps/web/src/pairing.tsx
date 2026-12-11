// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { useEffect, useState } from 'react';
import type { AgentPairing, Model } from '@synauta/contracts';
import { api, errorText } from './api.js';
import { ConnectorInstall, CopyCommand } from './connector-install.js';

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
export function AgentPairingFlow({id, roomId, replaces = null, identify, done}: {id:string|null;roomId:string|null;replaces?:{id:string;name:string}|null;identify:(id:string|null)=>void;done:(roomId:string|null)=>Promise<void>}) {
  const [connector,setConnector] = useState('synauta');
  useEffect(() => { void api<{command:string}>('/v1/connector').then(value => setConnector(value.command), () => {}); }, []);
  const [pairing,setPairing] = useState<AgentPairing|null>(null);
  const [code,setCode] = useState(''); const [confirmed,setConfirmed] = useState(false);
  const [models,setModels] = useState<Model[]>([]); const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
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
    const value=await api<{id:string;code:string;expiresAt:string}>('/v1/agent-pairings','POST',{roomId,replacesRunnerId:replaces?.id ?? null});
    setCode(value.code);setPairing(null);setConfirmed(false);identify(value.id);
  }
  async function back() {
    if(id && (!pairing || ['waiting','review'].includes(pairing.status))) await api<AgentPairing>(`/v1/agent-pairings/${id}/reject`,'POST',{});
    setCode('');setPairing(null);setConfirmed(false);identify(null);
  }
  const command=code ? `${connector} acp setup --server ${quote(window.location.origin)} --code ${code}` : '';
  const waiting=!pairing || pairing.status==='waiting';
  return <div className="settings-form pairing-flow">
    {replaces ? <p>Pair <strong>{replaces.name}</strong> again. Its agents keep their places in your rooms.</p>
      : <p>Add the agents you already use on one computer: Claude Code, Codex, Hermes or another ACP program. Their accounts, tools, permissions and billing stay with them.</p>}
    {(!id || waiting) && <><h3>1. On that computer, install the connector</h3>{connector === 'synauta' ? <ConnectorInstall/> : <p>This trial server uses the candidate connector <code>{connector}</code>. Install it as described for the trial.</p>}</>}
    {!id && !replaces && <><h3>2. Run this command in a terminal on that computer</h3><CopyCommand command={`${connector} connect ${quote(window.location.origin)}`} label="Copy connect command"/><p className="small-note">Run it from the folder you want the agents to work in. It prints a link: open it in a browser where you are signed in, and approve the computer there. No code to copy.</p></>}
    {!id && <><h3>{replaces ? '2. Get a setup command' : 'Or use a one-time setup command'}</h3><button className={replaces ? 'primary' : ''} disabled={busy} onClick={()=>void action(create)}>Create setup command</button><p className="small-note">The command works for ten minutes.</p></>}
    {id && waiting && <>
      <h3>2. Run this command in a terminal on that computer</h3>
      {code ? <><p>Pairing code: <strong className="mono">{code}</strong> · expires in 10 minutes</p><CopyCommand key={code} command={command} label="Copy setup command"/></> : <p>Use the code from the page that started this pairing. If you lost it, cancel this pairing and create a new code.</p>}
      <p>It lists the agents it finds on that computer. Press Enter to add all of them, or type the numbers you want. Choose <strong>Custom ACP program</strong> for anything not listed. Agents work in the folder you run the command from.</p>
      <p role="status">Waiting for your computer…</p>
    </>}
    {pairing?.status==='review' && <>
      <h3>3. Approve this computer and its agents</h3><p>Computer: <strong>{pairing.deviceName}</strong>{pairing.replaces && <> · reconnects <strong>{pairing.replaces.name}</strong></>}</p>
      <ul>{pairing.agents.map(agent=><li key={agent.localId}>{agent.name} · {{codex:'Codex',claude:'Claude Code',hermes:'Hermes',custom:'Custom ACP'}[agent.kind]}</li>)}</ul>
      <p>Compare this fingerprint with the one in your terminal:</p><p className="pairing-fingerprint mono">{pairing.fingerprint}</p>
      <label className="pairing-confirm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>The fingerprint and selected agents match my terminal.</label>
      <p className="small-note">Approve only a computer you operate. This grants the connection access to room work assigned to these agents. Commands and working directories stay on that computer.</p>
      <button className="primary" disabled={busy || !confirmed} onClick={()=>void action(async()=>setPairing(await api<AgentPairing>(`/v1/agent-pairings/${id}/approve`,'POST',{fingerprint:pairing.fingerprint})))}>Approve connection</button>
    </>}
    {pairing?.status==='approved' && <>
      <h3>4. Done</h3><p>The terminal finishes by starting the connection in the background; it keeps running after you close the terminal or restart. Add these agents to a room and mention one to check that it replies.</p>
      <ul>{pairing.registrations.map(agent=>{const model=models.find(m=>m.id===agent.id);return <li key={agent.id}>{model?.name ?? agent.name}: <strong>{model?.available?'Connected':'Starting…'}</strong></li>;})}</ul>
      <button className="primary" disabled={busy} onClick={()=>void action(()=>done(pairing.roomId ?? roomId))}>{(pairing.roomId ?? roomId)?'Choose an agent for this room':'Open agents & connections'}</button>
    </>}
    {pairing && ['rejected','expired','disconnected'].includes(pairing.status) && <><p role="status">This pairing is {pairing.status}. {pairing.status==='disconnected'?'The connection was revoked or its token changed.':'It cannot authorize a new connection.'}</p><button disabled={busy} onClick={()=>void action(create)}>Create a new pairing code</button></>}
    {id && pairing?.status!=='approved' && <button className="text-button" disabled={busy} onClick={()=>void action(back)}>← Back to the start{(!pairing || ['waiting','review'].includes(pairing.status)) && ' (cancels this code)'}</button>}
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}
