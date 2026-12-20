// SPDX-License-Identifier: AGPL-3.0-only
// Q2: a finish with a target integrates the reviewed commit into the target with the agent's own tools. The
// connector says so in the turn's instructions and tells the agent within its turn when the integration it reports
// does not fit; it strips the integration for a server that does not know it.
import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { RoomLimits, connectorLimits, type RemoteWork, type TurnResultInput, type WorkTurnContextInput } from '@synauta/contracts';
import { RoomTools } from '../src/room-tools.js';
import { workTurnPrompt } from '../src/work-prompt.js';

const A = 'a'.repeat(40), C = 'c'.repeat(40);
const TARGET = {kind: 'repository' as const, repository: 'example/fair', branch: 'next'};
const FEATURES = ['dispatch', 'criteria-status', 'external-checks', 'check-gates', 'finish-integration'];
const context = (finish = true): WorkTurnContextInput => ({
  itemId: randomUUID(), turnId: randomUUID(), title: 'Publish the fair page', playbook: 'make_and_review', stage: 'finish', role: 'maker', round: 1,
  allowedResults: ['ready_for_review', 'blocked', 'question'], brief: 'A page for the fair.', acceptance: ['The page builds'], finishInstruction: 'Merge into next.', notes: [], previous: [], carry: '',
  ...finish ? {finish: {target: TARGET, sourceBranch: 'work/fair', acceptedRevision: A, sources: [{branch: 'work/fair', revision: A, passing: ['CI / test']}], requiredChecks: ['CI / test']}} : {},
});
function work(turn: WorkTurnContextInput, features: string[]): RemoteWork {
  return {lease: {runId: randomUUID(), fencingToken: 1, expiresAt: new Date(Date.now() + 45000).toISOString()}, instance: {id: randomUUID(), name: 'Fixture', kind: 'agent'}, capabilities: {} as RemoteWork['capabilities'],
    roomId: randomUUID(), participantId: randomUUID(), handle: 'builder', collaborative: true, deadlineAt: new Date(Date.now() + 60000).toISOString(), limits: connectorLimits(RoomLimits.parse({})),
    context: {roomTitle: 'Room', fromSeq: 1, uptoSeq: 1, messages: [], triggerMessageId: randomUUID(), participants: []}, features,
    task: {id: randomUUID(), rootId: randomUUID(), parentId: null, title: 'Finish', depth: 0, work: turn}} as unknown as RemoteWork;
}
async function withTools(turn: WorkTurnContextInput, features: string[], fn: (send: (result: object) => Promise<Response>, submitted: TurnResultInput[]) => Promise<void>) {
  const tools = new RoomTools(); await tools.start();
  const submitted: TurnResultInput[] = [];
  const w = work(turn, features);
  const send = (result: object) => fetch(tools.url, {method: 'POST', headers: {authorization: 'Bearer ' + tools.token, 'content-type': 'application/json'}, body: JSON.stringify({type: 'submit_turn_result', turnId: w.lease.runId, result})});
  try { tools.begin(w, async () => {}, async () => false, async result => { submitted.push(result); return null; }); await fn(send, submitted); } finally { await tools.close(); }
}
const merged = (over: object = {}, checks = [{output: 1, name: 'CI / test', status: 'passing', observedAt: '2026-12-19T10:30:00Z', revision: C}]) => ({type: 'ready_for_review', summary: 'Merged.', outputs: [{kind: 'commit', repository: 'example/fair', branch: 'next', commit: C}],
  externalChecks: checks, integration: {target: TARGET, sourceBranch: 'work/fair', sourceRevision: A, integratedRevision: C, method: 'merge', ...over}});

it('tells the finishing agent where to integrate, which commit, never into main, and what to report', () => {
  const prompt = workTurnPrompt(context(), FEATURES);
  expect(prompt).toContain('Integrate the accepted work into example/fair, branch next, with your own tools and credentials. Synauta does not run Git and never receives credentials');
  expect(prompt).toContain(`Integrate the accepted branch work/fair exactly at commit ${A}, the commit that was reviewed. Never push to or merge into main`);
  expect(prompt).toContain('"integration"');
  expect(prompt).toContain('run every required check on it and report each in "externalChecks" for that output: CI / test');
  expect(workTurnPrompt(context(), FEATURES.filter(f => f !== 'finish-integration'))).not.toContain('Integrate the accepted work');
  expect(workTurnPrompt(context(false), FEATURES)).not.toContain('Integrate the accepted work');
});

it('refuses within the turn an integration that does not fit, and passes a valid one', async () => {
  await withTools(context(), FEATURES, async (send, submitted) => {
    let response = await send({...merged(), integration: undefined});
    expect(response.status).toBe(409);
    expect(((await response.json()) as {error: string}).error).toMatch(/^finish_result_invalid: report what you integrated/);
    response = await send(merged({sourceRevision: 'b'.repeat(40)}));
    expect(((await response.json()) as {error: string}).error).toContain(`integrate the reviewed work: work/fair at ${A}`);
    response = await send(merged({}, []));
    expect(((await response.json()) as {error: string}).error).toContain('run the required checks on it');
    expect(submitted).toEqual([]);
    response = await send(merged());
    expect(response.status).toBe(200);
    expect(submitted[0]).toMatchObject({integration: {integratedRevision: C, sameTreeAsSource: false}});
  });
});

it('refuses within the turn an output that carries a credential', async () => {
  await withTools(context(), FEATURES, async (send, submitted) => {
    const response = await send({...merged(), outputs: [...merged().outputs, {kind: 'pull_request', url: 'https://example.com/fair/pull/7?token=synthetic'}]});
    expect(response.status).toBe(409);
    expect(((await response.json()) as {error: string}).error).toMatch(/^outputs_invalid: output 2 carries a credential/);
    expect(submitted).toEqual([]);
  });
});

it('does not send an integration to a server that did not negotiate it', async () => {
  await withTools(context(false), FEATURES.filter(f => f !== 'finish-integration'), async (send, submitted) => {
    expect((await send(merged())).status).toBe(200);
    expect(submitted[0]).not.toHaveProperty('integration');
  });
});
