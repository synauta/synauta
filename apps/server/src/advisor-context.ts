// SPDX-License-Identifier: AGPL-3.0-only
import type { PoolClient } from 'pg';
import type { z } from '@hono/zod-openapi';
import { CODE_RULE, publicText, type AdvisorTarget, type AdvisorEvent } from '@synauta/contracts';
import type { RoomStore } from './store.js';
import {programOptions} from './step-rules.js';
import { DomainError } from './errors.js';
import { closeAdvice } from './advisor-history.js';
import { markedRow, repeatsNotice, textBy, workTextNotice } from './assistant.js';

export type Target = z.infer<typeof AdvisorTarget>;
export type Event = z.infer<typeof AdvisorEvent>;
type Row = Record<string, unknown>;
export type Card = {
  decisionId: string; question: string; planner: string | null; reviewers: string[];
  excluded: Set<string>; context: object;
  /** The agent whose work the card is: it asked, or it made what waits. Ask this agent goes to it. */
  source: string | null;
};

// Use the same decision builder as the work pages. Never serialize an entire item, plan,
// event detail, approval payload, sign-in request or room into an advisory prompt.
export async function cardFor(store: RoomStore, c: PoolClient, room: string, target: Target): Promise<Card | null> {
  const {kind, id} = target;
  const excluded = new Set<string>();
  const exclude = (participant: unknown) => { if (participant) excluded.add(String(participant)); };
  let decisionId = id, question = '', decision: object | null = null, asked: string | null = null;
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
    asked = String(row.participant_id ?? source?.participant_id ?? '') || null;
    itemId = source?.work_item_id ?? null;
    const proposal = kind === 'action' ? (row.request as {decision:Row}).decision : row;
    question = String(proposal.statement ?? row.title);
    decision = {question, rationale: proposal.rationale, options: kind==='step' ? programOptions(row.options) : row.options, expiresAt: row.expires_at};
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
    // Even for its own item: the agent that asked is the one that can say what it means.
    if (kind === 'item') asked = String((last && ['question','blocked','proposal','split','plan','sign_in','lead'].includes(String(last.type)) ? last.participant_id : maker?.participant_id ?? item.makerId) ?? '') || null;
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
      // A pause, milestone, limit or acceptance of the plan is Synauta's; only the lead's own question has an asker.
      asked = row.lead_ask ? plan.leadId ?? null : null;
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
  // The agent that asked never gives the independent opinion on its own card.
  if (asked) excluded.add(asked);
  return {decisionId,question,planner,reviewers,excluded,source:asked,context:{kind,decision,plan:planContext,item:itemContext}};
}

/** What the buttons of each card do and cannot do, for both kinds of help (change 9). Synauta's text, not the agent's. */
export const BUTTONS: Record<Target['kind'], string[]> = {
  item: [
    'The card\'s options are listed in decision.options with what each leads to; ready answers are in decision.answers. Only the owner presses them.',
    'A ready answer or Write something else sends text to the agent as its next instruction. Text can express the owner\'s consent to what the agent should do, but it never allows a step that the agent\'s program asks permission for.',
    'Accept as it is appears only after a turn of this item submitted work for review. Stop ends the item and keeps what was done.',
    'On a permission card, Ask me again starts a new turn in which the agent repeats the step and the owner sees a new card with Allow and Deny; Do not allow tells the agent that the owner refused; a note never allows the step.',
    'On a sign-in card the owner signs in on the tool\'s own page and then presses I have signed in, Get a new link or I cannot do this. The page, code or personal link is only on the owner\'s card; you never receive it and must never ask for it, for a password or for a code.',
  ],
  plan: [
    'The card\'s options are listed in decision.options with what each leads to. Only the owner presses them.',
    'A note or ready answer is text for the planner or lead. It never allows a step that an agent\'s program asks permission for.',
  ],
  step: [
    'This card is a step approval from the agent\'s own program. Its buttons are in decision.options, each with the program\'s kind. Only the owner presses them, and the program enforces the choice.',
    'allow_once: this one step is done and the turn goes on.',
    'allow_always: this step is done, and the agent\'s program may do steps like it later without asking the owner again.',
    'reject_once: this step is not done, and the agent is told that the owner refused it.',
    'reject_always: this step is not done, and the agent\'s program refuses steps like it later without asking the owner.',
    'Pressing a button on this card is the only way to allow the step. Written consent in the room, a note or an answer on another card never allows it.',
    'If the program stops waiting before the owner answers, the step is not done and this card can no longer allow it. A later turn may ask again; there is no way to allow it afterwards from text.',
  ],
  action: [
    'This card asks the owner to approve one exact recorded action once, or to reject it. Only the owner presses the buttons.',
    'Approve this action once needs the owner to confirm first that they reviewed the exact action and its parameters. It lets the agent do exactly that action, one time; it does not do the action itself and is no proof that it succeeded.',
    'Reject action: the action is not done and the agent is told. Text in the room never approves the action.',
  ],
  council: [
    'This card asks the owner about a Council decision. Only the owner presses the buttons.',
    'Approve decision records it as approved and does not run anything. Reject records it as rejected. Ask for more sends the owner\'s question to the Council and keeps the decision open for its answer.',
    'Text in the room never approves it.',
  ],
};
const ROLE = {
  advice: 'You are asked for an independent opinion on this decision. Explain, compare consequences and recommend one of the card\'s options.',
  explain: 'You are the agent whose work this card is. The owner asks you what you meant. Only explain your question and the choices; this is not an answer to the card, your work does not continue and no turn of it starts. Do not argue for more permissions.',
};
const LIMITS = 'Never suggest that the owner write consent, a note or an answer as a way to allow a step that a program asks permission for: only the owner\'s button on the active step card does that. Never ask for or repeat a sign-in link, page, code, password or token.';

export function advisorContext(card: Card, events: Event[], mode: 'advice' | 'explain' = 'advice') {
  const conversation = events.filter(e => e.type === 'owner' || e.type === 'advisor' || e.type === 'explanation');
  const kind = (card.context as {kind?: Target['kind']}).kind ?? 'item';
  return JSON.stringify({naming:CODE_RULE, role:ROLE[mode], buttons:BUTTONS[kind], limits:LIMITS, ...card.context, conversation}, (_key, value: unknown) =>
    typeof value === 'string' ? publicText(value,20000) : value);
}
