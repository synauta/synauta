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
type Notice={title:string;room?:unknown;path:string;card:Card;without?:string;goesOn?:string|undefined;next?:string|undefined};
type Wait={key:string;at:Date;read:()=>Promise<Notice|null>};
/** One decision in a stored message. `key` and `title` stay in the delivery record; adapters send `summary` and `path`. */
type Entry={key:string;at:Date;title:string;summary:string;path:string};
// A notice leaves Synauta: any sentence of free text with a link, a path or file name, a credential, a code or a command
// is left out whole. Text is kept only when nothing in it looks like one of them.
const UNSAFE=[/:\/\/|www\.|[/\\~]|\w\.[A-Za-z]/,/[`$|<>{}]|&&|(?:^|\s)--?[A-Za-z]|\[(?:redacted|local path)\]/,
 /\b(?:sudo|curl|wget|rm|git|npm|pnpm|npx|yarn|pip3?|python3?|node|brew|docker|kubectl|ssh|bash|sh|zsh|chmod|chown|cd|cat|export)\s+\S/i,
 /\b[A-Z0-9]{4}-[A-Z0-9]{4}\b|\d{6,}|\b(?:code|otp|pin|password|passcode)\s*[:：=]|验证码|密码/i,/[A-Za-z0-9+_=-]{24,}/];
/** `whole`: text whose meaning a missing sentence would change, such as a question or a recommendation, is kept whole or not at all. */
export function clean(text:unknown,max=400,whole=false){
 const all=String(text??'').split(/(?<=[.!?])\s+|(?<=[。！？])|\n+/).map(s=>s.trim()).filter(Boolean),kept=all.filter(s=>publicText(s,s.length+1)===s&&!UNSAFE.some(p=>p.test(s)));
 if(whole&&kept.length<all.length)return '';
 const out=Array.from(kept.join(' '));return out.length>max?out.slice(0,max-1).join('')+'…':out.join('');
}
const or=(...texts:string[])=>texts.find(Boolean)??'';
/** What to decide, what is recommended, what happens without an answer and by when, and which work goes on. */
function noticeText(n:Notice){
 const {card}=n,ready=card.answers?.find(a=>a.recommended);
 return [`${or(clean(n.title,160),'A decision')}${clean(n.room,120)?` · ${clean(n.room,120)}`:''}`,
  `Decide: ${or(clean(card.question,400,true),'Open the card to read the question.')}`,
  `Recommended: ${or(clean(card.recommendation,400,true),clean(ready?.text,400,true),clean(ready?.label,120,true),'No recommendation: read the card before you answer.')}`,
  `Without an answer: ${n.without??(card.byDefault?`Synauta takes the default "${or(clean(card.byDefault.label,120),'default')}" at ${when(card.byDefault.at)}. It can be undone.`:'It waits for your answer. Nothing is decided without you.')}`,
  `Goes on: ${or(clean(n.goesOn),'Other work goes on while this waits.')}${clean(n.next)?` After your answer: ${clean(n.next)}`:''}`].join('\n');
}
/** The message for the decisions of one delivery, oldest first. */
const notice=(entries:Entry[]):NotificationPayload=>({path:entries[0]!.path,decisions:entries,
 subject:entries.length===1?`Synauta: decide · ${entries[0]!.title}`:`Synauta: ${entries.length} decisions wait for you`,
 summary:entries.length===1?'A decision waits for you.':`${entries.length} decisions wait for you. Decisions that wait within ${NOTICE_WAIT_SECONDS} seconds of each other come in one message.`});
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
 async enqueue(c:PoolClient,key:string,kind:'digest'|'decision_waiting',createdAt:Date,payload:NotificationPayload,channel?:string){
  const prefs=(await c.query<Row>('SELECT * FROM notification_preferences WHERE owner_id=$1 FOR SHARE',[this.store.ownerId])).rows[0];
  for(const adapter of this.factory(this.store.ownerId)){
   const since=prefs?.[`${adapter.channel}_since`];if(channel&&adapter.channel!==channel||prefs?.[`${adapter.channel}_target`]!==adapter.targetKey||!since||+new Date(iso(since))>+createdAt)continue;
   await c.query('INSERT INTO notification_deliveries(owner_id,event_key,kind,channel,target_key,payload) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(owner_id,event_key,channel) DO NOTHING',[this.store.ownerId,key,kind,adapter.channel,adapter.targetKey,JSON.stringify(payload)]);
  }
 }
 /**
  * The decisions that wait for the owner, by their decision identity: a work item's or plan's decision id (so any
  * kind of card is covered), an agent's step and an action approval. `keys`: only these, to check them again.
  */
 private async waiting(c:PoolClient,since:Date,keys:string[]|null=null):Promise<Wait[]>{
  const args=[this.store.ownerId,since,keys];
  const items=(await c.query<Row>("SELECT * FROM work_items WHERE owner_id=$1 AND state IN ('waiting_for_you','ready_for_you') AND coalesce(waiting_since,updated_at)>=$2 AND ($3::text[] IS NULL OR 'decision:'||decision_id=ANY($3))",args)).rows;
  const plans=(await c.query<Row>("SELECT * FROM work_plans WHERE owner_id=$1 AND state IN ('paused','done') AND coalesce(waiting_since,paused_at,updated_at)>=$2 AND ($3::text[] IS NULL OR 'decision:'||decision_id=ANY($3))",args)).rows;
  const steps=(await c.query<Row>(`SELECT s.id,s.created_at,s.expires_at,r.title AS room,p.display_name AS agent,
    (SELECT work_code(i.room_id,i.ref) FROM task_attempts a JOIN work_turns w ON w.task_id=a.task_id JOIN work_items i ON i.id=w.work_item_id WHERE a.chain_id=q.chain_id LIMIT 1) AS code
    FROM step_approvals s JOIN rooms r ON r.id=s.room_id JOIN room_participants p ON p.id=s.participant_id JOIN runs q ON q.id=s.run_id
    WHERE s.owner_id=$1 AND s.status='pending' AND s.expires_at>clock_timestamp() AND q.status='running' AND NOT q.cancel_requested AND q.lease_expires_at>clock_timestamp() AND s.created_at>=$2 AND ($3::text[] IS NULL OR 'step_requested:'||s.id=ANY($3))`,args)).rows;
  const actions=(await c.query<Row>("SELECT id,created_at,expires_at FROM approval_requests WHERE owner_id=$1 AND status='pending' AND expires_at>clock_timestamp() AND created_at>=$2 AND ($3::text[] IS NULL OR 'approval_requested:'||id=ANY($3))",args)).rows;
  const rooms=new Map((await c.query<Row>('SELECT id,title FROM rooms WHERE owner_id=$1 AND id=ANY($2::uuid[])',[this.store.ownerId,[...items,...plans].map(r=>r.room_id)])).rows.map(r=>[String(r.id),r.title]));
  const of=(v:{code:string|null;title:string;roomId:string;decision:Card|null},path:string,goesOn?:string,next?:string)=>v.decision?{title:[v.code,v.title].filter(Boolean).join(' '),room:rooms.get(v.roomId),path,card:v.decision,goesOn,next}:null;
  return [
   ...items.map(r=>({key:`decision:${r.decision_id}`,at:time(r.waiting_since??r.updated_at),read:async()=>{const v=await this.store.work.view(c,r);return of(v,`#room=${v.roomId}&item=${v.id}`,undefined,v.briefing?.next);}})),
   // A plan's briefing says what goes on while it waits, such as the current item.
   ...plans.map(r=>({key:`decision:${r.decision_id}`,at:time(r.waiting_since??r.paused_at??r.updated_at),read:async()=>{const v=await this.store.work.plans.view(c,r);return of(v,`#room=${v.roomId}&plan=${v.id}`,v.briefing?.done,v.briefing?.next);}})),
   // An agent's step names the agent, room and item only: never its title, command or options.
   ...steps.map(r=>({key:`step_requested:${r.id}`,at:time(r.created_at),read:async()=>({title:`${or(clean(r.agent,80),'An agent')}${r.code?` for ${r.code}`:''}`,room:r.room,path:`#step=${r.id}`,card:{question:'An agent asks to allow a step.',recommendation:'Read what the step does on its card before you allow it.',byDefault:null},without:`It waits for your answer until ${when(r.expires_at)}; without one the step is not done.`,goesOn:"The agent's turn waits for this step; other work goes on."})})),
   ...actions.map(r=>({key:`approval_requested:${r.id}`,at:time(r.created_at),read:async()=>({title:'Action approval',path:`#approval=${r.id}`,card:{question:'An agent asks for your approval before an action.',recommendation:'Read the exact action on its card, then approve or reject it.',byDefault:null},without:`It waits for your answer until ${when(r.expires_at)}; without one the action is not done.`})})),
  ];
 }
 /**
  * Sends every decision that waits, once per enabled channel. For each channel, the decisions that wait within
  * NOTICE_WAIT_SECONDS of its oldest unsent one go out as one message, at most 20; the rest follow in the next run.
  * Only decisions with a card count, and only those that wait since the channel's consent.
  */
 async decisions(at=new Date()){
  await this.store.transaction(async c=>{
   const owner=this.store.ownerId;await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`notify:${owner}`]);
   const prefs=(await c.query<Row>('SELECT * FROM notification_preferences WHERE owner_id=$1',[owner])).rows[0];
   const channels=this.factory(owner).filter(a=>prefs?.[`${a.channel}_since`]&&prefs[`${a.channel}_target`]===a.targetKey).map(a=>({channel:a.channel,since:time(prefs![`${a.channel}_since`])}));if(!channels.length)return;
   const waits=await this.waiting(c,new Date(Math.min(...channels.map(ch=>+ch.since)))),keys=waits.map(w=>w.key);
   const sent=new Set((await c.query<{k:string}>(`SELECT DISTINCT d.channel||' '||k AS k FROM notification_deliveries d CROSS JOIN LATERAL (SELECT d.event_key UNION ALL SELECT jsonb_path_query(d.payload,'$.decisions[*].key')#>>'{}') e(k)
     WHERE d.owner_id=$1 AND k=ANY($2)`,[owner,keys])).rows.map(r=>r.k));
   const read=new Map<string,Promise<Entry|null>>(),entry=(w:Wait)=>{if(!read.has(w.key))read.set(w.key,w.read().then(n=>n&&{key:w.key,at:w.at,title:or(clean(n.title,120),'A decision'),path:n.path,summary:noticeText(n)}));return read.get(w.key)!;};
   for(const {channel,since} of channels){
    const due=(await Promise.all(waits.filter((w,i)=>keys.indexOf(w.key)===i&&!sent.has(`${channel} ${w.key}`)&&+w.at>=+since).map(entry))).filter(e=>e!==null).sort((x,y)=>+x.at-+y.at).slice(0,20);
    if(!due.length||+at-+due[0]!.at<NOTICE_WAIT_SECONDS*1000)continue;
    await this.enqueue(c,`decisions:${createHash('sha256').update(due.map(e=>e.key).join(',')).digest('hex')}`,'decision_waiting',due[0]!.at,notice(due),channel);
   }
  });
 }
 async deliverOne(){
  const row=await this.store.transaction(async c=>{
   const candidate=(await c.query<Row>(`SELECT d.* FROM notification_deliveries d WHERE owner_id=$1 AND ((status='pending' AND next_attempt_at<=clock_timestamp()) OR (status='sending' AND lease_until<=clock_timestamp())) ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`,[this.store.ownerId])).rows[0];if(!candidate)return null;
   const prefs=(await c.query<Row>('SELECT * FROM notification_preferences WHERE owner_id=$1',[this.store.ownerId])).rows[0],adapter=this.factory(this.store.ownerId).find(a=>a.channel===candidate.channel);
   const deadline=candidate.first_attempt_at?+new Date(iso(candidate.first_attempt_at))+23*3600000:Infinity;
   const error=!prefs?.[`${candidate.channel}_since`]?'channel_disabled':!adapter?'channel_unconfigured':adapter.targetKey!==candidate.target_key||prefs?.[`${candidate.channel}_target`]!==adapter.targetKey?'destination_changed':Number(candidate.attempts)>=6?'attempt_limit':Date.now()>=deadline?'idempotency_window_elapsed':null;
   if(error){await c.query("UPDATE notification_deliveries SET status=$2,last_error=$3 WHERE id=$1",[candidate.id,error==='channel_disabled'?'cancelled':'failed',error]);return null;}
   // A message keeps one body for all its attempts. When decisions in it were answered or withdrawn, it is retired; the
   // ones still open go out as a new message, with its own delivery id and so its own idempotency key.
   const entries=((candidate.payload as NotificationPayload).decisions??[]) as Entry[];
   if(entries.length){
    const open=new Set((await this.waiting(c,new Date(0),entries.map(e=>e.key))).map(w=>w.key)),left=entries.filter(e=>open.has(e.key));
    if(left.length<entries.length){
     await c.query("UPDATE notification_deliveries SET status='cancelled',last_error='decision_closed' WHERE id=$1",[candidate.id]);
     if(left.length)await c.query("INSERT INTO notification_deliveries(owner_id,event_key,kind,channel,target_key,payload) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(owner_id,event_key,channel) DO NOTHING",
      [this.store.ownerId,`decisions:${createHash('sha256').update(left.map(e=>e.key).join(',')).digest('hex')}`,candidate.kind,candidate.channel,candidate.target_key,JSON.stringify(notice(left))]);
     return null;
    }
   }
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
