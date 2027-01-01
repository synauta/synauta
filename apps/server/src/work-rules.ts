// SPDX-License-Identifier: AGPL-3.0-only
// C4. Decide under the room lock. Never wait for a network response while holding it.
import { outputIdentity, RoomLimits, WORK_LIMIT_MAXIMUMS, WorkLimits, TurnResult, finishResultProblem, type TurnResultInput } from '@synauta/contracts';
import type { PoolClient } from 'pg';
import type { NextTurn, WorkStore } from './work-store.js';
import { planStop } from './work-plan-store.js';
import { allows, stepOutcomes } from './step-records.js';
import { effectiveCapacity } from './admission.js';
import { supportedSql } from './integrations.js';

type Row = Record<string, unknown>;
type Ready = Extract<TurnResultInput, {type: 'ready_for_review'}>;
type Report = Ready | Extract<TurnResultInput, {type: 'verdict'}>;

export class WorkRules {
  constructor(private work: WorkStore) {}

  /** Grow only the exhausted dimensions. The plan still caps execution at claim time. */
  async extendWithinPlan(c: PoolClient, room: Row, item: Row, next: NextTurn) {
    if (item.playbook === 'lead' || await this.work.done(c, item, 'extended') || !await this.work.may(c, room, item, 'run')) return false;
    const plan = await this.work.plans.allowanceFor(c, item.id);
    const metered = await this.work.metered(c, next.participantId);
    if (!plan || plan.plan.state !== 'running' || planStop(plan, metered)) return false;
    const before = WorkLimits.parse(item.limits), used = await this.work.usage(c, item.id);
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
    if (!WorkLimits.safeParse(after).success || JSON.stringify(before) === JSON.stringify(after)) return false;
    await this.work.set(c, item, {limits: after});
    await this.work.automatic(c, item, 'run', 'extended', 'Extended this item within the remaining plan allowance.', {before, after});
    return true;
  }

  /**
   * Takes back the open turn while its agent has not started it, so pause holds it and a
   * reassigned role receives it. A turn that started, or waits for an approval, keeps running.
   */
  async withdrawUnstarted(c: PoolClient, room: Row, item: Row): Promise<NextTurn | null> {
    const turn = (await c.query<Row>("SELECT w.*,t.state AS task_state,t.active AS task_active FROM work_turns w JOIN tasks t ON t.id=w.task_id WHERE w.work_item_id=$1 AND w.state='open'", [item.id])).rows[0];
    if (!turn || turn.result || !turn.task_active || !['waiting', 'running'].includes(String(turn.task_state))) return null;
    const started = (await c.query("SELECT 1 FROM task_attempts a JOIN runs q ON q.chain_id=a.chain_id WHERE a.task_id=$1 AND (q.started_at IS NOT NULL OR q.status<>'queued')", [turn.task_id])).rowCount;
    if (started) return null;
    await c.query('DELETE FROM work_turns WHERE id=$1', [turn.id]);
    await this.work.tasks.cancelTree(c, room, String(turn.task_id));
    await this.work.event(c, item, 'turn_withdrawn', {stage: turn.stage, role: turn.role, round: turn.round, participantId: turn.participant_id, taskId: turn.task_id});
    return {stage: turn.stage as NextTurn['stage'], role: turn.role as NextTurn['role'], participantId: String(turn.participant_id), round: Number(turn.round), carry: String(turn.carry ?? ''), ...turn.issue_sign_in ? {issueSignIn: String(turn.issue_sign_in)} : {}};
  }

  async repeated(c: PoolClient, room: Row, item: Row, round: number) {
    if (round < 2 || !(await c.query(`SELECT 1 FROM work_turns WHERE work_item_id=$1 AND round=$2 AND stage='review'
      AND state='done' AND result->>'type'='verdict'`, [item.id, round - 1])).rowCount) return false;
    if (await this.work.done(c, item, 'finding_returned') || !await this.work.may(c, room, item, 'run')) return true;
    await this.work.auto(c, item, 'run', 'finding_returned', 'the reviewer repeated a finding; it goes back to the maker once, as the room allows');
    return false;
  }

