// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { DeliveryPage, NotificationSettings, publicText, type DecisionCard, type NotificationPrefs } from '@synauta/contracts';
import type { z } from '@hono/zod-openapi';
import type { RoomStore } from './store.js';
import { DomainError } from './errors.js';
import { NotificationError, type NotificationFactory, type NotificationPayload } from './notification-adapters.js';
type Row=Record<string,unknown>;
const iso=(v:unknown)=>v instanceof Date?v.toISOString():String(v);
const time=(v:unknown)=>new Date(iso(v));
const when=(v:unknown)=>iso(time(v)).slice(0,16).replace('T',' ')+' UTC';
/** How long Synauta waits after a decision so that decisions arriving together make one message. */
export const NOTICE_WAIT_SECONDS=30;
type Card=Pick<z.infer<typeof DecisionCard>,'question'|'recommendation'|'byDefault'|'answers'>;
type Notice={title:string;path:string;card:Card;roomId?:string;next?:string|undefined;without?:string;goesOn?:string};
type Wait={key:string;at:Date;read:()=>Promise<Notice|null|undefined|false>};
// A notice leaves Synauta: a sentence with a link, a local path, a credential, a code or a command is left out, not shortened.
const UNSAFE=[/[a-z][\w+.-]*:\/\/|www\.|(?:[a-z0-9-]+\.)+[a-z]{2,}\//i,/[`$]|^\s*[>#]|\b(?:sudo|curl|wget|rm|git|npm|pnpm|npx|yarn|pip|brew|docker|kubectl|ssh|bash|sh|chmod|cd)\s+[-\w./~]/m,
 /\b[A-Z0-9]{4}-[A-Z0-9]{4}\b|\b\d{6,8}\b|\b(?:code|otp|pin)\s*[:：]|验证码|代码[:：]/i,/[A-Za-z0-9+/_=-]{32,}|~\/|\.\.?\/[\w.-]/];
