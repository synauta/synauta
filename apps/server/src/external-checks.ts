// SPDX-License-Identifier: AGPL-3.0-only
// Q2: external checks of a work item's outputs, as makers and reviewers reported them. Synauta does not
// contact the checks' systems; it keeps the latest report of each check for an output and works out
// from the item's later results whether that report still holds.
import { checkNameKey, outputIdentity, outputResolver, publicText, sameRevision, type ExternalCheck, type ExternalCheckView, type OutputReference, type TurnResultInput } from '@synauta/contracts';
import type { z } from '@hono/zod-openapi';

type Check = z.infer<typeof ExternalCheck>;
type CheckView = z.infer<typeof ExternalCheckView>;
type Output = z.infer<typeof OutputReference>;
/** A done maker or reviewer turn with its result, in the order the turns were created. */
export type ReportedTurn = {turnId: string; stage: string; participantId: string; round: number; result: TurnResultInput};

/** Statuses in the order the room lists them: what needs attention first. */
const ORDER = ['failing', 'unavailable', 'pending', 'cancelled', 'passing'] as const;
/** A commit id as shown: 12 characters, enough to tell commits apart that share their first 7. */
const short = (rev: string) => rev.slice(0, 12);

/** A result's external checks, with what an agent wrote cleaned for the room: no credentials or local paths. */
export function publicChecks(checks: Check[]): Check[] {
  return checks.map(c => {
    const name = publicText(c.name, 200) || 'Unnamed check', system = c.system ? publicText(c.system, 100) : '', summary = c.summary ? publicText(c.summary, 500) : '';
    const {system: _system, summary: _summary, ...rest} = c; void _system; void _summary;
    return {...rest, name, ...system ? {system} : {}, ...summary ? {summary} : {}};
  });
}

/** At most this many check reports in an item's view: current ones first, then by what needs attention. */
export const EXTERNAL_CHECK_VIEW_LIMIT = 80;
/**
 * Where an output sits in the work's history: a commit on a branch shares the branch with the commits handed in
 * before and after it, so a newer commit there makes checks of the older one stale. Other outputs stand alone.
 */
function outputSlot(o: Output): string {
  return o.kind === 'commit' && o.branch ? `branch:${o.repository.toLowerCase()}#${o.branch}` : o.kind === 'branch' ? `branch:${o.repository.toLowerCase()}#${o.branch}` : outputIdentity(o);
}
/**
 * The output a check is about, as precisely as the result says: a commit output named by an abbreviated id whose
 * check gives the longer commit it ran on is that longer commit.
 */
function ranOn(output: Output, check: Check): Output {
  return output.kind === 'commit' && check.revision && check.revision.length > output.commit.length ? {...output, commit: check.revision} : output;
}
type Report = {check: Check; output: Output; identity: string; key: string; turn: ReportedTurn; at: number; observed: number};
/** Whether report `a` is newer than `b`: the later observation, and for the same instant the later result. */
const newer = (a: Report, b: Report) => a.observed !== b.observed ? a.observed > b.observed : a.at > b.at;

/**
 * The latest report of each check for each output across an item's results: the latest observation, whichever
 * result reported it. A report is stale when:
 * - the maker handed in the output again after it without reporting the check;
 * - it ran on another commit than the output: a commit output's own, or for a pull request, link or branch the
 *   commit its newest observed check ran on;
 * - a result handed in another commit on its branch: for a commit, a later result; for a branch, a result at or
 *   after the report, when the check ran on another commit or does not say which.
 * Current reports come first, failing and pending before passing, the newest observation first; beyond the
 * limit, the rest are counted.
 */
