// SPDX-License-Identifier: AGPL-3.0-only
// P2: how a work item stands for the owner, and where its acceptance criteria stand.
// An item is completed when the owner accepted it with every criterion met; accepting
// work with criteria unmet or unchecked records the owner's judgement on those criteria.
// It is blocked when an agent reported a blocker, needs the owner while it waits for a
// decision, and ended unmet when it was stopped or failed, or reached a limit.
import type { CriterionCheck, CriterionView, WorkOutcome } from '@synauta/contracts';
import type { z } from '@hono/zod-openapi';

type Outcome = z.infer<typeof WorkOutcome>;
type Check = z.infer<typeof CriterionCheck>;
type Criterion = z.infer<typeof CriterionView>;

/** The outcome of a work item in a state, with what it waits for. Null while the work goes on. */
export function itemOutcome(state: string, pending: {kind: string} | null | undefined): Outcome | null {
  if (state === 'accepted') return 'completed';
  if (state === 'stopped' || state === 'failed') return 'ended_unmet';
  if (state === 'ready_for_you') return 'needs_you';
  if (state !== 'waiting_for_you') return null;
  if (pending?.kind === 'blocked') return 'blocked';
  if (pending?.kind === 'limit') return 'ended_unmet';
  return 'needs_you';
}

/** Criteria before any verdict: none checked yet. */
export function uncheckedCriteria(acceptance: string[]): Criterion[] {
  return acceptance.map(criterion => ({criterion, status: 'not_checked', reason: 'No review has reported on it yet.', by: 'synauta'}));
}

/**
 * Criteria from one round's verdicts, one per reviewer. A criterion is met when every reviewer found
 * it met, not met when any reviewer found it not met, and otherwise not checked. A verdict without
 * criteria (an older connector), or an assigned reviewer without a verdict yet, counts as not checked.
 */
export function verdictCriteria(acceptance: string[], verdicts: {handle: string; criteria?: Check[] | undefined; missing?: boolean}[]): Criterion[] {
  return acceptance.map((criterion, i) => {
    const found = verdicts.map(v => ({handle: v.handle, missing: Boolean(v.missing), check: v.criteria?.find(c => c.criterion === i + 1)}));
    if (found.every(f => !f.check)) return {criterion, status: 'not_checked', by: 'synauta',
      reason: found.every(f => f.missing) ? 'No review has reported on it yet.' : found.some(f => f.missing) ? found.map(f => `@${f.handle}: ${f.missing ? 'no verdict yet.' : 'the connector does not report criteria.'}`).join(' ') : 'The reviewer\'s connector does not report criteria.'};
    const status = found.some(f => f.check?.status === 'not_met') ? 'not_met' : found.every(f => f.check?.status === 'met') ? 'met' : 'not_checked';
    const reason = found.length === 1 ? found[0]!.check!.reason
      : found.map(f => `@${f.handle}: ${f.check ? `${f.check.status.replace('_', ' ')}. ${f.check.reason}` : f.missing ? 'no verdict yet.' : 'not reported.'}`).join(' ');
    return {criterion, status, reason: reason.slice(0, 4000), by: 'reviewer'};
  });
}

/** Criteria once the maker hands in changed work: not checked again yet, keeping what the last verdict said. */
export function recheckCriteria(criteria: Criterion[], since = "the maker's latest changes"): Criterion[] {
  return criteria.map(c => c.by === 'synauta' && c.status === 'not_checked' ? c : {criterion: c.criterion, status: 'not_checked', by: 'synauta',
    reason: `Not checked again since ${since}. The last verdict: ${c.status.replace('_', ' ')}. ${c.reason}`.slice(0, 4000)});
}

/** Criteria once the owner accepts the work: those not met or not checked are met by the owner's judgement, or an assistant's for the owner. */
export function acceptedCriteria(criteria: Criterion[], actor?: Criterion['actor']): Criterion[] {
  return criteria.map(c => c.status === 'met' ? c : {criterion: c.criterion, status: 'met',
    reason: `Accepted by ${actor ? `the assistant "${actor.name}" for the owner` : 'the owner'}. Before that: ${c.status === 'not_met' ? 'not met' : 'not checked'}. ${c.reason}`.slice(0, 4000), by: 'owner', ...actor ? {actor} : {}});
}

/**
 * The outcome of several items together, for a plan or an item replaced by a split: completed when all
 * are; otherwise the first that needs attention, blocked or unmet; null while work goes on.
 */
export function combinedOutcome(outcomes: (Outcome | null)[]): Outcome | null {
  if (outcomes.length && outcomes.every(o => o === 'completed')) return 'completed';
  for (const o of ['needs_you', 'blocked', 'ended_unmet'] as const) if (outcomes.includes(o)) return o;
  return null;
}
