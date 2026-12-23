// SPDX-License-Identifier: AGPL-3.0-only
// tool-sign-in: what the owner needs to sign an agent's own tool in, on a computer or a phone. The page and code are
// the tool's own; the credential the tool receives stays on the agent's computer. Nothing here is typed into the room.
import { useEffect, useState } from 'react';
import type { WorkItem } from '@synauta/contracts';

type SignIn = NonNullable<WorkItem['signIn']>;
export const SIGN_IN_WARNING = 'Never post passwords or verification codes in the room.';

/** Time left until `at`, for the countdown: "4 min 05 s", or null once it has passed. */
export function timeLeftText(at: string, now: number): string | null {
  const ms = Date.parse(at) - now;
  if (!(ms > 0)) return null;
  const s = Math.ceil(ms / 1000), m = Math.floor(s / 60);
  return m ? `${m} min ${String(s % 60).padStart(2, '0')} s` : `${s} s`;
}

export function useCountdown(at?: string | null) {
  const [now, setNow] = useState(Date.now);
  const live = Boolean(at && Date.parse(at) > now);
  useEffect(() => {
    if (!live) return;
    const tick = () => setNow(Date.now());
    const timer = setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [live]);
  return Math.max(now, Date.now());
}

function Copy({value, label}: {value: string; label: string}) {
  const [done, setDone] = useState(false);
  return <button type="button" className="sign-in-copy" aria-label={label} onClick={() => { void navigator.clipboard?.writeText(value).then(() => setDone(true), () => setDone(false)); }}>{done ? 'Copied' : 'Copy'}</button>;
}

export function SignInPanel({signIn, now}: {signIn: SignIn; now: number}) {
  const left = signIn.expiresAt ? timeLeftText(signIn.expiresAt, now) : null;
  const expired = signIn.expired || Boolean(signIn.expiresAt && !left);
  return <section className="sign-in" aria-label={`Sign in ${signIn.tool}`}>
    <p className="sign-in-where"><strong>{signIn.tool}</strong>{signIn.computer ? <> on <strong>{signIn.computer}</strong></> : null}</p>
    {signIn.flow === 'command' ? <>
      <p>Run this on {signIn.computer ? <strong>{signIn.computer}</strong> : 'the agent\'s computer'}, in a terminal there:</p>
      {signIn.command && <div className="sign-in-value"><code>{signIn.command}</code><Copy value={signIn.command} label="Copy the command"/></div>}
    </> : <>
      {signIn.url && !expired && <a className="sign-in-open button primary" href={signIn.url} target="_blank" rel="noopener noreferrer">Open sign-in page</a>}
      {signIn.code && !expired && <div className="sign-in-value"><span className="muted">Code</span><code className="sign-in-code">{signIn.code}</code><Copy value={signIn.code} label="Copy the code"/></div>}
      {signIn.expiresAt && (expired ? <p role="status" className="sign-in-expiry expired">Sign-in expired.</p>
        : <p role="timer" aria-label="Sign-in time remaining" className="sign-in-expiry muted">Expires in {left}</p>)}
    </>}
    {!expired && signIn.instructions && <p className="sign-in-instructions">{signIn.instructions}</p>}
    <p className="sign-in-warning" role="note">{SIGN_IN_WARNING}</p>
  </section>;
}
