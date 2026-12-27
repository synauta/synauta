// SPDX-License-Identifier: AGPL-3.0-only
import type {PoolClient} from 'pg';
import {assistant, ownerOnly} from './assistant.js';
import {checkpoint, enqueueContitext, type Entry} from './contitext-outbox.js';
import {DomainError} from './errors.js';
import type {RoomStore} from './store.js';

type Row = Record<string,unknown>;
type Brief = {done?:string; problems?:string; next?:string; source?:string};
export function decidedBy():Entry['actor'] {
  const by = assistant();
  return by ? {kind:'agent', name:'Assistant '+by.name} : {kind:'person',name:'Room owner'};
}
const automatic = {kind:'agent',name:'Synauta automation'} as const;

/** A plan or item with its code, as the project's readers and the room both name it. */
async function label(c:PoolClient, row:Row) {
  return `${row.code ??= (await c.query<{code:string}>('SELECT work_code($1,$2) AS code',[row.room_id,row.ref])).rows[0]!.code} ${row.title}`;
}
export async function recordDecision(c:PoolClient, row:Row, kind:'plan'|'item', key:string, action:string, reason:string) {
  if (!reason.trim()) return;
  await enqueueContitext(c,String(row.room_id),{kind:'decision',eventKey:`decision:${kind}:${row.id}:${key}`,
    actor:decidedBy(),target:{kind,id:String(row.id)},text:`${await label(c,row)} — ${action}\n${reason}`});
}

type Outcome = {title:string; state:string; summary:string|null; brief:Brief|null};
async function outcomes(c:PoolClient, target:Entry['target']) {
  // A selected plan item may not have started yet. Keep it in the unfinished list.
  const source = target.kind==='plan'
    ? "SELECT i.work_item_id AS id,work_code(p.room_id,i.ref)||' '||(i.spec->>'title') AS title,i.position FROM work_plan_items i JOIN work_plans p ON p.id=i.plan_id WHERE i.plan_id=$1 AND i.selected"
    : "SELECT id,work_code(room_id,ref)||' '||title AS title,0 AS position FROM work_items WHERE id=$1";
  return (await c.query<Outcome>(`
    WITH selected AS (${source})
    SELECT s.title,coalesce(w.state,'not started') AS state,t.summary,t.brief
    FROM selected s LEFT JOIN work_items w ON w.id=s.id
    LEFT JOIN LATERAL (
      SELECT (array_agg(result->>'summary' ORDER BY stage='review',created_at DESC))[1] AS summary,
        (array_agg(result->'briefing' ORDER BY created_at DESC)
          FILTER (WHERE result->>'briefing' IS NOT NULL))[1] AS brief
      FROM work_turns WHERE work_item_id=w.id AND state='done' AND round=w.round
        AND result->>'type' IN ('ready_for_review','verdict')
    ) t ON true ORDER BY s.position`,[target.id])).rows;
}

// Share the field across items so one long result cannot hide the rest of the plan.
function lines(items:string[],limit:number,fallback:string) {
  if (!items.length) return fallback.slice(0,limit);
  const width = Math.floor((limit+1)/items.length)-1;
  return items.map(line=>line.length<=width ? line : line.slice(0,Math.max(0,width-1))+'…').join('\n');
}

async function handoff(c:PoolClient,row:Row,kind:'plan'|'item',state:string,reason:string,actor:Entry['actor'],brief?:Brief) {
  const target = {kind,id:String(row.id)};
  const rows = await outcomes(c,target);
  const success = state==='accepted' || state==='completed';
  const done = rows.filter(r=>r.state==='accepted').map(r=>[r.title,r.summary,r.brief?.done].filter(Boolean).join(' — '));
  const open = rows.flatMap(r=>r.state!=='accepted' ? [r.title+' ('+r.state+')'] : r.brief?.problems ? [r.title+' — '+r.brief.problems] : []);
  const nextAction = success ? rows.findLast(r=>r.brief?.next)?.brief?.next || brief?.next || 'No further action reported.'
    : 'Review the unfinished work before restarting.';
  const text = [`${await label(c,row)} — ${state}`,reason && 'Reason: '+reason.slice(0,800),
    'Done: '+lines(done,2200,brief?.done || 'No completed work reported.'),
    'Open: '+lines(open,600,brief?.problems || 'None reported.')].filter(Boolean).join('\n');
  await enqueueContitext(c,String(row.room_id),{kind:'handoff',target,actor,text,nextAction,eventKey:`handoff:${kind}:${row.id}:${row.decision_id}`});
}

