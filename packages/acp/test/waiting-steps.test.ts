// SPDX-License-Identifier: AGPL-3.0-only
// A permission request that nobody answered closes when the agent's program cancels it or goes on without an answer.
import {randomUUID} from 'node:crypto';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterEach, beforeEach, expect, it} from 'vitest';
import {RoomLimits, RunnerInstance, connectorLimits, type RemoteWork} from '@synauta/contracts';
import type {StepAnswer} from '@synauta/runner';
import {AcpExecutor} from '../dist/adapter.js';
import {LATE_TEXT_MS, wentOn, type WaitingStep} from '../src/waiting-steps.js';

let root: string, executor: AcpExecutor, instance: ReturnType<typeof RunnerInstance.parse>;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'synauta-lapsed-'));
  instance = RunnerInstance.parse({id: randomUUID(), name: 'Synthetic agent', kind: 'agent', adapter: 'external-agent', providerRef: 'external', model: 'user-owned', executionTarget: 'runner:' + randomUUID(), enabled: true});
  executor = new AcpExecutor({approvals: 'synauta', connection: {server: 'http://127.0.0.1:18790', credentialFile: join(root, 'credential'), stateDirectory: join(root, 'state'), instances: [{id: instance.id}]},
    agents: [{instanceId: instance.id, command: process.execPath, args: [fileURLToPath(new URL('./fixture.mjs', import.meta.url)), join(root, 'events.jsonl')], cwd: root}]}, async () => ({outcome: {outcome: 'cancelled'}}));
  await executor.start();
});
afterEach(async () => { await executor.close(); await rm(root, {recursive: true, force: true}); });

/** One turn. The owner answers Allow after `allowAfter`, or never. */
async function run(mode: string, {allowAfter, stop}: {allowAfter?: number; stop?: AbortController} = {}) {
  const id = randomUUID(), reports: {state: string; summary: string}[] = [], answers: StepAnswer[] = [];
  const work: RemoteWork = {lease: {runId: randomUUID(), fencingToken: 1, expiresAt: new Date(Date.now() + 45000).toISOString()}, instance, capabilities: executor.capabilities(instance.id), roomId: randomUUID(), participantId: randomUUID(), handle: 'agent', collaborative: true,
    deadlineAt: new Date(Date.now() + 60000).toISOString(), limits: connectorLimits(RoomLimits.parse({})), features: ['work-status', 'step-approvals'], context: {participants: ['agent'], fromSeq: 1, uptoSeq: 1, triggerMessageId: id, roomTitle: 'Synthetic room', messages: [{id, seq: 1, author: 'Owner', body: 'fixture:unanswered ' + mode, late: false, attachments: []}], summary: null}, nativeSession: null, repositoryBindingId: null};
  const signal = (stop ?? new AbortController()).signal;
  const result = await executor.execute(work, signal, async () => {}, async () => { throw new Error('No files'); }, async report => { reports.push(report as never); }, async () => false, (_question, gone) => new Promise(resolve => {
    const done = (answer: StepAnswer) => { answers.push(answer); resolve(answer); };
    gone.addEventListener('abort', () => done({status: signal.aborted ? 'cancelled' : 'lapsed', optionId: null}), {once: true});
    if (allowAfter !== undefined) setTimeout(() => done({status: 'selected', optionId: 'yes'}), allowAfter);
    if (stop) setTimeout(() => stop.abort(), 50);
  })).catch((error: unknown) => error as Error);
  const events = (await readFile(join(root, 'events.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
  return {result, reports, answers, decision: events.find(e => e.type === 'unanswered')?.decision};
}

it.each(['cancel', 'failed', 'text', 'thought', 'end'])('closes the request as unanswered when the program goes on: %s', async mode => {
  const {result, answers, reports} = await run(mode);
  expect(result).toMatchObject({text: expect.stringContaining('Went on')});
  expect(answers).toEqual([{status: 'lapsed', optionId: null}]);
  expect(reports.at(-1)).toEqual({state: 'working', summary: 'The agent stopped waiting before anybody answered, so the step was not done.'});
  expect(JSON.stringify(reports)).not.toMatch(/declined|refused/i);
});
it('keeps waiting while another tool runs beside the step, and passes on the later Allow', async () => {
  const {answers, decision} = await run('beside', {allowAfter: 400});
  expect(answers).toEqual([{status: 'selected', optionId: 'yes'}]);
  expect(decision).toEqual({outcome: {outcome: 'selected', optionId: 'yes'}});
});
it('does not call a stopped turn unanswered', async () => {
  const {result, answers, reports} = await run('beside', {stop: new AbortController()});
  expect(result).toBeInstanceOf(Error);
  expect(answers).toEqual([{status: 'cancelled', optionId: null}]);
  expect(reports.some(r => r.summary.includes('stopped waiting'))).toBe(false);
});
it('tells late text and other tools from going on', () => {
  const step: WaitingStep = {toolCallId: 'a', since: 0, gone: new AbortController()}, text = {sessionUpdate: 'agent_message_chunk' as const, content: {type: 'text' as const, text: 'x'}};
  expect(wentOn(text, step, null, LATE_TEXT_MS)).toBe(false);
  expect(wentOn(text, step, null, LATE_TEXT_MS + 1)).toBe(true);
  const tool = (toolCallId: string, status: 'in_progress' | 'completed' | 'failed') => ({sessionUpdate: 'tool_call_update' as const, toolCallId, status});
  expect(wentOn(tool('a', 'in_progress'), step, null, 60000)).toBe(false);
  expect(wentOn(tool('a', 'failed'), step, null, 1)).toBe(true);
  expect(wentOn(tool('b', 'completed'), step, null, 600000)).toBe(false);
  // A program whose own waiting time is known: after it, any tool shows that it went on.
  expect(wentOn(tool('b', 'completed'), step, 300, 299000)).toBe(false);
  expect(wentOn(tool('b', 'completed'), step, 300, 300000)).toBe(true);
});
