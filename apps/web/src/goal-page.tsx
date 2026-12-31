// SPDX-License-Identifier: AGPL-3.0-only
import {useState} from 'react';
import type {WorkPlan} from '@synauta/contracts';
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
      <dd>{page[field].length ? page[field].map((entry, i) => <div key={i}>{field === 'commands' ? <code>{entry}</code> : entry}</div>) : 'None'}</dd></div>)}</dl>
    <p><strong>Expected time and cost</strong><br/>{page.time} · {page.cost}</p>
    <p><strong>Total budget</strong><br/>{Number((limits.seconds / 3600).toFixed(2))} execution hours · {limits.costUsd == null ? 'No metered cost limit' : `USD ${limits.costUsd} for metered agents`}</p>
    {!plan.confirmed && <p className="muted">Confirming starts work. It does not grant the authorizations above.</p>}
  </section>;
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