  /** Whether the item's latest turn had a step refused or not answered. A refusal in an earlier turn does not hold later ones. */
  async refused(c: PoolClient, item: Row) {
    const rows = (await c.query<Row>(`SELECT s.*,w.id AS turn_id FROM work_turns w JOIN task_attempts a ON a.task_id=w.task_id JOIN runs q ON q.chain_id=a.chain_id
      JOIN step_approvals s ON s.run_id=q.id AND s.participant_id=w.participant_id
      WHERE w.id=(SELECT id FROM work_turns WHERE work_item_id=$1 ORDER BY created_at DESC LIMIT 1) ORDER BY s.created_at,s.id`, [item.id])).rows;
    const {missed, refused} = stepOutcomes(rows.map(r => ({id: String(r.id), turnId: String(r.turn_id), title: String(r.title), detail: String(r.detail),
      status: String(r.status), allowed: allows(r), refusedLater: r.refused_at !== null})), String(rows[0]?.turn_id));
    return missed.length + refused.length > 0 || Boolean((await c.query(`SELECT 1 FROM approval_requests
      WHERE status='rejected' AND task_id=(SELECT task_id FROM work_turns WHERE work_item_id=$1 ORDER BY created_at DESC LIMIT 1)`, [item.id])).rowCount);
  }

  private async pullRequest(c: PoolClient, item: Row, repository: string) {
    const made = (await c.query(`SELECT result FROM work_turns WHERE work_item_id=$1 AND stage='make' AND state='done'
      AND result->>'type'='ready_for_review' ORDER BY created_at DESC LIMIT 1`, [item.id])).rows[0]?.result as Ready | undefined;
    const prs = made?.outputs.flatMap(o => o.kind === 'pull_request' ? [pull(o.url, repository)] : []).filter(Boolean);
    return prs?.length === 1 ? prs[0] : null;
  }

  async retry(c: PoolClient, room: Row, item: Row, turn: Row, again: NextTurn, reason: string, exhausted = false) {
    const key = {stage: turn.stage, round: turn.round, participantId: turn.participant_id};
    if (!exhausted && (turn.task_state === 'cancelled' || /cancel|governance|stop|approval|denied|refus|reject|limit|budget/i.test(reason))) return false;
    if (turn.issue_sign_in || await this.work.failedHold(c, item.id) || await this.refused(c, item)
      || !await this.work.may(c, room, item, 'run') || (!exhausted && await this.work.done(c, item, 'retried', key))) return false;
    let watch: Watch | undefined;
    if (turn.stage === 'finish') {
      if (!item.finish_target || !await this.work.may(c, room, item, 'share', this.work.finishTargets(item))) return false;
      const spec = await this.work.finishSpec(c, item);
      if (spec.lost || spec.incomplete || spec.sources.length !== 1) return false;
      if (!spec.integrated?.length) {
        const path = await this.pullRequest(c, item, spec.target.repository);
        if (!path) return false;
        watch = {kind: 'finish', path, source: spec.sources[0]!.revision, branch: spec.target.branch};
      }
    }
    // A deadline can interrupt the merge itself. Extending that turn must still reconcile first.
    if (exhausted && !await this.extendWithinPlan(c, room, item, again)) return false;
    if (watch) return this.park(c, item, turn, again, watch);
    if (!exhausted) await this.work.automatic(c, item, 'run', 'retried', 'Retried the failed turn once.', {...key, turnId: turn.id});
    await this.work.start(c, room, item, {...again, carry: String(turn.carry ?? '')});
    return true;
  }

