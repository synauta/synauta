// SPDX-License-Identifier: AGPL-3.0-only
import type { PoolClient } from 'pg';
import type { z } from '@hono/zod-openapi';
import { AdvisorView, failureReason, publicText, type AdvisorInput, type AdvisorReply } from '@synauta/contracts';
import { advisorContext, cardFor, type Card, type Event, type Target } from './advisor-context.js';
import { requireRegisteredSoftware } from './runner-policy.js';
import { admissionLock } from './admission.js';
import { DomainError } from './errors.js';
import type { RoomStore } from './store.js';

type Agent = {id:string; template_id:string; runner_id:string; reason:string | null};
type Thread = {
  decision_id:string; question:string; override_id:string | null; events:Event[]; closed:boolean;
  job_id:string | null; participant_id:string; runner_id:string; deadline:Date;
};
const event = (type: Event['type'], participantId:string | null, text:string): Event =>
  ({type,participantId,text,at:new Date().toISOString()});

const conflict = 'An agent cannot advise on its own proposal';

async function agents(c:PoolClient, room:string, card:Card | null) {
  const rows = (await c.query<Agent>(`SELECT p.id,p.template_id,r.id AS runner_id,
    CASE WHEN NOT p.enabled OR NOT t.enabled THEN 'Agent disabled'
      WHEN r.id IS NULL OR r.status <> 'active' OR r.last_heartbeat IS NULL OR r.last_heartbeat <= now()-interval '45 seconds'
        OR NOT r.instances @> jsonb_build_array(jsonb_build_object('id',t.id)) THEN 'Agent offline'
      WHEN NOT r.features ? 'advisor' THEN 'Update the connector for read-only advice'
      WHEN NOT r.accepting_work THEN 'Connector paused' END AS reason
    FROM room_participants p JOIN participant_templates t ON t.id=p.template_id
    LEFT JOIN runners r ON 'runner:'||r.id::text=t.execution_target AND r.owner_id=t.owner_id
    WHERE p.room_id=$1 AND t.kind='agent' ORDER BY p.position,p.id`,[room])).rows;
  // A second handle for the same registered agent is still the same author.
  const authors = new Set(rows.filter(a=>card?.excluded.has(a.id)).map(a=>a.template_id));
  for (const a of rows) if (authors.has(a.template_id)) a.reason = conflict;
  return rows;
}

function eligible(list:Agent[], id:string) {
  const a = list.find(a=>a.id===id);
  if (!a || a.reason) throw new DomainError('advisor_unavailable',409,{problem:a?.reason ?? 'Choose an agent in this room'});
  return a;
}

async function finish(c:PoolClient, thread:Thread, type:'failure'|'advisor', text:string) {
  const entry = event(type,thread.participant_id,text);
  await c.query('UPDATE advisor_threads SET job_id=NULL,events=events || $2::jsonb WHERE job_id=$1',[thread.job_id,JSON.stringify([entry])]);
  thread.job_id = null;
  thread.events.push(entry);
}

export class AdvisorStore {
  constructor(readonly store: RoomStore) {}

  // RoomStore.room(..., true) schedules ordinary work reconciliation on commit.
  // Advice serializes with decisions without starting or advancing any work.
  private async lock(c:PoolClient, id:string, kind?:Target['kind']) {
    // A step may be answered while its agent holds the step lock and appends a room
    // message. Independent requests serialize on their own row in cardFor instead.
    const lock = !kind || kind==='item' || kind==='plan' ? ' FOR UPDATE' : '';
    const room = (await c.query<{advisor_id:string|null}>('SELECT advisor_id FROM rooms WHERE id=$1 AND owner_id=$2'+lock,[id,this.store.ownerId])).rows[0];
    if (!room) throw new DomainError('room_not_found',404);
    return room;
  }

