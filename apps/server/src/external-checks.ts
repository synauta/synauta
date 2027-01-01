// SPDX-License-Identifier: AGPL-3.0-only
// Q2: external checks of a work item's outputs, as makers and reviewers reported them. Synauta does not
// contact the checks' systems; it keeps the latest report of each check for an output and works out
// from the item's later results whether that report still holds.
import { NOT_A_RUN, checkCommit, checkNameKey, checkRequired, fullCommitId, outputIdentity, publicText, type CheckReportRef, type CheckWaiverView, type ExternalCheck, type ExternalCheckView, type KnownFailingCheck, type OutputReference, type TurnResultInput } from '@synauta/contracts';
import type { z } from '@hono/zod-openapi';

type Check = z.infer<typeof ExternalCheck>;
type CheckView = z.infer<typeof ExternalCheckView>;
type CheckRef = z.infer<typeof CheckReportRef>;
type Waiver = z.infer<typeof CheckWaiverView>;
type Output = z.infer<typeof OutputReference>;
/** A done maker or reviewer turn with its result, in the order the turns were created. */
export type ReportedTurn = {turnId: string; stage: string; participantId: string; round: number; result: TurnResultInput};

/** Statuses in the order the room lists them: what needs attention first. */
const ORDER = ['failing', 'unavailable', 'pending', 'cancelled', 'not_applicable', 'passing'] as const;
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
const runKey = (commit: string, name: string) => `${commit}\u0000${checkNameKey(name)}`;
/** The systems named for each shown check on its commit. */
const systemsOf = new WeakMap<CheckView, ReadonlySet<string>>();
/** `not_applicable` reports whose check was reported as having run on the same commit, on another output. */
const contradicted = new WeakMap<CheckView, Report>();
type Report = {check: Check; output: Output; identity: string; key: string; turn: ReportedTurn; at: number; observed: number; replaced?: Report | undefined};
/** Whether report `a` is newer than `b`: the later observation, and for the same instant the later result. */
const newer = (a: Report, b: Report) => a.observed !== b.observed ? a.observed > b.observed : a.at > b.at;
const commitOf = checkCommit;

/**
 * The commit an output was delivered at (Q2), which decides which readings of its checks count:
 * - a commit: its own full id; a shortened id leaves it unknown;
 * - a branch the maker's latest hand-in lists with a commit on that branch: that commit (unknown if shortened);
 * - a branch on which a later result handed in a commit: that commit (unknown if shortened or several);
 * - otherwise a pull request, link or branch: the newest commit the checks of the maker's latest hand-in of it
 *   name; when they name none, the newest commit any check of it names; when none does, no commit.
 * A reviewer's reading never moves a commit the maker delivered.
 */
type Delivered = {commit: string | null; unknown: boolean; byMaker: boolean;
  /** The result that delivered it, when one did: readings in that result that do not say their commit are about it. */
  at: number | null;
  /** Delivered by a later result that handed in a commit on the branch without listing the branch. */
  bySlot: boolean};
/**
 * Every report of each check for each output across an item's results, and which of them decides (Q2).
 * Readings of the same check on the same commit replace each other by observation time, keeping the one they
 * replaced as provenance. A report counts (is current) when it ran on the delivered commit, it is not on a
 * commit known only by a shortened id, a later result did not hand in another commit on its branch, and the
 * maker did not hand it in again without confirming the same full revision. A run on a commit always counts: a
 * `not_applicable` report never replaces a report of a run on the same commit, whichever is newer. For each output and check:
 * - the newest current report decides: it blocks unless it passes;
 * - an older report it outdates is history, replaced by it; a report on a shortened id only by a decider with a
 *   full id;
 * - a report on a shortened id that is not replaced blocks, and so does a newer reading that does not say its
 *   commit, unless it passes: either may be about the delivered commit;
 * - with no current report, the newest report blocks as stale; reports on other commits are history.
 * Current reports come first, failing and pending before passing, the newest observation first; beyond the
 * limit, the rest are counted.
 */
