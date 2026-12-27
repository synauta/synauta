// SPDX-License-Identifier: AGPL-3.0-only
// Q2: a finish with a target integrates the reviewed commit into the target with the agent's own tools. The
// connector says so in the turn's instructions and tells the agent within its turn when the integration it reports
// does not fit; it strips the integration for a server that does not know it.
import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RoomLimits, connectorLimits, type RemoteWork, type TurnResultInput, type WorkTurnContextInput } from '@synauta/contracts';
import { readWorkflows } from '../src/adapter.js';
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
async function withTools(turn: WorkTurnContextInput, features: string[], fn: (send: (result: object, checkout?: string) => Promise<Response>, submitted: TurnResultInput[]) => Promise<void>, prepare: (tools: RoomTools) => void = () => {}) {
  const tools = new RoomTools(); await tools.start(); prepare(tools);
  const submitted: TurnResultInput[] = [];
  const w = work(turn, features);
  const send = (result: object, checkout?: string) => fetch(tools.url, {method: 'POST', headers: {authorization: 'Bearer ' + tools.token, 'content-type': 'application/json'}, body: JSON.stringify({type: 'submit_turn_result', turnId: w.lease.runId, result, ...checkout ? {checkout} : {}})});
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
  const reading = {output: 1, name: 'CI / test', status: 'not_applicable', observedAt: '2026-12-19T10:30:00Z', revision: C};
  const error = async (r: Response) => ((await r.json()) as {error: string}).error;
  const workflow = (on: string) => [{path: '.github/workflows/ci.yml', blob: 'd'.repeat(40), text: `name: CI\non: ${on}\njobs:\n  test:\n    runs-on: ubuntu-latest\n`}];
  const asked: unknown[] = [];
  const reads = (on: string) => (tools: RoomTools) => { tools.attach = {cwd: '/workspace', roots: ['/workspace'], denied: []}; tools.workflows = async (...args) => { asked.push(args.slice(0, 3)); return workflow(on); }; };
  await withTools(context(), features, async (send, submitted) => {
    // What the agent says about it is dropped; the connector's own reading is sent.
    const claimed = {...reading, applicability: {workflow: '.github/workflows/other.yml', blob: 'e'.repeat(40), job: 'test', runsFor: ['pull_request_target']}};
    expect((await send(merged({}, [claimed as never]), 'site')).status).toBe(200);
    expect(asked).toEqual([['site', C, 'example/fair']]);
    expect(submitted).toMatchObject([{externalChecks: [{system: 'GitHub Actions', status: 'not_applicable', applicability: {workflow: '.github/workflows/ci.yml', blob: 'd'.repeat(40), job: 'test', runsFor: ['pull_request']}}]}]);
  }, reads('pull_request'));
  await withTools(context(), features, async (send, submitted) => {
    expect(await error(await send(merged({}, [reading as never])))).toContain('is not limited to pull requests (it runs for push, pull_request). If its result is only missing, report "unavailable"');
    expect(await error(await send(merged({}, [{...reading, name: 'CI / other'} as never])))).toContain('no workflow at that commit has a job with this name');
    expect(await error(await send(merged({}, [{...reading, system: 'Provider Two'} as never])))).toContain('did not read that from its workflow');
    expect(submitted).toEqual([]);
  }, reads('[push, pull_request]'));
  // Without a clone the connector may read, nothing shows it.
  await withTools(context(), features, async (send, submitted) => {
    expect(await error(await send(merged({}, [reading as never])))).toContain('"not_applicable" cannot be shown here');
    expect(submitted).toEqual([]);
  });
  await withTools(context(), FEATURES, async (send, submitted) => {
    expect(await error(await send(merged({}, [reading as never])))).toContain('is not known to this server');
    expect(submitted).toEqual([]);
  }, reads('pull_request'));
});

it('begins a retry with the fact that the work is already merged', () => {
  const turn = context();
  turn.finish = {...turn.finish!, attempts: [], integrated: [{sourceBranch: 'work/fair', sourceRevision: A, integratedRevision: C}]};
  const prompt = workTurnPrompt(turn, [...FEATURES, 'finish-recovery']);
  expect(prompt).toContain(`The accepted work is already merged into next: ${A} is there as ${C}. Fetch next first and confirm that it still holds that commit. Skip the merge step of the finish instruction and merge nothing again`);
  expect(prompt).not.toContain('Integrate the accepted branch');
});