  /** Both the review and the conflicting allocation have waited two minutes. Recheck under the room lock. */
  private async replace(c: PoolClient, room: Row, item: Row, id: string) {
    const turn = (await c.query(`SELECT t.*,p.handle,p.template_id,jsonb_build_object('id',r.id,'capacity_policy',r.capacity_policy,'capacity_advertisement',r.capacity_advertisement,'features',r.features) AS runner,
        EXISTS (SELECT 1 FROM execution_allocations e WHERE e.instance_id=p.template_id AND e.room_id=$2 AND e.released_at IS NULL) AS same_room
      FROM work_turns t JOIN room_participants p ON p.id=t.participant_id JOIN participant_templates a ON a.id=p.template_id
      JOIN runners r ON 'runner:'||r.id::text=a.execution_target
      WHERE t.id=$1 AND t.state='open' AND EXISTS (SELECT 1 FROM execution_allocations e WHERE e.instance_id=p.template_id
        AND e.released_at IS NULL AND e.created_at<=now()-interval '2 minutes')`, [id,room.id])).rows[0];
    if (!turn || room.paused || item.paused || room.status !== 'active') return;
    const plan = await this.work.plans.allowanceFor(c, item.id);
    if (turn.issue_sign_in || !(item.reviewer_ids as string[]).includes(turn.participant_id)) return;
    if (!turn.same_room && !await this.work.store.admission.capacityBlock(c, turn.runner, turn.template_id)) return;
    if (plan && plan.plan.state !== 'running') return;
    const seats = (await c.query<Row>(`SELECT r.id,r.features,r.capacity_policy,r.capacity_advertisement,p.id AS seat,p.template_id,p.handle FROM room_participants p
      JOIN participant_templates t ON t.id=p.template_id JOIN runners r ON 'runner:'||r.id::text=t.execution_target
      LEFT JOIN room_participants maker ON maker.id=$2 LEFT JOIN participant_templates m ON m.id=maker.template_id
      WHERE p.room_id=$1 AND p.enabled AND t.enabled AND t.kind='agent' AND ${supportedSql('t')} AND r.owner_id=t.owner_id
        AND r.status='active' AND r.accepting_work IS NOT FALSE AND r.last_heartbeat>now()-interval '45 seconds'
        AND r.instances @> jsonb_build_array(jsonb_build_object('id',t.id)) AND r.features ? 'dispatch'
        AND p.id IS DISTINCT FROM $3 AND NOT EXISTS (SELECT 1 FROM room_participants x WHERE x.template_id=p.template_id AND x.id=ANY($4::uuid[]))
        AND NOT EXISTS (SELECT 1 FROM work_turns w JOIN room_participants author ON author.id=w.participant_id
          WHERE w.work_item_id=$5 AND w.role IN ('maker','planner') AND author.template_id=p.template_id)
        AND NOT EXISTS (SELECT 1 FROM execution_allocations e WHERE e.instance_id=t.id AND e.released_at IS NULL)
      ORDER BY (t.model<>m.model AND t.model<>'') DESC NULLS LAST,p.position,p.id`,
    [item.room_id, item.maker_id, plan?.plan.lead_id ?? null, [item.maker_id, ...item.reviewer_ids as string[]].filter(Boolean), item.id])).rows;
    const features = item.playbook === 'plan' ? ['work-planning','owner-briefing','criteria-status','reviewed-plans',
      ...await this.work.plans.changes.of(c, item.id) ? ['plan-changes'] : []] : [];
    let free;
    for (const seat of seats) {
      const agent = String(seat.template_id);
      if (room.repository_binding_id && !effectiveCapacity(seat, agent).bindingIds.includes(String(room.repository_binding_id))) continue;
      if (await this.work.store.admission.capacityBlock(c, seat, agent)) continue;
      if (!features.every(f => (seat.features as string[]).includes(f))) continue;
      free = seat;
      break;
    }
    const why = `@${turn.handle} has been busy for two minutes`;
    if (!free) {
      if (!(await c.query("SELECT 1 FROM work_events WHERE work_item_id=$1 AND type='review_wait' AND detail->>'turnId'=$2", [item.id,id])).rowCount) {
        const detail = why + ' and no suitable reviewer is free. Waiting for a reviewer.';
        await this.work.event(c, item, 'review_wait', {turnId: id, detail});
        await this.work.store.append(c, String(room.id), 'system', 'Work item', `Work item ${await this.work.code(c, item)}: ${detail}`, {destination: {kind:'item',id:String(item.id)}});
      }
      return;
    }
    const next = await this.withdrawUnstarted(c, room, item);
    if (!next) return;
    if (!await this.work.may(c, room, item, 'run') || await this.work.done(c, item, 'reviewer_replaced', {round: item.round})) {
      await this.work.wait(c, item, {kind:'blocked', detail: why + '. Reassign the reviewer or answer to wait for the same reviewer.'}, next,
        await this.work.system(c, item, {reason:'cannot_start', role:'reviewer', code:'reviewer_busy'}));
      return;
    }
    const reviewer = String(free.seat);
    item.reviewer_ids = (item.reviewer_ids as string[]).map(x => x === turn.participant_id ? reviewer : x);
    await c.query('UPDATE work_items SET reviewer_ids=$2 WHERE id=$1', [item.id,JSON.stringify(item.reviewer_ids)]);
    if (item.playbook === 'plan') await c.query('UPDATE work_plans SET reviewer_id=$2 WHERE planning_item_id=$1', [item.id,reviewer]);
    await this.work.auto(c, item, 'run', 'reviewer_replaced', why + `; @${free.handle} takes the review`);
    await this.work.start(c, room, item, {...next, participantId: reviewer});
  }

