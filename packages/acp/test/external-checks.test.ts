// SPDX-License-Identifier: AGPL-3.0-only
// Q2: makers and reviewers report their outputs' external checks, checked by the connector within the turn.
import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { RoomLimits, connectorLimits, type RemoteWork, type TurnResultInput, type WorkTurnContextInput } from '@synauta/contracts';
import { RoomTools } from '../src/room-tools.js';
import { workTurnPrompt } from '../src/work-prompt.js';

const context = (stage: 'review' | 'make' | 'finish' | 'plan'): WorkTurnContextInput => ({
  itemId: randomUUID(), turnId: randomUUID(), title: 'Publish the fair page', playbook: 'make_and_review', stage, role: stage === 'review' ? 'reviewer' : 'maker', round: 1,
  allowedResults: stage === 'review' ? ['verdict', 'blocked', 'question'] : stage === 'plan' ? ['plan', 'blocked', 'question'] : ['ready_for_review', 'blocked', 'question'],
  brief: 'A page for the fair.', acceptance: ['The page builds'], finishInstruction: null, notes: [], previous: [], carry: '',
});
function work(turn: WorkTurnContextInput, features: string[]): RemoteWork {
  return {lease: {runId: randomUUID(), fencingToken: 1, expiresAt: new Date(Date.now() + 45000).toISOString()}, instance: {id: randomUUID(), name: 'Fixture', kind: 'agent'}, capabilities: {} as RemoteWork['capabilities'],
    roomId: randomUUID(), participantId: randomUUID(), handle: 'builder', collaborative: true, deadlineAt: new Date(Date.now() + 60000).toISOString(), limits: connectorLimits(RoomLimits.parse({})),
    context: {roomTitle: 'Room', fromSeq: 1, uptoSeq: 1, messages: [], triggerMessageId: randomUUID(), participants: []}, features,
    task: {id: randomUUID(), rootId: randomUUID(), parentId: null, title: 'Make', depth: 0, work: turn}} as unknown as RemoteWork;
}
const PR = {kind: 'pull_request', url: 'https://example.com/fair/pull/7'};
const check = (over: object = {}) => ({output: 1, name: 'CI / test', status: 'passing', observedAt: new Date().toISOString(), revision: 'abcdef1', ...over});

it('asks makers and reviewers for external checks only when the server negotiated them', () => {
  const features = ['dispatch', 'criteria-status', 'external-checks'];
  for (const stage of ['make', 'finish', 'review'] as const) {
    const prompt = workTurnPrompt(context(stage), features);
    expect(prompt).toContain('report each in "externalChecks"');
    expect(prompt).toContain('"pending", "passing", "failing", "cancelled", or "unavailable"');
    expect(prompt).toContain('never guess one');
  }
  expect(workTurnPrompt(context('plan'), features)).not.toContain('externalChecks');
  expect(workTurnPrompt(context('make'), ['dispatch', 'criteria-status'])).not.toContain('externalChecks');
});

async function withTools(features: string[], stage: 'make' | 'review', fn: (send: (result: object) => Promise<Response>, submitted: TurnResultInput[]) => Promise<void>) {
  const tools = new RoomTools(); await tools.start();
  const submitted: TurnResultInput[] = [];
  const w = work(context(stage), features);
  const send = (result: object) => fetch(tools.url, {method: 'POST', headers: {authorization: 'Bearer ' + tools.token, 'content-type': 'application/json'}, body: JSON.stringify({type: 'submit_turn_result', turnId: w.lease.runId, result})});
  try { tools.begin(w, async () => {}, async () => false, async result => { submitted.push(result); return null; }); await fn(send, submitted); } finally { await tools.close(); }
}

it('tells the maker within its turn what to correct in its checks', async () => {
  await withTools(['dispatch', 'criteria-status', 'external-checks'], 'make', async (send, submitted) => {
    const error = async (result: object) => { const r = await send(result); expect(r.status).toBe(409); return (await r.json() as {error: string}).error; };
    expect(await error({type: 'ready_for_review', summary: 'Built.', outputs: [PR], externalChecks: [check({output: 2})]}))
      .toBe('external_checks_invalid: check "CI / test" is about output 2, but the result lists 1 output: add the output to "outputs" or correct its number. Correct "externalChecks", then submit again');
    expect(await error({type: 'ready_for_review', summary: 'Built.', outputs: [PR], externalChecks: [check({status: 'failing'})]})).toMatch(/^external_checks_invalid: check "CI \/ test" is failing: add a short "summary"/);
    expect((await send({type: 'ready_for_review', summary: 'Built.', outputs: [PR], externalChecks: [check({status: 'failing', summary: 'Two tests failed.'}), check({name: 'lint', status: 'pending'})]})).status).toBe(200);
    expect(submitted[0]).toMatchObject({type: 'ready_for_review', externalChecks: [{status: 'failing', summary: 'Two tests failed.'}, {name: 'lint', status: 'pending'}]});
  });
});

it('lets a reviewer report checks in its verdict', async () => {
  await withTools(['dispatch', 'criteria-status', 'external-checks'], 'review', async (send, submitted) => {
    expect((await send({type: 'verdict', verdict: 'approve', summary: 'Fine.', outputs: [PR], criteria: [{criterion: 1, status: 'met', reason: 'Built.'}], externalChecks: [check({status: 'cancelled'})]})).status).toBe(200);
    expect(submitted[0]).toMatchObject({type: 'verdict', externalChecks: [{status: 'cancelled'}]});
  });
});

it('sends a server without the feature the result without checks', async () => {
  await withTools(['dispatch', 'criteria-status'], 'make', async (send, submitted) => {
    // Not checked either: the server could not take them.
    expect((await send({type: 'ready_for_review', summary: 'Built.', outputs: [PR], externalChecks: [check({output: 5})]})).status).toBe(200);
    expect(submitted[0]).toMatchObject({type: 'ready_for_review', outputs: [PR]});
    expect(submitted[0]).not.toHaveProperty('externalChecks');
  });
});
