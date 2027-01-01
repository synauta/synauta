// SPDX-License-Identifier: AGPL-3.0-only
// Grok Build as a program of its own, with a fake `grok` that starts the deterministic fixture. The real
// program is never looked up or started here: every path, folder and sign-in marker is synthetic.
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {access, mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {RoomLimits, RunnerInstance, connectorLimits, type RemoteWork, type TurnResultInput} from '@synauta/contracts';
import type {StepAnswer, StepQuestion, TurnChannel} from '@synauta/runner';
import {AcpExecutor} from '../dist/adapter.js';
import {agentFix, checkReplies, chooseAgents, claimSetup, detectAgents, extendConnection, loadSetup, pollSetup, quoteArgument, savedAgents, startSetup} from '../dist/setup.js';
import {loadAcpConfig, type AcpConfig} from '../dist/config.js';

let root: string, grok: string, shared: string, lines: string[], executor: AcpExecutor | undefined;
const deny = async () => ({outcome: {outcome: 'cancelled' as const}});
const quiet = async () => undefined;
const find = async (name: string) => name === 'grok' ? grok : null;
const events = async () => (await readFile(join(root, 'events.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'synauta-grok-')); grok = join(root, 'grok'); shared = join(root, 'shared-home');
  await mkdir(shared); vi.stubEnv('SYNAUTA_HOME', join(root, 'synauta')); vi.stubEnv('GROK_HOME', undefined);
  // `grok login` leaves a marker in GROK_HOME, or in the default folder without it; `grok agent stdio` is the fixture. Anything else fails.
  await writeFile(grok, `#!/bin/sh
export FAKE_GROK_ARGS="$*" GROK_HOME="\${GROK_HOME:-${shared}}"
case "$*" in
  login) : > "$GROK_HOME/signed-in";;
  "agent stdio") exec ${quoteArgument(process.execPath)} ${quoteArgument(fileURLToPath(new URL('./fixture.mjs', import.meta.url)))} ${quoteArgument(join(root, 'events.jsonl'))} ok --grok --resume --paired;;
  *) exit 64;;
esac
`, {mode: 0o700});
  lines = []; vi.spyOn(console, 'info').mockImplementation(line => { lines.push(String(line)); });
});
afterEach(async () => { await executor?.close(); executor = undefined; vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(root, {recursive: true, force: true}); });

const answers = (map: Record<string, string>) => async (question: string, fallback = '') => Object.entries(map).find(([start]) => question.startsWith(start))?.[1] ?? fallback;
async function select(map: Record<string, string> = {}) { return chooseAgents(answers(map), 'Studio', root, await detectAgents(root, find, root), find, quiet); }
/** Pairs the selected agents with a synthetic server and returns the saved connection. */
async function connect(selected: Awaited<ReturnType<typeof select>>) {
  const directory = await startSetup('https://example.invalid', 'Studio', selected, join(root, 'connections'));
  const {pending} = await loadSetup(directory);
  await claimSetup(directory, async () => Response.json({id: randomUUID(), expiresAt: new Date().toISOString(), fingerprint: pending.claim.credentialHash.slice(0, 16).toUpperCase().match(/.{4}/g)!.join('-')}));
  const {file} = await pollSetup(directory, async () => Response.json({status: 'approved', runnerId: randomUUID(), registrations: pending.claim.agents.map(agent => ({...agent, id: randomUUID()}))}));
  return {file: file!, claim: pending.claim};
}
async function check(config: AcpConfig) {
  executor = new AcpExecutor(config, deny); await executor.start();
  const print: string[] = [], results: string[] = [];
  const failed = await checkReplies(config, executor, AbortSignal.timeout(30000), {print: line => print.push(line), browser: quiet, report: async (_id, result) => { results.push(result); }});
  await executor.close(); executor = undefined;
  return {failed, output: print.join('\n'), results};
}

it('finds Grok Build without starting it, names it after the computer and registers its own kind', async () => {
  const selected = await select();
  expect(selected).toMatchObject([{name: 'studio-grok', kind: 'grok', config: {command: grok, args: ['agent', 'stdio'], cwd: root, setup: {kind: 'grok', memory: 'shared'}}}]);
  expect(lines.join('\n')).toContain('1. Grok Build');
  await expect(access(join(root, 'events.jsonl'))).rejects.toMatchObject({code: 'ENOENT'});
  const {file, claim} = await connect(selected);
  expect(claim.agents).toMatchObject([{name: 'studio-grok', kind: 'grok'}]);
  expect(JSON.stringify(claim)).not.toContain(root);
  expect(savedAgents(loadAcpConfig(file), 'Studio')).toMatchObject([{name: 'studio-grok', kind: 'grok'}]);
});

it('says how to add Grok Build when it is not installed', async () => {
  await chooseAgents(answers({'ACP program': process.execPath}), 'm', root, await detectAgents(root, async () => null, root), async name => name, quiet);
  expect(lines.join('\n')).toMatch(/Grok Build was not found\. .*install it .*grok login.*run setup again/);
});

it('says to sign in when Grok Build is signed out, and confirms a reply once it is signed in', async () => {
  const {file} = await connect(await select()); const config = loadAcpConfig(file);
  const out = await check(config);
  expect(out).toMatchObject({failed: 1, results: ['sign_in']});
  expect(out.output).toContain('✗ studio-grok (Grok Build) did not reply');
  expect(out.output).toContain('Fix: sign in to Grok Build on this computer: grok login');
  await promisify(execFile)(grok, ['login']);
  expect(await check(config)).toMatchObject({failed: 0, results: ['replied'], output: expect.stringContaining('✓ studio-grok (Grok Build) replied.')});
  // Another problem of the session is not taken for a missing sign-in.
  expect(agentFix('grok', grok, "ACP session unavailable. Check the agent's normal login ← Internal error (-32603)")).toBeNull();
});

it('keeps own and shared sign-in and memory apart, using test folders only', async () => {
  const selected = await select({'Connect which': '1,1,1', 'studio-grok-2:': 'own', 'studio-grok-3:': 'own'});
  const homes = selected.slice(1).map(agent => agent.config.env!.GROK_HOME!);
  expect(selected[0]!.config.env).toBeUndefined();
  expect(new Set(homes).size).toBe(2);
  for (const home of homes) {
    expect((await stat(home)).mode & 0o777).toBe(0o700);
    expect(lines.join('\n')).toContain(`GROK_HOME=${quoteArgument(home)} ${quoteArgument(grok)} login`);
  }
  const {file} = await connect(selected); const config = loadAcpConfig(file);
  // Only the shared folder and the first own folder are signed in.
  for (const GROK_HOME of [shared, homes[0]!]) await promisify(execFile)(grok, ['login'], {env: {...process.env, GROK_HOME}});
  const out = await check(config);
  expect(out).toMatchObject({failed: 1, results: ['replied', 'replied', 'sign_in']});
  expect(out.output).toContain('Sign in to studio-grok-3 with GROK_HOME set to its folder');
  expect(out.output).not.toContain(homes[1]!);
  // A restart uses the same folders, and each sees only its own memory.
  await check(config);
  const seen = (await events()).filter(event => event.type === 'grok').map(({home, memory, args}) => ({home, memory, args}));
  const args = 'agent stdio';
  // Each check opens a work session and a separate advisor in that same test profile.
  expect(seen).toEqual(['', '++'].flatMap(memory => [shared, homes[0]].flatMap(home =>
    [{home, memory, args}, {home, memory:memory+'+', args}])));
});

it('keeps a shared folder chosen in the terminal when the background service starts without it', async () => {
  const chosen = join(root, 'chosen-home'); await mkdir(chosen);
  vi.stubEnv('GROK_HOME', chosen);
  const {file, claim} = await connect(await select());
  expect(JSON.stringify(claim)).not.toContain(chosen);
  expect(loadAcpConfig(file).agents[0]).toMatchObject({env: {GROK_HOME: chosen}, setup: {memory: 'shared'}});
  // A service has none of the terminal's variables: from here on Grok's default is the other folder.
  vi.stubEnv('GROK_HOME', undefined);
  for (const [folder, memory] of [[shared, 'other-test'], [chosen, 'selected-test']] as const) await writeFile(join(folder, 'memory'), memory);
  await promisify(execFile)(grok, ['login']);
  // Signed in only in the default folder: it says so instead of using that account.
  const out = await check(loadAcpConfig(file));
  expect(out.results).toEqual(['sign_in']);
  expect(out.output).toContain('Sign in to studio-grok with GROK_HOME set to its folder from acp.json');
  await promisify(execFile)(grok, ['login'], {env: {...process.env, GROK_HOME: chosen}});
  expect((await check(loadAcpConfig(file))).results).toEqual(['replied']);
  expect((await events()).filter(event => event.type === 'grok')).toMatchObject([{home: chosen, memory: 'selected-test'}, {home: chosen, memory: 'selected-test+'}]);
  expect(await readFile(join(shared, 'memory'), 'utf8')).toBe('other-test');
});

it('says when the server is too old for Grok Build, without changing the error for other agents', async () => {
  const refuse: typeof fetch = async () => Response.json({error: 'invalid_request'}, {status: 400});
  const selected = await select();
  const directory = await startSetup('https://example.invalid', 'Studio', selected, join(root, 'connections'));
  await expect(claimSetup(directory, refuse)).rejects.toThrow('older than this connector and does not know Grok Build');
  const {file} = await connect(selected), before = await readFile(file, 'utf8');
  await expect(extendConnection(file, selected, () => {}, undefined, refuse)).rejects.toThrow('does not know Grok Build');
  expect(await readFile(file, 'utf8')).toBe(before);
  const other = await startSetup('https://example.invalid', 'Studio', [{...selected[0]!, kind: 'custom'}], join(root, 'connections'));
  await expect(claimSetup(other, refuse)).rejects.toThrow('Pairing invalid_request (HTTP 400).');
});

/** A room turn on a signed-in fake Grok; `item` makes it a work turn that must submit a result. */
async function room(approvals: 'synauta' | 'terminal' = 'synauta') {
  await promisify(execFile)(grok, ['login']);
  const config = {...loadAcpConfig((await connect(await select())).file), approvals};
  executor = new AcpExecutor(config, deny); await executor.start();
  const id = config.agents[0]!.instanceId, itemId = randomUUID();
  const instance = RunnerInstance.parse({id, name: 'studio-grok', kind: 'agent', adapter: 'external-agent', providerRef: 'external', model: 'user-owned', executionTarget: 'runner:' + randomUUID(), enabled: true});
  return async (body: string, {answer, signal = new AbortController().signal, emit = async () => {}, item = false, guidance = [], stopAtQuestion}: {stopAtQuestion?: AbortController; answer?: StepAnswer; signal?: AbortSignal; emit?: (text: string) => Promise<void>; item?: boolean; guidance?: string[]} = {}) => {
    const messageId = randomUUID(), questions: StepQuestion[] = [], reports: unknown[] = [], results: TurnResultInput[] = [], delivered: string[] = [];
    const work = {lease: {runId: randomUUID(), fencingToken: 1, expiresAt: new Date(Date.now() + 45000).toISOString()}, instance, capabilities: executor!.capabilities(id), roomId: randomUUID(), participantId: randomUUID(), handle: 'grok', collaborative: true,
      deadlineAt: new Date(Date.now() + 3600000).toISOString(), limits: connectorLimits(RoomLimits.parse({})), features: ['work-status', 'step-approvals', 'dispatch', 'long-turns'],
      context: {participants: ['grok'], fromSeq: 1, uptoSeq: 1, triggerMessageId: messageId, roomTitle: 'Synthetic room', messages: [{id: messageId, seq: 1, author: 'Owner', body, late: false, attachments: []}], summary: null},
      ...item ? {task: {id: randomUUID(), rootId: randomUUID(), parentId: null, title: 'Make', depth: 0, work: {itemId, turnId: randomUUID(), title: 'Summarise the survey', playbook: 'make_and_review', stage: 'make', role: 'maker', round: 1, allowedResults: ['ready_for_review', 'blocked', 'question'], brief: 'Synthetic brief', acceptance: [], finishInstruction: null, notes: [], previous: [], carry: ''}}} : {},
      nativeSession: null, repositoryBindingId: null} as unknown as RemoteWork;
    const channel: TurnChannel = {activity: async () => {}, deadline: () => Date.now() + 3600000, guidance: () => guidance.map((text, n) => ({id: String(n), text})).filter(g => !delivered.includes(g.id)), delivered: async ids => { delivered.push(...ids); }};
    const result = await executor!.execute(work, signal, emit, async () => { throw new Error('No files'); }, async report => { reports.push(report); }, async () => false,
      answer ? async question => { questions.push(question); stopAtQuestion?.abort(); return answer; } : undefined, async value => { results.push(value); return null; }, channel);
    return {text: result.text, questions, reports, results, delivered};
  };
}

it('gives a structured result, passes on an approval and delivers guidance', async () => {
  const run = await room();
  expect((await run('fixture:submit', {item: true})).results).toMatchObject([{type: 'ready_for_review', summary: 'Synthetic work done'}]);
  expect((await run('fixture:permission', {answer: {status: 'selected', optionId: 'yes'}})).text).toBe('Allowed by user');
  // Grok ends its prompt when a step is declined: the turn goes on without the step instead of failing.
  for (const answer of [{status: 'selected', optionId: 'no'}, {status: 'expired', optionId: null}] as StepAnswer[]) {
    expect((await run('fixture:permission', {answer})).text.trim()).toBe('Went on without that step.');
  }
  // It is told which of the two it was: a refusal, or no answer.
  expect((await events()).filter(event => event.type === 'went-on').map(event => event.unanswered)).toEqual([false, true]);
  const guided = await run('fixture:guide', {item: true, guidance: ['Use the March results only.']});
  expect(guided.delivered).toHaveLength(1);
  expect((await events()).filter(event => event.type === 'guided').at(-1)!.content).toEqual(expect.arrayContaining([expect.stringContaining('Use the March results only.')]));
});

it('continues a long turn that stopped without a result, and stops when the owner stops it', async () => {
  const run = await room();
  expect((await run('fixture:noresult', {item: true})).results).toMatchObject([{summary: 'Finished after a reminder'}]);
  const stop = new AbortController();
  await expect(run('fixture:wait', {signal: stop.signal, emit: async () => { stop.abort(); }})).rejects.toThrow('ACP turn failed or cancelled');
  expect((await events()).filter(event => event.type === 'prompt' && String(event.input).includes('fixture:wait'))).toHaveLength(1);
  // The next turn starts a fresh process and works.
  expect((await run('Hello')).text).toBe('Public reply');
});

it.each(['fixture:grok-plan', 'fixture:grok-plan wrapped'])('asks the owner to approve the plan and starts only after a yes (%s)', async body => {
  const run = await room();
  const approved = await run(body, {answer: {status: 'selected', optionId: 'approve'}});
  expect(approved.questions).toMatchObject([{title: 'Approve the plan and start the work', detail: JSON.stringify({plan: '1. Read the brief\n2. Write the summary'}), options: [{optionId: 'approve', kind: 'allow_once'}, {optionId: 'revise', kind: 'reject_once'}]}]);
  expect(approved.text).toBe('Plan approved, work done.');
  for (const answer of [{status: 'selected', optionId: 'revise'}, {status: 'expired', optionId: null}, {status: 'selected', optionId: 'not-offered'}] as StepAnswer[]) {
    expect((await run(body, {answer})).text).toBe('Here is my plan; I did not start.');
  }
  expect((await events()).filter(event => event.type === 'grok-plan').map(event => (event.decision as {outcome: string}).outcome)).toEqual(['approved', 'cancelled', 'cancelled', 'cancelled']);
});

it('never approves a plan where nobody can answer, and says when a long plan is cut', async () => {
  const background = await room('terminal');
  const declined = await background('fixture:grok-plan');
  expect(declined.text).toBe('Here is my plan; I did not start.');
  expect(declined.reports).toMatchObject([{state: 'blocked'}]);
  await executor!.close();
  const long = await (await room())('fixture:grok-plan long', {answer: {status: 'selected', optionId: 'revise'}});
  expectCut(long.questions[0]!.detail, 'x'.repeat(5000));
});

/** The detail fits, is still whole JSON, and says exactly how much of the plan is missing. */
function expectCut(detail: string, whole: string) {
  expect(detail.length).toBeLessThanOrEqual(4000); expect(detail.length).toBeGreaterThan(3980);
  const [, start, missing] = /^([^]*)… \[(\d+) more characters are not shown\. Choose "Keep planning" to get a shorter plan\.\]$/.exec((JSON.parse(detail) as {plan: string}).plan)!;
  expect(whole.startsWith(start!)).toBe(true); expect(start!.length + Number(missing)).toBe(whole.length);
}

it('never hides that a plan with many quotes and line breaks is cut, and shows one that fits whole', async () => {
  const run = await room(), answer: StepAnswer = {status: 'selected', optionId: 'approve'};
  const plan = (rows: number) => '# Plan\n' + '["a","b"],\n'.repeat(rows) + 'Last step: publish the summary';
  for (const rows of [260, 300]) expectCut((await run(`fixture:grok-plan rows ${rows}`, {answer})).questions[0]!.detail, plan(rows));
  expect(JSON.parse((await run('fixture:grok-plan rows 200', {answer})).questions[0]!.detail)).toEqual({plan: plan(200)});
});

it('ends the turn when Grok keeps asking for a declined step, or when the owner stops it at the approval', async () => {
  const run = await room(), count = async () => (await events()).filter(event => event.type === 'went-on').length;
  await expect(run('fixture:permission insists', {answer: {status: 'selected', optionId: 'no'}})).rejects.toThrow('ACP turn failed or cancelled');
  expect(await count()).toBe(5);
  const stop = new AbortController();
  await expect(run('fixture:permission', {signal: stop.signal, answer: {status: 'cancelled', optionId: null} as StepAnswer, stopAtQuestion: stop})).rejects.toThrow('ACP turn failed or cancelled');
  expect(await count()).toBe(5);
});
