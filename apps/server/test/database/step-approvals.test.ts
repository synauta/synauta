// SPDX-License-Identifier: AGPL-3.0-only
import {testSoftware} from './software.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { RoomStore } from '../../src/store.js';
import { RunnerStore } from '../../src/runner-store.js';
import { isRunnerRoute } from '../../src/runner-routes.js';
import { StepApprovals } from '../../src/step-approvals.js';
import { applyMigrations } from '../../src/database.js';
import { RunStreams } from '../../src/live.js';
const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8});
const caps = {imageInput: false, fileInput: false, fileOutput: false, tools: false, nativeSessions: false, streaming: true, cancellation: true, usage: true, readOnlyEnforced: false};
const options = [{optionId: 'yes', name: 'Allow once', kind: 'allow_once' as const}, {optionId: 'no', name: 'Reject', kind: 'reject_once' as const}];
let store: RoomStore, runners: RunnerStore, approvals: StepApprovals;
beforeAll(async () => { await applyMigrations(pool); });
beforeEach(async () => {
  const owner = (await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Step approvals',$1) RETURNING id", [randomUUID()])).rows[0]!;
  store = new RoomStore(pool, owner.id); runners = new RunnerStore(store, new RunStreams()); approvals = new StepApprovals(runners);
});
afterAll(async () => { await pool.end(); });
async function claimed(features: ('execution-timing' | 'step-approvals' | 'program-checks')[] = ['execution-timing', 'step-approvals']) {
  const runner = await runners.create('Agent computer');
  const instance = await store.createModel({name: 'External agent', kind: 'agent', adapter: 'external-agent', providerRef: 'local', model: 'synthetic', executionTarget: 'runner:' + runner.runner.id});
  await runners.register(runner.runner.id, {protocol: 'v1', software:testSoftware, features, instances: [{id: instance.id, capabilities: features.includes('program-checks') ? {...caps, permissionWaitSeconds:300, parallelAdvice:true} : caps}], repositoryBindings: []});
  const room = await store.createRoom({title: 'Approval room'});
  await store.addParticipant(room.id, {modelId: instance.id, handle: 'remote', displayName: 'Remote', position: 0});
  await store.postMessage(room.id, '@remote Write the file', 'start');
  const work = (await runners.claim(runner.runner.id, randomUUID())).work!;
  return {runnerId: runner.runner.id, room, runId: work.lease.runId, fence: work.lease.fencingToken};
}
const ask = (fence: number, title = 'Approve edit: /tmp/file.txt') => ({fencingToken: fence, requestKey: randomUUID(), title, detail: '{"path":"/tmp/file.txt"}', options});

describe('agent step approvals answered in Synauta', () => {
  it('keeps the measured wait and advice support on the run for the step card', async () => {
    const {runId} = await claimed(['execution-timing','step-approvals','program-checks']);
    const row = (await pool.query('SELECT runner_capabilities FROM runs WHERE id=$1', [runId])).rows[0];
    expect(row.runner_capabilities).toMatchObject({permissionWaitSeconds:300, parallelAdvice:true});
  });
  it('lets only the owner answer with one of the agent\'s own options, once, and records it in the room', async () => {
    const {runnerId, room, runId, fence} = await claimed();
    const input = ask(fence);
    const first = await approvals.request(runnerId, runId, input);
    expect(first.status).toBe('pending');
    expect((await approvals.request(runnerId, runId, input)).id).toBe(first.id);
    // A newer question replaces an unanswered older one: the connector gave up on it.
    const replaced = await approvals.request(runnerId, runId, ask(fence, 'Abandoned step'));
    expect(await approvals.state(runnerId, runId, first.id, fence)).toEqual({id: first.id, status: 'cancelled', optionId: null});
    await expect(approvals.decide(first.id, 'yes')).rejects.toMatchObject({code: 'step_approval_closed'});
    const again = await approvals.request(runnerId, runId, ask(fence));
    expect(await approvals.state(runnerId, runId, replaced.id, fence)).toMatchObject({status: 'cancelled'});
    const pending = await approvals.pending(room.id);
    expect(pending).toEqual([expect.objectContaining({id: again.id, agentName: 'Remote', roomTitle: 'Approval room', title: ask(fence).title, detail: input.detail, options})]);
    expect(await approvals.pending()).toHaveLength(1);
    await expect(approvals.decide(again.id, 'always')).rejects.toMatchObject({code: 'step_approval_option_unknown'});
    expect((await approvals.decide(again.id, 'yes')).status).toBe('selected');
    expect(await approvals.state(runnerId, runId, again.id, fence)).toEqual({id: again.id, status: 'selected', optionId: 'yes'});
    await expect(approvals.decide(again.id, 'no')).rejects.toMatchObject({code: 'step_approval_closed'});
    expect(await approvals.pending(room.id)).toEqual([]);
    const notes = (await store.history(room.id)).messages.filter(m => m.authorKind === 'system' && m.body.includes('You answered'));
    expect(notes.map(m => m.body)).toEqual(['Remote asked: Approve edit: /tmp/file.txt. You answered: Allow once.']);
    expect(notes[0]!.body).not.toContain('{"path"');
  });
  it('refuses connections that did not choose Synauta approvals, and stale leases', async () => {
    const legacy = await claimed(['execution-timing']);
    await expect(approvals.request(legacy.runnerId, legacy.runId, ask(legacy.fence))).rejects.toMatchObject({code: 'feature_not_negotiated'});
    const {runnerId, runId, fence} = await claimed();
    await expect(approvals.request(runnerId, runId, ask(fence + 1))).rejects.toMatchObject({code: 'stale_lease'});
    const other = await runners.create('Other computer');
    await expect(approvals.request(other.runner.id, runId, ask(fence))).rejects.toMatchObject({code: 'stale_lease'});
  });
  it('ends a request when its run is stopped or its time runs out', async () => {
    const stopped = await claimed();
    const a = await approvals.request(stopped.runnerId, stopped.runId, ask(stopped.fence));
    await store.stopRun(stopped.runId);
    expect((await approvals.state(stopped.runnerId, stopped.runId, a.id, stopped.fence)).status).toBe('cancelled');
    await expect(approvals.decide(a.id, 'yes')).rejects.toMatchObject({code: 'step_approval_closed'});
    const late = await claimed();
    const b = await approvals.request(late.runnerId, late.runId, ask(late.fence));
    await pool.query("UPDATE step_approvals SET expires_at=now()-interval '1 second' WHERE id=$1", [b.id]);
    expect(await approvals.pending(late.room.id)).toEqual([]);
    expect((await approvals.state(late.runnerId, late.runId, b.id, late.fence)).status).toBe('expired');
  });
  it('opens only the two connector routes to machine credentials', () => {
    const id = randomUUID();
    expect(isRunnerRoute('POST', `/v1/runs/${id}/step-approvals`)).toBe(true);
    expect(isRunnerRoute('POST', `/v1/runs/${id}/step-approvals/${randomUUID()}`)).toBe(true);
    expect(isRunnerRoute('GET', '/v1/step-approvals')).toBe(false);
    expect(isRunnerRoute('POST', `/v1/step-approvals/${id}/decide`)).toBe(false);
  });
});
