// SPDX-License-Identifier: AGPL-3.0-only
// v0.4 Dispatch. A work item carries one brief between roles by a built-in
// playbook. Each turn is one room task for one participant, so admission,
// offline waiting, leases, cancellation and accounting are the task pipeline's.
// Turn results are recorded from the run event stream; the playbook advances
// when the task leaves execution, under the room lock (see TaskStore.reconcile).
import { CHANGE_QUESTIONS, CHANGE_RESULTS, PLAN_QUESTIONS, planReviewProblem, signInFallbackProblem, withoutPlanChange, type WorkFeature } from '@synauta/contracts';
import {itemTransition, recordDecision} from './milestones.js';
import { currentLink, expiredSignIn, forgetLink, keepLink } from './personal-links.js';
import { randomUUID } from 'node:crypto';
import { closeAdvice } from './advisor-history.js';
import type { Pool, PoolClient } from 'pg';
import type { WorkDecision } from '@synauta/contracts';
import { fullCommitId, readyAnswersProblem, withoutAnswers, named, onTarget, NOT_A_RUN, notApplicableProblem, withoutApplicability, CHECKS_NOT_REQUIRED_MAX, publicText, type AuthorizationRow, releaseOf, destinationTarget, approachTarget, planTarget, repositoryTarget, WORK_LIMIT_MAXIMUMS, PLANNING_RESULTS, FinishIntegration, withoutFinishRecovery, type FinishProblemInput, FinishTarget, type FinishAttempt, type FinishIssue, type FinishStatusView, finishResultProblem, finishProblemIssue, partialSource, readingCommit, retryReadings, FINISH_EXTERNAL_CHECKS_MAX, EXTERNAL_CHECKS_MAX, type FinishIntegrationInput, outputsCredentialProblem, withoutIntegration, type FinishSpec, type FinishTargetInput, type CheckWaiver, endedSignIn, signInStageProblem, signInResultProblem, SignInRequest, type SignInRequestInput, type OutputReference, approvalChecksProblem, checkNameKey, criteriaProblem, externalChecksProblem, withoutExternalChecks, withoutOutcomes, RoomLimits, STAGE_RESULTS, TurnResult, briefingRequired, briefingLanguageName, withoutBriefing, StoredBriefing, WorkItemView, WorkLimits, WorkTurnContext, WorkTurnView, WorkEventView, GuidanceView, TURN_SECONDS_MAXIMUM, type Guidance, type WorkExtend, type WorkPending, type WorkTurnContextInput } from '@synauta/contracts';
import { cleanProjectText, enqueueSuggestion } from './contitext-outbox.js';
import type { PreparedContext } from './context.js';
import type { TaskInput, TurnResultInput, WorkItemInput } from '@synauta/contracts';
import type { z } from '@hono/zod-openapi';
import { DomainError } from './errors.js';
import { authorizationText, authorized, type Target } from './authorization.js';
import { actor, actorOf, assistant, limitsWithin, marked, needs, ownerOnly, repeatsNotice, says, stamp, visibleRooms, who, workTextNotice } from './assistant.js';
import { GUIDANCE_LIMIT, hasLongTurns, runningTurn, runningTurnView } from './turns.js';
import { costColumns, costColumnsSql, executionSecondsSql } from './execution.js';
import { upgradesFor } from './runner-policy.js';
import { storedFailureReport } from './failure-reports.js';
import { blockingLines, checkLines, externalCheckViews, knownFailing, publicChecks, reviewedChecks, unevaluated, type RequiredCheck, type AcceptedWork, type GateOptions, type ReportedTurn, type ReviewedCheck } from './external-checks.js';
import type { ChangeStep } from './plan-changes.js';
import type { RoomStore } from './store.js';
import { closeSteps, itemSteps, stepsForAgent, turnSteps } from './step-records.js';
import { taskWorkItemSql, parallelTaskSql, SIDE_BY_SIDE } from './task-store.js';
import { WorkPlanStore, planStop } from './work-plan-store.js';
import { acceptsWork, checkDecision, identifyDecision, mergedNotice, HELD_FINISH_STOPS, itemCard, waiverHistory, itemDefault, withDefault } from './decision-card.js';
import { acceptedCriteria, itemOutcome, recheckCriteria, uncheckedCriteria, verdictCriteria } from './outcome.js';
import { askedOf } from './ready-answers.js';
import { builtInLanguage, agentBriefing, briefingMessage, reviewsBriefing, systemBriefing, type StoredBriefingValue, type SystemStop } from './briefing.js';

type Row = Record<string, unknown>;
/** A result as a connector can read it: recovery fields and integrations each reach only connectors that negotiated them. */
const integrations = (features: string[], result: TurnResultInput): TurnResultInput => {
  if (!features.includes('contitext-recording') && result.suggestion) {
    result = {...result};
    delete result.suggestion;
  }
  if (!features.includes('ready-answers')) result = withoutAnswers(result);
  if (!features.includes('plan-changes')) result = withoutPlanChange(result);
  const known = features.includes('check-applicability') ? result : withoutApplicability(TurnResult.parse(result));
  const recovered = features.includes('finish-recovery') ? known : withoutFinishRecovery(TurnResult.parse(known));
  return features.includes('finish-integration') ? recovered : withoutIntegration(TurnResult.parse(recovered));
};
type Attempt = z.infer<typeof FinishAttempt>;
type Issue = z.infer<typeof FinishIssue>;
/** A finish problem in one bounded line, for the room and the retry (finish-recovery). */
function problemLine(p: FinishProblemInput) {
  const what = {conflict: 'Merge conflict', stale_target: 'Target changed', stale_source: 'Source branch changed', partial: 'Partial integration', checks_failed: 'Checks failed', other: 'Finish stopped'}[p.kind];
  return [`${what}: ${p.detail}`, p.conflicts?.length ? `conflicting paths: ${p.conflicts.slice(0, 5).join(', ')}${p.conflicts.length > 5 ? ` and ${p.conflicts.length - 5} more` : ''}` : '',
    p.failedChecks?.length ? `failing: ${p.failedChecks.slice(0, 5).join(', ')}${p.failedChecks.length > 5 ? ` and ${p.failedChecks.length - 5} more` : ''}${p.unlisted ? `, and ${p.unlisted} not listed` : ''}` : '',
    p.targetRevision ? `target at ${p.targetRevision}` : '',
    p.integratedRevision ? `${p.kind === 'partial' ? 'partly integrated' : 'integrated'} as ${p.integratedRevision}${p.pushed ? ', pushed' : ', not pushed'}` : ''].filter(Boolean).join('; ');
}
const clip = (text: string, n: number) => text.length > n ? `${text.slice(0, n - 1)}…` : text;
/** JSON with object keys sorted, for comparing a stored result with a replayed one. */
const canonical = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : v);
const targetText = (t: FinishTargetInput) => `${t.repository}, branch ${t.branch}`;
/** The finish turn's instruction about its target (Q2): where to integrate, what, and never into a protected branch. */
function finishTargetLine(spec: FinishSpec) {
  const {target, sources, requiredChecks} = spec, done = onTarget(spec), lost = spec.lost ? spec.integrated?.[0] : undefined;
  const what = sources.length === 1 ? `the accepted branch ${sources[0]!.branch} at commit ${sources[0]!.revision}` : `one of the reviewed branches: ${sources.map(x => `${x.branch} at commit ${x.revision}`).join(', ')}`;
  return [`Finish target: ${targetText(target)}.`, done ? `The work is already merged: ${target.branch} got ${done.sourceRevision} as ${done.integratedRevision} in an earlier attempt. Read ${target.branch} first and confirm that it still holds that commit; if it does not, end with "blocked" and a "finishProblem" of kind "stale_target". Skip the merge step of the finish instruction and merge nothing again; do what is left. Never push to or merge into main.`
    : lost ? `An earlier attempt merged ${lost.sourceRevision} as ${lost.integratedRevision}, but a later one reported that ${target.branch} no longer holds it. Read ${target.branch} first. If it holds that commit after all, report that integration with "reconciled": true. If it does not, merge nothing and end with "blocked" and a "finishProblem" of kind "stale_target". Never push to or merge into main.`
    : `Integrate ${what} into ${target.branch} with your own tools. Never push to or merge into main.`,
    `End with ready_for_review: report in "integration" the target, the source branch and commit, the integrated commit on the target and the method; list the integrated commit in "outputs"; and unless it is the reviewed commit or has its tree, report on it in "externalChecks" every required check${requiredChecks.length ? ` (${requiredChecks.join(', ')})` : ''}.`].join(' ');
}
/**
 * For a finish run again (finish-recovery): how earlier attempts ended, and that the agent reconciles with the target
 * before merging, so a retry after a timeout, a lost connector or an unclear result never merges twice.
 */
function retryLine({recent: attempts, total}: {recent: Attempt[]; total: number}, target: FinishTargetInput) {
  if (!attempts.length) return '';
  return clip([`This finish ran before (${total} attempt${total === 1 ? '' : 's'}): ${attempts.slice(-4).map(a => `#${a.attempt} ${a.outcome}: ${a.detail}`).join(' ')}`,
    `Before merging, fetch ${target.branch} and check whether it already holds the reviewed commit or an earlier attempt's integration. If it does, merge nothing: report that integration with "reconciled": true.`,
    'If you find a conflict, a changed source branch, or a target that no longer holds an earlier integration, do not resolve, reset or force-push anything: end with "blocked" and a "finishProblem".'].join(' '), 2000);
}
/** A blocking check the owner waives, as the item listed it (Q2). */
type Waiver = z.infer<typeof CheckWaiver>;
/** A verdict as the check gate reads it: its outputs and the checks it reported (Q2). */
type Approval = {verdict?: string; outputs?: z.infer<typeof OutputReference>[] | undefined; externalChecks?: Parameters<typeof unevaluated>[1]['externalChecks']};
type Stage = 'plan' | 'make' | 'review' | 'finish' | 'planning' | 'lead';
type Role = 'maker' | 'reviewer' | 'planner' | 'lead';
type Pending = z.infer<typeof WorkPending>;
type ItemDecision = z.infer<typeof WorkDecision>['decision'];
// Only the current owner card carries the page, code or command.
function historyResult(result: TurnResultInput | null) {
  if (result?.type !== 'sign_in') return result;
  const {tool, flow, computer} = result.signIn;
  return {...result, signIn: {tool, flow, computer, instructions: ''}};
}

/** The owner's answer to a sign-in request (tool-sign-in). */
type SignInAnswer = {requestId: string; outcome: 'completed' | 'declined' | 'renew'};
/** The next turn to start. `carry` is what the previous turn or the owner hands over. */
type NextTurn = {issueSignIn?: string;
  /** The finished turn whose result is used once the plan's change is decided, instead of a new turn. */
  replay?: string; stage: Stage; role: Role; participantId: string; round: number; carry: string};
const iso = (v: unknown) => v instanceof Date ? v.toISOString() : String(v);
const PENDING_DETAIL_MAXIMUM = 4000;
/** What an item waits for, with its detail cut to what the view allows: an agent's long reason must not break the work list. */
const fitPending = (p: Pending): Pending => p.detail && p.detail.length > PENDING_DETAIL_MAXIMUM ? {...p, detail: p.detail.slice(0, PENDING_DETAIL_MAXIMUM - 1) + '…'} : p;
/** The view has the ready answers on the decision card only. */
const shownPending = ({ask: _ask, steps: _steps, answers: _answers, ...pending}: Pending) => { void _ask; void _steps; void _answers; return fitPending(pending); };
// Keep the report on the last run of this task, even when its reply lacked a work result.
// An earlier failed attempt cannot explain a later silent exit.
const turnReportSql = `SELECT q.failure_report,q.failure_reported_at FROM runs q
  JOIN task_attempts a ON a.chain_id=q.chain_id WHERE a.task_id=w.task_id ORDER BY q.queue_seq DESC LIMIT 1`;
const failedHoldSql = (item: string) => `SELECT e.run_id,m.name FROM work_turns failed JOIN task_attempts a ON a.task_id=failed.task_id
  JOIN runs q ON q.chain_id=a.chain_id JOIN execution_allocations e ON e.run_id=q.id JOIN runners m ON m.id=e.runner_id
  WHERE failed.work_item_id=${item} AND e.released_at IS NULL AND failed.state='failed'`;
const ACTIVE = ['queued', 'working', 'waiting_for_agent', 'finishing'];
const OPEN = [...ACTIVE, 'waiting_for_you', 'ready_for_you'];
/**
 * P10: an item whose decision may take its default, as SQL over work_items w and rooms r: waiting for the owner, not
 * paused, in an active room that decides, and either a maker's plan to approve or
 * a failed plan, make or review turn not yet run again by itself and not cancelled or stopped.
 */
export const DEFAULTABLE = `w.state='waiting_for_you' AND NOT w.paused AND r.status='active' AND r.decide_after_minutes IS NOT NULL
  AND (w.pending->>'kind'='approve_plan' OR (w.pending->>'kind'='turn_failed' AND w.next_turn->>'stage' IN ('plan','make','review','planning')
    AND NOT EXISTS (${failedHoldSql('w.id')})
    AND NOT EXISTS (SELECT 1 FROM work_events e WHERE e.work_item_id=w.id AND ((e.type='default_taken' AND e.detail->>'decision'='answer') OR (e.type='automatic' AND e.detail->>'what'='retried')))
    AND NOT EXISTS (SELECT 1 FROM work_turns t WHERE t.work_item_id=w.id AND t.created_at=(SELECT max(created_at) FROM work_turns WHERE work_item_id=w.id)
      AND (t.reason LIKE '%cancel%' OR t.reason LIKE '%governance%' OR t.reason LIKE '%stop%'))))`;
/** When an item's default is due: the room's time after the item's last change, or after its plan's last change. */
export const DEFAULT_AT = `greatest(w.updated_at, coalesce((SELECT p.updated_at FROM work_plans p WHERE p.id=(SELECT plan_id FROM work_plan_items WHERE work_item_id=w.id)), w.updated_at))
  + make_interval(mins => r.decide_after_minutes)`;
const DURATION_REASONS = ['run_timeout', 'chain_duration_limit', 'task_family_duration_limit', 'work_time_limit'];
/** An execution time allowance in words: whole minutes when it is one, otherwise seconds. */
const allowance = (seconds: number) => seconds % 60 === 0 ? `${seconds / 60} minute${seconds === 60 ? '' : 's'}` : `${seconds} seconds`;

/** Built-in playbooks. Snapshotted on each item so an upgrade cannot change running work. */
export const PLAYBOOKS = {
  make_and_review: {version: 1, label: 'Make and review', stages: ['plan', 'make', 'review', 'finish']},
  review: {version: 1, label: 'Review', stages: ['review']},
  // The plan maker and reviewer use the work item's ordinary review rounds.
  plan: {version: 2, label: 'Plan', stages: ['planning', 'review']},
  // P10: a work plan's lead integrates accepted work, turns findings into items and settles items out of rounds.
  lead: {version: 1, label: 'Lead', stages: ['lead']},
} as const;

const STAGE_GUIDE: Record<Stage, string> = {
  lead: 'You are the lead of a work plan: you own its result. Do what the brief below asks: integrate accepted work as the plan says, turn findings that still need work into new items, settle an item that ran out of rounds with guidance for its maker, and ask the owner only what only the owner can decide. End with submit_turn_result type "lead".',
  plan: 'Propose a plan for the brief. Do not start the work yet. End with submit_turn_result type "plan".',
  make: 'Do the work with your own tools. When it is ready for review, end with submit_turn_result type "ready_for_review": a summary, what you checked, and where the output is: list every output in "outputs" (a file or document by path, an attached file, a link, or a branch, commit or pull request).',
  review: 'Review the work against the brief and its acceptance criteria, using your own tools and access. End with submit_turn_result type "verdict": "approve", or "changes_requested" with findings (severity, location, description; mark a finding "repeated" if you raised it in the previous round). Give every acceptance criterion, by number, a status (met, not_met or not_checked) and a short reason in "criteria". Approve only when no criterion is not met.',
  finish: 'The work was accepted. Carry out the finish instruction below, then end with submit_turn_result type "ready_for_review" summarizing what you did.',
  planning: 'You are the planner of a work plan. Read the goal and any plan document, and propose the work items that reach it. Do not do the work. End with submit_turn_result type "proposal": a briefing for the owner (what the proposal covers, what it leaves out, what to decide) and the items in order, each with a key, title, brief, acceptance criteria, a maker and a reviewer from the room\'s participants (or one or two reviewers and no maker for a review), whether a plan gate is advised, a finish instruction where one applies, the keys it depends on, and whether it can run independently. Independent items with different makers are worked on at the same time: mark an item independent only when it needs no other item\'s result and does not change the same content, and give such items to different makers where the room has them. Mark as a milestone the few items after which the owner can try something real (a test environment, a document, a sample), saying what to try: include an early tryout for anything the owner sees or uses. Only waitForMe stops the plan.',
};
// Only an explicit integration instruction qualifies. Keep the old wording for validated repository targets.
const repositoryIntegration = /^(?:after acceptance,? )?(?:integrate|merge)(?: (?:the )?(?:(?:accepted|reviewed|item|work) )?(?:branch|commit|result|work|it))? (?:in)?to [\x60]?next[\x60]?(?: from the room)?(?: and report (?:the )?(?:security and )?(?:required )?checks)?\.?$/i;
const routineIntegration = /^(?:after acceptance,? )?integrate(?: (?:the )?(?:accepted |reviewed )?(?:result|work))? into (?:a|the) non-production destination(?: and report (?:the )?(?:required )?checks)?\.?$/i;
const EXEMPTED = 'Applied the owner’s check exemptions.';
/** What the turn of a plan change is told in the room. */
const CHANGE_GUIDE = {
  write: 'Write the change of the running plan that is asked for, and nothing else. End with submit_turn_result type "change", or "change_refused" when it should not be made.',
  review: 'Review only this change of the running plan. End with submit_turn_result type "verdict", or "change_refused" when it should not be made at all.',
};
/** Connector features a role needs: every role needs `dispatch`; a planner also proposes items with a briefing. */
const ROLE_FEATURES: Record<Role, string[]> = {maker: ['dispatch'], reviewer: ['dispatch'], planner: ['dispatch', 'owner-briefing', 'work-planning'], lead: ['dispatch', 'owner-briefing', 'work-planning', 'plan-lead']};

export class WorkStore {
  readonly plans: WorkPlanStore;
  constructor(readonly store: RoomStore) { this.plans = new WorkPlanStore(this); }
  get tasks() { return this.store.tasks; }

  /** A work item row, locked for update by default. */
  async item(c: PoolClient, id: string, lock = true) {
    const row = (await c.query<Row>(`SELECT *,work_code(room_id,ref) AS code FROM work_items WHERE id=$1 AND owner_id=$2${lock ? ' FOR UPDATE' : ''}`, [id, this.store.ownerId])).rows[0];
    if (!row) throw new DomainError('work_item_not_found', 404);
    return row;
  }
  /** `by`: `stamp()` for a step the owner asked for, so it shows when an assistant took it. The server's own steps have none. */
  async event(c: PoolClient, item: Row, type: string, detail: object = {}, by: string | null = null) {
    await c.query('INSERT INTO work_events(work_item_id,type,detail,assistant) VALUES ($1,$2,$3,$4)', [item.id, type, JSON.stringify(detail), by]);
  }
  private async set(c: PoolClient, item: Row, input: Partial<{state: string; stage: Stage | null; round: number; pending: Pending | null; next_turn: NextTurn | null; paused: boolean; limits: object; briefing: StoredBriefingValue | null; criteria: object[]}>, reason = '', automatic = false) {
    // A briefing belongs to the stop it was made for: a state change without one clears it.
    let fields: Record<string, unknown> = input.state && input.briefing === undefined ? {...input, briefing: null} : input;
    if (input.pending) fields = {...fields, pending: fitPending(input.pending)};
    // The outcome follows the state and what the item waits for (P2).
    if (input.state || input.pending !== undefined) fields = {...fields, outcome: itemOutcome(String(input.state ?? item.state), (input.pending !== undefined ? input.pending : item.pending) as Pending | null)};
    if (input.state && ['waiting_for_you','ready_for_you'].includes(String(item.state))) {
      await closeAdvice(c, item.decision_id, input.state, '', false);
      fields.decision_id = randomUUID();
    }
    // Each time the item turns to the owner is a question of its own: "WEB-23 Q2".
    if (input.state && ['waiting_for_you','ready_for_you'].includes(input.state)) {
      fields.questions = Number(item.questions ?? 0) + 1;
      fields.waiting_since = (await c.query('SELECT now() AS since')).rows[0].since;
    } else if (input.state) fields.waiting_since = null;
    const entries = Object.entries(fields);
    if (!entries.length) return;
    // A sign-in request ends when the item stops waiting for it, however that happens (tool-sign-in).
    if ((item.pending as Pending | null)?.kind === 'sign_in' && input.pending !== undefined && (input.pending?.kind !== 'sign_in')) await this.endSignIn(c, item, 'cancelled');
    const json = new Set(['pending', 'next_turn', 'limits', 'briefing', 'criteria']);
    await c.query(`UPDATE work_items SET ${entries.map(([k], i) => `${k}=$${i + 2}`).join(',')},updated_at=now() WHERE id=$1`, [item.id, ...entries.map(([k, v]) => json.has(k) && v !== null ? JSON.stringify(v) : v)]);
    if (input.state && input.state !== item.state) {
      await itemTransition(c, {...item, briefing:input.briefing ?? item.briefing}, input.state, reason, automatic);
    }
    Object.assign(item, fields);
    if (fields.state) await this.event(c, item, 'state', {state: fields.state, ...(fields.pending ? {pending: fields.pending} : {}), ...(fields.outcome ? {outcome: fields.outcome} : {})});
    // A plan moves on when one of its items ends.
    if (fields.state && ['accepted', 'stopped', 'failed'].includes(String(fields.state))) await this.plans.afterItem(c, item);
  }
  /**
   * Turns started, and execution and cost of every turn's task and the tasks it handed off (each run once).
   * Cost is what agents reported, with estimates for metered agents; cost limits count metered agents only (P5).
   */
  async usage(c: PoolClient, id: unknown) {
    const row = (await c.query<{turns: string; seconds: string; cost: string; estimated: string; metered: string; unpriced: string}>(`SELECT (SELECT count(*) FROM work_turns WHERE work_item_id=$1)::text AS turns,
      coalesce(sum(${executionSecondsSql('q')}) FILTER (WHERE q.started_at IS NOT NULL),0)::text AS seconds,
      ${costColumnsSql('q')}
      FROM runs q WHERE q.chain_id IN (SELECT a.chain_id FROM task_attempts a WHERE a.task_id IN (
        WITH RECURSIVE family AS (SELECT task_id AS id FROM work_turns WHERE work_item_id=$1 UNION SELECT t.id FROM tasks t JOIN family f ON t.parent_task_id=f.id) SELECT id FROM family))`, [id])).rows[0]!;
    return {turns: Number(row.turns), seconds: Number(row.seconds), ...costColumns(row)};
  }
  /** Review-only items deliver verdicts. A make-and-review item needs its own completed maker submission. */
  private async submitted(db: Pool | PoolClient, item: Row) {
    const review = item.playbook === 'review';
    return (await db.query(`SELECT 1 FROM work_turns WHERE work_item_id=$1 AND state='done'
      AND stage=$2 AND result->>'type'=$3 LIMIT 1`, [item.id, review ? 'review' : 'make', review ? 'verdict' : 'ready_for_review'])).rowCount === 1;
  }

  /** Only a hold on a resource this turn needs can ask the owner to intervene.
   * Check capacity again: the last claim's reason can outlive the hold or a limit change. */
  private async blockingHold(db: Pool | PoolClient, taskId: unknown, reason: string) {
    if (assistant() || !['waiting_for_room', 'waiting_for_agent_claim', 'waiting_for_agent', 'agent_on_item',
      'waiting_for_connector', 'waiting_for_repository', 'waiting_for_item', 'waiting_for_parallel_place'].includes(reason)) return;
    const rows = (await db.query<Row & {hold_id: string; runId: string; computer: string; template_id: string}>(`SELECT e.id AS hold_id,e.runner_id=target.id AS same_connector,e.run_id AS "runId",machine.name AS computer,
        e.room_id=r.id AS same_room, e.instance_id=p.template_id AS same_agent,
        NOT ${parallelTaskSql('task.id')} AND (NOT e.parallel OR r.parallel_items=1) AS serial,
        e.parallel, e.repository_binding_id=r.repository_binding_id AND NOT (e.shared_repository AND b.separate_copies) AS repository,
        target.id,target.capacity_policy,target.capacity_advertisement,target.features,p.template_id,
        EXISTS (SELECT 1 FROM task_attempts a WHERE a.chain_id=q.chain_id
          AND ${taskWorkItemSql('a.task_id')}=${taskWorkItemSql('task.id')}) AS same_item
      FROM tasks task JOIN rooms r ON r.id=task.room_id JOIN room_participants p ON p.id=task.participant_id
      JOIN participant_templates t ON t.id=p.template_id JOIN runners target ON t.execution_target='runner:'||target.id::text
      JOIN execution_allocations e ON e.owner_id=task.owner_id AND e.released_at IS NULL
        AND (e.room_id=r.id OR e.runner_id=target.id OR e.repository_binding_id=r.repository_binding_id)
      JOIN runners machine ON machine.id=e.runner_id JOIN runs q ON q.id=e.run_id
      LEFT JOIN repository_bindings b ON b.id=r.repository_binding_id
      WHERE task.id=$1 AND task.owner_id=$2 AND task.active AND r.status='active'
        AND (q.status<>'running' OR q.lease_expires_at IS NULL OR q.lease_expires_at<=now())
      ORDER BY e.created_at,e.id`, [taskId, this.store.ownerId])).rows;
    const target = rows[0];
    if (!target) return;
    const blocker = (h: typeof rows[number], resource: string) => ({id: h.hold_id, runId: h.runId, computer: h.computer, resource});
    for (const h of rows) {
      if (reason === 'waiting_for_repository' && h.repository) return blocker(h, 'repository');
      if (!h.same_room) continue;
      if (h.serial || h.same_item || (reason === 'waiting_for_parallel_place' && h.parallel)) return blocker(h, 'room');
      if (h.same_agent) return blocker(h, 'agent');
    }
    const capacity = await this.store.admission.capacityBlock(db, target, target.template_id);
    for (const h of rows) {
      if (capacity === 'waiting_for_agent' && h.same_agent) return blocker(h, 'agent');
      if (capacity === 'waiting_for_connector' && h.same_connector) return blocker(h, 'connector');
    }
  }

