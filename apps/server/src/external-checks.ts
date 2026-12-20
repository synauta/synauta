// SPDX-License-Identifier: AGPL-3.0-only
// Q2: external checks of a work item's outputs, as makers and reviewers reported them. Synauta does not
// contact the checks' systems; it keeps the latest report of each check for an output and works out
// from the item's later results whether that report still holds.
import { outputIdentity, publicText, sameRevision, type ExternalCheck, type ExternalCheckView, type OutputReference, type TurnResultInput } from '@synauta/contracts';
import type { z } from '@hono/zod-openapi';

type Check = z.infer<typeof ExternalCheck>;
type CheckView = z.infer<typeof ExternalCheckView>;
type Output = z.infer<typeof OutputReference>;
/** A done maker or reviewer turn with its result, in the order the turns were created. */
export type ReportedTurn = {turnId: string; stage: string; participantId: string; round: number; result: TurnResultInput};

/** Statuses in the order the room lists them: what needs attention first. */
const ORDER = ['failing', 'unavailable', 'pending', 'cancelled', 'passing'] as const;
const short = (rev: string) => rev.slice(0, 7);

/** A result's external checks, with what an agent wrote cleaned for the room: no credentials or local paths. */
export function publicChecks(checks: Check[]): Check[] {
  return checks.map(c => {
    const name = publicText(c.name, 200) || 'Unnamed check', system = c.system ? publicText(c.system, 100) : '', summary = c.summary ? publicText(c.summary, 500) : '';
    const {system: _system, summary: _summary, ...rest} = c; void _system; void _summary;
    return {...rest, name, ...system ? {system} : {}, ...summary ? {summary} : {}};
  });
}

/**
 * The latest report of each check for each output across an item's results, failing and pending first.
 * A report is stale when the maker handed in its output again after it and nobody reported the check since,
 * or when it ran on another commit than the output's latest known commit.
 */
export function externalCheckViews(turns: ReportedTurn[]): CheckView[] {
  const latest = new Map<string, {check: Check; output: Output; identity: string; turn: ReportedTurn; at: number}>();
  const handedIn = new Map<string, {at: number; round: number}>();
  const revisions = new Map<string, string>();
  const order = new Map<string, number>();
  turns.forEach((turn, at) => {
    const r = turn.result;
    if (r.type !== 'ready_for_review' && r.type !== 'verdict') return;
    const maker = turn.stage !== 'review';
    r.outputs.forEach((o, i) => {
      const identity = outputIdentity(o);
      if (!order.has(identity)) order.set(identity, order.size);
      if (maker) handedIn.set(identity, {at, round: turn.round});
      // The output's latest commit: its own when it names one, else what the newest check on it ran on.
      const ran = (r.externalChecks ?? []).filter(c => c.output === i + 1 && c.revision).sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt))[0];
      if (o.kind === 'commit') revisions.set(identity, o.commit);
      else if (ran?.revision) revisions.set(identity, ran.revision);
    });
    for (const check of r.externalChecks ?? []) {
      const output = r.outputs[check.output - 1];
      if (!output) continue;
      const identity = outputIdentity(output);
      latest.set(`${identity}\u0000${check.name.toLowerCase()}`, {check, output, identity, turn, at});
    }
  });
  const views = [...latest.values()].map(({check, output, identity, turn, at}) => {
    const revision = revisions.get(identity), again = handedIn.get(identity);
    const staleReason = check.revision && revision && !sameRevision(check.revision, revision) ? `It ran on ${short(check.revision)}; the output's latest commit is ${short(revision)}.`
      : again && again.at > at ? `The maker handed in this output again in round ${again.round}; nobody has reported this check since.` : null;
    return {view: {output, name: check.name, system: check.system ?? null, status: check.status, url: check.url ?? null, revision: check.revision ?? null,
      observedAt: check.observedAt, summary: check.summary ?? null, reportedBy: turn.stage === 'review' ? 'reviewer' as const : 'maker' as const,
      participantId: turn.participantId, round: turn.round, turnId: turn.turnId, current: !staleReason, staleReason}, identity};
  });
  return views.sort((a, b) => (order.get(a.identity)! - order.get(b.identity)!) || Number(b.view.current) - Number(a.view.current)
    || ORDER.indexOf(a.view.status) - ORDER.indexOf(b.view.status) || a.view.name.localeCompare(b.view.name)).map(v => v.view).slice(0, 80);
}

function describe(o: Output): string {
  switch (o.kind) {
    case 'commit': return `${o.repository} @ ${short(o.commit)}`;
    case 'branch': return `${o.repository} branch ${o.branch}`;
    case 'pull_request': case 'link': return o.label ? `${o.label} (${o.url})` : o.url;
    case 'file': return o.label ?? o.path;
    case 'attachment': return `attachment ${o.attachmentId}`;
  }
}
/** A result's external checks as plain lines for the next agent's instructions: per output, what needs attention first. */
export function checkLines(outputs: Output[], checks: Check[] | undefined): string {
  if (!checks?.length) return '';
  return outputs.map((o, i) => {
    const list = checks.filter(c => c.output === i + 1).sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
    if (!list.length) return '';
    const counts = ORDER.map(s => [s, list.filter(c => c.status === s).length] as const).filter(([, n]) => n).map(([s, n]) => `${n} ${s}`).join(', ');
    const notable = list.filter(c => c.status !== 'passing').map(c => `  - ${c.status}: ${c.name}${c.revision ? ` @ ${short(c.revision)}` : ''}${c.summary ? ` (${c.summary})` : ''}${c.url ? ` ${c.url}` : ''}`);
    return [`- ${describe(o)}: ${counts}`, ...notable].join('\n');
  }).filter(Boolean).join('\n');
}