  private async park(c: PoolClient, item: Row, turn: Row, next: NextTurn, watch: Watch) {
    const detail = watch.kind === 'finish' ? 'Checking whether the pull request already merged.' : watch.kind === 'tree'
      ? 'Comparing the accepted and merged Git trees.' : 'Waiting up to 30 minutes for GitHub Actions. No agent is running.';
    const saved = {...next, watch, turnId: turn.id};
    await this.work.set(c, item, {state:'waiting_for_agent', pending: {kind:'checks_blocking', detail}, next_turn:saved});
    await this.work.automatic(c, item, 'run', 'watch_' + watch.kind, detail, {turnId:turn.id});
    await this.work.plans.placeFreed(c, item);
    return true;
  }

  async defer(c: PoolClient, room: Row, item: Row, turn: Row, result: TurnResultInput, next: NextTurn) {
    if (result.type !== 'ready_for_review' && !(result.type === 'verdict' && result.verdict === 'approve')) return false;
    if (result.type === 'ready_for_review' && result.integration?.sameTreeAsSource && !turn.treeChecked) {
      const i = result.integration, spec = await this.work.finishSpec(c, item);
      // 0.4.5 already checks the pin, individual passes and unresolved failures. Only verify when carry-over matters.
      if (i.sourceRevision !== i.integratedRevision && spec.requiredChecks.length &&
        finishResultProblem(spec, {...result, integration: {...i, sameTreeAsSource:false}})) {
        const pr = pull(i.pullRequest, spec.target.repository) ?? await this.pullRequest(c, item, spec.target.repository);
        if (pr && await this.work.may(c, room, item, 'run') && await this.work.may(c, room, item, 'share', this.work.finishTargets(item)))
          return this.park(c, item, turn, next, {kind:'tree', repo:pr.split('/pulls/')[0]!, source:i.sourceRevision, merged:i.integratedRevision});
        turn.treeProblem = 'The same tree was not verified or carry-over needs approval. Report checks on the integrated commit.';
      }
    }
    if (turn.treeProblem || turn.checked || !result.externalChecks?.some(k => k.status === 'pending')) return false;
    const {blocking} = await this.work.checkGate(c, item);
    if (!blocking.length || !blocking.every(k => k.turnId === turn.id && k.status === 'pending' && k.current)) return false;
    const jobs = blocking.map(k => job(k.output, k));
    if (jobs.some(x => !x)) return false;
    if (!await this.work.may(c, room, item, 'run')) {
      if (turn.stage !== 'make') return false;
      await this.work.wait(c, item, {kind:'blocked',detail:'External checks are pending. Answer to have the maker read them again.'}, next,
        await this.work.resultBriefing(c, item, turn, result, 'blocked'));
      return true;
    }
    const first = jobs[0]!;
    if (!jobs.every(j => j?.repo === first.repo && j.revision === first.revision)) return false;
    const indexes = result.externalChecks.flatMap((k,n) => k.status === 'pending' && k.revision === first.revision
      && k.system === 'GitHub Actions' && blocking.some(v => v.name === k.name && v.url === k.url && v.outputKey === outputIdentity(result.outputs[k.output-1]!)) ? [n] : []);
    if (indexes.length !== blocking.length) return false;
    return this.park(c, item, turn, next, {kind:'checks', ...first, indexes});
  }

  /** The scheduler picks up durable waits after restart. A late response can only settle its own turn. */
  async tick() {
    const {pool, ownerId} = this.work.store;
    const reviews = (await pool.query(`SELECT DISTINCT w.id,t.id AS turn FROM work_items w JOIN work_turns t ON t.work_item_id=w.id
      JOIN room_participants p ON p.id=t.participant_id JOIN execution_allocations e ON e.instance_id=p.template_id
      WHERE w.owner_id=$1 AND NOT w.paused AND t.stage='review' AND t.state='open' AND e.released_at IS NULL
        AND greatest(t.created_at,e.created_at)<=now()-interval '2 minutes'
        AND NOT EXISTS (SELECT 1 FROM task_attempts a JOIN runs q ON q.chain_id=a.chain_id WHERE a.task_id=t.task_id AND q.started_at IS NOT NULL)`, [ownerId])).rows;
    for (const r of reviews) await this.each(r.id, () => this.work.locked(r.id, (c, room, item) => this.replace(c, room, item, r.turn)));
    const due = (await pool.query<{id:string; next_turn:Saved; expired:boolean}>(`SELECT w.id,w.next_turn,t.finished_at<=now()-interval '30 minutes' AS expired
      FROM work_items w JOIN rooms r ON r.id=w.room_id JOIN work_turns t ON t.id=(w.next_turn->>'turnId')::uuid
      WHERE w.owner_id=$1 AND w.state='waiting_for_agent' AND w.next_turn ? 'watch' AND r.status='active' AND NOT w.paused AND NOT r.paused
        AND (w.next_turn->>'pollAt' IS NULL OR (w.next_turn->>'pollAt')::timestamptz<=now() OR t.finished_at<=now()-interval '30 minutes')
      ORDER BY w.updated_at LIMIT 4`, [ownerId])).rows;
    await Promise.all(due.map(({id,next_turn: saved,expired}) => this.each(id, async () => {
      const response = expired ? null : await read(saved.watch);
      await this.resume(id, saved, response, expired);
    })));
  }

