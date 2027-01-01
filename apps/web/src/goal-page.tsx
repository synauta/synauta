// SPDX-License-Identifier: AGPL-3.0-only
import {useEffect, useState} from 'react';
import {AUTHORIZATION_ROWS, authorizationValue, PROJECT_CODE_WARNING, ProjectCommand, type Room, type WorkPlan} from '@synauta/contracts';
import {api, errorText} from './api.js';
import {navigate} from './work-navigation.js';
import {Code} from './work-code.js';

const sections = [
  ['excluded', 'Left out'], ['decisions', 'Decisions for you'], ['inputs', 'What to provide'],
  ['signIns', 'Sign-ins'], ['authorizations', 'Authorizations needed'], ['personalTests', 'Tests on your phone or account'],
  ['commands', 'Expected commands'],
] as const;

export function GoalPage({plan}: {plan: WorkPlan}) {
  const page = plan.confirmed?.page ?? plan.goalPage, limits = plan.confirmed?.limits ?? plan.limits;
  if (!page) return null;
  const milestones = plan.items.filter(i => i.milestone);
  return <section className="goal-page">
    <h3>{plan.confirmed ? `Confirmed goal · v${plan.confirmed.version}` : 'Your goal'}</h3>
    <p className="pre">{plan.confirmed?.goal ?? plan.goal}</p>
    {Boolean(plan.decisions?.length) && <><strong>Earlier goals and answers</strong><ul>{plan.decisions!.map((d, i) => <li key={i}>{d}</li>)}</ul></>}
    <h4>What you can use</h4>
    {page.outcomes.map((outcome, i) => <div key={i}><strong>{outcome.use}</strong>
      <ul>{outcome.deliveredBy.map((ref, j) => {
        const item = plan.items.find(p => p.key === ref.item && p.origin === 'planner');
        return <li key={j}><Code code={item?.code ?? ref.item}/>{item?.spec.title} · Criterion {ref.criterion} · {item?.spec.acceptance[ref.criterion - 1]}</li>;
      })}</ul></div>)}
    {milestones.length > 0 && <><h4>What you can try along the way</h4>
      <ul>{milestones.map(i => <li key={i.id}><Code code={i.code}/>{i.milestone} · {i.waitForMe ? 'Wait for me' : 'Work continues'}</li>)}</ul></>}
    <dl>{sections.map(([field, label]) => <div key={field}><dt><strong>{label}</strong></dt>
      <dd>{field === 'commands' && page.commands.length ? <ExpectedCommands roomId={plan.roomId} commands={page.commands}/>
        : page[field].length ? page[field].map((entry, i) => <div key={i}>{entry}</div>) : 'None'}</dd></div>)}</dl>
    <p><strong>Expected time and cost</strong><br/>{page.time} · {page.cost}</p>
    <p><strong>Total budget</strong><br/>{Number((limits.seconds / 3600).toFixed(2))} execution hours · {limits.costUsd == null ? 'No metered cost limit' : `USD ${limits.costUsd} for metered agents`}</p>
    {!plan.confirmed && <p className="muted">Confirming starts work. It does not grant the authorizations above and allows none of the commands.</p>}
  </section>;
}

/** The plan's expected commands. Each is allowed only by its own choice; confirming the goal allows none of them. */
function ExpectedCommands({roomId, commands}: {roomId: string; commands: readonly string[]}) {
  const [room, setRoom] = useState<Room | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => { void api<Room>(`/v1/rooms/${roomId}`).then(setRoom, e => setError(errorText(e))); }, [roomId]);
  const allow = (target: string) => { setBusy(true); setError('');
    void api<Room>(`/v1/rooms/${roomId}/authorization-exceptions`, 'POST', {row: 'own_work', binding: room!.repositoryBindingId, target})
      .then(setRoom, e => setError(errorText(e))).finally(() => setBusy(false)); };
  return <>
    <ExpectedCommandList room={room} commands={commands} busy={busy} allow={allow}/>
    {error && <p role="alert" className="error">{error}</p>}
  </>;
}
export function ExpectedCommandList({room, commands, busy, allow}: {room: Room | null; commands: readonly string[]; busy: boolean; allow: (command: string) => void}) {
  return <>
    <ul className="expected-commands">{commands.map((command, i) => {
      const exact = ProjectCommand.safeParse(command).success;
      const allowed = room?.exceptions.some(e => e.row === 'own_work' && !e.itemId && e.bindingId === room.repositoryBindingId && e.target === `Repository command · ${command}`);
      return <li key={i}><code>{command}</code>{' '}
        {!room ? null : !exact ? <small className="muted">Synauta cannot allow this command by rule, so it asks each time.</small>
          : !room.repositoryBindingId ? <small className="muted">Asks each time: this room has no repository.</small>
          : authorizationValue(room.authorization, 'own_work') !== 'automatic' ? <small className="muted">Asks each time: “{AUTHORIZATION_ROWS.own_work.label}” is set to ask you.</small>
          : allowed ? <small>Allowed in this room. You can withdraw it in Room settings.</small>
          : <button type="button" disabled={busy} aria-label={`Allow ${command} in this room`} onClick={() => allow(command)}>Allow in this room</button>}</li>;
    })}</ul>
    <p className="small-note">{PROJECT_CODE_WARNING} Each command is allowed only when you choose it here or on its permission card.</p>
  </>;
}

export function PlanQuestions({plan}: {plan: WorkPlan}) {
  if (!plan.asked) return null;
  return <details className="work-brief" open><summary>When the room asked you and why</summary>
    {plan.asked.length ? <ol>{plan.asked.map(({at, reason}, i) => <li key={i}><time dateTime={at}>{new Date(at).toLocaleString()}</time> · {reason}</li>)}</ol> : <p>No questions recorded.</p>}
  </details>;
}

export function NextGoal({plan}: {plan: WorkPlan}) {
  const [goal, setGoal] = useState(''), [exploring, setExploring] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  return <form className="settings-form work-form" onSubmit={e => {
    e.preventDefault(); setBusy(true);
    void api<WorkPlan>(`/v1/rooms/${plan.roomId}/plans`, 'POST', {goal, title: goal.trim().slice(0, 200), previousPlanId: plan.id,
      exploring, planner: {participantId: plan.plannerId, reviewerId: plan.reviewerId}})
      .then(p => navigate(`#room=${p.roomId}&plan=${p.id}`), e => setError(errorText(e))).finally(() => setBusy(false));
  }}>
    <label>Your choice or what to compare next<textarea rows={3} required maxLength={20000} value={goal} onChange={e => setGoal(e.target.value)}/></label>
    <label className="check"><input type="checkbox" checked={exploring} onChange={e => setExploring(e.target.checked)}/> Compare more options</label>
    <p>Earlier goals and answers carry over. The same maker and reviewer will prepare the next goal page for you.</p>
    {error && <p role="alert">{error}</p>}
    <button disabled={busy || !goal.trim()}>{exploring ? 'Plan another comparison' : 'Use this choice as the next goal'}</button>
  </form>;
}
