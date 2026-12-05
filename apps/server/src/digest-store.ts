// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import { DailyDigest, DigestPage, GovernanceBundle, type Digest } from '@synauta/contracts';
import type { RoomStore } from './store.js';
import { CouncilStore } from './council-store.js';
import { councilBudget } from './council-budget.js';
import { latestSlot } from './task-calendar.js';
import { NotificationStore } from './notification-store.js';
import { DomainError } from './errors.js';
type Row=Record<string,unknown>;
const iso=(v:unknown)=>v instanceof Date?v.toISOString():String(v);
export class DigestStore {
 constructor(readonly store:RoomStore,readonly notifications=new NotificationStore(store)){}
 async build(at?:Date):Promise<Digest|null>{
  for(let attempt=0;;attempt++)try{return await this.store.transaction(async c=>{
   await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
   await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`digest:${this.store.ownerId}`]);
   const now=at??(await c.query<{at:Date}>('SELECT clock_timestamp() AS at')).rows[0]!.at;
   const source=(await c.query<Row>('SELECT r.* FROM governance_sources s JOIN governance_revisions r ON r.id=s.active_revision_id WHERE s.owner_id=$1',[this.store.ownerId])).rows[0];if(!source)return null;
   const snapshot=GovernanceBundle.parse(source.snapshot),calendar=new CouncilStore(this.store).calendar(snapshot),slot=latestSlot(calendar,now);if(!slot)return null;
   const date=slot.key.slice(0,10),timezone=calendar.timezone;
   const local=Temporal.Instant.fromEpochMilliseconds(+now).toZonedDateTimeISO(timezone),today=local.toPlainDate().toString();
   const previous=(await c.query<Row>('SELECT * FROM daily_digests WHERE owner_id=$1 ORDER BY cutoff DESC,id DESC LIMIT 1',[this.store.ownerId])).rows[0];
   if((await c.query('SELECT 1 FROM daily_digests WHERE owner_id=$1 AND date=$2',[this.store.ownerId,date])).rowCount)return null;
   const start=previous?new Date(iso(previous.cutoff)):new Date(Temporal.PlainDate.from(date).toZonedDateTime(timezone).epochMilliseconds);
   if(+start>=+now||!previous&&+slot.dueAt<+new Date(iso(source.activated_at))&&date!==today)return null;
   const schedule=(await c.query<Row>("SELECT * FROM task_schedules WHERE owner_id=$1 AND council IS NOT NULL AND status<>'archived'",[this.store.ownerId])).rows[0];
   const occurrence=schedule?(await c.query<Row>('SELECT t.* FROM schedule_occurrences o JOIN tasks t ON t.id=o.task_id WHERE o.schedule_id=$1 AND o.due_at=$2',[schedule.id,slot.dueAt])).rows[0]:undefined;
   if(date===today&&occurrence?.active)return null;
   const pending=(await c.query<Row>("SELECT id,statement,created_at FROM governance_decisions WHERE owner_id=$1 AND status='pending' ORDER BY created_at,id LIMIT 5",[this.store.ownerId])).rows;
   const counts=(await c.query<{pending:number;overdue:number;approvals:number}>(`SELECT
    (SELECT count(*)::int FROM governance_decisions WHERE owner_id=$1 AND status='pending') AS pending,
    (SELECT count(*)::int FROM governance_decisions WHERE owner_id=$1 AND status='pending' AND created_at<$2::timestamptz-interval '3 days') AS overdue,
    (SELECT count(*)::int FROM approval_requests WHERE owner_id=$1 AND status='pending' AND expires_at>$2) AS approvals`,[this.store.ownerId,now])).rows[0]!;
   const decisions=(await c.query<{recorded:number;pending:number;rejected:number;proposals:number}>(`SELECT count(*) FILTER(WHERE level IN ('L0','L1'))::int AS recorded,count(*) FILTER(WHERE level='L2')::int AS pending,count(*) FILTER(WHERE level='L3')::int AS rejected,count(*) FILTER(WHERE classification_input ? 'proposal')::int AS proposals FROM governance_decisions WHERE owner_id=$1 AND created_at>$2 AND created_at<=$3`,[this.store.ownerId,start,now])).rows[0]!;
   const decided=(await c.query<Row>("SELECT id,level,statement FROM governance_decisions WHERE owner_id=$1 AND created_at>$2 AND created_at<=$3 AND level IN ('L0','L1') ORDER BY created_at,id LIMIT 20",[this.store.ownerId,start,now])).rows;
   const goals=(await c.query<Row>('SELECT DISTINCT ON(goal) goal,status,note FROM goal_progress WHERE owner_id=$1 AND created_at>$2 AND created_at<=$3 ORDER BY goal,created_at DESC,id DESC LIMIT 50',[this.store.ownerId,start,now])).rows;
   const goalChanges=(await c.query<{n:number}>('SELECT count(DISTINCT goal)::int AS n FROM goal_progress WHERE owner_id=$1 AND created_at>$2 AND created_at<=$3',[this.store.ownerId,start,now])).rows[0]!.n;
   const governance=(await c.query<{activated:number;rejected:number}>("SELECT count(*) FILTER(WHERE kind='revision_activated')::int AS activated,count(*) FILTER(WHERE kind='revision_rejected')::int AS rejected FROM governance_events WHERE owner_id=$1 AND created_at>$2 AND created_at<=$3",[this.store.ownerId,start,now])).rows[0]!;
   const sessions=(await c.query<{created:number;active:number;attention:number;skipped:number;missed:number}>(`SELECT
    (SELECT count(*)::int FROM council_sessions WHERE owner_id=$1 AND created_at>$2 AND created_at<=$3) AS created,
    (SELECT count(*)::int FROM council_sessions s JOIN tasks t ON t.id=s.task_id WHERE s.owner_id=$1 AND t.active) AS active,
    (SELECT count(*)::int FROM tasks t WHERE t.owner_id=$1 AND t.state='needs_attention' AND t.updated_at>$2 AND t.updated_at<=$3 AND (EXISTS(SELECT 1 FROM council_sessions s WHERE s.task_id=t.id AND s.owner_id=$1) OR EXISTS(SELECT 1 FROM task_schedules s WHERE s.id=t.schedule_id AND s.owner_id=$1 AND s.council IS NOT NULL))) AS attention,
    (SELECT count(*)::int FROM tasks t JOIN task_schedules s ON s.id=t.schedule_id WHERE t.owner_id=$1 AND s.council IS NOT NULL AND t.state='skipped' AND t.created_at>$2 AND t.created_at<=$3) AS skipped,
    (SELECT count(*)::int FROM tasks t JOIN task_schedules s ON s.id=t.schedule_id WHERE t.owner_id=$1 AND s.council IS NOT NULL AND t.state='missed' AND t.updated_at>$2 AND t.updated_at<=$3) AS missed`,[this.store.ownerId,start,now])).rows[0]!;
   const eligible=schedule?new Date(String((schedule.council as {eligibleFrom?:string}).eligibleFrom??iso(schedule.created_at))):null;
   // Allow the independent schedule worker to materialize a due occurrence.
   if(schedule?.status==='active'&&!occurrence&&eligible&&+slot.dueAt>=+eligible&&date===today&&+now<+slot.dueAt+300000)return null;
   const scheduleState:Digest['schedule']=!schedule?'disabled':schedule.status!=='active'?'paused':!occurrence?(eligible&&+slot.dueAt<+eligible?'not_due':'missing'):occurrence.active?'running':['reply_received','completed'].includes(String(occurrence.state))?'completed':'attention';
   const quiet=counts.pending+counts.approvals+decisions.recorded+decisions.pending+decisions.rejected+goalChanges+governance.activated+governance.rejected+sessions.created+sessions.active+sessions.attention+sessions.skipped+sessions.missed===0&&!['missing','running','attention'].includes(scheduleState);
   const content=DailyDigest.parse({id:randomUUID(),date,timezone,windowStart:start.toISOString(),cutoff:now.toISOString(),quiet,catchUp:Temporal.PlainDate.from(date).since(Temporal.Instant.fromEpochMilliseconds(+start).toZonedDateTimeISO(timezone).toPlainDate()).days>1,schedule:scheduleState,pending:counts.pending,overdue:counts.overdue,pendingApprovals:counts.approvals,needsYou:pending.map(r=>({id:r.id,statement:r.statement,createdAt:iso(r.created_at)})),decisions:{recorded:decisions.recorded,pending:decisions.pending,rejected:decisions.rejected},decided,goalChanges,goals,governance:{...governance,proposals:decisions.proposals},sessions,budget:await councilBudget(c,this.store.ownerId,snapshot.charter.budget.monthly_usd,now)});
   await c.query('INSERT INTO daily_digests(id,owner_id,date,cutoff,content) VALUES ($1,$2,$3,$4,$5)',[content.id,this.store.ownerId,date,now,JSON.stringify(content)]);
   await this.notifications.enqueue(c,`digest:${content.id}`,'digest',now,{subject:`Synauta: daily digest · ${date}`,summary:quiet?'Quiet day. No new Council updates or pending decisions.':`${content.pending} pending decisions; ${content.pendingApprovals} action approvals; ${sessions.created} Council sessions. Schedule: ${scheduleState}. Review the full digest in Synauta.`,path:`#digest=${content.id}`});
   return content;
  });}catch(error){if(attempt<2&&error&&typeof error==='object'&&'code' in error&&['40001','23505'].includes(String(error.code)))continue;throw error;}
 }
 async list(cursor?:string){
  const before=cursor?(await this.store.pool.query<Row>('SELECT id,cutoff FROM daily_digests WHERE id=$1 AND owner_id=$2',[cursor,this.store.ownerId])).rows[0]:undefined;if(cursor&&!before)throw new DomainError('invalid_cursor');
  const rows=(await this.store.pool.query<Row>('SELECT * FROM daily_digests WHERE owner_id=$1 AND ($2::timestamptz IS NULL OR (cutoff,id)<($2,$3::uuid)) ORDER BY cutoff DESC,id DESC LIMIT 21',[this.store.ownerId,before?.cutoff??null,before?.id??null])).rows;
  return DigestPage.parse({items:rows.slice(0,20).map(r=>r.content),nextCursor:rows.length>20?rows[19]!.id:null});
 }
 async detail(id:string){const r=(await this.store.pool.query<Row>('SELECT content FROM daily_digests WHERE id=$1 AND owner_id=$2',[id,this.store.ownerId])).rows[0];if(!r)throw new DomainError('digest_not_found',404);return DailyDigest.parse(r.content);}
}
