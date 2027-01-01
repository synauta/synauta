// SPDX-License-Identifier: Apache-2.0
// v0.4 Dispatch: work items carried between agents by a built-in playbook.
import { z } from '@hono/zod-openapi';
import { AssistantActor, CHECKS_NOT_REQUIRED_MAX, ChecksNotRequired, checkNameKey, EntityId, Handle } from './rooms.js';
import { GITHUB_ACTIONS, jobHasCheck } from './workflow-checks.js';
import { FailureReportView } from './failures.js';
import { RunningTurnView } from './turns.js';
import { publicText } from './public-text.js';
import { MissedStepView, StepRecordView } from './step-approvals.js';
import { NumberedAnswer, ReadyAnswer, readyAnswerFields, readyAnswersShapeProblem, type ReadyAnswerFields } from './ready-answers.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const ids = z.array(EntityId).max(8).default([]).refine(v => new Set(v).size === v.length, 'Duplicate reference');

export const Playbook = z.enum(['make_and_review', 'review']);
/** Playbooks of stored work items: the owner's two, and `plan`, which runs a work plan's planner (P1). */
export const WorkPlaybook = z.enum(['make_and_review', 'review', 'plan', 'lead']);
export const WorkStage = z.enum(['plan', 'make', 'review', 'finish', 'planning', 'lead']);
export const WorkRole = z.enum(['maker', 'reviewer', 'planner', 'lead']);
export const WorkState = z.enum(['queued', 'working', 'waiting_for_agent', 'waiting_for_you', 'ready_for_you', 'finishing', 'accepted', 'stopped', 'failed']);
export const ACTIVE_WORK_STATES = ['queued', 'working', 'waiting_for_agent', 'finishing'] as const;

/** Defaults and maximums from the specification (F7). */
export const WORK_LIMIT_DEFAULTS = {rounds: 4, turns: 12, seconds: 3 * 3600, turnSeconds: 2 * 3600} as const;
export const WORK_LIMIT_MAXIMUMS = {rounds: 12, turns: 40, seconds: 24 * 3600, turnSeconds: 24 * 3600} as const;
export const WorkLimits = z.strictObject({
  rounds: z.number().int().min(1).max(WORK_LIMIT_MAXIMUMS.rounds).default(WORK_LIMIT_DEFAULTS.rounds),
  turns: z.number().int().min(1).max(WORK_LIMIT_MAXIMUMS.turns).default(WORK_LIMIT_DEFAULTS.turns),
  seconds: z.number().int().min(60).max(WORK_LIMIT_MAXIMUMS.seconds).default(WORK_LIMIT_DEFAULTS.seconds),
  /** The longest one turn may run (P3), within the execution time left. The owner can extend a running turn. */
  turnSeconds: z.number().int().min(60).max(WORK_LIMIT_MAXIMUMS.turnSeconds).default(WORK_LIMIT_DEFAULTS.turnSeconds),
  /** Cost allowance in USD for metered agents (P5); null uses the room's cost limit, if it has one. */
  costUsd: z.number().min(0).max(10000).nullable().default(null),
});

export const FINISH_PRESETS = ['Open a pull request for the branch.', 'Merge nothing; summarize the result in the room.'] as const;
/**
 * Branches a finish never integrates into directly (Q2): they stay the owner's, even when the plan names them.
 */
export const PROTECTED_FINISH_BRANCHES = ['main', 'master'] as const;
/** The integration branches a finish may target in this release (Q2): accepted work goes to `next`. */
export const FINISH_BRANCHES = ['next'] as const;
/** A full commit id: SHA-1 or SHA-256. */
const FULL_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/**
 * Where an accepted item's finish integrates its result (Q2). For a repository: the repository as the agents
 * name it, and the integration branch. Names only: Synauta never contacts the repository and holds no credentials.
 */
