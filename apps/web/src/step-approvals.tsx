// SPDX-License-Identifier: AGPL-3.0-only
import { pollVisible } from './visible-poll.js';
import { Code } from './work-code.js';
import { DecisionFrame } from './decision-card.js';
import { CardOptions, CardPart, type CardOption } from './owner-card.js';
import { liveStep } from './permission-card.js';
import { useDecisionRevision, submitDecision } from './decision-state.js';
import { useEffect, useState, type ReactNode } from 'react';
import type { StepApproval, StepScope } from '@synauta/contracts';
import { permissionText, type PermissionText } from './permission-text.js';
import { api, ApiError, errorText } from './api.js';

/** Why the server refused an answer that came too late. The server's reason is in English, so another language uses its own words. */
export function closedText(e: ApiError, t = permissionText()) {
  const said = (e.body as {message?: unknown} | null)?.message;
  return typeof said === 'string' && said && !t.card.ownClosed ? said : t.card.closed;
}

/** One agent step waiting for the owner, in the same four parts on every page: the agent's words, what Synauta found, a refusal, the exact step. */
export function StepApprovalCard({item, done}: {item: StepApproval; done: () => void | Promise<void>}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [, refresh] = useState(0);
  useEffect(() => {
    const timer = window.setTimeout(() => refresh(v => v + 1), Math.max(0, Date.parse(item.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [item.expiresAt]);
  const t = permissionText(item.language), c = t.card, lang = t.lang === 'zh' ? 'zh-CN' : undefined;
  if (!liveStep(item)) return <p role="status" lang={lang}>{c.ended}</p>;
  const program = item.programExpiresAt, at = (iso: string) => <time dateTime={iso}>{new Date(iso).toLocaleString(lang)}</time>;
  async function choose(optionId: string, scope?: StepScope) {
    setBusy(true); setError('');
    try { await submitDecision(item.id, () => api(`/v1/step-approvals/${item.id}/decide`, 'POST', {optionId, ...scope ? {scope} : {}}), item.id); await done(); }
    catch (e) {
      // The run ended, the time ran out or the agent moved on: nothing left to answer.
      if (e instanceof ApiError && e.code === 'step_approval_closed') { window.alert(closedText(e, t)); await done(); }
      else setError(t.card.failed(errorText(e)));
    } finally { setBusy(false); }
  }
  const risks = riskOf(item, t), options = stepChoices(item, t, risks.length > 0).map(o => ({...o, choose: () => void choose(o.optionId, o.scope)}));
  return <section className="step-approval owner-card" lang={lang} aria-label={c.label(item.agentName)}>
    <DecisionFrame kind="step" id={item.id} roomId={item.roomId} step={c.step} busy={busy} words={t.frame}>
      {risks.length > 0 && <p className="step-risk" role="note"><strong>⚠ {c.risk}</strong> {risks.join(t.lang === 'zh' ? '' : ' ')}</p>}
      <p>{c.waits(item.agentName, item.itemTitle && <><Code code={item.itemCode}/>“{item.itemTitle}”</>)}</p>
      {stepParts(item, t).map(([heading, body]) => <CardPart key={heading} heading={heading}>{body}</CardPart>)}
      <p className="small-note">{program ? c.programAt(at(program)) : c.programMay}
        {(!program || Date.parse(program) > Date.parse(item.expiresAt)) && c.synautaAt(at(item.expiresAt))}
        {c.noAnswer}</p>
      <p className="decision-question"><strong>{c.question}</strong></p>
      <CardOptions options={options} busy={busy}/>
      {error && <p role="alert" className="error">{error}</p>}
    </DecisionFrame>
  </section>;
}

/** What makes a step risky, in words for the top of its card: an unrecognised step, one that cannot be undone, or one that deletes, spends, sends, publishes, releases or changes permissions. */
function riskOf(step: StepApproval, t: PermissionText) {
  const kind = step.facts?.kind ?? 'unknown', risk = t.card.risks[kind];
  return [...risk ? [risk] : [], ...step.facts?.reversible === false ? [t.card.irreversible] : []];
}
const said = (step: StepApproval, t: PermissionText) => {
  const reason = step.facts?.agentReason;
  if (!reason) return <p>{t.card.noReason(step.agentName)}</p>;
  if (reason === '[Reason withheld]') return <p>{t.card.withheld(step.agentName)}</p>;
  return <blockquote className="agent-words"><small>{t.card.ownWords(step.agentName)}</small> “{reason}”</blockquote>;
};
function why(step: StepApproval, {card: {why}, rows}: PermissionText) {
  const facts = step.facts, row = step.row;
  if (!facts || !row) return why.noRow;
  if (step.rowValue === 'ask') return why.asks(rows[row].label);
  if (row !== 'own_work') return why.notOwn(rows[row].label);
  if (facts.kind === 'command' && facts.proof) return why.notAllowed;
  return why.notPlaced;
}
/** The four parts of the card, in this order. Only the first is the agent's; the rest is Synauta's own. */
function stepParts(step: StepApproval, t: PermissionText): [string, ReactNode][] {
  const c = t.card, f = c.facts, facts = step.facts, kind = facts?.kind ?? 'unknown', shortened = step.title.length >= 300 || step.detail.length >= 4000;
  const undo = facts?.reversible == null ? f.unknown : facts.reversible ? f.yes : f.no;
  return [
    [c.parts.said, said(step, t)],
    [c.parts.found, <dl className="step-facts"><dt>{f.action}</dt><dd>{c.kinds[kind]}</dd><dt>{f.target}</dt><dd>{facts?.target ?? f.unknown}</dd>
      <dt>{f.undo}</dt><dd>{undo}</dd><dt>{f.wrong}</dt><dd>{c.wrong[kind]}</dd><dt>{f.why}</dt><dd>{why(step, t)}</dd></dl>],
    [c.parts.refuse, <p>{c.refused}</p>],
    [c.parts.exact, <details><summary>{c.show}</summary>
      <p className="step-approval-title" lang="">{step.title}</p>{step.detail && <pre className="step-approval-detail" lang="">{step.detail}</pre>}
      {!step.detail && <p className="small-note">{c.titleOnly}</p>}
      {shortened && <p className="small-note">{c.shortened}</p>}</details>],
  ];
}
/** What each answer covers, in words. The program's own always-allow is never offered: Synauta could not list or withdraw it. A risky step has no green main button. */
function stepChoices(step: StepApproval, {card: c}: PermissionText, risky: boolean) {
  const allows = step.options.filter(o => o.kind === 'allow_once'), once = allows.length === 1 ? allows[0] : undefined, command = step.facts?.target ?? '';
  const item = step.itemCode ?? c.thisItem, repository = c.repository(step.repository);
  return [
    ...once ? [{key: once.optionId, optionId: once.optionId, label: c.once, tone: risky ? 'danger' as const : 'primary' as const, leadsTo: c.onceNote}]
      // Some programs offer several one-time choices, such as Codex for the rest of its turn. Their own names stay, and nothing is promised.
      : allows.map(o => ({key: o.optionId, optionId: o.optionId, label: o.name, ...risky ? {tone: 'danger' as const} : {}, leadsTo: c.programChoice})),
    ...once && step.allow.includes('item') ? [{key: 'scope:item', optionId: once.optionId, scope: 'item' as const, label: c.item, leadsTo: c.itemNote(command, item)}] : [],
    ...once && step.allow.includes('room') ? [{key: 'scope:room', optionId: once.optionId, scope: 'room' as const, label: c.room, leadsTo: c.roomNote(command, repository)}] : [],
    ...step.options.filter(o => o.kind.startsWith('reject')).map(o => ({key: o.optionId, optionId: o.optionId, label: o.kind === 'reject_once' ? c.refuse : c.refuseAlways,
      leadsTo: o.kind === 'reject_once' ? c.refuseNote : c.refuseAlwaysNote})),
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
