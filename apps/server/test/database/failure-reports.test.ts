// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.2: connector failure reports are kept with the run's lease, survive connector exit and lease
// expiry, reach the room as reasons Synauta words itself, and are rejected when stale or malformed.
import {testSoftware} from './software.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { CompletePost, EventPost } from '@synauta/contracts';
import { RoomStore } from '../../src/store.js';
import { RunnerStore } from '../../src/runner-store.js';
import { applyMigrations } from '../../src/database.js';
import { RunStreams } from '../../src/live.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 12});
const caps = {imageInput: false, fileInput: false, fileOutput: false, tools: false, nativeSessions: false, streaming: true, cancellation: true, usage: true, readOnlyEnforced: false};
// Synthetic turn content: the room message the agent was asked to work on.
// It includes uppercase words that look like system names (review round 2).
const turnText = 'Summarize the secret plan for project Falcon EMBARGOFRIDAY SIGNOFF';
const leaked = /Falcon|EMBARGOFRIDAY|SIGNOFF/;
let store: RoomStore;
let runners: RunnerStore;
beforeAll(async () => { await applyMigrations(pool); });
beforeEach(async () => {
  const owner = (await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Failure report test',$1) RETURNING id", [randomUUID()])).rows[0]!;
  store = new RoomStore(pool, owner.id);
  runners = new RunnerStore(store, new RunStreams());
});
afterAll(async () => { await pool.end(); });

type Report = {code: string; exitCode?: number; signal?: string; errno?: string};
async function setup(features: string[] = ['execution-timing', 'failure-reports']) {
  const runner = await runners.create('Test runner');
  const instance = await store.createModel({name: 'External agent', kind: 'agent', adapter: 'external-agent', providerRef: 'local', model: 'synthetic', executionTarget: 'runner:' + runner.runner.id});
  await runners.register(runner.runner.id, {protocol: 'v1', software:testSoftware, features: features as never, instances: [{id: instance.id, capabilities: caps}], repositoryBindings: []});
  const room = await store.createRoom({title: 'Failure room'});
  await store.addParticipant(room.id, {modelId: instance.id, handle: 'remote', displayName: 'Remote', position: 0});
  await store.postMessage(room.id, `@remote ${turnText}`, 'start');
  const requestId = randomUUID();
  const work = (await runners.claim(runner.runner.id, requestId)).work!;
  const sequence = async (runId: string) => Number((await pool.query('SELECT runner_event_seq FROM runs WHERE id=$1', [runId])).rows[0]!.runner_event_seq) + 1;
  // Sends a report through the contract, as the HTTP route does.
  const report = async (value: Report, fence = work.lease.fencingToken, runId = work.lease.runId) =>
    runners.event(runner.runner.id, EventPost.parse({runId, fencingToken: fence, sequence: await sequence(runId), event: {type: 'failure_report', report: value}}));
  // Sends anything, skipping the contract: the server must refuse it on its own.
  const raw = async (value: unknown) =>
    runners.event(runner.runner.id, {runId: work.lease.runId, fencingToken: work.lease.fencingToken, sequence: await sequence(work.lease.runId), event: {type: 'failure_report', report: value}} as never);
  return {runner, room, work, requestId, report, raw, instance};
}
const expire = (runId: string) => pool.query("UPDATE runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [runId]);
const stored = async (runId: string) => (await pool.query('SELECT failure_report FROM runs WHERE id=$1', [runId])).rows[0]!.failure_report as Report | null;
const lastMessage = async (roomId: string) => (await store.history(roomId)).messages.at(-1)!.body;
/** Everything a run exposes or keeps that a report could reach: the row, its events, the room and the API view. */
async function everything(runId: string, roomId: string) {
  const row = (await pool.query('SELECT failure_report,error_code FROM runs WHERE id=$1', [runId])).rows[0];
  const events = (await pool.query('SELECT payload FROM run_events WHERE run_id=$1', [runId])).rows;
  const messages = (await store.history(roomId)).messages.filter(m => m.authorKind === 'system');
  return JSON.stringify({row, events, messages, runs: await store.listRuns(roomId)});
}

describe('connector failure reports', () => {
  it('shows an explicit failure with the code and the reason Synauta words, not the agent\'s error text', async () => {
    const {runner, room, work, report} = await setup();
    await report({code: 'agent_rate_limited'});
    await runners.complete(runner.runner.id, CompletePost.parse({runId: work.lease.runId, fencingToken: work.lease.fencingToken, status: 'failed', errorCode: 'adapter_failed',
      errorDetail: `Error: ${turnText} failed`, failure: {code: 'agent_auth_required'}}));
    expect(await lastMessage(room.id)).toBe('Run stopped: adapter_failed. Last report from the connector: Agent needs a sign\\-in on its computer (agent\\_auth\\_required): Agent reports that it needs a sign\\-in on its computer');
    const run = (await store.listRuns(room.id))[0]!;
    expect(run.status).toBe('failed');
    // The completion's report is the latest; it replaced the earlier event.
    expect(run.failureReport).toMatchObject({code: 'agent_auth_required', reason: 'Agent reports that it needs a sign-in on its computer'});
    const events = (await pool.query("SELECT type,payload FROM run_events WHERE run_id=$1 AND type IN ('failure_report','failed')", [work.lease.runId])).rows;
    expect(events).toEqual(expect.arrayContaining([{type: 'failure_report', payload: {code: 'agent_rate_limited'}}, {type: 'failed', payload: {code: 'adapter_failed', failureCode: 'agent_auth_required'}}]));
    expect(await everything(work.lease.runId, room.id)).not.toMatch(leaked);
  });

  it('keeps the last report through abrupt connector loss and lease expiry', async () => {
    const {room, work, report} = await setup();
    await report({code: 'server_unreachable'});
    await report({code: 'agent_exited', exitCode: 137});
    // The connector exits without completing; the lease runs out.
    await expire(work.lease.runId);
    expect(await store.recoverExpired()).toBe(1);
    const body = await lastMessage(room.id);
    expect(body).toContain('Connection lease expired. Last report from the connector: Agent process exited (agent\\_exited): Agent process exited with code 137 during the turn');
    expect(body).toContain('No terminal acknowledgement was received.');
    const run = (await store.listRuns(room.id))[0]!;
    expect(run).toMatchObject({status: 'interrupted', errorCode: 'lease_expired', failureReport: {code: 'agent_exited', reason: 'Agent process exited with code 137 during the turn'}});
    const interrupted = (await pool.query("SELECT payload FROM run_events WHERE run_id=$1 AND type='interrupted'", [work.lease.runId])).rows[0]!.payload;
    expect(interrupted).toEqual({code: 'lease_expired', failureCode: 'agent_exited'});
  });

  it('says when no reason was received', async () => {
    const {room, work} = await setup();
    await expire(work.lease.runId);
    await store.recoverExpired();
    expect(await lastMessage(room.id)).toBe('Connection lease expired. The connector did not report a reason before it stopped. No terminal acknowledgement was received. The external agent outcome is unknown; check it before an explicit retry.');
    expect((await store.listRuns(room.id))[0]!.failureReport).toBeNull();
  });

  it('never keeps or shows turn content sent as a report, through the event or the completion', async () => {
    const {runner, room, work, report, raw} = await setup();
    await report({code: 'agent_exited', exitCode: 1});
    // Through the contract, text is not a report at all.
    expect(() => EventPost.parse({runId: work.lease.runId, fencingToken: work.lease.fencingToken, sequence: 9, event: {type: 'failure_report', report: {code: 'other', reason: turnText}}})).toThrow();
    expect(() => CompletePost.parse({runId: work.lease.runId, fencingToken: work.lease.fencingToken, status: 'failed', failure: {code: 'other', reason: turnText}})).toThrow();
    // Skipping the contract, the server refuses it on its own and keeps the earlier report.
    for (const value of [{code: 'other', reason: turnText}, {code: 'agent_exited', signal: turnText}, {code: 'agent_start_failed', errno: turnText}, {code: turnText},
      {code: 'agent_start_failed', errno: 'EMBARGOFRIDAY'}, {code: 'resource_exhausted', errno: 'EMBARGOFRIDAY'}, {code: 'agent_exited', signal: 'SIGNOFF'}, {code: 'agent_exited', exitCode: 1, signal: 'SIGKILL'}])
      await expect(raw(value), JSON.stringify(value)).rejects.toMatchObject({code: 'invalid_failure_report'});
    // Through the contract, the same look-alike names are not reports either.
    for (const value of [{code: 'agent_start_failed', errno: 'EMBARGOFRIDAY'}, {code: 'agent_exited', signal: 'SIGNOFF'}])
      expect(() => CompletePost.parse({runId: work.lease.runId, fencingToken: work.lease.fencingToken, status: 'failed', failure: value})).toThrow();
    expect(await stored(work.lease.runId)).toEqual({code: 'agent_exited', exitCode: 1});
    // A completion carrying text in its report is completed without keeping it.
    await runners.complete(runner.runner.id, {...CompletePost.parse({runId: work.lease.runId, fencingToken: work.lease.fencingToken, status: 'failed', errorCode: 'adapter_failed', errorDetail: 'Falcon'}), failure: {code: 'agent_exited', signal: 'SIGNOFF'}} as never);
    expect(await stored(work.lease.runId)).toEqual({code: 'agent_exited', exitCode: 1});
    expect(await everything(work.lease.runId, room.id)).not.toMatch(leaked);
    expect(await lastMessage(room.id)).toContain('Agent process exited with code 1 during the turn');
  });

  it('rejects stale reports: wrong fence, after the lease expired, after completion, and from a retried run', async () => {
    const {runner, room, work, report} = await setup();
    await report({code: 'agent_exited', exitCode: 1});
    await expect(report({code: 'other'}, work.lease.fencingToken + 1)).rejects.toMatchObject({code: 'stale_lease'});
    await expire(work.lease.runId);
    await expect(report({code: 'other'})).rejects.toMatchObject({code: 'stale_lease'});
    await store.recoverExpired();
    await expect(report({code: 'other'})).rejects.toMatchObject({code: 'stale_lease'});
    expect(await stored(work.lease.runId)).toEqual({code: 'agent_exited', exitCode: 1});
    // The connector acknowledges that the interrupted run has stopped, which frees its capacity.
    await pool.query("UPDATE execution_allocations SET released_at=now(),resolution='connector_quiescent_acknowledgement' WHERE run_id=$1", [work.lease.runId]);
    await store.retry(work.lease.runId, randomUUID());
    const next = (await runners.claim(runner.runner.id, randomUUID())).work!;
    expect(next.lease.runId).not.toBe(work.lease.runId);
    expect(await stored(next.lease.runId)).toBeNull();
    // The old lease still cannot report into its own run, and its report does not carry over to the retry.
    await expect(report({code: 'other'})).rejects.toMatchObject({code: 'stale_lease'});
    expect((await store.listRuns(room.id)).find(r => r.id === next.lease.runId)!.failureReport).toBeNull();
    // After a completion the run is closed for reports.
    await runners.complete(runner.runner.id, CompletePost.parse({runId: next.lease.runId, fencingToken: next.lease.fencingToken, status: 'succeeded', text: 'Done'}));
    await expect(report({code: 'other'}, next.lease.fencingToken, next.lease.runId)).rejects.toMatchObject({code: 'stale_lease'});
    expect(await stored(next.lease.runId)).toBeNull();
  });

  it('rejects malformed reports', async () => {
    const {work, raw} = await setup();
    const post = (report: unknown) => EventPost.parse({runId: work.lease.runId, fencingToken: work.lease.fencingToken, sequence: 1, event: {type: 'failure_report', report}});
    for (const bad of [{code: 'not_documented'}, {code: 'other', extra: true}, {code: 'other', exitCode: 1}, {code: 'agent_exited', exitCode: 1.5}, {code: 'agent_exited', signal: 'kill'}, {code: 'agent_start_failed', errno: 'x'}, {}, null, 'agent_exited'])
      expect(() => post(bad), JSON.stringify(bad)).toThrow();
    for (const bad of [{code: 'not_documented'}, {code: 'other', exitCode: 1}, null, 'agent_exited', {code: 'agent_exited', exitCode: 1, extra: '<img src=x onerror=alert(1)>'}])
      await expect(raw(bad), JSON.stringify(bad)).rejects.toMatchObject({code: 'invalid_failure_report'});
    expect(await stored(work.lease.runId)).toBeNull();
  });

  it('refuses reports when the feature was not negotiated, and caps reports per run', async () => {
    const old = await setup(['execution-timing']);
    await expect(old.report({code: 'other'})).rejects.toMatchObject({code: 'feature_not_negotiated'});
    await expect(runners.complete(old.runner.runner.id, CompletePost.parse({runId: old.work.lease.runId, fencingToken: old.work.lease.fencingToken, status: 'failed', failure: {code: 'other'}}))).rejects.toMatchObject({code: 'feature_not_negotiated'});
    const {work, report} = await setup();
    for (let n = 0; n < 20; n++) await report({code: 'agent_exited', exitCode: n});
    // Beyond the cap the sequence is consumed but nothing changes.
    await report({code: 'other'});
    expect(await stored(work.lease.runId)).toEqual({code: 'agent_exited', exitCode: 19});
  });

  it('handles reconnect races: a replayed claim keeps reporting, and a report racing lease expiry is either kept or rejected whole', async () => {
    const {runner, room, work, requestId, report, instance} = await setup();
    // The connector lost the claim reply and reconnects: it re-registers and replays the claim, which keeps the same lease.
    await runners.register(runner.runner.id, {protocol: 'v1', software:testSoftware, features: ['execution-timing', 'failure-reports'], instances: [{id: instance.id, capabilities: caps}], repositoryBindings: []});
    const replay = (await runners.claim(runner.runner.id, requestId, true)).work!;
    expect(replay.lease).toMatchObject({runId: work.lease.runId, fencingToken: work.lease.fencingToken});
    await report({code: 'connector_stopping'});
    // Two reports in flight at once: sequence order decides; the later one is the latest.
    await Promise.all([report({code: 'agent_exited', exitCode: 1}), report({code: 'agent_exited', signal: 'SIGKILL'})]).catch(() => undefined);
    const afterBoth = (await stored(work.lease.runId))!;
    expect([{code: 'agent_exited', exitCode: 1}, {code: 'agent_exited', signal: 'SIGKILL'}]).toContainEqual(afterBoth);
    // A report racing lease expiry: the expiry holds the run's lock first, so the report waits and is then refused.
    const locker = await pool.connect();
    try {
      await locker.query('BEGIN');
      await locker.query('SELECT 1 FROM runs WHERE id=$1 FOR UPDATE', [work.lease.runId]);
      const racing = report({code: 'resource_exhausted'});
      await new Promise(resolve => setTimeout(resolve, 150));
      await locker.query("UPDATE runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [work.lease.runId]);
      await locker.query('COMMIT');
      await expect(racing).rejects.toMatchObject({code: 'stale_lease'});
    } finally { locker.release(); }
    // Recovery and a late report run concurrently: the room shows exactly the report kept before expiry.
    const [count] = await Promise.all([store.recoverExpired(), report({code: 'other'}).catch(error => error)]);
    expect(count).toBe(1);
    expect(await stored(work.lease.runId)).toEqual(afterBoth);
    expect(await lastMessage(room.id)).toContain('Agent process exited (agent\\_exited): ');
  });

  it('refuses a report or completion that waited for the run while its lease ran out naturally', async () => {
    for (const late of ['event', 'completion'] as const) {
      const {runner, room, work, report} = await setup();
      await report({code: 'agent_exited', exitCode: 3});
      // The lease runs out on its own one second from now; nothing changes the row while the request waits.
      await pool.query("UPDATE runs SET lease_expires_at=clock_timestamp()+interval '1 second' WHERE id=$1", [work.lease.runId]);
      const locker = await pool.connect();
      let waiting: Promise<unknown>;
      try {
        await locker.query('BEGIN');
        await locker.query('SELECT 1 FROM runs WHERE id=$1 FOR UPDATE', [work.lease.runId]);
        waiting = late === 'event' ? report({code: 'connector_stopping'})
          : runners.complete(runner.runner.id, CompletePost.parse({runId: work.lease.runId, fencingToken: work.lease.fencingToken, status: 'failed', errorCode: 'adapter_failed', failure: {code: 'connector_stopping'}}));
        void waiting.catch(() => undefined);
        await new Promise(resolve => setTimeout(resolve, 1400));
        await locker.query('COMMIT');
      } finally { locker.release(); }
      await expect(waiting, late).rejects.toMatchObject({code: 'stale_lease'});
      expect(await stored(work.lease.runId)).toEqual({code: 'agent_exited', exitCode: 3});
      expect(await store.recoverExpired()).toBe(1);
      expect(await lastMessage(room.id)).toContain('Agent process exited with code 3 during the turn');
    }
  });
});
