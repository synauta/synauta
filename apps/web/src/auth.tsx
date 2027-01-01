// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api, ApiError, errorText } from './api.js';
import { rememberApprovalReturn } from './approval-navigation.js';

export type Session = {csrf: string; expiresAt: number; accountUrl?: string};
type Methods = {github: boolean; google?: boolean; ownerKey: boolean};
const authError = (e: unknown) => e instanceof ApiError ? errorText(e) : 'Sign-in was cancelled or could not be completed. Please try again.';
export function Login({onLogin,accessRequiredMessage}: {onLogin: (session: Session) => void;accessRequiredMessage?:string}) {
  useEffect(()=>{try{rememberApprovalReturn(window.sessionStorage,window.location.hash);}catch{/* Browser storage is optional. */}},[]);
  const [methods, setMethods] = useState<Methods | null>(null);
  const [token, setToken] = useState(''); const [busy, setBusy] = useState(false);
  const loginResult = new URLSearchParams(window.location.search).get('login');
  const [error, setError] = useState(loginResult === 'failed' ? 'Sign-in failed. Check your account and try again.' : loginResult === 'access_required' ? accessRequiredMessage ?? 'Your identity was verified, but access to this Synauta service has not been approved. Ask the service operator to approve your account, then sign in again.' : '');
  useEffect(() => { void api<Methods>('/auth/methods').then(setMethods).catch(e => setError(errorText(e))); }, []);
  async function run(work: () => Promise<void>) { setBusy(true); setError(''); try { await work(); } catch (e) { setError(authError(e)); } finally { setBusy(false); } }
  async function submit(event: FormEvent) { event.preventDefault(); await run(async () => { onLogin(await api<Session>('/auth/login', 'POST', {token})); setToken(''); }); }
  return <div className="login-form">
    {methods?.github && <button disabled={busy} onClick={() => void run(async () => { const result = await api<{url: string}>('/auth/github/start', 'POST'); window.location.assign(result.url); })}>Sign in with GitHub</button>}
    {methods?.google && <button disabled={busy} onClick={() => void run(async () => { const result = await api<{url: string}>('/auth/google/start', 'POST'); window.location.assign(result.url); })}>Sign in with Google</button>}
    {methods?.ownerKey && <form onSubmit={event => void submit(event)} className="login-form"><label>Owner access key<input type="password" value={token} onChange={event => setToken(event.target.value)} autoComplete="current-password" required/></label><p className="small-note">Use the access key created when you set up this workspace.</p><button disabled={busy}>Open workspace</button></form>}
    {methods && !methods.ownerKey && !methods.github && !methods.google && <p className="small-note">No sign-in method is configured. Contact the workspace operator.</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}
