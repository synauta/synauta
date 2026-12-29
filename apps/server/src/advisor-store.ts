// SPDX-License-Identifier: AGPL-3.0-only
import type { PoolClient } from 'pg';
import type { z } from '@hono/zod-openapi';
import { AdvisorView, failureReason, publicText, type AdvisorInput, type AdvisorReply } from '@synauta/contracts';
import { advisorContext, cardFor, type Card, type Event, type Target } from './advisor-context.js';
import { requireRegisteredSoftware } from './runner-policy.js';
import { admissionLock, effectiveCapacity } from './admission.js';
import { DomainError } from './errors.js';
import type { RoomStore } from './store.js';

type Mode = 'advice' | 'explain';
type Runner = {id:string; features:string[]; capacity_policy:unknown; capacity_advertisement:unknown};
type Agent = {id:string; template_id:string; runner_id:string; reason:string | null; own:string | null; parallel:boolean;
  runner:Runner | null; busy:string | null};
type Thread = {
  decision_id:string; question:string; override_id:string | null; events:Event[]; closed:boolean;
  job_id:string | null; participant_id:string; runner_id:string; deadline:Date; claimed:boolean; mode:Mode; parallel:boolean;
};
const event = (type: Event['type'], participantId:string | null, text:string, mode?:Mode): Event =>
  ({type,participantId,text,at:new Date().toISOString(),...mode?{mode}:{}});

const conflict = 'An agent cannot advise on its own proposal';
/** Both timeouts of change 9: a question that waited for a busy agent, and one that it started but did not finish. */
export const NEVER_STARTED = 'Timed out: the agent never started, because it stayed busy for 5 minutes. Ask again or ask another agent.';
export const NOT_FINISHED = 'Timed out: the agent started but did not finish within 5 minutes. Ask again or ask another agent.';
const BUSY = {
  advising: 'Busy with another question',
  working: 'Busy with work; the question waits until it is free',
  connector: 'Its connector is at its limit; the question waits',
};

/**
 * Advice runs in its own read-only session beside work only where setup confirmed it for the agent's program
 * (`parallelAdvice`, B7 Order 1). Then it takes no work place: work admission never counts it, and it starts only
 * while the connector has fewer sessions than its limit, at most one per agent. Elsewhere it waits for the agent's
 * work place as before, and counts as work while it runs.
 */
async function adviceBlock(c:PoolClient, runner:Runner, template:string, parallel:boolean) {
  const counts = (await c.query<{connector:number; advising:number}>(`SELECT
      (SELECT count(*) FROM execution_allocations WHERE runner_id=$1 AND released_at IS NULL)::int
      + (SELECT count(*) FROM runs q WHERE q.runner_id=$1 AND q.status='running' AND NOT EXISTS (SELECT 1 FROM execution_allocations a WHERE a.run_id=q.id))::int
      + (SELECT count(*) FROM advisor_threads t WHERE t.runner_id=$1 AND t.job_id IS NOT NULL AND t.claimed AND t.deadline>now())::int AS connector,
      (SELECT count(*) FROM advisor_threads t JOIN room_participants p ON p.id=t.participant_id
        WHERE t.runner_id=$1 AND p.template_id=$2 AND t.job_id IS NOT NULL AND t.claimed AND t.deadline>now())::int AS advising`,
  [runner.id,template])).rows[0]!;
  if (counts.advising > 0) return BUSY.advising;
  if (!parallel) return null;
  return counts.connector >= effectiveCapacity(runner,template).connector ? BUSY.connector : null;
}

async function agents(store:RoomStore, c:PoolClient, room:string, card:Card | null) {
  const rows = (await c.query<Agent>(`SELECT p.id,p.template_id,r.id AS runner_id,
    CASE WHEN NOT p.enabled OR NOT t.enabled THEN 'Agent disabled'
      WHEN r.id IS NULL OR r.status <> 'active' OR r.last_heartbeat IS NULL OR r.last_heartbeat <= now()-interval '45 seconds'
        OR NOT r.instances @> jsonb_build_array(jsonb_build_object('id',t.id)) THEN 'Agent offline'
      WHEN NOT r.features ? 'advisor' THEN 'Update the connector for read-only advice'
      WHEN NOT r.accepting_work THEN 'Connector paused' END AS reason,
    coalesce(r.features ? 'program-checks' AND r.instances @> jsonb_build_array(jsonb_build_object('id',t.id,
      'capabilities',jsonb_build_object('parallelAdvice',true))),false) AS parallel,
    CASE WHEN r.id IS NOT NULL THEN jsonb_build_object('id',r.id,'features',r.features,'capacity_policy',r.capacity_policy,
      'capacity_advertisement',r.capacity_advertisement) END AS runner
    FROM room_participants p JOIN participant_templates t ON t.id=p.template_id
    LEFT JOIN runners r ON 'runner:'||r.id::text=t.execution_target AND r.owner_id=t.owner_id
    WHERE p.room_id=$1 AND t.kind='agent' ORDER BY p.position,p.id`,[room])).rows;
  // A second handle for the same registered agent is still the same author.
  const authors = new Set(rows.filter(a=>card?.excluded.has(a.id)).map(a=>a.template_id));
  for (const a of rows) {
    a.own = a.reason;
    if (authors.has(a.template_id)) a.reason = conflict;
    a.busy = null;
    if (!a.own && a.runner) {
      a.busy = await adviceBlock(c,a.runner,a.template_id,a.parallel);
      if (!a.busy && !a.parallel && await store.admission.capacityBlock(c,a.runner,a.template_id)) a.busy = BUSY.working;
    }
  }
  return rows;
}

