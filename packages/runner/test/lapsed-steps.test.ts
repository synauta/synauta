// SPDX-License-Identifier: AGPL-3.0-only
// The connector closes a request at the server when the agent's program no longer waits for the answer.
import {randomUUID} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect, it} from 'vitest';
import {RoomLimits, RunnerInstance, connectorLimits, type RemoteWork} from '@synauta/contracts';
import {RunnerClient, type Executor, type StepAnswer} from '../src/client.js';

const capabilities = {imageInput: false, fileInput: false, fileOutput: false, tools: false, nativeSessions: false, streaming: true, cancellation: true, usage: false, readOnlyEnforced: false};
const question = {requestKey: randomUUID(), title: 'git push', detail: '', options: [{optionId: 'yes', name: 'Allow once', kind: 'allow_once' as const}]};
/** `step` answers each call of the step routes. `withdraw`: the program stops waiting while its request is created. */
async function ask(step: (body: {lapsed?: boolean}, call: number) => Response, {withdraw = false, times = 1} = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'synauta-lapse-')), credentialFile = join(directory, 'credential'), message = randomUUID();
  await writeFile(credentialFile, 'a'.repeat(64), {mode: 0o600});
  const work: RemoteWork = {features: ['step-approvals'], lease: {runId: randomUUID(), fencingToken: 1, expiresAt: new Date(Date.now() + 45000).toISOString()}, instance: RunnerInstance.parse({id: randomUUID(), name: 'Synthetic agent', kind: 'agent', adapter: 'external-agent', providerRef: 'external', model: 'fixture', executionTarget: `runner:${randomUUID()}`, enabled: true}), capabilities, roomId: randomUUID(), participantId: randomUUID(), handle: 'agent', collaborative: false, deadlineAt: new Date(Date.now() + 60000).toISOString(), limits: connectorLimits(RoomLimits.parse({})),
    context: {fromSeq: 1, uptoSeq: 1, triggerMessageId: message, roomTitle: 'Fixture', messages: [{id: message, seq: 1, author: 'Owner', body: 'Test', late: false, attachments: []}], summary: null}, nativeSession: null, repositoryBindingId: null};
  const calls: {lapsed?: boolean}[] = [], answers: StepAnswer[] = [], gone = new AbortController();
  const executor: Executor = {capabilities: () => capabilities, execute: async (_w, _signal, _emit, _d, _r, _c, askOwner) => {
    for (let i = 0; i < times; i++) answers.push(await askOwner!(question, gone.signal));
    return {text: 'Done', files: [], nativeSession: null, resumed: false, usage: null, replyRequests: []};
  }};
  const fetcher: typeof fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith('/claim')) return Response.json({work, cancellations: []});
    if (path.includes('/step-approvals')) { const body = JSON.parse(String(init?.body)) as {lapsed?: boolean}; calls.push(body); if (withdraw || calls.length === 2) gone.abort(); return step(body, calls.length); }
    return Response.json({cancellations: [], leases: [], deadlines: [], guidance: []});
  };
  try { await new RunnerClient({server: 'http://127.0.0.1:1', credentialFile, stateDirectory: directory, instances: []}, executor, fetcher).once(); }
  finally { await rm(directory, {recursive: true, force: true}); }
  return {calls, answers};
}
const id = randomUUID(), state = (status: string, optionId: string | null = null) => Response.json({id, status, optionId});

it('closes a request whose program stopped waiting, also while it was being created', async () => {
  for (const withdraw of [true, false]) {
    const {calls, answers} = await ask(body => state(body.lapsed ? 'lapsed' : 'pending'), {withdraw});
    expect(answers).toEqual([{status: 'lapsed', optionId: null}]);
    expect(calls.at(-1)).toEqual({fencingToken: 1, lapsed: true}); expect(calls.filter(c => c.lapsed)).toHaveLength(1);
  }
});
it('never passes on an Allow that came after the program stopped waiting', async () => {
  const {calls, answers} = await ask(body => body.lapsed ? state('lapsed') : state('selected', 'yes'), {withdraw: true});
  expect(answers).toEqual([{status: 'lapsed', optionId: null}]); expect(calls.at(-1)).toMatchObject({lapsed: true});
});
it('goes on with an older server that refuses the report', async () => {
  const {answers} = await ask(body => body.lapsed ? Response.json({error: 'invalid_request'}, {status: 400}) : state('pending'), {withdraw: true});
  expect(answers).toEqual([{status: 'lapsed', optionId: null}]);
});
it('passes on the owner\'s answer without closing the request', async () => {
  const {calls, answers} = await ask(() => state('selected', 'yes'));
  expect(answers).toEqual([{status: 'selected', optionId: 'yes'}]); expect(calls).toHaveLength(1);
});
