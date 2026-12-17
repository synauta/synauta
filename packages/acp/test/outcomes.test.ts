// SPDX-License-Identifier: AGPL-3.0-only
// P2: a reviewer gives every acceptance criterion a status and reason, checked by the connector within the turn.
import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { RoomLimits, type RemoteWork, type TurnResultInput, type WorkTurnContextInput } from '@synauta/contracts';
import { RoomTools } from '../src/room-tools.js';
import { workTurnPrompt } from '../src/work-prompt.js';

const ACCEPTANCE = ['200 flyers printed', 'The fair date is on every flyer'];
const context = (stage: 'review' | 'make'): WorkTurnContextInput => ({
  itemId: randomUUID(), turnId: randomUUID(), title: 'Print the flyers', playbook: 'make_and_review', stage, role: stage === 'review' ? 'reviewer' : 'maker', round: 1,
  allowedResults: stage === 'review' ? ['verdict', 'blocked', 'question'] : ['ready_for_review', 'blocked', 'question'], brief: 'Flyers for the neighbourhood fair.', acceptance: ACCEPTANCE,
  finishInstruction: null, notes: [], previous: [], carry: '',
});
function work(turn: WorkTurnContextInput, features: string[]): RemoteWork {
  return {lease: {runId: randomUUID(), fencingToken: 1, expiresAt: new Date(Date.now() + 45000).toISOString()}, instance: {id: randomUUID(), name: 'Fixture', kind: 'agent'}, capabilities: {} as RemoteWork['capabilities'],
    roomId: randomUUID(), participantId: randomUUID(), handle: 'checker', collaborative: true, deadlineAt: new Date(Date.now() + 60000).toISOString(), limits: RoomLimits.parse({}),
    context: {roomTitle: 'Room', fromSeq: 1, uptoSeq: 1, messages: [], triggerMessageId: randomUUID(), participants: []}, features,
    task: {id: randomUUID(), rootId: randomUUID(), parentId: null, title: 'Review', depth: 0, work: turn}} as unknown as RemoteWork;
}

it('asks a reviewer for every criterion by number, and a maker for every output', () => {
  const review = workTurnPrompt(context('review'));
  expect(review).toContain('give every acceptance criterion an entry in "criteria"');
  expect(review).toContain(`1. ${ACCEPTANCE[0]}\n2. ${ACCEPTANCE[1]}`);
  const make = workTurnPrompt(context('make'));
  expect(make).not.toContain('"criteria"');
  expect(make).toContain('every output in "outputs": a document or file by path ("file")');
});

it('tells the reviewer within its turn which criteria are missing or wrong', async () => {
  const tools = new RoomTools(); await tools.start();
  const submitted: TurnResultInput[] = [];
  const w = work(context('review'), ['dispatch', 'criteria-status']);
  const send = (result: object) => fetch(tools.url, {method: 'POST', headers: {authorization: 'Bearer ' + tools.token, 'content-type': 'application/json'}, body: JSON.stringify({type: 'submit_turn_result', turnId: w.lease.runId, result})});
  try {
    tools.begin(w, async () => {}, async () => false, async result => { submitted.push(result); return null; });
    const error = async (result: object) => { const r = await send(result); expect(r.status).toBe(409); return (await r.json() as {error: string}).error; };
    expect(await error({type: 'verdict', verdict: 'approve', summary: 'Fine.'})).toBe('criteria_invalid: give a status and reason for criteria 1, 2. Add "criteria" with, for each acceptance criterion by number, a status (met, not_met or not_checked) and a short reason, then submit again');
    expect(await error({type: 'verdict', verdict: 'approve', summary: 'Fine.', criteria: [{criterion: 1, status: 'met', reason: 'Counted.'}, {criterion: 2, status: 'not_met', reason: 'No date.'}]})).toMatch(/^criteria_invalid: an approval cannot have a criterion that is not met/);
    expect((await send({type: 'verdict', verdict: 'changes_requested', summary: 'Add the date.', findings: [{severity: 'high', description: 'No date.'}], criteria: [{criterion: 1, status: 'met', reason: 'Counted.'}, {criterion: 2, status: 'not_met', reason: 'No date.'}]})).status).toBe(200);
    expect(submitted[0]).toMatchObject({type: 'verdict', criteria: [{criterion: 1, status: 'met'}, {criterion: 2, status: 'not_met'}]});
  } finally { await tools.close(); }
});

it('does not ask a connector session without the feature for criteria', async () => {
  const tools = new RoomTools(); await tools.start();
  const w = work(context('review'), ['dispatch']);
  try {
    tools.begin(w, async () => {}, async () => false, async () => null);
    const r = await fetch(tools.url, {method: 'POST', headers: {authorization: 'Bearer ' + tools.token, 'content-type': 'application/json'}, body: JSON.stringify({type: 'submit_turn_result', turnId: w.lease.runId, result: {type: 'verdict', verdict: 'approve', summary: 'Fine.'}})});
    expect(r.status).toBe(200);
  } finally { await tools.close(); }
});