export function externalCheckViews(turns: ReportedTurn[], shown: Output[] = []): {checks: CheckView[]; hidden: number; hiddenCurrent: number; outputKeys: string[]} {
  // Every commit the item's results name, as outputs or as the commits checks ran on, decides which abbreviations are unambiguous.
  const resolve = outputResolver(turns.flatMap(t => t.result.type === 'ready_for_review' || t.result.type === 'verdict' ? [...t.result.outputs,
    ...(t.result.externalChecks ?? []).flatMap(c => { const o = (t.result as {outputs: Output[]}).outputs[c.output - 1]; return c.revision && (o?.kind === 'commit' || o?.kind === 'branch') ? [{kind: 'commit' as const, repository: o.repository, commit: c.revision}] : []; })] : []));
  const latest = new Map<string, Report>();
  /** The maker's latest hand-in of each output, with the checks it reported for it. */
  const handedIn = new Map<string, {at: number; round: number; names: Set<string>}>();
  /** The commits of the latest result that handed in commits on each branch. */
  const slots = new Map<string, {at: number; commits: string[]}>();
  /** For outputs without a commit of their own: the newest check that names the commit it ran on. */
  const heads = new Map<string, Report>();
  const order = new Map<string, number>();
  turns.forEach((turn, at) => {
    const r = turn.result;
    if (r.type !== 'ready_for_review' && r.type !== 'verdict') return;
    const checks = r.externalChecks ?? [];
    r.outputs.forEach((o, i) => {
      const identity = resolve(o);
      if (!order.has(identity)) order.set(identity, order.size);
      if (turn.stage !== 'review') handedIn.set(identity, {at, round: turn.round, names: new Set(checks.filter(c => c.output === i + 1).map(c => checkNameKey(c.name)))});
      if (o.kind === 'commit') {
        const slot = outputSlot(o), known = slots.get(slot);
        if (known?.at === at) known.commits.push(o.commit); else slots.set(slot, {at, commits: [o.commit]});
      }
    });
    for (const check of checks) {
      const listed = r.outputs[check.output - 1];
      if (!listed) continue;
      const output = ranOn(listed, check), identity = resolve(output), key = `${identity}\u0000${checkNameKey(check.name)}`;
      const report: Report = {check, output, identity, key, turn, at, observed: Date.parse(check.observedAt)};
      const known = latest.get(key);
      if (!known || newer(report, known)) latest.set(key, report);
      const head = heads.get(identity);
      if (output.kind !== 'commit' && check.revision && (!head || newer(report, head))) heads.set(identity, report);
    }
  });
  const views = [...latest.values()].map(report => {
    const {check, output, identity, turn, at, observed} = report;
    const ran = check.revision ?? (output.kind === 'commit' ? output.commit : undefined);
    const again = handedIn.get(identity), slot = output.kind === 'commit' || output.kind === 'branch' ? slots.get(outputSlot(output)) : undefined;
    const head = output.kind === 'commit' ? undefined : heads.get(identity)?.check.revision;
    const moved = !slot ? null
      : output.kind === 'commit' ? (slot.commits.some(c => sameRevision(c, output.commit)) ? null : slot.commits[0]!)
      // A branch check: the branch moved when a result at or after it handed in commits there that the check did not run on.
      : (ran ? slot.at >= at && !slot.commits.some(c => sameRevision(c, ran)) : slot.at > at) ? slot.commits[0]! : null;
    const staleReason = moved ? `A later result handed in ${short(moved)} on this branch${ran && output.kind === 'branch' ? `; the check ran on ${short(ran)}` : ''}.`
      : ran && head && !sameRevision(ran, head) ? `It ran on ${short(ran)}; the newest check of this output ran on ${short(head)}.`
      : again && again.at > at && !again.names.has(checkNameKey(check.name)) ? `The maker handed in this output again in round ${again.round}; nobody has reported this check since.` : null;
    return {view: {output, name: check.name, system: check.system ?? null, status: check.status, url: check.url ?? null, revision: ran ?? null,
      observedAt: check.observedAt, summary: check.summary ?? null, reportedBy: turn.stage === 'review' ? 'reviewer' as const : 'maker' as const,
      participantId: turn.participantId, round: turn.round, turnId: turn.turnId, current: !staleReason, staleReason, outputKey: identity}, identity, observed, at};
  });
  views.sort((a, b) => Number(b.view.current) - Number(a.view.current) || ORDER.indexOf(a.view.status) - ORDER.indexOf(b.view.status)
    || b.observed - a.observed || b.at - a.at || (order.get(a.identity)! - order.get(b.identity)!) || a.view.name.localeCompare(b.view.name));
  const left = views.slice(EXTERNAL_CHECK_VIEW_LIMIT);
  return {checks: views.slice(0, EXTERNAL_CHECK_VIEW_LIMIT).map(v => v.view), hidden: left.length, hiddenCurrent: left.filter(v => v.view.current).length, outputKeys: shown.map(resolve)};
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
