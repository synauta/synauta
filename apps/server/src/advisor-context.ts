// SPDX-License-Identifier: AGPL-3.0-only
import type { PoolClient } from 'pg';
import type { z } from '@hono/zod-openapi';
import { CODE_RULE, publicText, type AdvisorTarget, type AdvisorEvent } from '@synauta/contracts';
import type { RoomStore } from './store.js';
import { DomainError } from './errors.js';
import { closeAdvice } from './advisor-history.js';
import { markedRow, repeatsNotice, textBy, workTextNotice } from './assistant.js';

export type Target = z.infer<typeof AdvisorTarget>;
export type Event = z.infer<typeof AdvisorEvent>;
type Row = Record<string, unknown>;
export type Card = {
  decisionId: string; question: string; planner: string | null; reviewers: string[];
  excluded: Set<string>; context: object;
};

// Use the same decision builder as the work pages. Never serialize an entire item, plan,
// event detail, approval payload, sign-in request or room into an advisory prompt.
export async function cardFor(store: RoomStore, c: PoolClient, room: string, target: Target): Promise<Card | null> {
  const {kind, id} = target;
  const excluded = new Set<string>();
  const exclude = (participant: unknown) => { if (participant) excluded.add(String(participant)); };
  let decisionId = id, question = '', decision: object | null = null;
  let itemId: string | null = kind === 'item' ? id : null;
  let planId: string | null = kind === 'plan' ? id : null;
  if (kind !== 'item' && kind !== 'plan') {
    const table = {step:'step_approvals', action:'approval_requests', council:'governance_decisions'}[kind];
    const row = (await c.query<Row>(`SELECT * FROM ${table} WHERE id=$1 AND room_id=$2 AND owner_id=$3 FOR UPDATE`, [id,room,store.ownerId])).rows[0];
    if (!row) throw new DomainError('advisor_card_not_found',404);
    if (row.status !== 'pending' || (row.expires_at instanceof Date && row.expires_at.getTime() <= Date.now())) {
      await closeAdvice(c, id, String(row.option_id ?? (row.status === 'pending' ? 'expired' : row.status)), String(row.reason ?? ''), false);
      return null;
    }
    const source = (await c.query<{participant_id:string; work_item_id:string | null}>(`SELECT r.participant_id,w.work_item_id FROM runs r
      LEFT JOIN task_attempts a ON a.chain_id=r.chain_id LEFT JOIN work_turns w ON w.task_id=a.task_id WHERE r.id=$1 AND r.room_id=$2`, [row.source_run_id ?? row.run_id,room])).rows[0];
    exclude(row.participant_id ?? source?.participant_id);
    itemId = source?.work_item_id ?? null;
    const proposal = kind === 'action' ? (row.request as {decision:Row}).decision : row;
    question = String(proposal.statement ?? row.title);
    decision = {question, rationale: proposal.rationale, options: row.options, expiresAt: row.expires_at};
  }
  let planner: string | null = null, reviewers: string[] = [];
  let itemContext: object | null = null, planContext: object | null = null;
  if (itemId) {
    const row = await store.work.item(c,itemId,false);
    if (row.room_id !== room) throw new DomainError('advisor_card_not_found',404);
    const item = await store.work.view(c,row);
    if (kind === 'item') {
      // The item that points to an action approval has no separate vote.
      if (item.pending?.kind === 'approval_pending') return null;
      if (!item.decision || !['waiting_for_you','ready_for_you'].includes(item.state)) return null;
      decisionId = String(row.decision_id);
      question = item.decision.question;
      decision = {...item.decision, pending: item.pending?.kind === 'sign_in' ? {kind:'sign_in'} : item.pending};
    }
    planId = item.planId ?? (await c.query<{id:string}>(`SELECT id FROM work_plans WHERE room_id=$1 AND "references"->'leadItemIds' ? $2`, [room,itemId])).rows[0]?.id ?? null;
    reviewers = item.reviewerIds;
    exclude(item.makerId);
    const turns = (await c.query<Row>(`SELECT participant_id,stage,round,state,created_at,
      result->>'type' AS type,result->>'summary' AS summary,result->>'question' AS question,
      result->'outputs' AS outputs,result->>'checks' AS checks,result->>'plan' AS plan,result->>'verdict' AS verdict,result->'findings' AS findings,
      result->>'reason' AS reason,result->>'needed' AS needed,result->'items' AS items
      FROM work_turns WHERE work_item_id=$1 ORDER BY created_at,id`, [itemId])).rows;
    // Reassignment must not make the original maker eligible on their own work.
    const maker = turns.findLast(t=>t.type==='ready_for_review');
    if (maker) exclude(maker.participant_id);
    const last = turns.at(-1);
    if (last && ['question','blocked','proposal','split','plan','sign_in','lead'].includes(String(last.type))) exclude(last.participant_id);
    const history = (await c.query(`SELECT type,created_at,detail->>'state' AS state,
      CASE WHEN type='note' THEN detail->>'note' END AS note,assistant FROM work_events WHERE work_item_id=$1 ORDER BY created_at,id`,[itemId])).rows
      .map(({assistant,...e}: Row)=>({...e,note:e.note?markedRow({assistant},String(e.note)):null}));
    const by = (row.references as {by?: string} | null)?.by;
    itemContext = {...by?{notice:workTextNotice(by)}:{},code:item.questionCode ?? item.code,title:item.title,brief:item.brief,acceptance:item.acceptance,briefing:item.briefing,
      turns,history,outputs:item.outputs};
  }
  if (planId) {
    const row = (await c.query<Row>('SELECT * FROM work_plans WHERE room_id=$1 AND id=$2 AND owner_id=$3',[room,planId,store.ownerId])).rows[0];
    if (!row) throw new DomainError('advisor_card_not_found',404);
    const plan = await store.work.plans.view(c,row);
    planner = plan.plannerId;
    if (kind === 'plan') {
      // Proposal, split and item waits use the underlying item's target.
      if (!plan.decision) return null;
      if (row.lead_ask) exclude(plan.leadId);
      decisionId = String(row.decision_id);
      question = plan.decision.question;
      decision = {...plan.decision, pending:plan.pending, briefing:plan.briefing};
    }
    const repeats = repeatsNotice(await store.assistantText(c,{kind:'plan',id:planId}));
    planContext = {...textBy(row)||repeats?{notice:workTextNotice(textBy(row))||repeats}:{},code:plan.code,title:plan.title,goal:plan.goal,state:plan.state,
      items:plan.items.map(({spec,code,status,position,dependsOn,milestone}) => ({
        code,position,title:spec.title,brief:spec.brief,acceptance:spec.acceptance,status,dependsOn,milestone,
      }))};
  }
  return {decisionId,question,planner,reviewers,excluded,context:{decision,plan:planContext,item:itemContext}};
}

export function advisorContext(card: Card, events: Event[]) {
  const conversation = events.filter(e => e.type === 'owner' || e.type === 'advisor');
  return JSON.stringify({naming:CODE_RULE, ...card.context, conversation}, (_key, value: unknown) =>
    typeof value === 'string' ? publicText(value,20000) : value);
}
