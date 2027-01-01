// SPDX-License-Identifier: AGPL-3.0-only
// P2: a reviewer gives every acceptance criterion a status and reason, checked by the connector within the turn.
import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { EntityId, Finding, RoomLimits, connectorLimits, type RemoteWork, type TurnResultInput, type WorkTurnContextInput } from '@synauta/contracts';
import { RoomTools } from '../src/room-tools.js';
import { workTurnPrompt } from '../src/work-prompt.js';

/** The strict verdict schema before P2: a server that does not negotiate `criteria-status` validates with this. */
const LEGACY_OUTPUT = z.discriminatedUnion('kind', [
  z.strictObject({kind: z.literal('link'), url: z.url(), label: z.string().optional()}),
  z.strictObject({kind: z.literal('commit'), repository: z.string(), branch: z.string().optional(), commit: z.string()}),
  z.strictObject({kind: z.literal('pull_request'), url: z.url(), label: z.string().optional()}),
  z.strictObject({kind: z.literal('attachment'), attachmentId: EntityId}),
]);
const LEGACY_VERDICT = z.strictObject({type: z.literal('verdict'), verdict: z.enum(['approve', 'changes_requested']), summary: z.string(), findings: z.array(Finding), outputs: z.array(LEGACY_OUTPUT), briefing: z.unknown().optional()});
const ACCEPTANCE = ['200 flyers printed', 'The fair date is on every flyer'];
const context = (stage: 'review' | 'make'): WorkTurnContextInput => ({
  itemId: randomUUID(), turnId: randomUUID(), title: 'Print the flyers', playbook: 'make_and_review', stage, role: stage === 'review' ? 'reviewer' : 'maker', round: 1,
  allowedResults: stage === 'review' ? ['verdict', 'blocked', 'question'] : ['ready_for_review', 'blocked', 'question'], brief: 'Flyers for the neighbourhood fair.', acceptance: ACCEPTANCE,
  finishInstruction: null, notes: [], previous: [], carry: '',
});
function work(turn: WorkTurnContextInput, features: string[]): RemoteWork {
  return {lease: {runId: randomUUID(), fencingToken: 1, expiresAt: new Date(Date.now() + 45000).toISOString()}, instance: {id: randomUUID(), name: 'Fixture', kind: 'agent'}, capabilities: {} as RemoteWork['capabilities'],
    roomId: randomUUID(), participantId: randomUUID(), handle: 'checker', collaborative: true, deadlineAt: new Date(Date.now() + 60000).toISOString(), limits: connectorLimits(RoomLimits.parse({})),
    context: {roomTitle: 'Room', fromSeq: 1, uptoSeq: 1, messages: [], triggerMessageId: randomUUID(), participants: []}, features,
    task: {id: randomUUID(), rootId: randomUUID(), parentId: null, title: 'Review', depth: 0, work: turn}} as unknown as RemoteWork;
}

it('asks a reviewer for every criterion by number, and a maker for every output, when the server negotiated it', () => {
  const review = workTurnPrompt(context('review'), ['dispatch', 'criteria-status']);
  expect(review).toContain('give every acceptance criterion an entry in "criteria"');
  expect(review).toContain(`1. ${ACCEPTANCE[0]}\n2. ${ACCEPTANCE[1]}`);
  const make = workTurnPrompt(context('make'), ['dispatch', 'criteria-status']);
  expect(make).not.toContain('"criteria"');
  expect(make).toContain('every output in "outputs"');
  expect(make).toContain('a document or file by its path ("file"');
  // After a fallback registration without the feature, neither criteria nor the newer output kinds are asked for.
  expect(workTurnPrompt(context('review'), ['dispatch'])).not.toContain('"criteria"');
  expect(workTurnPrompt(context('make'), ['dispatch'])).not.toContain('"file"');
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

it('sends a server without the feature only what it knows: no criteria, and compatible outputs', async () => {
  const tools = new RoomTools(); await tools.start();
  const submitted: TurnResultInput[] = [];
  const w = work(context('review'), ['dispatch']);
  const send = (result: object) => fetch(tools.url, {method: 'POST', headers: {authorization: 'Bearer ' + tools.token, 'content-type': 'application/json'}, body: JSON.stringify({type: 'submit_turn_result', turnId: w.lease.runId, result})});
  try {
    tools.begin(w, async () => {}, async () => false, async result => { submitted.push(result); return null; });
    expect((await send({type: 'verdict', verdict: 'approve', summary: 'Fine.'})).status).toBe(200);
    expect((await send({type: 'verdict', verdict: 'approve', summary: 'Fine.', criteria: [{criterion: 1, status: 'met', reason: 'Counted.'}],
      outputs: [{kind: 'file', path: '/workspace/flyer.pdf'}, {kind: 'branch', repository: 'example/fair', branch: 'flyers'}, {kind: 'link', url: 'https://example.com/flyer'}]})).status).toBe(200);
    expect(submitted[1]).not.toHaveProperty('criteria');
    expect(submitted[1]).toMatchObject({type: 'verdict', outputs: [{kind: 'link', url: 'https://example.com/flyer'}]});
    // What is sent fits the result schema before P2: no criteria field, and only the earlier output kinds.
    expect(LEGACY_VERDICT.safeParse(submitted[1]).success).toBe(true);
  } finally { await tools.close(); }
});