export function externalCheckViews(turns: ReportedTurn[], shown: Output[] = [], options: GateOptions = {}): {checks: CheckView[]; hidden: number; hiddenCurrent: number; outputKeys: string[]; blocking: CheckView[]; settled: CheckView[]; required: number; requiredChecks: RequiredCheck[]; deliveredRevisions: Record<string, string | null>} {
  const latest = new Map<string, Report>();
  /** The maker's latest hand-in of each output: the checks it reported, a commit it listed on the same branch, and its newest named commit. */
  const handedIn = new Map<string, {at: number; round: number; names: Set<string>; shortened: Set<string>; commit: string | null; revision: Report | null}>();
  /** The full commits (or UNKNOWN) of the latest maker or finish result that handed in commits on each branch. */
  const slots = new Map<string, {at: number; commits: string[]}>();
  /** For outputs without a commit of their own: the newest check that names the full commit it ran on. */
  const heads = new Map<string, Report>();
  const outputs = new Map<string, Output>();
  /** The newest report of a run of each check on each commit, whatever output it was reported for (check-applicability). */
  const runs = new Map<string, Report>();
  /** Every system named for a check on a commit, also in readings that newer ones replaced. */
  const named = new Map<string, Set<string>>();
  const order = new Map<string, number>();
  turns.forEach((turn, at) => {
    const r = turn.result;
    if (r.type !== 'ready_for_review' && r.type !== 'verdict') return;
    const checks = r.externalChecks ?? [];
    r.outputs.forEach((o, i) => {
      const identity = outputIdentity(o);
      if (!order.has(identity)) order.set(identity, order.size);
      outputs.set(identity, o);
      // A finish may link the reviewed PR again. Keep the original maker's pin when
      // no new reading is supplied for that PR and the integration names that exact head.
      const repeated = turn.stage === 'finish' && r.type === 'ready_for_review' && o.kind === 'pull_request'
        && r.integration && handedIn.get(identity)?.revision?.check.revision?.toLowerCase() === r.integration.sourceRevision
        && !checks.some(c => c.output === i + 1);
      if (turn.stage !== 'review' && !repeated) {
        // A branch handed in with a commit on it is delivered at that commit, whether or not checks name it.
        const onBranch = o.kind === 'branch' ? r.outputs.find(x => x.kind === 'commit' && x.branch === o.branch && x.repository.toLowerCase() === o.repository.toLowerCase()) : undefined;
        // A re-report whose commit is unknown does not keep a known report current.
        handedIn.set(identity, {at, round: turn.round, names: new Set(checks.filter(c => c.output === i + 1 && !commitOf(o, c).unknown).map(c => checkNameKey(c.name))),
          shortened: new Set(checks.filter(c => c.output === i + 1 && commitOf(o,c).unknown).map(c => checkNameKey(c.name))),
          commit: onBranch?.kind === 'commit' ? fullCommitId(onBranch.commit) ?? UNKNOWN : null, revision: null});
      }
      // Only a hand-in moves a branch: a verdict listing another commit on it does not.
      if (o.kind === 'commit' && turn.stage !== 'review') {
        const slot = outputSlot(o), known = slots.get(slot), commit = fullCommitId(o.commit) ?? UNKNOWN;
        if (known?.at === at) known.commits.push(commit); else slots.set(slot, {at, commits: [commit]});
      }
    });
    for (const check of checks) {
      const output = r.outputs[check.output - 1];
      if (!output) continue;
      // Readings of one check on one commit replace each other; a commit known only by a shortened id stands apart.
      const {ran, unknown} = commitOf(output, check);
      const identity = outputIdentity(output), key = `${identity}\u0000${checkNameKey(check.name)}\u0000${unknown ? 'unknown' : ran ?? ''}`;
      const report: Report = {check, output, identity, key, turn, at, observed: Date.parse(check.observedAt)};
      if (ran && check.system) { const k = runKey(ran, check.name); named.set(k, (named.get(k) ?? new Set()).add(check.system)); }
      const known = latest.get(key), run = ran && !NOT_A_RUN.includes(check.status) ? runKey(ran, check.name) : null;
      if (run && (!runs.has(run) || newer(report, runs.get(run)!))) runs.set(run, report);
      // A newer reading replaces the known one and keeps it as provenance: a passing rerun says which failure it replaced.
      if (!known) latest.set(key, report);
      else if (newer(report, known)) latest.set(key, {...report, replaced: known});
      const head = heads.get(identity);
      if (output.kind !== 'commit' && ran && (!head || newer(report, head))) heads.set(identity, report);
      const handed = handedIn.get(identity);
      if (turn.stage !== 'review' && handed?.at === at && ran && (!handed.revision || newer(report, handed.revision))) handed.revision = report;
    }
  });
  const ranElsewhere = new Map<Report, Report>();
  for (const [key, report] of latest) {
    const run = report.check.status === 'not_applicable' ? runs.get(runKey(commitOf(report.output, report.check).ran ?? '', report.check.name)) : undefined;
    if (!run) continue;
    // Its system did run it on this commit: that result counts, here or on the output it was reported for.
    if (run.identity === report.identity) latest.set(key, run); else ranElsewhere.set(report, run);
  }
  const deliveredOf = (identity: string): Delivered => {
    const output = outputs.get(identity)!;
    if (output.kind === 'commit') { const own = fullCommitId(output.commit); return {commit: own, unknown: !own, byMaker: true, at: null, bySlot: false}; }
    const handed = handedIn.get(identity);
    // A later result that handed in commits on the branch moves it, even when it did not list the branch.
    const slot = output.kind === 'branch' ? slots.get(outputSlot(output)) : undefined;
    const one = slot && slot.commits.length === 1 && slot.commits[0] !== UNKNOWN ? slot.commits[0]! : null;
    // A result that lists the commit the branch was already delivered at, such as a verdict repeating the outputs, does not move it.
    if (slot && slot.at > (handed?.at ?? -1) && !(one && handed?.commit === one)) return {commit: one, unknown: !one, byMaker: true, at: slot.at, bySlot: true};
    if (handed?.commit === UNKNOWN) return {commit: null, unknown: true, byMaker: true, at: handed.at, bySlot: false};
    if (handed?.commit) return {commit: handed.commit, unknown: false, byMaker: true, at: handed.at, bySlot: false};
    if (handed?.revision) return {commit: fullCommitId(handed.revision.check.revision), unknown: false, byMaker: true, at: handed.at, bySlot: false};
    const head = heads.get(identity);
    return {commit: fullCommitId(head?.check.revision), unknown: false, byMaker: false, at: head?.at ?? null, bySlot: false};
  };
  const delivered = new Map([...outputs.keys()].map(k => [k, deliveredOf(k)]));
  type Entry = {view: CheckView; identity: string; observed: number; at: number; report: Report; ran: string | null; unknown: boolean};
  const views: Entry[] = [...latest.values()].map(report => {
    const {check, output, identity, turn, at, observed, replaced} = report;
    const {ran, unknown} = commitOf(output, check);
    const target = delivered.get(identity)!;
    const again = handedIn.get(identity), slot = output.kind === 'commit' ? slots.get(outputSlot(output)) : undefined;
    const moved = !slot || unknown ? null : slot.commits.includes(ran!) ? null : slot.commits.find(c => c !== ran) ?? UNKNOWN;
    const staleReason = unknown ? `The commit is named by a shortened id, so this check cannot be matched to a commit. Report the full commit id.`
      : moved !== null ? `A later result handed in ${moved ? short(moved) : 'a commit named by a shortened id'} on this branch.`
      : target.bySlot && (target.unknown || ran !== target.commit) && !(ran === null && target.at === at) ? `A later result handed in ${target.commit ? short(target.commit) : 'a commit named by a shortened id'} on this branch${ran ? `; the check ran on ${short(ran)}` : ''}.`
      : target.unknown ? 'The output was handed in at a commit named by a shortened id, so no check can be matched to it. Hand it in with the full commit id.'
      // A reading that does not say its commit counts only in the result that delivered the commit.
      : target.commit && ran !== target.commit && !(ran === null && target.at === at) ? `${ran ? `It ran on ${short(ran)}` : 'It does not say which commit it ran on'}; ${target.byMaker ? 'the maker handed this output in at' : 'the newest check of this output ran on'} ${short(target.commit)}.`
      // A repeated full commit keeps its readings. A shortened replacement cannot confirm one.
      : again && again.at > at && !again.names.has(checkNameKey(check.name)) && !(ran && ran === target.commit && target.byMaker && !again.shortened.has(checkNameKey(check.name))) ? `The maker handed in this output again in round ${again.round}; nobody has reported this check since.` : null;
    return {view: {output, name: check.name, system: check.system ?? null, status: check.status, url: check.url ?? null, revision: ran,
      observedAt: check.observedAt, summary: check.summary ?? null, reportedBy: turn.stage === 'review' ? 'reviewer' as const : 'maker' as const,
      participantId: turn.participantId, round: turn.round, turnId: turn.turnId, current: !staleReason, staleReason, commitUnknown: unknown, outputKey: identity,
      required: true, blocking: false, blockingReason: null, supersedes: replaced ? refOf(replaced) : null, supersededBy: null, waived: null, applicability: check.applicability ?? null, settled: null} as CheckView, identity, observed, at, report, ran, unknown};
  });
  for (const v of views) if (v.ran) systemsOf.set(v.view, named.get(runKey(v.ran, v.view.name)) ?? new Set());
  for (const v of views) { const run = ranElsewhere.get(v.report); if (run) contradicted.set(v.view, run); }
  decide(views, delivered);
  views.sort((a, b) => Number(b.view.current) - Number(a.view.current) || ORDER.indexOf(a.view.status) - ORDER.indexOf(b.view.status)
    || b.observed - a.observed || b.at - a.at || (order.get(a.identity)! - order.get(b.identity)!) || a.view.name.localeCompare(b.view.name));
  const outputKeys = shown.map(outputIdentity);
  // Whether each check is required and blocks, before the list is cut: the gate sees every check.
  gate(views.map(v => v.view), outputKeys, options);
  const left = views.slice(EXTERNAL_CHECK_VIEW_LIMIT);
  const blocking = views.map(v => v.view).filter(v => v.blocking).sort((a, b) => BLOCKING_ORDER.indexOf(blockingKind(a)) - BLOCKING_ORDER.indexOf(blockingKind(b)));
  const settled = views.map(v => v.view).filter(v => v.settled);
  // The required checks a reviewer must evaluate on the delivered commit: each check of a listed output, once.
  const requiredChecks = [...new Map(views.filter(v => v.view.required && !v.view.supersededBy && outputKeys.includes(v.view.outputKey))
    .map(v => { const d = delivered.get(v.identity)!; return [`${v.view.outputKey}\u0000${checkNameKey(v.view.name)}`, {outputKey: v.view.outputKey, name: v.view.name, revision: d.commit, revisionUnknown: d.unknown}] as const; })).values()];
  const deliveredRevisions = Object.fromEntries([...delivered].map(([k, d]) => [k, d.commit]));
  return {checks: views.slice(0, EXTERNAL_CHECK_VIEW_LIMIT).map(v => v.view), hidden: left.length, hiddenCurrent: left.filter(v => v.view.current).length, outputKeys, blocking, settled, required: requiredChecks.length, requiredChecks, deliveredRevisions};
}
/** A required check of a listed output and the commit a reviewer must read it on (Q2). */
export type RequiredCheck = {outputKey: string; name: string; revision: string | null; revisionUnknown: boolean};

