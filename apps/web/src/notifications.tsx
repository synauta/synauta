import { useEffect, useState } from 'react';
import type { WebPushSettings } from '@synauta/contracts';
import { api, errorText } from './api.js';
import { disablePush, enablePush, pushRegistration, supportsPush, syncPush, resumePush } from './push-client.js';

// Refresh an already-consented subscription after sign-in or a browser/background restart.
export function PushSync() {
  useEffect(() => {
    resumePush();
    if (!supportsPush()) return;
    let active = true; let syncing = false;
    const sync = () => {
      if (!active || syncing || document.visibilityState !== 'visible') return;
      syncing = true;
      void api<WebPushSettings>('/v1/push').then(settings => active ? syncPush(settings) : false).catch(() => {}).finally(() => { syncing = false; });
    };
    sync(); document.addEventListener('visibilitychange', sync); window.addEventListener('online', sync);
    return () => { active = false; document.removeEventListener('visibilitychange', sync); window.removeEventListener('online', sync); };
  }, []);
  return null;
}

export function Notifications() {
  const [settings, setSettings] = useState<WebPushSettings | null>(null);
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [permission, setPermission] = useState(supportsPush() ? Notification.permission : 'default');
  const [busy, setBusy] = useState(true); const [error, setError] = useState('');
  async function load() {
    setBusy(true); setError('');
    try {
      const value = await api<WebPushSettings>('/v1/push'); setSettings(value);
      if (supportsPush()) { setRegistration(await pushRegistration()); setEnabled(await syncPush(value)); setPermission(Notification.permission); }
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  useEffect(() => { void load(); }, []);
  async function toggle() {
    if (!settings || !registration) return;
    setError(''); setBusy(true);
    try {
      if (enabled) { await disablePush(); setEnabled(false); }
      else setEnabled(await enablePush(settings, registration));
      setPermission(Notification.permission);
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return <section className="notification-settings">
    <p>Get notified when a participant replies, a discussion reaches a limit, or a run fails or is interrupted.</p>
    <p className="muted">Notifications show status only. Conversation text and room titles stay inside Synauta. Signing out also attempts to turn off notifications on this browser.</p>
    {!supportsPush() ? <p role="status">This browser does not currently support notifications. On iPhone or iPad, install Synauta with Add to Home Screen, then open the installed app.</p> : <>
      {settings && !settings.enabled && <p role="status">Notifications have not been enabled for this workspace.</p>}
      {permission === 'denied' && <p role="status">Notifications are blocked. Allow them in your browser or device settings, then check again.</p>}
      {settings?.enabled && <><p role="status">{enabled ? 'Notifications are on for this browser.' : 'Notifications are off for this browser.'}</p><button className="primary" disabled={busy || !registration || permission === 'denied'} onClick={() => void toggle()}>{enabled ? 'Turn off notifications' : 'Turn on notifications'}</button></>}
    </>}
    {error && <p className="error" role="alert">{error}</p>}
    <p><button disabled={busy} onClick={() => void load()}>{busy ? 'Checking…' : 'Check again'}</button></p>
  </section>;
}
