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

// finish-recovery: a retry is told how earlier attempts ended and that it reconciles before merging; a second merge of
// the reviewed commit is refused within the turn; a stop carries a bounded finish problem.
const RECOVERY = [...FEATURES, 'finish-recovery'];
const retry = (): WorkTurnContextInput => {
  const base = context();
  return {...base, finish: {...base.finish!, integrated: [{sourceBranch: 'work/fair', sourceRevision: A, integratedRevision: C}],
    attempts: [{attempt: 1, outcome: 'failed', problem: 'connector', detail: 'The turn ended without a result (adapter_failed).'}]}};
};

it('tells a retry how earlier attempts ended and to reconcile with the target before merging', () => {
  const prompt = workTurnPrompt(retry(), RECOVERY);
  expect(prompt).toContain('This finish ran before: attempt 1 failed: The turn ended without a result (adapter_failed).');
  expect(prompt).toContain(`An earlier attempt already integrated: work/fair at ${A} as ${C}. Do not merge it again`);
  expect(prompt).toContain('Never resolve a conflict, reset, rebase or force-push by yourself');
  expect(prompt).toContain('"finishProblem"');
  expect(workTurnPrompt(context(), FEATURES)).not.toContain('finishProblem');
});

it('refuses within the turn a second merge of the reviewed commit, and passes the reconciled one', async () => {
  await withTools(retry(), RECOVERY, async (send, submitted) => {
    const D = 'd'.repeat(40);
    let response = await send({...merged({integratedRevision: D}, [{output: 1, name: 'CI / test', status: 'passing', observedAt: '2026-12-19T10:30:00Z', revision: D}]), outputs: [{kind: 'commit', repository: 'example/fair', branch: 'next', commit: D}]});
    expect(response.status).toBe(409);
    expect(((await response.json()) as {error: string}).error).toContain(`already integrated ${A} (work/fair) into next as ${C}: do not merge it again`);
    response = await send(merged({reconciled: true}));
    expect(response.status).toBe(200);
    expect(submitted[0]).toMatchObject({integration: {integratedRevision: C, reconciled: true}});
  });
});

it('sends a finish problem only to a server that negotiated finish-recovery', async () => {
  const stop = {type: 'blocked', reason: 'Conflict.', needed: 'A decision.', finishProblem: {kind: 'conflict', detail: 'It does not merge cleanly.', conflicts: ['site/index.html']}};
  await withTools(context(), RECOVERY, async (send, submitted) => {
    expect((await send(stop)).status).toBe(200);
    expect(submitted[0]).toMatchObject({finishProblem: {kind: 'conflict', conflicts: ['site/index.html']}});
  });
  await withTools(context(), FEATURES, async (send, submitted) => {
    expect((await send({...merged({reconciled: true})})).status).toBe(200);
    expect(submitted[0]?.type === 'ready_for_review' && submitted[0].integration).not.toHaveProperty('reconciled');
  });
  await withTools(context(), FEATURES, async (send, submitted) => {
    expect((await send(stop)).status).toBe(200);
    expect(submitted[0]).not.toHaveProperty('finishProblem');
  });
});

it('explains and passes a check that does not run after a merge only when the server knows it, with what its system says', async () => {
  const features = [...FEATURES, 'finish-recovery', 'check-applicability'];
  expect(workTurnPrompt(context(), features)).toContain('A missing result alone does not show this.');
  expect(workTurnPrompt(context(), FEATURES)).not.toContain('not_applicable');
  const reading = {output: 1, name: 'CI / test', status: 'not_applicable', observedAt: '2026-12-19T10:30:00Z', revision: C,
    applicability: {event: 'push to next', runsFor: ['pull_request'], definition: `https://example.com/fair/blob/${C}/checks.yml`}};
  const error = async (r: Response) => ((await r.json()) as {error: string}).error;
  await withTools(context(), features, async (send, submitted) => {
    expect(await error(await send(merged({}, [{...reading, applicability: undefined} as never])))).toMatch(/^external_checks_invalid: check "CI \/ test" is not_applicable: add "applicability"/);
    expect((await send(merged({}, [reading as never]))).status).toBe(200);
    expect(submitted).toHaveLength(1);
  });
  await withTools(context(), FEATURES, async (send, submitted) => {
    expect(await error(await send(merged({}, [reading as never])))).toContain('is not known to this server');
    expect(submitted).toEqual([]);
  });
});

it('begins a retry with the fact that the work is already merged', () => {
  const turn = context();
  turn.finish = {...turn.finish!, attempts: [], integrated: [{sourceBranch: 'work/fair', sourceRevision: A, integratedRevision: C}]};
  const prompt = workTurnPrompt(turn, [...FEATURES, 'finish-recovery']);
  expect(prompt).toContain(`The accepted work is already merged into next: ${A} is there as ${C}. Skip the merge step of the finish instruction and merge nothing again`);
  expect(prompt).not.toContain('Integrate the accepted branch');
});
