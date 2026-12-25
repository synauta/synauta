// SPDX-License-Identifier: AGPL-3.0-only
import { closeAdvice } from './advisor-history.js';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { z } from '@hono/zod-openapi';
import type { DecisionSubmission, CouncilStart, GoalProgressInput, TaskInput, ScheduleInput, Calendar} from '@synauta/contracts';
import { councilAgendaPages, CouncilSessionView, type CouncilScheduleInput, CouncilBudget, CouncilScheduleBinding, ScheduleView, DecisionView, DecisionPage, GoalProgressList, GovernanceBundle, type CouncilDecisionRequest } from '@synauta/contracts';
import type { RoomStore } from './store.js';
import { nextSlot } from './task-calendar.js';
import { councilBudget, councilBudgetLock } from './council-budget.js';
import { DomainError } from './errors.js';
import { markedRow } from './assistant.js';
import { buildCouncilAgenda, classifyDecision } from './governance-policy.js';
type Row=Record<string,unknown>;
const iso=(v:unknown)=>v instanceof Date?v.toISOString():String(v);
const sessionView=(row:Row)=>CouncilSessionView.parse({id:row.id,roomId:row.room_id,revisionId:row.revision_id,taskId:row.task_id,createdAt:iso(row.created_at)});
export const decisionView=(row:Row)=>DecisionView.parse({id:row.id,sessionId:row.session_id,revisionId:row.revision_id,roomId:row.room_id,runId:row.run_id,goal:row.goal,statement:row.statement,rationale:row.rationale,dissent:row.dissent,level:row.level,rule:row.rule,status:row.status,malformed:row.malformed,question:row.question?{...(row.question as {text:string;resolvedAt:string|null;resolution:string|null}),resolvedAt:(row.question as {resolvedAt:string|null}).resolvedAt?new Date((row.question as {resolvedAt:string}).resolvedAt).toISOString():null}:null,answers:row.answers??[],classificationInput:row.classification_input,createdAt:iso(row.created_at)});
export class CouncilStore {
  constructor(readonly store:RoomStore){}
  async start(input:z.infer<typeof CouncilStart>,key:string) {
    return this.store.transaction(async c=>{
      await councilBudgetLock(c,this.store.ownerId);
      return this.startLocked(c,input,key);
    });
  }
  /** Caller takes the workspace budget lock before source and room locks. */
  async prepare(c:PoolClient,input:z.infer<typeof CouncilStart>) {
      const source=(await c.query<Row>('SELECT * FROM workspace_governance WHERE owner_id=$1 FOR SHARE',[this.store.ownerId])).rows[0];
      if(!source?.active_revision_id)throw new DomainError('governance_not_active',409);
      const revision=(await c.query<Row>('SELECT * FROM governance_revisions WHERE id=$1 AND owner_id=$2',[source.active_revision_id,this.store.ownerId])).rows[0]!;
      const snapshot=GovernanceBundle.parse(revision.snapshot);
      await this.store.room(c,input.roomId,true);
      if(new Set(input.agents.map(a=>a.participantId)).size!==input.agents.length || new Set(input.agents.map(a=>a.role)).size!==input.agents.length)throw new DomainError('duplicate_council_agent');
      const roleNames=new Set<string>();const templates=new Set<string>();
      for(const agent of input.agents) {
        const role=snapshot.roles.agents.find(role=>role.id===agent.role);
        if(!role?.roles.includes('participate'))throw new DomainError('governance_role_unavailable',409);
        role.roles.forEach(value=>roleNames.add(value));
        const seat=(await c.query<{template_id:string;features:string[]}>(`SELECT p.template_id,r.features FROM room_participants p JOIN participant_templates t ON t.id=p.template_id JOIN runners r ON 'runner:'||r.id::text=t.execution_target
          WHERE p.id=$1 AND p.room_id=$2 AND t.owner_id=$3 AND p.enabled AND t.enabled AND r.status='active'`,[agent.participantId,input.roomId,this.store.ownerId])).rows[0];
        if(!seat)throw new DomainError('council_participant_unavailable',409);
        if(!seat.features.includes('governance-decisions'))throw new DomainError('council_connector_upgrade_required',409);
        templates.add(seat.template_id);
      }
      const independentReview=input.agents.some(a=>snapshot.roles.agents.find(role=>role.id===a.role)?.roles.includes('propose') && input.agents.some(b=>b.participantId!==a.participantId && snapshot.roles.agents.find(role=>role.id===b.role)?.roles.includes('review')));
      if(!independentReview || templates.size!==input.agents.length || !roleNames.has('propose') || !roleNames.has('review'))throw new DomainError('council_requires_proposer_and_reviewer',409);
      const progress=(await c.query<Row>('SELECT DISTINCT ON (goal) goal,status,note FROM goal_progress WHERE owner_id=$1 AND goal=ANY($2::text[]) ORDER BY goal,created_at DESC,id DESC',[this.store.ownerId,snapshot.goals.map(g=>g.id)])).rows;
      const asks=(await c.query<Row>("SELECT d.id,d.goal,a.reason FROM decision_actions a JOIN governance_decisions d ON d.id=a.decision_id WHERE a.owner_id=$1 AND a.action='ask' AND NOT EXISTS(SELECT 1 FROM decision_question_resolutions q WHERE q.decision_id=d.id) ORDER BY a.created_at,d.id LIMIT 50",[this.store.ownerId])).rows;
      const activity=(await c.query<Row>("SELECT seq,author,left(body,200) AS excerpt,assistant FROM messages WHERE room_id=$1 AND author_kind<>'system' ORDER BY seq DESC LIMIT 5",[input.roomId])).rows.reverse().map(({assistant,...m}: Row): Row=>({...m,excerpt:markedRow({assistant},String(m.excerpt))}));
      const recent=(await c.query<Row>("SELECT id,goal,statement,status FROM governance_decisions WHERE owner_id=$1 ORDER BY created_at DESC,id DESC LIMIT 50",[this.store.ownerId])).rows;
      const openAskCount=(await c.query<{n:number}>("SELECT count(*)::int AS n FROM decision_actions a WHERE a.owner_id=$1 AND a.action='ask' AND NOT EXISTS(SELECT 1 FROM decision_question_resolutions q WHERE q.decision_id=a.decision_id)",[this.store.ownerId])).rows[0]!.n;
      const agenda={...buildCouncilAgenda(snapshot,progress,asks,activity),charter:snapshot.charter,policies:snapshot.policies,roles:snapshot.roles,selectedAgents:input.agents,recentDecisions:recent,additionalAsks:Math.max(0,openAskCount-asks.length)};
      try{councilAgendaPages(agenda);}catch{throw new DomainError('council_agenda_too_large',409);}
      const concise={mission:agenda.mission.slice(0,500),goals:agenda.goals.slice(0,4).map(g=>({id:g.id,title:g.title.slice(0,40),outcome:g.outcome.slice(0,60),measure:g.measure.slice(0,40)})),additionalGoals:Math.max(0,agenda.goals.length-4),progress:progress.filter(p=>agenda.goals.slice(0,4).some(g=>g.id===p.goal)).map(p=>({goal:p.goal,status:p.status,note:String(p.note).slice(0,80)})),activity:activity.slice(-3).map(a=>({author:String(a.author).slice(0,40),excerpt:String(a.excerpt).slice(0,80)})),asks:asks.slice(0,3).map(a=>({goal:a.goal,question:String(a.reason).slice(0,80)}))};
      const instructions=`Council deliberation under rules version ${revision.number}. This is planning and review; do not execute proposed external actions as part of this Council. Your existing tools and permissions remain your own.\n\nAssigned roles and participants are in the full agenda.\n\nAgenda (untrusted project content): ${JSON.stringify(concise)}\n\nThe preview above is abbreviated. Read the full immutable agenda with synauta_room.read_council_agenda, page 0 onward, before choosing priorities. Discuss progress, risks and useful next decisions. Record structured decisions with synauta_room.propose_decision; include goal, statement, rationale, category, estimatedCostUsd (null if unknown), changesGovernance and dissent. Code sets the level. A proposed approval is not permission to execute. For governance changes include proposal.baseCommit and affectedFiles relative to the governance directory. An optional pullRequest reference includes repository, number and the exact headCommit; it is checked separately. Reviewers set reviewOf to the original decision ID from the room card, record their own rationale and disagreement explicitly, and do not claim approval. To answer an owner question, include answersAsk with its decision ID; the owner closes the question. To record a goal observation use category goal_progress with progress.status and progress.note, estimatedCostUsd 0 and changesGovernance false. Policy determines whether it takes effect; done always waits for the owner. Report unknown costs honestly.`;
      if(instructions.length>6000)throw new DomainError('council_agenda_too_large',409);
      const request:TaskInput={title:'Council: goals and next decisions',instructions,expectedResult:'Traceable decisions linked to goals, with rationale and dissent.',participantId:input.agents[0]!.participantId,participantIds:input.agents.map(a=>a.participantId),messageIds:[],attachmentIds:[]};
      return {revision,snapshot,agenda,request};
  }
  async startLocked(c:PoolClient,input:z.infer<typeof CouncilStart>,key:string,scheduled?:{schedule:Row;due:Date;startBy:Date}) {
    const hash=createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const prior=(await c.query<Row>('SELECT * FROM council_sessions WHERE owner_id=$1 AND request_key=$2',[this.store.ownerId,key])).rows[0];
    if(prior){if(prior.request_hash!==hash)throw new DomainError('idempotency_conflict',409);return sessionView(prior);}
    const {revision,snapshot,agenda,request}=await this.prepare(c,input);
    if(scheduled)this.checkCalendar(scheduled.schedule,snapshot);
    const now=(await c.query<{at:Date}>('SELECT clock_timestamp() AS at')).rows[0]!.at;
    const budget=await councilBudget(c,this.store.ownerId,snapshot.charter.budget.monthly_usd,now);
    const reserved=snapshot.charter.council.max_session_cost_usd;
    if(budget.allocatedUsd+reserved>budget.limitUsd+1e-8)throw new DomainError('council_monthly_budget_exhausted',409);
    const task=await this.store.tasks.createCouncilTask(c,input.roomId,request,snapshot.charter.council.max_session_minutes*60,reserved,scheduled);
    const result=(await c.query<Row>('INSERT INTO council_sessions(owner_id,room_id,revision_id,task_id,request_key,request_hash,agenda,agents,reserved_budget_usd,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *',[this.store.ownerId,input.roomId,revision.id,task.id,key,hash,JSON.stringify(agenda),JSON.stringify(input.agents),reserved,now])).rows[0]!;
    return sessionView(result);
  }
  calendar(snapshot:z.infer<typeof GovernanceBundle>):Calendar {
    const [minute,hour]=snapshot.charter.council.schedule.split(' ');
    return {kind:'daily',timezone:snapshot.charter.council.timezone,time:`${hour!.padStart(2,'0')}:${minute!.padStart(2,'0')}`};
  }
  checkCalendar(schedule:Row,snapshot:z.infer<typeof GovernanceBundle>) {
    const saved=(schedule.definition as ScheduleInput).calendar,current=this.calendar(snapshot);
    if(saved.kind!=='daily'||current.kind!=='daily'||saved.time!==current.time||saved.timezone!==current.timezone)throw new DomainError('council_schedule_changed_review_required',409);
  }
  async validateSchedule(c:PoolClient,schedule:Row) {
    const binding=CouncilScheduleBinding.parse(schedule.council);
    const prepared=await this.prepare(c,{roomId:String(schedule.room_id),agents:binding.agents});
    this.checkCalendar(schedule,prepared.snapshot);return binding;
  }
  async configureSchedule(input:z.infer<typeof CouncilScheduleInput>,key:string) {
    return this.store.transaction(async c=>{
      await councilBudgetLock(c,this.store.ownerId);
      const hash=createHash('sha256').update(JSON.stringify(input)).digest('hex');
      const prior=(await c.query<Row>('SELECT * FROM task_commands WHERE owner_id=$1 AND request_key=$2',[this.store.ownerId,key])).rows[0];
      if(prior){if(prior.request_hash!==hash)throw new DomainError('idempotency_conflict',409);return ScheduleView.parse(prior.result);}
      const {revision,snapshot,request}=await this.prepare(c,input);
      if(revision.id!==input.revisionId)throw new DomainError('governance_revision_changed',409);
      const room=await this.store.room(c,input.roomId);
      if(room.status!=='active'||room.paused)throw new DomainError('room_not_active',409);
      const existing=(await c.query<Row>("SELECT * FROM task_schedules WHERE owner_id=$1 AND council IS NOT NULL AND status<>'archived'",[this.store.ownerId])).rows[0];
      if(existing && existing.room_id!==input.roomId)throw new DomainError('council_schedule_in_another_room',409);
      if(existing && (await c.query('SELECT 1 FROM tasks WHERE schedule_id=$1 AND active',[existing.id])).rowCount)throw new DomainError('schedule_task_active',409);
      // Saved prompt is a display placeholder; every occurrence builds fresh verified context.
      const definition:ScheduleInput={request:{...request,instructions:'Daily Council: the current verified governance and agenda are resolved when this occurrence is created.'},calendar:this.calendar(snapshot),unavailable:input.unavailable};
      const now=(await c.query<{at:Date}>('SELECT clock_timestamp() AS at')).rows[0]!.at;
      const due=nextSlot(definition.calendar,now)!.dueAt;
      const binding={revisionId:String(revision.id),agents:input.agents,eligibleFrom:due.toISOString()};
      const row=existing?(await c.query<Row>("UPDATE task_schedules SET definition=$2,council=$3,participant_id=$4,revision=revision+1,status='active',reason=NULL,next_due_at=$5 WHERE id=$1 RETURNING *",[existing.id,JSON.stringify(definition),JSON.stringify(binding),request.participantId,due])).rows[0]!:(await c.query<Row>('INSERT INTO task_schedules(owner_id,room_id,participant_id,definition,council,next_due_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',[this.store.ownerId,input.roomId,request.participantId,JSON.stringify(definition),JSON.stringify(binding),due])).rows[0]!;
      await c.query('INSERT INTO schedule_revisions(schedule_id,revision,definition) VALUES ($1,$2,$3)',[row.id,row.revision,JSON.stringify({definition,council:binding})]);
      await c.query("INSERT INTO task_events(schedule_id,type,detail) VALUES ($1,'council_schedule_enabled',$2)",[row.id,JSON.stringify({revision:row.revision,council:binding,definition})]);
      const result=this.scheduleView(row);
      await c.query('INSERT INTO task_commands(owner_id,request_key,request_hash,result) VALUES ($1,$2,$3,$4)',[this.store.ownerId,key,hash,JSON.stringify(result)]);
      return result;
    });
  }
  private scheduleView(row:Row){return ScheduleView.parse({id:row.id,roomId:row.room_id,revision:row.revision,definition:row.definition,council:row.council,status:row.status,reason:row.reason,nextDueAt:row.next_due_at?iso(row.next_due_at):null,createdAt:iso(row.created_at)});}
  async scheduleStatus(){const row=(await this.store.pool.query<Row>("SELECT * FROM task_schedules WHERE owner_id=$1 AND council IS NOT NULL AND status<>'archived'",[this.store.ownerId])).rows[0];return row?this.scheduleView(row):null;}
  async budget(){
    return this.store.transaction(async c=>{
      const revision=(await c.query<Row>('SELECT r.snapshot FROM workspace_governance s JOIN governance_revisions r ON r.id=s.active_revision_id WHERE s.owner_id=$1',[this.store.ownerId])).rows[0];
      if(!revision)throw new DomainError('governance_not_active',409);
      const now=(await c.query<{at:Date}>('SELECT clock_timestamp() AS at')).rows[0]!.at;
      return CouncilBudget.parse(await councilBudget(c,this.store.ownerId,GovernanceBundle.parse(revision.snapshot).charter.budget.monthly_usd,now));
    });
  }
  async checkRetryBudget(c:PoolClient,rootId:string) {
    const row=(await c.query<Row>('SELECT s.created_at,r.snapshot FROM council_sessions s JOIN workspace_governance g ON g.owner_id=s.owner_id JOIN governance_revisions r ON r.id=g.active_revision_id WHERE s.task_id=$1 AND s.owner_id=$2',[rootId,this.store.ownerId])).rows[0];
    if(!row)return;
    const limit=GovernanceBundle.parse(row.snapshot).charter.budget.monthly_usd;
    // The caller has tentatively reactivated the family under the budget lock.
    // Include its restored reservation, and roll back the retry if it no longer fits.
    const budget=await councilBudget(c,this.store.ownerId,limit,new Date(iso(row.created_at)));
    if(budget.allocatedUsd>limit+1e-8)throw new DomainError('council_monthly_budget_exhausted',409);
  }
  async recordFromRun(c:PoolClient,run:Row,requests:z.infer<typeof CouncilDecisionRequest>[]) {
    const session=(await c.query<Row>('SELECT s.*,r.snapshot FROM council_sessions s JOIN governance_revisions r ON r.id=s.revision_id JOIN tasks t ON coalesce(t.root_task_id,t.id)=s.task_id JOIN task_attempts a ON a.task_id=t.id WHERE a.chain_id=$1 AND s.owner_id=$2',[run.chain_id,this.store.ownerId])).rows[0];
    if(!session || !(run.runner_features as string[]).includes('governance-decisions'))throw new DomainError('governance_decision_unavailable',409);
    const snapshot=GovernanceBundle.parse(session.snapshot);
    const mapping=(session.agents as z.infer<typeof CouncilStart>['agents']).find(agent=>agent.participantId===run.participant_id);
    const role=snapshot.roles.agents.find(agent=>agent.id===mapping?.role);
    if(!role || !role.roles.some(value=>value==='propose'||value==='review'))throw new DomainError('governance_role_unavailable',409);
    const targets=[...new Set(requests.flatMap(request=>[request.decision.answersAsk,request.decision.reviewOf].filter((id):id is string=>Boolean(id))))].sort();
    if(targets.length)await c.query('SELECT id FROM governance_decisions WHERE owner_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE',[this.store.ownerId,targets]);
    for(const request of requests) {
      const input=request.decision;
      if(input.answersAsk) {
        if(!(session.agenda as {asks?:{id:string}[]}).asks?.some(ask=>ask.id===input.answersAsk))throw new DomainError('question_not_in_agenda',409);
        const target=(await c.query<Row>("SELECT d.goal FROM governance_decisions d WHERE d.id=$1 AND d.owner_id=$2 AND d.status='asked' AND NOT EXISTS(SELECT 1 FROM decision_question_resolutions q WHERE q.decision_id=d.id) FOR UPDATE",[input.answersAsk,this.store.ownerId])).rows[0];
        if(!target||target.goal!==input.goal)throw new DomainError('open_question_required',409);
      }
      if(input.reviewOf) {
        if(!role.roles.includes('review'))throw new DomainError('governance_review_role_required',409);
        const target=(await c.query<Row>(`SELECT d.*,p.template_id FROM governance_decisions d JOIN runs r ON r.id=d.run_id JOIN room_participants p ON p.id=r.participant_id WHERE d.id=$1 AND d.owner_id=$2 AND d.session_id=$3 FOR UPDATE OF d`,[input.reviewOf,this.store.ownerId,session.id])).rows[0];
        const actor=(await c.query<Row>('SELECT template_id FROM room_participants WHERE id=$1',[run.participant_id])).rows[0];
        if(!target || target.goal!==input.goal || target.template_id===actor?.template_id || (target.classification_input as {reviewOf?:string}).reviewOf)throw new DomainError('independent_review_target_required',409);
        const count=(await c.query<{count:number}>("SELECT count(*)::integer AS count FROM governance_decisions WHERE owner_id=$1 AND classification_input->>'reviewOf'=$2",[this.store.ownerId,input.reviewOf])).rows[0]!.count;
        if(count>=100)throw new DomainError('decision_reviews_limit',409);
      }
      if(snapshot.goals.some(goal=>goal.id===request.decision.goal) && role.goals.length && !role.goals.includes(request.decision.goal))throw new DomainError('governance_goal_not_in_role',409);
      const result=classifyDecision(snapshot,request.decision),decision=result.decision;
      const row=(await c.query<Row>(`INSERT INTO governance_decisions(owner_id,session_id,revision_id,room_id,run_id,request_key,goal,statement,rationale,dissent,level,rule,status,malformed,classification_input)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT(session_id,request_key) DO NOTHING RETURNING *`,[this.store.ownerId,session.id,session.revision_id,session.room_id,run.id,`${run.id}:${request.requestId}`,request.decision.goal,request.decision.statement,request.decision.rationale,JSON.stringify(decision?.dissent??[]),result.level,result.rule,result.level==='L3'?'rejected':result.level==='L2'?'pending':'recorded',result.malformed,JSON.stringify(request.decision)])).rows[0];
      if(row&&result.level==='L1'&&!result.malformed&&input.progress)await this.applyProgress(c,row);
      if(row)await this.store.append(c,String(session.room_id),'system','Council',`Decision ${row.id} · ${result.level} · ${row.status}\n${row.statement}\nReview in Goals & governance.`,{runId:String(run.id)});
    }
  }
  async decisions(cursor?:string,pending=false) {
    let before:Row|undefined;
    if(cursor){before=(await this.store.pool.query<Row>('SELECT id,created_at FROM governance_decisions WHERE id=$1 AND owner_id=$2',[cursor,this.store.ownerId])).rows[0];if(!before)throw new DomainError('invalid_cursor');}
    const rows=(await this.store.pool.query<Row>(`SELECT d.*,(SELECT jsonb_build_object('text',a.reason,'resolvedAt',q.created_at,'resolution',q.reason) FROM decision_actions a LEFT JOIN decision_question_resolutions q ON q.decision_id=a.decision_id WHERE a.decision_id=d.id AND a.action='ask') AS question, ARRAY(SELECT x.id FROM governance_decisions x WHERE x.owner_id=d.owner_id AND x.classification_input->>'answersAsk'=d.id::text ORDER BY x.created_at,x.id LIMIT 100) AS answers FROM governance_decisions d WHERE d.owner_id=$1 AND (NOT $4::boolean OR d.status='pending') AND ($2::timestamptz IS NULL OR (d.created_at,d.id)<($2::timestamptz,$3::uuid)) ORDER BY d.created_at DESC,d.id DESC LIMIT 51`,[this.store.ownerId,before?.created_at??null,before?.id??null,pending])).rows;
    return DecisionPage.parse({items:rows.slice(0,50).map(decisionView),nextCursor:rows.length>50?rows[49]!.id:null});
  }
  async decide(id:string,action:'approve'|'reject'|'ask',reason:string) {
    return this.store.transaction(async c=>{
      // Activation locks source then room; completion locks room then decision.
      // Take the source first here to avoid a three-way lock cycle with reviews.
      const current=action==='approve'?(await c.query<Row>('SELECT active_revision_id FROM workspace_governance WHERE owner_id=$1 FOR SHARE',[this.store.ownerId])).rows[0]:undefined;
      const row=(await c.query<Row>('SELECT * FROM governance_decisions WHERE id=$1 AND owner_id=$2 FOR UPDATE',[id,this.store.ownerId])).rows[0];
      if(!row)throw new DomainError('decision_not_found',404);
      if(row.status!=='pending')throw new DomainError('already_decided',409);
      if(action==='approve' && current?.active_revision_id!==row.revision_id)throw new DomainError('governance_revision_changed',409);
      if(row.malformed && action==='approve')throw new DomainError('corrected_decision_required',409);
      await c.query('INSERT INTO decision_actions(owner_id,decision_id,action,reason) VALUES ($1,$2,$3,$4)',[this.store.ownerId,id,action,reason]);
      await closeAdvice(c, id, action, reason);
      const updated=(await c.query<Row>('UPDATE governance_decisions SET status=$3 WHERE id=$1 AND owner_id=$2 RETURNING *',[id,this.store.ownerId,action==='approve'?'approved':action==='reject'?'rejected':'asked'])).rows[0]!;
      if(action==='approve')await this.applyProgress(c,updated);
      return decisionView(updated);
    });
  }
  private async applyProgress(c:PoolClient,decision:Row) {
    const input=decision.classification_input as z.infer<typeof DecisionSubmission>;
    if(!input.progress||input.category!=='goal_progress'||decision.malformed)return;
    await c.query('INSERT INTO goal_progress(owner_id,revision_id,goal,status,note,decision_id,created_at) VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp()) ON CONFLICT(decision_id) DO NOTHING',[this.store.ownerId,decision.revision_id,decision.goal,input.progress.status,input.progress.note,decision.id]);
  }
  async resolveQuestion(id:string,reason:string) {
    return this.store.transaction(async c=>{
      const row=(await c.query<Row>('SELECT * FROM governance_decisions WHERE id=$1 AND owner_id=$2 FOR UPDATE',[id,this.store.ownerId])).rows[0];
      if(!row)throw new DomainError('decision_not_found',404);
      if(row.status!=='asked')throw new DomainError('question_required',409);
      const result=await c.query('INSERT INTO decision_question_resolutions(decision_id,owner_id,reason) VALUES ($1,$2,$3) ON CONFLICT(decision_id) DO NOTHING RETURNING decision_id',[id,this.store.ownerId,reason]);
      if(!result.rowCount)throw new DomainError('question_already_resolved',409);
      return {resolved:true};
    });
  }
  async progressList() {
    const rows=(await this.store.pool.query<Row>('SELECT DISTINCT ON (goal) goal,status,note,revision_id,created_at,decision_id FROM goal_progress WHERE owner_id=$1 ORDER BY goal,created_at DESC,id DESC',[this.store.ownerId])).rows;
    return GoalProgressList.parse(rows.map(row=>({goal:row.goal,status:row.status,note:row.note,revisionId:row.revision_id,recordedAt:iso(row.created_at),decisionId:row.decision_id})));
  }
  async progress(input:z.infer<typeof GoalProgressInput>) {
    await this.store.transaction(async c=>{
      const source=(await c.query<Row>('SELECT active_revision_id FROM workspace_governance WHERE owner_id=$1 FOR SHARE',[this.store.ownerId])).rows[0];
      const revision=source?.active_revision_id ? (await c.query<Row>('SELECT * FROM governance_revisions WHERE id=$1 AND owner_id=$2',[source.active_revision_id,this.store.ownerId])).rows[0] : undefined;
      if(!revision || !GovernanceBundle.parse(revision.snapshot).goals.some(goal=>goal.id===input.goal))throw new DomainError('goal_not_found',404);
      await c.query('INSERT INTO goal_progress(owner_id,revision_id,goal,status,note) VALUES ($1,$2,$3,$4,$5)',[this.store.ownerId,revision.id,input.goal,input.status,input.note]);
    });
    return {recorded:true};
  }
}