export async function planTransition(c:PoolClient,plan:Row,state:string,ownerWait:boolean,stopReason?:string,actor:Entry['actor']=automatic) {
  const room = String(plan.room_id), id = String(plan.id);
  if (['completed','stopped','failed'].includes(state)) {
    await checkpoint(c,room,id,null);
    const reason = state==='completed' ? '' : stopReason || (state==='failed' ? String(plan.pending || 'Plan failed permanently.')
      : 'Stopped by '+actor.name+(plan.pending ? '. At stop: '+plan.pending : '. No further reason supplied.'));
    await handoff(c,plan,'plan',state,reason,actor);
  } else if (ownerWait) await checkpoint(c,room,id,{title:await label(c,plan),actor:automatic});
}

// A finish can run long after the accepting request has left the server.
async function acceptanceActor(c:PoolClient,item:Row):Promise<Entry['actor']> {
  const event = (await c.query<{assistant:{name:string}|null;detail:{automatic:boolean}}>(`
    SELECT assistant,detail FROM work_events WHERE work_item_id=$1 AND type='finish_authorized'
    ORDER BY created_at DESC LIMIT 1`,[item.id])).rows[0];
  if (event?.assistant) return {kind:'agent',name:'Assistant '+event.assistant.name};
  if (event && !event.detail.automatic) return {kind:'person',name:'Room owner'};
  const reviewers = (await c.query<{handle:string}>(`
    SELECT DISTINCT p.handle FROM work_turns t JOIN room_participants p ON p.id=t.participant_id
    WHERE t.work_item_id=$1 AND t.round=$2 AND t.state='done' AND t.result->>'verdict'='approve'
    ORDER BY p.handle`,[item.id,item.round])).rows;
  return reviewers.length ? {kind:'agent',name:reviewers.map(r=>'@'+r.handle).join(', ')} : automatic;
}

export async function itemTransition(c:PoolClient,item:Row,state:string,note='',auto=false) {
  const end = ['accepted','stopped','failed'].includes(state);
  if (!end && !['waiting_for_you','ready_for_you'].includes(state)) return;
  const support = ['plan','lead'].includes(String(item.playbook));
  if (end && support) return;
  const room = String(item.room_id);
  const plan = (await c.query<{id:string|null;title:string;state:string}>(`
    SELECT p.id,work_code(p.room_id,p.ref)||' '||p.title AS title,p.state FROM rooms r LEFT JOIN work_plans p ON p.room_id=r.id
      AND (p.id=coalesce($2::uuid,(SELECT plan_id FROM work_plan_items WHERE work_item_id=$3)) OR p.planning_item_id=$3)
    WHERE r.id=$1 AND r.record_milestones AND r.contitext_connection IS NOT NULL
      AND position('/' in r.contitext_project)>0`,[room,item.plan_id ?? (item.references as {lead?:{planId:string}}|undefined)?.lead?.planId ?? null,item.id])).rows[0];
  if (!plan) return;
  const actor = auto ? await acceptanceActor(c,item) : state==='failed' ? automatic : decidedBy();
  if (plan.id) {
    if (!['stopped','completed'].includes(plan.state) && (!end || state==='accepted')) {
      await checkpoint(c,room,plan.id,{title:plan.title,actor:end ? actor : automatic,...end && {accepted:{id:String(item.id),title:await label(c,item)}}});
    }
  } else if (end && !item.plan_id) {
    const pending = item.pending as {kind:string;detail:string}|null;
    const failure = pending && ['turn_failed','blocked','permission','limit','checks_blocking'].includes(pending.kind) ? pending.detail : '';
    const reason = state==='accepted' ? '' : note.trim() || failure ||
      (state==='failed' ? 'Work failed permanently.' : 'Stopped by '+actor.name);
    const brief = item.briefing as Brief|null;
    await handoff(c,item,'item',state,reason,actor,brief?.source==='agent' && state==='accepted' ? brief : undefined);
  }
}

export async function saveMessage(store:RoomStore,roomId:string,messageId:string,kind:'decision'|'question',project:string) {
  ownerOnly('save a message to the project');
  return store.transaction(async c=>{
    const room = await store.room(c,roomId,true);
    const message = (await c.query('SELECT author,assistant,seq,body FROM messages WHERE room_id=$1 AND id=$2',[roomId,messageId])).rows[0];
    if (!message) throw new DomainError('message_not_found',404);
    if (!room.record_milestones || !room.contitext_connection || !String(room.contitext_project).includes('/')) throw new DomainError('recording_disabled',409);
    // The person agreed to this project. Another tab may have changed the room's project since.
    if (room.contitext_project !== project) throw new DomainError('contitext_project_changed',409);
    const author = message.assistant ? 'Assistant '+message.assistant.name : message.author;
    const id = await enqueueContitext(c,roomId,{kind,eventKey:'message:'+messageId,actor:decidedBy(),
      target:{kind:'message',id:messageId,seq:message.seq},text:`${author}: ${message.body}`});
    return {queued:Boolean(id)};
  });
}
