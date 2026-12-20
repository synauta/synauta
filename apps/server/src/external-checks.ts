// SPDX-License-Identifier: AGPL-3.0-only
// Q2: external checks of a work item's outputs, as makers and reviewers reported them. Synauta does not
// contact the checks' systems; it keeps the latest report of each check for an output and works out
// from the item's later results whether that report still holds.
import { checkCommit, checkNameKey, checkRequired, fullCommitId, outputIdentity, publicText, type CheckReportRef, type CheckWaiverView, type ExternalCheck, type ExternalCheckView, type KnownFailingCheck, type OutputReference, type TurnResultInput } from '@synauta/contracts';
import type { z } from '@hono/zod-openapi';

type Check = z.infer<typeof ExternalCheck>;
type CheckView = z.infer<typeof ExternalCheckView>;
type CheckRef = z.infer<typeof CheckReportRef>;
type Waiver = z.infer<typeof CheckWaiverView>;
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
/** A commit handed in by a shortened id, in a branch's history: some commit, but not one that can be matched. */
const UNKNOWN = '';
/**
 * Where an output sits in the work's history: a commit on a branch shares the branch with the commits handed in
 * before and after it, so another commit there makes checks of this one stale. Other outputs stand alone.
 */
function outputSlot(o: Output): string {
  return o.kind === 'commit' && o.branch ? `branch:${o.repository.toLowerCase()}#${o.branch}` : o.kind === 'branch' ? `branch:${o.repository.toLowerCase()}#${o.branch}` : outputIdentity(o);
}
type Report = {check: Check; output: Output; identity: string; key: string; turn: ReportedTurn; at: number; observed: number; replaced?: Report | undefined};
/** Whether report `a` is newer than `b`: the later observation, and for the same instant the later result. */
const newer = (a: Report, b: Report) => a.observed !== b.observed ? a.observed > b.observed : a.at > b.at;
const commitOf = checkCommit;

/**
 * The latest report of each check for each output across an item's results: the latest observation, whichever
 * result reported it. Commits match by full id only. A report is not current when:
 * - its commit is known only by a shortened id (shown as unknown);
 * - the maker handed in the output again after it without reporting the check;
 * - for a pull request, link or branch, it ran on another commit than the newest observed check of that output;
 * - a result handed in another commit on its branch: for a commit, a later result; for a branch, a result at or
 *   after the report, when the check ran on another commit or does not say which. A commit handed in by a
 *   shortened id there counts as another commit.
 * Current reports come first, failing and pending before passing, the newest observation first; beyond the
 * limit, the rest are counted.
 */
