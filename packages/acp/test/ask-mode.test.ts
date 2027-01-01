// SPDX-License-Identifier: AGPL-3.0-only
// S046-17: a work item's session starts in the mode in which its program asks, and only ever gets stricter.
import {randomUUID} from 'node:crypto';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterEach, beforeEach, expect, it} from 'vitest';
import type {RemoteWork, WorkReportInput} from '@synauta/contracts';
import {AcpExecutor, UNCONFIRMED} from '../dist/adapter.js';
import type {AcpConfig} from '../dist/config.js';

let root: string, executor: AcpExecutor | undefined;
const id = randomUUID(), itemId = randomUUID();
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'ask-mode-')); });
afterEach(async () => { await executor?.close(); await rm(root, {recursive: true, force: true}); });

async function turn(kind: 'claude' | 'codex' | 'hermes' | 'custom', flags: string[], approvals: 'synauta' | 'terminal' = 'synauta', item = true) {
  const config: AcpConfig = {connection: {instances: [{id, name: 'Example', capabilities: {}}], stateDirectory: join(root, 'state')} as unknown as AcpConfig['connection'], approvals,
    agents: [{instanceId: id, command: process.execPath, args: [fileURLToPath(new URL('./fixture.mjs', import.meta.url)), join(root, 'events.jsonl'), ...flags], cwd: root, setup: {kind, name: 'Example', memory: 'shared'}}]};
  executor = new AcpExecutor(config, async () => ({outcome: {outcome: 'cancelled'}}));
  await executor.start();
  const message = {id: randomUUID(), seq: 1, author: 'Owner', body: 'hello', late: false, attachments: []};
  const work = {lease: {runId: randomUUID()}, instance: {id, name: 'Example'}, handle: 'example', roomId: 'room', participantId: 'seat', collaborative: false, deadlineAt: new Date(Date.now() + 30000).toISOString(),
    features: ['work-status', 'dispatch'], context: {roomTitle: 'Example', participants: [], summary: null, messages: [message], uptoSeq: 1, triggerMessageId: message.id, rules: null},
    ...item ? {task: {id: randomUUID(), rootId: randomUUID(), parentId: null, title: 'Example', depth: 0, work: {itemId, turnId: randomUUID(), title: 'Example', playbook: 'make_and_review', stage: 'make', role: 'maker', round: 1,
      allowedResults: ['ready_for_review'], brief: 'Example', acceptance: [], finishInstruction: null, notes: [], previous: [], carry: ''}}} : {}} as unknown as RemoteWork;
  const reports: WorkReportInput[] = [];
  await executor.execute(work, new AbortController().signal, async () => {}, async () => new Uint8Array(), async report => { reports.push(report); });
  await executor.close();
  const events = (await readFile(join(root, 'events.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
  return {chosen: events.filter(e => e.type === 'mode').map(e => `${e.option}:${e.value}`), session: events.filter(e => e.type === 'session').at(-1)!, unconfirmed: reports.some(r => r.summary === UNCONFIRMED)};
}

it.each([['claude', 'mode:auto', 'mode:default'], ['claude', 'mode:bypassPermissions', 'mode:default'], ['codex', 'mode:agent', 'mode:read-only'], ['codex', 'mode:workspace-write', 'mode:read-only'],
  ['hermes', 'edit_approval_policy:session', 'edit_approval_policy:ask']] as const)('puts a looser %s session (%s) in its asking mode', async (kind, from, to) => {
  const result = await turn(kind, ['--mode=' + from]);
  expect(result).toMatchObject({chosen: [to], unconfirmed: false});
  expect(JSON.stringify(result.session.meta ?? null)).toBe(kind === 'claude' ? '{"claudeCode":{"options":{"settings":{"permissions":{"ask":["Bash","Read","Edit"]}}}}}' : 'null');
});
it.each(['--resume', '--load'])('does the same when the session is reopened (%s)', async flag => {
  await turn('claude', [flag, '--mode=mode:auto']);
  const again = await turn('claude', [flag, '--mode=mode:auto']);
  expect(again).toMatchObject({chosen: ['mode:default', 'mode:default'], unconfirmed: false, session: {method: flag === '--resume' ? 'session/resume' : 'session/load', meta: {claudeCode: {}}}});
});
it.each([['claude', ['--mode=mode:plan'], true], ['codex', ['--mode=mode:permission-profile:strict'], true], ['codex', ['--mode=mode:read-only'], false], ['claude', [], true], ['custom', ['--mode=mode:auto'], false]] as const)(
  'never changes another mode of %s (%s), and says when asking is not confirmed', async (kind, flags, unconfirmed) => {
    expect(await turn(kind, [...flags])).toMatchObject({chosen: [], unconfirmed});
  });
it('says so when the program keeps its looser mode', async () => {
  expect(await turn('codex', ['--mode=mode:agent', '--keeps-mode'])).toMatchObject({chosen: ['mode:read-only'], unconfirmed: true});
});
it('leaves a session alone that is no work item or is answered in the terminal', async () => {
  expect((await turn('claude', ['--mode=mode:auto'], 'synauta', false)).chosen).toEqual([]);
  const terminal = await turn('claude', ['--mode=mode:auto'], 'terminal');
  expect(terminal).toMatchObject({chosen: [], unconfirmed: false});
  expect(terminal.session.meta).toBeUndefined();
});