/** Why each report would block before the owner's settings apply (Q2); `gate` applies required names and waivers. */
const wouldBlock = new WeakMap<CheckView, string | null>();
const statusReason = (v: CheckView) => v.status === 'passing' ? null
  : v.status === 'failing' ? `Failing${v.summary ? `: ${v.summary}` : '.'}`
  : v.status === 'unavailable' ? `Could not be read${v.summary ? `: ${v.summary}` : '.'}`
  : v.status === 'not_applicable' ? `Its system does not run it for this commit${v.applicability ? ` (${v.applicability.workflow} runs it only for ${v.applicability.runsFor.join(', ')})` : ''}.`
  : v.status === 'cancelled' ? 'Cancelled before it finished.' : 'Not finished yet.';
const staleBlock = (v: CheckView) => `${v.status === 'passing' ? 'Passed, but the result is stale' : `${capital(v.status)} and stale`}: ${v.staleReason ?? 'it no longer applies to the output.'}`;
/** Which report decides each check of each output, which are history, and which block (see `externalCheckViews`). */
function decide(views: {view: CheckView; observed: number; at: number; report: Report; ran: string | null; unknown: boolean; identity: string}[], delivered: Map<string, Delivered>) {
  const groups = new Map<string, typeof views>();
  for (const v of views) { const k = `${v.view.outputKey}\u0000${checkNameKey(v.view.name)}`; groups.set(k, [...groups.get(k) ?? [], v]); }
  const later = (a: {observed: number; at: number}, b: {observed: number; at: number}) => a.observed !== b.observed ? a.observed > b.observed : a.at > b.at;
  for (const group of groups.values()) {
    group.sort((a, b) => b.observed - a.observed || b.at - a.at);
    const decider = group.find(v => v.view.current), newest = group[0]!, target = delivered.get(newest.identity)!;
    for (const v of group) {
      if (v === decider) { wouldBlock.set(v.view, statusReason(v.view)); continue; }
      // Outdated by a newer current reading: history, replaced by it. A shortened id needs a decider with a full id.
      if (decider && later(decider, v) && (!v.unknown || decider.ran !== null)) {
        v.view.supersededBy = refOf(decider.report);
        if (!decider.view.supersedes) decider.view.supersedes = refOf(v.report);
        wouldBlock.set(v.view, null);
        continue;
      }
      // A reading that may be about the delivered commit, newer than the decider or with none: it blocks unless it passes.
      const ambiguous = v.unknown || (v.ran === null && target.commit !== null);
      const blocks = v.unknown ? true : ambiguous && decider ? v.view.status !== 'passing' : !decider && v === newest;
      wouldBlock.set(v.view, blocks ? staleBlock(v.view) : null);
    }
  }
}
const refOf = (r: Report): CheckRef => ({status: r.check.status, observedAt: r.check.observedAt, revision: commitOf(r.output, r.check).ran, url: r.check.url ?? null,
  summary: r.check.summary ?? null, reportedBy: r.turn.stage === 'review' ? 'reviewer' : 'maker', participantId: r.turn.participantId, round: r.turn.round, turnId: r.turn.turnId});

