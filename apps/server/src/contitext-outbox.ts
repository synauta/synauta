// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import type {Pool, PoolClient} from 'pg';
import {EntityId, publicText} from '@synauta/contracts';
import type {ContitextIntegration} from './contitext.js';

type Entry = {
  eventKey: string;
  actor: {kind: 'person' | 'agent'; name: string};
  target: {kind: 'plan' | 'item'; id: string};
  text: string;
  dueAt?: Date;
} & ({kind: 'decision' | 'question' | 'checkpoint'} | {kind: 'handoff'; nextAction: string});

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
  const payload = {text:clean(entry.text), target:{kind:entry.target.kind,id:EntityId.parse(entry.target.id)},
    ...(entry.kind === 'handoff' ? {next_action:clean(entry.nextAction)} : {})};
  const key = createHash('sha256').update(entry.eventKey).digest('hex');
  const result = await client.query(`INSERT INTO contitext_outbox(room_id,binding,connection,project,event_key,kind,actor,payload,due_at)
    SELECT id,contitext_binding,contitext_connection,contitext_project,$2,$3,$4,$5,coalesce($6,now())
    FROM rooms WHERE id=$1 AND record_milestones AND contitext_connection IS NOT NULL AND position('/' in contitext_project)>0
    ON CONFLICT (room_id,event_key) DO NOTHING RETURNING id`, [roomId,key,entry.kind,actor,payload,entry.dueAt]);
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
