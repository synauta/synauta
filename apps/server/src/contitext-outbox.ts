// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import type {Pool, PoolClient} from 'pg';
import {EntityId, publicText} from '@synauta/contracts';
import type {ContitextIntegration} from './contitext.js';

export type Entry = {
  eventKey: string;
  actor: {kind: 'person' | 'agent'; name: string};
  target: {kind: 'plan' | 'item'; id: string} | {kind: 'message'; id: string; seq: number};
  text: string;
  dueAt?: Date;
} & ({kind: 'decision' | 'question' | 'checkpoint'} | {kind: 'handoff'; nextAction: string});

export {clean as cleanProjectText};
function clean(value: string) {
  return publicText(value, 4000)
    .replace(/\b(?:access[ _-]?token|(?:sign[ -]?in|verification|device|user|one[ -]?time)[ _-]?code|otp|code)\b["']?\s*[:=]\s*["']?[^\s,;"']+/gi,'[redacted]')
    .replace(/\b(?:otp|code)(?:\s+is)?\s+[\x60"']?(?:\d{4,10}|(?=[\w-]*\d)[a-z\d-]{6,12})\b/gi,'[redacted]')
    .replace(/\baccess[ _-]?token(?:\s+is)?\s+[\x60"']?(?=[\w.-]*[\d_.-])[\w.-]{8,}/gi,'[redacted]')
    .replace(/\bct_[\w-]+|\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/g,'[redacted]')
    .replace(/(^|[\s("'=\x60[<{:])(?:~?\/(?!\/)|[A-Za-z]:[\\/])[^\s\x60"'<>\]]+/g,'$1[local path]').trim();
}

/** Call with the transaction that owns the event. No network or credential access. */
export async function enqueueContitext(client: PoolClient, roomId: string, entry: Entry) {
  const actor = {kind:entry.actor.kind, name:clean(entry.actor.name).slice(0,200)};
  const payload = {text:clean(entry.text), target:{kind:entry.target.kind,id:EntityId.parse(entry.target.id), ...(entry.target.kind === 'message' ? {seq:entry.target.seq} : {})},
    ...(entry.kind === 'handoff' ? {next_action:clean(entry.nextAction)} : {})};
  const key = createHash('sha256').update(entry.eventKey).digest('hex');
  const result = await client.query(`INSERT INTO contitext_outbox(room_id,binding,connection,project,event_key,kind,actor,payload,due_at)
    SELECT id,contitext_binding,contitext_connection,contitext_project,$2,$3,$4,$5,coalesce($6,now())
    FROM rooms WHERE id=$1 AND record_milestones AND contitext_connection IS NOT NULL AND position('/' in contitext_project)>0
    ON CONFLICT (room_id,event_key) DO NOTHING RETURNING id`, [roomId,key,entry.kind,actor,payload,entry.dueAt]);
  if (result.rowCount && !entry.dueAt) {
    // Release explicitly marked agent entries with the next immediate milestone.
    await client.query(`UPDATE contitext_outbox o SET due_at=now() FROM rooms r
      WHERE r.id=$1 AND o.room_id=r.id AND o.binding=r.contitext_binding AND o.attempts=0
      AND o.due_at>now() AND o.kind IN ('decision','question') AND o.payload ? 'suggested'`,[roomId]);
  }
  return result.rows[0]?.id as string | undefined;
}

export type Delivery = {
  id:string; room_id:string; connection:string; project:string; attempts:number; kind:Entry['kind'];
  actor:Entry['actor']; payload:{text:string; target:Entry['target']; next_action?:string};
};

/** Claim in one short statement. Expiry makes interrupted sends eligible after restart.
 * Attempts fence stale responses. The permanent row ID is also the remote replay key. */
export async function deliverContitext(pool: Pool, integration: ContitextIntegration) {
  const row = (await pool.query<Delivery>(`WITH candidate AS (
    SELECT o.id FROM contitext_outbox o JOIN rooms r ON r.id=o.room_id
    WHERE o.written_at IS NULL AND o.due_at<=now() AND r.record_milestones
      AND r.contitext_binding=o.binding AND r.contitext_connection=o.connection AND r.contitext_project=o.project
    ORDER BY o.due_at,o.id LIMIT 1 FOR UPDATE OF o SKIP LOCKED)
    UPDATE contitext_outbox o SET due_at=now()+interval '30 seconds',attempts=attempts+1
    FROM candidate WHERE o.id=candidate.id RETURNING o.*`)).rows[0];
  if (!row) return;
  const result = await integration.write(row);
  await pool.query(`UPDATE contitext_outbox SET failure=$3,entry_id=$4,written_at=$5,
    due_at=now()+make_interval(secs=>least(3600,5*power(2,least(attempts,10))))
    WHERE id=$1 AND attempts=$2 AND written_at IS NULL`, [row.id,row.attempts,result.failure,result.receipt?.id,result.receipt?.created_at]);
}

// The agent-result handler supplies only the chosen text and the server's turn identity.
export async function enqueueSuggestion(c:PoolClient,roomId:string,turnId:string,
  entry:{kind:'decision'|'question'; text:string; agent:string; target:{kind:'item'|'plan';id:string}}) {
  // The first turn after an owner decision often restates it. Keep the owner's wording,
  // scoped to this item and project binding, even if the agent uses different words.
  if (entry.kind === 'decision' && (await c.query(`SELECT 1 FROM contitext_outbox o JOIN rooms r ON r.id=o.room_id
    WHERE r.id=$1 AND o.binding=r.contitext_binding AND o.kind='decision' AND NOT (o.payload ? 'suggested')
      AND o.payload->'target'=$2::jsonb AND o.created_at >= (
        SELECT max(finished_at) FROM work_turns WHERE work_item_id=$3 AND id<>$4)
    LIMIT 1`,[roomId,JSON.stringify(entry.target),entry.target.id,turnId])).rowCount) return;
  const dueAt = (await c.query<{due:Date}>(`SELECT (date_trunc('day',now() AT TIME ZONE 'UTC')
    + interval '1 day') AT TIME ZONE 'UTC' AS due`)).rows[0]!.due;
  const id = await enqueueContitext(c,roomId,{kind:entry.kind,text:entry.text,actor:{kind:'agent',name:entry.agent},
    eventKey:'suggestion:'+turnId,target:entry.target,dueAt});
  if (id) await c.query(`UPDATE contitext_outbox SET payload=payload || '{"suggested":true}'::jsonb WHERE id=$1`,[id]);
  return id;
}

type Activity = {title:string; accepted:{id:string;title:string;by:string}[]; waiting:boolean; actor:Entry['actor']};

/** The room lock serializes edits to today's unsent checkpoint. Midnight freezes
 * the previous day even if delivery is delayed. Only the rendered text leaves Synauta. */
export async function checkpoint(c:PoolClient, roomId:string, planId:string, change:
  {title:string; accepted?:{id:string; title:string}; actor:Entry['actor']} | null, at?:Date) {
  const clock = (await c.query<{day:string; due:Date; binding:string}>(`
    SELECT to_char(coalesce($2::timestamptz,now()) AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,
      (date_trunc('day',coalesce($2::timestamptz,now()) AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC' AS due,
      contitext_binding AS binding FROM rooms WHERE id=$1 AND record_milestones AND contitext_connection IS NOT NULL
      AND position('/' in contitext_project)>0 FOR UPDATE`,[roomId,at])).rows[0];
  if (!clock) return;
  const eventKey = `checkpoint:${clock.day}:${clock.binding}`;
  const key = createHash('sha256').update(eventKey).digest('hex');
  const row = (await c.query<{id:string; plans:Record<string,Activity>}>(`
    SELECT id,payload->'plans' AS plans FROM contitext_outbox
    WHERE room_id=$1 AND event_key=$2 AND attempts=0 FOR UPDATE`,[roomId,key])).rows[0];
  const plans = row?.plans ?? {};
  if (change) {
    const activity = plans[planId] ??= {title:clean(change.title), accepted:[], waiting:false, actor:change.actor};
    if (change.accepted || !activity.accepted.length) activity.actor = {kind:change.actor.kind,name:clean(change.actor.name)};
    if (change.accepted) {
      const {id,title} = change.accepted;
      if (!activity.accepted.some(a=>a.id===id)) activity.accepted.push({id,title:clean(title),by:activity.actor.name});
    } else activity.waiting = true;
  } else {
    if (!plans[planId]) return;
    delete plans[planId];
  }
  const first = Object.entries(plans)[0];
  if (!first) {
    // Cancel only this transaction's provisional, never attempted checkpoint.
    await c.query('DELETE FROM contitext_outbox WHERE id=$1 AND attempts=0',[row!.id]);
    return;
  }
  const target = {kind:'plan' as const,id:first[0]}, actor = first[1].actor;
  const text = clean([clock.day+' UTC',...Object.values(plans).map(p =>
    [p.title, p.accepted.length && 'Accepted: '+p.accepted.map(a=>a.title).join(', '), p.waiting && 'Requested owner input',
      [...new Set(p.accepted.map(a=>a.by))].join(', ') || p.actor.name].filter(Boolean).join(' · '))].join('\n'));
  const id = row?.id ?? await enqueueContitext(c,roomId,{eventKey,kind:'checkpoint',target,actor,text,dueAt:clock.due});
  if (id) await c.query('UPDATE contitext_outbox SET actor=$2,payload=$3 WHERE id=$1',[id,actor,{target,text,plans}]);
}