it('does not tell a retry that the work is merged once the target lost it', () => {
  const turn = context();
  turn.finish = {...turn.finish!, attempts: [], lost: true, integrated: [{sourceBranch: 'work/fair', sourceRevision: A, integratedRevision: C}]};
  const prompt = workTurnPrompt(turn, [...FEATURES, 'finish-recovery', 'check-applicability']);
  expect(prompt).not.toContain('already merged');
  expect(prompt).toContain('a later one reported that next no longer holds it. Fetch next and look first. Merge nothing');
  expect(prompt).toContain('Do not merge it again');
});

it('reads workflows from the objects of the integrated commit in a clone of the target only', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'synauta-workflows-'))), clone = join(root, 'clone'), scope = {cwd: root, roots: [root], denied: [join(root, 'private')]};
  try {
    const git = (...args: string[]) => execFileSync('git', ['-C', clone, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', '-c', 'commit.gpgsign=false', ...args], {encoding: 'utf8'}).trim();
    mkdirSync(join(clone, '.github/workflows'), {recursive: true}); mkdirSync(join(root, 'private'));
    git('init', '-q'); git('remote', 'add', 'origin', 'https://example.com/Example/Fair.git');
    const file = join(clone, '.github/workflows/ci.yml'), text = 'on: pull_request\njobs: {test: {}}\n';
    writeFileSync(file, text); writeFileSync(join(clone, '.github/workflows/notes.md'), 'Not a workflow.'); git('add', '.'); git('commit', '-qm', 'One');
    const revision = git('rev-parse', 'HEAD');
    // Neither the working files nor a replacement object change what the commit holds.
    writeFileSync(file, 'on: push\njobs: {test: {}}\n'); git('add', '.'); git('commit', '-qm', 'Two'); git('replace', revision, 'HEAD');
    expect(await readWorkflows('clone', revision, 'example/fair', scope)).toEqual([{path: '.github/workflows/ci.yml', blob: expect.stringMatching(/^[0-9a-f]{40}$/), text}]);
    await expect(readWorkflows('clone', revision, 'example/other', scope)).rejects.toThrow('no remote for example/other');
    await expect(readWorkflows('clone', C, 'example/fair', scope)).rejects.toThrow('does not hold the reported commit');
    await expect(readWorkflows('private', revision, 'example/fair', scope)).rejects.toThrow('never shared');
    await expect(readWorkflows(tmpdir(), revision, 'example/fair', scope)).rejects.toThrow('outside the folders');
  } finally { rmSync(root, {recursive: true, force: true}); }
});

it('reads a manual-only job from the PR commit and discards claimed evidence', async () => {
  const pr = {kind:'pull_request',url:'https://github.com/example/fair/pull/7'};
  const reading = {output:1,name:'release',status:'not_applicable',revision:A,observedAt:'2026-12-19T10:30:00Z',
    applicability:{workflow:'.github/workflows/fake.yml',blob:C,job:'release',runsFor:['pull_request']}};
  const work = {...context(false),stage:'make' as const};
  await withTools(work,[...FEATURES,'check-applicability'],async (send,submitted) => {
    expect((await send({type:'ready_for_review',summary:'Ready.',outputs:[pr],externalChecks:[reading]},'site')).status).toBe(200);
    expect(submitted).toMatchObject([{externalChecks:[{applicability:{workflow:'.github/workflows/manual.yml',excludedEvent:'pull_request'}}]}]);
  },tools => {
    tools.attach = {cwd:'/workspace',roots:['/workspace'],denied:[]};
    tools.workflows = async (path,revision,repo) => {
      expect([path,revision,repo]).toEqual(['site',A,'example/fair']);
      return [{path:'.github/workflows/manual.yml',blob:C,text:'on: workflow_dispatch\njobs: {release: {}}'}];
    };
  });
});