function eligible(list:Agent[], id:string, mode:Mode, card:Card) {
  const a = list.find(a=>a.id===id);
  if (mode === 'explain') {
    if (!a || a.id !== card.source) throw new DomainError('advisor_unavailable',409,{problem:'Ask this agent goes only to the agent whose work this is'});
    if (a.own) throw new DomainError('advisor_unavailable',409,{problem:a.own});
    return a;
  }
  if (!a || a.reason) throw new DomainError('advisor_unavailable',409,{problem:a?.reason ?? 'Choose an agent in this room'});
  return a;
}

async function finish(c:PoolClient, thread:Thread, type:'failure'|'advisor'|'explanation'|'withdrawn', text:string) {
  const entry = event(type,thread.participant_id,text);
  await c.query('UPDATE advisor_threads SET job_id=NULL,events=events || $2::jsonb WHERE job_id=$1',[thread.job_id,JSON.stringify([entry])]);
  thread.job_id = null;
  thread.events.push(entry);
}
const timedOut = (t:Thread) => t.claimed ? NOT_FINISHED : NEVER_STARTED;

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
      const list = await agents(this.store,c,roomId,card);
      if (input.op === 'room') {
        if (input.participantId) {
          const a = list.find(a=>a.id===input.participantId);
          if (!a || a.reason) throw new DomainError('advisor_unavailable',409,{problem:a?.reason ?? 'Choose an agent in this room'});
        }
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
        const failure = !agent || agent.runner_id!==current.runner_id ? 'Advisor disconnected' : current.mode==='explain' ? agent.own : agent.reason;
        if (failure || current.deadline.getTime()<=Date.now()) await finish(c,current,'failure',failure ?? timedOut(current));
      }
      const planner = card?.planner;
      const usable = (id:string | null | undefined) => list.find(a=>a.id===id && !a.reason);
      // Automatic prefers the planner, then a reviewer, then (without a planner) any agent; and among them one that is free.
      const pool = [
        ...planner && list.find(a=>a.id===planner)?.reason !== conflict ? [planner] : [],
        ...card?.reviewers ?? [],
        ...!planner ? list.map(a=>a.id) : [],
      ].map(usable).filter((a):a is Agent=>Boolean(a));
      const automatic = roomDefault ?? (pool.find(a=>!a.busy) ?? pool[0])?.id ?? null;
      if (input.op === 'select' || input.op === 'ask' || input.op === 'withdraw' || input.op === 'resend') {
        if (!card || input.decisionId!==card.decisionId || current?.closed) throw new DomainError('advisor_decision_changed',409);
        const queue = async (agent:Agent, mode:Mode, entries:Event[]) => {
          await c.query(`UPDATE advisor_threads SET participant_id=$2,runner_id=$3,events=events || $4::jsonb,mode=$5,parallel=false,
            job_id=gen_random_uuid(),claimed=false,deadline=now()+interval '5 minutes' WHERE decision_id=$1`,
            [card.decisionId,agent.id,agent.runner_id,JSON.stringify(entries),mode]);
        };
        if (input.op === 'withdraw') {
          if (!current?.job_id) throw new DomainError('advisor_not_waiting',409);
          await finish(c,current,'withdrawn','Question withdrawn');
        } else if (input.op === 'resend') {
          // Moving a waiting question, or Ask again after a failure: the owner's last question is sent unchanged.
          const last = current?.events.findLast(e=>e.type==='owner');
          if (!current || !last) throw new DomainError('advisor_no_question',409);
          const agent = eligible(list,input.participantId,input.mode,card);
          if (current.job_id) await finish(c,current,'withdrawn','Moved to another agent');
          if (input.mode === 'advice') await c.query('UPDATE advisor_threads SET override_id=$2 WHERE decision_id=$1',[card.decisionId,agent.id]);
          await queue(agent,input.mode,[event('owner',agent.id,last.text,input.mode)]);
        } else {
          if (current?.job_id) throw new DomainError('advisor_busy',409);
          const mode = input.op === 'ask' ? input.mode ?? 'advice' : 'advice';
          const agent = input.participantId ? eligible(list,input.participantId,mode,card) : null;
          await c.query(`INSERT INTO advisor_threads(decision_id,room_id,kind,target_id,question)
            VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[card.decisionId,roomId,input.target.kind,input.target.id,card.question]);
          if (input.op==='select') {
            await c.query('UPDATE advisor_threads SET override_id=$2,events=events || $3::jsonb WHERE decision_id=$1',
              [card.decisionId,input.participantId,JSON.stringify([event('selection',input.participantId,input.participantId?'Card override':roomDefault?'Use room default':'Automatic')])]);
          } else {
            if (!agent || (mode==='advice' && agent.id!==(current?.override_id ?? automatic))) throw new DomainError('advisor_selection_changed',409);
            await queue(agent,mode,[event('owner',agent.id,input.question,mode)]);
          }
        }
        threads = await history();
      }
      const choice = threads.find(t=>t.decision_id===card?.decisionId)?.override_id ?? automatic;
      const selected = list.find(a=>a.id===choice);
      const source = card?.source ? list.find(a=>a.id===card.source) : undefined;
      const free = selected?.busy ? list.find(a=>!a.reason && !a.busy && a.id!==selected.id)?.id ?? null : null;
      return AdvisorView.parse({roomDefault,decisionId:card?.decisionId ?? null,
        selected:card && selected && !selected.reason ? selected.id : null,
        reason:card ? selected ? selected.reason : 'Choose an advisor' : null,
        candidates:list.map(a=>({participantId:a.id,reason:a.reason,busy:a.reason?null:a.busy,parallel:a.parallel})),
        source:source?.id ?? null, sourceReason:card ? source ? source.own : 'No agent asked here' : null, free,
        conversations:threads.map(t=>({decisionId:t.decision_id,question:t.question,override:t.override_id,
          events:t.events,pending:Boolean(t.job_id),closed:t.closed,
          ...t.job_id ? {participantId:t.participant_id,mode:t.mode,started:t.claimed} : {}}))});
    });
  }

  // Lock in the same order as owner decisions. Recheck both the source and the claim
  // after taking the room lock. A job never gets a runs row or a fencing token.
  // A waiting question for a busy agent never holds up a question for another agent of the same connector.
  async claim(runner:string) {
    const waiting = (await this.store.pool.query<{room_id:string;job_id:string;kind:Target['kind'];target_id:string}>(`SELECT t.room_id,t.job_id,t.kind,t.target_id
      FROM advisor_threads t JOIN rooms r ON r.id=t.room_id WHERE r.owner_id=$1 AND t.runner_id=$2
      AND job_id IS NOT NULL AND NOT claimed ORDER BY deadline LIMIT 20`,[this.store.ownerId,runner])).rows;
    for (const next of waiting) {
      const job = await this.claimOne(runner,next);
      if (job) return job;
    }
    return null;
  }

  private claimOne(runner:string, next:{room_id:string;job_id:string;kind:Target['kind'];target_id:string}) {
    return this.store.transaction(async c=>{
      await admissionLock(c,this.store.ownerId);
      await this.lock(c,next.room_id,next.kind);
      const card = await cardFor(this.store,c,next.room_id,{kind:next.kind,id:next.target_id});
      const t = (await c.query<Thread>('SELECT * FROM advisor_threads WHERE job_id=$1 AND runner_id=$2 AND NOT claimed AND NOT closed FOR UPDATE',[next.job_id,runner])).rows[0];
      if (!t) return null;
      const a = (await agents(this.store,c,next.room_id,card)).find(a=>a.id===t.participant_id);
      const problem = t.mode==='explain' ? (a && card?.source!==a.id ? 'Decision or advisor changed' : a?.own) : a?.reason;
      if (!card || card.decisionId!==t.decision_id || !a || a.runner_id!==runner || problem || t.deadline.getTime()<=Date.now()) {
        await finish(c,t,'failure',problem ?? (t.deadline.getTime()<=Date.now()?NEVER_STARTED:'Decision or advisor changed'));
        return null;
      }
      const connection = (await c.query('SELECT * FROM runners WHERE id=$1 AND owner_id=$2',[runner,this.store.ownerId])).rows[0];
      requireRegisteredSoftware(connection.software);
      if (await adviceBlock(c,connection,a.template_id,a.parallel)) return null;
      if (!a.parallel && await this.store.admission.capacityBlock(c,connection,a.template_id)) return null;
      await c.query("UPDATE advisor_threads SET claimed=true,parallel=$2,deadline=now()+interval '5 minutes' WHERE job_id=$1",[t.job_id,a.parallel]);
      return {id:next.job_id,instanceId:a.template_id,context:advisorContext(card,t.events,t.mode)};
    });
  }

  reply(runner:string, reply:z.infer<typeof AdvisorReply>) {
    return this.store.transaction(async c=>{
      const t = (await c.query<Thread>(`SELECT t.* FROM advisor_threads t JOIN rooms r ON r.id=t.room_id
        WHERE r.owner_id=$1 AND t.runner_id=$2 AND t.job_id=$3 AND claimed AND NOT closed AND deadline>now() FOR UPDATE OF t`,
        [this.store.ownerId,runner,reply.id])).rows[0];
      if (!t) return false;
      if ('failure' in reply) await finish(c,t,'failure',reply.failure==='timeout' ? NOT_FINISHED : failureReason(reply.failure));
      else await finish(c,t,t.mode==='explain'?'explanation':'advisor',publicText(reply.text,12000));
      return true;
    });
  }
}
