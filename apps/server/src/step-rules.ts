// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {AUTHORIZATION_ROWS, ProjectCommand, type StepApprovalOptionInput, commandTarget, stepRows, type StepApprovalRequestInput, type StepFacts} from '@synauta/contracts';
import {authorized} from './authorization.js';
import {DomainError} from './errors.js';

type Row = Record<string,unknown>;
export function programOptions(options: unknown) {
  return (options as StepApprovalOptionInput[]).map(({optionId,name,kind})=>({optionId,name,kind}));
}
const names = {file:'a file in the item’s copy',offline:'an offline command confined to the item’s copy',command:'the owner’s exact repository command',target:'the authorized target'};
export function fingerprint(input: StepApprovalRequestInput, runId: string) {
  return createHash('sha256').update(JSON.stringify([runId,input.fencingToken,input.requestKey,input.facts,input.title,input.detail,input.options,input.requestedAt])).digest('hex');
}
export function refusal(row: NonNullable<typeof stepRows[keyof typeof stepRows]>) {
  return 'Not allowed by the room: ' + AUTHORIZATION_ROWS[row].label + '.';
}

/** Called under the room and run locks both when requested and immediately before use.
 * A preflight digest binds the second POST to the same operation. It grants nothing. */
export async function byRule(c: PoolClient, room: Row, run: Row, input: StepApprovalRequestInput, facts: StepFacts) {
  const row = stepRows[facts.kind], proof = facts.proof, id = input.requestKey;
  const cancelled = {id,status:'cancelled' as const,optionId:null};
  const digest = fingerprint(input,String(run.id));
  if (input.use && input.use!==digest) throw new DomainError('step_request_changed',409);
  if ((await c.query('SELECT id FROM work_events WHERE id=$1',[id])).rowCount) return cancelled;
  if (!row) return;
  const value = await authorized(c,room,row);
  if (value === 'never') return {...cancelled,refusal:refusal(row)};
  const choices = input.options.filter(o=>o.kind==='allow_once');
  if (!proof || choices.length!==1 || new Set(input.options.map(o=>o.optionId)).size!==input.options.length ||
      run.issuing_sign_in || room.paused || room.repository_binding_id!==proof.binding) return;
  // An agent's plan, a git exception and a command allowance are different scopes.
  // A shell description of an external action cannot establish its destination or review gates.
  if (row==='own_work') {
    if (value!=='automatic' || !facts.target) return;
    if (proof.rule==='command') {
      if (facts.kind!=='command' || !proof.manifest || !ProjectCommand.safeParse(facts.target).success) return;
      const target = commandTarget(proof.binding,facts.target,proof.manifest);
      if (!(await c.query(`SELECT 1 FROM authorization_exceptions WHERE room_id=$1 AND row='own_work' AND target=$2
          AND version IS NULL AND (work_item_id IS NULL OR work_item_id=$3) AND withdrawn_at IS NULL`,[room.id,target,proof.item])).rowCount) return;
    } else if (proof.rule==='offline') {
      if (facts.kind!=='command') return;
    } else if (proof.rule!=='file' || !['read','edit'].includes(facts.kind)) return;
  } else {
    if (proof.rule!=='target' || !facts.target || row==='share' || row==='release') return;
    if (await authorized(c,room,row,{itemId:proof.item,targets:[{target:'named:'+facts.target}]})!=='automatic') return;
  }
  const active = await c.query(`SELECT 1 FROM runs q JOIN execution_allocations x ON x.run_id=q.id
    JOIN task_attempts a ON a.chain_id=q.chain_id JOIN work_turns w ON w.task_id=a.task_id
    JOIN work_items i ON i.id=w.work_item_id WHERE q.id=$1 AND i.id=$2 AND x.repository_binding_id=$3
    AND x.released_at IS NULL AND i.room_id=q.room_id AND w.participant_id=q.participant_id AND w.state='open' AND w.result IS NULL
    AND ($5='own_work' OR w.stage='make') AND NOT i.paused AND i.state IN ('working','finishing') AND q.deadline_at>clock_timestamp() AND q.lease_expires_at>clock_timestamp()
    AND (q.runner_capabilities->>'permissionWaitSeconds' IS NULL OR
    $4::timestamptz+(q.runner_capabilities->>'permissionWaitSeconds')::numeric*interval '1 second'>clock_timestamp())`,
    [run.id,proof.item,proof.binding,input.requestedAt??null,row]);
  if (!active.rowCount) return cancelled;
  if (!input.use) return {id,status:'pending' as const,optionId:null,recheck:digest};
  // The random request id is also the event id. Neither retry nor polling can return a second grant.
  const detail = {what:'step',row,kind:facts.kind,rule:proof.rule,description:`Allowed once (${facts.kind}): ${names[proof.rule]}.`};
  await c.query("INSERT INTO work_events(id,work_item_id,type,detail) VALUES ($1,$2,'automatic',$3)",[id,proof.item,JSON.stringify(detail)]);
  return {id,status:'selected' as const,optionId:choices[0]!.optionId};
}