export const FinishTarget = z.strictObject({
  kind: z.literal('repository'),
  // A name such as `example/app`, or a URL without a user, password, query or fragment: nothing that can carry a credential.
  repository: z.string().trim().min(1).max(300).regex(/^[^\s@?#]+$/, 'A repository name or URL without credentials').refine(v => !credentialInUrl(v), 'A repository name or URL without credentials'),
  branch: z.string().trim().min(1).max(200),
}).superRefine((v, ctx) => {
  if ((PROTECTED_FINISH_BRANCHES as readonly string[]).includes(v.branch)) ctx.addIssue({code: 'custom', path: ['branch'], message: `A finish never integrates directly into ${v.branch}: name the integration branch (${FINISH_BRANCHES.join(', ')})`});
  else if (!(FINISH_BRANCHES as readonly string[]).includes(v.branch)) ctx.addIssue({code: 'custom', path: ['branch'], message: `A finish integrates into ${FINISH_BRANCHES.join(', ')}`});
});
export type FinishTargetInput = z.infer<typeof FinishTarget>;
/** How the finish integrated the accepted branch into the target. */
export const IntegrationMethod = z.enum(['merge', 'squash', 'rebase', 'fast_forward']);
/**
 * What a finish integrated (Q2), as the agent did it with its own tools: the target, the accepted branch and
 * commit it integrated, and the commit that now holds the result on the target. Synauta records it as reported.
 */
export const FinishIntegration = z.strictObject({
  target: FinishTarget,
  sourceBranch: z.string().trim().min(1).max(300),
  /** The accepted commit that was integrated: full id. */
  sourceRevision: z.string().trim().toLowerCase().regex(FULL_COMMIT, 'A full commit id'),
  /** The commit on the target branch that holds the result: full id. */
  integratedRevision: z.string().trim().toLowerCase().regex(FULL_COMMIT, 'A full commit id'),
  method: IntegrationMethod,
  /** True when the integrated commit's tree is the source commit's tree, so checks read on the source still describe it. */
  sameTreeAsSource: z.boolean().default(false),
  /** The pull request that was merged, when there is one. */
  pullRequest: z.url({protocol: /^https?$/}).max(2000).refine(v => !credentialInUrl(v), 'A pull request URL without credentials (a user name, password, or a parameter such as a token)').optional(),
  /**
   * True when this attempt found the source already integrated on the target, for example by an earlier attempt that
   * lost its connection after pushing, and merged nothing again (`finish-recovery`).
   */
  reconciled: z.boolean().optional(),
});
export type FinishIntegrationInput = z.infer<typeof FinishIntegration>;
/** Why a finish could not integrate as reviewed (`finish-recovery`). */
export const FINISH_PROBLEM_KINDS = ['conflict', 'stale_target', 'stale_source', 'partial', 'checks_failed', 'other'] as const;
/**
 * What stopped a finish, reported with a `blocked` result (`finish-recovery`). The agent never resolves a conflict or
 * rewrites a branch by itself: it stops, says what it found, and the owner decides. Bounded: names only, no content.
 */
export const FinishProblem = z.strictObject({
  /**
   * conflict: the reviewed commit does not merge cleanly into the target. stale_target: the target was rewritten or
   * no longer holds an earlier integration. stale_source: the source branch no longer holds the reviewed commit.
   * partial: part of the integration happened (for example merged but not pushed, or pushed without its checks).
   * checks_failed: required checks failed on the integrated commit.
   */
  kind: z.enum(FINISH_PROBLEM_KINDS),
  /** The target branch's head as the agent last read it: full id. */
  targetRevision: z.string().trim().toLowerCase().regex(FULL_COMMIT, 'A full commit id').optional(),
  /** For a partial integration: the commit that holds the result, when there is one. */
  integratedRevision: z.string().trim().toLowerCase().regex(FULL_COMMIT, 'A full commit id').optional(),
  /**
   * With an integrated commit: true when it is on the target branch (pushed), false when it exists only on the
   * agent's computer. A pushed commit binds every later attempt: it is reconciled, never merged again.
   */
  pushed: z.boolean().optional(),
  /** The reviewed branch and commit the integrated commit came from; needed when several were reviewed. */
  sourceBranch: z.string().trim().min(1).max(300).optional(),
  sourceRevision: z.string().trim().toLowerCase().regex(FULL_COMMIT, 'A full commit id').optional(),
  /** For a conflict: the conflicting paths, at most 20. */
  conflicts: z.array(z.string().trim().min(1).max(300)).max(20).optional(),
  /** For checks_failed: the names of the checks that failed on the integrated commit, at most 20. */
  failedChecks: z.array(z.string().trim().min(1).max(200)).min(1).max(20).optional(),
  /** For checks_failed: when the agent read the failure. A later reading counts only when observed after it. */
  observedAt: z.iso.datetime({offset: true}).optional(),
  /**
   * For checks_failed: how many more checks fail on the commit than "failedChecks" names, when they do not all fit.
   * The finish then cannot complete under this pin: the owner sends the work back or stops it.
   */
  unlisted: z.number().int().min(1).max(100000).optional(),
  detail: z.string().trim().min(1).max(1000),
}).refine(v => !v.integratedRevision || v.pushed !== undefined, {message: 'Say whether the integrated commit was pushed to the target ("pushed": true or false)', path: ['pushed']})
  // A pushed commit is identified, so every later attempt is bound to it; an agent that cannot tell does not claim a push.
  .refine(v => !v.pushed || Boolean(v.integratedRevision), {message: 'A pushed integration names its commit in "integratedRevision"', path: ['integratedRevision']})
  .refine(v => v.kind !== 'partial' || v.pushed !== undefined, {message: 'A partial integration says whether anything was pushed to the target ("pushed": true with "integratedRevision", or false)', path: ['pushed']})
  .refine(v => v.kind === 'checks_failed' || (!v.failedChecks && !v.observedAt && !v.unlisted), {message: 'Failing checks are reported only with kind "checks_failed": report them in a separate stop of that kind', path: ['failedChecks']})
  .refine(v => v.kind !== 'checks_failed' || (Boolean(v.failedChecks?.length) && Boolean(v.integratedRevision) && Boolean(v.observedAt)), {message: 'A checks_failed stop names the failing checks in "failedChecks", the commit they ran on in "integratedRevision" and when you read them in "observedAt"', path: ['failedChecks']});
export type FinishProblemInput = z.infer<typeof FinishProblem>;
/** An earlier finish attempt's recorded integration (`finish-recovery`): a retry reuses it and never merges the same source again. */
export const FinishEarlier = z.strictObject({sourceBranch: z.string().max(300), sourceRevision: z.string().regex(FULL_COMMIT), integratedRevision: z.string().regex(FULL_COMMIT)});
/** How an earlier finish attempt ended (`finish-recovery`), for the retry and the room. */
export const FinishAttempt = z.strictObject({
  attempt: z.number().int().min(1),
  outcome: z.enum(['integrated', 'checks_blocking', 'blocked', 'question', 'failed', 'rejected']),
  problem: z.enum([...FINISH_PROBLEM_KINDS, 'connector']).optional(),
  detail: z.string().max(300),
  integratedRevision: z.string().max(64).optional(),
});
/**
 * Why a result's outputs carry a credential, or null (Q2): a link or pull request URL, or a repository named by a URL,
 * with a user name, password, or a credential parameter in its query or fragment. Synauta never stores credentials.
 */
export function outputsCredentialProblem(outputs: z.infer<typeof OutputReference>[]): string | null {
  for (const [n, o] of outputs.entries()) {
    const value = o.kind === 'link' || o.kind === 'pull_request' ? o.url : o.kind === 'commit' || o.kind === 'branch' ? o.repository : null;
    if (value && credentialInUrl(value)) return `output ${n + 1} carries a credential (a user name, password, or a parameter such as a token): name it without one`;
  }
  return null;
}
/** A branch and commit of the reviewed work that a finish may integrate (Q2). */
export const FinishSource = z.strictObject({branch: z.string().max(300), revision: z.string().regex(FULL_COMMIT),
  /** The required checks with a current passing reading on this very commit when the item was accepted. */
  passing: z.array(z.string().max(200)).max(80).default([])});
/**
 * What a finish must integrate and report (Q2): the target, the reviewed branch-and-commit pairs it may integrate
 * (one, unless the reviewed work delivered several), and the names of the checks required on the integrated commit.
 */
export type FinishSpec = {target: FinishTargetInput; sources: z.infer<typeof FinishSource>[]; requiredChecks: string[];
  /** Integrations earlier attempts recorded: a retry reports the same one and never merges the same source again. */
  integrated?: z.infer<typeof FinishEarlier>[] | undefined;
  /**
   * Checks earlier attempts of the current pin reported failing on an integrated commit and no later reading resolved,
   * with when the failure was reported. While any is listed, checks read on the source no longer carry over; each of
   * them, required or not before, is read again on the integrated commit after that time.
   */
  failedChecks?: z.infer<typeof FailedCheck>[] | undefined;
  /**
   * Why no finish can complete under the current pin, when one is known: failing checks a stop left unlisted, or more
   * failures than one retry can read again. Only the owner clears it, by marking checks not required or sending the work back.
   */
  incomplete?: string | undefined;
  /** A later attempt reported that the target no longer holds what `integrated` lists (`onTarget`). */
  lost?: boolean | undefined};
/**
 * The reviewed work that is on the target now, as far as the attempts say, or null. The one decision that the item's card
 * and every instruction use (`integrated` alone is history: it only keeps a retry from merging again).
 */
export const onTarget = (spec: Pick<FinishSpec, 'integrated' | 'lost'>) => spec.lost ? null : spec.integrated?.[0] ?? null;
/**
 * A check reported failing on an integrated commit and not resolved since (`finish-recovery`), with the commit it
 * failed on. A failure on a commit an attempt pushed or recorded is resolved only by a reading of that commit.
 */
export const FailedCheck = z.strictObject({name: z.string().max(200), at: z.iso.datetime({offset: true}), revision: z.string().regex(FULL_COMMIT),
  /**
   * With `check-applicability`: false when the report that blocked was no run of the check: it could not be read, or its
   * system does not run it for that commit. Only then may a later reading say `not_applicable`.
   */
  ran: z.boolean().optional()});
type FinishResultParts = {outputs?: z.infer<typeof OutputReference>[] | undefined; integration?: FinishIntegrationInput | undefined; externalChecks?: {output: number; name: string; status?: string | undefined; applicability?: {excludedEvent?: string | undefined} | undefined; revision?: string | undefined; observedAt?: string | undefined}[] | undefined};
/**
 * The failures a finish result integrating `integratedRevision` must resolve, and those it cannot (finish-recovery).
 * A failure on a commit that an attempt recorded or pushed (bound) is resolved only by readings of that commit; one
 * on a commit nobody pushed is read again on whatever commit is integrated.
 */
export function failuresFor(spec: Pick<FinishSpec, 'integrated' | 'failedChecks'>, integratedRevision: string) {
  const bound = new Set((spec.integrated ?? []).map(x => x.integratedRevision));
  const failed = spec.failedChecks ?? [];
  return {here: failed.filter(f => f.revision === integratedRevision || !bound.has(f.revision)), elsewhere: failed.filter(f => f.revision !== integratedRevision && bound.has(f.revision))};
}
/**
 * How many readings beyond the required checks the best retry would need to resolve every failure (finish-recovery):
 * one per failing check name on the commit it integrates (or on any commit nobody pushed), and one per commit and
 * check on every other bound commit. With the required checks, more than FINISH_EXTERNAL_CHECKS_MAX cannot fit in one
 * finish result (retryReadings).
 */
export function failureOverflow(spec: Pick<FinishSpec, 'requiredChecks' | 'integrated' | 'failedChecks'>): number {
  const required = new Set(spec.requiredChecks.map(checkNameKey));
  const pairs = new Map((spec.failedChecks ?? []).map(f => [`${f.revision} ${checkNameKey(f.name)}`, f]));
  const bound = [...new Set((spec.integrated ?? []).map(x => x.integratedRevision))];
  // Each bound commit, or a new commit no failure is on, as the one the retry integrates.
  return Math.min(...[...bound, ''].map(x => {
    const {here, elsewhere} = failuresFor({integrated: spec.integrated, failedChecks: [...pairs.values()]}, x);
    return new Set(here.map(f => checkNameKey(f.name)).filter(k => !required.has(k))).size + elsewhere.length;
  }));
}
/**
 * Why a finish result does not integrate the accepted work into the item's target, or null (Q2). Shared by the
 * connector, which tells the agent within its turn, and the server, which checks again before recording it.
 */
/** How many readings the best retry needs in one finish result: every required check, and every failure beyond them. */
export function retryReadings(spec: Pick<FinishSpec, 'requiredChecks' | 'integrated' | 'failedChecks'>): number {
  return new Set(spec.requiredChecks.map(checkNameKey)).size + failureOverflow(spec);
}
export function finishResultProblem(spec: FinishSpec, result: FinishResultParts): string | null {
  const {target, sources} = spec, i = result.integration;
  const claimed = notApplicableProblem(spec, result);
  if (spec.incomplete) return `${spec.incomplete}. No finish can complete as it stands: end with "blocked" and say so; do not merge again`;
  if (!i) return `report what you integrated in "integration": the target ${target.repository} ${target.branch}, the source branch and commit, the integrated commit and the method`;
  if (i.target.repository !== target.repository || i.target.branch !== target.branch) return `the plan's target is ${target.repository} ${target.branch}; integrate there, not into ${i.target.repository} ${i.target.branch}`;
  // Only a branch and commit that were delivered and reviewed may be integrated.
  if (!sources.length) return 'no reviewed branch and commit is known for this item, so nothing can be integrated: end with "blocked" and ask the owner';
  if (!sources.some(x => x.branch === i.sourceBranch && x.revision === i.sourceRevision))
    return `integrate the reviewed work: ${sources.map(x => `${x.branch} at ${x.revision}`).join(' or ')}, not ${i.sourceBranch} at ${i.sourceRevision}`;
  // A retry never merges the same reviewed commit twice: it reconciles with what an earlier attempt recorded (finish-recovery).
  // Matched by the reviewed commit, whatever branch names it, so another branch at the same commit is no way around it.
  const earlier = (spec.integrated ?? []).find(x => x.sourceRevision === i.sourceRevision);
  if (earlier && earlier.integratedRevision !== i.integratedRevision)
    return `an earlier finish attempt already integrated ${i.sourceRevision} (${earlier.sourceBranch}) into ${target.branch} as ${earlier.integratedRevision}: do not merge it again. If ${target.branch} still holds ${earlier.integratedRevision}, report that integration with "reconciled": true; if it no longer does, end with "blocked" and a "finishProblem" of kind "stale_target"`;
  // A failure on a commit an attempt pushed or recorded is resolved on that commit only: integrating another commit
  // never clears it, whatever its readings say.
  const {here: failed, elsewhere} = failuresFor(spec, i.integratedRevision);
  // The result may read them again on that commit, listed as another output, after the failure was reported.
  const unread = elsewhere.filter(f => !(result.externalChecks ?? []).some(c => checkNameKey(c.name) === checkNameKey(f.name) && readingCommit({outputs: result.outputs ?? []}, target, c) === f.revision
    && c.observedAt !== undefined && Date.parse(c.observedAt) > Date.parse(f.at)));
  if (unread.length) return `these checks were reported failing on ${unread.map(f => `"${f.name}" on ${f.revision}`).join(', ')}, which an earlier attempt integrated, and are not resolved; integrating ${i.integratedRevision} does not resolve them. If ${target.branch} holds that commit, list it in "outputs" as a commit on ${target.branch} and read them on it again after their failure was reported; otherwise end with "blocked" and a "finishProblem" of kind "stale_target", so the owner marks them not required or sends the work back`;
  // A check reported failing is required again until a newer reading resolves it, even one nobody required before.
  const requiredChecks = [...spec.requiredChecks, ...failed.map(f => f.name).filter(n => !spec.requiredChecks.some(r => checkNameKey(r) === checkNameKey(n)))];
  if (i.method === 'fast_forward' && i.integratedRevision !== i.sourceRevision) return 'a fast-forward integrates the source commit itself: report it as the integrated commit';
  // The integrated commit is an output of the finish: a commit on the target branch of the target repository.
  const at = (result.outputs ?? []).findIndex(o => o.kind === 'commit' && o.repository.toLowerCase() === target.repository.toLowerCase() && o.branch === target.branch && o.commit.toLowerCase() === i.integratedRevision);
  if (at < 0) return `list the integrated commit in "outputs": {"kind": "commit", "repository": "${target.repository}", "branch": "${target.branch}", "commit": "${i.integratedRevision}"}`;
  // Checks read on the source describe the integrated commit only when it is the same commit or holds the same tree,
  // and then only those that passed on that very source commit; the others are read on the integrated commit.
  const source = sources.find(x => x.branch === i.sourceBranch && x.revision === i.sourceRevision)!;
  // After required checks were reported failing on an integrated commit, nothing carries over: they are read again.
  const fresh = failed.length > 0;
  const same = (i.method === 'fast_forward' || i.sameTreeAsSource) && !fresh;
  const carried = same ? new Set(source.passing.map(checkNameKey)) : new Set<string>();
  const onIt = (result.externalChecks ?? []).filter(c => c.output === at + 1 && (!c.revision || c.revision.toLowerCase() === i.integratedRevision));
  if (fresh && !onIt.length) return `required checks were reported failing on an integrated commit: read every required check again on ${i.integratedRevision} and report it in "externalChecks" for output ${at + 1}`;
  if (!same && !onIt.length && !fresh) return `the integrated commit ${i.integratedRevision} differs from the reviewed one: run the required checks on it and report them in "externalChecks" for output ${at + 1}`;
  const missing = requiredChecks.filter(name => !carried.has(checkNameKey(name)) && !onIt.some(c => checkNameKey(c.name) === checkNameKey(name)));
  if (missing.length) return `${fresh ? 'required checks were reported failing on an integrated commit, so checks of the source no longer count' : same ? `these required checks did not pass on the source commit ${i.sourceRevision}` : `the integrated commit ${i.integratedRevision} differs from the reviewed one`}: report every required check on the integrated commit in "externalChecks" for output ${at + 1}; missing: ${missing.map(n => `"${n}"`).join(', ')}`;
  // A reading taken before the failure was reported is no evidence it was fixed: each failed check is read again after it.
  const old = failed.filter(f => !onIt.some(c => checkNameKey(c.name) === checkNameKey(f.name) && c.observedAt !== undefined && Date.parse(c.observedAt) > Date.parse(f.at)));
  if (old.length) return `read these checks again on ${i.integratedRevision} after their failure was reported, and report the new readings for output ${at + 1}: ${old.map(f => `"${f.name}" (failure reported ${f.at})`).join(', ')}`;
  return claimed;
}
/**
 * Validate event evidence separately for a manual-only job on a PR and for a PR-only check after integration. A check that an
 * earlier attempt read as having run on that commit runs there, so its result is read instead. Shared by the connector
 * and the server; whether such a report settles the check is the server's decision alone.
 */
export function notApplicableProblem(spec: Pick<FinishSpec, 'target' | 'integrated' | 'failedChecks'> | null, result: FinishResultParts): string | null {
  for (const c of result.externalChecks ?? []) {
    if (c.status !== 'not_applicable') continue;
    if (c.applicability?.excludedEvent === 'pull_request') {
      if (!spec && !result.integration && result.outputs?.[c.output - 1]?.kind === 'pull_request') continue;
      return 'a pull request exclusion cannot be used for a finish';
    }
    const on = spec && result.integration ? result.integration.integratedRevision : null;
    if (!spec || !on) return `check "${c.name}" is reported as "not_applicable", which is only for the commit a finish with a target integrated: report the status its system shows, or "unavailable" when you cannot read it`;
    if (readingCommit({outputs: result.outputs ?? []}, spec.target, c) !== on) return `check "${c.name}" is reported as "not_applicable" on another output: report it only for the integrated commit ${on}`;
    if (failuresFor(spec, on).here.some(f => f.ran !== false && checkNameKey(f.name) === checkNameKey(c.name)))
      return `check "${c.name}" was reported as having run on the integrated work before, so it is not "not_applicable": read its result there and report that status`;
  }
  return null;
}
/**
 * The reviewed commit a pushed partial integration came from, or null when it names none (finish-recovery): the one
 * it names, which must be pinned, or the only pinned commit.
 */
export function partialSource(spec: Pick<FinishSpec, 'sources'>, p: FinishProblemInput): {branch: string; revision: string} | null {
  if (p.sourceRevision) { const x = spec.sources.find(s => s.revision === p.sourceRevision && (!p.sourceBranch || s.branch === p.sourceBranch)); return x ? {branch: x.branch, revision: x.revision} : null; }
  const revisions = [...new Set(spec.sources.map(s => s.revision))];
  return revisions.length === 1 ? {branch: spec.sources.find(s => s.revision === revisions[0])!.branch, revision: revisions[0]!} : null;
}
/**
 * Why a finish problem cannot be recorded as reported, or null (finish-recovery). A pushed integrated commit must
 * name a reviewed commit (unless only one was reviewed), and cannot replace an earlier integration of it: that is a
 * stale target, reported with kind "stale_target" and without a new commit.
 */
export function finishProblemIssue(spec: FinishSpec, p: FinishProblemInput, now = Date.now()): string | null {
  if (p.observedAt && Date.parse(p.observedAt) > now + EXTERNAL_CHECK_CLOCK_SKEW_MS) return '"observedAt" is in the future: give the time you read the failing checks';
  if (!p.integratedRevision || !p.pushed) return null;
  if (p.kind === 'stale_target') return 'a stale target reports no new integrated commit: leave out "integratedRevision" and say in "detail" what the target holds';
  const source = partialSource(spec, p);
  if (!source) return `name the reviewed commit the pushed commit came from in "sourceBranch" and "sourceRevision": ${spec.sources.map(x => `${x.branch} at ${x.revision}`).join(' or ') || 'none was reviewed'}`;
  const earlier = (spec.integrated ?? []).find(x => x.sourceRevision === source.revision);
  if (earlier && earlier.integratedRevision !== p.integratedRevision) return `${source.revision} was already integrated as ${earlier.integratedRevision}: do not merge it again; if ${spec.target.branch} no longer holds it, report kind "stale_target"`;
  return null;
}

export const WorkItemCreate = z.strictObject({
  title: text(200),
  brief: text(20000),
  acceptance: z.array(text(1000)).max(20).default([]),
  playbook: Playbook.default('make_and_review'),
  /** make_and_review: maker and reviewer. review: one or two reviewers. */
  makerId: EntityId.optional(),
  reviewerIds: z.array(EntityId).min(1).max(2).refine(v => new Set(v).size === v.length, 'Duplicate reviewer'),
  planFirst: z.boolean().default(false),
  finishInstruction: z.string().trim().max(2000).nullable().default(null),
  /** Where the finish integrates the accepted result (Q2); it needs a finish instruction. */
  finishTarget: FinishTarget.nullable().default(null),
  limits: WorkLimits.partial().default({}),
  messageIds: ids, attachmentIds: ids,
}).refine(v => v.playbook === 'review' ? !v.makerId && !v.planFirst && !v.finishInstruction : Boolean(v.makerId) && v.reviewerIds.length === 1 && !v.reviewerIds.includes(v.makerId!), 'Make and review needs one maker and one different reviewer; Review takes only reviewers')
  .refine(v => !v.finishTarget || Boolean(v.finishInstruction), {message: 'A finish target needs a finish instruction', path: ['finishTarget']});

export const OutputReference = z.discriminatedUnion('kind', [
  z.strictObject({kind: z.literal('link'), url: z.url().max(2000), label: z.string().trim().max(200).optional()}),
  z.strictObject({kind: z.literal('commit'), repository: z.string().trim().min(1).max(300), branch: z.string().trim().max(300).optional(), commit: z.string().trim().regex(/^[0-9a-f]{7,64}$/i)}),
  z.strictObject({kind: z.literal('pull_request'), url: z.url().max(2000), label: z.string().trim().max(200).optional()}),
  z.strictObject({kind: z.literal('attachment'), attachmentId: EntityId}),
  /** A document or file the agent produced where the owner can reach it, by path or name (P2). */
  z.strictObject({kind: z.literal('file'), path: z.string().trim().min(1).max(1000), label: z.string().trim().max(200).optional()}),
  /** A branch of a repository, when there is no single commit to point to (P2). */
  z.strictObject({kind: z.literal('branch'), repository: z.string().trim().min(1).max(300), branch: z.string().trim().min(1).max(300)}),
]);
/**
 * What identifies an output across results (Q2): a pull request or link by its URL, a commit by its repository
 * and commit id as given, a branch by its repository and name, a file by its path and an attachment by its id.
 * Two commits are two outputs, even on the same branch. Commits match by full id only: a shortened id is never
 * the same output as a full one.
 */
export function outputIdentity(o: z.infer<typeof OutputReference>): string {
  switch (o.kind) {
    case 'commit': return `commit:${o.repository.toLowerCase()}@${o.commit.toLowerCase()}`;
    case 'branch': return `branch:${o.repository.toLowerCase()}#${o.branch}`;
    case 'pull_request': case 'link': return `url:${o.url}`;
    case 'file': return `file:${o.path}`;
    case 'attachment': return `attachment:${o.attachmentId}`;
  }
}
/**
 * A commit id that identifies a commit: a full SHA-1 (40) or SHA-256 (64) id, in lower case. Commits match by
 * full id only; a shortened id never matches a check, and its checks show the commit as unknown.
 */
export function fullCommitId(id: string | undefined): string | null {
  return id && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(id) ? id.toLowerCase() : null;
}
/** Output kinds that only connectors with the `criteria-status` feature know (P2). */
export const OUTCOME_OUTPUT_KINDS = ['file', 'branch'] as const;
/** How a reviewer judged one acceptance criterion (P2). */
export const CriterionStatus = z.enum(['met', 'not_met', 'not_checked']);
export const CriterionCheck = z.strictObject({
  /** The criterion's number in the item's list, starting at 1. */
  criterion: z.number().int().min(1).max(20),
  status: CriterionStatus,
  /** A short reason: what was checked and what was found, or why it was not checked. */
  reason: text(1000), evidence: text(1000).optional(),
});
/**
 * Why a verdict's criteria do not fit the item, or null: every criterion once, each with a reason,
 * and no approval with a criterion not met. Shared by the connector and the server.
 */
export function criteriaProblem(criteria: z.infer<typeof CriterionCheck>[], count: number, verdict: 'approve' | 'changes_requested'): string | null {
  const seen = new Set<number>();
  for (const c of criteria) {
    if (c.criterion > count) return `criterion ${c.criterion} does not exist: the item has ${count} acceptance criteri${count === 1 ? 'on' : 'a'}`;
    if (seen.has(c.criterion)) return `criterion ${c.criterion} is listed twice`;
    seen.add(c.criterion);
  }
  const missing = Array.from({length: count}, (_, i) => i + 1).filter(n => !seen.has(n));
  if (missing.length) return `give a status and reason for criteri${missing.length === 1 ? 'on' : 'a'} ${missing.join(', ')}`;
  if (verdict === 'approve' && criteria.some(c => c.status === 'not_met')) return 'an approval cannot have a criterion that is not met: request changes instead';
  return null;
}
/**
 * The status of an external check, as the check's own system reports it (Q2): waiting or running, passed,
 * failed, cancelled, or not readable by the agent. Only this field says how a check stands; the result's
 * prose (its summary and `checks` text) is never read as a status.
 * not_applicable (check-applicability): the check's system does not run it for this commit, as its own configuration
 * shows. It is not `unavailable`, where the result could not be read, and never a guess from a missing result.
 */
export const ExternalCheckStatus = z.enum(['pending', 'passing', 'failing', 'cancelled', 'unavailable', 'not_applicable']);
/** The statuses that are no run of a check: its result could not be read, or its system does not run it for the commit. */
export const NOT_A_RUN: readonly z.infer<typeof ExternalCheckStatus>[] = ['unavailable', 'not_applicable'];
/**
 * Why a check does not run for this event, from the workflow at the reported commit. The connector reads the workflow from the commit and fills this in; an agent cannot supply it.
 */
export const CheckApplicability = z.strictObject({
  /** The workflow file, in the target's repository at the check's commit. */
  workflow: z.string().max(300).regex(/^\.github\/workflows\/[^/]+\.ya?ml$/),
  /** The file's Git object id at that commit. */
  blob: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  /** The job that is the check, as the workflow names it. */
  job: z.string().min(1).max(200),
  /** The events the job runs for: only these, so never a push to the target. */
  runsFor: z.array(z.enum(['pull_request', 'pull_request_target', 'workflow_dispatch'])).min(1).max(2),
  excludedEvent: z.literal('pull_request').optional(),
  statusContext: z.string().min(1).max(200).optional(),
});
/** At most this many external checks in one result. */
export const EXTERNAL_CHECKS_MAX = 40;
/**
 * At most this many external checks in a finish result (finish-recovery). When the best retry needs more readings
 * than this (retryReadings), every failure is still recorded and followed, but the finish waits for the owner
 * (FinishSpec.incomplete).
 */
export const FINISH_EXTERNAL_CHECKS_MAX = 120;
/**
 * An external check of one output (Q2), for example a pull request's remote CI job, as an agent read it.
 * Synauta can refresh pending public GitHub jobs. It records where and when each result
 * was read, so the room can tell current results from stale ones.
 */
export const ExternalCheck = z.strictObject({
  /** The output the check is about: its number in the same result's `outputs`, starting at 1. */
  output: z.number().int().min(1).max(8),
  /** The check's name in its system, for example `CI / test (macos, node 26)`. */
  name: text(200),
  /** The system that ran it, for example `GitHub Actions`. */
  system: z.string().trim().min(1).max(100).optional(),
  status: ExternalCheckStatus,
  /** Where the check's run or output can be seen. */
  url: z.url({protocol: /^https?$/}).max(2000).optional(),
  /** The commit the check ran on, when the check has one. */
  revision: z.string().trim().regex(/^[0-9a-f]{7,64}$/i).optional(),
  /** When the agent read the status. */
  observedAt: z.iso.datetime({offset: true}),
  /** What failed, or why the check could not be read: a short summary, no logs. Needed for failing and unavailable checks. */
  summary: z.string().trim().max(500).optional(),
  /** With `not_applicable`, and only then: what the connector read in the check's workflow. An agent leaves it out. */
  applicability: CheckApplicability.optional(),
});
/** How far in the future an observation time may be, for clock differences between computers. */
export const EXTERNAL_CHECK_CLOCK_SKEW_MS = 5 * 60 * 1000;
/**
 * Why a result's external checks do not fit its outputs, or null. Shared by the connector, which tells the
 * agent within its turn, and the server, which checks again.
 */
export function externalChecksProblem(outputs: z.infer<typeof OutputReference>[], checks: z.infer<typeof ExternalCheck>[], now = Date.now()): string | null {
  const seen = new Set<string>();
  for (const c of checks) {
    const at = `check "${c.name}"`;
    const output = outputs[c.output - 1];
    if (!output) return `${at} is about output ${c.output}, but the result lists ${outputs.length} output${outputs.length === 1 ? '' : 's'}: add the output to "outputs" or correct its number`;
    // Names are compared as the room stores them: cleaned, on one line, in any case.
    const key = `${c.output}\u0000${checkNameKey(c.name)}`;
    if (seen.has(key)) return `${at} is listed twice for output ${c.output}`;
    seen.add(key);
    if (Date.parse(c.observedAt) > now + EXTERNAL_CHECK_CLOCK_SKEW_MS) return `${at} was observed in the future: give the time you read its status`;
    if ((c.status === 'failing' || c.status === 'unavailable') && !c.summary) return `${at} is ${c.status}: add a short "summary" of ${c.status === 'failing' ? 'what failed' : 'why it could not be read'}`;
    if (c.url && credentialInUrl(c.url)) return `${at} links to a URL with credentials (a user name, password, or a parameter such as a token, key or signature): link to the check run without them`;
    const applies = applicabilityProblem(output, c);
    if (applies) return `${at} ${applies}`;
    // Full ids are compared exactly; a shortened one is allowed but never matches (its commit is shown as unknown).
    if (c.revision && output.kind === 'commit' && fullCommitId(c.revision) && fullCommitId(output.commit) && fullCommitId(c.revision) !== fullCommitId(output.commit)) return `${at} ran on ${c.revision}, not on the output's commit ${output.commit}: point it at the output it ran on`;
  }
  return null;
}
/** Why a check's `not_applicable` is not shown by its system, or null: never a guess from a missing result (check-applicability). */
function applicabilityProblem(output: z.infer<typeof OutputReference>, c: z.infer<typeof ExternalCheck>): string | null {
  const a = c.applicability;
  if (c.status !== 'not_applicable') return a ? 'has "applicability", which is only for the status "not_applicable"' : null;
  if (!a) return 'is not_applicable, but the connector did not read that from its workflow: report "unavailable" when you only see no result';
  if (c.url) return 'is not_applicable but links to a run in "url": a check that ran is reported with its result';
  if (!c.revision || !checkCommit(output, c).ran) return 'is not_applicable: name the full commit id in "revision"';
  if (!c.system || checkNameKey(c.system) !== checkNameKey(GITHUB_ACTIONS)) return `is not_applicable, which can be shown only for checks of ${GITHUB_ACTIONS}: report "unavailable" for another system`;
  if (a.excludedEvent) {
    if (output.kind !== 'pull_request' || a.statusContext || a.runsFor.some(e => e !== 'workflow_dispatch')) return 'does not show a manual-only job on a pull request';
  } else if (a.runsFor.includes('workflow_dispatch')) return 'does not show a pull-request-only check';
  if (a.statusContext) return a.statusContext === c.name ? null : 'names a different commit status';
  if (!jobHasCheck(a.job, c.name)) return `is not_applicable, but the workflow's job "${a.job}" is another check`;
  return null;
}
/** Query or fragment parameter names that carry credentials in links. */
const CREDENTIAL_PARAM = /token|secret|passw|pwd|credential|signature|api[-_]?key|apikey|auth(?!or)|session|jwt|^key$|^sig$|^code$|^access[-_]?key/i;
/**
 * Whether a link carries credentials: a user name or password, or a query or fragment parameter that names a
 * token, key, signature, password or session. Agents copy links from tools that sometimes sign them.
 */
export function credentialInUrl(url: string): boolean {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return false; }
  if (parsed.username || parsed.password) return true;
  const names = [...parsed.searchParams.keys(), ...new URLSearchParams(parsed.hash.replace(/^#/, '')).keys()];
  return names.some(n => CREDENTIAL_PARAM.test(n));
}
/**
 * The full commit a check ran on, or null, and whether its commit is unknown (Q2). Commits match by full id
 * only: a commit output's own full id, or the check's `revision` when it is a full id and agrees with it. A
 * commit output named by a shortened id, or a `revision` that is a shortened id (or contradicts the output),
 * leaves the commit unknown. A check without a `revision` on a pull request, link or branch has no commit.
 */
export function checkCommit(output: z.infer<typeof OutputReference>, check: {revision?: string | undefined}): {ran: string | null; unknown: boolean} {
  const own = output.kind === 'commit' ? fullCommitId(output.commit) : null;
  if (output.kind === 'commit' && !own) return {ran: null, unknown: true};
  if (check.revision === undefined) return {ran: own, unknown: false};
  const revision = fullCommitId(check.revision);
  if (!revision || (own && revision !== own)) return {ran: null, unknown: true};
  return {ran: revision, unknown: false};
}
/** Whether a check is required (Q2): every check is, unless the owner named it as not required. */
export function checkRequired(name: string, notRequired: readonly string[]): boolean {
  const key = checkNameKey(name);
  return !notRequired.some(n => checkNameKey(n) === key);
}
/** A required check reported failing on one of the item's outputs, as a reviewer's turn receives it (Q2). */
export const KnownFailingCheck = z.strictObject({
  outputKey: z.string().max(2400), name: z.string().max(200), observedAt: z.iso.datetime({offset: true}),
  reportedBy: z.enum(['maker', 'reviewer']), round: z.number().int(),
  /** The full commit the failing report ran on: only a reading of the same commit reads it again. */
  revision: z.string().max(64).nullable().default(null),
});
/**
 * Why a verdict cannot approve because of external checks, or null (Q2). An approval is refused while a required
 * check is known to fail: failing in the verdict itself, or reported failing before (`known`) and not reported
 * again by the verdict with an observation at least as recent. Shared by the connector and the server.
 */
export function approvalChecksProblem(result: {verdict: 'approve' | 'changes_requested'; outputs: z.infer<typeof OutputReference>[]; externalChecks?: z.infer<typeof ExternalCheck>[] | undefined},
  known: z.infer<typeof KnownFailingCheck>[], notRequired: readonly string[]): string | null {
  if (result.verdict !== 'approve') return null;
  const checks = result.externalChecks ?? [];
  for (const c of checks) {
    const output = result.outputs[c.output - 1];
    if (c.status === 'failing' && output && checkRequired(c.name, notRequired) && !checkCommit(output, c).unknown)
      return `required check "${c.name}" is failing on output ${c.output}: request changes, or report a passing rerun before approving`;
  }
  for (const k of known) {
    if (!checkRequired(k.name, notRequired)) continue;
    const again = checks.find(c => {
      const output = result.outputs[c.output - 1];
      const commit = output ? checkCommit(output, c) : null;
      // A reading of another commit is not a reading of the failing one: the delivered commit must be read again.
      return output && commit && outputIdentity(output) === k.outputKey && checkNameKey(c.name) === checkNameKey(k.name) && !commit.unknown
        && (!k.revision || commit.ran === k.revision) && Date.parse(c.observedAt) >= Date.parse(k.observedAt);
    });
    if (!again) return `required check "${k.name}" was reported failing by the ${k.reportedBy} in round ${k.round}${k.revision ? ` on commit ${k.revision}` : ''}: request changes, or read the check again${k.revision ? ' on that commit' : ''} and report it in "externalChecks" with its current status`;
  }
  return null;
}
export const Finding = z.strictObject({
  severity: z.enum(['high', 'medium', 'low']),
  location: z.string().trim().max(500).default(''),
  description: text(4000),
  /** Marked by the reviewer when the same finding was raised in the previous round. */
  repeated: z.boolean().default(false),
});
/**
 * A briefing for the owner (P6), in the room's briefing language and in terms of the brief,
 * not files and code. Technical detail stays in the rest of the result.
 */
export const Briefing = z.strictObject({
  /** What was done and what it means for the owner. */
  done: text(2000),
  /** Problems, risks and what was not checked. */
  problems: text(2000),
  /** What the owner needs to do now, with the choices available. */
  decision: text(2000),
  /** What happens after that decision. */
  next: text(2000),
});
const briefing = Briefing.optional();
/** At most this many items in one split. */
export const SPLIT_MAX_ITEMS = 10;
/**
 * An item proposed by a planner, or by a maker splitting its item (P1). Roles are room handles.
 * A maker and one reviewer make a "make and review" item; no maker and one or two reviewers a "review" item.
 */
export const ProposedItem = z.strictObject({
  /** A short name for the item within the proposal, used by `dependsOn`. */
  key: z.string().trim().regex(/^[A-Za-z0-9_-]{1,40}$/),
  title: text(200),
  brief: text(8000),
  acceptance: z.array(text(1000)).max(20).default([]),
  maker: z.preprocess(v => typeof v === 'string' ? v.replace(/^@/, '') : v, Handle.nullable()).default(null),
  reviewers: z.array(z.preprocess(v => typeof v === 'string' ? v.replace(/^@/, '') : v, Handle)).min(1).max(2),
  /** Whether the maker should propose a plan for the owner to approve before the work. */
  planFirst: z.boolean().default(false),
  finishInstruction: z.string().trim().max(2000).nullable().default(null),
  /** Where the finish integrates the accepted result (Q2), for example `{"kind": "repository", "repository": "example/app", "branch": "next"}`. */
  finishTarget: FinishTarget.nullable().default(null),
  /** A milestone: what the owner can try once this item is accepted; only waitForMe pauses new plans. */
  milestone: z.string().trim().max(1000).nullable().optional(), waitForMe: z.boolean().optional(),
  /** Keys of other proposed items, or ids of the plan's existing items, that must be accepted first. */
  dependsOn: z.array(z.string().trim().min(1).max(64)).max(40).default([]),
  /** Whether the item may run beside others instead of waiting its turn in order. */
  independent: z.boolean().default(false),
});
/** How far ahead a sign-in request may expire (tool-sign-in): device and browser codes are short-lived. */
export const SIGN_IN_MAX_SECONDS = 3600;
/**
 * A sign-in an agent's own tool needs from the owner. A personal link travels only in the
 * issuance result. Otherwise what the tool shows in public: its sign-in
 * page, the one-time code to enter there, and when that code expires. For a tool with no remote flow, the command to
 * run, and Synauta names the computer. The credential the tool receives stays with the tool on the agent's computer.
 * The shape is checked here; `signInProblem` checks the content as an agent submits it.
 */
export const SignInRequest = z.strictObject({
  /** The tool that needs the sign-in, for example "gh" or the agent harness. */
  tool: text(100),
  /** device: a page and a code to enter there; browser: a page to sign in on; command: no remote flow, a command to run. */
  flow: z.enum(['device', 'browser', 'command', 'link']),
  account: text(160).optional(),
  remaining: z.int().min(0).max(999).optional(),
  choice: text(300).optional(),
  deferred: z.literal(true).optional(),
  url: z.string().trim().max(16384).optional(),
  code: z.string().trim().max(32).optional(),
  expiresAt: z.iso.datetime({offset: true}).optional(),
  /** For flow "command": the exact command to run on the computer. */
  command: z.string().trim().max(300).optional(),
  instructions: z.string().trim().max(1000).default(''),
  /** The agent's computer, as Synauta knows it. Synauta fills it in; an agent's value is replaced. */
  computer: z.string().max(200).optional(),
});
export type SignInRequestInput = z.infer<typeof SignInRequest>;
/** Query parameters a sign-in page may carry: the code itself and harmless display hints. Anything else is refused. */
const SIGN_IN_PARAMS = /^(?:user_code|usercode|code_hint|otp_hint|hl|lang|locale)$/i;
/** A short code as a tool shows it. */
const SIGN_IN_CODE = /^[A-Za-z0-9-]{4,32}$/;
/** Text shaped like a credential: a private key, a bearer token, a known key prefix, a key=value secret or a JWT. */
function secretText(value: string): boolean {
  return /-----BEGIN [^-]*PRIVATE KEY-----/.test(value) || /Bearer\s+\S+/i.test(value) || /(?:^|[^A-Za-z0-9])(?:sk-|gh[pousr]_|github_pat_|npm_)[A-Za-z0-9_-]{8,}/.test(value)
    || /(?:api[_-]?key|token|secret|password)\s*[:=]\s*\S/i.test(value) || /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/.test(value);
}
/** The same, or a long unbroken token. */
const tokenText = (value: string) => secretText(value) || /[A-Za-z0-9+_=-]{40,}/.test(value);
/** Text that may be a credential or a local path: what the room's public text removes, or text shaped like a credential. */
function credentialText(value: string): boolean {
  if (!value) return false;
  return tokenText(value) || publicText(value, 10000) !== [...value].map(ch => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? ' ' : ch).join('').trim();
}
/** Why a sign-in page's address carries more than a public page and a short code, or null: every decoded part is checked. */
function signInUrlProblem(raw: string): string | null {
  let url: URL;
  try { url = new URL(raw); } catch { return '"url" is not a URL'; }
  if (url.protocol !== 'https:') return '"url" must be an https address';
  if (url.username || url.password) return '"url" must not carry a user name or password';
  if (url.hash) return '"url" must not carry a fragment';
  if (credentialInUrl(raw) || [...url.searchParams.keys()].some(k => !SIGN_IN_PARAMS.test(k))) return '"url" may only carry the user code in its query (such as user_code): give the public sign-in page without other parameters';
  const decode = (v: string) => { try { return decodeURIComponent(v); } catch { return v; } };
  const parts = [url.hostname, ...url.pathname.split('/').map(decode)];
  if (parts.some(p => tokenText(p))) return '"url" looks like it carries a credential in its path: give the public sign-in page';
  for (const [k, v] of url.searchParams) if (!(/^(?:user_?code)$/i.test(k) ? SIGN_IN_CODE : /^[A-Za-z0-9_-]{1,32}$/).test(v) || tokenText(v)) return `"url" carries a value in "${k}" that is not a short code: give the public sign-in page with the user code only`;
  return null;
}
// Check the entire result before negotiating fields away or recording anything.
export function signInFallbackProblem(result: TurnResultInput): string | null {
  return result.type !== 'sign_in' && /https?:|www\.|%2f/i.test(JSON.stringify(result))
    ? 'Remove all web links and submit again. Only signIn.url may carry the sign-in link.'
    : null;
}
// Sign-in requests use options such as token_usage and authuser. Match whole
// names here, leaving the stricter public-output policy in credentialInUrl.
const LINK_CREDENTIAL = /^(?:(?:access|refresh|id|auth|bearer)?[-_]?token|password|passwd|pwd|passphrase|(?:client[-_]?)?secret|(?:api|access)[-_]?key|key|authorization|credential|signature|sig|jwt)$/i;
// A personal authorization URL can include a long state, challenge or ticket.
// Do not echo any part of the input in validation errors.
export function personalLinkProblem(raw: string): string | null {
  const invalid = 'Use a public HTTPS sign-in link without credentials.';
  if (!/^https:\/\/[^/\\?#@]+(?:[/?#]|$)/i.test(raw) || /[\s\\]/.test(raw)) return invalid;
  let url: URL;
  try { url = new URL(raw); } catch { return invalid; }
  const host = url.hostname.replace(/\.$/, '');
  if (url.username || url.password || !host.includes('.') || host.includes(':') ||
    /(?:^|\.)(?:localhost|local|internal|lan|home|home\.arpa|localdomain|intranet|onion|nip\.io|sslip\.io|lvh\.me|localtest\.me|\d+)$/i.test(host)) return invalid;
  for (const params of [url.searchParams, new URLSearchParams(url.hash.slice(1))]) {
    for (const [name, value] of params) {
      // Some tools request a code with a boolean flag. Never accept the returned code.
      if (LINK_CREDENTIAL.test(name) || (/^code$/i.test(name) && !/^(true|false)$/i.test(value))) return invalid;
    }
  }
  let value = raw;
  for (let depth = 0; depth < 5; depth++) {
    if (/(?:^|[^\w])(?:password|passwd|pwd|passphrase|(?:access|refresh|id|auth|bearer)?[_-]?token|api[_-]?key|client[_-]?secret|authorization)\s*[\s=:/]|Bearer[+\s]+|(?:^|[^\w])(?:sk-|gh[pousr]_|github_pat_|npm_)[\w-]{8,}|\beyJ[\w-]{8,}\.[\w-]{8,}|\/\/[^/?#\s]*@/i.test(value)) return invalid;
    if (!/%[a-f0-9]{2}/i.test(value)) return null;
    try { value = decodeURIComponent(value); } catch { return invalid; }
  }
  return invalid;
}

/** Words that turn a sentence into a warning rather than a request ("never post the code in the room"). */
const NEGATED = /\b(?:never|not|don't|dont|do not|no)\b|不要|切勿|请勿|别|不能|勿|禁止/i;
const SECRET_EN = '(?:password|passcode|passphrase|pin|code|verification code|one[- ]time (?:code|password)|otp|2fa|two[- ]factor(?: code)?|mfa(?: code)?|token|secret|recovery code)s?';
const SEND_EN = '(?:paste|post|send|share|type|put|write|enter|give|tell|provide|submit|drop|leave|add|include)';
const PLACE_EN = '(?:room|chat|thread|conversation|message|comment|note|reply|answer|synauta)';
const GAP = '[^,;:]{0,40}?';
const ASKS_EN = [
  new RegExp(`\\b${SEND_EN}\\b${GAP}\\b${SECRET_EN}\\b${GAP}\\b(?:in|into|to|on|as|via|through|with)\\b${GAP}\\b${PLACE_EN}\\b`, 'i'),
  new RegExp(`\\b(?:in|into|to|on|via)\\b${GAP}\\b${PLACE_EN}\\b${GAP}\\b${SEND_EN}\\b${GAP}\\b${SECRET_EN}\\b`, 'i'),
  new RegExp(`\\b(?:reply|respond|answer|message|comment)\\b${GAP}\\b(?:with|using)\\b${GAP}\\b${SECRET_EN}\\b`, 'i'),
];
const SECRET_ZH = '(?:验证码|密码|口令|代码|令牌|动态码|校验码|授权码|一次性码)';
const PLACE_ZH = '(?:房间|聊天|对话|这里|此处|评论|消息|回复)';
const SEND_ZH = '(?:发|贴|粘贴|输入|填|回复|提供|告诉|写|留|提交)';
const GAP_ZH = '[^，；：,;:]{0,15}?';
const ASKS_ZH = [new RegExp(`${PLACE_ZH}${GAP_ZH}${SEND_ZH}${GAP_ZH}${SECRET_ZH}`), new RegExp(`${SEND_ZH}${GAP_ZH}${SECRET_ZH}${GAP_ZH}${PLACE_ZH}`), new RegExp(`${SECRET_ZH}${GAP_ZH}${SEND_ZH}${GAP_ZH}${PLACE_ZH}`)];
/** Whether text asks the owner to put a password, code or other secret in the room, in English or Chinese. Warnings do not count. */
export function asksForSecret(text: string): boolean {
  return text.split(/[.!?。！？\n]+/).some(sentence => !NEGATED.test(sentence) && [...ASKS_EN, ...ASKS_ZH].some(p => p.test(sentence)));
}
/**
 * Why a sign-in request cannot be shown to the owner, or null (tool-sign-in). Shared by the connector, which tells the
 * agent within its turn, and the server, which checks again before storing it.
 */
export function signInProblem(r: SignInRequestInput, now = Date.now()): string | null {
  if (r.flow !== 'link' && (r.account !== undefined || r.choice !== undefined || r.remaining !== undefined || (r.url?.length ?? 0) > 2000))
    return 'Only a personal link uses account, remaining, choice or a long URL.';
  if (r.flow === 'link') {
    if (!r.deferred && (!r.account || !r.choice || r.remaining === undefined)) return 'Give account, remaining and choice for this link.';
    if (r.code !== undefined || r.command !== undefined) return 'A link has no code or command.';
    for (const value of [r.account, r.choice, r.tool, r.instructions]) {
      if (value && (/https?:|www\.|%2f/i.test(value) || credentialText(value) || asksForSecret(value))) return 'Give plain sign-in directions without links or credentials.';
    }
  }
  if (r.deferred) {
    if (r.flow === 'command' || r.url !== undefined || r.code !== undefined || r.command !== undefined || r.expiresAt !== undefined)
      return 'a deferred sign-in gives the tool and remote flow only, without a command, page, code or expiry';
  } else if (r.flow === 'command') {
    if (!r.command) return 'a "command" sign-in gives the exact command to run in "command"';
    if (/[\r\n]/.test(r.command)) return '"command" is one line';
    if (r.url || r.code) return 'a "command" sign-in has no "url" or "code": use flow "device" or "browser" for a sign-in page';
  } else {
    if (!r.url) return `a "${r.flow}" sign-in gives the tool's sign-in page in "url"`;
    const url = r.flow === 'link' ? personalLinkProblem(r.url) : signInUrlProblem(r.url);
    if (url) return url;
    if (r.flow === 'device' && !r.code) return 'a "device" sign-in gives the code to enter in "code"';
    if (r.code && !SIGN_IN_CODE.test(r.code)) return '"code" is the short code the tool shows: 4 to 32 letters, digits or dashes';
    if (r.command) return '"command" is only for flow "command"';
    if (!r.expiresAt) return `a "${r.flow}" sign-in says when its code or page expires in "expiresAt"`;
    const at = Date.parse(r.expiresAt);
    if (at <= now) return '"expiresAt" has passed: start the sign-in again and report the new code';
    if (at > now + SIGN_IN_MAX_SECONDS * 1000) return `"expiresAt" is at most ${SIGN_IN_MAX_SECONDS / 60} minutes ahead`;
  }
  for (const [field, value] of [['tool', r.tool], ['code', r.code ?? ''], ['command', r.command ?? ''], ['instructions', r.instructions]] as const)
    if (credentialText(value)) return `"${field}" looks like it carries a credential or a local path: report only what the tool shows in public`;
  for (const [field, value] of [['tool', r.tool], ['command', r.command ?? ''], ['instructions', r.instructions]] as const)
    if (asksForSecret(value)) return `"${field}" must not ask the owner to put a password, code or other secret in the room`;
  return null;
}
/**
 * Why a whole sign-in result cannot be stored or shown, or null (tool-sign-in): the request, and every part of the
 * briefing, which the room posts as a message.
 */
export function signInResultProblem(result: {suggestion?: {text: string} | undefined; signIn: SignInRequestInput; briefing?: Partial<Record<string, string>> | undefined}, now = Date.now()): string | null {
  if (result.signIn.flow === 'link' && (result.suggestion || Object.values(result.briefing ?? {}).some(v => /https?:|www\.|%2f/i.test(v ?? ''))))
    return 'Keep personal links only in signIn.url and omit suggestions.';
  const request = signInProblem(result.signIn, now);
  if (request) return request;
  for (const [part, value] of Object.entries(result.briefing ?? {})) {
    if (!value) continue;
    if (credentialText(value)) return `"briefing.${part}" looks like it carries a credential or a local path: describe the sign-in without it`;
    if (asksForSecret(value)) return `"briefing.${part}" must not ask the owner to put a password, code or other secret in the room`;
  }
  return null;
}
/** Addresses in a text, with or without "https://". Chinese text and punctuation can follow one without a space. */
const ADDRESS = /(?:https?:\/\/|(?<![\w@./-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?\/)[^\s<>"'`\u3000-\u303f\u3400-\u9fff\uff00-\uffef]*/gi;
const SIGN_IN_WORD = /^(?:log-?in|sign-?in|sso|oauth2?|auth|authorize|authenticate|magic(?:-?link)?|verify|activate|invite)$/i;
/** Where work is reviewed: a repository or branch there may be named "auth". */
const REVIEW_WORD = /^(?:pull|merge_requests|commit|compare|tree|blob|issues|actions|releases)$/;
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
/** A part of a path that names one thing nobody could guess: a UUID, or letters and digits mixed without a break. */
const opaque = (part: string) => !COMMIT_ID.test(part) && (/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(part) || /(?=[a-z]*\d)(?=\d*[a-z])[a-z0-9]{16,}/i.test(part) || tokenText(part));
/**
 * Whether an address in an answer could be a personal link: it carries sign-in data, parameters or an opaque id, or it
 * leads further into a sign-in than its public first page.
 */
function personalLink(raw: string): boolean {
  let url: URL, path: string;
  try { url = new URL(/^https?:/i.test(raw) ? raw : 'https://' + raw); path = decodeURIComponent(url.pathname); } catch { return true; }
  if (url.username || url.password || url.search || url.hash) return true;
  const parts = path.split('/').map(p => p.replace(/[.,;:!)\]]+$/, '')).filter(Boolean);
  if (parts.some(opaque)) return true;
  return parts.length > 0 && url.hostname.split('.').some(label => SIGN_IN_WORD.test(label)) || !parts.some(p => REVIEW_WORD.test(p)) && parts.slice(0, -1).some(p => SIGN_IN_WORD.test(p));
}
/**
 * Why a question or blocker cannot be shown with its ready answers, or null. Shared by the connector, which tells the
 * agent within its turn, and the server, which checks again. Answers are sent to agents, assistants and the room, so a
 * personal link never belongs in them: a tool's sign-in has its own card.
 */
export function readyAnswersProblem(r: ReadyAnswerFields, language: string): string | null {
  const shape = readyAnswersShapeProblem(r, language);
  if (shape) return shape;
  const parts: [string, string][] = [['ask', r.ask ?? ''], ...(r.steps ?? []).map((s, i): [string, string] => [`steps[${i}]`, s]),
    ...(r.answers ?? []).flatMap((a, i): [string, string][] => [[`answers[${i}].label`, a.label], [`answers[${i}].text`, a.text]])];
  for (const [field, value] of parts) {
    if ((value.match(ADDRESS) ?? []).some(personalLink)) return `"${field}" has an address with parameters or a personal link: give a public address without them, and use "sign_in" for a tool's sign-in`;
    if (secretText(value)) return `"${field}" looks like it carries a credential`;
    if (asksForSecret(value)) return `"${field}" must not ask the owner to put a password, code or other secret in the room`;
  }
  return null;
}
/** A result as a connector without `ready-answers` can read it. */
export function withoutAnswers<T extends {type: string}>(result: T): T {
  if (result.type !== 'question' && result.type !== 'blocked') return result;
  const {ask: _ask, steps: _steps, answers: _answers, ...rest} = result as T & ReadyAnswerFields; void _ask; void _steps; void _answers;
  return rest as unknown as T;
}
// Only the turn scheduled by the owner may return short-lived material.
export function signInStageProblem(r: SignInRequestInput, issue: string | undefined, onOpen: boolean) {
  if (r.flow === 'link' && !onOpen) return 'Personal links require sign-in on open.';
  if (!onOpen) return r.deferred ? 'this connector does not support deferred sign-in' : null;
  if (issue) return r.deferred || r.tool !== issue || r.flow === 'command'
    ? 'start the requested tool sign-in now and return its page and expiry, or report why it failed' : null;
  return !r.deferred && r.flow !== 'command' ? 'use deferred: true and omit url, code and expiresAt until the owner opens the card' : null;
}

/** A sign-in request after it ended (tool-sign-in): its code and the page's query are no longer kept. */
export function endedSignIn(r: SignInRequestInput): SignInRequestInput {
  if (r.flow === 'link') return {tool: r.tool, flow: r.flow, instructions: '', ...r.computer ? {computer: r.computer} : {}};
  const {code, ...ended} = r;
  const rest = code ? {...ended, instructions: ended.instructions.split(code).join('[sign-in code]')} : ended;
  if (!rest.url) return rest;
  try { const url = new URL(rest.url); return {...rest, url: `${url.origin}${url.pathname}`}; } catch { const {url: _u, ...other} = rest; void _u; return other; }
}
// A single object keeps a result to one entry, regardless of stage.
const suggestion = z.strictObject({
  kind: z.enum(['decision', 'question']), text: text(1000),
}, {error: 'Use at most one suggestion per turn, a decision or question object.'}).optional();
export const PLAN_QUESTIONS = [
  'Which item covers each part of the goal?',
  'How do you know each item is finished, and can you test it?',
  'Are the dependencies right? What could run at the same time?',
  'Which decisions must the owner make first about architecture, data, experience or cost?',
  'Where is the plan most likely to be wrong, and how early would that show?',
];
/** What the plan's reviewer answers about a change of a running plan. */
export const CHANGE_QUESTIONS = [
  'Does the change do what the request needs, and no more?',
  'Do the changed items, criteria and dependencies still reach the goal?',
  'Is it said correctly whether the change touches the goal, the scope, the total budget or something the owner was promised?',
];
const entries = z.array(text(1000)).max(40);
export const GoalPage = z.strictObject({
  outcomes: z.array(z.strictObject({use: text(1000), deliveredBy: z.array(z.strictObject({
    item: text(40), criterion: z.number().int().min(1).max(20),
  })).min(1).max(80)})).min(1).max(40),
  excluded: entries, decisions: entries, inputs: entries, signIns: entries, authorizations: entries,
  personalTests: entries, commands: entries, time: text(500), cost: text(500),
});
export function goalProblem(result: Extract<TurnResultInput, {type: 'proposal'}>) {
  return result.goalPage ? goalPageProblem(result.goalPage, result.items) : 'Include the goalPage with the items';
}
/** Why a goal page does not fit the items, or null; `only` limits it to what the page says about these keys. */
export function goalPageProblem(page: z.infer<typeof GoalPage>, items: {key: string; acceptance: string[]}[], only?: Set<string>) {
  for (const outcome of page.outcomes) for (const ref of outcome.deliveredBy) {
    if (only && !only.has(ref.item)) continue;
    const item = items.find(i => i.key === ref.item);
    if (!item) return `Unknown item "${ref.item}" for "${outcome.use}"`;
    if (item.acceptance.length < ref.criterion) return `Missing criterion ${ref.criterion} on "${ref.item}"`;
  }
  return null;
}
export function planReviewProblem(result: Extract<TurnResultInput, {type: 'verdict'}>, questions = PLAN_QUESTIONS.length) {
  return criteriaProblem(result.criteria ?? [], questions, result.verdict)
    ?? (result.criteria?.some(c => c.status === 'not_checked' || !c.evidence) ? 'Answer each question in reason and cite its evidence in evidence' : null);
}
/** An item of the plan as an agent names it: its id, code or key. */
const itemName = text(64);
/** An agent's request to change the running plan, beside any result of its turn. */
export const PlanChangeRequest = z.strictObject({
  reason: text(4000), items: z.array(itemName).max(20).default([]),
  /** What is new since the same request was refused. */
  evidence: text(4000).optional(), affectsGoal: z.boolean().optional(),
});
const planChange = PlanChangeRequest.optional();
/**
 * Why a plan's lead is woken (C5): an item stopped and no rule applies, it stopped again after a rule, several
 * items wait at once, or the plan has used LEAD_BUDGET_SHARE of its time or cost.
 */
export const LeadReason = z.enum(['stopped', 'stopped_again', 'items_together', 'budget']);
export const LEAD_BUDGET_SHARE = 0.8;
/**
 * What a lead may change about how the work runs (C5): who takes a role of an item, a waiting turn run again,
 * more time for an item within the plan's total, or an item that runs beside the others.
 */
export const LeadAdjust = z.discriminatedUnion('kind', [
  z.strictObject({kind: z.literal('assign'), itemId: EntityId, role: z.enum(['maker', 'reviewer']), handle: Handle, previous: Handle.optional()}),
  z.strictObject({kind: z.literal('retry'), itemId: EntityId}),
  z.strictObject({kind: z.literal('more_time'), itemId: EntityId, minutes: z.number().int().min(1).max(600)}),
  z.strictObject({kind: z.literal('beside'), itemId: EntityId}),
]);
/** What a change of a running plan does. Fields left out stay as they are. */
export const PlanChange = z.strictObject({
  /** The version of the plan the change was written for. */
  baseVersion: z.number().int().min(1), summary: text(4000),
  add: z.array(ProposedItem).max(20).default([]),
  update: z.array(z.strictObject({item: itemName, title: text(200).optional(), brief: text(8000).optional(), acceptance: z.array(text(1000)).max(20).optional(), dependsOn: z.array(itemName).max(40).optional()})).max(20).default([]),
  remove: z.array(itemName).max(20).default([]),
  split: z.array(z.strictObject({item: itemName, into: z.array(ProposedItem).min(2).max(SPLIT_MAX_ITEMS)})).max(5).default([]),
  goal: text(20000).optional(), goalPage: GoalPage.optional(),
  limits: z.strictObject({seconds: z.number().int().min(60).optional(), costUsd: z.number().min(0).nullable().optional()}).optional(),
  affectsGoal: z.boolean().optional(),
});

export const TurnResult = z.discriminatedUnion('type', [
  z.strictObject({type: z.literal('plan'), plan: text(20000), planChange, briefing, suggestion}),
  z.strictObject({type: z.literal('ready_for_review'), summary: text(20000), checks: z.string().trim().max(20000).default(''), outputs: z.array(OutputReference).max(8).default([]),
    /**
     * The outputs' external checks, from connectors with `external-checks` (Q2). At most EXTERNAL_CHECKS_MAX, except in a
     * finish, which may report up to FINISH_EXTERNAL_CHECKS_MAX (finish-recovery).
     */
    externalChecks: z.array(ExternalCheck).max(FINISH_EXTERNAL_CHECKS_MAX).optional(),
    /** In a finish with a target: what was integrated where, from connectors with `finish-integration` (Q2). */
    integration: FinishIntegration.optional(),
    /** For work whose finish is a release: how the previous version is restored, from connectors with `release-restore` (C1). */
    restore: text(2000).optional(), planChange, briefing, suggestion}),
  z.strictObject({type: z.literal('verdict'), verdict: z.enum(['approve', 'changes_requested']), summary: text(20000), findings: z.array(Finding).max(50).default([]), outputs: z.array(OutputReference).max(8).default([]),
    /** A status and reason for every acceptance criterion, from connectors with `criteria-status` (P2). */
    criteria: z.array(CriterionCheck).max(20).optional(),
    /** The outputs' external checks, from connectors with `external-checks` (Q2). */
    externalChecks: z.array(ExternalCheck).max(EXTERNAL_CHECKS_MAX).optional(),
    /** On a plan change: the reviewer says that it changes the goal, so the owner decides. */
    affectsGoal: z.boolean().optional(), planChange, briefing, suggestion})
    .refine(v => v.verdict === 'approve' || v.findings.length > 0, 'Requested changes need at least one finding'),
  z.strictObject({type: z.literal('blocked'), reason: text(4000), needed: text(4000),
    /** In a finish with a target: what stopped the integration, from connectors with `finish-recovery`. */
    finishProblem: FinishProblem.optional(), ...readyAnswerFields, planChange, briefing, suggestion}),
  z.strictObject({type: z.literal('question'), question: text(4000), options: z.array(text(500)).max(8).default([]), ...readyAnswerFields, briefing, suggestion}),
  /** A sign-in an agent's own tool needs from the owner (tool-sign-in): the item waits; the owner's confirmation resumes the same work. */
  z.strictObject({type: z.literal('sign_in'), signIn: SignInRequest, briefing, suggestion}),
  /** A planner's proposed items for a work plan, in order, with a briefing for the owner (P1). */
  z.strictObject({type: z.literal('proposal'), goalPage: GoalPage.optional(), summary: z.string().trim().max(4000).default(''), items: z.array(ProposedItem).min(1).max(40), briefing, suggestion}),
  /** A change of a running plan, for its reviewer. */
  z.strictObject({type: z.literal('change'), ...PlanChange.shape, briefing, suggestion}),
  /** The plan maker or reviewer refuses the change that was asked for. */
  z.strictObject({type: z.literal('change_refused'), reason: text(4000), recommendation: text(2000), briefing, suggestion}),
  /** A maker's proposal to replace its plan item with smaller items (P1). */
  z.strictObject({type: z.literal('split'), reason: text(4000), items: z.array(ProposedItem).min(2).max(SPLIT_MAX_ITEMS), briefing, suggestion}),
  /**
   * A plan lead's turn (C5): what it found, and how the work runs from now. A plan change is asked for with
   * planChange, a decision of the owner with a question result.
   */
  z.strictObject({type: z.literal('lead'), summary: text(8000), adjust: z.array(LeadAdjust).max(10).default([]), planChange, briefing, suggestion}),
]);
/**
 * Result types that only connectors with the `work-planning` feature know. They always need a briefing:
 * the schema leaves it optional only so earlier results can reach agents without it.
 */
export const PLANNING_RESULTS = ['proposal', 'split'] as const;
/** Result types that only connectors with the `plan-changes` feature know. */
export const CHANGE_RESULTS = ['change', 'change_refused'] as const;
/** Result types that only connectors with the `plan-lead` feature know (P10). */
export const LEAD_RESULTS = ['lead'] as const;

/** A room participant as a planner sees it: who can take a role in proposed items. */
export const PlanningParticipant = z.strictObject({handle: z.string().max(40), name: z.string().max(100), agent: z.boolean(), canWork: z.boolean()});
/**
 * Why a proposal or split cannot be applied, or null. Shared by the connector, which tells the
 * agent within its turn, and the server, which checks again before applying it.
 */
export function proposalProblem(items: z.infer<typeof ProposedItem>[], context: {participants: z.infer<typeof PlanningParticipant>[]; existing?: string[]; room?: number}): string | null {
  const keys = new Set<string>(), existing = new Set(context.existing ?? []);
  if (context.room !== undefined && items.length > context.room) return `too many items: the plan has room for ${context.room} more`;
  for (const item of items) {
    if (keys.has(item.key) || existing.has(item.key)) return `duplicate key "${item.key}"`;
    keys.add(item.key);
  }
  const role = (handle: string) => {
    const p = context.participants.find(x => x.handle === handle);
    return !p ? `unknown participant @${handle}` : !p.canWork ? `@${handle} cannot take work roles in this room` : null;
  };
  for (const item of items) {
    const at = `item "${item.key}"`;
    if (new Set(item.reviewers).size !== item.reviewers.length) return `${at}: duplicate reviewer`;
    if (item.maker) {
      if (item.reviewers.length !== 1) return `${at}: an item with a maker needs exactly one reviewer`;
      if (item.reviewers.includes(item.maker)) return `${at}: the maker cannot also review`;
    } else if (item.planFirst || item.finishInstruction || item.finishTarget) return `${at}: an item without a maker is a review and takes no plan gate or finish instruction`;
    if (item.finishTarget && !item.finishInstruction) return `${at}: a finish target needs a finish instruction`;
    for (const handle of [...item.maker ? [item.maker] : [], ...item.reviewers]) { const problem = role(handle); if (problem) return `${at}: ${problem}`; }
    for (const dep of item.dependsOn) {
      if (dep === item.key) return `${at}: depends on itself`;
      if (!keys.has(dep) && !existing.has(dep)) return `${at}: depends on unknown item "${dep}"`;
    }
  }
  const cycle = dependencyCycle(items.map(i => ({id: i.key, dependsOn: i.dependsOn})));
  return cycle ? `circular dependency: ${cycle.join(' -> ')}` : null;
}
/** A dependency cycle among items, as the ids along it, or null. Unknown ids are ignored. */
export function dependencyCycle(items: {id: string; dependsOn: string[]}[]): string[] | null {
  const deps = new Map(items.map(i => [i.id, i.dependsOn])), state = new Map<string, 'open' | 'done'>(), path: string[] = [];
  const visit = (id: string): string[] | null => {
    if (state.get(id) === 'done' || !deps.has(id)) return null;
    if (state.get(id) === 'open') return [...path.slice(path.indexOf(id)), id];
    state.set(id, 'open'); path.push(id);
    for (const dep of deps.get(id)!) { const found = visit(dep); if (found) return found; }
    path.pop(); state.set(id, 'done');
    return null;
  };
  for (const i of items) { const found = visit(i.id); if (found) return found; }
  return null;
}
/**
 * Whether a result needs a briefing: every result that can stop the item for the owner.
 * A maker's `ready_for_review` in the make stage goes to the reviewer and does not.
 * Every verdict does: an approval goes to the owner, and a repeated finding or a used-up
 * round limit can also stop the item after a request for changes.
 */
export function briefingRequired(stage: z.infer<typeof WorkStage>, type: z.infer<typeof TurnResult>['type']): boolean {
  return type !== 'ready_for_review' || stage === 'finish';
}
/** A turn result without its briefing: what agents receive as earlier results. */
export function withoutBriefing<T extends {briefing?: unknown}>(result: T): Omit<T, 'briefing'> {
  const {briefing: _briefing, ...rest} = result; void _briefing;
  return rest;
}
/**
 * A result as an agent whose connector lacks `criteria-status` can read it (P2): an older connector's strict
 * schema knows neither criteria nor the newer output kinds.
 */
export function withoutOutcomes(result: z.infer<typeof TurnResult>): z.infer<typeof TurnResult> {
  if (result.type !== 'verdict' && result.type !== 'ready_for_review') return result;
  // Filtering outputs renumbers them, so external checks, which need a newer connector anyway, go too.
  const stripped = withoutExternalChecks(result) as typeof result;
  const outputs = stripped.outputs.filter(o => !(OUTCOME_OUTPUT_KINDS as readonly string[]).includes(o.kind));
  if (stripped.type === 'ready_for_review') return {...stripped, outputs};
  const {criteria: _criteria, ...rest} = stripped; void _criteria;
  return {...rest, outputs};
}
/** A result as an agent whose connector lacks `external-checks` can read it (Q2): without external checks. */
export function withoutExternalChecks(result: z.infer<typeof TurnResult>): z.infer<typeof TurnResult> {
  if ((result.type !== 'verdict' && result.type !== 'ready_for_review') || !('externalChecks' in result)) return result;
  const {externalChecks: _checks, ...rest} = result; void _checks;
  return rest;
}
/** A result as an agent whose connector lacks `check-applicability` can read it: such a check could not be read. */
export function withoutApplicability(result: z.infer<typeof TurnResult>): z.infer<typeof TurnResult> {
  if ((result.type !== 'verdict' && result.type !== 'ready_for_review') || !result.externalChecks?.some(c => c.status === 'not_applicable')) return result;
  return {...result, externalChecks: result.externalChecks.map(({applicability, ...c}) => applicability ? {...c, status: 'unavailable' as const, summary: 'Its system does not run it for this commit.'} : c)};
}
/** A result as an agent or server without `finish-integration` can read it (Q2): without an integration. */
export function withoutIntegration(result: z.infer<typeof TurnResult>): z.infer<typeof TurnResult> {
  if (result.type !== 'ready_for_review' || !('integration' in result)) return result;
  const {integration: _integration, ...rest} = result; void _integration;
  return rest;
}
/** A result as an agent or server without `finish-recovery` can read it: no finish problem, no reconciled flag. */
export function withoutFinishRecovery(result: z.infer<typeof TurnResult>): z.infer<typeof TurnResult> {
  if (result.type === 'blocked' && 'finishProblem' in result) { const {finishProblem: _p, ...rest} = result; void _p; return rest; }
  if (result.type !== 'ready_for_review') return result;
  // An older connector takes at most EXTERNAL_CHECKS_MAX checks per result: failing and pending first.
  const order = {failing: 0, cancelled: 1, unavailable: 2, pending: 3, not_applicable: 4, passing: 5} as const;
  const checks = (result.externalChecks?.length ?? 0) > EXTERNAL_CHECKS_MAX ? {externalChecks: [...result.externalChecks!].sort((a, b) => order[a.status] - order[b.status]).slice(0, EXTERNAL_CHECKS_MAX)} : {};
  if (result.integration && 'reconciled' in result.integration) { const {reconciled: _r, ...integration} = result.integration; void _r; return {...result, ...checks, integration}; }
  return {...result, ...checks};
}
/** A result as an agent without `plan-changes` can read it. */
export function withoutPlanChange<T extends {type: string}>(result: T): T {
  const {planChange: _change, affectsGoal: _goal, ...rest} = result as T & {planChange?: unknown; affectsGoal?: unknown}; void _change; void _goal;
  return rest as unknown as T;
}
/**
 * Whether a reading of a finish result was taken on its integrated commit (finish-recovery): it names, by number, an
 * output that is that commit on the target branch of the target repository, and any commit it names is that commit.
 */
export function readingOnIntegration(result: {outputs: z.infer<typeof OutputReference>[]}, target: FinishTargetInput, integratedRevision: string, reading: {output: number; revision?: string | undefined}) {
  return readingCommit(result, target, reading) === integratedRevision;
}
/**
 * The commit on the target branch a reading of a finish result was taken on, or null (finish-recovery): the output it
 * names by number is a commit on the target branch of the target repository, by full id, and any commit it names is that commit.
 */
export function readingCommit(result: {outputs: z.infer<typeof OutputReference>[]}, target: FinishTargetInput, reading: {output: number; revision?: string | undefined}): string | null {
  const o = result.outputs[reading.output - 1];
  if (!o || o.kind !== 'commit' || o.repository.toLowerCase() !== target.repository.toLowerCase() || o.branch !== target.branch || !FULL_COMMIT.test(o.commit)) return null;
  const commit = o.commit.toLowerCase();
  return !reading.revision || reading.revision.toLowerCase() === commit ? commit : null;
}
/** A briefing as stored and shown: who wrote it, and in which language. */
export const StoredBriefing = Briefing.extend({
  // Stored parts may combine several reviewers' briefings, so they can be longer than one agent's.
  done: z.string().max(12000), problems: z.string().max(12000), decision: z.string().max(12000), next: z.string().max(12000),
  /** `agent`: written by the maker or reviewer. `system`: built by Synauta from what is known. */
  source: z.enum(['agent', 'system']),
  participantId: EntityId.nullable().default(null),
  /** The room's briefing language when the briefing was made. */
  language: z.string().max(40),
  /** True when Synauta has no built-in text for that language and wrote this system briefing in English. */
  fallback: z.boolean().default(false),
  /** Why the system made it, for example `limit`, `turn_failed` or `legacy_connector`. Null for agent briefings. */
  reason: z.string().max(60).nullable().default(null),
  createdAt: z.iso.datetime(),
});
/** Which results a turn may return at each stage. */
/** What a connector that negotiated `dispatch` receives with a work item turn, in full. */
export const WorkTurnContext = z.strictObject({
  issueSignIn: text(100).optional(),
  itemId: EntityId, turnId: EntityId, title: z.string().max(200), playbook: z.string().max(40),
  stage: WorkStage, role: WorkRole, round: z.number().int().min(1).max(100),
  allowedResults: z.array(z.string().max(40)).max(5),
  brief: z.string().max(20000), acceptance: z.array(z.string().max(500)).max(20), finishInstruction: z.string().max(2000).nullable(),
  notes: z.array(z.string().max(4000)).max(20),
  previous: z.array(z.strictObject({stage: WorkStage, role: WorkRole, round: z.number().int(), result: z.lazy(() => TurnResult)})).max(24),
  carry: z.string().max(8000),
  /** The room's briefing language, for connectors that negotiated `owner-briefing`. */
  briefingLanguage: z.strictObject({tag: z.string().max(40), name: z.string().max(100)}).optional(),
  /**
   * For connectors that negotiated `work-planning`: who can take roles, for a planner's proposal or a
   * maker's split, and for a planner the plan's goal and its items so far (P1).
   */
  planning: z.strictObject({
    goal: z.string().max(20000).default(''),
    participants: z.array(PlanningParticipant).max(64),
    /**
     * The plan's items. Kept items stay; a revision proposes the others again, and a new item with the same
     * key replaces one. Their ids can be used in `dependsOn`; an item a kept or new item depends on stays.
     */
    items: z.array(z.strictObject({id: z.string().max(64), key: z.string().max(40).optional(), title: z.string().max(200), status: z.string().max(40), kept: z.boolean(), dependsOn: z.array(z.string().max(64)).max(40)})).max(40).default([]),
    /** How many more items the plan can take. */
    room: z.number().int().min(0).max(40),
  }).optional(),
  /** Through connectors with `plan-changes`: the plan's version, and whether this turn may ask for a change of it, writes one or reviews one. */
  planChange: z.strictObject({use: z.enum(['ask', 'write', 'review']), version: z.number().int()}).optional(),
  /**
   * For a plan lead, through connectors that negotiated `plan-lead` (C5): why it is woken, and the items that wait.
   */
  lead: z.strictObject({reason: LeadReason, items: z.array(z.strictObject({id: EntityId, title: z.string().max(200), waiting: z.string().max(1000)})).max(20)}).optional(),
  /**
   * For connectors that negotiated `check-gates` (Q2): the check names the owner does not require, and the
   * required checks reported failing on the item's outputs, which an approval must report again.
   */
  checks: z.strictObject({notRequired: z.array(z.string().max(200)).max(CHECKS_NOT_REQUIRED_MAX * 3), failing: z.array(KnownFailingCheck).max(80)}).optional(),
  /**
   * For a finish turn with a target, through connectors that negotiated `finish-integration` (Q2): where to
   * integrate, and the accepted commit of the reviewed branch, when one is known.
   */
  finish: z.strictObject({target: FinishTarget, sourceBranch: z.string().max(300).nullable(), acceptedRevision: z.string().max(64).nullable(),
    /** The reviewed branch-and-commit pairs the finish may integrate, and the checks required on a new integrated commit. */
    sources: z.array(FinishSource).max(8), requiredChecks: z.array(z.string().max(200)).max(80),
    /** With `finish-recovery`: integrations earlier attempts recorded, and how earlier attempts ended, so a retry reconciles first. */
    integrated: z.array(FinishEarlier).max(8).optional(), attempts: z.array(FinishAttempt).max(10).optional(),
    /** With `finish-recovery`: checks reported failing on an integrated commit and not resolved, read again after `at`. */
    failedChecks: z.array(FailedCheck).max(FINISH_EXTERNAL_CHECKS_MAX).optional(),
    /** With `finish-recovery`: why no finish can complete until the owner acts, when that is so. */
    incomplete: z.string().max(1000).optional(),
    /** With `check-applicability`: true when a later attempt reported that the target lost the earlier integration. */
    lost: z.boolean().optional()}).optional(),
});
export const StorageUsage = z.strictObject({usedBytes: z.number().int().nonnegative(), limitBytes: z.number().int().positive(), files: z.number().int().nonnegative()}).openapi('StorageUsage');
export type WorkTurnContextInput = z.infer<typeof WorkTurnContext>;
export const STAGE_RESULTS: Record<z.infer<typeof WorkStage>, z.infer<typeof TurnResult>['type'][]> = {
  plan: ['plan', 'blocked', 'question'],
  make: ['ready_for_review', 'blocked', 'question'],
  review: ['verdict', 'blocked', 'question'],
  finish: ['ready_for_review', 'blocked', 'question'],
  planning: ['proposal', 'blocked', 'question'],
  lead: ['lead', 'blocked', 'question'],
};

/** What the owner is asked to decide while the item waits for them. */
/**
 * A decision for the owner (P10): what to decide, the options with what each leads to, and a
 * recommendation. Item options name a work decision; plan options name a plan action.
 */
export const OwnerDecisionAction = z.enum(['accept', 'send_back', 'answer', 'stop', 'resume', 'revise', 'extend', 'signed_in', 'decline_sign_in', 'renew_sign_in', 'start_all', 'start_selected', 'ask_again', 'refuse_step']);
export const DecisionCard = z.strictObject({
  waitingSince: z.iso.datetime().optional(),
  summary: z.string().optional(),
  /** Version of the wait, also used for advisor history and conditional owner actions. */
  decisionId: EntityId.optional(),
  question: z.string(),
  options: z.array(z.strictObject({action: OwnerDecisionAction, label: z.string(), leadsTo: z.string(),
    reasons: z.array(NumberedAnswer).max(3).optional(), finding: z.string().optional()})).max(5),
  recommendation: z.string().nullable(),
  /** What the owner does before answering, as a short list. */
  steps: z.array(z.string()).optional(),
  /**
   * The answers the agent offers to this question, numbered in order; see ready-answers.ts. Each sends its text and grants
   * nothing. Beside them the option `answer` is for the owner's own words. A missed step, a sign-in and Synauta's own
   * questions have none: they are answered with their options only.
   */
  answers: z.array(NumberedAnswer).optional(),
  /** Said before the question: the work is already merged, so whatever is decided, nothing is merged again. */
  notice: z.string().nullable().optional(),
  /** P10: what Synauta does when the owner has not answered by `at`; null when the decision waits for the owner. */
  byDefault: z.strictObject({action: OwnerDecisionAction, label: z.string(), at: z.iso.datetime()}).nullable().default(null),
}).openapi('DecisionCard');
export const WorkPending = z.strictObject({
  kind: z.enum(['approve_plan', 'ready', 'question', 'blocked', 'turn_failed', 'limit', 'repeated_finding', 'approval_pending', 'review_proposal', 'confirm_goal', 'approve_split', 'plan_change', 'checks_blocking', 'finish_unassigned', 'finish_no_source', 'finish_conflict', 'sign_in', 'permission']),
  detail: z.string().max(4000).default(''),
  /** Distinct answers an agent offers, separate from the question text. */
  options: z.array(z.string().max(500)).max(8).optional(),
  /** The agent's question to the owner with its ready answers. A view has them on the decision card only. */
  ask: z.string().optional(), steps: z.array(z.string()).optional(), answers: z.array(ReadyAnswer).optional(),
});
export const WorkTurnView = z.strictObject({
  holdResolution: z.strictObject({actor: z.string(), reason: z.string()}).optional(),
  failureReport: FailureReportView.optional(),
  id: EntityId, round: z.number().int(), stage: WorkStage, role: WorkRole, participantId: EntityId, taskId: EntityId,
  state: z.enum(['open', 'done', 'failed', 'cancelled']), result: TurnResult.nullable(), reason: z.string().nullable(),
  createdAt: z.iso.datetime(), finishedAt: z.iso.datetime().nullable(),
  /** The steps the agent asked permission for in this turn, with what Synauta recorded about each, in the order they were asked. */
  stepRequests: z.array(StepRecordView).default([]),
});
/**
 * How a work item stands for the owner (P2). Null while the work goes on normally.
 * - completed: accepted by the owner, with every acceptance criterion met;
 * - blocked: an agent reported a blocker, or the item waits for plan work that ended without being accepted;
 * - needs_you: it waits for the owner's decision;
 * - ended_unmet: stopped, failed or at a limit with criteria unmet.
 */
export const WorkOutcome = z.enum(['completed', 'blocked', 'needs_you', 'ended_unmet']);
/** Where an acceptance criterion stands: from the last verdict, or from the owner's acceptance. */
export const CriterionView = z.strictObject({
  criterion: z.string(), status: CriterionStatus, reason: z.string(),
  /** reviewer: the last verdict; owner: the owner accepted the work with it unmet or unchecked; synauta: no verdict reported it. */
  by: z.enum(['reviewer', 'owner', 'synauta']),
  /** The assistant that accepted the work for the owner (v0.4.4). */
  actor: AssistantActor.optional(),
});
/** A report of a check as the room refers to it: who reported which status, when, in which turn (Q2). */
export const CheckReportRef = z.strictObject({
  status: ExternalCheckStatus, observedAt: z.iso.datetime({offset: true}), revision: z.string().nullable(), url: z.string().nullable(), summary: z.string().nullable(),
  reportedBy: z.enum(['maker', 'reviewer']), participantId: EntityId, round: z.number().int(), turnId: EntityId,
});
/** The owner's waiver of a blocking check when accepting an item (Q2). */
export const CheckWaiverView = z.strictObject({
  outputKey: z.string(), name: z.string(), status: ExternalCheckStatus, blockingReason: z.string(), observedAt: z.iso.datetime({offset: true}),
  /** The commit of the waived report: a waiver covers that report only, so a later report needs a new decision. */
  revision: z.string().nullable().default(null),
  note: z.string(), at: z.iso.datetime(),
});
/**
 * Why a check that does not run after a merge no longer blocks (check-applicability): the same check passed on the
 * reviewed commit that was merged, as Synauta stored it when the work was accepted.
 */
export const CheckSettledView = z.strictObject({
  /** The reviewed commit, and the passing reading of the check on it. */
  reviewedRevision: z.string(), system: z.string(), observedAt: z.iso.datetime({offset: true}), reportedBy: z.enum(['maker', 'reviewer']), round: z.number().int(), turnId: EntityId,
});
/** The work a finish already put on its target, so nothing has to be merged again (finish-recovery). */
export const AlreadyIntegrated = z.strictObject({target: FinishTarget, sourceBranch: z.string(), sourceRevision: z.string(), integratedRevision: z.string()});
/**
 * An external check as the room shows it (Q2): the latest report of the check for an output, who reported
 * it and when, and whether it is still current. A check is stale when the maker handed in the output again
 * and nobody reported the check since, or when it ran on another commit than the output's latest.
 */
export const ExternalCheckView = z.strictObject({
  output: OutputReference,
  name: z.string(), system: z.string().nullable(), status: ExternalCheckStatus,
  url: z.string().nullable(), revision: z.string().nullable(), observedAt: z.iso.datetime({offset: true}), summary: z.string().nullable(),
  reportedBy: z.enum(['maker', 'reviewer']), participantId: EntityId, round: z.number().int(), turnId: EntityId,
  current: z.boolean(),
  /** Why the check is stale; null when it is current. */
  staleReason: z.string().nullable(),
  /** True when the commit is named only by a shortened id: the check cannot be matched to a commit and is not current. */
  commitUnknown: z.boolean().default(false),
  /** The output's identity (`outputIdentity`); `WorkItemView.outputKeys` uses the same. */
  outputKey: z.string().default(''),
  /** False when the owner marked the check's name as not required, for the item or its plan (Q2). */
  required: z.boolean().default(true),
  /** True when the check stops the item from completing normally: required, on an output of the latest results, and not passing and current (Q2). */
  blocking: z.boolean().default(false),
  /** Why the check blocks; null when it does not. */
  blockingReason: z.string().nullable().default(null),
  /** The earlier report of the same check that this one replaced, for example a failing run before a passing rerun (Q2). */
  supersedes: CheckReportRef.nullable().default(null),
  /** The current report of the same check that replaced this one, for example a reading of the delivered commit (Q2). It neither blocks nor counts. */
  supersededBy: CheckReportRef.nullable().default(null),
  /** The owner accepted the item with this check blocking, by their judgement (Q2). */
  waived: CheckWaiverView.nullable().default(null),
  /** For `not_applicable`: what the check's workflow says about when it runs, and why the check no longer blocks. */
  applicability: CheckApplicability.nullable().default(null),
  settled: CheckSettledView.nullable().default(null),
}).openapi('ExternalCheck');
/**
 * Turns, execution and cost of work (P5). costUsd: the cost agents reported, and for metered agents that
 * report none an estimate; estimatedUsd is the estimated part. meteredUsd: what metered agents cost, which
 * is what cost limits count. unpricedRuns: runs whose cost is not known (not reported, not metered).
 */
export const WorkUsage = z.strictObject({turns: z.number().int(), seconds: z.number(), costUsd: z.number(),
  estimatedUsd: z.number().default(0), meteredUsd: z.number().default(0), unpricedRuns: z.number().int().default(0)});
/** An issue that stops a finish, as the room lists it: required checks first (finish-recovery). */
export const FinishIssue = z.strictObject({kind: z.enum(['check', ...FINISH_PROBLEM_KINDS, 'connector', 'rejected', 'question', 'no_agent', 'no_source']), text: z.string().max(300)});
/**
 * Where an item's finish stands (finish-recovery): queued (waiting to start or for its agent), running, blocked (it
 * needs the owner's decision), failed (the attempt ended without a usable integration, or its checks block), or
 * succeeded. Bounded: at most 12 issues of 300 characters, required checks first, and what to do next.
 */
export const FinishStatusView = z.strictObject({
  state: z.enum(['queued', 'running', 'blocked', 'failed', 'succeeded']),
  attempt: z.number().int().min(0), issues: z.array(FinishIssue).max(12), next: z.string().max(500),
  attempts: z.array(FinishAttempt).max(10),
}).openapi('FinishStatus');
/**
 * A sign-in request as the owner's card shows it (tool-sign-in): the request is the turn that asked for it. expired:
 * its code or page has expired, so confirming is refused and the owner asks for a new code.
 */
export const SignInView = z.strictObject({deferred: z.boolean().optional(), requestId: EntityId, tool: z.string(), flow: SignInRequest.shape.flow,
  itemId: EntityId.optional(), host: z.string().optional(), account: z.string().optional(), choice: z.string().optional(), remaining: z.number().optional(),
  url: z.string().nullable(), code: z.string().nullable(), expiresAt: z.iso.datetime({offset: true}).nullable(), command: z.string().nullable(),
  instructions: z.string(), computer: z.string().nullable(), expired: z.boolean()}).openapi('SignIn');
export const WorkItemView = z.strictObject({
  id: EntityId, roomId: EntityId, title: z.string(), brief: z.string(), acceptance: z.array(z.string()),
  playbook: WorkPlaybook, playbookVersion: z.number().int(), makerId: EntityId.nullable(), reviewerIds: z.array(EntityId),
  planFirst: z.boolean(), finishInstruction: z.string().nullable(),
  /** Where the finish integrates the accepted result, and what the last finish integrated there (Q2). */
  finishTarget: FinishTarget.nullable().default(null), acceptedRevision: z.string().nullable().default(null), integration: FinishIntegration.nullable().default(null),
  finishStatus: FinishStatusView.nullable().default(null),
  /** Set while the item is open and its reviewed work is already on the target: every card says so first, and nothing is merged again. */
  alreadyIntegrated: AlreadyIntegrated.nullable().default(null),
  limits: WorkLimits,
  state: WorkState, stage: WorkStage.nullable(), round: z.number().int(), paused: z.boolean(), pending: WorkPending.nullable(),
  used: WorkUsage,
  upgradeConnector: z.string().optional(),
  /** v0.4.4: why a queued item's turn has not started, such as `waiting_for_parallel_place` or `waiting_for_agent`. */
  waitReason: z.string().optional(),
  executionHold: z.strictObject({
    id: EntityId, runId: EntityId, computer: z.string(), language: z.string(),
    resource: z.enum(['room', 'agent', 'connector', 'repository']),
  }).optional(),
  approvalId: EntityId.optional(),
  currentParticipantId: EntityId.nullable(), lastParticipantId: EntityId.optional(), turnAgent: z.string().optional(), planTitle: z.string().optional(), lastResult: z.string().nullable(),
  /** What the owner is asked to decide, as a decision card (P10); null when nothing. */
  decision: DecisionCard.nullable().default(null),
  /** The latest briefing for the owner, shown above the technical detail. */
  briefing: StoredBriefing.nullable().default(null),
  /** The work plan the item belongs to, or plans for. */
  planId: EntityId.nullable().default(null),
  /** The item's fixed code, such as "WEB-23"; a plan's planning and lead turns have the plan's. Null from an older server. */
  code: z.string().nullable().default(null),
  /** The code of what the item asks the owner now, such as "WEB-23 Q2". */
  questionCode: z.string().nullable().default(null),
  /** The item's place in its plan's order; null outside a plan. It changes when items are added or split: use the code as a name. */
  planPosition: z.number().int().min(1).nullable().default(null),
  /** How the item stands for the owner (P2). */
  outcome: WorkOutcome.nullable().default(null),
  /** Each acceptance criterion's status, in order (P2). */
  criteria: z.array(CriterionView).default([]),
  /** What the work produced: the outputs of the latest results, newest first (P2). */
  outputs: z.array(OutputReference).default([]),
  /** Each output's identity, in the order of `outputs` (Q2): checks with the same `outputKey` belong to it. */
  outputKeys: z.array(z.string()).default([]),
  /** The outputs' external checks: the latest report of each, failing and pending first (Q2). */
  externalChecks: z.array(ExternalCheckView).default([]),
  /** How many check reports are left out of `externalChecks`: current ones come first, the newest first. */
  externalChecksHidden: z.number().int().min(0).default(0),
  /** How many of those left out are current. */
  externalChecksHiddenCurrent: z.number().int().min(0).default(0),
  /** Every check that stops the item from completing normally, in the order the owner sees them: failing first (Q2). */
  blockingChecks: z.array(ExternalCheckView).default([]),
  /** Check names that are not required for this item: the combined item, plan and room settings. */
  checksNotRequired: z.array(z.string()).default([]),
  /** Check names the owner marked as not required on this item itself (Q2). */
  itemChecksNotRequired: z.array(z.string()).default([]),
  /** The turn running now, with its deadline (P3); null when none runs. */
  turn: RunningTurnView.nullable().default(null),
  /** The sign-in the item waits for (tool-sign-in); null when it waits for none. */
  preparingSignIn: text(100).optional(),
  signIn: SignInView.nullable().default(null),
  /**
   * Steps that nobody answered in the turn that just ended, while the item waits for the owner. With `pending.kind`
   * "permission" they are what the card asks about; beside a question or another stop they are listed below it.
   */
  missedSteps: z.array(MissedStepView).default([]),
  /** Set when the owner's assistant made or changed this; absent for everything else (v0.4.4). */
  actor: AssistantActor.optional(),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
}).openapi('WorkItem');
export const WorkEventView = z.strictObject({id: EntityId, type: z.string(), detail: z.record(z.string(), z.unknown()), actor: AssistantActor.optional(), createdAt: z.iso.datetime()});
export const WorkDetail = z.strictObject({item: WorkItemView, turns: z.array(WorkTurnView), events: z.array(WorkEventView)});
/** A blocking check the owner waives when accepting (Q2): the output by its key and the check by its name. */
export const CheckWaiver = z.strictObject({outputKey: z.string().max(2400), name: z.string().trim().min(1).max(200),
  /** The reading the owner saw, as the item listed it: a decision made on an older list is refused, not applied to newer readings. */
  status: ExternalCheckStatus, observedAt: z.iso.datetime({offset: true}), revision: z.string().max(64).nullable()});
export const WorkDecision = z.strictObject({decisionId: EntityId.optional(),
  /** ask_again and refuse_step answer a missed step. Neither allows it: only an open request of the agent's program can. */
  decision: z.enum(['accept', 'send_back', 'answer', 'stop', 'ask_again', 'refuse_step']),
  note: z.string().trim().max(6000).default(''),
  /** Accepting while checks block (Q2): every blocking check, waived by the owner's judgement. Needs a note. */
  // As many as an item can block on: every check of every result, so waiving every listed check always fits.
  waiveChecks: z.array(CheckWaiver).max(2000).default([]),
  /**
   * The owner's answer to a sign-in request (tool-sign-in), with decision "answer": completed (signed in), declined
   * (cannot or will not), or renew (ask the agent for a new code). requestId names the request the owner saw.
   */
  signIn: z.strictObject({requestId: EntityId, outcome: z.enum(['completed', 'declined', 'renew'])}).optional(),
  /** With decision "answer": the number of a ready answer on the card `decisionId` names. The server sends that answer's text. */
  answer: z.number().int().min(1).max(3).optional(),
}).refine(v => v.answer === undefined || v.decision === 'answer' && Boolean(v.decisionId) && !v.note && !v.signIn, 'An answer by number needs decision "answer" and decisionId, without a note')
  .refine(v => v.decision !== 'send_back' || v.note.length > 0, 'Sending back needs a note')
  .refine(v => !v.signIn || v.decision === 'answer', 'A sign-in is answered with decision "answer"')
  .refine(v => !v.waiveChecks.length || v.decision === 'accept', 'Checks are waived only when accepting')
  .refine(v => !v.waiveChecks.length || v.note.length > 0, 'Waiving checks needs a note');
/** The check names the owner does not require for one item (Q2). */
export const WorkChecksUpdate = z.strictObject({notRequired: ChecksNotRequired});
export const WorkNote = z.strictObject({note: text(6000)});
export const WorkExtend = z.strictObject({decisionId: EntityId.optional(), rounds: z.number().int().min(1).max(WORK_LIMIT_MAXIMUMS.rounds).optional(), turns: z.number().int().min(1).max(WORK_LIMIT_MAXIMUMS.turns).optional(), seconds: z.number().int().min(60).max(WORK_LIMIT_MAXIMUMS.seconds).optional(), turnSeconds: z.number().int().min(60).max(WORK_LIMIT_MAXIMUMS.turnSeconds).optional(), costUsd: z.number().min(0).max(10000).optional(),
  /** The owner's note for the agents, saved with the new limits so the next turn carries it. */
  note: text(6000).optional()})
  .refine(v => Object.keys(v).some(k => k !== 'note' && k !== 'decisionId'), 'Extend at least one limit');
export const WorkReassign = z.strictObject({decisionId: EntityId.optional(), role: WorkRole, participantId: EntityId, previousId: EntityId.optional()});
export const WorkControl = z.strictObject({decisionId: EntityId.optional(), paused: z.boolean()});

export type WorkItem = z.infer<typeof WorkItemView>;
export type WorkTurn = z.infer<typeof WorkTurnView>;
export type TurnResultInput = z.infer<typeof TurnResult>;
export type WorkItemInput = z.infer<typeof WorkItemCreate>;