  /** An unexpected error with one item is recorded for it, and the rules go on with the next item. */
  private async each(id: string, fn: () => Promise<unknown>) {
    try { await fn(); } catch (error) {
      console.error('Work rules could not handle an item; recorded in its history');
      const detail = String((error as {code?: unknown})?.code ?? (error instanceof Error ? error.message : 'unknown error')).slice(0, 300);
      await this.work.store.pool.query("INSERT INTO work_events(work_item_id,type,detail) VALUES ($1,'rule_error',$2)", [id, JSON.stringify({detail})]).catch(() => {});
    }
  }

  private async resume(id: string, saved: Saved, response: GitHub | null, expired: boolean) {
    const {watch, turnId, pollAt, ...next} = saved;
    await this.work.locked(id, async (c,room,item) => {
      const current = item.next_turn as Saved | null;
      if (item.state !== 'waiting_for_agent' || current?.turnId !== turnId || current.watch.kind !== watch.kind || current.pollAt !== pollAt || current.participantId !== next.participantId || item.paused || room.paused || room.status !== 'active') return;
      const turn = (await c.query('SELECT * FROM work_turns WHERE work_item_id=$1 AND id=$2', [id,turnId])).rows[0];
      const allowed = await this.work.may(c,room,item,'run') && (watch.kind === 'checks' || await this.work.may(c, room, item, 'share', this.work.finishTargets(item)));
      if (watch.kind === 'finish') {
        const sha = response?.merged === true ? response.merge_commit_sha : null;
        if (allowed && response?.head?.sha === watch.source && response.head.ref === item.finish_source_branch && response.base?.ref === watch.branch &&
          (valid(sha) || (response.merged === false && response.state === 'open'))) {
          if (sha) await this.work.event(c,item,'integration_reported',{turnId,sourceBranch:response.head.ref,sourceRevision:watch.source,integratedRevision:sha});
          await this.work.automatic(c,item,'run','retried',sha ? 'Found the merge. Reconcile it without merging again.' : 'The pull request is open. Retry once after checking the target.',{turnId,participantId:turn.participant_id});
          await this.work.start(c,room,item,{...next,carry:sha ? `Already merged as ${sha}. Do not merge again. Report the existing integration.` : 'Fetch the target first. If already integrated, reconcile without merging. Stop if uncertain.'});
        } else await this.work.wait(c,item,{kind:'turn_failed',detail:'Could not confirm the previous finish or authorization. Check the target before retrying.'},next,
          await this.work.system(c,item,{reason:'turn_failed',code:String(turn.reason),role:'maker',report:null}));
        return;
      }
      const result = TurnResult.parse(turn.result) as Report;
      if (watch.kind === 'tree') {
        turn.treeChecked = true;
        if (allowed && response?.tree) await this.work.automatic(c,item,'run','checks_carried','Verified identical Git trees. Kept the passing checks.',{turnId,tree:response.tree.sha});
        else turn.treeProblem = 'The merged tree differs, could not be verified or needs approval. Report checks on the integrated commit.';
      } else {
        turn.checked = true;
        turn.treeChecked = allowed && await this.work.done(c, item, 'checks_carried', {turnId});
        const checks = watch.indexes.map(n => result.externalChecks![n]!);
        const updates = checks.map(k => response?.check_runs?.find(j => j.html_url === k.url && j.name === k.name && j.head_sha === watch.revision && j.app?.slug === 'github-actions' && j.status === 'completed'));
        if (allowed && !expired && updates.some(j => !j) && !updates.some(j => j && j.conclusion !== 'success')) {
          const later = {...saved,pollAt:new Date(Date.now()+120_000).toISOString()};
          await this.work.set(c,item,{next_turn:later});
          return;
        }
        await this.work.event(c,item,'check_readings',{turnId,previous:checks});
        checks.forEach((k,n) => {
          const run = allowed && updates[n];
          k.status = !run ? 'unavailable' : run.conclusion === 'success' ? 'passing' : run.conclusion === 'cancelled' ? 'cancelled' : 'failing';
          k.observedAt = new Date().toISOString();
          k.summary = !allowed ? 'Automatic continuation withdrawn.' : !run ? 'No matching result arrived.' : k.status === 'passing' ? 'GitHub Actions passed.' : 'GitHub Actions did not pass.';
        });
        await c.query('UPDATE work_turns SET result=$2 WHERE id=$1',[turnId,JSON.stringify(result)]);
        const failed = checks.some(k => k.status !== 'passing');
        await this.work.automatic(c,item,null,'checks_read',failed ? 'Checks failed or did not arrive.' : 'The required checks passed.',{turnId});
        if (failed && turn.stage === 'make') {
          await this.work.wait(c,item,{kind:'blocked', detail:'External checks failed or were unavailable. Answer to return to the maker.'},next,
            await this.work.resultBriefing(c,item,turn,result,'blocked'));
          return;
        }
      }
      if (turn.stage !== 'finish' && await this.work.plans.changes.holds(c, item.id)) {
        await this.work.start(c, room, item, {...next, replay:turnId});
        return;
      }
      await this.work.afterResult(c,room,item,turn,result,next);
    });
  }
}