export function externalCheckViews(turns: ReportedTurn[], shown: Output[] = [], options: GateOptions = {}): {checks: CheckView[]; hidden: number; hiddenCurrent: number; outputKeys: string[]; blocking: CheckView[]; required: number; requiredChecks: {outputKey: string; name: string}[]} {
  const latest = new Map<string, Report>();
  /** The maker's latest hand-in of each output, with the checks it reported for it. */
  const handedIn = new Map<string, {at: number; round: number; names: Set<string>}>();
  /** The full commits (or UNKNOWN) of the latest result that handed in commits on each branch. */
  const slots = new Map<string, {at: number; commits: string[]}>();
  /** For outputs without a commit of their own: the newest check that names the full commit it ran on. */
  const heads = new Map<string, Report>();
  /**
   * For outputs without a commit of their own: the commit the maker delivered, as the newest check of the
   * maker's latest hand-in of the output names it. A reviewer's reading of another commit does not move it.
   */
  const delivered = new Map<string, {at: number; report: Report | null}>();
  const order = new Map<string, number>();
  turns.forEach((turn, at) => {
    const r = turn.result;
    if (r.type !== 'ready_for_review' && r.type !== 'verdict') return;
    const checks = r.externalChecks ?? [];
    r.outputs.forEach((o, i) => {
      const identity = outputIdentity(o);
      if (!order.has(identity)) order.set(identity, order.size);
      // A re-report whose commit is unknown does not keep a known report current.
      if (turn.stage !== 'review') handedIn.set(identity, {at, round: turn.round, names: new Set(checks.filter(c => c.output === i + 1 && !commitOf(o, c).unknown).map(c => checkNameKey(c.name)))});
      if (turn.stage !== 'review' && o.kind !== 'commit') delivered.set(identity, {at, report: null});
      if (o.kind === 'commit') {
        const slot = outputSlot(o), known = slots.get(slot), commit = fullCommitId(o.commit) ?? UNKNOWN;
        if (known?.at === at) known.commits.push(commit); else slots.set(slot, {at, commits: [commit]});
      }
    });
    for (const check of checks) {
      const output = r.outputs[check.output - 1];
      if (!output) continue;
      // A report whose commit is unknown is kept apart from those with a full id, so it never replaces one. Reports
      // of different commits are kept apart too: a reading of another commit never replaces the delivered one's.
      const {ran, unknown} = commitOf(output, check);
      const identity = outputIdentity(output), key = `${identity}\u0000${checkNameKey(check.name)}\u0000${unknown ? 'unknown' : ran ?? ''}`;
      const report: Report = {check, output, identity, key, turn, at, observed: Date.parse(check.observedAt)};
      const known = latest.get(key);
      // A newer report replaces the known one and keeps it as provenance: a passing rerun says which failure it replaced.
      if (!known) latest.set(key, report);
      else if (newer(report, known)) latest.set(key, {...report, replaced: known});
      const head = heads.get(identity);
      if (output.kind !== 'commit' && ran && (!head || newer(report, head))) heads.set(identity, report);
      const handed = delivered.get(identity);
      if (handed?.at === at && ran && (!handed.report || newer(report, handed.report))) handed.report = report;
    }
  });
  const views = [...latest.values()].map(report => {
    const {check, output, identity, turn, at, observed, replaced} = report;
    const {ran, unknown} = commitOf(output, check);
    const again = handedIn.get(identity), slot = output.kind === 'commit' || output.kind === 'branch' ? slots.get(outputSlot(output)) : undefined;
    // The delivered commit when the maker named one; otherwise the newest commit any check of the output ran on.
    const handed = output.kind === 'commit' ? null : delivered.get(identity)?.report ?? null;
    const head = output.kind === 'commit' ? null : fullCommitId((handed ?? heads.get(identity))?.check.revision);
    const moved = !slot || unknown ? null
      : output.kind === 'commit' ? (slot.commits.includes(ran!) ? null : slot.commits.find(c => c !== ran) ?? UNKNOWN)
      // A branch check: the branch moved when a result at or after it handed in commits there that the check did not run on.
      : (ran ? slot.at >= at && !slot.commits.includes(ran) : slot.at > at) ? slot.commits.find(c => c !== ran) ?? UNKNOWN : null;
    const staleReason = unknown ? `The commit is named by a shortened id, so this check cannot be matched to a commit. Report the full commit id.`
      : moved !== null ? `A later result handed in ${moved ? short(moved) : 'a commit named by a shortened id'} on this branch${ran && output.kind === 'branch' ? `; the check ran on ${short(ran)}` : ''}.`
      : ran && head && ran !== head ? (handed ? `It ran on ${short(ran)}; the maker handed this output in at ${short(head)}.` : `It ran on ${short(ran)}; the newest check of this output ran on ${short(head)}.`)
      : again && again.at > at && !again.names.has(checkNameKey(check.name)) ? `The maker handed in this output again in round ${again.round}; nobody has reported this check since.` : null;
    return {view: {output, name: check.name, system: check.system ?? null, status: check.status, url: check.url ?? null, revision: ran,
      observedAt: check.observedAt, summary: check.summary ?? null, reportedBy: turn.stage === 'review' ? 'reviewer' as const : 'maker' as const,
      participantId: turn.participantId, round: turn.round, turnId: turn.turnId, current: !staleReason, staleReason, commitUnknown: unknown, outputKey: identity,
      required: true, blocking: false, blockingReason: null, supersedes: replaced ? refOf(replaced) : null, supersededBy: null, waived: null} as CheckView, identity, observed, at, report};
  });
  retire(views);
  views.sort((a, b) => Number(b.view.current) - Number(a.view.current) || ORDER.indexOf(a.view.status) - ORDER.indexOf(b.view.status)
    || b.observed - a.observed || b.at - a.at || (order.get(a.identity)! - order.get(b.identity)!) || a.view.name.localeCompare(b.view.name));
  const outputKeys = shown.map(outputIdentity);
  // Whether each check is required and blocks, before the list is cut: the gate sees every check.
  gate(views.map(v => v.view), outputKeys, options);
  const left = views.slice(EXTERNAL_CHECK_VIEW_LIMIT);
  const blocking = views.map(v => v.view).filter(v => v.blocking).sort((a, b) => BLOCKING_ORDER.indexOf(blockingKind(a)) - BLOCKING_ORDER.indexOf(blockingKind(b)));
  // The required checks a reviewer must evaluate: each check of a listed output, once.
  const requiredChecks = [...new Map(views.filter(v => v.view.required && outputKeys.includes(v.view.outputKey))
    .map(v => [`${v.view.outputKey}\u0000${checkNameKey(v.view.name)}`, {outputKey: v.view.outputKey, name: v.view.name}])).values()];
  return {checks: views.slice(0, EXTERNAL_CHECK_VIEW_LIMIT).map(v => v.view), hidden: left.length, hiddenCurrent: left.filter(v => v.view.current).length, outputKeys, blocking, required: requiredChecks.length, requiredChecks};
}

