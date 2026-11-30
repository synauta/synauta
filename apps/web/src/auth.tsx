import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { api, ApiError, errorText } from './api.js';

export type Session = {csrf: string; expiresAt: number};
type Methods = {passkey: boolean; github: boolean; ownerKey: boolean};
const authError = (e: unknown) => e instanceof ApiError ? errorText(e) : 'Sign-in was cancelled or could not be completed. Please try again.';
export function Login({onLogin}: {onLogin: (session: Session) => void}) {
  const [methods, setMethods] = useState<Methods | null>(null);
  const [token, setToken] = useState(''); const [busy, setBusy] = useState(false);
  const [error, setError] = useState(new URLSearchParams(window.location.search).get('login') === 'failed' ? 'GitHub sign-in failed. Use the workspace owner account and try again.' : '');
  useEffect(() => { void api<Methods>('/auth/methods').then(setMethods).catch(e => setError(errorText(e))); }, []);
  async function run(work: () => Promise<void>) { setBusy(true); setError(''); try { await work(); } catch (e) { setError(authError(e)); } finally { setBusy(false); } }
  async function submit(event: FormEvent) { event.preventDefault(); await run(async () => { onLogin(await api<Session>('/auth/login', 'POST', {token})); setToken(''); }); }
  return <div className="login-form">
    {methods?.passkey && <button className="primary" disabled={busy || !browserSupportsWebAuthn()} onClick={() => void run(async () => {
      const optionsJSON = await api<PublicKeyCredentialRequestOptionsJSON>('/auth/passkeys/authenticate/options', 'POST');
      const credential = await startAuthentication({optionsJSON});
      onLogin(await api<Session>('/auth/passkeys/authenticate/verify', 'POST', credential));
    })}>Sign in with a passkey</button>}
    {methods?.github && <button disabled={busy} onClick={() => void run(async () => { const result = await api<{url: string}>('/auth/github/start', 'POST'); window.location.assign(result.url); })}>Sign in with GitHub</button>}
    {methods?.ownerKey && <form onSubmit={event => void submit(event)} className="login-form"><label>Owner access key<input type="password" value={token} onChange={event => setToken(event.target.value)} autoComplete="current-password" required/></label><p className="small-note">Use the access key created when you set up this workspace.</p><button disabled={busy}>Open workspace</button></form>}
    {methods && !methods.ownerKey && !methods.github && <p className="small-note">Use a passkey already registered for this workspace. Initial setup requires an administrator.</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}
type Key = {id: string; name: string; createdAt: string};
export function Passkeys() {
  const [keys, setKeys] = useState<Key[]>([]); const [name, setName] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const refresh = async () => setKeys(await api<Key[]>('/auth/passkeys'));
  useEffect(() => { void refresh().catch(e => setError(errorText(e))); }, []);
  async function run(work: () => Promise<void>) { setBusy(true); setError(''); try { await work(); await refresh(); } catch (e) { setError(e instanceof ApiError && e.code === 'sign_in_again' ? 'For your security, sign out and sign in again before changing passkeys.' : authError(e)); } finally { setBusy(false); } }
  return <section className="passkey-panel"><p>Passkeys let you sign in using your device’s fingerprint, face recognition or screen lock. Add them separately for each workspace address.</p>
    <form className="login-form" onSubmit={event => { event.preventDefault(); void run(async () => {
      const optionsJSON = await api<PublicKeyCredentialCreationOptionsJSON>('/auth/passkeys/register/options', 'POST', {name});
      const credential = await startRegistration({optionsJSON});
      await api('/auth/passkeys/register/verify', 'POST', credential); setName('');
    }); }}><label>Passkey name<input value={name} onChange={event => setName(event.target.value)} maxLength={100} placeholder="My phone" required/></label><button className="primary" disabled={busy || !browserSupportsWebAuthn()}>Add passkey</button></form>
    <ul className="passkey-list">{keys.map(key => <li key={key.id}><span>{key.name}<small>{new Date(key.createdAt).toLocaleDateString()}</small></span><button disabled={busy} onClick={() => void run(async () => { await api('/auth/passkeys/remove', 'POST', {id: key.id}); })}>Remove</button></li>)}</ul>
    {error && <p role="alert" className="error">{error}</p>}
  </section>;
}
