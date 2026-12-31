// SPDX-License-Identifier: AGPL-3.0-only
import { pollVisible } from './visible-poll.js';
import { Code } from './work-code.js';
import { DecisionFrame } from './decision-card.js';
import { CardOptions, CardPart, type CardOption } from './owner-card.js';
import { liveStep } from './permission-card.js';
import { useDecisionRevision, submitDecision } from './decision-state.js';
import { useEffect, useState, type ReactNode } from 'react';
import { AUTHORIZATION_ROWS, PROJECT_CODE_WARNING, type StepApproval, type StepFacts, type StepScope } from '@synauta/contracts';
import { api, ApiError, errorText } from './api.js';

/** Why the server refused an answer that came too late. */
export function closedText(e: ApiError) {
  const said = (e.body as {message?: unknown} | null)?.message;
  return typeof said === 'string' && said ? said : 'This request already ended, so the agent did not use your answer.';
}

/** One agent step waiting for the owner, in the same four parts on every page: the agent's words, what Synauta found, a refusal, the exact step. */
export function StepApprovalCard({item, done}: {item: StepApproval; done: () => void | Promise<void>}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [, refresh] = useState(0);
  useEffect(() => {
    const timer = window.setTimeout(() => refresh(v => v + 1), Math.max(0, Date.parse(item.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [item.expiresAt]);
  if (!liveStep(item)) return <p role="status">This request has ended. No further answer is possible.</p>;
  const program = item.programExpiresAt;
  async function choose(optionId: string, scope?: StepScope) {
    setBusy(true); setError('');
    try { await submitDecision(item.id, () => api(`/v1/step-approvals/${item.id}/decide`, 'POST', {optionId, ...scope ? {scope} : {}}), item.id); await done(); }
    catch (e) {
      // The run ended, the time ran out or the agent moved on: nothing left to answer.
      if (e instanceof ApiError && e.code === 'step_approval_closed') { window.alert(closedText(e)); await done(); }
      else setError(errorText(e));
    } finally { setBusy(false); }
  }
  const options = stepChoices(item).map(c => ({...c, choose: () => void choose(c.optionId, c.scope)}));
  return <section className="step-approval owner-card" aria-label={`${item.agentName} asks to allow a step`}>
    <DecisionFrame kind="step" id={item.id} roomId={item.roomId} step="Choose whether to allow this step" busy={busy}>
      <p>{item.agentName} waits for you before this step{item.itemTitle && <>, for <Code code={item.itemCode}/>“{item.itemTitle}”</>}. Nothing of it is done yet.</p>
      {stepParts(item).map(([heading, body]) => <CardPart key={heading} heading={heading}>{body}</CardPart>)}
      <p className="small-note">{program
        ? <>The program stops waiting at <time dateTime={program}>{new Date(program).toLocaleString()}</time>. </>
        : 'The program may stop waiting at any time. '}
        {(!program || Date.parse(program) > Date.parse(item.expiresAt)) && <>Synauta waits until <time dateTime={item.expiresAt}>{new Date(item.expiresAt).toLocaleString()}</time> at most. </>}
        Without an answer the step is not done, and the agent can ask again.</p>
      <p className="decision-question"><strong>Allow this step?</strong></p>
      {item.facts?.kind === 'command' && <p className="small-note" role="note">{PROJECT_CODE_WARNING}</p>}
      <CardOptions options={options} busy={busy}/>
      {error && <p role="alert" className="error">{error}</p>}
    </DecisionFrame>
  </section>;
}

const KIND: Record<StepFacts['kind'], string> = {
  read: 'Read a file', edit: 'Change a file', command: 'Run a repository command', push: 'Push to a shared branch',
  release: 'Release or deploy', install: 'Install a dependency', spend: 'Spend money', send: 'Send a message or publish',
  delete: 'Delete something', permissions: 'Change permissions', unknown: 'Not recognised',
};
const said = (step: StepApproval) => {
  const reason = step.facts?.agentReason;
  if (!reason) return <p>{step.agentName} gave no reason.</p>;
  if (reason === '[Reason withheld]') return <p>{step.agentName} gave a reason, but Synauta hid it because it may hold a link or private words.</p>;
  return <blockquote className="agent-words"><small>{step.agentName}’s own words:</small> “{reason}”</blockquote>;
};
function why(step: StepApproval) {
  const facts = step.facts, row = step.row;
  if (!facts || !row) return 'No row of the room’s table fits this step, so it asks you.';
  if (step.rowValue === 'ask') return `“${AUTHORIZATION_ROWS[row].label}” is set to ask you.`;
  if (row !== 'own_work') return `“${AUTHORIZATION_ROWS[row].label}” lets Synauta act by itself, but not for an agent’s own step, so it asks you.`;
  if (facts.kind === 'command' && facts.proof) return 'The room has not allowed this command yet.';
  return 'Synauta could not confirm that it stays in the item’s own copy, so it asks you.';
}
/** The four parts of the card, in this order. Only the first is the agent's; the rest is Synauta's own. */
function stepParts(step: StepApproval): [string, ReactNode][] {
  const facts = step.facts, kind = facts?.kind ?? 'unknown', shortened = step.title.length >= 300 || step.detail.length >= 4000;
  const undo = facts?.reversible == null ? 'Not known' : facts.reversible ? 'Yes' : 'No';
  return [
    ['What the agent says', said(step)],
    ['What Synauta found', <>{kind === 'unknown' && <p role="note"><strong>Synauta does not recognise this step.</strong> It cannot say what the step does, and does not call it safe. Read the exact step before you allow it.</p>}
      <dl className="step-facts"><dt>Action</dt><dd>{KIND[kind]}</dd><dt>Target</dt><dd>{facts?.target ?? 'Not known'}</dd>
        <dt>Can it be undone?</dt><dd>{undo}</dd><dt>Why it asks</dt><dd>{why(step)}</dd></dl></>],
    ['If you refuse', <p>The step is not done. The agent is told that you refused, and goes on without it or says what it needs.</p>],
    ['The exact step', <details><summary>Show the exact command or change</summary>
      <p className="step-approval-title">{step.title}</p>{step.detail && <pre className="step-approval-detail">{step.detail}</pre>}
      {!step.detail && <p className="small-note">The program sent only this title. Synauta did not receive the command or change itself.</p>}
      {shortened && <p className="small-note">Shortened: the request was longer than Synauta keeps.</p>}</details>],
  ];
}
/** What each answer covers, in words. The program's own always-allow is never offered: Synauta could not list or withdraw it. */
function stepChoices(step: StepApproval) {
  const allows = step.options.filter(o => o.kind === 'allow_once'), once = allows.length === 1 ? allows[0] : undefined, command = step.facts?.target ?? '';
  const item = step.itemCode ?? 'this work item', repository = step.repository ? `the repository ${step.repository}` : 'this room’s repository';
  return [
    ...once ? [{key: once.optionId, optionId: once.optionId, label: 'Allow once', tone: 'primary' as const, leadsTo: 'Only this step is done. If the agent needs it again, it asks again.'}]
      // Some programs offer several one-time choices, such as Codex for the rest of its turn. Their own names stay, and nothing is promised.
      : allows.map(o => ({key: o.optionId, optionId: o.optionId, label: o.name, leadsTo: 'The program’s own choice. Synauta cannot tell how much it allows: it may cover more than this one step.'})),
    ...once && step.allow.includes('item') ? [{key: 'scope:item', optionId: once.optionId, scope: 'item' as const, label: 'Allow for this work item',
      leadsTo: `“${command}” runs without asking in ${item} until ${item} ends. Other items still ask.`}] : [],
    ...once && step.allow.includes('room') ? [{key: 'scope:room', optionId: once.optionId, scope: 'room' as const, label: 'Allow in this room',
      leadsTo: `“${command}” runs without asking in every item of this room that works in ${repository}, until you withdraw it in Room settings.`}] : [],
    ...step.options.filter(o => o.kind.startsWith('reject')).map(o => ({key: o.optionId, optionId: o.optionId, label: o.kind === 'reject_once' ? 'Refuse' : 'Refuse always',
      leadsTo: o.kind === 'reject_once' ? 'The step is not done. The agent is told that you refused it.' : 'The step is not done, and the agent’s program refuses steps like it later without asking you.'})),
  ] as (Omit<CardOption, 'choose'> & {optionId: string; scope?: StepScope})[];
}

/** Every pending agent step, across rooms, refreshed every few seconds. */
export function usePendingSteps(enabled: boolean, interval = 5000) {
  const [items, setItems] = useState<StepApproval[]>([]), [loaded, setLoaded] = useState(false);
  const revision = useDecisionRevision();
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const stop = pollVisible(() => api<StepApproval[]>('/v1/step-approvals').then(value => {
      if (alive) { setItems(value); setLoaded(true); }
    }, () => {}), interval);
    return () => { alive = false; stop(); };
  }, [enabled, interval, version, revision]);
  useEffect(() => {
    if (!items.length) return;
    const next = Math.min(...items.map(item => Date.parse(item.expiresAt)));
    const timer = window.setTimeout(() => setItems(current => current.filter(item => liveStep(item))), Math.max(0, next - Date.now()));
    return () => window.clearTimeout(timer);
  }, [items]);
  return [items.filter(item => liveStep(item)), () => setVersion(v => v + 1), loaded] as const;
}