  request(roomId:string, input:AdvisorInput) {
    return this.store.transaction(async c=>{
      const target = 'target' in input ? input.target : undefined;
      const room = await this.lock(c,roomId,target?.kind);
      let roomDefault = room.advisor_id;
      const card = target ? await cardFor(this.store,c,roomId,target) : null;
      const list = await agents(c,roomId,card);
      if (input.op === 'room') {
        if (input.participantId) eligible(list,input.participantId);
        roomDefault = input.participantId;
        await c.query('UPDATE rooms SET advisor_id=$2 WHERE id=$1',[roomId,roomDefault]);
      }
      // Completed steps leave the pending list. Keep their discussions reachable from room Work.
      const history = async () => input.op === 'history' ? (await c.query<Thread>(`SELECT * FROM advisor_threads
        WHERE room_id=$1 AND closed ORDER BY created_at DESC,decision_id LIMIT 10 OFFSET $2`,[roomId,input.offset])).rows : target ? (await c.query<Thread>(`SELECT * FROM advisor_threads
        WHERE room_id=$1 AND kind=$2 AND target_id=$3 ORDER BY created_at DESC FOR UPDATE`,[roomId,target.kind,target.id])).rows : [];
      let threads = await history();
      const current = threads.find(t=>t.decision_id===card?.decisionId);
      if (current?.job_id) {
        const agent = list.find(a=>a.id===current.participant_id);
        const failure = !agent || agent.runner_id!==current.runner_id ? 'Advisor disconnected' : agent.reason;
        if (failure || current.deadline.getTime()<=Date.now()) await finish(c,current,'failure',failure ?? 'Advisor timed out');
      }
      const planner = card?.planner;
      const reviewer = card?.reviewers.find(id=>list.some(a=>a.id===id && !a.reason));
      const independent = planner && list.find(a=>a.id===planner)?.reason !== conflict ? planner : reviewer;
      const automatic = roomDefault ?? independent ?? (!planner ? list.find(a=>!a.reason)?.id : null);
      if (input.op === 'select' || input.op === 'ask') {
        if (!card || input.decisionId!==card.decisionId || current?.closed) throw new DomainError('advisor_decision_changed',409);
        if (current?.job_id) throw new DomainError('advisor_busy',409);
        const agent = input.participantId ? eligible(list,input.participantId) : null;
        await c.query(`INSERT INTO advisor_threads(decision_id,room_id,kind,target_id,question)
          VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[card.decisionId,roomId,input.target.kind,input.target.id,card.question]);
        if (input.op==='select') {
          await c.query('UPDATE advisor_threads SET override_id=$2,events=events || $3::jsonb WHERE decision_id=$1',
            [card.decisionId,input.participantId,JSON.stringify([event('selection',input.participantId,input.participantId?'Card override':roomDefault?'Use room default':'Automatic')])]);
        } else {
          if (!agent || agent.id!==(current?.override_id ?? automatic)) throw new DomainError('advisor_selection_changed',409);
          await c.query(`UPDATE advisor_threads SET participant_id=$2,runner_id=$3,events=events || $4::jsonb,
            job_id=gen_random_uuid(),claimed=false,deadline=now()+interval '5 minutes' WHERE decision_id=$1`,
            [card.decisionId,agent.id,agent.runner_id,JSON.stringify([event('owner',agent.id,input.question)])]);
        }
        threads = await history();
      }
      const choice = threads.find(t=>t.decision_id===card?.decisionId)?.override_id ?? automatic;
      const selected = list.find(a=>a.id===choice);
      return AdvisorView.parse({roomDefault,decisionId:card?.decisionId ?? null,
        selected:card && selected && !selected.reason ? selected.id : null,
        reason:card ? selected ? selected.reason : 'Choose an advisor' : null,
        candidates:list.map(a=>({participantId:a.id,reason:a.reason})),
        conversations:threads.map(t=>({decisionId:t.decision_id,question:t.question,override:t.override_id,
          events:t.events,pending:Boolean(t.job_id),closed:t.closed}))});
    });
  }

  // Lock in the same order as owner decisions. Recheck both the source and the claim
  // after taking the room lock. A job never gets a runs row or a fencing token.
  async claim(runner:string) {
    const next = (await this.store.pool.query<{room_id:string;job_id:string;kind:Target['kind'];target_id:string}>(`SELECT t.room_id,t.job_id,t.kind,t.target_id
      FROM advisor_threads t JOIN rooms r ON r.id=t.room_id WHERE r.owner_id=$1 AND t.runner_id=$2
      AND job_id IS NOT NULL AND NOT claimed ORDER BY deadline LIMIT 1`,[this.store.ownerId,runner])).rows[0];
    if (!next) return null;
    return this.store.transaction(async c=>{
      await admissionLock(c,this.store.ownerId);
      await this.lock(c,next.room_id,next.kind);
      const card = await cardFor(this.store,c,next.room_id,{kind:next.kind,id:next.target_id});
      const t = (await c.query<Thread>('SELECT * FROM advisor_threads WHERE job_id=$1 AND runner_id=$2 AND NOT claimed AND NOT closed FOR UPDATE',[next.job_id,runner])).rows[0];
      if (!t) return null;
      const a = (await agents(c,next.room_id,card)).find(a=>a.id===t.participant_id);
      if (!card || card.decisionId!==t.decision_id || !a || a.runner_id!==runner || a.reason || t.deadline.getTime()<=Date.now()) {
        await finish(c,t,'failure',a?.reason ?? (t.deadline.getTime()<=Date.now()?'Advisor timed out':'Decision or advisor changed'));
        return null;
      }
      const connection = (await c.query('SELECT * FROM runners WHERE id=$1 AND owner_id=$2',[runner,this.store.ownerId])).rows[0];
      requireRegisteredSoftware(connection.software);
      if (await this.store.admission.capacityBlock(c,connection,a.template_id)) return null;
      await c.query("UPDATE advisor_threads SET claimed=true,deadline=now()+interval '5 minutes' WHERE job_id=$1",[t.job_id]);
      return {id:next.job_id,instanceId:a.template_id,context:advisorContext(card,t.events)};
    });
  }

  reply(runner:string, reply:z.infer<typeof AdvisorReply>) {
    return this.store.transaction(async c=>{
      const t = (await c.query<Thread>(`SELECT t.* FROM advisor_threads t JOIN rooms r ON r.id=t.room_id
        WHERE r.owner_id=$1 AND t.runner_id=$2 AND t.job_id=$3 AND claimed AND NOT closed AND deadline>now() FOR UPDATE OF t`,
        [this.store.ownerId,runner,reply.id])).rows[0];
      if (!t) return false;
      if ('failure' in reply) await finish(c,t,'failure',reply.failure==='timeout' ? 'Advisor timed out' : failureReason(reply.failure));
      else await finish(c,t,'advisor',publicText(reply.text,12000));
      return true;
    });
  }
}