export function clean(text:string|null|undefined,max=400){
 const kept=(text??'').split(/(?<=[.!?])\s+|(?<=[。！？])|\n+/).map(s=>s.trim()).filter(s=>s&&publicText(s,s.length+1)===s&&!UNSAFE.some(p=>p.test(s)));
 const out=Array.from(kept.join(' '));return out.length>max?out.slice(0,max-1).join('')+'…':out.join('');
}
const or=(text:string,fallback:string)=>text||fallback;
/** What to decide, what is recommended, what happens without an answer and by when, and which work goes on. */
function noticeText(n:Notice,room?:string){
 const {card}=n,recommended=card.answers?.find(a=>a.recommended)?.text;
 return [`${clean(n.title,160)}${room?` · ${clean(room,120)}`:''}`,
  `Decide: ${or(clean(card.question),'Open the card to read the question.')}`,
  `Recommended: ${or(clean(card.recommendation??recommended),'No recommendation: read the card before you answer.')}`,
  `Without an answer: ${n.without??(card.byDefault?`Synauta takes the default "${or(clean(card.byDefault.label,120),'default')}" at ${when(card.byDefault.at)}. It can be undone.`:'It waits for your answer. Nothing is decided without you.')}`,
  `Goes on: ${n.goesOn??'Other work goes on while this waits.'}${n.next&&clean(n.next)?` After your answer: ${clean(n.next)}`:''}`].join('\n');
}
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
 async enqueue(c:PoolClient,key:string,kind:'digest'|'decision_waiting',createdAt:Date,payload:NotificationPayload){
  const prefs=(await c.query<Row>('SELECT * FROM notification_preferences WHERE owner_id=$1 FOR SHARE',[this.store.ownerId])).rows[0];
  for(const adapter of this.factory(this.store.ownerId)){
   const since=prefs?.[`${adapter.channel}_since`];if(prefs?.[`${adapter.channel}_target`]!==adapter.targetKey||!since||+new Date(iso(since))>+createdAt)continue;
   await c.query('INSERT INTO notification_deliveries(owner_id,event_key,kind,channel,target_key,payload) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(owner_id,event_key,channel) DO NOTHING',[this.store.ownerId,key,kind,adapter.channel,adapter.targetKey,JSON.stringify(payload)]);
  }
 }
 /**
  * Every decision that waits for the owner, by its decision identity: a work item's or plan's decision id (so any
  * kind of card is covered), an agent's step and an action approval. Decisions that wait within NOTICE_WAIT_SECONDS
  * of the oldest unsent one go out as one message; one already in a delivery, answered or withdrawn is never sent.
  */
 async decisions(at=new Date()){
  await this.store.transaction(async c=>{
   const owner=this.store.ownerId;await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`notify:${owner}`]);
   const prefs=(await c.query<Row>('SELECT * FROM notification_preferences WHERE owner_id=$1',[owner])).rows[0];
   const since=this.factory(owner).filter(a=>prefs?.[`${a.channel}_since`]&&prefs[`${a.channel}_target`]===a.targetKey).map(a=>+new Date(iso(prefs![`${a.channel}_since`])));if(!since.length)return;
   const earliest=new Date(Math.min(...since)),args=[owner,earliest];
   const items=(await c.query<Row>("SELECT * FROM work_items WHERE owner_id=$1 AND state IN ('waiting_for_you','ready_for_you') AND coalesce(waiting_since,updated_at)>=$2",args)).rows;
   const plans=(await c.query<Row>("SELECT * FROM work_plans WHERE owner_id=$1 AND state IN ('paused','done') AND coalesce(waiting_since,paused_at,updated_at)>=$2",args)).rows;
   const steps=(await c.query<Row>(`SELECT s.id,s.created_at,s.expires_at,r.title AS room,p.display_name AS agent,
     (SELECT work_code(i.room_id,i.ref) FROM task_attempts a JOIN work_turns w ON w.task_id=a.task_id JOIN work_items i ON i.id=w.work_item_id WHERE a.chain_id=q.chain_id LIMIT 1) AS code
     FROM step_approvals s JOIN rooms r ON r.id=s.room_id JOIN room_participants p ON p.id=s.participant_id JOIN runs q ON q.id=s.run_id
     WHERE s.owner_id=$1 AND s.status='pending' AND s.expires_at>clock_timestamp() AND q.status='running' AND NOT q.cancel_requested AND q.lease_expires_at>clock_timestamp() AND s.created_at>=$2`,args)).rows;
   const actions=(await c.query<Row>("SELECT id,created_at,expires_at FROM approval_requests WHERE owner_id=$1 AND status='pending' AND expires_at>clock_timestamp() AND created_at>=$2",args)).rows;
   const waits:Wait[]=[
    ...items.map(r=>({key:`decision:${r.decision_id}`,at:time(r.waiting_since??r.updated_at),read:async()=>{const v=await this.store.work.view(c,r);return v.decision&&{title:[v.code,v.title].filter(Boolean).join(' '),roomId:v.roomId,path:`#room=${v.roomId}&item=${v.id}`,card:v.decision,next:v.briefing?.next};}})),
    ...plans.map(r=>({key:`decision:${r.decision_id}`,at:time(r.waiting_since??r.paused_at??r.updated_at),read:async()=>{const v=await this.store.work.plans.view(c,r);return v.decision&&{title:[v.code,v.title].filter(Boolean).join(' '),roomId:v.roomId,path:`#room=${v.roomId}&plan=${v.id}`,card:v.decision,next:v.briefing?.next};}})),
    // An agent's step names the agent, room and item only: never its title, command or options.
    ...steps.map(r=>({key:`step_requested:${r.id}`,at:time(r.created_at),read:async()=>({title:`${r.agent} in ${r.room}${r.code?` for ${r.code}`:''}`,path:`#step=${r.id}`,card:{question:`${r.agent} asks to allow a step.`,recommendation:'Read what the step does on its card before you allow it.',byDefault:null},without:`It waits for your answer until ${when(r.expires_at)}; without one the step is not done.`,goesOn:"The agent's turn waits for this step; other work goes on."})})),
    ...actions.map(r=>({key:`approval_requested:${r.id}`,at:time(r.created_at),read:async()=>({title:'Action approval',path:`#approval=${r.id}`,card:{question:'An agent asks for your approval before an action.',recommendation:'Read the exact action on its card, then approve or reject it.',byDefault:null},without:`It waits for your answer until ${when(r.expires_at)}; without one the action is not done.`,goesOn:'Other work goes on.'})})),
   ];
   const keys=waits.map(w=>w.key);
   const sent=new Set((await c.query<{k:string}>(`SELECT DISTINCT k FROM notification_deliveries d CROSS JOIN LATERAL jsonb_array_elements_text(coalesce(d.payload->'keys','[]'::jsonb)||to_jsonb(d.event_key)) k
     WHERE d.owner_id=$1 AND (d.event_key=ANY($2) OR d.payload->'keys' ?| $2) AND k=ANY($2)`,[owner,keys])).rows.map(r=>r.k));
   // At most 20 in one message, oldest first: the rest follow in the next run.
   const fresh=waits.filter((w,i)=>!sent.has(w.key)&&keys.indexOf(w.key)===i).sort((a,b)=>+a.at-+b.at).slice(0,20);
   if(!fresh.length||+at-+fresh[0]!.at<NOTICE_WAIT_SECONDS*1000)return;
   const ready=(await Promise.all(fresh.map(async w=>{const r=await w.read();return r&&{...w,...r};}))).filter(w=>w!==null&&w!==undefined&&w!==false);
   if(!ready.length)return;
   const rooms=new Map((await c.query<Row>('SELECT id,title FROM rooms WHERE owner_id=$1 AND id=ANY($2::uuid[])',[owner,ready.flatMap(w=>'roomId' in w&&w.roomId?[w.roomId]:[])])).rows.map(r=>[String(r.id),String(r.title)]));
   const decisions=ready.map(w=>({path:w.path,summary:noticeText(w,'roomId' in w&&w.roomId?rooms.get(w.roomId):undefined)}));
   const subject=ready.length===1?`Synauta: decide · ${clean(ready[0]!.title,120)}`:`Synauta: ${ready.length} decisions wait for you`;
   await this.enqueue(c,`decisions:${createHash('sha256').update(ready.map(w=>w.key).join(',')).digest('hex')}`,'decision_waiting',ready[0]!.at,{subject,path:ready[0]!.path,keys:ready.map(w=>w.key),decisions,
    summary:ready.length===1?'A decision waits for you.':`${ready.length} decisions wait for you. Decisions that wait within ${NOTICE_WAIT_SECONDS} seconds of each other come in one message.`});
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