type Watch = {kind:'tree'; repo:string; source:string; merged:string}
  | {kind:'finish'; path:string; source:string; branch:string}
  | {kind:'checks'; repo:string; revision:string; indexes:number[]};
type Saved = NextTurn & {watch:Watch; turnId:string; pollAt?:string};
type GitHub = {
  merge_base_commit?:{sha:string}; sha?:string; tree?:{sha?:string}; merged?:boolean; merge_commit_sha?:string;
  head?:{sha:string;ref:string}; base?:{ref:string}; state?:string;
  check_runs?:{html_url:string;name:string;head_sha:string;app?:{slug:string};status:string;conclusion:string}[];
};
const valid = (sha:unknown): sha is string => typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha);
const repository = (name:string) => name.replace(/^https:\/\/github\.com\//i,'').replace(/\.git$/i,'').toLowerCase();
function pull(url:string | undefined, repo:string) {
  const m = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/pull\/(\d+)$/i.exec(url ?? '');
  return m && m[1]!.toLowerCase() === repository(repo) ? m[1] + '/pulls/' + m[2] : null;
}
function job(output:Report['outputs'][number], k:{system:string|null; url:string|null; revision:string|null}) {
  const repo = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/actions\/runs\/\d+\/job\/\d+$/i.exec(k.url ?? '')?.[1];
  if (!repo || k.system !== 'GitHub Actions' || !valid(k.revision)) return;
  if (output.kind === 'pull_request' ? pull(output.url,repo) : output.kind === 'commit' && repository(output.repository) === repo.toLowerCase() && output.commit === k.revision)
    return {repo,revision:k.revision};
}
// Fixed public API, no credentials, redirects, arbitrary hosts or agent-supplied paths.
async function github(path:string):Promise<GitHub|null> {
  try {
    if (path.split('/').some(p => p === '.' || p === '..')) return null;
    const response = await fetch('https://api.github.com/repos/' + path, {redirect:'error',signal:AbortSignal.timeout(4000)});
    return response.ok ? await response.json() as GitHub : null;
  } catch { return null; }
}
async function read(w:Watch) {
  if (w.kind === 'finish') {
    const pr = await github(w.path);
    if (pr?.merged !== false || pr.state !== 'open' || pr.head?.sha !== w.source || pr.base?.ref !== w.branch) return pr;
    // A direct merge may have bypassed the PR. Only retry an open PR after checking ancestry too.
    const compared = await github(w.path.split('/pulls/')[0] + '/compare/' + w.source + '...' + w.branch + '?per_page=1');
    if (!valid(compared?.merge_base_commit?.sha)) return null;
    return compared.merge_base_commit.sha === w.source ? {...pr,merged:true,merge_commit_sha:w.source} : pr;
  }
  if (w.kind === 'checks') return github(w.repo + '/commits/' + w.revision + '/check-runs?per_page=100');
  const [a,b] = await Promise.all([w.source,w.merged].map(sha => github(w.repo + '/git/commits/' + sha)));
  return a?.sha === w.source && b?.sha === w.merged && valid(a.tree?.sha) && a.tree.sha === b.tree?.sha ? a : null;
}