/**
 * Reports that a current report of the same check and output replaces (Q2). While a check has a current report,
 * its reports of other commits are history: they neither block nor count, and name the report that replaced them,
 * which names them in turn when it has no other provenance. A report whose commit is unknown is replaced only by
 * a current report read after it, so a newer reading on a shortened id is never hidden by an older one.
 */
function retire(views: {view: CheckView; observed: number; at: number; report: Report}[]) {
  const groups = new Map<string, typeof views>();
  for (const v of views) { const k = `${v.view.outputKey}\u0000${checkNameKey(v.view.name)}`; groups.set(k, [...groups.get(k) ?? [], v]); }
  for (const group of groups.values()) {
    const current = group.filter(v => v.view.current).sort((a, b) => b.observed - a.observed || b.at - a.at)[0];
    if (!current) continue;
    for (const v of group) {
      if (v === current || v.view.current || (v.view.commitUnknown && !(current.observed > v.observed))) continue;
      v.view.supersededBy = refOf(current.report);
      if (!current.view.supersedes && v.observed < current.observed) current.view.supersedes = refOf(v.report);
    }
  }
}
const refOf = (r: Report): CheckRef => ({status: r.check.status, observedAt: r.check.observedAt, revision: commitOf(r.output, r.check).ran, url: r.check.url ?? null,
  summary: r.check.summary ?? null, reportedBy: r.turn.stage === 'review' ? 'reviewer' : 'maker', participantId: r.turn.participantId, round: r.turn.round, turnId: r.turn.turnId});

/** The owner's settings for an item's checks (Q2): names that are not required, and checks waived on acceptance. */
export type GateOptions = {notRequired?: readonly string[]; waivers?: readonly Waiver[]};
/** How a blocking check is listed for the owner: failing first, then what could not be read, then what has not finished, then what no longer holds. */
const BLOCKING_ORDER = ['failing', 'unavailable', 'cancelled', 'pending', 'stale'] as const;
const blockingKind = (v: CheckView) => v.current ? v.status as Exclude<typeof BLOCKING_ORDER[number], 'stale'> : 'stale';
/**
 * Whether each check is required and blocks normal completion (Q2). Only checks of outputs the latest results
 * list count. A required check blocks unless its latest report is passing and current: failing, unavailable,
 * cancelled and pending checks block, and so does a passing report that is stale or whose commit is unknown.
 * A check the owner waived on acceptance no longer blocks; its waiver is shown with it. Only the status field
 * counts: what agents wrote about a check is never read as its status.
 */
