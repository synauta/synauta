// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react';
import { ActedBy } from './acted-by.js';
import { CopyCommand } from './connector-install.js';
import { RUNNER_UPGRADE, type WorkStatus } from '@synauta/contracts';
import { api, errorText } from './api.js';

export function ConnectorUpgrade({name, compact}: {name: string; compact?: boolean}) {
  return <><span className="notice" role="status"><strong>Connector “{name}” needs an upgrade.</strong> {RUNNER_UPGRADE}</span>{!compact && <CopyCommand command="npm install -g synauta@0.4" label="Copy upgrade command"/>}</>;
}

/** Time left as words: "1 h 20 min", "12 min", "40 s". */
export function timeLeft(ms: number) {
  if (ms <= 0) return 'Time is up';
  const minutes = Math.floor(ms / 60000);
  if (minutes >= 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min left`;
  return minutes >= 1 ? `${minutes} min left` : `${Math.ceil(ms / 1000)} s left`;
}
const STEP_STATUS: Record<string, string> = {pending: 'Waiting', in_progress: 'Running', completed: 'Done', failed: 'Failed'};

/**
 * A running work turn as the owner sees it (P3, P6): time left with Extend, the agent's steps and tool use
 * (never its reasoning), and guidance the owner can add without stopping it.
 */
function RunningTurn({status, changed}: {status: WorkStatus; changed?: () => unknown}) {
  const turn = status.turn!, [now, setNow] = useState(Date.now()), [text, setText] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);
  const act = async (path: string, body: unknown) => {
    setBusy(true); setError('');
    try { await api(`/v1/work/${status.workItemId}/${path}`, 'POST', body); await changed?.(); return true; }
    catch (e) { setError(errorText(e)); return false; } finally { setBusy(false); }
  };
  const resume = turn.pausedUntil ? Date.parse(turn.pausedUntil) : now;
  const left = Date.parse(turn.deadlineAt) - Math.max(now, resume);
  return <div className="running-turn">
    <div className="turn-time"><strong>{timeLeft(left)}</strong><small>{resume > now ? 'Paused for approval' : <>until <time dateTime={turn.deadlineAt}>{new Date(turn.deadlineAt).toLocaleTimeString()}</time></>}</small>
      {turn.controls && <span><button className="small-button" disabled={busy} onClick={() => void act('extend-turn', {minutes: 30})}>Extend turn 30 min</button><button className="small-button" disabled={busy} onClick={() => void act('extend-turn', {minutes: 60})}>Extend turn 1 h</button></span>}</div>
    {!turn.controls && <small className="muted">This agent's connector cannot take more time, guidance or show its steps. Update the connector to use them.</small>}
    {turn.controls && <form className="turn-guidance" onSubmit={event => { event.preventDefault(); if (text.trim()) void act('guidance', {text: text.trim()}).then(ok => { if (ok) setText(''); }); }}>
      <label>Add guidance<textarea value={text} maxLength={4000} rows={2} placeholder="The agent receives it while it works, without stopping." onChange={event => setText(event.target.value)}/></label>
      {!text.trim() && <small>Write guidance first.</small>}
      <button className="small-button" disabled={busy || !text.trim()}>Send guidance</button>
    </form>}
    {status.guidance.length > 0 && <ul className="guidance-list">{status.guidance.map(g => <li key={g.id}><span className={`guidance-state ${g.state}`}>{g.state === 'pending' ? 'Waiting for the agent' : g.state === 'delivered' ? 'Received' : 'Not delivered'}</span> {g.text}{g.actor && <small className="muted"> · <ActedBy actor={g.actor}/></small>}</li>)}</ul>}
    {error && <p className="error">{error}</p>}
  </div>;
}

/** The agent's steps and plan during a turn: kind, title and status only. */
export function TurnSteps({activity, open = false}: {activity: WorkStatus['activity']; open?: boolean}) {
  if (!activity || (!activity.steps.length && !activity.plan.length && !activity.session)) return null;
  const current = [...activity.steps].reverse().find(step => step.status === 'in_progress') ?? activity.steps.at(-1);
  return <div className="turn-steps">
    {current && <p className="current-step"><span className={`step-status ${current.status}`}>{STEP_STATUS[current.status]}</span> {current.title || current.kind}</p>}
    {activity.session && <small className="muted">{activity.session === 'new' ? 'Started a new conversation' : activity.session === 'continued' ? 'Continued the item\'s conversation' : 'Reopened the item\'s conversation'}{activity.hiddenNotices ? ` · ${activity.hiddenNotices} internal notice${activity.hiddenNotices === 1 ? '' : 's'} kept out of the reply` : ''}</small>}
    <details open={open}><summary>Steps ({activity.steps.length}){activity.plan.length ? ` · plan ${activity.plan.filter(p => p.status === 'completed').length}/${activity.plan.length}` : ''}</summary>
      {activity.plan.length > 0 && <ul className="turn-plan">{activity.plan.map((entry, index) => <li key={index} className={entry.status}>{entry.status === 'completed' ? '✓' : entry.status === 'in_progress' ? '›' : '·'} {entry.content}</li>)}</ul>}
      <ol className="step-list">{activity.steps.map(step => <li key={step.id}><span className={`step-status ${step.status}`}>{STEP_STATUS[step.status]}</span> <span className="step-kind">{step.kind.replace('_', ' ')}</span> {step.title}</li>)}</ol>
    </details>
  </div>;
}

export function WorkProgress({status, changed}:{status:WorkStatus|undefined; changed?: () => unknown}) {
  if(!status)return <small className="work-progress muted">No work reported yet</small>;
  if(status.upgradeConnector)return <ConnectorUpgrade name={status.upgradeConnector}/>;
  const running = <>{status.turn && status.workItemId && <RunningTurn status={status} {...changed ? {changed} : {}}/>}<TurnSteps activity={status.activity}/></>;
  if(!status.supported)return <>{running}<small className="work-progress muted">Detailed progress unavailable; update the connector</small></>;
  const report=status.report;
  if(!report)return <>{running}<small className="work-progress muted">{status.active?'Working; no progress report yet':'No progress reported for the last turn'}</small></>;
  return <>{running}<div className={`work-progress ${status.active&&!report.stale?report.state:'muted'}`}><strong>{!status.active?'Last report':report.stale?'Stale report':report.state.replaceAll('_',' ')}</strong><p>{report.summary}</p><small>Reported <time dateTime={report.receivedAt}>{new Date(report.receivedAt).toLocaleTimeString()}</time>{report.stale?' · No update in over a minute':''}</small></div></>;
}
