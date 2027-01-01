// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.2: a real agent process that exits during a turn is reported by its exit code, while a
// process the connector has to end (a live child whose transport closed) is not.
import {afterEach, beforeEach, expect, it} from 'vitest';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {RunnerInstance, RoomLimits, connectorLimits, type RemoteWork} from '@synauta/contracts';
import {classifyFailure} from '@synauta/runner';
import {AcpExecutor} from '../dist/adapter.js';
import type {AcpConfig} from '../dist/config.js';
import type {PermissionHandler} from '../src/permissions.js';

let root: string; let executor: AcpExecutor; let instance: ReturnType<typeof RunnerInstance.parse>;
const deny: PermissionHandler = async () => ({outcome: {outcome: 'cancelled'}});
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'synauta-acp-exit-'));
  instance = RunnerInstance.parse({id: randomUUID(), name: 'Synthetic external agent', kind: 'agent', adapter: 'external-agent', providerRef: 'external', model: 'user-owned', executionTarget: 'runner:' + randomUUID(), enabled: true});
  const config: AcpConfig = {connection: {server: 'http://127.0.0.1:18790', credentialFile: join(root, 'credential'), stateDirectory: join(root, 'state'), instances: [{id: instance.id}]},
    agents: [{instanceId: instance.id, command: process.execPath, args: [fileURLToPath(new URL('./fixture.mjs', import.meta.url)), join(root, 'events.jsonl')], cwd: root}]};
  executor = new AcpExecutor(config, deny); await executor.start();
});
afterEach(async () => { await executor.close(); await rm(root, {recursive: true, force: true}); });
function work(body: string): RemoteWork {
  const messageId = randomUUID();
  return {lease: {runId: randomUUID(), fencingToken: 1, expiresAt: new Date(Date.now() + 45000).toISOString()}, instance, capabilities: executor.capabilities(instance.id), roomId: randomUUID(), participantId: randomUUID(), handle: 'agent', collaborative: true, deadlineAt: new Date(Date.now() + 60000).toISOString(), limits: connectorLimits(RoomLimits.parse({})), context: {participants: ['agent'], fromSeq: 1, uptoSeq: 1, triggerMessageId: messageId, roomTitle: 'Synthetic room', messages: [{id: messageId, seq: 1, author: 'Owner', body, late: false, attachments: []}], summary: null}, nativeSession: null, repositoryBindingId: null};
}
const noFiles = async () => { throw new Error('Unexpected file request'); };
const failure = async (body: string, signal = new AbortController().signal) => {
  try { await executor.execute(work(body), signal, async () => {}, noFiles); } catch (error) { return error; }
  throw new Error('The turn did not fail');
};

it('reports an agent process that exits on its own with its exit code, every time', async () => {
  for (let n = 0; n < 6; n++) expect(classifyFailure(await failure('fixture:exit37'))).toEqual({code: 'agent_exited', exitCode: 37});
}, 60000);

it.each(['fixture:exit-model', 'fixture:exit-json'])('reports an unsupported model instead of just the process exit (%s)', async body => {
  const error = await failure(body);
  expect(classifyFailure(error)).toEqual({code: 'unsupported_model'});
  expect(String(error)).not.toContain('PRIVATE_DIAGNOSTIC');
});

it('does not report a live agent whose transport closed as exited; the connector ends it', async () => {
  const error = await failure('fixture:close-transport');
  expect(classifyFailure(error)?.code).not.toBe('agent_exited');
  const closing = (await readFile(join(root, 'events.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as {type: string; pid?: number}).find(e => e.type === 'closing')!;
  // The connector ended the process after the bounded wait.
  await expect.poll(() => { try { process.kill(closing.pid!, 0); return false; } catch { return true; } }, {timeout: 10000}).toBe(true);
}, 30000);

it('does not report an exit after the turn was cancelled', async () => {
  const controller = new AbortController(); controller.abort('server_cancelled');
  const error = await failure('fixture:exit37', controller.signal);
  // The adapter itself does not call it an agent exit, and the client reports nothing for a cancellation.
  expect(classifyFailure(error)?.code).not.toBe('agent_exited');
  expect(classifyFailure(error, 'server_cancelled')).toBeNull();
}, 30000);