export function gate(views: CheckView[], outputKeys: readonly string[], options: GateOptions = {}): CheckView[] {
  const shown = new Set(outputKeys), notRequired = options.notRequired ?? [];
  for (const v of views) {
    v.required = checkRequired(v.name, notRequired);
    const reason = !v.required || !shown.has(v.outputKey) || v.supersededBy ? null
      : !v.current ? `${v.status === 'passing' ? 'Passed, but the result is stale' : `${capital(v.status)} and stale`}: ${v.staleReason ?? 'it no longer applies to the output.'}`
      : v.status === 'passing' ? null
      : v.status === 'failing' ? `Failing${v.summary ? `: ${v.summary}` : '.'}`
      : v.status === 'unavailable' ? `Could not be read${v.summary ? `: ${v.summary}` : '.'}`
      : v.status === 'cancelled' ? 'Cancelled before it finished.' : 'Not finished yet.';
    // A waiver covers the report the owner saw: the same check read at the same time on the same commit. A later report needs a new decision.
    const waiver = reason ? options.waivers?.find(w => w.outputKey === v.outputKey && checkNameKey(w.name) === checkNameKey(v.name)
      && w.status === v.status && w.observedAt === v.observedAt && (w.revision ?? null) === v.revision) : undefined;
    v.waived = waiver ?? null;
    v.blocking = Boolean(reason) && !waiver;
    v.blockingReason = reason;
  }
  return views.filter(v => v.blocking);
}
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The required checks known to fail: the current failing reports that block, for a reviewer's approval to report again. */
export function knownFailing(blocking: CheckView[]): z.infer<typeof KnownFailingCheck>[] {
  return blocking.filter(v => v.current && v.status === 'failing' && !v.commitUnknown)
    .map(v => ({outputKey: v.outputKey, name: v.name, observedAt: v.observedAt, reportedBy: v.reportedBy, round: v.round, revision: v.revision}));
}

/** The required checks an approval did not report (Q2): each check of a listed output must be in its `externalChecks`. */
export function unevaluated(required: {outputKey: string; name: string}[], approval: {outputs?: Output[] | undefined; externalChecks?: Check[] | undefined}): {outputKey: string; name: string}[] {
  const reported = new Set((approval.externalChecks ?? []).flatMap(c => { const o = approval.outputs?.[c.output - 1]; return o ? [`${outputIdentity(o)}\u0000${checkNameKey(c.name)}`] : []; }));
  return required.filter(r => !reported.has(`${r.outputKey}\u0000${checkNameKey(r.name)}`));
}

/** Blocking checks as plain lines, first in what the owner and the next agent read (Q2). */
export function blockingLines(blocking: CheckView[]): string {
  return blocking.map(v => `- ${v.name} on ${describe(v.output)}: ${v.blockingReason ?? v.status}${v.url ? ` ${v.url}` : ''}`).join('\n');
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
    const list = checks.filter(c => c.output === i + 1).sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status))
      .map(c => ({c, ...commitOf(o, c)}));
    if (!list.length) return '';
    // Counts by status, with checks whose commit is unknown counted apart: they do not apply to the output's commit.
    const counts = ORDER.flatMap(s => {
      const known = list.filter(x => x.c.status === s && !x.unknown).length, unknown = list.filter(x => x.c.status === s && x.unknown).length;
      return [...known ? [`${known} ${s}`] : [], ...unknown ? [`${unknown} ${s} with unknown commit`] : []];
    }).join(', ');
    // Every check that needs attention, and every check whose commit is unknown, whatever its status.
    const notable = list.filter(x => x.c.status !== 'passing' || x.unknown).map(({c, ran, unknown}) =>
      `  - ${c.status}: ${c.name}${ran ? ` @ ${short(ran)}` : unknown ? ' @ commit unknown (shortened id)' : ''}${c.summary ? ` (${c.summary})` : ''}${c.url ? ` ${c.url}` : ''}`);
    return [`- ${describe(o)}: ${counts}`, ...notable].join('\n');
  }).filter(Boolean).join('\n');
}