  private async failedHold(db: Pool | PoolClient, id: unknown) {
    return (await db.query<{run_id: string; name: string}>(`${failedHoldSql('$1')} AND e.owner_id=$2 LIMIT 1`, [id, this.store.ownerId])).rows[0];
  }

  async view(c: PoolClient | null, row: Row) {
    const db = c ?? this.store.pool;
    const used = await this.usage(db as PoolClient, row.id);
    const open = (await db.query<Row>(`SELECT w.task_id, w.participant_id, w.issue_sign_in, t.approval_id, t.state AS task_state FROM work_turns w
      JOIN tasks t ON t.id=w.task_id WHERE w.work_item_id=$1 AND w.state='open'`, [row.id])).rows[0];
    const preparingSignIn = open?.issue_sign_in ?? (row.next_turn as NextTurn | null)?.issueSignIn;
    const upgradeConnector = open?.task_state === 'waiting'
      ? (await upgradesFor(db, this.store.ownerId, [String(open.participant_id)])).get(String(open.participant_id)) : undefined;
    const waitReason = row.state === 'queued' && !upgradeConnector && open?.task_state === 'waiting' ? (await this.tasks.waitReasons(db as PoolClient, [open.task_id]))[0]?.reason : undefined;
    // A failed turn can have no result. Keep its agent distinct from the author of the last result.
    const last = (await db.query<Row>(`SELECT
      (SELECT result FROM work_turns WHERE work_item_id=$1 AND result IS NOT NULL ORDER BY created_at DESC LIMIT 1) AS result,
      p.id AS participant_id, p.display_name
      FROM work_turns t JOIN room_participants p ON p.id=t.participant_id
      WHERE t.work_item_id=$1 ORDER BY t.created_at DESC LIMIT 1`, [row.id])).rows[0];
    const result = last?.result as TurnResultInput | undefined;
    const plan = (await db.query<{id: string; position: number | null; title: string}>(`SELECT p.id, i.position, p.title
      FROM work_plans p LEFT JOIN work_plan_items i ON i.plan_id=p.id AND i.work_item_id=$1
      WHERE p.room_id=$2 AND (i.id IS NOT NULL OR p.planning_item_id=$1 OR p.id=$3) LIMIT 1`,
      [row.id, row.room_id, (row.references as {lead?: {planId: string}})?.lead?.planId ?? null])).rows[0];
    const criteria = (row.criteria as unknown[] | undefined)?.length ? row.criteria : uncheckedCriteria(row.acceptance as string[]);
    const byDefault = await this.defaultOf(db as PoolClient, row);
    const checks = await this.outputsAndChecks(db as PoolClient, row);
    // Q2: an accepted item shows what its last finish integrated; an open one only an integration that still holds now.
    const finish = row.finish_target ? await this.finishOutcome(db as PoolClient, row) : null;
    const integration = finish ? (row.state === 'accepted' ? finish.recorded : finish.problem ? null : finish.integration) : null;
    const status = row.finish_target ? await this.finishStatus(db as PoolClient, row, checks.blockingChecks, integration) : null;
    const {unresolved = 0, held = false, alreadyIntegrated = null, ...finishStatus} = status ?? {};
    const signIn = await this.signInView(db as PoolClient, row);
    const proposalCount = plan && (row.pending as Pending | null)?.kind === 'review_proposal'
      ? Number((await db.query(`SELECT count(*) FROM work_plan_items i JOIN work_plans p ON p.id=i.plan_id
          WHERE p.id=$1 AND p.state NOT IN ('paused','stopped') AND i.work_item_id IS NULL AND NOT i.selected
          AND i.replaced_by='[]'`, [plan.id])).rows[0]?.count) : 0;
    const missed = row.state === 'waiting_for_you' && (row.pending as Pending | null)?.kind !== 'approval_pending' ? (await itemSteps(db, row.id)).missed : [];
    const submitted = Boolean(row.pending) && await this.submitted(db, row);
    const finding = row.pending && (row.pending as Pending).kind === 'ready' && (await db.query<{description: string}>(`SELECT result->'findings'->0->>'description' AS description FROM (
      SELECT DISTINCT ON (participant_id) result FROM work_turns
      WHERE work_item_id=$1 AND round=$2 AND stage='review' AND state='done' AND result->>'type'='verdict'
      ORDER BY participant_id,created_at DESC
    ) latest WHERE result->'findings'->0 IS NOT NULL LIMIT 1`, [row.id, row.round])).rows[0]?.description;
    const language = await this.language(db as PoolClient, row.room_id);
    const executionHold = waitReason && !row.paused ? await this.blockingHold(db, open?.task_id, waitReason) : undefined;
    const change = row.playbook === 'plan' && row.pending ? await this.plans.changes.of(db, row.id) : undefined;
    const decision = withDefault(await this.plans.changes.card(db, row, language) ?? itemCard({submitted, title: String(row.title), state: String(row.state), playbook: String(row.playbook), finishing: row.stage === 'finish',
      ...result?.type === 'question' ? {question: result.question} : {},
      merged: alreadyIntegrated ? {branch: alreadyIntegrated.target.branch, revision: alreadyIntegrated.integratedRevision} : null,
      finishRequired: row.stage === 'finish' && Boolean(finish?.problem), pending: (row.pending as Pending | null) ?? null, finishInstruction: (row.finish_instruction as string | null) ?? null,
      readings: checks.blockingChecks, notMet: (criteria as {status: string}[]).some(k => k.status === 'not_met'),
      ...typeof finding === 'string' ? {finding} : {},
      unmet: (criteria as {status: string}[]).filter(k => k.status !== 'met').length, planner: false, blocking: checks.blockingChecks.length, blockers: checks.blockingChecks.map(v => v.name + ': ' + (v.blockingReason ?? v.status)), unresolved, held, signIn, proposalCount, missedSteps: missed.length}, language), byDefault?.action ?? null, byDefault?.at ?? null);
    // Accepting any other stop of a change would end it without making it.
    if (decision && change && (row.pending as Pending).kind !== 'plan_change') decision.options = decision.options.filter(o => o.action !== 'accept');
    const briefing = row.briefing ? StoredBriefing.parse(row.briefing) : null;
    if (decision && !assistant() && (row.pending as Pending | null)?.kind === 'turn_failed') {
      const heldRun = await this.failedHold(db, row.id);
      if (heldRun) {
        const zh = builtInLanguage(language).lang === 'zh';
        const explanation = zh
          ? `运行 ${heldRun.run_id} 的结果未知。请先在 ${heldRun.name} 上确认工作已停止，再从“需要你处理”或“代理与连接”的运行详情解除占用。确认连接器正在运行后再重试。`
          : `Run ${heldRun.run_id} has an unknown outcome. Check that work stopped on ${heldRun.name}, then resolve the hold in Needs you or Agents & connections → Run details. Check the connector is running before retrying.`;
        if (briefing?.source === 'system') briefing.decision = explanation;
        decision.recommendation = briefing?.source === 'system' ? null : explanation;
        const retry = decision.options.find(o => o.action === 'answer');
        if (retry) retry.leadsTo = zh ? '请先解除占用，否则无法重试。' : 'Retry is unavailable until you resolve the hold.';
      }
    }
    const code = await this.code(db, row), asks = ['waiting_for_you','ready_for_you'].includes(String(row.state)) && Number(row.questions) > 0 && !String(row.ref).startsWith('P');
    return WorkItemView.parse({...actorOf(row), code, questionCode: asks ? `${code} Q${row.questions}` : null, id: row.id, ...executionHold ? {waitReason: 'execution_hold', executionHold: {...executionHold, language}} : waitReason ? {waitReason} : {}, roomId: row.room_id, title: row.title, brief: row.brief, acceptance: row.acceptance,
      playbook: row.playbook, playbookVersion: (row.playbook_snapshot as {version: number}).version, makerId: row.maker_id ?? null, reviewerIds: row.reviewer_ids,
      planFirst: row.plan_first, finishInstruction: row.finish_instruction ?? null, finishTarget: row.finish_target ?? null, acceptedRevision: row.accepted_revision ?? null,
      integration, finishStatus: status ? finishStatus : null, alreadyIntegrated, limits: row.limits, state: row.state, stage: row.stage ?? null,
      round: row.round, paused: row.paused, ...upgradeConnector ? {upgradeConnector} : {}, pending: row.pending ? shownPending(row.pending as Pending) : null, used, currentParticipantId: open?.participant_id ?? null, lastParticipantId: last?.participant_id, turnAgent: last?.display_name, planTitle: plan?.title, planId: plan?.id ?? null, planPosition: plan?.position ?? null, outcome: row.outcome ?? itemOutcome(String(row.state), row.pending as Pending | null), criteria, decision: identifyDecision(decision, row.decision_id, row.waiting_since), ...checks, briefing,
      ...open?.task_state === 'awaiting_approval' && open.approval_id ? {approvalId: open.approval_id} : {},
      turn: runningTurnView(await runningTurn(db as PoolClient, row.id)), signIn, missedSteps: missed.map(({participantId: _p, ...step}) => { void _p; return step; }), ...preparingSignIn && !row.pending ? {preparingSignIn} : {},
      lastResult: result ? result.type === 'verdict' ? `verdict: ${result.verdict}` : result.type : null, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at)});
  }

  /**
   * The outcome of an item's latest finish attempt (Q2). Completion is bound to that one attempt: it must have ended
   * with a result Synauta validated as it ended, and that result must still meet the item's rules now, such as the
   * checks the owner requires at this moment. An earlier attempt never stands in for a later one; it stays in history.
   * `recorded`: the integration the attempt recorded, if any; `problem`: why it cannot complete the item now.
   */
  private async finishOutcome(c: PoolClient, item: Row): Promise<{integration: FinishIntegrationInput | null; recorded: FinishIntegrationInput | null; problem: string | null}> {
    const latest = (await c.query<Row>(`SELECT id,state,result FROM work_turns WHERE work_item_id=$1 AND stage='finish' AND state<>'open' ORDER BY created_at DESC, id DESC LIMIT 1`, [item.id])).rows[0];
    if (!latest) return {integration: null, recorded: null, problem: 'no finish has run yet'};
    const event = (await c.query<Row>(`SELECT detail FROM work_events WHERE work_item_id=$1 AND type='integrated' AND detail->>'turnId'=$2 ORDER BY created_at DESC LIMIT 1`, [item.id, String(latest.id)])).rows[0];
    const {turnId: _turn, ...detail} = (event?.detail as Record<string, unknown> | undefined) ?? {}; void _turn;
    const recorded = event ? FinishIntegration.safeParse(detail).data ?? null : null;
    const result = latest.state === 'done' ? TurnResult.safeParse(latest.result).data : undefined;
    if (!result || result.type !== 'ready_for_review' || !result.integration) return {integration: null, recorded, problem: 'the latest finish did not report an integration'};
    if (!recorded) return {integration: null, recorded, problem: 'the latest finish result was not accepted'};
    // The attempt's own reported failures do not count against it; those of earlier attempts do.
    const problem = finishResultProblem(await this.finishSpec(c, item, String(latest.id)), result);
    return {integration: result.integration, recorded, problem};
  }
  /**
   * How each finish attempt of an item ended (finish-recovery), oldest first, at most the last 10: integrated (its
   * integration was validated and recorded), checks_blocking, blocked, question, failed (the turn ended without a
   * result, such as a lost connector or a timeout) or rejected (its integration was not recorded).
   */
  private async finishAttempts(c: PoolClient, itemId: unknown): Promise<{recent: Attempt[]; total: number}> {
    const turns = (await c.query<Row>(`SELECT id,task_id,state,reason,result FROM work_turns WHERE work_item_id=$1 AND stage='finish' AND state<>'open' ORDER BY created_at, id`, [itemId])).rows;
    const recorded = new Map((await c.query<Row>(`SELECT detail FROM work_events WHERE work_item_id=$1 AND type='integrated'`, [itemId])).rows.map(r => { const d = r.detail as Record<string, unknown>; return [String(d.turnId), String(d.integratedRevision)]; }));
    const blocked = new Set((await c.query<Row>(`SELECT detail->>'turnId' AS turn FROM work_events WHERE work_item_id=$1 AND type='finish_checks_blocking'`, [itemId])).rows.map(r => String(r.turn)));
    const attempts: Attempt[] = [];
    // Numbered from the first attempt; only the last 10 are described.
    for (const [n, t] of turns.entries()) {
      if (n < turns.length - 10) continue;
      const attempt = n + 1, result = t.state === 'done' ? TurnResult.safeParse(t.result).data : undefined;
      if (!result) {
        const report = await this.lastFailureReport(c, String(t.task_id));
        attempts.push({attempt, outcome: 'failed', problem: 'connector', detail: clip(`The turn ended without a result (${String(t.reason ?? 'unknown')})${report ? `; the connector last reported ${report.code}: ${report.reason}` : ''}. Whether it integrated is unknown until a retry reads the target.`, 300)});
      } else if (result.type === 'blocked') attempts.push({attempt, outcome: 'blocked', ...result.finishProblem ? {problem: result.finishProblem.kind} : {}, detail: clip(result.finishProblem ? problemLine(result.finishProblem) : result.reason, 300),
        ...result.finishProblem?.integratedRevision ? {integratedRevision: result.finishProblem.integratedRevision} : {}});
      else if (result.type === 'question') attempts.push({attempt, outcome: 'question', detail: clip(result.question, 300)});
      else if (result.type === 'sign_in') attempts.push({attempt, outcome: 'question', detail: clip(`Asked the owner to sign in ${result.signIn.tool}.`, 300)});
      else if (result.type === 'ready_for_review' && recorded.has(String(t.id))) attempts.push({attempt, outcome: blocked.has(String(t.id)) ? 'checks_blocking' : 'integrated', detail: clip(`Integrated ${result.integration?.sourceBranch ?? ''} as ${recorded.get(String(t.id))}${result.integration?.reconciled ? ', found already on the target' : ''}.`, 300), integratedRevision: recorded.get(String(t.id))!});
      else attempts.push({attempt, outcome: 'rejected', detail: clip(result.type === 'ready_for_review' && result.integration ? `Reported ${result.integration.integratedRevision}, which did not meet the item's rules: it does not complete the item, and later attempts reconcile with it instead of merging again.` : 'The result did not report an integration that could be recorded.', 300),
        ...result.type === 'ready_for_review' && result.integration ? {integratedRevision: result.integration.integratedRevision} : {}});
    }
    return {recent: attempts, total: turns.length};
  }
  /**
   * Where the finish of an item with a target stands (finish-recovery), with bounded issues, required checks that
   * block first, and what the owner or the agent does next. Null until the item has been accepted for its finish.
   */
  private async finishStatus(c: PoolClient, row: Row, blocking: {name: string; status: string; summary: string | null; blockingReason?: string | null | undefined}[], integration: FinishIntegrationInput | null) {
    const {recent: attempts, total} = await this.finishAttempts(c, row.id), pending = (row.pending as Pending | null) ?? null;
    const open = (await c.query<Row>(`SELECT 1 FROM work_turns WHERE work_item_id=$1 AND stage='finish' AND state='open'`, [row.id])).rowCount ?? 0;
    const finishing = row.stage === 'finish' || attempts.length > 0 || ['finish_unassigned', 'finish_no_source'].includes(pending?.kind ?? '');
    if (!finishing) return null;
    const latest = attempts.at(-1), count = total + (open ? 1 : 0);
    const issues: Issue[] = [];
    // Required checks that block come first, before any other issue.
    const checkIssues = row.state === 'accepted' ? [] : blocking.map(v => ({kind: 'check' as const, text: clip(`${v.name}: ${v.blockingReason ?? v.status}${v.summary ? ` (${v.summary})` : ''}`, 300)}));
    issues.push(...checkIssues);
    // Failures that no retry can resolve within one result, or that a stop left unlisted, need the owner first.
    const incomplete = row.state === 'accepted' ? null : (await this.finishSpec(c, row)).incomplete ?? null;
    if (incomplete) issues.push({kind: 'check', text: clip(`${incomplete}.`, 300)});
    // Check failures reported on an integrated commit stay listed, after the structured readings and before any other issue, until resolved.
    const unresolved = row.state === 'accepted' ? [] : (await this.unresolvedFailures(c, row)).filter(f => !blocking.some(v => checkNameKey(v.name) === checkNameKey(f.name)));
    issues.push(...unresolved.map(f => ({kind: 'check' as const, text: clip(`${f.name}: reported failing on ${f.revision.slice(0, 12)}, not resolved; read it again on that commit`, 300)})));
    let state: z.infer<typeof FinishStatusView>['state'], next: string;
    if (row.state === 'accepted') { state = 'succeeded'; next = integration ? `Done: ${integration.target.branch} holds the result at ${integration.integratedRevision}.` : 'Done.'; }
    else if (open) {
      state = row.state === 'finishing' || pending?.kind === 'approval_pending' ? 'running' : 'queued';
      next = state === 'running' ? 'The agent is integrating. Wait for its result.' : row.state === 'waiting_for_agent' ? 'Waiting for the maker\'s agent to connect.' : 'Waiting for the agent to start.';
    } else if (row.state === 'stopped' || row.state === 'failed') { state = 'failed'; next = 'The item was stopped before its finish completed; nothing more runs.'; }
    else switch (pending?.kind) {
      case 'checks_blocking': state = 'failed'; next = 'Send it back so the agent fixes or reruns the required checks on the integrated commit (it does not merge again), waive them with a note, or stop.'; break;
      case 'turn_failed': state = 'failed'; issues.push({kind: 'connector', text: latest?.detail ?? clip(pending.detail, 300)}); next = 'Answer to run the finish again: the agent first reads the target and reports an integration it finds there instead of merging again. Reconnect the agent first if it is offline.'; break;
      case 'finish_conflict': {
        const problem = latest?.problem ?? 'other'; state = 'blocked';
        // A reported check failure is a check issue: it comes right after the structured checks, before anything else.
        issues.push({kind: problem === 'connector' ? 'other' : problem === 'checks_failed' ? 'check' : problem, text: latest?.detail ?? clip(pending.detail, 300)});
        next = problem === 'conflict' || problem === 'stale_source' ? 'Send it back so the maker updates the branch, gets it reviewed again and hands in a new commit; or answer to retry the finish as it is after the target is fixed; or stop. Nothing was resolved automatically.'
          : problem === 'stale_target' ? 'Check the target branch. Answer to retry the finish once the target is as expected, send it back for new work, or stop. Nothing was overwritten.'
          : problem === 'partial' ? 'Answer to retry: the agent reads the target and completes or reports what is already there, without merging again. Or stop.'
          : problem === 'checks_failed' ? 'Send it back to fix the failure, or answer to retry: the agent reads every required check again on the integrated commit, without merging again. Or stop.'
          : 'Answer to retry the finish, send it back for new work, or stop.';
        break;
      }
      case 'finish_unassigned': state = 'blocked'; issues.push({kind: 'no_agent', text: clip(pending.detail, 300)}); next = 'Reconnect or update the maker\'s agent, or reassign the maker, then answer to start the finish.'; break;
      case 'finish_no_source': state = 'blocked'; issues.push({kind: 'no_source', text: clip(pending.detail, 300)}); next = 'Send it back so the maker hands in the branch with its full commit.'; break;
      case 'question': state = 'blocked'; issues.push({kind: 'question', text: latest?.detail ?? clip(pending.detail, 300)}); next = 'Answer the agent\'s question; the finish continues with your answer.'; break;
      case 'sign_in': state = 'blocked'; issues.push({kind: 'question', text: clip(pending.detail, 300)}); next = 'Complete the sign-in on the item\'s card; the finish continues after you confirm.'; break;
      case 'permission': state = 'blocked'; issues.push({kind: 'other', text: 'A step needed your permission and nobody answered in time, so it was not done.'}); next = 'Have the agent ask you again, or refuse the step, on the item\'s card.'; break;
      case 'blocked': {
        state = latest?.outcome === 'rejected' ? 'failed' : 'blocked';
        issues.push({kind: latest?.outcome === 'rejected' ? 'rejected' : 'other', text: clip(pending.detail.split('\n')[0] ?? '', 300)});
        next = 'Answer to run the finish again with your note, or stop.'; break;
      }
      default: state = 'blocked'; if (pending) issues.push({kind: 'other', text: clip(pending.detail, 300)}); next = pending ? 'Decide on the item\'s card.' : 'Waiting.';
    }
    const alreadyIntegrated = await this.alreadyIntegrated(c, row);
    if (incomplete && !open) next = `The finish cannot complete as it stands, and a retry alone is refused: ${incomplete}. Send the work back to start a new round of making and review; or stop.`;
    if (alreadyIntegrated && state !== 'succeeded') next = clip(`${mergedNotice(alreadyIntegrated.target.branch, alreadyIntegrated.integratedRevision, 'en')} ${next}`, 500);
    return {state, attempt: count, issues: issues.slice(0, 12), next, attempts, alreadyIntegrated, unresolved: checkIssues.length + unresolved.length + (incomplete ? 1 : 0), held: Boolean(incomplete)};
  }
  /**
   * What the work produced (P2): the outputs of the latest finish, ready_for_review and verdict results,
   * newest first, each once.
   */
  private async outputs(c: PoolClient, id: unknown, prospective?: ReportedTurn) {
    // Only results that carry outputs: a later question or blocker does not hide them.
    const all = (await c.query<Row>(`SELECT stage,participant_id,result FROM work_turns WHERE work_item_id=$1 AND state='done' AND stage IN ('make','review','finish')
      AND result->>'type' IN ('ready_for_review','verdict') ORDER BY created_at DESC`, [id])).rows;
    // The latest finish and make results, and every reviewer's latest verdict.
    const picked = new Set<string>(), rows: Row[] = [];
    for (const stage of ['finish', 'make', 'review']) for (const r of all) {
      const key = stage === 'review' ? `review:${r.participant_id}` : stage;
      if (r.stage === stage && !picked.has(key)) { picked.add(key); rows.push(r); }
    }
    const seen = new Set<string>(), list: z.infer<typeof OutputReference>[] = [];
    for (const r of rows) {
      const result = TurnResult.safeParse(r.result);
      if (!result.success || (result.data.type !== 'ready_for_review' && result.data.type !== 'verdict')) continue;
      for (const o of result.data.outputs) { const key = JSON.stringify(o); if (!seen.has(key)) { seen.add(key); list.push(o); } }
    }
    // finish-recovery: once a finish result is the latest, it says what its target branch holds. A commit or branch on
    // the target that a make or review result listed and the finish did not, such as an earlier integration a stale
    // target replaced, is history: its readings no longer decide anything. Failures bound to such a commit are still
    // followed separately (unresolvedFailures).
    const latest = prospective?.stage === 'finish' ? prospective.result : all[0]?.stage === 'finish' ? TurnResult.safeParse(all[0].result).data : undefined;
    const t = latest?.type === 'ready_for_review' ? latest.integration?.target : undefined;
    if (latest?.type === 'ready_for_review' && t) {
      const listed = new Set(latest.outputs.map(o => JSON.stringify(o)));
      return list.filter(o => !((o.kind === 'commit' || o.kind === 'branch') && o.repository.toLowerCase() === t.repository.toLowerCase() && o.branch === t.branch) || listed.has(JSON.stringify(o))).slice(0, 24);
    }
    return list.slice(0, 24);
  }

  /** The outputs' external checks (Q2): the latest report of each across the item's maker and reviewer results. */
  private async outputsAndChecks(c: PoolClient, row: Row) {
    const outputs = await this.outputs(c, row.id);
    const {blocking, settled: _settled, required: _required, requiredChecks: _checks, deliveredRevisions: _delivered, ...rest} = await this.externalChecks(c, row, outputs); void _settled; void _required; void _checks; void _delivered;
    return {outputs, ...rest, blockingChecks: blocking};
  }
  /**
   * The item's check gate (Q2): the checks of its latest outputs, which of them block completion, how many
   * required checks there are, and the check names the owner does not require.
   */
  async checkGate(c: PoolClient, item: Row, prospective?: ReportedTurn) {
    const outputs = await this.outputs(c, item.id, prospective);
    // A result not recorded yet lists its outputs too: the gate as it would stand with it.
    if (prospective && (prospective.result.type === 'verdict' || prospective.result.type === 'ready_for_review'))
      for (const o of prospective.result.outputs) if (!outputs.some(x => JSON.stringify(x) === JSON.stringify(o))) outputs.push(o);
    return this.externalChecks(c, item, outputs, prospective);
  }
  /** Read all three scopes at decision time. Never copy inherited names into a narrower setting. */
  private async notRequired(c: PoolClient, item: Row) {
    const own = (item.checks_not_required as string[] | undefined) ?? [];
    const inherited = (await c.query<{plan: string[] | null; room: string[]}>(`SELECT p.checks_not_required AS plan, r.checks_not_required AS room
      FROM rooms r LEFT JOIN work_plan_items pi ON pi.work_item_id=$1 LEFT JOIN work_plans p ON p.id=pi.plan_id
      WHERE r.id=$2`, [item.id, item.room_id])).rows[0]!;
    const names = new Map<string, string>();
    for (const name of [...own, ...(inherited.plan ?? []), ...inherited.room]) {
      const key = checkNameKey(name);
      if (!names.has(key)) names.set(key, publicText(name, 200));
    }
    return {own, all: [...names.values()]};
  }
  private async externalChecks(c: PoolClient, item: Row, outputs: z.infer<typeof OutputReference>[], prospective?: ReportedTurn) {
    const id = item.id;
    const names = await this.notRequired(c, item);
    const options: GateOptions = {notRequired: names.all, waivers: (item.check_waivers as GateOptions['waivers']) ?? []};
    const rows = (await c.query<Row>(`SELECT id,stage,participant_id,round,result FROM work_turns WHERE work_item_id=$1 AND state='done' AND stage IN ('make','review','finish')
      AND result->>'type' IN ('ready_for_review','verdict') ORDER BY created_at, id`, [id])).rows;
    options.accepted = await this.acceptedWork(c, id);
    const {checks, hidden, hiddenCurrent, outputKeys, blocking, settled, required, requiredChecks, deliveredRevisions} = externalCheckViews([...rows.flatMap(r => {
      const result = TurnResult.safeParse(r.result);
      return result.success ? [{turnId: String(r.id), stage: String(r.stage), participantId: String(r.participant_id), round: Number(r.round), result: result.data}] : [];
    }), ...prospective ? [prospective] : []], outputs, options);
    // The page groups checks under outputs by these keys, so it never guesses with less history than the server.
    return {externalChecks: checks, externalChecksHidden: hidden, externalChecksHiddenCurrent: hiddenCurrent, outputKeys, blocking, settled, required, requiredChecks, deliveredRevisions,
      checksNotRequired: names.all, itemChecksNotRequired: names.own};
  }

  /**
   * What each finish turn that reported a check its system does not run integrated, with the checks of that reviewed
   * commit as stored when the work was accepted (check-applicability). The pin in force when the turn started decides,
   * so a later acceptance changes nothing about an earlier finish.
   */
  private async acceptedWork(c: PoolClient, itemId: unknown): Promise<AcceptedWork[]> {
    const rows = (await c.query<Row>(`SELECT t.id,t.result->'integration' AS integration,(SELECT e.detail->'sources' FROM work_events e WHERE e.work_item_id=t.work_item_id
        AND e.type='finish_pinned' AND e.created_at<=t.created_at ORDER BY e.created_at DESC, e.id DESC LIMIT 1) AS sources
      FROM work_turns t WHERE t.work_item_id=$1 AND t.stage='finish' AND t.state='done' AND t.result ? 'integration'
        AND t.result->'externalChecks' @> '[{"status":"not_applicable"}]'`, [itemId])).rows;
    return rows.flatMap(r => {
      const i = FinishIntegration.safeParse(r.integration).data;
      const source = ((r.sources as {branch: string; revision: string; reviewed?: ReviewedCheck[]}[] | null) ?? []).find(x => x.branch === i?.sourceBranch && x.revision === i.sourceRevision);
      return i && source ? [{turnId: String(r.id), sourceRevision: i.sourceRevision, integratedRevision: i.integratedRevision, reviewed: source.reviewed ?? []}] : [];
    });
  }

  /** Validates a role holder: an enabled agent participant of this room. */
  async participant(c: PoolClient, roomId: string, id: string, role: Role = 'maker') {
    const row = (await c.query<Row>(`SELECT p.*,t.kind,t.enabled AS template_enabled,r.features AS runner_features FROM room_participants p JOIN participant_templates t ON t.id=p.template_id
      LEFT JOIN runners r ON 'runner:'||r.id::text=t.execution_target AND r.owner_id=t.owner_id WHERE p.id=$1 AND p.room_id=$2`, [id, roomId])).rows[0];
    if (!row || !row.enabled || !row.template_enabled || row.kind !== 'agent') throw new DomainError('work_role_unavailable', 409);
    // Work item roles need a connector that can submit structured turn results (0.4 or later).
    // A planner proposes items (0.4.1 or later).
    if (!ROLE_FEATURES[role].every(f => Array.isArray(row.runner_features) && row.runner_features.includes(f))) throw new DomainError('work_connector_update_required', 409);
    return row;
  }

  async planParticipant(c: PoolClient, roomId: string, id: string, feature?: z.infer<typeof WorkFeature>) {
    const p = await this.participant(c, roomId, id, 'planner');
    if (!['reviewed-plans','criteria-status', ...feature ? [feature] : []].every(f => (p.runner_features as string[]).includes(f))) throw new DomainError('work_connector_update_required', 409);
  }

  async create(roomId: string, input: WorkItemInput) {
    return this.store.transaction(async c => {
      const room = await this.store.room(c, roomId, true);
      needs('start_plans');
      // As for a plan: where the room accepts reviewed work, starting it also lets it be accepted.
      if (await authorized(c, room, 'accept') === 'automatic') needs('accept_work');
      limitsWithin(room, input);
      return this.view(c, await this.createIn(c, room, input, false, null, null, assistant()?.name, stamp()));
    });
  }
  /** Checks that a room can take work items and that the roles are available. */
  async validate(c: PoolClient, room: Row, input: WorkItemInput) {
    if (room.status !== 'active') throw new DomainError('room_not_active', 409);
    if (room.mode !== 'collaborative') throw new DomainError('work_needs_collaborative_room', 409);
    for (const id of [...input.makerId ? [input.makerId] : [], ...input.reviewerIds]) await this.participant(c, String(room.id), id);
  }
  /**
   * Creates and starts a work item. Caller holds the room lock. With strict, a first turn that cannot
   * start throws instead of leaving the item waiting, so a work plan can roll it back and pause.
   */
  /**
   * `planRef`: its number, when it is an item of a plan. `planId`: the plan the item belongs to, so its first turn is held to the plan's allowance (P5). `textBy`: the
   * assistant that wrote the item's text, which its agents are told; `by`: the assistant that made the item itself.
   */
  async createIn(c: PoolClient, room: Row, input: WorkItemInput, strict = false, planId: string | null = null, planRef: string | null = null, textBy?: string | null, by: string | null = null) {
    const roomId = String(room.id);
    await this.validate(c, room, input);
    await this.references(c, roomId, input.messageIds, input.attachmentIds);
    const limits = WorkLimits.parse(input.limits);
    const playbook = PLAYBOOKS[input.playbook];
    // The brief is posted once; every turn reads it from the room and from its instructions.
    const itemId = randomUUID(), ref = planRef ?? await this.nextRef(c, roomId);
    const brief = await this.store.append(c, roomId, 'system', 'Work item', [`Work item: ${room.code}-${ref} ${input.title}`, `Playbook: ${playbook.label}`, workTextNotice(textBy), input.brief, input.acceptance.length ? 'Acceptance criteria:\n' + input.acceptance.map(a => `- ${a}`).join('\n') : '', input.finishInstruction ? `Finish instruction: ${input.finishInstruction}` : '', input.finishTarget ? `Finish target: ${targetText(input.finishTarget)}` : ''].filter(Boolean).join('\n\n'), {destination: {kind: 'item', id: itemId}});
    const row = (await c.query<Row>(`INSERT INTO work_items(owner_id,room_id,title,brief,acceptance,playbook,playbook_snapshot,maker_id,reviewer_ids,plan_first,finish_instruction,"references",limits,state,stage,round,finish_target,id,assistant,ref)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'queued',NULL,1,$14,$15,$16,$17) RETURNING *`, [this.store.ownerId, roomId, input.title, input.brief, JSON.stringify(input.acceptance), input.playbook, JSON.stringify(playbook),
      input.makerId ?? null, JSON.stringify(input.reviewerIds), input.planFirst, input.finishInstruction, JSON.stringify({briefMessageId: brief.id, messageIds: input.messageIds, attachmentIds: input.attachmentIds, ...textBy ? {by: textBy} : {}}), JSON.stringify(limits),
      input.finishTarget ? JSON.stringify(input.finishTarget) : null, itemId, by, ref])).rows[0]!;
    await this.event(c, row, 'created', {playbook: input.playbook, version: playbook.version}, by);
    const first: NextTurn = input.playbook === 'review'
      ? {stage: 'review', role: 'reviewer', participantId: input.reviewerIds[0]!, round: 1, carry: ''}
      : {stage: input.planFirst ? 'plan' : 'make', role: 'maker', participantId: input.makerId!, round: 1, carry: ''};
    // start updates the row it is given, and the caller returns this row.
    row.plan_id = planId;
    await this.start(c, room, row, first, strict);
    return row;
  }

  /** Takes the room's next number, as the database does for a row without one. */
  private async nextRef(c: PoolClient, roomId: string) {
    return (await c.query<{ref: string}>('UPDATE rooms SET next_ref=next_ref+1 WHERE id=$1 RETURNING (next_ref-1)::text AS ref', [roomId])).rows[0]!.ref;
  }
  /**
   * Creates and starts the work item that runs a plan's planning turns (P1). Its brief is the goal;
   * its role holder is the planner. Caller holds the room lock.
   */
  async createPlanning(c: PoolClient, room: Row, input: {ref: string; title: string; brief: string; plannerId: string; reviewerId: string | null; messageIds: string[]; attachmentIds: string[]; carry: string; textBy?: string | null; questions?: readonly string[]}) {
    const roomId = String(room.id);
    await this.participant(c, roomId, input.plannerId, 'planner');
    await this.references(c, roomId, input.messageIds, input.attachmentIds);
    const playbook = input.reviewerId ? PLAYBOOKS.plan : {version: 1, label: 'Plan', stages: ['planning']};
    const itemId = randomUUID();
    const brief = await this.store.append(c, roomId, 'system', 'Work item', [`Work item: ${room.code}-${input.ref} ${input.title}`, `Playbook: ${playbook.label}`, workTextNotice(input.textBy), input.brief].filter(Boolean).join('\n\n'), {destination: {kind: 'item', id: itemId}});
    const row = (await c.query<Row>(`INSERT INTO work_items(owner_id,room_id,title,brief,acceptance,playbook,playbook_snapshot,maker_id,reviewer_ids,plan_first,finish_instruction,"references",limits,state,stage,round,id,ref)
      VALUES ($1,$2,$3,$4,$11,'plan',$5,$6,$12,false,NULL,$7,$8,'queued',NULL,1,$9,$10) RETURNING *`, [this.store.ownerId, roomId, input.title, input.brief, JSON.stringify(playbook), input.plannerId,
      JSON.stringify({briefMessageId: brief.id, messageIds: input.messageIds, attachmentIds: input.attachmentIds, ...input.textBy ? {by: input.textBy} : {}}), JSON.stringify(WorkLimits.parse({})), itemId, input.ref,
      JSON.stringify(input.reviewerId ? input.questions ?? PLAN_QUESTIONS : []), JSON.stringify(input.reviewerId ? [input.reviewerId] : [])])).rows[0]!;
    await this.event(c, row, 'created', {playbook: 'plan', version: playbook.version});
    await this.start(c, room, row, {stage: 'planning', role: 'planner', participantId: input.plannerId, round: 1, carry: input.carry});
    return row;
  }
  /**
   * Starts a lead turn for a plan (P10): a work item of its own, so it has the same limits, visibility and
   * briefings as other work. `lead` says why the lead is called. Caller holds the room lock.
   */
  async createLead(c: PoolClient, room: Row, input: {ref: string; title: string; brief: string; leadId: string; carry: string; textBy?: string | null; lead: {reason: 'accepted' | 'out_of_rounds' | 'owner_answered'; itemId: string | null; itemTitle: string; planId: string}}) {
    const roomId = String(room.id);
    await this.participant(c, roomId, input.leadId, 'lead');
    const playbook = PLAYBOOKS.lead;
    const itemId = randomUUID();
    const brief = await this.store.append(c, roomId, 'system', 'Work item', [`Work item: ${room.code}-${input.ref} ${input.title}`, `Playbook: ${playbook.label}`, workTextNotice(input.textBy), input.brief].filter(Boolean).join('\n\n'), {destination: {kind: 'item', id: itemId}, about: {kind: 'plan', id: input.lead.planId}});
    const row = (await c.query<Row>(`INSERT INTO work_items(owner_id,room_id,title,brief,acceptance,playbook,playbook_snapshot,maker_id,reviewer_ids,plan_first,finish_instruction,"references",limits,state,stage,round,id,ref)
      VALUES ($1,$2,$3,$4,'[]','lead',$5,$6,'[]',false,NULL,$7,$8,'queued',NULL,1,$9,$10) RETURNING *`, [this.store.ownerId, roomId, input.title.slice(0, 200), input.brief.slice(0, 20000), JSON.stringify(playbook), input.leadId,
      JSON.stringify({briefMessageId: brief.id, messageIds: [], attachmentIds: [], lead: input.lead, ...input.textBy ? {by: input.textBy} : {}}), JSON.stringify(WorkLimits.parse({rounds: 1})), itemId, input.ref])).rows[0]!;
    await this.event(c, row, 'created', {playbook: 'lead', version: playbook.version});
    row.plan_id = input.lead.planId;
    await this.start(c, room, row, {stage: 'lead', role: 'lead', participantId: input.leadId, round: 1, carry: input.carry});
    return row;
  }
  /**
   * The lead settled an item that ran out of rounds (P10): two more rounds, and the maker continues with the
   * lead's guidance. Once per item; the next time the rounds run out, the owner decides.
   */
  async settleByLead(c: PoolClient, room: Row, itemId: string, guidance: string) {
    const item = await this.item(c, itemId);
    const next = item.next_turn as NextTurn | null;
    if (item.state !== 'waiting_for_agent' || (item.pending as Pending | null)?.kind !== 'with_lead' || !next) return false;
    const limits = WorkLimits.parse(item.limits);
    await this.set(c, item, {limits: {...item.limits as object, rounds: Math.min(limits.rounds + 2, 12)}});
    await this.auto(c, item, 'run', 'lead_settled', 'the plan\'s lead settled the finding and gave the maker two more rounds');
    await this.start(c, room, item, {...next, carry: `The plan's lead settles the finding:\n${guidance}\n\n${next.carry}`.slice(0, 3000)});
    return true;
  }
  /** The lead could not settle an item out of rounds: the owner decides, as without a lead (P10). */
  async escalateFromLead(c: PoolClient, itemId: string) {
    const item = await this.item(c, itemId);
    if (item.state !== 'waiting_for_agent' || (item.pending as Pending | null)?.kind !== 'with_lead') return;
    const limits = WorkLimits.parse(item.limits);
    await this.wait(c, item, {kind: 'limit', detail: `The round limit (${limits.rounds}) is reached and the plan's lead could not settle it. Extend the limits to continue or stop the work.`}, item.next_turn as NextTurn | null,
      await this.system(c, item, {reason: 'limit', limit: 'rounds', value: String(limits.rounds)}));
  }
  /** Checks that referenced messages and files belong to the room. */
  private async references(c: PoolClient, roomId: string, messageIds: string[], attachmentIds: string[]) {
    if (messageIds.length && (await c.query('SELECT id FROM messages WHERE room_id=$1 AND id=ANY($2::uuid[])', [roomId, messageIds])).rowCount !== messageIds.length) throw new DomainError('work_reference_unavailable', 409);
    if (attachmentIds.length && (await c.query("SELECT id FROM attachments WHERE owner_id=$1 AND room_id=$2 AND message_id IS NOT NULL AND state='ready' AND id=ANY($3::uuid[])", [this.store.ownerId, roomId, attachmentIds])).rowCount !== attachmentIds.length) throw new DomainError('work_reference_unavailable', 409);
  }

  /**
   * Whether the room's table lets Synauta do this for the item now (C1). A plan or target that an exception names counts;
   * a paused item or room, and an archived one, always wait.
   */
  private async may(c: PoolClient, room: Row, item: Row, row: AuthorizationRow, targets: Target[] = []) {
    if (item.paused || room.paused || room.status !== 'active') return false;
    const plan = await this.plans.planOf(c, item.id);
    return await authorized(c, room, row, {itemId: String(item.id), targets: [...targets, ...plan ? [{target: planTarget(plan)}] : []]}) === 'automatic';
  }
  /** Records what Synauta did without the owner, and the row that allowed it. */
  private async automatic(c: PoolClient, item: Row, row: AuthorizationRow | null, what: string, description: string, detail: object = {}) {
    await this.event(c, item, 'automatic', {what, ...row ? {row} : {}, description, stage: item.stage, round: item.round, ...detail});
  }
  private async done(c: PoolClient, item: Row, what: string, match: object = {}) {
    return Boolean((await c.query("SELECT 1 FROM work_events WHERE work_item_id=$1 AND type='automatic' AND detail @> $2::jsonb LIMIT 1", [item.id, JSON.stringify({what, ...match})])).rowCount);
  }

  /** Grow only the exhausted dimensions. The plan still caps execution at claim time. */
  private async extendWithinPlan(c: PoolClient, room: Row, item: Row, next: NextTurn) {
    if (item.playbook === 'lead' || !await this.may(c, room, item, 'run')) return false;
    const plan = await this.plans.allowanceFor(c, item.id);
    const metered = await this.metered(c, next.participantId);
    if (!plan || plan.plan.state !== 'running' || planStop(plan, metered)) return false;
    const before = WorkLimits.parse(item.limits), used = await this.usage(c, item.id);
    const after = {...before, rounds: Math.max(before.rounds, next.round), turns: Math.max(before.turns, used.turns + 1)};
    if (before.seconds - used.seconds < 1) {
      after.seconds = Math.min(WORK_LIMIT_MAXIMUMS.seconds, Math.floor(used.seconds + Math.min(before.turnSeconds, plan.secondsLeft)));
      if (after.seconds - used.seconds < 1) return false;
    }
    const cost = before.costUsd ?? RoomLimits.parse(room.limits).maxChainCostUsd;
    if (metered && cost != null && used.meteredUsd >= cost) {
      if (plan.limits.costUsd == null || before.costUsd == null) return false;
      after.costUsd = Math.min(10000, used.meteredUsd + (plan.limits.costUsd - plan.used.meteredUsd));
      if (after.costUsd <= used.meteredUsd) return false;
    }
    if (!WorkLimits.safeParse(after).success || canonical(before) === canonical(after)) return false;
    await this.set(c, item, {limits: after});
    await this.automatic(c, item, 'run', 'extended', 'Extended this item within the remaining plan allowance.', {before, after});
    return true;
  }

  /** The item's code. Rows from other queries do not bring it. */
  async code(c: PoolClient | Pool, item: Row) {
    return String(item.code ??= (await c.query<{code: string}>('SELECT work_code($1,$2) AS code', [item.room_id, item.ref])).rows[0]!.code);
  }
  /** The item in a sentence for the room: `WEB-23 "Choose a venue"`. */
  private async named(c: PoolClient, item: Row) { return named(await this.code(c, item), String(item.title)); }
  /** The item where one text names it, such as a briefing: `WEB-23 Choose a venue`. */
  private async label(c: PoolClient, item: Row) { return `${await this.code(c, item)} ${String(item.title)}`; }

  /** Starts a turn, or parks the item when paused or out of allowance. Caller holds the room lock. */
  private async start(c: PoolClient, room: Row, item: Row, next: NextTurn, strict = false) {
    if (item.paused) { await this.set(c, item, {state: 'queued', next_turn: next, pending: null}); await this.plans.placeFreed(c, item); return; }
    // An item that a change of the plan affects waits until the change is decided. Accepted work still finishes.
    if (next.stage !== 'finish' && await this.plans.changes.holds(c, item.id)) { await this.holdForChange(c, item, next); return; }
    // A kept result needs no place in the order; the turn that follows from it does.
    if (next.replay) {
      const {replay, ...again} = next, turn = (await c.query<Row>('SELECT * FROM work_turns WHERE id=$1', [replay])).rows[0]!;
      await this.set(c, item, {next_turn: null});
      await this.afterResult(c, room, item, turn, TurnResult.parse(turn.result), again);
      return;
    }
    // P10: an item answered while another item of its plan works waits for it; items run one at a time.
    if (await this.plans.holds(c, item)) {
      const answered = Boolean(item.pending);
      await this.set(c, item, {state: 'queued', next_turn: next, pending: null});
      await this.event(c, item, 'held', {});
      await this.store.append(c, String(item.room_id), 'system', 'Work item', `Work item ${await this.named(c, item)}: ${answered ? 'your answer' : 'its next step'} is kept. Another item of the plan is working, so this one goes on when that one finishes or stops for you.`, {destination: {kind: 'item', id: String(item.id)}});
      return;
    }
    this.store.refreshProject(room);
    // Q2: only an agent whose connector reports integrations carries out a finish with a target; otherwise the owner reassigns or reconnects.
    if (next.stage === 'finish' && item.finish_target) {
      // Without a reviewed branch at a known commit there is nothing to integrate: the work goes back to the maker, not to a finish.
      if (!((item.finish_sources as unknown[] | null) ?? []).length) {
        await this.wait(c, item, {kind: 'finish_no_source', detail: `The maker's accepted hand-in names no branch of ${FinishTarget.parse(item.finish_target).repository} at a full commit, so there is nothing to integrate. Send the work back so the maker hands in the branch with its commit, or stop.`},
          null, await this.system(c, item, {reason: 'cannot_start', code: 'finish_no_source', role: next.role}));
        return;
      }
      const problem = await this.finishIneligible(c, String(room.id), next.participantId);
      if (problem) { await this.wait(c, item, {kind: 'finish_unassigned', detail: `${problem} Reassign the maker or reconnect its agent, then answer to start the finish.`}, next, await this.system(c, item, {reason: 'cannot_start', code: 'finish_unassigned', role: next.role})); return; }
    }
    const limits = WorkLimits.parse(item.limits), used = await this.usage(c, item.id);
    const roomLimits = RoomLimits.parse(room.limits);
    // A cost limit counts metered agents only, applies only when the owner set one, and holds only a turn of a
    // metered agent (P5): other agents are limited by time and turns alone.
    const metered = await this.metered(c, next.participantId);
    const cost = limits.costUsd ?? roomLimits.maxChainCostUsd;
    const overCost = metered && cost != null && used.meteredUsd >= cost;
    const stop: Extract<SystemStop, {reason: 'limit'}> | null = next.round > limits.rounds ? {reason: 'limit', limit: 'rounds', value: String(limits.rounds)}
      : used.turns >= limits.turns ? {reason: 'limit', limit: 'turns', value: String(limits.turns)}
      : limits.seconds - used.seconds < 1 ? {reason: 'limit', limit: 'time', value: allowance(limits.seconds)}
      : overCost ? {reason: 'limit', limit: 'cost', value: `$${cost}`} : null;
    const over = next.round > limits.rounds ? `The round limit (${limits.rounds}) is reached.`
      : used.turns >= limits.turns ? `The turn limit (${limits.turns}) is reached.`
      // A turn needs at least one whole second: run limits are whole seconds and must not exceed what is left.
      : limits.seconds - used.seconds < 1 ? `The execution time allowance (${allowance(limits.seconds)}) is used up.`
      : overCost ? `The cost limit for metered agents ($${cost}) is used up.` : null;
    if (over && strict) throw new DomainError('work_allowance_used_up', 409);
    // An item of a plan with a lead that runs out of rounds goes to the lead first, once (P10).
    const leadPlan = over && stop?.limit === 'rounds' && next.role === 'maker' && !strict && await this.may(c, room, item, 'run') ? await this.plans.leadSettles(c, item) : null;
    if (leadPlan) {
      await this.set(c, item, {state: 'waiting_for_agent', pending: {kind: 'with_lead', detail: 'The round limit is reached; the plan\'s lead is settling the finding.'}, next_turn: next});
      await this.plans.nextLead(c, room, leadPlan);
      return;
    }
    if (over && await this.extendWithinPlan(c, room, item, next)) {
      await this.start(c, room, item, next);
      return;
    }
    if (over) { await this.wait(c, item, {kind: 'limit', detail: over + ' Extend the limits to continue or stop the work.'}, next, await this.system(c, item, stop!)); return; }
    // The plan's allowance covers its items (P5): when it is used up the turn waits and the plan pauses for the owner.
    const plan = await this.plans.allowanceFor(c, item.id, (item.plan_id as string | undefined) ?? null);
    const planHold = plan ? planStop(plan, metered) : null;
    if (plan && planHold) {
      if (strict) throw new DomainError('work_plan_allowance_used_up', 409);
      await this.holdForPlan(c, item, next);
      await this.plans.limitReached(c, plan.plan, planHold);
      return;
    }
    const request = await this.turnRequest(c, item, next, used);
    let task: Row;
    try { task = await this.tasks.createTurnTask(c, String(item.room_id), request); }
    catch (error) {
      if (!(error instanceof DomainError) || strict) throw error;
      await this.wait(c, item, {kind: 'turn_failed', detail: `The turn could not start: ${error.code}. Reassign the role or reconnect the agent, then answer to retry.`}, next, await this.system(c, item, {reason: 'cannot_start', code: error.code, role: next.role}));
      return;
    }
    // A turn runs for the item's turn limit (P3), never longer than the item's remaining execution time (at least 1 s, checked above).
    // The room's per-reply limit does not cap work turns; its workflow allowance grows to fit one turn.
    const remaining = Math.max(1, Math.floor(Math.min(limits.seconds - used.seconds, plan?.secondsLeft ?? Infinity))), turnSeconds = Math.min(limits.turnSeconds, remaining);
    const taskLimits = RoomLimits.parse(task.work_limits);
    await c.query('UPDATE tasks SET work_limits=$2 WHERE id=$1', [task.id, JSON.stringify({...taskLimits, maxChainSeconds: Math.min(Math.max(taskLimits.maxChainSeconds, turnSeconds), remaining), maxRunSeconds: turnSeconds})]);
    // The turn keeps the briefing language it was given; a later room change applies to later turns.
    await c.query('INSERT INTO work_turns(work_item_id,task_id,round,stage,role,participant_id,carry,briefing_language,issue_sign_in) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [item.id, task.id, next.round, next.stage, next.role, next.participantId, next.carry.slice(0, 8000), String(room.briefing_language ?? 'en'), next.issueSignIn ?? null]);
    await this.set(c, item, {state: next.stage === 'finish' ? 'finishing' : 'queued', stage: next.stage, round: next.round, pending: null, next_turn: null});
    await this.event(c, item, 'turn_started', {...next.role === 'reviewer' ? {reviewerIndex: (item.reviewer_ids as string[]).indexOf(next.participantId)} : {}, stage: next.stage, role: next.role, round: next.round, participantId: next.participantId, taskId: task.id});
  }
  /**
   * Takes back the open turn while its agent has not started it, so pause holds it and a
   * reassigned role receives it. A turn that started, or waits for an approval, keeps running.
   */
  private async withdrawUnstarted(c: PoolClient, room: Row, item: Row): Promise<NextTurn | null> {
    const turn = (await c.query<Row>("SELECT w.*,t.state AS task_state,t.active AS task_active FROM work_turns w JOIN tasks t ON t.id=w.task_id WHERE w.work_item_id=$1 AND w.state='open'", [item.id])).rows[0];
    if (!turn || turn.result || !turn.task_active || !['waiting', 'running'].includes(String(turn.task_state))) return null;
    const started = (await c.query("SELECT 1 FROM task_attempts a JOIN runs q ON q.chain_id=a.chain_id WHERE a.task_id=$1 AND (q.started_at IS NOT NULL OR q.status<>'queued')", [turn.task_id])).rowCount;
    if (started) return null;
    await c.query('DELETE FROM work_turns WHERE id=$1', [turn.id]);
    await this.tasks.cancelTree(c, room, String(turn.task_id));
    await this.event(c, item, 'turn_withdrawn', {stage: turn.stage, role: turn.role, round: turn.round, participantId: turn.participant_id, taskId: turn.task_id});
    return {stage: turn.stage as Stage, role: turn.role as Role, participantId: String(turn.participant_id), round: Number(turn.round), carry: String(turn.carry ?? ''), ...turn.issue_sign_in ? {issueSignIn: String(turn.issue_sign_in)} : {}};
  }
  private async holdForChange(c: PoolClient, item: Row, next: NextTurn) {
    await this.set(c, item, {state: 'queued', next_turn: next, pending: null});
    await this.event(c, item, 'held_for_change', {stage: next.stage, role: next.role, round: next.round});
  }
  /** Takes back a turn that no agent started, because a change of the plan affects its item. */
  async park(c: PoolClient, room: Row, id: string) {
    const item = await this.item(c, id), next = ACTIVE.includes(String(item.state)) ? await this.withdrawUnstarted(c, room, item) : null;
    if (next) await this.holdForChange(c, item, next);
  }
  /** Tells the agent that asked for a change what became of it, with its item's next turn. */
  async tell(c: PoolClient, id: string, participantId: unknown, text: string) {
    const item = await this.item(c, id), next = item.next_turn as NextTurn | null;
    if (next && !next.replay && next.participantId === participantId) await this.set(c, item, {next_turn: {...next, carry: [next.carry, text].filter(Boolean).join('\n\n')}});
  }
  /**
   * A change of the plan touched this item: it starts over with its new text, or ends. While a turn runs nothing happens;
   * the end of that turn comes back here.
   */
  async changed(c: PoolClient, room: Row, id: string, what: string, carry: string) {
    const item = await this.item(c, id);
    if (!OPEN.includes(String(item.state))) return;
    await this.withdrawUnstarted(c, room, item);
    if ((await c.query("SELECT 1 FROM work_turns WHERE work_item_id=$1 AND state='open'", [id])).rowCount) return;
    if (what !== 'changed') { await this.set(c, item, {state: 'stopped', stage: null, pending: null, next_turn: null}); return; }
    const {title, brief, acceptance} = (await c.query<{spec: WorkItemInput}>('SELECT spec FROM work_plan_items WHERE work_item_id=$1', [id])).rows[0]!.spec;
    const message = await this.store.append(c, String(item.room_id), 'system', 'Work item', `Work item ${named(await this.code(c, item), title)} after a change of the plan:\n\n${brief}\n\nAcceptance criteria:\n${acceptance.map(a => `- ${a}`).join('\n')}`, {destination: {kind: 'item', id}});
    const fields = {title, brief, acceptance, references: {...item.references as object, briefMessageId: message.id}};
    await c.query('UPDATE work_items SET title=$2,brief=$3,acceptance=$4,"references"=$5 WHERE id=$1', [id, title, brief, JSON.stringify(acceptance), JSON.stringify(fields.references)]);
    Object.assign(item, fields);
    await this.set(c, item, {criteria: [], limits: this.extraRound(item)});
    const maker = {role: 'maker' as const, participantId: String(item.maker_id), carry};
    await this.start(c, room, item, item.playbook === 'review' ? {stage: 'review', role: 'reviewer', participantId: (item.reviewer_ids as string[])[0]!, round: Number(item.round) + 1, carry}
      : item.stage === 'plan' ? {...maker, stage: 'plan', round: 1} : {...maker, stage: 'make', round: Number(item.round) + 1});
  }
  /** One more round than the item's limit: the new round is not the agents' doing. */
  private extraRound(item: Row) { return {...item.limits as object, rounds: Math.min(WorkLimits.parse(item.limits).rounds + 1, WORK_LIMIT_MAXIMUMS.rounds)}; }
  /** Moves a change of the plan on: to its maker, its reviewer or the owner, or to its end. */
  private async changeStep(c: PoolClient, room: Row, item: Row, {step, text}: ChangeStep, briefing: () => Promise<StoredBriefingValue>) {
    if (step === 'owner') { await this.wait(c, item, {kind: 'plan_change', detail: text}, null, await briefing()); return; }
    if (step === 'review') { await this.start(c, room, item, {stage: 'review', role: 'reviewer', participantId: (item.reviewer_ids as string[])[0]!, round: Number(item.round), carry: text}); return; }
    if (step === 'write') {
      await this.set(c, item, {limits: this.extraRound(item)});
      await this.start(c, room, item, {stage: 'planning', role: 'planner', participantId: String(item.maker_id), round: Number(item.round) + 1, carry: text});
      return;
    }
    await this.set(c, item, {state: step === 'applied' ? 'accepted' : 'stopped', stage: null, pending: null, next_turn: null});
  }
  private async wait(c: PoolClient, item: Row, pending: Pending, next: NextTurn | null, briefing: StoredBriefingValue, announce = true) {
    await this.set(c, item, {state: 'waiting_for_you', pending, next_turn: next, briefing});
    if (announce) await this.announce(c, item, 'item', briefing);
    // While the owner decides, the plan goes on with what does not depend on this item (P10).
    await this.plans.itemWaits(c, item);
  }
  /** Stops the item for the owner as ready to accept, with a briefing. */
  private async ready(c: PoolClient, item: Row, detail: string, briefing: StoredBriefingValue) {
    await this.set(c, item, {state: 'ready_for_you', pending: {kind: 'ready', detail}, next_turn: null, briefing});
    await this.announce(c, item, 'item', briefing);
    await this.plans.itemWaits(c, item);
  }
  /** Posts the briefing to the room, first, with a pointer to the technical detail. */
  private async announce(c: PoolClient, item: Row, kind: 'item' | 'done', briefing: StoredBriefingValue) {
    await this.store.append(c, String(item.room_id), 'system', 'Work item', briefingMessage(kind, await this.label(c, item), briefing), {destination: {kind: 'item', id: String(item.id)}});
  }
  /**
   * P10: the default Synauta takes for an item waiting for the owner, and when; null when it waits for the owner.
   * The wait counts from the item's last change, in the room's setting.
   */
  private async defaultOf(c: PoolClient, row: Row): Promise<{action: 'accept' | 'answer'; at: Date} | null> {
    if (row.state !== 'waiting_for_you' || row.paused) return null;
    const due = (await c.query<{at: Date}>(`SELECT ${DEFAULT_AT} AS at FROM work_items w JOIN rooms r ON r.id=w.room_id WHERE w.id=$1 AND ${DEFAULTABLE}`, [row.id])).rows[0];
    if (!due) return null;
    const action = itemDefault((row.pending as Pending | null) ?? null, String(row.state), false, (row.next_turn as NextTurn | null)?.stage ?? null);
    return action === 'accept' || action === 'answer' ? {action, at: new Date(due.at)} : null;
  }
  /** P10: takes the default for every item of this owner that waited for the owner past its room's time. */
  async takeDefaults() {
    const due = (await this.store.pool.query<{id: string}>(`SELECT w.id FROM work_items w JOIN rooms r ON r.id=w.room_id
      WHERE w.owner_id=$1 AND ${DEFAULTABLE} AND ${DEFAULT_AT} <= now()`, [this.store.ownerId])).rows;
    for (const {id} of due) await this.locked(id, async (c, room, item) => {
      const taken = await this.defaultOf(c, item);
      if (!taken || taken.at.getTime() > Date.now()) return;
      const minutes = Math.round((Date.now() - taken.at.getTime()) / 60_000) + Number(room.decide_after_minutes);
      const what = taken.action === 'accept' ? 'approved the maker\'s plan' : 'ran the failed turn again (once; another failure waits for the owner)';
      await this.event(c, item, 'default_taken', {decision: taken.action, minutes});
      await this.automatic(c, item, null, 'default_taken', `After ${minutes} minutes Synauta ${what}.`);
      await this.store.append(c, String(item.room_id), 'system', 'Work item', `Work item ${await this.named(c, item)}: no answer after ${minutes} minutes, so Synauta ${what}, as the room's settings allow.`, {destination: {kind: 'item', id: String(item.id)}});
      await closeAdvice(c, item.decision_id, 'automatic ' + taken.action, '', false);
      await this.decideIn(c, room, item, taken.action, '');
    });
  }
  /** The room's briefing language (P6). */
  async language(c: PoolClient, roomId: unknown) {
    return String((await c.query<{briefing_language: string}>('SELECT briefing_language FROM rooms WHERE id=$1', [roomId])).rows[0]?.briefing_language ?? 'en');
  }
  /** The language an agent was asked to brief in for a turn: the room's at the time the turn started. */
  private async turnLanguage(c: PoolClient, item: Row, turn: Row) {
    return turn.briefing_language ? String(turn.briefing_language) : this.language(c, item.room_id);
  }
  /**
   * The briefing for a review with several reviewers: every reviewer's verdict and briefing, so a risk
   * one reviewer raised is not hidden behind another's approval. A reviewer on an older connector is
   * represented by what Synauta knows of its verdict.
   */
  private async reviewsBriefing(c: PoolClient, item: Row, round: number) {
    const rows = (await c.query<Row>(`SELECT DISTINCT ON (w.participant_id) w.participant_id,w.result,w.briefing_language,p.handle FROM work_turns w JOIN room_participants p ON p.id=w.participant_id
      WHERE w.work_item_id=$1 AND w.round=$2 AND w.state='done' AND w.stage='review' ORDER BY w.participant_id,w.created_at DESC`, [item.id, round])).rows;
    const order = item.reviewer_ids as string[];
    rows.sort((x, y) => order.indexOf(String(x.participant_id)) - order.indexOf(String(y.participant_id)));
    const language = rows.find(r => r.briefing_language)?.briefing_language as string | undefined ?? await this.language(c, item.room_id);
    const reviews = rows.flatMap(r => { const result = TurnResult.parse(r.result); return result.type === 'verdict' ? [{handle: String(r.handle), verdict: result.verdict, briefing: result.briefing ?? null}] : []; });
    return reviewsBriefing(reviews, await this.label(c, item), language);
  }
  private async system(c: PoolClient, item: Row, stop: SystemStop) {
    return systemBriefing(stop, await this.label(c, item), await this.language(c, item.room_id));
  }
  /** The briefing a turn result brought, or one Synauta builds when an older connector could not send it. */
  private async resultBriefing(c: PoolClient, item: Row, turn: Row, result: TurnResultInput, legacy: Extract<SystemStop, {reason: 'legacy_connector'}>['result']) {
    const language = await this.turnLanguage(c, item, turn);
    return result.briefing ? agentBriefing(result.briefing, String(turn.participant_id), language) : systemBriefing({reason: 'legacy_connector', result: legacy}, await this.label(c, item), language);
  }

  /** Task instructions for a turn (at most 6,000 characters); the room holds the full record. */
  private async turnRequest(c: PoolClient, item: Row, next: NextTurn, used: {turns: number}): Promise<TaskInput> {
    const refs = item.references as {briefMessageId: string; messageIds: string[]; attachmentIds: string[]; by?: string};
    const notes = (await c.query<{detail: {note: string; messageId: string}}>("SELECT detail FROM work_events WHERE work_item_id=$1 AND type='note' ORDER BY created_at DESC LIMIT 4", [item.id])).rows.map(r => r.detail);
    const playbook = PLAYBOOKS[item.playbook as keyof typeof PLAYBOOKS];
    const acceptance = (item.acceptance as string[]);
    const header = [`Work item ${await this.named(c, item)} · ${playbook.label} · stage ${next.stage}, round ${next.round} · turn ${used.turns + 1} · your role: ${next.role}`, workTextNotice(refs.by) || repeatsNotice(await this.store.assistantText(c, {kind: 'item', id: String(item.id)})),
      item.playbook === 'plan' && acceptance[0] === CHANGE_QUESTIONS[0] ? CHANGE_GUIDE[next.stage === 'review' ? 'review' : 'write'] : STAGE_GUIDE[next.stage], 'If you cannot continue, end with submit_turn_result type "blocked" (reason, what is needed) or "question" (the question for the owner). Exactly one result ends the turn.',
      next.stage === 'finish' && item.finish_instruction ? `Finish instruction: ${item.finish_instruction}` : '',
      next.stage === 'finish' && item.finish_target ? finishTargetLine(await this.finishSpec(c, item)) : '',
      next.stage === 'finish' && item.finish_target ? retryLine(await this.finishAttempts(c, item.id), FinishTarget.parse(item.finish_target)) : '',
      next.carry ? `From the previous step:\n${next.carry}` : ''].filter(Boolean).join('\n\n');
    const brief = [`Brief:\n${item.brief}`, acceptance.length ? 'Acceptance criteria:\n' + acceptance.map((a, i) => `${i + 1}. ${a}`).join('\n') : ''].filter(Boolean).join('\n\n');
    const room = 'The full brief, notes and earlier results are in this room\'s conversation.';
    let instructions = `${header}\n\n${brief}`;
    if (instructions.length > 5900) instructions = `${header.slice(0, 4500)}\n\n${brief.slice(0, Math.max(0, 5800 - Math.min(header.length, 4500)))}…\n\n${room}`;
    return {title: `${await this.code(c, item)} · ${next.stage} ${next.round} · ${String(item.title).slice(0, 150)}`, instructions: instructions.slice(0, 6000), expectedResult: STAGE_RESULTS[next.stage].join(', '),
      participantId: next.participantId, messageIds: [...new Set([refs.briefMessageId, ...refs.messageIds, ...notes.map(n => n.messageId)])].slice(0, 8), attachmentIds: refs.attachmentIds};
  }

  /**
   * What the table authorizes exactly in this turn (C1), read at delivery: action, target and version. A finish that Synauta
   * started by itself no longer counts once its row asks again or its exception is withdrawn.
   */
  private async authorizedNow(c: PoolClient, room: Row, item: Row, features: string[]) {
    const target = FinishTarget.safeParse(item.finish_target).data, release = item.finish_target ? null : releaseOf(item.finish_instruction as string | null);
    if (item.stage === 'plan') return ['The work on your plan may start without the owner. If it needs a choice of architecture or important data structures, a new dependency or service, spending, or a change of the goal, and that kind of action asks the owner here, do not return the plan yet: end with "question" and ask for that choice first.'];
    if (item.stage !== 'finish') return [
      ...target && await this.may(c, room, item, 'own_work') ? [`Authorized now: push this item’s own work branch in ${target.repository} and open its review into ${target.branch}.`] : [],
      ...release ? [`This item’s finish is a release of version ${release.version} to ${release.destination}. ${features.includes('release-restore') ? 'In "ready_for_review" say in "restore" how the previous version is restored' : 'This connector cannot report how the previous version is restored, so the owner decides about the release'}.`] : [],
    ];
    const row = release ? 'release' : 'share', commit = item.accepted_revision ? ` at commit ${String(item.accepted_revision)}` : '';
    const what = release ? `release version ${release.version} to ${release.destination}` : target ? `integrate the accepted work${item.finish_source_branch ? ` from ${String(item.finish_source_branch)}` : ''}${commit} into ${target.repository}, branch ${target.branch}` : 'carry out the finish instruction';
    const byOwner = !await this.done(c, item, 'finish_started', {round: item.round});
    if (byOwner) return [`The owner accepted this work. Authorized now: ${what}, and nothing else.`];
    return [await this.may(c, room, item, row, this.finishTargets(item)) ? `The room’s table accepted this work on its review, not the owner. Authorized now: ${what}, and nothing else. Stop if the destination is unclear, final or production${release ? ' and is not the one named here' : ''}.`
      : `The authorization for this finish was withdrawn. Do not ${what}. End with "blocked".`];
  }
  private finishTargets(item: Row): Target[] {
    const target = FinishTarget.safeParse(item.finish_target).data, release = releaseOf(item.finish_instruction as string | null);
    return target ? [{target: repositoryTarget(target.repository, target.branch)}] : release ? [{target: destinationTarget(release.destination), version: release.version}] : [];
  }

  /** The full context of a work turn, for connectors that negotiated `dispatch`. */
  async context(chainId: string, features: string[] = []): Promise<WorkTurnContextInput | undefined> {
    const db = this.store.pool;
    const turn = (await db.query<Row>(`SELECT w.*,work_code(i.room_id,i.ref) AS code,i.title,i.brief,i."references"->>'by' AS text_by,i.acceptance,i.finish_instruction,i.finish_target,i.finish_source_branch,i.accepted_revision,i.playbook,i.maker_id,i.paused,r.paused AS room_paused,r.status AS room_status,r.briefing_language AS room_briefing_language,${parallelTaskSql('w.task_id')} AS side_by_side FROM work_turns w JOIN task_attempts a ON a.task_id=w.task_id JOIN work_items i ON i.id=w.work_item_id JOIN rooms r ON r.id=i.room_id
      WHERE a.chain_id=$1 AND i.owner_id=$2`, [chainId, this.store.ownerId])).rows[0];
    if (!turn) return undefined;
    const notes = (await db.query<{note: string; by: string | null}>("SELECT detail->>'note' AS note,assistant->>'name' AS by FROM work_events WHERE work_item_id=$1 AND type='note' ORDER BY created_at DESC LIMIT 20", [turn.work_item_id])).rows.map(r => marked(r.by, r.note).slice(0, 4000)).reverse();
    const planning = features.includes('work-planning');
    const previous = (await db.query<Row>("SELECT stage,role,round,result FROM work_turns WHERE work_item_id=$1 AND result IS NOT NULL AND id<>$2 ORDER BY created_at DESC LIMIT 24", [turn.work_item_id, turn.id])).rows.reverse()
      // An older connector's strict schema does not know proposals and splits.
      .filter(r => planning || !(PLANNING_RESULTS as readonly string[]).includes((r.result as TurnResultInput).type))
      .filter(r => features.includes('plan-changes') || !(CHANGE_RESULTS as readonly string[]).includes((r.result as TurnResultInput).type))
      // Sign-in requests reach only connectors that know them (tool-sign-in), and only after they ended: without the code.
      .filter(r => features.includes('tool-sign-in') || (r.result as TurnResultInput).type !== 'sign_in')
      // The next turn has the outcome in its carry. Even older connectors
      // that understand device codes may not parse a personal link result.
      .filter(r => (r.result as {signIn?: SignInRequestInput}).signIn?.flow !== 'link')
      .filter(r => features.includes('sign-in-on-open') || !(r.result as {signIn?: SignInRequestInput}).signIn?.deferred)
      .map(r => (r.result as TurnResultInput).type === 'sign_in' ? {...r, result: {...r.result as Extract<TurnResultInput, {type: 'sign_in'}>, signIn: endedSignIn((r.result as Extract<TurnResultInput, {type: 'sign_in'}>).signIn)}} : r)
      // How a release is undone is the reviewer's and the finish's to read, in the carry; older connectors reject the field (C1).
      .map(r => { const {restore: _restore, ...result} = r.result as {restore?: string}; void _restore; return {...r, result: result as TurnResultInput} as Row; })
      // Briefings are for the owner, in the owner's language; agents receive results without them.
      // This also keeps the context valid for older connectors, whose result schema has no briefing.
      // An older connector knows neither criteria nor the newer output kinds (P2).
      // External checks reach only connectors that know them (Q2).
      // An integration reaches only connectors that know it (Q2).
      .map(r => ({stage: r.stage, role: r.role, round: r.round, result: withoutBriefing(integrations(features, features.includes('criteria-status') ? features.includes('external-checks') ? r.result as TurnResultInput : withoutExternalChecks(TurnResult.parse(r.result)) : withoutOutcomes(TurnResult.parse(r.result))))}));
    const language = String(turn.briefing_language ?? turn.room_briefing_language ?? 'en');
    // The room's table, on every try of a turn that carries out work (C1).
    const client = db as unknown as PoolClient;
    const room = (await db.query<Row>('SELECT * FROM rooms r WHERE id=(SELECT room_id FROM work_items WHERE id=$1)', [turn.work_item_id])).rows[0]!;
    const working = {...await this.item(client, String(turn.work_item_id), false), stage: turn.stage, round: turn.round};
    const guard = ['plan', 'make', 'finish'].includes(String(turn.stage))
      ? await authorizationText(db, room, working, await this.authorizedNow(client, room, working, features)) : '';
    // A maker of a plan item may propose a split, through a connector that knows splits (P1).
    const splits = planning && turn.stage === 'make' && await this.plans.planOf(db as unknown as PoolClient, turn.work_item_id);
    const leading = turn.stage === 'lead' && features.includes('plan-lead');
    // A turn of a change writes or reviews it; an agent of a plan item, or the lead, may ask for one.
    const change = await this.plans.changes.of(client, turn.work_item_id);
    const asks = !change && features.includes('plan-changes') && ['plan', 'make', 'review', 'lead'].includes(String(turn.stage)) && await this.plans.changes.offered(client, turn.work_item_id);
    const {version, ...plan} = planning && (turn.stage === 'planning' || splits || leading || change || asks) ? await this.plans.planningContext(client, String(turn.work_item_id), change ? 'change' : turn.stage === 'planning' ? 'planning' : leading ? 'lead' : 'split') ?? {version: 0} : {version: 0};
    const lead = leading ? await this.plans.leadContext(db as unknown as PoolClient, String(turn.work_item_id)) : undefined;
    // Q2: what the gate holds, so the connector can tell a reviewer within its turn why an approval is refused.
    const gate = features.includes('check-gates') ? await this.checkGate(db as unknown as PoolClient, await this.item(db as unknown as PoolClient, String(turn.work_item_id), false)) : null;
    // Earlier connectors reject contexts with more than two lists' worth of names.
    const checks = gate ? {
      notRequired: features.includes('room-checks') ? gate.checksNotRequired : gate.checksNotRequired.slice(0, CHECKS_NOT_REQUIRED_MAX * 2),
      failing: knownFailing(gate.blocking, gate.deliveredRevisions).slice(0, 80),
    } : undefined;
    return WorkTurnContext.parse({itemId: turn.work_item_id, turnId: turn.id, title: `${await this.code(db, turn)} ${turn.title}`.slice(0, 200), playbook: turn.playbook, stage: turn.stage, role: turn.role, round: turn.round,
      ...features.includes('sign-in-on-open') && turn.issue_sign_in ? {issueSignIn: turn.issue_sign_in} : {},
      ...change || asks ? {planChange: {use: asks ? 'ask' : turn.stage === 'review' ? 'review' : 'write', version}} : {},
      allowedResults: [...change ? this.plans.changes.allowed(change, turn.stage) : STAGE_RESULTS[turn.stage as Stage], ...splits ? ['split'] : [], ...features.includes('tool-sign-in') ? ['sign_in'] : []], brief: turn.brief, acceptance: turn.acceptance, finishInstruction: turn.finish_instruction ?? null, notes, previous, carry: [guard, workTextNotice(turn.text_by as string | null) || repeatsNotice(await this.store.assistantText(db, {kind: 'item', id: String(turn.work_item_id)})), turn.side_by_side ? SIDE_BY_SIDE : '', stepsForAgent(await itemSteps(db, turn.work_item_id, turn), String(turn.participant_id)), String(turn.carry)].filter(Boolean).join('\n\n').slice(0, 8000),
      ...(features.includes('owner-briefing') ? {briefingLanguage: {tag: language, name: briefingLanguageName(language)}} : {}),
      ...('items' in plan ? {planning: plan} : {}), ...(lead ? {lead} : {}), ...(checks ? {checks} : {}),
      ...(turn.stage === 'finish' && turn.finish_target && features.includes('finish-integration') ? {finish: {sourceBranch: turn.finish_source_branch ?? null, acceptedRevision: turn.accepted_revision ?? null,
        ...await this.finishContext(db as unknown as PoolClient, await this.item(db as unknown as PoolClient, String(turn.work_item_id), false), features)}} : {})});
  }
  /** Records a turn result from the run event stream. One result per turn; a replay of the same result is accepted. */
  async recordResult(c: PoolClient, run: Row, result: TurnResultInput) {
    const turn = (await c.query<Row>(`SELECT w.*,i.playbook,i.state AS item_state,i.acceptance,i.finish_target,i.accepted_revision FROM work_turns w JOIN task_attempts a ON a.task_id=w.task_id JOIN work_items i ON i.id=w.work_item_id
      WHERE a.chain_id=$1 AND i.owner_id=$2 FOR UPDATE OF w`, [run.chain_id, this.store.ownerId])).rows[0];
    if (!turn) throw new DomainError('not_a_work_turn', 409);
    if (turn.state !== 'open' || turn.participant_id !== run.participant_id) throw new DomainError('work_turn_closed', 409);
    const features = (run.runner_features as string[] | null) ?? [];
    // A split replaces a plan item, so only a maker of a plan item may propose one, through a connector that knows splits.
    const split = result.type === 'split' && turn.stage === 'make' && features.includes('work-planning') && Boolean(await this.plans.planOf(c, turn.work_item_id));
    // A sign-in request may end a turn of any stage, from a connector that knows it (tool-sign-in).
    const signIn = result.type === 'sign_in' && features.includes('tool-sign-in');
    const change = await this.plans.changes.of(c, turn.work_item_id), allowed = change ? this.plans.changes.allowed(change, turn.stage) : STAGE_RESULTS[turn.stage as Stage];
    if (!allowed.includes(result.type) && !split && !signIn) throw new DomainError('result_not_allowed_for_stage', 409, {allowed});
    const parsed = TurnResult.parse(result);
    if ('outputs' in parsed) {
      for (const output of parsed.outputs) {
        if (output.kind !== 'attachment') continue;
        // Only a delivered room file or a staged upload of this very run is eligible.
        const files = await c.query<{id:string}>(`SELECT id FROM attachments
          WHERE owner_id=$1 AND room_id=$2 AND state='ready'
          AND ((id=$4 AND (message_id IS NOT NULL OR run_id=$3)) OR (run_id=$3 AND upload_key=$4)) LIMIT 2`,
          [this.store.ownerId,run.room_id,run.id,output.attachmentId]);
        if (files.rows.length !== 1) throw new DomainError('output_attachment_unavailable',409);
        output.attachmentId = files.rows[0]!.id;
      }
    }
    const fallback = turn.issue_sign_in ? signInFallbackProblem(parsed) : null;
    if (fallback) throw new DomainError('sign_in_invalid', 409, {problem: fallback});
    if (parsed.suggestion) {
      if (!features.includes('contitext-recording')) throw new DomainError('feature_not_negotiated', 409);
      const code = parsed.type === 'sign_in' && parsed.signIn.code;
      const value = parsed.suggestion.text;
      parsed.suggestion.text = cleanProjectText(code ? value.split(code).join('[redacted]') : value).slice(0, 1000) || '[redacted]';
    }
    if (parsed.type === 'sign_in') {
      // A personal link has its own private transport. Validate before separating it from the public result.
      // The whole result: the request and the briefing, which the room posts as a message.
      const problem = signInStageProblem(parsed.signIn, turn.issue_sign_in as string | undefined, features.includes('sign-in-on-open')) ?? signInResultProblem(parsed);
      if (problem) throw new DomainError('sign_in_invalid', 409, {problem});
      // The computer is the one Synauta knows the agent by, never the agent's own words.
      const computer = (await c.query<{name: string}>('SELECT name FROM runners WHERE id=$1', [run.runner_id])).rows[0]?.name;
      parsed.signIn = {...parsed.signIn, ...computer ? {computer: computer.slice(0, 200)} : {}};
      if (!computer) delete parsed.signIn.computer;
      // The briefing goes to the room's messages: the code stays on the card only.
      const code = parsed.signIn.code;
      if (code && parsed.briefing) parsed.briefing = Object.fromEntries(Object.entries(parsed.briefing).map(([k, v]) => [k, v.split(code).join('[sign-in code]')])) as typeof parsed.briefing;
    }
    // Never pass the personal URL to PostgreSQL, including in a query parameter.
    const personal = parsed.type === 'sign_in' && parsed.signIn.flow === 'link' && parsed.signIn.url
      ? {url: parsed.signIn.url, expiresAt: parsed.signIn.expiresAt!} : null;
    if (personal && parsed.type === 'sign_in') delete parsed.signIn.url;
    if (parsed.type === 'proposal' || parsed.type === 'split') {
      if (!parsed.briefing || !features.includes('work-planning')) throw new DomainError(parsed.briefing ? 'result_not_allowed_for_stage' : 'briefing_required', 409);
      await this.plans.checkProposal(c, String(turn.work_item_id), parsed);
    }
    if (parsed.type === 'change' || parsed.type === 'change_refused') {
      if (!parsed.briefing || !features.includes('plan-changes')) throw new DomainError(parsed.briefing ? 'result_not_allowed_for_stage' : 'briefing_required', 409);
      if (parsed.type === 'change') await this.plans.changes.checkChange(c, String(turn.work_item_id), parsed);
    }
    if (parsed.type === 'verdict' && !change) delete parsed.affectsGoal;
    if ('planChange' in parsed && parsed.planChange && !features.includes('plan-changes')) throw new DomainError('result_not_allowed_for_stage', 409);
    if (('planChange' in parsed && parsed.planChange) || parsed.type === 'split') await this.plans.changes.checkRequest(c, String(turn.work_item_id), String(turn.participant_id), parsed);
    if (parsed.type === 'lead') {
      if (!parsed.briefing || !features.includes('plan-lead')) throw new DomainError(parsed.briefing ? 'result_not_allowed_for_stage' : 'briefing_required', 409);
      await this.plans.checkLead(c, String(turn.work_item_id), parsed);
    }
    // A connector that reports criteria must give every acceptance criterion a status and reason (P2).
    if (parsed.type === 'verdict') {
      if (turn.playbook === 'plan' && (!features.includes('criteria-status') || planReviewProblem(parsed, (turn.acceptance as string[]).length))) throw new DomainError('criteria_invalid', 409);
      if (!features.includes('criteria-status')) delete parsed.criteria;
      else {
        const problem = criteriaProblem(parsed.criteria ?? [], (turn.acceptance as string[]).length, parsed.verdict);
        if (problem) throw new DomainError('criteria_invalid', 409);
      }
    }
    // External checks come from connectors that negotiated them, each about one of the result's outputs (Q2).
    if ((parsed.type === 'ready_for_review' || parsed.type === 'verdict') && parsed.externalChecks) {
      if (!features.includes('external-checks')) delete parsed.externalChecks;
      else {
        // Checked as stored: names that clean up to the same text are one check listed twice.
        parsed.externalChecks = publicChecks(parsed.externalChecks);
        if (externalChecksProblem(parsed.outputs, parsed.externalChecks)) throw new DomainError('external_checks_invalid', 409);
        // Only a finish with a target may report more than EXTERNAL_CHECKS_MAX checks (finish-recovery).
        if (parsed.type === 'ready_for_review' && (parsed.externalChecks?.length ?? 0) > EXTERNAL_CHECKS_MAX && !(turn.stage === 'finish' && turn.finish_target && features.includes('finish-recovery')))
          throw new DomainError('external_checks_invalid', 409, {problem: `at most ${EXTERNAL_CHECKS_MAX} external checks in one result`});
        // Evidence for a manual job on a PR is never valid for the integrated commit.
        if (parsed.externalChecks.some(k => k.status === 'not_applicable')) {
          const problem = !features.includes('check-applicability') ? 'this connector cannot report "not_applicable": update it'
            : notApplicableProblem(turn.stage === 'finish' && turn.finish_target ? await this.finishSpec(c, await this.item(c, String(turn.work_item_id), false)) : null, parsed);
          if (problem) throw new DomainError('external_checks_invalid', 409, {problem});
        }
      }
    }
    // Outputs carry no credentials, in any result (Q2).
    const secret = parsed.type === 'ready_for_review' || parsed.type === 'verdict' || parsed.type === 'lead' ? outputsCredentialProblem(parsed.outputs) : null;
    if (secret) throw new DomainError('outputs_invalid', 409, {problem: secret});
    // A finish with a target reports what it integrated where; only a connector that knows the feature can (Q2).
    if (parsed.type === 'ready_for_review') {
      if (turn.stage === 'finish' && turn.finish_target && parsed.type === 'ready_for_review') {
        if (!features.includes('finish-integration')) throw new DomainError('finish_connector_upgrade_required', 409);
        const problem = finishResultProblem(await this.finishSpec(c, await this.item(c, String(turn.work_item_id), false)), parsed);
        if (problem) throw new DomainError('finish_result_invalid', 409, {problem});
      } else delete parsed.integration;
      if (parsed.integration && !features.includes('finish-recovery')) delete parsed.integration.reconciled;
    }
    // What stopped a finish is kept only in a finish with a target, from a connector that knows it (finish-recovery).
    if (parsed.type === 'blocked' && parsed.finishProblem && !(turn.stage === 'finish' && turn.finish_target && features.includes('finish-recovery'))) delete parsed.finishProblem;
    if (parsed.type === 'blocked' && parsed.finishProblem) {
      const problem = finishProblemIssue(await this.finishSpec(c, await this.item(c, String(turn.work_item_id), false)), parsed.finishProblem);
      if (problem) throw new DomainError('finish_problem_invalid', 409, {problem});
    }
    // A reviewer cannot approve while a required check is known to fail: in the verdict, or reported before and not read again (Q2).
    if (parsed.type === 'verdict' && parsed.verdict === 'approve') {
      const item = await this.item(c, String(turn.work_item_id), false);
      const gate = await this.checkGate(c, item);
      const problem = approvalChecksProblem(parsed, knownFailing(gate.blocking, gate.deliveredRevisions), gate.checksNotRequired);
      if (problem) throw new DomainError('work_checks_failing', 409, {problem});
      // And as the gate would stand with this verdict: no required failure may remain that may be about the delivered commit.
      const after = await this.checkGate(c, item, {turnId: String(turn.id), stage: String(turn.stage), participantId: String(turn.participant_id), round: Number(turn.round), result: parsed});
      const left = knownFailing(after.blocking, after.deliveredRevisions)[0];
      if (left) throw new DomainError('work_checks_failing', 409, {problem: `required check "${left.name}" would still be failing${left.revision ? ` on commit ${left.revision}` : ''}: request changes, or read it again on the delivered commit and report its current status`});
    }
    // A connector that can send briefings must send one with every result that can stop for the owner (P6).
    // The error reaches the agent within its turn, so it can add the briefing and submit again.
    if (!parsed.briefing && briefingRequired(turn.stage as Stage, parsed.type) && (run.runner_features as string[] | null)?.includes('owner-briefing'))
      throw new DomainError('briefing_required', 409);
    // A connector without the feature never sends one; a briefing it could not have negotiated is not stored.
    if (parsed.briefing && !(run.runner_features as string[] | null)?.includes('owner-briefing')) delete parsed.briefing;
    // A question or blocker brings the answers the owner can choose from, from a connector that knows them.
    if (parsed.type === 'question' || parsed.type === 'blocked') {
      if (!features.includes('ready-answers')) { delete parsed.ask; delete parsed.steps; delete parsed.answers; }
      else {
        const problem = readyAnswersProblem(parsed, String(turn.briefing_language ?? 'en'));
        if (problem) throw new DomainError('answers_invalid', 409, {problem});
      }
    }
    // A replay compares content, not key order: jsonb does not keep the order the result was sent in.
    if (turn.result) {
      if (canonical(turn.result) === canonical(parsed) && (!personal || currentLink(String(turn.id)) === personal.url)) return;
      throw new DomainError(parsed.suggestion ? 'only_one_suggestion_per_turn' : 'turn_result_already_recorded', 409);
    }
    if (parsed.suggestion) {
      const context = (run.context_snapshot as PreparedContext).contitext;
      const room = await this.store.room(c, String(run.room_id));
      if (!context?.recording || !room.record_milestones || context.project !== room.contitext_project)
        throw new DomainError('recording_changed_submit_without_suggestion', 409);
      const participant = (await c.query<{handle:string}>('SELECT handle FROM room_participants WHERE id=$1', [turn.participant_id])).rows[0]!;
      const agent = '@' + participant.handle;
      const target = {kind:'item' as const, id:String(turn.work_item_id)};
      const queued = await enqueueSuggestion(c, String(run.room_id), String(turn.id), {...parsed.suggestion, agent, target});
      if (queued) await this.store.append(c, String(run.room_id), 'system', 'Work item',
        `${agent} suggested a ${parsed.suggestion.kind} for ${context.project}: ${parsed.suggestion.text}`, {destination:target});
    }
    await c.query('UPDATE work_turns SET result=$2 WHERE id=$1', [turn.id, JSON.stringify(parsed)]);
    if (personal) keepLink(String(turn.id), personal.url, personal.expiresAt);
  }

  /** Moves every work item of the room on after its open turn's task changed. Caller holds the room lock. */
  async advance(c: PoolClient, roomId: string) {
    const items = (await c.query<Row>(`SELECT * FROM work_items WHERE room_id=$1 AND owner_id=$2 AND state = ANY($3::text[]) ORDER BY created_at FOR UPDATE`, [roomId, this.store.ownerId, [...ACTIVE, 'waiting_for_you']])).rows;
    if (!items.length) return;
    const room = await this.store.room(c, roomId);
    for (const item of items) {
      const turn = (await c.query<Row>("SELECT w.*,t.state AS task_state,t.active AS task_active,t.reason AS task_reason FROM work_turns w JOIN tasks t ON t.id=w.task_id WHERE w.work_item_id=$1 AND w.state='open'", [item.id])).rows[0];
      if (!turn) continue;
      // A turn paused at a run or workflow deadline once the item's time allowance is used up ends here:
      // continuing its chain in the room would grant time beyond the item's allowance.
      // The same holds for the time allowance of the item's plan (P5).
      if (turn.task_active && turn.task_state === 'needs_attention' && (await this.outOfTime(c, item) || await this.planOutOfTime(c, item))) {
        await this.tasks.cancelTree(c, room, String(turn.task_id), 'work_time_limit');
        Object.assign(turn, {task_active: false, task_state: 'cancelled', task_reason: 'work_time_limit'});
      }
      if (turn.task_active) {
        const state = turn.task_state === 'awaiting_approval' ? 'waiting_for_you'
          : turn.task_state === 'running' ? (turn.stage === 'finish' ? 'finishing' : 'working')
          : await this.online(c, roomId, String(turn.participant_id)) ? 'queued' : 'waiting_for_agent';
        const pending: Pending | null = state === 'waiting_for_you' ? {kind: 'approval_pending', detail: 'An agent asked for your approval. Answer it in the Inbox; the turn continues afterwards.'} : null;
        if (item.state !== state || JSON.stringify(item.pending ?? null) !== JSON.stringify(pending)) {
          if (pending) await this.wait(c, item, pending, null, await this.system(c, item, {reason: 'approval_pending'}));
          else await this.set(c, item, {state, pending});
        }
        continue;
      }
      // An older connector does not say that the agent went on without an answer: requests still open end with the turn.
      await closeSteps(this.store, c, roomId, 's.run_id IN (SELECT r.id FROM runs r JOIN task_attempts a ON a.chain_id=r.chain_id WHERE a.task_id=$2)', [turn.task_id]);
      // The task left execution: close the turn with its result, or as failed.
      const result = turn.result ? TurnResult.parse(turn.result) : null;
      // Some programs supply files with their final reply, after submitting the result.
      // Match names only within this task's delivered files. Never guess between namesakes.
      if (result && 'outputs' in result && result.outputs.some(o => o.kind === 'file')) {
        const files = (await c.query<{id:string;filename:string}>(`SELECT f.id,f.filename FROM attachments f
          JOIN runs r ON r.id=f.run_id JOIN task_attempts a ON a.chain_id=r.chain_id
          WHERE a.task_id=$1 AND f.message_id=r.result_message_id AND f.state='ready' AND f.direction='out'`,[turn.task_id])).rows;
        let changed = false;
        for (const [index, output] of result.outputs.entries()) {
          if (output.kind !== 'file') continue;
          const name = output.path.split(/[\\/]/).at(-1);
          const matches = files.filter(f => f.filename === name);
          if (matches.length !== 1) continue;
          result.outputs[index] = {kind:'attachment', attachmentId:matches[0]!.id};
          changed = true;
        }
        if (changed) await c.query('UPDATE work_turns SET result=$2 WHERE id=$1',[turn.id,JSON.stringify(result)]);
      }
      const report = result ? null : await this.lastFailureReport(c, String(turn.task_id));
      const end = result ? null : turn.task_state === 'cancelled' ? String(turn.task_reason ?? 'cancelled') : turn.task_state === 'reply_received' ? 'no_result' : String(turn.task_reason ?? turn.task_state);
      // Keep explicit cancellation, budget and deadline outcomes. A generic end must not hide a concrete failure.
      const reason = report && ['no_result', 'adapter_failed', 'execution_stopped'].includes(String(end)) ? report.code : end;
      await c.query('UPDATE work_turns SET state=$2,reason=$3,finished_at=now() WHERE id=$1', [turn.id, result ? 'done' : 'failed', reason]);
      await this.event(c, item, result ? 'turn_result' : 'turn_failed', {turnId: turn.id, stage: turn.stage, round: turn.round, ...(result ? {result: result.type} : {reason})});
      // A lead turn run again keeps what it was handed, such as the owner's answer (P10).
      let participantId = String(item.maker_id);
      if (turn.role === 'reviewer') {
        // The reviewer slot survives reassignment. Keep the original participant on the historical turn.
        const reviewers = item.reviewer_ids as string[];
        participantId = String(turn.participant_id);
        if (!reviewers.includes(participantId)) {
          const slot = (await c.query<{idx:number}>(`SELECT (detail->>'reviewerIndex')::int AS idx FROM work_events
            WHERE work_item_id=$1 AND type='turn_started' AND detail->>'taskId'=$2`, [item.id,turn.task_id])).rows[0]?.idx;
          participantId = reviewers[slot ?? 0]!;
        }
      }
      const again: NextTurn = {stage: turn.stage as Stage, role: turn.role as Role, participantId, round: Number(turn.round), carry: turn.stage === 'lead' ? String(turn.carry ?? '') : '',
        ...!result && turn.issue_sign_in ? {issueSignIn: String(turn.issue_sign_in)} : {}};
      const asked = result ? await this.plans.changes.take(c, room, item, turn, result) : false;
      // The plan changed for this item while the turn ran: its result stays in the history and the item goes on from there.
      const change = await this.plans.changes.since(c, turn);
      if (change) { await this.changed(c, room, String(item.id), change.what, change.text); continue; }
      // A result of an item that waits for a change is kept and used once the change is decided. A question still reaches the owner.
      if (result && turn.stage !== 'finish' && (asked || !['question', 'blocked'].includes(result.type)) && !['question', 'sign_in'].includes(result.type) && await this.plans.changes.holds(c, item.id)) {
        await this.holdForChange(c, item, asked && ['blocked', 'split'].includes(result.type) ? again : {...again, replay: String(turn.id)});
        await this.plans.goOn(c, room, await this.plans.planOf(c, item.id));
        continue;
      }
      // A turn cut off by the item's time allowance waits as a limit, so Extend continues it.
      if (!result && DURATION_REASONS.includes(String(reason)) && await this.outOfTime(c, item)) {
        if (await this.extendWithinPlan(c, room, item, again)) { await this.start(c, room, item, again); continue; }
        const seconds = allowance(WorkLimits.parse(item.limits).seconds);
        await this.wait(c, item, {kind: 'limit', detail: `The execution time allowance (${seconds}) ran out during this turn. Extend the limits to run the turn again or stop the work.`}, again,
          await this.system(c, item, {reason: 'limit', limit: 'time', value: seconds, duringTurn: true}));
        continue;
      }
      // A turn cut off by its plan's time allowance waits for the plan, which pauses; Extend on the plan runs it again (P5).
      const planTime = !result && DURATION_REASONS.includes(String(reason)) ? await this.planOutOfTime(c, item) : null;
      if (planTime) {
        await this.holdForPlan(c, item, again);
        await this.plans.limitReached(c, planTime.plan, planTime.timeStop!);
        continue;
      }
      // A metered agent's turn that could not start because the plan's cost limit was used up waits for the plan (P5).
      const planCost = !result && reason === 'work_cost_limit' ? (await this.plans.allowanceFor(c, item.id))?.costStop ?? null : null;
      if (planCost) {
        await this.holdForPlan(c, item, again);
        await this.plans.limitReached(c, (await this.plans.allowanceFor(c, item.id))!.plan, planCost);
        continue;
      }
      if (!result) {
        const key = {stage: turn.stage, round: turn.round, participantId: turn.participant_id};
        if (['plan', 'make', 'review', 'planning'].includes(String(turn.stage))
          && turn.task_state !== 'cancelled' && !/cancel|governance|stop|approval|denied|limit|budget/i.test(String(reason))
          && await this.may(c, room, item, 'run') && !await this.done(c, item, 'retried', key)) {
          await this.automatic(c, item, 'run', 'retried', 'Retried the failed turn once.', {...key, turnId: turn.id});
          await this.start(c, room, item, {...again, carry: String(turn.carry ?? '')});
          continue;
        }
        const explanation = report && reason === report.code ? report.reason
          : reason === 'no_result' ? 'The turn ended without a structured result' : `The turn ended: ${reason}`;
        await this.wait(c, item, {kind: 'turn_failed', detail: `${explanation}. Answer to run it again, or stop the work.`}, again,
          await this.system(c, item, {reason: 'turn_failed', code: String(reason), role: turn.role as Role, report}));
        continue;
      }
      await this.afterResult(c, room, item, turn, result, again);
    }
  }
  /** The latest failure report of the turn's runs (v0.4.2), from the turn's task chains; null when none was reported. */
  private async lastFailureReport(c: PoolClient, taskId: string): Promise<{code: string; reason: string} | null> {
    const rows = (await c.query<Row>(`SELECT report.* FROM work_turns w CROSS JOIN LATERAL (${turnReportSql}) report WHERE w.task_id=$1`, [taskId])).rows;
    const report = rows[0] ? storedFailureReport(rows[0]) : null;
    return report ? {code: report.code, reason: report.reason} : null;
  }
  /** Whether less than one second of the item's execution time allowance is left. */
  private async outOfTime(c: PoolClient, item: Row) {
    return WorkLimits.parse(item.limits).seconds - (await this.usage(c, String(item.id))).seconds < 1;
  }
  /** The item's plan when less than one second of the plan's execution time allowance is left (P5), else null. */
  private async planOutOfTime(c: PoolClient, item: Row) {
    const plan = await this.plans.allowanceFor(c, item.id);
    return plan?.timeStop ? plan : null;
  }
  private async online(c: PoolClient, roomId: string, participantId: string) {
    return Boolean((await c.query(`SELECT 1 FROM room_participants p JOIN participant_templates t ON t.id=p.template_id JOIN runners r ON 'runner:'||r.id::text=t.execution_target
      WHERE p.id=$1 AND p.room_id=$2 AND r.status='active' AND r.last_heartbeat>now()-interval '45 seconds' AND r.instances @> jsonb_build_array(jsonb_build_object('id',t.id))`, [participantId, roomId])).rowCount);
  }
  private async afterResult(c: PoolClient, room: Row, item: Row, turn: Row, result: TurnResultInput, again: NextTurn) {
    const round = Number(turn.round);
    if (result.type === 'sign_in') {
      // The item waits for the owner to sign the tool in; the code stays out of the room's messages and events (tool-sign-in).
      const r = result.signIn;
      await this.wait(c, item, {kind: 'sign_in', detail: clip(`${r.tool} needs a sign-in${r.computer ? ` on ${r.computer}` : ''}${r.deferred ? ': open the card to start sign-in' : r.flow === 'command' ? ': run the command on the card there' : ': open the page on the card and complete it'}.`, 4000)}, again, await this.resultBriefing(c, item, turn, result, 'question'), !turn.issue_sign_in);
      return;
    }
    if (result.type === 'question') {
      const options = result.answers ? [] : [...new Set(result.options)];
      await this.wait(c, item, {kind: 'question', detail: result.question, ...options.length ? {options} : {}, ...askedOf(result, await this.turnLanguage(c, item, turn))}, again, await this.resultBriefing(c, item, turn, result, 'question'));
      return;
    }
    if (result.type === 'blocked' && turn.stage === 'finish' && item.finish_target && result.finishProblem) {
      // A conflict or a changed target stops the finish for the owner; nothing is resolved automatically (finish-recovery).
      // Required checks that block are listed before the problem.
      const {blocking} = await this.checkGate(c, item);
      // Check failures reported earlier and not resolved stay listed first, whatever stopped this attempt.
      const earlier = (await this.unresolvedFailures(c, item)).filter(f => !blocking.some(v => checkNameKey(v.name) === checkNameKey(f.name)));
      const source = result.finishProblem.integratedRevision && result.finishProblem.pushed ? partialSource(await this.finishSpec(c, item), result.finishProblem) : null;
      await this.event(c, item, 'finish_problem', {turnId: turn.id, ...result.finishProblem, ...source ? {sourceBranch: source.branch, sourceRevision: source.revision} : {}});
      // Whether, with this stop, the finish can no longer complete without the owner.
      const {incomplete} = await this.finishSpec(c, item);
      const detail = [blocking.length ? `Required checks block completion:\n${blockingLines(blocking)}` : '', incomplete ? `${incomplete}. A retry alone cannot complete.` : '', earlier.length ? `Checks reported failing and not resolved: ${earlier.map(f => `${f.name} (on ${f.revision.slice(0, 12)})`).join(', ')}` : '', problemLine(result.finishProblem), `${result.reason}\nNeeded: ${result.needed}`].filter(Boolean).join('\n\n');
      await this.wait(c, item, {kind: 'finish_conflict', detail: detail.slice(0, 4000)}, {...again, carry: clip(`The previous finish attempt stopped: ${problemLine(result.finishProblem)}`, 3000)}, await this.resultBriefing(c, item, turn, result, 'blocked'));
      return;
    }
    // Known from the records of the turn's requests, not from how the agent describes its problem.
    const missed = result.type === 'blocked' ? (await itemSteps(c, item.id)).missed.length : 0;
    if (result.type === 'blocked' && missed) { await this.wait(c, item, {kind: 'permission', detail: 'Nobody answered the missed step in time. A note cannot allow it.'}, again, await this.system(c, item, {reason: 'missed_steps', count: missed})); return; }
    if (result.type === 'blocked') { await this.wait(c, item, {kind: 'blocked', detail: `${result.reason}\nNeeded: ${result.needed}`, ...askedOf(result, await this.turnLanguage(c, item, turn))}, again, await this.resultBriefing(c, item, turn, result, 'blocked')); return; }
    const change = await this.plans.changes.result(c, room, item, turn, result);
    if (change) { await this.changeStep(c, room, item, change, () => this.resultBriefing(c, item, turn, result, 'plan')); return; }
    if (turn.stage === 'finish') {
      // Q2: an integration is checked again as it completes, against the rules as they stand now, such as a check
      // the owner requires again; one that no longer fits is not recorded and the finish runs again.
      if (result.type === 'ready_for_review' && item.finish_target) {
        const problem = finishResultProblem(await this.finishSpec(c, item), result);
        if (problem) {
          // What it reported still binds later attempts: the reported commit is reconciled, never merged again.
          // Its readings that did not pass stay followed too, on the commit each ran on, as for readings that blocked:
          // a later attempt, on this commit or another, must read them again or the owner waives them.
          const target = FinishTarget.parse(item.finish_target);
          const direct = (result.externalChecks ?? []).flatMap(k => { const on = k.status === 'passing' ? null : readingCommit(result, target, k); return on ? [{name: k.name, observedAt: k.observedAt, status: k.status, revision: on}] : []; });
          // And every reading the gate holds blocking, mapped as for finish_checks_blocking: on its own full commit when it names one,
          // otherwise (no revision, or a shortened one) on this result's integrated commit.
          const gated: {name: string; observedAt: string; status: string; revision?: string}[] = (await this.checkGate(c, item)).blocking.map(v => ({name: v.name, observedAt: v.observedAt, status: v.status, ...v.revision && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(v.revision) ? {revision: v.revision.toLowerCase()} : {}}));
          const checks = [...new Map([...direct, ...gated].map(k => [`${k.revision ?? result.integration?.integratedRevision} ${checkNameKey(k.name)} ${k.observedAt}`, k])).values()];
          if (result.integration) await this.event(c, item, 'integration_reported', {turnId: turn.id, sourceBranch: result.integration.sourceBranch, sourceRevision: result.integration.sourceRevision, integratedRevision: result.integration.integratedRevision, ...checks.length ? {checks} : {}});
          await this.wait(c, item, {kind: 'blocked', detail: `The finish result no longer meets the item's rules: ${problem}.\nAnswer to run the finish again, or stop.`.slice(0, 4000)},
            {...again, carry: `The previous finish result was not accepted: ${problem}`.slice(0, 3000)}, await this.system(c, item, {reason: 'cannot_start', code: 'finish_result_invalid', role: 'maker'}));
          return;
        }
        await this.event(c, item, 'integrated', {turnId: turn.id, ...result.integration});
      }
      // Delivered work whose required checks block is not completed: the owner sends it back to retry, waives them, or stops (Q2).
      const gate = result.type === 'ready_for_review' ? await this.checkGate(c, item) : null;
      // The history names every check that was settled because its system does not run it after the merge, and why.
      const settled = (gate?.settled ?? []).filter(v => v.turnId === String(turn.id));
      if (settled.length) await this.event(c, item, 'checks_settled', {turnId: turn.id, checks: settled.map(v => ({name: v.name, integratedRevision: v.revision, ...v.applicability, ...v.settled, turnId: v.settled!.turnId}))});
      if (gate?.blocking.length) {
        const lines = blockingLines(gate.blocking);
        if (item.finish_target) await this.event(c, item, 'finish_checks_blocking', {turnId: turn.id, integratedRevision: result.type === 'ready_for_review' ? result.integration?.integratedRevision : undefined,
          // Each with the commit it ran on when known, so a failure is resolved on that commit only.
          checks: gate.blocking.map(v => ({name: v.name, observedAt: v.observedAt, status: v.status, ...v.revision && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(v.revision) ? {revision: v.revision.toLowerCase()} : {}}))});
        await this.wait(c, item, {kind: 'checks_blocking', detail: `Required checks block completion:\n${lines}\nSend it back to carry out the finish again, waive the checks and accept, or stop.`.slice(0, 4000)},
          {stage: 'finish', role: 'maker', participantId: String(item.maker_id), round, carry: `Required checks blocked completion after the finish:\n${lines}`.slice(0, 3000)}, await this.resultBriefing(c, item, turn, result, 'blocked'));
        return;
      }
      if (gate) {
        const optional = this.usedExemptions(gate);
        if (optional.length) await this.automatic(c, item, null, 'checks_exempted', EXEMPTED, {names: optional});
      }
      const briefing = await this.resultBriefing(c, item, turn, result, 'finished');
      await this.set(c, item, {state: 'accepted', stage: null, pending: null, next_turn: null, briefing}, '', true);
      await this.announce(c, item, 'done', briefing);
      return;
    }
    if (result.type === 'lead') {
      // The lead's result applies first; the plan moves on when its item ends.
      await this.plans.applyLead(c, room, item, result, String(turn.participant_id));
      await this.set(c, item, {state: 'accepted', stage: null, pending: null, next_turn: null, briefing: await this.resultBriefing(c, item, turn, result, 'finished')});
      return;
    }
    if (result.type === 'proposal') {
      const reviewer = (item.reviewer_ids as string[])[0];
      if (reviewer) {
        await this.start(c, room, item, {stage: 'review', role: 'reviewer', participantId: reviewer, round,
          carry: 'Review both the latest proposal and its goalPage against the original goal. Answer each of the five questions in criteria.reason with specific criteria.evidence. Name any missing part in findings.'});
        return;
      }
      // A planner already at work when the room upgraded has no reviewer.
      await this.plans.applyProposal(c, item, result);
      await this.wait(c, item, {kind: 'review_proposal', detail: 'Review the proposed items in the work plan: edit, select and start them, or ask the planner to revise the list with a note. Accept to end planning.'},
        {stage: 'planning', role: 'planner', participantId: String(item.maker_id), round: round + 1, carry: ''}, await this.resultBriefing(c, item, turn, result, 'plan'));
      return;
    }
    if (result.type === 'split') {
      // A plan without a reviewer: a change of the plan is automatic only after review (C1).
      await this.wait(c, item, {kind: 'approve_split', detail: [`The maker proposes to split this item into ${result.items.length}: ${result.reason}`, ...result.items.map((i, n) => `${n + 1}. ${i.title}`), 'Accept to replace this item with them in the plan, or send it back with a note to continue the item as it is.'].join('\n').slice(0, 4000)},
        {stage: 'make', role: 'maker', participantId: String(item.maker_id), round, carry: ''}, await this.resultBriefing(c, item, turn, result, 'plan'));
      return;
    }
    if (result.type === 'plan') {
      const make: NextTurn = {stage: 'make', role: 'maker', participantId: String(item.maker_id), round: 1, carry: `Approved plan:\n${result.plan}`.slice(0, 3000)};
      // How a maker does its own item is its own work, not a change of the work plan: the reviewer sees it with the result (C1).
      const plan = await this.plans.planOf(c, item.id);
      if (await this.may(c, room, item, 'own_work', plan ? [{target: approachTarget(plan)}] : [])) {
        await this.auto(c, item, 'own_work', 'plan_approved', 'the work on the maker\'s plan starts without the owner, as the room allows');
        await this.start(c, room, item, {...make, carry: `Your plan. The owner did not review it:\n${result.plan}`.slice(0, 3000)}); return;
      }
      await this.wait(c, item, {kind: 'approve_plan', detail: 'Approve the plan, or send it back with a note.'}, make, await this.resultBriefing(c, item, turn, result, 'plan')); return;
    }
    if (result.type === 'ready_for_review') {
      const reviewer = (item.reviewer_ids as string[])[0]!;
      // Changed work: the last verdict's statuses no longer hold until a reviewer checks it again (P2).
      if ((item.criteria as unknown[] | undefined)?.length) await this.set(c, item, {criteria: recheckCriteria(item.criteria as ReturnType<typeof uncheckedCriteria>)});
      const blocking = blockingLines((await this.checkGate(c, item)).blocking);
      await this.start(c, room, item, {stage: 'review', role: 'reviewer', participantId: reviewer, round, carry: withExternalChecks(`${await this.done(c, item, 'plan_approved') ? 'The maker started on a plan that the owner did not review. It is in the earlier results: object to it in your verdict where it does not fit the brief.\n\n' : ''}${blocking ? `Required checks that block completion now (report each again in your verdict):\n${blocking}\n\n` : ''}The maker reports:\n${result.summary}${result.checks ? `\n\nChecks: ${result.checks}` : ''}${result.restore ? `\n\nHow the previous version is restored: ${result.restore}` : ''}${result.outputs.length ? `\n\nOutputs:\n${outputs(result.outputs)}` : ''}`, result)});
      return;
    }
    if (result.type !== 'verdict') return;
    await this.set(c, item, {criteria: await this.roundCriteria(c, item, round)});
    if (item.playbook === 'review') {
      const reviewers = item.reviewer_ids as string[];
      const done = (await c.query<{participant_id: string}>("SELECT DISTINCT participant_id FROM work_turns WHERE work_item_id=$1 AND round=$2 AND state='done' AND stage='review'", [item.id, round])).rows.map(r => r.participant_id);
      const remaining = reviewers.find(id => !done.includes(id));
      if (remaining) { await this.start(c, room, item, {stage: 'review', role: 'reviewer', participantId: remaining, round, carry: ''}); return; }
      // Every reviewer approved: the item is accepted if the room allows it (C1).
      const verdicts = (await c.query<Row>(`SELECT DISTINCT ON (participant_id) result FROM work_turns WHERE work_item_id=$1 AND round=$2 AND state='done' AND stage='review' ORDER BY participant_id,created_at DESC`, [item.id, round])).rows;
      if (verdicts.length && verdicts.every(v => (v.result as Approval).verdict === 'approve')
        && await this.acceptReview(c, room, item, verdicts.map(v => v.result as Approval))) return;
      const briefing = reviewers.length > 1 ? await this.reviewsBriefing(c, item, round) : await this.resultBriefing(c, item, turn, result, 'reviews_in');
      await this.ready(c, item, await this.readyDetail(c, item, 'The reviews are in. Accept, send back for another round with a note, or stop.', verdicts.map(v => v.result as Approval)), briefing);
      return;
    }
    if (item.playbook === 'plan' && result.verdict === 'approve') {
      const proposal = TurnResult.parse((await c.query(`SELECT result FROM work_turns WHERE work_item_id=$1 AND round=$2
        AND stage='planning' AND state='done' AND result->>'type'='proposal' ORDER BY created_at DESC LIMIT 1`, [item.id, round])).rows[0]?.result);
      if (proposal.type !== 'proposal') throw new DomainError('proposal_invalid', 409);
      const next: NextTurn = {stage: 'planning', role: 'planner', participantId: String(item.maker_id), round: round + 1, carry: ''};
      if (!await this.plans.applyProposal(c, item, proposal)) {
        await this.start(c, room, item, {...next, carry: 'The proposed roles are no longer available. Update the items and submit again.'});
        return;
      }
      await this.wait(c, item, {kind: 'confirm_goal', detail: 'The plan passed review. Confirm the goal and total budget to start work.'},
        next, await this.resultBriefing(c, item, turn, result, 'approve'));
      return;
    }
    if (result.verdict === 'approve') {
      // Accepted on the review only when every acceptance criterion is met; otherwise the owner decides.
      // Required checks must pass and be current, and the approval must have reported them (Q2).
      if (await this.acceptReview(c, room, item, [result])) return;
      await this.ready(c, item, await this.readyDetail(c, item, 'The reviewer approved. Accept, send back with a note, or stop.', [result]), await this.resultBriefing(c, item, turn, result, 'approve'));
      return;
    }
    const findings = result.findings.map((f, i) => `${i + 1}. [${f.severity}]${f.location ? ` ${f.location}:` : ''} ${f.description}${f.repeated ? ' (repeated)' : ''}`).join('\n');
    const unmet = (result.criteria ?? []).filter(k => k.status !== 'met').map(k => `${k.criterion}. ${k.status === 'not_met' ? 'Not met' : 'Not checked'}: ${k.reason}`).join('\n');
    const next: NextTurn = {...item.playbook === 'plan' ? {stage: 'planning' as const, role: 'planner' as const} : {stage: 'make' as const, role: 'maker' as const}, participantId: String(item.maker_id), round: round + 1, carry: withExternalChecks(`The reviewer requested changes:\n${result.summary}\n\nFindings:\n${findings}${unmet ? `\n\nCriteria not met yet:\n${unmet}` : ''}`, result)};
    // The same finding in two consecutive rounds goes to the owner; if the room allows it, once back to the maker first.
    if (result.findings.some(f => f.repeated) && round > 1) {
      const prior = (await c.query<Row>("SELECT result FROM work_turns WHERE work_item_id=$1 AND round=$2 AND stage='review' AND state='done' ORDER BY created_at DESC LIMIT 1", [item.id, round - 1])).rows[0];
      if ((prior?.result as TurnResultInput | undefined)?.type === 'verdict') {
        if (await this.done(c, item, 'finding_returned') || !await this.may(c, room, item, 'run')) {
          await this.wait(c, item, {kind: 'repeated_finding', detail: 'The reviewer raised the same finding in two consecutive rounds. Answer with guidance to continue, accept, or stop.'}, next, await this.resultBriefing(c, item, turn, result, 'repeated_finding')); return;
        }
        await this.auto(c, item, 'run', 'finding_returned', 'the reviewer repeated a finding; it goes back to the maker once, as the room allows');
      }
    }
    await this.start(c, room, item, next);
  }

  /** Where the criteria stand after a round's verdicts (P2). */
  private async roundCriteria(c: PoolClient, item: Row, round: number) {
    const rows = (await c.query<Row>(`SELECT DISTINCT ON (w.participant_id) w.participant_id,w.result FROM work_turns w
      WHERE w.work_item_id=$1 AND w.round=$2 AND w.state='done' AND w.stage='review' AND w.result->>'type'='verdict' ORDER BY w.participant_id,w.created_at DESC`, [item.id, round])).rows;
    // Every assigned reviewer counts: one without a verdict this round has not checked anything yet.
    const reviewers = item.reviewer_ids as string[];
    const handles = new Map((await c.query<Row>('SELECT id,handle FROM room_participants WHERE id=ANY($1::uuid[])', [reviewers])).rows.map(r => [String(r.id), String(r.handle)]));
    const verdicts = reviewers.map(id => {
      const row = rows.find(r => String(r.participant_id) === id), result = row ? TurnResult.parse(row.result) : null;
      return {handle: handles.get(id) ?? 'reviewer', ...result?.type === 'verdict' ? {criteria: result.criteria} : {missing: true}};
    });
    return verdictCriteria(item.acceptance as string[], verdicts);
  }
  /** The owner accepts the work: criteria not met or not checked are met by the owner's judgement (P2). */
  private async acceptCriteria(c: PoolClient, item: Row) {
    const current = (item.criteria as unknown[] | undefined)?.length ? item.criteria as ReturnType<typeof uncheckedCriteria> : uncheckedCriteria(item.acceptance as string[]);
    await this.set(c, item, {criteria: acceptedCriteria(current, actor())});
  }

  /** Owner decisions at a gate or while the item waits for them. */
  async decide(id: string, decision: ItemDecision, note: string, waivers: Waiver[] = [], signIn?: SignInAnswer, decisionId?: string, answer?: number) {
    return this.locked(id, async (c, room, item) => {
      // Only the plan's start transaction can confirm a reviewed goal.
      if ((item.pending as Pending | null)?.kind === 'confirm_goal' && decision !== 'send_back' && decision !== 'stop') throw new DomainError('work_decision_not_allowed', 409);
      if (waivers.length) ownerOnly('waive required checks');
      if (signIn || (decision !== 'stop' && (item.pending as Pending | null)?.kind === 'sign_in')) ownerOnly('answer a sign-in');
      if (decision === 'accept') needs('accept_work');
      if (decision === 'refuse_step') ownerOnly('refuse an agent\'s step');
      checkDecision(item, decisionId);
      // By number: the text comes from the question that waits now, never from the caller.
      const ready = answer === undefined ? null : (item.pending as Pending | null)?.answers?.[answer - 1];
      if (ready === undefined) throw new DomainError('ready_answer_not_found', 409);
      await this.decideIn(c, room, item, decision, ready?.text ?? note, waivers, signIn);
      if (decision === 'stop' && item.playbook === 'plan') await this.plans.stopDraft(c, item);
    });
  }
  /** An owner decision. Caller holds the room lock and the item row. */
  async decideIn(c: PoolClient, room: Row, item: Row, decision: ItemDecision, note: string, waivers: Waiver[] = [], signIn?: SignInAnswer) {
    {
      // The owner's decision shows in what follows from it; an assistant's is recorded as its own.
      if (assistant()) await this.event(c, item, 'decision', {decision}, stamp());
      if (!signIn) await closeAdvice(c, item.decision_id, decision, note);
      if (decision === 'stop') { await this.stop(c, room, item, note); return; }
      if (signIn || (item.pending as Pending | null)?.kind === 'sign_in') { await this.answerSignIn(c, room, item, decision, signIn); return; }
      const pending = item.pending as Pending | null;
      if (item.playbook === 'plan' && (pending?.kind === 'plan_change' || decision === 'accept') && await this.plans.changes.of(c, item.id)) {
        // Only the reviewed change itself can be agreed to.
        if (pending?.kind !== 'plan_change') throw new DomainError('work_decision_not_allowed', 409);
        if (note) await this.postNote(c, item, note);
        await this.changeStep(c, room, item, await this.plans.changes.decide(c, room, item, decision, note ? says('The owner says:\n', note) : ''), async () => this.system(c, item, {reason: 'approval_pending'}));
        return;
      }
      if (decision === 'answer' && pending?.kind === 'turn_failed' && await this.failedHold(c, item.id)) throw new DomainError('execution_hold', 409);
      const answersStep = decision === 'ask_again' || decision === 'refuse_step';
      // A missed step is never answered with text or by accepting: neither could allow it.
      if (answersStep !== (pending?.kind === 'permission') && !(pending?.kind === 'permission' && decision === 'send_back')) throw new DomainError('work_decision_not_allowed', 409);
      if (answersStep) await this.answerMissed(c, item, decision);
      if (decision === 'answer' && pending?.kind === 'question' && note.trim()) {
        await recordDecision(c,item,'item',String(item.decision_id),'Answered: '+(pending.ask ?? pending.detail).slice(0,800),note);
      } else if (decision === 'send_back' && item.playbook !== 'plan') {
        await recordDecision(c,item,'item',String(item.decision_id),'Requested changes',note);
      } else if (decision === 'accept' && acceptsWork(pending?.kind)) {
        if (!await this.submitted(c, item)) throw new DomainError('work_decision_not_allowed', 409);
        const unmet = (item.criteria as {status:string;criterion:string}[]).filter(k=>k.status==='not_met').map(k=>k.criterion);
        const exceptions = [...waivers.map(w=>w.name),...unmet];
        const objections = await c.query(`SELECT 1 FROM (
          SELECT DISTINCT ON (participant_id) result FROM work_turns
          WHERE work_item_id=$1 AND round=$2 AND stage='review' AND state='done' AND result->>'type'='verdict'
          ORDER BY participant_id,created_at DESC
        ) latest WHERE result->>'verdict'='changes_requested'`,[item.id,item.round]);
        if (objections.rowCount) exceptions.push('Reviewer requested changes');
        if (exceptions.length) await recordDecision(c,item,'item',String(item.decision_id),'Accepted exception: '+exceptions.join(', ').slice(0,800),
          note.trim() || 'No reason supplied.');
      }
      if (note) await this.postNote(c, item, note, decision === 'send_back');
      const carry = note ? says('The owner says:\n', note) : '';
      if (item.state === 'ready_for_you') {
        if (decision === 'accept') { await this.waive(c, item, waivers, note); await this.accept(c, room, item, carry); return; }
        if (decision !== 'send_back') throw new DomainError('work_decision_not_allowed', 409);
        // A new review round: the last verdicts no longer hold until a reviewer reports again (P2).
        if (item.playbook === 'review' && (item.criteria as unknown[] | undefined)?.length) await this.set(c, item, {criteria: recheckCriteria(item.criteria as ReturnType<typeof uncheckedCriteria>, `${who()} sent the work back for another review`)});
        const next: NextTurn = item.playbook === 'review'
          ? {stage: 'review', role: 'reviewer', participantId: (item.reviewer_ids as string[])[0]!, round: Number(item.round) + 1, carry}
          : {stage: 'make', role: 'maker', participantId: String(item.maker_id), round: Number(item.round) + 1, carry};
        await this.start(c, room, item, next); return;
      }
      if (item.state !== 'waiting_for_you' || !pending || pending.kind === 'approval_pending') throw new DomainError('work_decision_not_allowed', 409);
      const next = item.next_turn as NextTurn | null;
      if (pending.kind === 'approve_plan') {
        if (decision === 'accept') await this.start(c, room, item, {...next!, carry: [next!.carry, carry].filter(Boolean).join('\n\n')});
        else await this.start(c, room, item, {stage: 'plan', role: 'maker', participantId: String(item.maker_id), round: 1, carry});
        return;
      }
      // Q2: no reviewed branch to integrate: sending back is a new round of making and review, and the next acceptance pins again.
      // finish-recovery: a conflict or changed branch needs new work: sending back is a new round of making and review,
      // and the next acceptance pins the new commit. Answering runs the finish again on the same pinned work.
      if (pending.kind === 'finish_conflict') {
        if (decision === 'accept') throw new DomainError('work_finish_required', 409, {problem: 'the latest finish stopped without an integration'});
        if (decision === 'answer') { await this.start(c, room, item, {...next!, carry: [next!.carry, carry].filter(Boolean).join('\n\n')}); return; }
      }
      // A held finish (finish-recovery): no retry can complete it, so sending back starts new work and clears the pin,
      // whatever stopped the latest attempt (a plain stop, a question, a lost turn or blocking checks alike).
      const held = decision === 'send_back' && item.stage === 'finish' && item.finish_target && HELD_FINISH_STOPS.includes(pending.kind) ? (await this.finishSpec(c, item)).incomplete ?? null : null;
      if (pending.kind === 'finish_no_source' || pending.kind === 'finish_conflict' || held) {
        if (decision !== 'send_back') throw new DomainError('work_decision_not_allowed', 409);
        await c.query('UPDATE work_items SET finish_sources=NULL,finish_required_checks=NULL,finish_source_branch=NULL,accepted_revision=NULL,updated_at=now() WHERE id=$1', [item.id]);
        Object.assign(item, {finish_sources: null, finish_required_checks: null, finish_source_branch: null, accepted_revision: null});
        await this.start(c, room, item, {stage: 'make', role: 'maker', participantId: String(item.maker_id), round: Number(item.round) + 1, carry: [held ? `${next?.carry ?? ''}\nThe finish was held: ${held}. Fix the failing checks, and hand in a new full commit for review.`
          : pending.kind === 'finish_conflict' ? (next?.carry ?? '') + '\nUpdate the branch so it integrates cleanly into the target, and hand in its new full commit for review.' : '', carry || (pending.kind === 'finish_no_source' ? 'Hand in the branch of the target repository with its full commit, so the accepted work can be integrated.' : '')].filter(Boolean).join('\n\n').trim()});
        return;
      }
      if (pending.kind === 'approve_split' && decision === 'accept') {
        // The split items take this item's place in the plan; it ends without holding its dependants.
        const turn = (await c.query<Row>("SELECT result FROM work_turns WHERE work_item_id=$1 AND state='done' ORDER BY created_at DESC LIMIT 1", [item.id])).rows[0];
        const result = TurnResult.parse(turn?.result);
        if (result.type !== 'split') throw new DomainError('work_decision_not_allowed', 409);
        const added = await this.plans.approveSplit(c, item, result);
        await this.event(c, item, 'split', {items: added});
        await this.set(c, item, {state: 'stopped', stage: null, pending: null, next_turn: null});
        return;
      }
      // Only a held finish is sent back from here (above): anything else is answered.
      if (decision === 'send_back' && pending.kind === 'permission') throw new DomainError('work_decision_not_allowed', 409);
      if (decision === 'accept') { await this.waive(c, item, waivers, note); await this.accept(c, room, item, carry); return; }
      if (!next) throw new DomainError('work_decision_not_allowed', 409);
      await this.start(c, room, item, {...next, carry: [next.carry, carry].filter(Boolean).join('\n\n')});
    }
  }
  /**
   * The owner's answer to steps that nobody answered in time. Neither choice allows a step: asking again only starts a
   * turn whose agent asks with a new request. A refusal is kept with the step, so every later turn hears of it.
   */
  private async answerMissed(c: PoolClient, item: Row, decision: 'ask_again' | 'refuse_step') {
    const {missed} = await itemSteps(c, item.id), steps = missed.map(s => s.id);
    await this.event(c, item, decision === 'ask_again' ? 'steps_asked_again' : 'steps_refused', {steps}, stamp());
    if (decision === 'ask_again') return;
    await c.query('UPDATE step_approvals SET refused_at=clock_timestamp() WHERE id=ANY($1::uuid[])', [steps]);
    for (const s of missed) await this.store.append(c, String(item.room_id), 'system', 'Approval', `${s.agentName} asked: ${s.title.slice(0, 200)}. You answered: Do not allow.`, {destination: {kind: 'item', id: String(item.id)}});
  }
  /** The item's latest sign-in request (tool-sign-in): the newest turn that ended with one, or null. */
  private async latestSignIn(c: PoolClient, itemId: unknown): Promise<{id: string; request: SignInRequestInput} | null> {
    const row = (await c.query<Row>("SELECT id,result FROM work_turns WHERE work_item_id=$1 AND result->>'type'='sign_in' ORDER BY created_at DESC, id DESC LIMIT 1", [itemId])).rows[0];
    return row ? {id: String(row.id), request: SignInRequest.parse((row.result as {signIn: unknown}).signIn)} : null;
  }
  /** How a sign-in request ended, or null while it is open (tool-sign-in). */
  private async signInEnd(c: PoolClient, item: Row, requestId: string): Promise<string | null> {
    const row = (await c.query<Row>("SELECT detail->>'outcome' AS outcome FROM work_events WHERE work_item_id=$1 AND type='sign_in_ended' AND detail->>'requestId'=$2 LIMIT 1", [item.id, requestId])).rows[0];
    return row ? String(row.outcome) : null;
  }
  /**
   * Ends the item's open sign-in request (tool-sign-in): records how, and keeps neither its code nor its page's query.
   * Once ended, nothing can act on it again. Does nothing when no request is open.
   */
  private async endSignIn(c: PoolClient, item: Row, outcome: 'completed' | 'declined' | 'renew' | 'cancelled') {
    // Every request of the item not ended yet, including one recorded by a turn that has not completed.
    const open = (await c.query<Row>(`SELECT w.id,w.result FROM work_turns w WHERE w.work_item_id=$1 AND w.result->>'type'='sign_in'
      AND NOT EXISTS (SELECT 1 FROM work_events e WHERE e.work_item_id=w.work_item_id AND e.type='sign_in_ended' AND e.detail->>'requestId'=w.id::text)`, [item.id])).rows;
    for (const row of open) {
      const request = SignInRequest.parse((row.result as {signIn: unknown}).signIn);
      await c.query(`UPDATE work_turns SET result=jsonb_set(result,'{signIn}',$2::jsonb) WHERE id=$1`, [row.id, JSON.stringify(endedSignIn(request))]);
      forgetLink(String(row.id));
      await this.event(c, item, 'sign_in_ended', {requestId: String(row.id), tool: request.tool, outcome});
    }
  }
  /**
   * The owner's answer to a sign-in request (tool-sign-in). The same request answered the same way again (a double tap, a
   * second device) changes nothing. A request a newer one replaced, one that ended, or one that expired is refused.
   */
  private async answerSignIn(c: PoolClient, room: Row, item: Row, decision: string, answer: SignInAnswer | undefined) {
    if (decision !== 'answer' || !answer) throw new DomainError('sign_in_answer_required', 409, {problem: 'answer the sign-in on its card: signed in, cannot sign in, or ask for a new code'});
    const latest = await this.latestSignIn(c, item.id);
    if (!latest) throw new DomainError('sign_in_not_found', 404);
    if (latest.id !== answer.requestId) {
      const known = (await c.query("SELECT 1 FROM work_turns WHERE id=$1 AND work_item_id=$2 AND result->>'type'='sign_in'", [answer.requestId, item.id])).rowCount;
      throw known ? new DomainError('sign_in_superseded', 409) : new DomainError('sign_in_not_found', 404);
    }
    const ended = await this.signInEnd(c, item, latest.id);
    if (ended === answer.outcome && !['accepted', 'failed', 'stopped'].includes(String(item.state))) return;
    if (ended || item.state !== 'waiting_for_you' || (item.pending as Pending | null)?.kind !== 'sign_in') throw new DomainError('sign_in_ended', 409, {problem: ended ? `the request already ended: ${ended}` : 'the item no longer waits for this sign-in'});
    const r = latest.request, expired = expiredSignIn(latest.id, r);
    if (answer.outcome === 'completed' && r.deferred) throw new DomainError('sign_in_not_started', 409);
    if (answer.outcome === 'renew' && !expired && !r.deferred && r.flow !== 'command' && r.flow !== 'link') return;
    await closeAdvice(c, item.decision_id, answer.outcome);
    if (answer.outcome === 'completed' && expired) throw new DomainError('sign_in_expired', 409);
    const next = item.next_turn as NextTurn | null;
    if (!next) throw new DomainError('work_decision_not_allowed', 409);
    await this.endSignIn(c, item, answer.outcome);
    const where = r.computer ? ` on ${r.computer}` : '';
    const carry = r.deferred && answer.outcome === 'renew' ? `The owner opened the sign-in card for ${r.tool}${where}. Start its sign-in now. Return the page or personal link and expiry only in the sign_in result.`
      : answer.outcome === 'completed' ? `The owner completed the sign-in for ${r.tool}${where}. Check that ${r.tool} is signed in, then continue the work. If it is not, end the turn with a new sign_in request.`
      : answer.outcome === 'declined' ? `The owner could not complete the sign-in for ${r.tool}${where}. Continue without it if you can; otherwise end the turn with "blocked" saying what the sign-in is needed for.`
      : `The owner asked for a new sign-in for ${r.tool}${where}${expired ? ': the earlier code expired' : ''}. Start the tool's sign-in again and end the turn with a new sign_in request, or continue if ${r.tool} is already signed in.`;
    const issue = answer.outcome === 'renew' && r.flow !== 'command';
    await this.start(c, room, item, {...next, ...issue ? {issueSignIn: r.tool} : {}, carry: [next.carry, carry].filter(Boolean).join('\n\n')});
  }
  async openLink(id: string, requestId: string) {
    ownerOnly('open a personal sign-in');
    return this.store.transaction(async c => {
      const item = await this.item(c, id);
      const card = await this.signInView(c, item);
      if (card?.flow !== 'link' || card.requestId !== requestId) throw new DomainError('sign_in_ended', 409);
      const url = currentLink(requestId);
      if (!url || card.expired) throw new DomainError('sign_in_expired', 409);
      return {url};
    });
  }
  /** The sign-in the item waits for, as the owner's card shows it (tool-sign-in); null when it waits for none. */
  private async signInView(c: PoolClient, row: Row) {
    if (row.state !== 'waiting_for_you' || (row.pending as Pending | null)?.kind !== 'sign_in') return null;
    const latest = await this.latestSignIn(c, row.id);
    if (!latest || await this.signInEnd(c, row, latest.id)) return null;
    const r = latest.request;
    const expired = expiredSignIn(latest.id, r);
    const url = r.flow === 'link' && !expired ? currentLink(latest.id) : undefined;
    return {...url ? {itemId: String(row.id), host: new URL(url).host, account: r.account, remaining: r.remaining, choice: r.choice} : {},
      requestId: latest.id, deferred: Boolean(r.deferred), tool: r.tool, flow: r.flow, url: expired || r.flow === 'link' ? null : r.url ?? null, code: expired ? null : r.code ?? null, expiresAt: r.expiresAt ?? null, command: r.command ?? null,
      instructions: expired ? '' : r.instructions, computer: r.computer ?? null, expired};
  }
  /**
   * The owner accepts while required checks block (Q2): only by waiving each blocking check, with a note. Each
   * waiver is kept on the item with the check's status then and shown with the check; nothing completes silently.
   * Waivers of checks that no longer block are ignored.
   */
  private async waive(c: PoolClient, item: Row, waivers: Waiver[], note: string) {
    const {blocking} = await this.checkGate(c, item);
    // Each waiver names the reading the owner saw. A decision made on another list, such as a stale page or a
    // replayed request after new readings arrived, is refused whole: nothing is waived and the owner decides again.
    const same = (w: Waiver, v: (typeof blocking)[number]) => w.outputKey === v.outputKey && checkNameKey(w.name) === checkNameKey(v.name)
      && w.status === v.status && Date.parse(w.observedAt) === Date.parse(v.observedAt) && (w.revision ?? null) === v.revision;
    const missing = blocking.filter(v => !waivers.some(w => same(w, v)));
    const changed = waivers.filter(w => !blocking.some(v => same(w, v)));
    const list = (vs: typeof blocking) => vs.map(v => ({outputKey: v.outputKey, name: v.name, reason: v.blockingReason ?? v.status}));
    if (changed.length) throw new DomainError('work_checks_changed', 409, {checks: list(blocking)});
    if (!blocking.length) return;
    if (missing.length || !note) throw new DomainError('work_checks_blocking', 409, {checks: list(missing)});
    const at = new Date().toISOString();
    const added = blocking.map(v => ({outputKey: v.outputKey, name: v.name, status: v.status, blockingReason: v.blockingReason ?? v.status, observedAt: v.observedAt, revision: v.revision, note: note.slice(0, 2000), at}));
    await c.query('UPDATE work_items SET check_waivers=check_waivers || $2::jsonb WHERE id=$1', [item.id, JSON.stringify(added)]);
    item.check_waivers = [...(item.check_waivers as object[] | undefined) ?? [], ...added];
    await this.event(c, item, 'checks_waived', {checks: added.map(({note: _note, ...w}) => w), note, explanation: waiverHistory(note)});
  }
  /** The check names the owner does not require for one item (Q2). */
  async setChecksNotRequired(id: string, names: string[]) {
    return this.locked(id, async (c, _room, item) => {
      await c.query('UPDATE work_items SET checks_not_required=$2::jsonb,updated_at=now() WHERE id=$1', [item.id, JSON.stringify(names)]);
      await this.event(c, item, 'checks_not_required', {names});
    });
  }
  /** The owner accepts the work. Every way of accepting runs the finish instruction, so accepted work is delivered work. */
  private async accept(c: PoolClient, room: Row, item: Row, carry: string, byOwner = true) {
    // Accepted on the reviewers' approval, the criteria stand as they reported them.
    if (byOwner) await this.acceptCriteria(c, item);
    // A finish turn that an agent began may have delivered before it stopped: accepting does not finish again.
    // One that no agent ever claimed is started again, so accepted work is still delivered.
    const began = item.stage === 'finish' && Boolean((await c.query(`SELECT 1 FROM work_turns w JOIN task_attempts a ON a.task_id=w.task_id JOIN runs r ON r.chain_id=a.chain_id
      WHERE w.work_item_id=$1 AND w.stage='finish' AND r.runner_id IS NOT NULL LIMIT 1`, [item.id])).rowCount);
    if (item.finish_instruction && item.maker_id && !began) {
      await this.event(c,item,'finish_authorized',{automatic:!byOwner},byOwner ? stamp() : null);
      const finish: NextTurn = {stage: 'finish', role: 'maker', participantId: String(item.maker_id), round: Number(item.round), carry};
      // Q2: the finish integrates the reviewed work; what it may integrate is pinned once, when the item is first accepted.
      if (item.finish_target && item.finish_sources == null) await this.pinAccepted(c, item, FinishTarget.parse(item.finish_target));
      await this.start(c, room, item, finish);
      return;
    }
    // Q2: an item with a target completes only by a finish that reported a valid integration. A finish that began and then
    // was blocked or failed is answered or sent back, which runs it again; accepting cannot complete it without one.
    if (item.finish_target && item.stage === 'finish') {
      // Checked as the owner accepts: the latest attempt, against the rules as they stand now. A waiver covers a reported
      // check that blocks, never a required check that was not reported.
      const {problem} = await this.finishOutcome(c, item);
      if (problem) throw new DomainError('work_finish_required', 409, {problem});
    }
    await this.set(c, item, {state: 'accepted', stage: null, pending: null, next_turn: null}, '', !byOwner);
  }
  private sourceCandidates(rows: Row[], target: FinishTargetInput) {
    const delivered = rows.find(r => r.stage === 'make');
    const hand = delivered ? TurnResult.safeParse(delivered.result).data : undefined;
    const same = (repository: string) => repository.toLowerCase() === target.repository.toLowerCase();
    const candidates = new Map<string, string | null>();
    for (const o of hand && hand.type === 'ready_for_review' ? hand.outputs : []) {
      if (o.kind !== 'commit' || !o.branch || !same(o.repository) || o.branch === target.branch) continue;
      const revision = fullCommitId(o.commit);
      candidates.set(o.branch, candidates.has(o.branch) && candidates.get(o.branch) !== revision ? null : revision);
    }
    return candidates;
  }

  private async verifiableSource(c: PoolClient, item: Row, target: FinishTargetInput) {
    const rows = (await c.query<Row>(`SELECT stage,result FROM work_turns WHERE work_item_id=$1 AND state='done'
      AND stage='make' AND result->>'type'='ready_for_review' ORDER BY created_at DESC,id DESC LIMIT 1`, [item.id])).rows;
    const candidates = this.sourceCandidates(rows, target);
    return candidates.size === 1 ? [...candidates.values()][0]! : null;
  }

  /**
   * Pins what the finish may integrate (Q2): the branches of the target's repository, other than the target itself,
   * that the maker's accepted hand-in named with a full commit on them. Reviewer evidence adds none. A branch named at
   * two commits is left out. With them it records every check name reported on the work, before any exemption, so the
   * owner's current choice of required checks applies when the finish reports; and for each source the checks with a
   * current passing reading on that very commit.
   */
  private async pinAccepted(c: PoolClient, item: Row, target: FinishTargetInput) {
    const rows = (await c.query<Row>(`SELECT stage,result FROM work_turns WHERE work_item_id=$1 AND state='done' AND stage IN ('make','review')
      AND result->>'type' IN ('ready_for_review','verdict') ORDER BY created_at DESC, id DESC`, [item.id])).rows;
    const candidates = this.sourceCandidates(rows, target);
    const names = new Map<string, string>();
    for (const r of rows) { const result = TurnResult.safeParse(r.result).data; if (result && (result.type === 'ready_for_review' || result.type === 'verdict')) for (const k of result.externalChecks ?? []) if (!names.has(checkNameKey(k.name))) names.set(checkNameKey(k.name), k.name); }
    const requiredChecks = [...names.values()].slice(0, 80);
    const gate = await this.externalChecks(c, item, await this.outputs(c, item.id));
    const sources = [...candidates].flatMap(([branch, revision]) => revision ? [{branch, revision,
      passing: [...new Set(gate.externalChecks.filter(v => v.current && v.status === 'passing' && v.revision === revision).map(v => v.name))].slice(0, 80)}] : []).slice(0, 8);
    // How each check stood on each reviewed commit now: what a check that does not run after the merge is settled by.
    const reviewed = sources.map(x => ({...x, reviewed: reviewedChecks(gate.externalChecks, x.revision).slice(0, 80)}));
    const one = sources.length === 1 ? sources[0]! : null;
    await c.query('UPDATE work_items SET finish_sources=$2,finish_required_checks=$3,finish_source_branch=$4,accepted_revision=$5,updated_at=now() WHERE id=$1',
      [item.id, JSON.stringify(sources), JSON.stringify(requiredChecks), one?.branch ?? null, one?.revision ?? null]);
    Object.assign(item, {finish_sources: sources, finish_required_checks: requiredChecks, finish_source_branch: one?.branch ?? null, accepted_revision: one?.revision ?? null});
    await this.event(c, item, 'finish_pinned', {sources: reviewed, requiredChecks});
  }
  /** What the finish of an item with a target must integrate and report (Q2); checks the owner no longer requires are left out. */
  private async finishSpec(c: PoolClient, item: Row, exceptTurn?: string): Promise<FinishSpec> {
    const notRequired = new Set((await this.notRequired(c, item)).all.map(checkNameKey));
    const spec: FinishSpec = {target: FinishTarget.parse(item.finish_target), sources: ((item.finish_sources as FinishSpec['sources'] | null) ?? []).map(x => ({...x, passing: x.passing ?? []})),
      requiredChecks: ((item.finish_required_checks as string[] | null) ?? []).filter(n => !notRequired.has(checkNameKey(n))),
      integrated: await this.earlierIntegrations(c, item), failedChecks: await this.unresolvedFailures(c, item, exceptTurn)};
    if (spec.integrated?.length && await this.targetLost(c, item, spec.integrated[0]!.integratedRevision)) spec.lost = true;
    const incomplete = await this.incomplete(c, item, spec, exceptTurn);
    return incomplete ? {...spec, incomplete} : spec;
  }
  /**
   * Why no finish can complete under the current pin until the owner acts, or null (finish-recovery): a stop said
   * failing checks were left unlisted, or the failures recorded need more readings than one finish result can carry.
   * Every failure stays recorded either way; marking checks not required or sending the work back clears it.
   */
  private async incomplete(c: PoolClient, item: Row, spec: FinishSpec, exceptTurn?: string): Promise<string | null> {
    const unlisted = (await c.query<Row>(`SELECT detail FROM work_events WHERE work_item_id=$1 AND type='finish_problem' AND detail ? 'unlisted'
      AND created_at > coalesce((SELECT max(created_at) FROM work_events WHERE work_item_id=$1 AND type='finish_pinned'), '-infinity') ORDER BY created_at, id`, [item.id])).rows
      .map(r => r.detail as {turnId?: string; unlisted: number; integratedRevision?: string}).filter(d => d.turnId !== exceptTurn);
    // Each message says what clears it: unnamed checks cannot be marked not required, so only new work does.
    if (unlisted.length) { const d = unlisted.at(-1)!; return `${d.unlisted} failing checks on ${String(d.integratedRevision ?? '').slice(0, 12)} were reported without their names, so they cannot be read again or marked not required; only sending the work back for new work clears this`; }
    const needed = retryReadings(spec);
    if (needed > FINISH_EXTERNAL_CHECKS_MAX) return `${spec.failedChecks?.length ?? 0} check failures are not resolved; reading them again with the required checks would take ${needed} readings, more than the ${FINISH_EXTERNAL_CHECKS_MAX} one finish result can carry; mark checks not required until they fit, or send the work back for new work`;
    return null;
  }
  /**
   * Checks reported failing on an integrated commit by attempts of the current pin (other than `exceptTurn`) and not
   * resolved since (finish-recovery): as readings that blocked, or by name in a checks_failed stop, whether or not they
   * were required before. A failure is resolved by a passing reading of the check on an integrated commit, observed
   * after the failure was reported, in an attempt whose integration was recorded; marking the check not required waives
   * it. The latest report of each check on each commit counts. A failure on a commit an attempt recorded or pushed is
   * resolved only by a reading of that very commit; one on a commit nobody pushed, by a reading of any later integration.
   */
  private async unresolvedFailures(c: PoolClient, item: Row, exceptTurn?: string): Promise<{name: string; at: string; revision: string; ran?: boolean}[]> {
    const rows = (await c.query<Row>(`SELECT type,detail,created_at FROM work_events WHERE work_item_id=$1 AND type IN ('finish_checks_blocking','finish_problem','integrated','integration_reported')
      AND created_at > coalesce((SELECT max(created_at) FROM work_events WHERE work_item_id=$1 AND type='finish_pinned'), '-infinity') ORDER BY created_at, id`, [item.id])).rows;
    const failed = new Map<string, {name: string; at: string; revision: string; ran?: boolean}>();
    const integratedIn = new Map(rows.filter(x => x.type === 'integrated').map(x => [String((x.detail as {turnId: string}).turnId), String((x.detail as {integratedRevision: string}).integratedRevision)]));
    for (const r of rows) {
      const d = r.detail as {turnId?: string; kind?: string; checks?: {name: string; observedAt: string; status?: string; revision?: string}[]; failedChecks?: string[]; observedAt?: string; integratedRevision?: string};
      if (r.type === 'integrated' || d.turnId === exceptTurn || (r.type === 'finish_problem' && d.kind !== 'checks_failed')) continue;
      // The commit the checks failed on: the stop names it, and readings that blocked are of the attempt's integration.
      const revision = d.integratedRevision ?? integratedIn.get(String(d.turnId));
      if (!revision) continue;
      // Dated by when the agent read the failure, on the same clock as the readings that resolve it.
      const reported: {name: string; observedAt: string; status?: string; revision?: string}[] = r.type !== 'finish_problem' ? d.checks ?? [] : (d.failedChecks ?? []).map(name => ({name, observedAt: d.observedAt ?? new Date(r.created_at as Date).toISOString()}));
      // The latest observed failure of each check on each commit counts, whatever order the reports arrived in.
      for (const {name, observedAt, status, revision: readOn} of reported) {
        const on = readOn ?? revision, key = `${on} ${checkNameKey(name)}`, at = new Date(observedAt).toISOString(), known = failed.get(key);
        // Once a run was reported, the check runs on that commit, whatever a later report says.
        const noRun = (NOT_A_RUN as readonly string[]).includes(status ?? '') && known?.ran !== true;
        if (!known || Date.parse(at) > Date.parse(known.at)) failed.set(key, {name, at, revision: on, ran: !noRun});
        else if (!noRun) known.ran = true;
      }
    }
    if (!failed.size) return [];
    const target = FinishTarget.parse(item.finish_target);
    const bound = new Set((await this.earlierIntegrations(c, item)).map(x => x.integratedRevision));
    // A report that was no run is also resolved when the check is settled as one its system does not run there.
    const settled = [...failed.values()].some(f => !f.ran) ? (await this.checkGate(c, item)).settled : [];
    for (const v of settled) for (const [key, f] of failed) if (!f.ran && f.revision === v.revision && checkNameKey(f.name) === checkNameKey(v.name)) failed.delete(key);
    for (const r of rows.filter(x => x.type === 'integrated')) {
      const d = r.detail as {turnId: string; integratedRevision: string};
      const turn = (await c.query<Row>('SELECT result FROM work_turns WHERE id=$1', [d.turnId])).rows[0];
      const result = turn ? TurnResult.safeParse(turn.result).data : undefined;
      if (result?.type !== 'ready_for_review') continue;
      // Only a reading of a commit on the target that the result lists counts, never a check of the same name on another
      // output. A failure on a bound commit is resolved only by a reading of that very commit, even one the result lists
      // besides its own integration; one on a commit nobody pushed, by a reading of the result's integrated commit.
      for (const k of result.externalChecks ?? []) {
        const ran = k.status === 'passing' ? readingCommit(result, target, k) : null;
        if (!ran) continue;
        for (const [key, f] of failed) if (checkNameKey(f.name) === checkNameKey(k.name) && (f.revision === ran || (!bound.has(f.revision) && ran === d.integratedRevision)) && Date.parse(k.observedAt) > Date.parse(f.at)) failed.delete(key);
      }
    }
    // Not truncated: every failure is enforced; when they cannot all be read in one result the finish is held (incomplete).
    const notRequired = new Set((await this.notRequired(c, item)).all.map(checkNameKey));
    return [...failed.values()].filter(f => !notRequired.has(checkNameKey(f.name)));
  }
  /**
   * The integrations earlier finish attempts recorded for the pinned work, latest per source (finish-recovery). A retry
   * must report the same one, so a timeout, a lost connector or an unclear result never leads to a second merge.
   */
  private async earlierIntegrations(c: PoolClient, item: Row) {
    // Only integrations of the current pin count: work sent back, reviewed and accepted again is pinned anew.
    const rows = (await c.query<Row>(`SELECT detail FROM work_events WHERE work_item_id=$1 AND (type IN ('integrated','integration_reported') OR (type='finish_problem' AND (detail->>'pushed')::boolean AND detail ? 'sourceRevision' AND detail ? 'integratedRevision'))
      AND created_at > coalesce((SELECT max(created_at) FROM work_events WHERE work_item_id=$1 AND type='finish_pinned'), '-infinity') ORDER BY created_at DESC, id DESC`, [item.id])).rows;
    const pinned = (item.finish_sources as {branch: string; revision: string}[] | null) ?? [];
    const seen = new Map<string, {sourceBranch: string; sourceRevision: string; integratedRevision: string}>();
    for (const r of rows) {
      const d = r.detail as {sourceBranch: string; sourceRevision: string; integratedRevision: string};
      // Keyed by the reviewed commit: another branch at the same commit is the same work (a pushed partial counts too).
      const key = d.sourceRevision;
      if (!seen.has(key) && pinned.some(x => x.revision === d.sourceRevision)) seen.set(key, {sourceBranch: d.sourceBranch, sourceRevision: d.sourceRevision, integratedRevision: d.integratedRevision});
    }
    return [...seen.values()].slice(0, 8);
  }
  /**
   * The reviewed work a finish of the current pin already put on the target, or null (finish-recovery). The one place that
   * says so, for the item's card, its finish and other views. Not once an attempt found that the target lost it.
   */
  private async alreadyIntegrated(c: PoolClient, item: Row) {
    if (!item.finish_target || item.state === 'accepted') return null;
    const integrated = await this.earlierIntegrations(c, item);
    const done = onTarget({integrated, lost: Boolean(integrated[0]) && await this.targetLost(c, item, integrated[0]!.integratedRevision)});
    return done && {target: FinishTarget.parse(item.finish_target), ...done};
  }
  /** Whether an attempt reported the target without this integration after it was last recorded there. */
  private async targetLost(c: PoolClient, item: Row, revision: string) {
    return Boolean((await c.query(`SELECT 1 FROM work_events e WHERE e.work_item_id=$1 AND e.type='finish_problem' AND e.detail->>'kind'='stale_target'
      AND e.created_at > (SELECT max(created_at) FROM work_events WHERE work_item_id=$1 AND detail->>'integratedRevision'=$2 AND type IN ('integrated','integration_reported','finish_problem')) LIMIT 1`, [item.id, revision])).rowCount);
  }
  /** The finish context for a connector: the spec, and with `finish-recovery` earlier integrations and attempts. */
  private async finishContext(c: PoolClient, item: Row, features: string[]) {
    const {integrated, ...spec} = await this.finishSpec(c, item);
    const {failedChecks, incomplete, lost, ...plain} = spec;
    // Every failure stays enforced on the server; the task carries as many as one result can read, oldest commit first.
    return features.includes('finish-recovery') ? {...plain, integrated: integrated ?? [], failedChecks: (failedChecks ?? []).slice(0, FINISH_EXTERNAL_CHECKS_MAX).map(({ran, ...f}) => features.includes('check-applicability') && ran === false ? {...f, ran} : f), ...incomplete ? {incomplete: clip(incomplete, 1000)} : {}, ...lost && features.includes('check-applicability') ? {lost} : {}, attempts: (await this.finishAttempts(c, item.id)).recent} : plain;
  }
  /** Why a participant cannot carry out a finish with a target, or null (Q2): it must be an agent of the room whose connector reports integrations. */
  private async finishIneligible(c: PoolClient, roomId: string, participantId: string) {
    const row = (await c.query<Row>(`SELECT p.handle,t.execution_target,coalesce(r.features,'[]'::jsonb) AS features FROM room_participants p JOIN participant_templates t ON t.id=p.template_id
      LEFT JOIN runners r ON 'runner:'||r.id::text=t.execution_target WHERE p.id=$1 AND p.room_id=$2`, [participantId, roomId])).rows[0];
    if (!row) return 'The maker is no longer in the room.';
    if (!String(row.execution_target ?? '').startsWith('runner:')) return `@${String(row.handle)} is not a connected agent, so it cannot integrate the result.`;
    if (!(row.features as string[]).includes('finish-integration')) return `@${String(row.handle)}'s connector cannot report an integration yet: update it.`;
    return null;
  }
  /** Stops an open work item for the system, such as the turn of a lead that no longer leads (P10). Caller holds the room lock. */
  async stopIn(c: PoolClient, id: string) {
    const item = await this.item(c, id);
    if (!OPEN.includes(String(item.state))) return;
    await this.stop(c, await this.store.room(c, String(item.room_id)), item, '');
  }
  private async stop(c: PoolClient, room: Row, item: Row, note: string) {
    if (!OPEN.includes(String(item.state))) throw new DomainError('work_not_active', 409);
    const turn = (await c.query<Row>("SELECT * FROM work_turns WHERE work_item_id=$1 AND state='open'", [item.id])).rows[0];
    if (turn) {
      await c.query("UPDATE work_turns SET state='cancelled',reason='work_stopped',finished_at=now() WHERE id=$1", [turn.id]);
      const task = (await c.query<Row>('SELECT active FROM tasks WHERE id=$1', [turn.task_id])).rows[0];
      if (task?.active) await this.tasks.cancelTree(c, room, String(turn.task_id));
    }
    if (note) await this.postNote(c, item, note);
    // A sign-in request ends with the item, also one its turn recorded before the turn completed (tool-sign-in).
    await this.endSignIn(c, item, 'cancelled');
    await this.set(c, item, {state: 'stopped', pending: null, next_turn: null}, note);
  }
  /** Every acceptance criterion is met by the latest verdicts (or the item has none). */
  private allMet(item: Row) {
    return ((item.criteria as {status: string}[] | undefined) ?? []).every(k => k.status === 'met');
  }
  private usedExemptions(gate: Awaited<ReturnType<WorkStore['checkGate']>>) {
    return gate.checksNotRequired.filter(name => gate.externalChecksHidden > 0 ||
      gate.externalChecks.some(check => !check.required && checkNameKey(check.name) === checkNameKey(name)));
  }

  /**
   * Whether the checks let approved work complete without the owner (Q2): no required check blocks, and when
   * the item has required checks, every approval reported the checks it evaluated.
   */
  private async acceptReview(c: PoolClient, room: Row, item: Row, approvals: Approval[]) {
    if (!this.allMet(item) || !await this.may(c, room, item, 'accept')) return false;
    const gate = await this.checkGate(c, item);
    if (gate.blocking.length || approvals.some(a => unevaluated(gate.requiredChecks, a).length)) return false;
    const finish = item.finish_instruction ? await this.finishAllowed(c, room, item, gate.requiredChecks) : null;
    if (item.finish_instruction && !finish) return false;
    const excluded = this.usedExemptions(gate);
    if (excluded.length) await this.automatic(c, item, null, 'checks_exempted', EXEMPTED, {names: excluded});
    await this.auto(c, item, 'accept', 'accepted', `accepted on the ${item.playbook === 'review' ? "reviewers'" : "reviewer's"} approval, as the room allows`);
    if (finish) await this.automatic(c, item, finish.row, 'finish_started', finish.text);
    await this.accept(c, room, item, '', false);
    return true;
  }
  /**
   * Whether approved work may start its finish without the owner (C1), and what that finish is. Anything unclear asks: also
   * a required check that ran on another commit than the one source the finish would use.
   */
  private async finishAllowed(c: PoolClient, room: Row, item: Row, required: RequiredCheck[]): Promise<{row: AuthorizationRow; text: string} | null> {
    const instruction = String(item.finish_instruction), target = FinishTarget.safeParse(item.finish_target), targets = this.finishTargets(item);
    const release = item.finish_target ? null : releaseOf(instruction);
    const checked = (source: string | null) => Boolean(source) && required.every(r => !r.revisionUnknown && r.revision === source);
    if (release) {
      const handIn = (await c.query<Row>("SELECT result FROM work_turns WHERE work_item_id=$1 AND state='done' AND stage='make' AND result->>'type'='ready_for_review' ORDER BY created_at DESC,id DESC LIMIT 1", [item.id])).rows[0]?.result as Extract<TurnResultInput, {type: 'ready_for_review'}> | undefined;
      const commits = new Set((handIn?.outputs ?? []).flatMap(o => o.kind === 'commit' ? [fullCommitId(o.commit)] : []));
      if (!handIn?.restore || commits.size !== 1 || !checked([...commits][0]!) || !await this.may(c, room, item, 'release', targets)) return null;
      return {row: 'release', text: `Started the release of version ${publicText(release.version, 100)} to ${publicText(release.destination, 300)}, authorized in advance.`};
    }
    // An opaque link cannot establish that a finish is safe without a pinned source.
    if (target.success ? !checked(await this.verifiableSource(c, item, target.data))
      : item.finish_target || (await this.outputs(c, item.id)).some(o => ['commit', 'branch', 'pull_request', 'link'].includes(o.kind))) return null;
    if (!routineIntegration.test(instruction) && !(target.success && repositoryIntegration.test(instruction))) return null;
    if (!await this.may(c, room, item, 'share', targets)) return null;
    return {row: 'share', text: `Started adding the reviewed work to ${target.success ? publicText(`${target.data.repository} → ${target.data.branch}`, 600) : 'its shared version'}.`};
  }
  /** What the owner reads when work is ready: blocking checks first, then what reviewers did not evaluate, then the choice (Q2). */
  private async readyDetail(c: PoolClient, item: Row, choice: string, approvals: Approval[]) {
    const gate = await this.checkGate(c, item);
    const blocking = gate.blocking.length ? `Required checks block completion; accepting waives them:\n${blockingLines(gate.blocking)}\n` : '';
    // Each approval must report every required check; name what it left out.
    const missing = [...new Map(approvals.filter(a => a.verdict === 'approve').flatMap(a => unevaluated(gate.requiredChecks, a)).map(m => [`${m.outputKey}\u0000${m.name}`, m])).values()];
    const omitted = missing.length ? `The approval did not report these required checks, so the reviewer did not evaluate them: ${missing.map(m => m.name).join(', ')}.\n` : '';
    return `${blocking}${omitted}${choice}`.slice(0, 4000);
  }
  /** Something Synauta did without the owner that the room is told too. */
  private async auto(c: PoolClient, item: Row, row: AuthorizationRow, what: string, text: string) {
    await this.automatic(c, item, row, what, text);
    await this.store.append(c, String(item.room_id), 'system', 'Work item', `Work item ${await this.named(c, item)}: ${text}.`, {destination: {kind: 'item', id: String(item.id)}});
  }
  private async postNote(c: PoolClient, item: Row, note: string, sentBack = false) {
    const message = await this.store.append(c, String(item.room_id), 'human', 'Owner', `Note on work item ${await this.named(c, item)}:\n\n${note}`, {about: {kind: 'item', id: String(item.id)}});
    await this.event(c, item, 'note', {note, messageId: message.id, ...sentBack ? {sentBack} : {}}, stamp());
  }
  async locked<T>(id: string, fn: (c: PoolClient, room: Row, item: Row) => Promise<T>) {
    return this.store.transaction(async c => {
      const roomId = String((await this.item(c, id, false)).room_id);
      const room = await this.store.room(c, roomId, true);
      // Settle what already happened before acting on the item.
      await this.tasks.reconcile(c, roomId);
      const item = await this.item(c, id);
      await fn(c, room, item);
      return this.view(c, await this.item(c, id, false));
    });
  }
  async note(id: string, note: string) {
    return this.locked(id, async (c, room, item) => {
      const plan = item.state === 'accepted' ? await this.plans.planOf(c, item.id) : undefined, row = plan ? await this.plans.plan(c, plan) : undefined;
      if (row?.confirmed && row.state !== 'stopped') {
        // A comment on an accepted result asks for a change of the plan; nothing that runs stops for it.
        await this.plans.ownerAsks(c, room, row, note, String(item.id));
        await this.postNote(c, item, note);
        return;
      }
      if (!OPEN.includes(String(item.state))) throw new DomainError('work_not_active', 409);
      await this.postNote(c, item, note);
    });
  }
  async extend(id: string, {decisionId, note, ...change}: z.infer<typeof WorkExtend>) {
    return this.locked(id, async (c, room, item) => {
      checkDecision(item, decisionId);
      if (!OPEN.includes(String(item.state))) throw new DomainError('work_not_active', 409);
      // The note is saved first, so the turn that continues the item carries it.
      if (note) await this.postNote(c, item, note);
      const before = WorkLimits.parse(item.limits), after = WorkLimits.parse({...before, ...change});
      await this.set(c, item, {limits: after});
      await this.event(c, item, 'extended', {by: 'owner', before, after});
      // A limit that stopped the item continues once the new allowance covers it.
      if (item.state === 'waiting_for_you' && (item.pending as Pending | null)?.kind === 'limit' && item.next_turn) {
        await closeAdvice(c, item.decision_id, 'extend');
        await this.start(c, room, item, item.next_turn as NextTurn);
      }
    });
  }
  /**
   * Gives the running turn more time without stopping it (P3): its deadline moves by `minutes`, within the item's
   * remaining execution time and the single-turn maximum. The connector learns the new deadline with its heartbeat.
   */
  async extendTurn(id: string, minutes: number) {
    return this.locked(id, async (c, _room, item) => {
      const run = await runningTurn(c, item.id, true);
      if (!run) throw new DomainError('turn_not_running', 409);
      // An older connector keeps its own timer: a later deadline on the server would not reach it.
      if (!hasLongTurns(run)) throw new DomainError('connector_upgrade_required', 409);
      const limits = WorkLimits.parse(item.limits), used = await this.usage(c, item.id);
      const now = Date.now(), current = (run.deadline_at as Date).getTime();
      // Within the item's execution time left and, for a plan's item, the plan's (P5).
      // The plan's other running turns keep the time they were given.
      const plan = await this.plans.allowanceFor(c, item.id);
      const planLeft = plan ? plan.secondsLeft - await this.plans.committedSeconds(c, plan.plan, run.id) : Infinity;
      const resume = Math.max(now, (run.step_pause_until as Date | null)?.getTime() ?? now);
      const wait = Number(run.step_wait_ms) + (run.step_paused_at ? (run.step_pause_until as Date).getTime() - (run.step_paused_at as Date).getTime() : 0);
      const ceiling = Math.min(resume + Math.min(limits.seconds - used.seconds, planLeft) * 1000, (run.started_at as Date).getTime() + wait + TURN_SECONDS_MAXIMUM * 1000);
      const next = Math.min(current + minutes * 60000, ceiling);
      if (next < current + 60000) throw new DomainError('work_allowance_used_up', 409);
      await c.query("UPDATE runs SET deadline_at=$2,deadline_reason='run_timeout' WHERE id=$1", [run.id, new Date(next)]);
      await this.event(c, item, 'turn_extended', {runId: run.id, from: new Date(current).toISOString(), to: new Date(next).toISOString()});
      await this.store.append(c, String(item.room_id), 'system', 'Work item', `The owner gave @${String(run.handle)}'s turn on ${await this.named(c, item)} ${Math.round((next - current) / 60000)} more minutes.`, {destination: {kind: 'item', id: String(item.id)}});
    });
  }
  /**
   * Adds the owner's guidance to the running turn without stopping it (P6). The connector gives it to the agent
   * with its next room tool response, or as the next prompt once the agent's current prompt ends.
   */
  async guide(id: string, text: string): Promise<Guidance> {
    let made: Guidance | undefined;
    await this.locked(id, async (c, _room, item) => {
      const run = await runningTurn(c, item.id, true);
      if (!run) throw new DomainError('turn_not_running', 409);
      if (!hasLongTurns(run)) throw new DomainError('connector_upgrade_required', 409);
      // A connector takes at most 4000 characters, the note that an assistant wrote them included.
      const by = assistant();
      if (by && marked(by.name, text).length > 4000) throw new DomainError('guidance_too_long', 409, {message: `An assistant's guidance can have at most ${4000 - marked(by.name, '').length} characters. Add the rest as a note on the item.`});
      if (Number((await c.query<{n: number}>('SELECT count(*)::int AS n FROM run_guidance WHERE run_id=$1', [run.id])).rows[0]!.n) >= GUIDANCE_LIMIT) throw new DomainError('guidance_limit_reached', 409);
      const row = (await c.query<Row>('INSERT INTO run_guidance(owner_id,run_id,work_item_id,text,assistant) VALUES ($1,$2,$3,$4,$5) RETURNING *', [this.store.ownerId, run.id, item.id, text, stamp()])).rows[0]!;
      // The room keeps it as the owner's message, so it is in the item's history and later turns' context.
      const message = await this.store.append(c, String(item.room_id), 'human', 'Owner', `Guidance for @${String(run.handle)}'s running turn on work item ${await this.named(c, item)}:\n\n${text}`, {about: {kind: 'item', id: String(item.id)}});
      await this.event(c, item, 'guidance', {runId: run.id, guidanceId: row.id, messageId: message.id}, stamp());
      made = GuidanceView.parse({...actorOf(row), id: row.id, text: row.text, state: 'pending', createdAt: iso(row.created_at), deliveredAt: null});
    });
    return made!;
  }
  /**
   * What a run of a plan's item may use when its agent claims it (P5), or null outside a plan. The allowance was
   * known when the turn was queued; other items may have used it since, or hold it now: `seconds` is what is left
   * after the plan's other running turns, `wait` when they hold all of it, `usedUp` when no time is left or, for a
   * metered agent, the plan's cost limit is used up.
   */
  async planClaim(c: PoolClient, chainId: string, runId: string, metered: boolean): Promise<{seconds: number} | {wait: true} | {usedUp: 'time' | 'cost'} | null> {
    const turn = await this.turnOfChain(c, chainId);
    if (!turn) return null;
    const plan = await this.plans.allowanceFor(c, turn.work_item_id);
    if (!plan) return null;
    if (plan.timeStop) return {usedUp: 'time'};
    if (metered && plan.costStop) return {usedUp: 'cost'};
    const committed = await this.plans.committedSeconds(c, plan.plan, runId);
    const seconds = Math.floor(plan.secondsLeft - committed);
    return seconds >= 1 ? {seconds} : committed > 0 ? {wait: true} : {usedUp: 'time'};
  }
  /**
   * The plan's time, or for a metered agent its cost limit, was used up before a turn's run could start (P5):
   * the turn ends without running, and waits for the plan. Extend on the plan runs it again, once.
   */
  async planUsedUp(c: PoolClient, room: Row, chainId: string, limit: 'time' | 'cost') {
    const turn = await this.turnOfChain(c, chainId);
    if (!turn) return;
    // A turn whose agent never started it is taken back whole: it does not count as one of the item's turns,
    // and Extend on the plan starts it as it was.
    const item = (await c.query<Row>('SELECT * FROM work_items WHERE id=$1 FOR UPDATE', [turn.work_item_id])).rows[0]!;
    const next = await this.withdrawUnstarted(c, room, item);
    const plan = next ? await this.plans.allowanceFor(c, item.id) : null;
    const stop = plan ? (limit === 'time' ? plan.timeStop : plan.costStop) : null;
    if (next) {
      await this.holdForPlan(c, item, next);
      if (plan && stop) await this.plans.limitReached(c, plan.plan, stop);
      else await this.restartHeld(c, room, String(item.id));
      return;
    }
    // A turn already under way, such as one whose handed-off part could not start, ends and waits for the plan.
    if (!next) await this.tasks.cancelTree(c, room, String(turn.task_id), limit === 'time' ? 'work_time_limit' : 'work_cost_limit');
    await this.advance(c, String(room.id));
  }
  /** The work turn whose task runs in this chain, directly or through tasks it handed off. */
  private async turnOfChain(c: PoolClient, chainId: string) {
    return (await c.query<Row>(`WITH RECURSIVE lineage AS (SELECT t.id,t.parent_task_id FROM tasks t JOIN task_attempts a ON a.task_id=t.id WHERE a.chain_id=$1
      UNION SELECT p.id,p.parent_task_id FROM tasks p JOIN lineage l ON l.parent_task_id=p.id) SELECT w.work_item_id,w.task_id FROM work_turns w JOIN lineage l ON l.id=w.task_id LIMIT 1`, [chainId])).rows[0] ?? null;
  }
  /** Whether the room participant's agent is paid for per use (P5). */
  private async metered(c: PoolClient, participantId: string) {
    return (await c.query<{billing: string}>('SELECT t.billing FROM room_participants p JOIN participant_templates t ON t.id=p.template_id WHERE p.id=$1', [participantId])).rows[0]?.billing === 'metered';
  }
  /** The turn waits for its plan's allowance (P5): Extend on the plan starts it again. */
  private async holdForPlan(c: PoolClient, item: Row, next: NextTurn) {
    await this.set(c, item, {state: 'queued', next_turn: next, pending: null});
    await this.event(c, item, 'held_for_plan', {stage: next.stage, role: next.role, round: next.round});
  }
  /** Starts the turn that waited for its plan's allowance (P5), if there is one. Caller holds the room lock. */
  async restartHeld(c: PoolClient, room: Row, id: string) {
    const item = (await c.query<Row>('SELECT * FROM work_items WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (item && item.state === 'queued' && item.next_turn && !item.paused) await this.start(c, room, item, item.next_turn as NextTurn);
  }
  /** Starts the next turn of an item held for its plan's one-at-a-time place (P10). Caller holds the room lock. */
  async resumeHeld(c: PoolClient, room: Row, id: string) {
    const item = await this.item(c, id);
    if (item.state !== 'queued' || item.paused || !item.next_turn) return;
    await this.event(c, item, 'released', {});
    await this.start(c, room, item, item.next_turn as NextTurn);
  }
  async control(id: string, paused: boolean, decisionId?: string) {
    return this.locked(id, async (c, room, item) => {
      if (!paused) needs('start_plans');
      checkDecision(item, decisionId);
      if (!OPEN.includes(String(item.state))) throw new DomainError('work_not_active', 409);
      await this.set(c, item, {paused});
      await this.event(c, item, paused ? 'paused' : 'resumed', {}, stamp());
      if (paused) {
        // A turn its agent has not started yet waits for Resume; a running turn may finish.
        const held = await this.withdrawUnstarted(c, room, item);
        if (held) { await this.set(c, item, {state: 'queued', next_turn: held, pending: null}); await this.plans.placeFreed(c, item); }
      } else if (item.state === 'queued' && item.next_turn) {
        // Resumed while another item of its plan works: it waits for that one, one at a time (P10).
        if (await this.plans.holds(c, item)) { await this.event(c, item, 'held', {}); return; }
        await this.start(c, room, item, item.next_turn as NextTurn);
      }
    });
  }
  async reassign(id: string, role: Role, participantId: string, previousId?: string, decisionId?: string) {
    return this.locked(id, async (c, room, item) => {
      // A new holder of a lead turn becomes the plan's lead, which settles and adds work without the owner.
      if (role === 'lead') needs('accept_work');
      checkDecision(item, decisionId);
      if (!OPEN.includes(String(item.state))) throw new DomainError('work_not_active', 409);
      const reviewers = item.reviewer_ids as string[];
      if (item.playbook === 'plan' && reviewers.length) {
        await this.planParticipant(c, String(item.room_id), participantId, await this.plans.changes.of(c, item.id) ? 'plan-changes' : undefined);
        // An in-flight author may still submit after reassignment.
        if (await c.query("SELECT 1 FROM work_turns WHERE work_item_id=$1 AND participant_id=$2 AND role<>$3 LIMIT 1", [item.id,participantId,role]).then(r => r.rowCount)) throw new DomainError('work_role_conflict', 409);
      } else await this.participant(c, String(item.room_id), participantId, role);
      // The planner of a planning item is held like a maker.
      if (role === 'planner' && item.playbook !== 'plan' || role === 'lead' && item.playbook !== 'lead' || role === 'maker' && item.playbook !== 'make_and_review') throw new DomainError('work_role_conflict', 409);
      if (role === 'maker' || role === 'planner' || role === 'lead') {
        if (reviewers.includes(participantId)) throw new DomainError('work_role_conflict', 409);
        await c.query('UPDATE work_items SET maker_id=$2 WHERE id=$1', [item.id, participantId]);
      } else {
        const replaced = previousId ?? reviewers[0]!;
        if (!reviewers.includes(replaced) || item.maker_id === participantId || reviewers.includes(participantId)) throw new DomainError('work_role_conflict', 409);
        await c.query('UPDATE work_items SET reviewer_ids=$2 WHERE id=$1', [item.id, JSON.stringify(reviewers.map(r => r === replaced ? participantId : r))]);
      }
      if (role === 'reviewer' && item.playbook === 'plan') await c.query('UPDATE work_plans SET reviewer_id=$2 WHERE planning_item_id=$1', [item.id, participantId]);
      if (role === 'planner') await c.query('UPDATE work_plans SET planner_id=$2 WHERE planning_item_id=$1', [item.id, participantId]);
      // A lead turn's new holder becomes the plan's lead (P10).
      if (role === 'lead') await c.query(`UPDATE work_plans SET lead_id=$2 WHERE id=($1::jsonb->'lead'->>'planId')::uuid`, [JSON.stringify(item.references), participantId]);
      await this.event(c, item, 'reassigned', {role, participantId}, stamp());
      // A waiting next turn goes to the new holder.
      const next = item.next_turn as NextTurn | null;
      if (next && next.role === role && (role !== 'reviewer' || next.participantId === (previousId ?? reviewers[0]))) await this.set(c, item, {next_turn: {...next, participantId}});
      // So does a turn handed to the previous holder that has not started.
      const open = (await c.query<Row>("SELECT role,participant_id FROM work_turns WHERE work_item_id=$1 AND state='open'", [item.id])).rows[0];
      const replaced = role !== 'reviewer' ? String(item.maker_id) : (previousId ?? reviewers[0]);
      if (open?.role === role && String(open.participant_id) === replaced) {
        const again = await this.withdrawUnstarted(c, room, item);
        if (again) await this.start(c, room, await this.item(c, id), {...again, participantId});
      }
    });
  }
  async get(id: string) {
    const c = this.store.pool;
    const row = (await c.query<Row>('SELECT * FROM work_items WHERE id=$1 AND owner_id=$2', [id, this.store.ownerId])).rows[0];
    if (!row) throw new DomainError('work_item_not_found', 404);
    const asked = await turnSteps(c, id);
    const turns = (await c.query<Row>(`SELECT w.*,report.*,release.* FROM work_turns w
      LEFT JOIN LATERAL (SELECT o.display_name AS actor,e.resolution AS reason_text FROM task_attempts a
        JOIN runs q ON q.chain_id=a.chain_id JOIN execution_allocations e ON e.run_id=q.id JOIN owners o ON o.id=e.resolved_by
        WHERE a.task_id=w.task_id ORDER BY e.released_at DESC LIMIT 1) release ON true
      LEFT JOIN LATERAL (${turnReportSql}) report
      ON w.state='failed' WHERE w.work_item_id=$1 ORDER BY w.created_at`, [id])).rows.map(t => WorkTurnView.parse({...t.actor && !assistant() ? {holdResolution: {actor: t.actor, reason: t.reason_text}} : {}, failureReport: storedFailureReport(t) ?? undefined, id: t.id, round: t.round, stage: t.stage, role: t.role, participantId: t.participant_id, taskId: t.task_id, state: t.state, result: historyResult(t.result as TurnResultInput | null), reason: t.reason ?? null, createdAt: iso(t.created_at), finishedAt: t.finished_at ? iso(t.finished_at) : null, stepRequests: asked.get(String(t.id)) ?? []}));
    const events = (await c.query<Row>(`SELECT * FROM (
      (SELECT * FROM work_events WHERE work_item_id=$1 AND type<>'automatic' ORDER BY created_at,id LIMIT 500)
      UNION ALL SELECT * FROM work_events WHERE work_item_id=$1 AND type='automatic'
    ) history ORDER BY created_at,id`, [id])).rows.map(e => WorkEventView.parse({...actorOf(e), id: e.id, type: e.type, detail: e.detail, createdAt: iso(e.created_at)}));
    return {item: await this.view(null, row), turns, events};
  }
  /** Work items of one room, or of the workspace, with those waiting for the owner first. */
  async list(roomId?: string) {
    const rows = (await this.store.pool.query<Row>(`SELECT * FROM work_items WHERE owner_id=$1 ${roomId ? 'AND room_id=$2' : 'AND ($3::uuid[] IS NULL OR room_id=ANY($3))'}
      ORDER BY (state IN ('waiting_for_you','ready_for_you')) DESC, (state = ANY($${roomId ? 3 : 2}::text[])) DESC, updated_at DESC LIMIT 200`, roomId ? [this.store.ownerId, roomId, OPEN] : [this.store.ownerId, OPEN, visibleRooms()])).rows;
    return Promise.all(rows.map(r => this.view(null, r)));
  }
}

/**
 * The next agent's instructions from a result (at most 3000 characters), with the result's external checks (Q2)
 * at the end: a long report is shortened so that they still fit.
 */
function withExternalChecks(text: string, result: Extract<TurnResultInput, {type: 'ready_for_review' | 'verdict'}>) {
  const lines = checkLines(result.outputs, result.externalChecks);
  const tail = lines ? `\n\nExternal checks:\n${lines}`.slice(0, 1200) : '';
  return text.slice(0, 3000 - tail.length) + tail;
}
function outputs(list: Extract<TurnResultInput, {type: 'ready_for_review'}>['outputs']) {
  return list.map(o => o.kind === 'commit' ? `- ${o.repository}${o.branch ? ` ${o.branch}` : ''} @ ${o.commit}` : o.kind === 'attachment' ? `- attachment ${o.attachmentId}`
    : o.kind === 'file' ? `- file ${o.label ? `${o.label}: ` : ''}${o.path}` : o.kind === 'branch' ? `- ${o.repository} branch ${o.branch}` : `- ${o.label ? o.label + ': ' : ''}${o.url}`).join('\n');
}
