// SPDX-License-Identifier: AGPL-3.0-only
// v0.4: approving `synauta login` from the CLI, and Account → Access.
import { useCallback, useEffect, useState } from 'react';
import { api, errorText } from './api.js';

type LoginRequest = {id: string; name: string; code: string; status: 'waiting' | 'approved' | 'delivered' | 'rejected' | 'expired'; expiresAt: string};
type AccessToken = {id: string; name: string; scope: 'manage'; createdAt: string; lastUsedAt: string | null; expiresAt: string | null; current: boolean};
const storageKey = 'synauta.pending-login';
export function rememberLogin(id: string | null) {
  try { if (id) sessionStorage.setItem(storageKey, id); else sessionStorage.removeItem(storageKey); } catch { /* Browser storage is optional. */ }
}
/** A `#login=` link survives signing in first. */
export function pendingLogin() {
  const match = /^#login=([a-f0-9-]{36})$/.exec(window.location.hash);
  if (match?.[1]) { rememberLogin(match[1]); return match[1]; }
  try { const id = sessionStorage.getItem(storageKey); return id && /^[a-f0-9-]{36}$/.test(id) ? id : null; } catch { return null; }
}
const date = (iso: string | null) => iso ? new Date(iso).toLocaleString() : 'Never';

export function LoginApproval({id, done}: {id: string; done: () => void}) {
  const [request, setRequest] = useState<LoginRequest | null>(null);
  const [confirmed, setConfirmed] = useState(false), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => { void api<LoginRequest>(`/v1/login-requests/${id}`).then(setRequest, e => setError(errorText(e))); }, [id]);
  // A decided or expired request is not offered again after a reload.
  useEffect(() => { if (request && request.status !== 'waiting') rememberLogin(null); }, [request]);
  const act = async (approve: boolean) => {
    if (!request) return;
    setBusy(true); setError('');
    try { setRequest(await api<LoginRequest>(`/v1/login-requests/${id}/${approve ? 'approve' : 'reject'}`, 'POST', approve ? {code: request.code} : {})); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  if (!request) return <div className="settings-form">{error ? <p className="error" role="alert">This sign-in request was not found or has expired. Run synauta login again.</p> : <p role="status">Loading…</p>}</div>;
  return <div className="settings-form">
    {request.status === 'waiting' ? <>
      <p>A command line asks to sign in to your Synauta as you:</p>
      <p>Computer: <strong>{request.name}</strong></p>
      <p>Compare this code with the one in that terminal:</p><p className="pairing-fingerprint mono">{request.code}</p>
      <label className="pairing-confirm"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/>I ran synauta login myself, and the code matches the terminal.</label>
      <p className="small-note">The command line will be able to read and manage your rooms, work items and agents until you revoke it under Account → Access. Never allow a link someone else sent you.</p>
      <div className="modal-actions"><button className="primary" disabled={busy || !confirmed} onClick={() => void act(true)}>Allow</button><button disabled={busy} onClick={() => void act(false)}>Decline</button></div>
    </> : request.status === 'approved' || request.status === 'delivered' ? <>
      <p><strong>Signed in.</strong> The terminal finishes on its own; you can close this.</p>
      <button className="primary" onClick={done}>Done</button>
    </> : <p role="status">This sign-in request is {request.status}. Run synauta login again.</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}

export function AccessSettings() {
  const [tokens, setTokens] = useState<AccessToken[] | null>(null);
  const [name, setName] = useState(''), [days, setDays] = useState(''), [secret, setSecret] = useState('');
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const load = useCallback(async () => setTokens(await api<AccessToken[]>('/v1/access-tokens')), []);
  useEffect(() => { void load().catch(e => setError(errorText(e))); }, [load]);
  const act = async (fn: () => Promise<void>) => { setBusy(true); setError(''); try { await fn(); await load(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } };
  return <div className="settings-form">
    <p>Command lines signed in with <code>synauta login</code>, and tokens you issued for scripts. Revoking one stops it on its next request. Computers that connect agents are listed under Agents &amp; connections.</p>
    {tokens === null ? <p className="muted">Loading…</p> : tokens.length === 0 ? <p className="muted">Nothing is signed in.</p> :
      <ul className="access-list">{tokens.map(t => <li key={t.id}><div><strong>{t.name}</strong><small>Created {date(t.createdAt)} · last used {date(t.lastUsedAt)}{t.expiresAt ? ` · expires ${date(t.expiresAt)}` : ''}</small></div>
        <button className="danger-outline" disabled={busy} onClick={() => { if (window.confirm(`Revoke ${t.name}? It stops working on its next request.`)) void act(async () => { await api(`/v1/access-tokens/${t.id}`, 'DELETE'); }); }}>Revoke</button></li>)}</ul>}
    <details><summary>Issue a token for a script</summary>
      <form className="access-issue" onSubmit={e => { e.preventDefault(); void act(async () => { const created = await api<{secret: string}>('/v1/access-tokens', 'POST', {name, expiresInDays: days ? Number(days) : null}); setSecret(created.secret); setName(''); setDays(''); }); }}>
        <label>Name<input value={name} onChange={e => setName(e.target.value)} maxLength={80} required placeholder="For example: nightly report"/></label>
        <label>Expires after (days, optional)<input type="number" min={1} max={3650} value={days} onChange={e => setDays(e.target.value)}/></label>
        <button disabled={busy || !name.trim()}>Issue token</button>
      </form>
      {secret && <div className="notice"><p>Copy this token now; it is not shown again. Use it as <code>Authorization: Bearer …</code>.</p><code className="mono access-secret">{secret}</code><button className="text-button" onClick={() => setSecret('')}>I copied it</button></div>}
    </details>
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}
