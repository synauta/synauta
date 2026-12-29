// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { DeliveryPage, NotificationSettings, type NotificationPrefs } from '@synauta/contracts';
import type { RoomStore } from './store.js';
import { DomainError } from './errors.js';
import { NotificationError, type NotificationFactory, type NotificationPayload } from './notification-adapters.js';
type Row=Record<string,unknown>;
const iso=(v:unknown)=>v instanceof Date?v.toISOString():String(v);
export class NotificationStore {
 constructor(readonly store:RoomStore,readonly factory:NotificationFactory=()=>[]){}
 async settings(){
  const row=(await this.store.pool.query<Row>('SELECT * FROM notification_preferences WHERE owner_id=$1',[this.store.ownerId])).rows[0],adapters=this.factory(this.store.ownerId);
  const email=adapters.find(a=>a.channel==='email'),webhook=adapters.find(a=>a.channel==='webhook');
  const changed=(channel:'email'|'webhook',key:string|undefined)=>Boolean(row?.[`${channel}_since`]&&key&&row?.[`${channel}_target`]!==key);
  return NotificationSettings.parse({preferences:{email:Boolean(row?.email_since)&&!changed('email',email?.targetKey),webhook:Boolean(row?.webhook_since)&&!changed('webhook',webhook?.targetKey)},available:{email:Boolean(email),webhook:Boolean(webhook)},needsConfirmation:{email:changed('email',email?.targetKey),webhook:changed('webhook',webhook?.targetKey)},targets:{email:email?{key:email.targetKey,label:email.label}:null,webhook:webhook?{key:webhook.targetKey,label:webhook.label}:null}});
 }
 async configure(input:NotificationPrefs,expectedTargets:{email:string|null;webhook:string|null}){
  const adapters=this.factory(this.store.ownerId);for(const channel of ['email','webhook'] as const)if(input[channel]&&!adapters.some(a=>a.channel===channel))throw new DomainError('notification_channel_not_configured',409);
  for(const channel of ['email','webhook'] as const)if(input[channel]&&adapters.find(a=>a.channel===channel)?.targetKey!==expectedTargets[channel])throw new DomainError('notification_destination_changed',409);
  await this.store.transaction(async c=>{
   await c.query(`INSERT INTO notification_preferences(owner_id,email_since,webhook_since,email_target,webhook_target) VALUES ($1,CASE WHEN $2 THEN clock_timestamp() END,CASE WHEN $3 THEN clock_timestamp() END,$4,$5)
    ON CONFLICT(owner_id) DO UPDATE SET email_since=CASE WHEN $2 THEN CASE WHEN notification_preferences.email_target=$4 THEN coalesce(notification_preferences.email_since,clock_timestamp()) ELSE clock_timestamp() END END,webhook_since=CASE WHEN $3 THEN CASE WHEN notification_preferences.webhook_target=$5 THEN coalesce(notification_preferences.webhook_since,clock_timestamp()) ELSE clock_timestamp() END END,email_target=$4,webhook_target=$5`,[this.store.ownerId,input.email,input.webhook,input.email?expectedTargets.email:null,input.webhook?expectedTargets.webhook:null]);
   await c.query("UPDATE notification_deliveries SET status='cancelled',last_error='channel_disabled' WHERE owner_id=$1 AND status IN ('pending','sending') AND ((channel='email' AND NOT $2) OR (channel='webhook' AND NOT $3))",[this.store.ownerId,input.email,input.webhook]);
  });return this.settings();
 }
 async enqueue(c:PoolClient,key:string,kind:'digest'|'approval_requested'|'approval_decided',createdAt:Date,payload:NotificationPayload){
  const prefs=(await c.query<Row>('SELECT * FROM notification_preferences WHERE owner_id=$1 FOR SHARE',[this.store.ownerId])).rows[0];
  for(const adapter of this.factory(this.store.ownerId)){
   const since=prefs?.[`${adapter.channel}_since`];if(prefs?.[`${adapter.channel}_target`]!==adapter.targetKey||!since||+new Date(iso(since))>+createdAt)continue;
   await c.query('INSERT INTO notification_deliveries(owner_id,event_key,kind,channel,target_key,payload) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(owner_id,event_key,channel) DO NOTHING',[this.store.ownerId,key,kind,adapter.channel,adapter.targetKey,JSON.stringify(payload)]);
  }
 }
 async approvals(){
  await this.store.transaction(async c=>{
   const prefs=(await c.query<Row>('SELECT * FROM notification_preferences WHERE owner_id=$1',[this.store.ownerId])).rows[0];if(!prefs?.email_since&&!prefs?.webhook_since)return;
   const channels=this.factory(this.store.ownerId).filter(a=>prefs[`${a.channel}_target`]===a.targetKey).map(a=>a.channel);if(!channels.length)return;
   const earliest=new Date(Math.min(...[prefs.email_since,prefs.webhook_since].filter(Boolean).map(v=>+new Date(iso(v)))));
   // Project only public names and the request as destination. Each step shares the
   // approval channel preferences, retry policy and unique delivery key.
   const steps=(await c.query<Row>(`SELECT s.id,s.created_at,s.room_id,r.title AS room,p.display_name AS agent,
     (SELECT work_code(i.room_id,i.ref) FROM task_attempts a JOIN work_turns w ON w.task_id=a.task_id JOIN work_items i ON i.id=w.work_item_id WHERE a.chain_id=q.chain_id LIMIT 1) AS code
     FROM step_approvals s JOIN rooms r ON r.id=s.room_id JOIN room_participants p ON p.id=s.participant_id
     JOIN runs q ON q.id=s.run_id WHERE s.owner_id=$1 AND s.status='pending' AND s.expires_at>clock_timestamp()
       AND q.status='running' AND NOT q.cancel_requested AND q.lease_expires_at>clock_timestamp() AND s.created_at>=$2
       AND EXISTS(SELECT 1 FROM notification_preferences pref CROSS JOIN LATERAL (VALUES ('email',pref.email_since),('webhook',pref.webhook_since)) ch(name,since)
         WHERE pref.owner_id=s.owner_id AND ch.name=ANY($3::text[]) AND s.created_at>=ch.since
         AND NOT EXISTS(SELECT 1 FROM notification_deliveries d WHERE d.owner_id=s.owner_id AND d.channel=ch.name AND d.event_key='step_requested:'||s.id::text))
     ORDER BY s.created_at,s.id LIMIT 100`,[this.store.ownerId,earliest,channels])).rows;
   for(const step of steps)await this.enqueue(c,`step_requested:${step.id}`,'approval_requested',new Date(iso(step.created_at)),{
     subject:'Synauta: approval request',summary:`${step.agent} needs your approval in ${step.room}${step.code ? ` for ${step.code}` : ''}.`,path:`#step=${step.id}`,
   });
   const rows=(await c.query<Row>(`SELECT a.* FROM approval_requests a WHERE owner_id=$1 AND ((status='pending' AND expires_at>clock_timestamp() AND created_at>=$2) OR (status<>'pending' AND decided_at>=$2))
     AND EXISTS(SELECT 1 FROM notification_preferences p CROSS JOIN LATERAL (VALUES ('email',p.email_since),('webhook',p.webhook_since)) channels(name,since)
       WHERE p.owner_id=a.owner_id AND channels.name=ANY($3::text[]) AND channels.since IS NOT NULL AND coalesce(a.decided_at,a.created_at)>=channels.since
       AND NOT EXISTS(SELECT 1 FROM notification_deliveries d WHERE d.owner_id=a.owner_id AND d.channel=channels.name AND d.event_key=CASE WHEN a.status='pending' THEN 'approval_requested:' ELSE 'approval_decided:' END||a.id::text))
     ORDER BY coalesce(decided_at,created_at),id LIMIT 100`,[this.store.ownerId,earliest,channels])).rows;
   for(const row of rows){const kind=row.status==='pending'?'approval_requested':'approval_decided';await this.enqueue(c,`${kind}:${row.id}`,kind,new Date(iso(row.decided_at??row.created_at)),{subject:row.status==='pending'?(row.urgency==='urgent'?'Synauta: urgent approval request':'Synauta: approval request'):'Synauta: approval outcome',summary:row.status==='pending'?'An agent requested your review. Open Synauta to see the exact action and current status.':`The approval request is ${row.status}. Open Synauta to review its audit and continuation.`,path:`#approval=${row.id}`});}
  });
 }
 async deliverOne(){
  const row=await this.store.transaction(async c=>{
   const candidate=(await c.query<Row>(`SELECT d.* FROM notification_deliveries d WHERE owner_id=$1 AND ((status='pending' AND next_attempt_at<=clock_timestamp()) OR (status='sending' AND lease_until<=clock_timestamp())) ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`,[this.store.ownerId])).rows[0];if(!candidate)return null;
   const prefs=(await c.query<Row>('SELECT * FROM notification_preferences WHERE owner_id=$1',[this.store.ownerId])).rows[0],adapter=this.factory(this.store.ownerId).find(a=>a.channel===candidate.channel);
   const deadline=candidate.first_attempt_at?+new Date(iso(candidate.first_attempt_at))+23*3600000:Infinity;
   const error=!prefs?.[`${candidate.channel}_since`]?'channel_disabled':!adapter?'channel_unconfigured':adapter.targetKey!==candidate.target_key||prefs?.[`${candidate.channel}_target`]!==adapter.targetKey?'destination_changed':Number(candidate.attempts)>=6?'attempt_limit':Date.now()>=deadline?'idempotency_window_elapsed':null;
   if(error){await c.query("UPDATE notification_deliveries SET status=$2,last_error=$3 WHERE id=$1",[candidate.id,error==='channel_disabled'?'cancelled':'failed',error]);return null;}
   return (await c.query<Row>("UPDATE notification_deliveries SET status='sending',attempts=attempts+1,fence=$2,lease_until=clock_timestamp()+interval '30 seconds',first_attempt_at=coalesce(first_attempt_at,clock_timestamp()) WHERE id=$1 RETURNING *",[candidate.id,randomUUID()])).rows[0]!;
  });
  if(!row)return;
  const adapter=this.factory(this.store.ownerId).find(a=>a.channel===row.channel)!;
  let failure:NotificationError|undefined;
  try{await adapter.send(String(row.id),row.payload as NotificationPayload,AbortSignal.timeout(10000));}catch(error){failure=error instanceof NotificationError?error:new NotificationError('delivery_unconfirmed');}
  await this.store.pool.query(`UPDATE notification_deliveries SET status=$3,last_error=$4,sent_at=CASE WHEN $3='sent' THEN clock_timestamp() ELSE NULL END,lease_until=NULL,next_attempt_at=clock_timestamp()+$5*interval '1 second' WHERE id=$1 AND owner_id=$6 AND fence=$2 AND status='sending'`,[row.id,row.fence,!failure?'sent':failure.retryable&&Number(row.attempts)<6?'pending':'failed',failure?.code??null,Math.min(3600,30*2**(Number(row.attempts)-1)),this.store.ownerId]);
 }
 async list(cursor?:string){
  const before=cursor?(await this.store.pool.query<Row>('SELECT id,created_at FROM notification_deliveries WHERE id=$1 AND owner_id=$2',[cursor,this.store.ownerId])).rows[0]:undefined;if(cursor&&!before)throw new DomainError('invalid_cursor');
  const rows=(await this.store.pool.query<Row>('SELECT * FROM notification_deliveries WHERE owner_id=$1 AND ($2::timestamptz IS NULL OR (created_at,id)<($2,$3::uuid)) ORDER BY created_at DESC,id DESC LIMIT 51',[this.store.ownerId,before?.created_at??null,before?.id??null])).rows;
  return DeliveryPage.parse({items:rows.slice(0,50).map(r=>({id:r.id,channel:r.channel,kind:r.kind,status:r.status,attempts:r.attempts,lastError:r.last_error,createdAt:iso(r.created_at),sentAt:r.sent_at?iso(r.sent_at):null})),nextCursor:rows.length>50?rows[49]!.id:null});
 }
}