/** The owner's settings for an item's checks (Q2): names that are not required, and checks waived on acceptance. */
export type GateOptions = {notRequired?: readonly string[]; waivers?: readonly Waiver[]; accepted?: readonly AcceptedWork[]};
/**
 * How a check stood on a reviewed commit when the work was accepted, as Synauta stored it then (check-applicability).
 * passed: a current reading passed on that very commit, and no other reading of the check said otherwise. system: the
 * one system that every reading of the check there names; null when one names none or two differ.
 */
export type ReviewedCheck = {name: string; system?: string | null; passed: boolean; status: Check['status']; observedAt: string; reportedBy: 'maker' | 'reviewer'; round: number; turnId: string};
/** What a finish turn integrated, with the stored checks of the reviewed commit it came from. */
export type AcceptedWork = {turnId: string; sourceRevision: string; integratedRevision: string; reviewed: readonly ReviewedCheck[]};
/** How each check stands on a reviewed commit, to be stored as the work is accepted. Any doubt means it did not pass. */
export function reviewedChecks(views: readonly CheckView[], revision: string): ReviewedCheck[] {
  const groups = new Map<string, CheckView[]>();
  for (const v of views) { const key = checkNameKey(v.name); groups.set(key, [...groups.get(key) ?? [], v]); }
  return [...groups.values()].flatMap(group => {
    const on = group.filter(v => v.revision === revision && !v.supersededBy);
    // A reading that blocks may be about this commit even when it does not name it; a waiver does not make it pass.
    const against = [...on.filter(v => !v.current || v.status !== 'passing'), ...group.filter(v => v.blockingReason)][0];
    const shown = against ?? on[0];
    const systems = new Set(on.flatMap(v => [...systemsOf.get(v) ?? [], v.system ?? '']).map(checkNameKey));
    return shown && on.length ? [{name: shown.name, system: systems.size === 1 ? shown.system : null, passed: !against, status: shown.status, observedAt: shown.observedAt, reportedBy: shown.reportedBy, round: shown.round, turnId: shown.turnId}] : [];
  });
}
/** Settles a check that its system does not run for the integrated commit, or says why it still blocks. */
function settle(v: CheckView, accepted: readonly AcceptedWork[]): {settled: CheckView['settled']} | {reason: string} {
  const own = statusReason(v)!, work = accepted.find(a => a.turnId === v.turnId && a.integratedRevision === v.revision);
  const run = contradicted.get(v);
  if (run) return {reason: `Reported as not run for this commit, but also as ${run.check.status} on it.`};
  if (!work) return {reason: `${own} No checks stored at acceptance belong to it.`};
  const on = `the reviewed commit ${short(work.sourceRevision)}`, before = work.reviewed.find(r => checkNameKey(r.name) === checkNameKey(v.name));
  if (!before) return {reason: `${own} It was never read on ${on}.`};
  if (!before.passed) return {reason: `${own} It did not pass on ${on} when the work was accepted${before.status === 'passing' ? '' : ` (${before.status.replace('_', ' ')})`}.`};
  // The same name in another system is another check.
  if (!before.system) return {reason: `${own} The readings on ${on} do not name one system for it, so it may be another check.`};
  if (!v.system || checkNameKey(before.system) !== checkNameKey(v.system)) return {reason: `${own} On ${on} it was a check of ${before.system}, not of ${v.system ?? 'a named system'}.`};
  return {settled: {reviewedRevision: work.sourceRevision, system: before.system, observedAt: before.observedAt, reportedBy: before.reportedBy, round: before.round, turnId: before.turnId}};
}
/** How a blocking check is listed for the owner: failing first, then what could not be read, then what has not finished, then what no longer holds. */
const BLOCKING_ORDER = ['failing', 'unavailable', 'cancelled', 'pending', 'not_applicable', 'stale'] as const;
const blockingKind = (v: CheckView) => v.current ? v.status as Exclude<typeof BLOCKING_ORDER[number], 'stale'> : 'stale';
/**
 * Whether each check is required and blocks normal completion (Q2). Only checks of outputs the latest results
 * list count. A required check blocks unless its latest report is passing and current: failing, unavailable,
 * cancelled and pending checks block, and so does a passing report that is stale or whose commit is unknown.
 * A current `not_applicable` report blocks too, unless the check passed on the reviewed commit that this finish
 * integrated, as stored at acceptance: then it is settled, without a waiver (check-applicability).
 * A check the owner waived on acceptance no longer blocks; its waiver is shown with it. Only the status field
 * counts: what agents wrote about a check is never read as its status.
 */
export function gate(views: CheckView[], outputKeys: readonly string[], options: GateOptions = {}): CheckView[] {
  const shown = new Set(outputKeys), notRequired = options.notRequired ?? [];
  for (const v of views) {
    const excluded = v.current && v.output.kind === 'pull_request' && v.status === 'not_applicable'
      && v.applicability?.excludedEvent === 'pull_request' && !contradicted.has(v);
    v.required = !excluded && checkRequired(v.name, notRequired);
    const candidate = wouldBlock.has(v) ? wouldBlock.get(v)! : v.supersededBy ? null : v.current ? statusReason(v) : staleBlock(v);
    const counts = v.required && shown.has(v.outputKey) && candidate !== null;
    const settling = counts && v.current && v.status === 'not_applicable' ? settle(v, options.accepted ?? []) : null;
    v.settled = settling && 'settled' in settling ? settling.settled : null;
    const reason = !counts || v.settled ? null : settling && 'reason' in settling ? settling.reason : candidate;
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
export function knownFailing(blocking: CheckView[], delivered: Record<string, string | null> = {}): z.infer<typeof KnownFailingCheck>[] {
  // The decider, or a newer reading that does not say its commit: either may be about the delivered commit. A
  // reading without a commit is resolved only by a reading of the delivered commit, when one is known.
  return blocking.filter(v => v.status === 'failing' && !v.commitUnknown && (v.current || v.revision === null))
    .map(v => ({outputKey: v.outputKey, name: v.name, observedAt: v.observedAt, reportedBy: v.reportedBy, round: v.round, revision: v.revision ?? delivered[v.outputKey] ?? null}));
}

/**
 * The required checks an approval did not evaluate (Q2): each check of a listed output must be in its
 * `externalChecks`, read on the commit the output was delivered at. A reading of another commit, one on a
 * shortened id, or one that does not say its commit when the delivered commit is known does not evaluate it.
 */
export function unevaluated(required: RequiredCheck[], approval: {outputs?: Output[] | undefined; externalChecks?: Check[] | undefined}): RequiredCheck[] {
  const reported = new Set((approval.externalChecks ?? []).flatMap(c => {
    const o = approval.outputs?.[c.output - 1];
    if (!o) return [];
    const {ran, unknown} = commitOf(o, c);
    return unknown ? [] : [`${outputIdentity(o)}\u0000${checkNameKey(c.name)}\u0000${ran ?? ''}`];
  }));
  return required.filter(r => !r.revisionUnknown && reported.has(`${r.outputKey}\u0000${checkNameKey(r.name)}\u0000${r.revision ?? ''}`) ? false : true);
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
