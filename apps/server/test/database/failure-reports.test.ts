// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.2: connector failure reports are kept with the run's lease, survive connector exit and lease
// expiry, reach the room safely, and are rejected when stale or malformed.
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
let store: RoomStore;
let runners: RunnerStore;
beforeAll(async () => { await applyMigrations(pool); });
beforeEach(async () => {
  const owner = (await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Failure report test',$1) RETURNING id", [randomUUID()])).rows[0]!;
  store = new RoomStore(pool, owner.id);
  runners = new RunnerStore(store, new RunStreams());
});
afterAll(async () => { await pool.end(); });

async function setup(features: string[] = ['execution-timing', 'failure-reports']) {
  const runner = await runners.create('Test runner');
  const instance = await store.createModel({name: 'External agent', kind: 'agent', adapter: 'external-agent', providerRef: 'local', model: 'synthetic', executionTarget: 'runner:' + runner.runner.id});
  await runners.register(runner.runner.id, {protocol: 'v1', features: features as never, instances: [{id: instance.id, capabilities: caps}], repositoryBindings: []});
  const room = await store.createRoom({title: 'Failure room'});
  await store.addParticipant(room.id, {modelId: instance.id, handle: 'remote', displayName: 'Remote', position: 0});
  await store.postMessage(room.id, '@remote Summarize the secret plan for project Falcon', 'start');
  const requestId = randomUUID();
  const work = (await runners.claim(runner.runner.id, requestId)).work!;
  const report = async (code: string, reason: string, fence = work.lease.fencingToken, runId = work.lease.runId) => {
    const sequence = Number((await pool.query('SELECT runner_event_seq FROM runs WHERE id=$1', [runId])).rows[0]!.runner_event_seq) + 1;
    return runners.event(runner.runner.id, EventPost.parse({runId, fencingToken: fence, sequence, event: {type: 'failure_report', report: {code, reason}}}));
  };
  return {runner, room, work, requestId, report, instance};
}
const expire = (runId: string) => pool.query("UPDATE runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [runId]);
const stored = async (runId: string) => (await pool.query('SELECT failure_report FROM runs WHERE id=$1', [runId])).rows[0]!.failure_report as {code: string; reason: string} | null;
const lastMessage = async (roomId: string) => (await store.history(roomId)).messages.at(-1)!.body;

describe('connector failure reports', () => {
  it('shows an explicit failure with its code and reason, not the agent\'s error text', async () => {
    const {runner, room, work, report} = await setup();
    await report('agent_rate_limited', 'Agent provider reported a rate or usage limit');
    await runners.complete(runner.runner.id, CompletePost.parse({runId: work.lease.runId, fencingToken: work.lease.fencingToken, status: 'failed', errorCode: 'adapter_failed',
      errorDetail: 'Error: the secret plan for project Falcon failed', failure: {code: 'agent_auth_required', reason: 'Agent reports that it needs a sign-in on its computer'}}));
    const body = await lastMessage(room.id);
    expect(body).toBe('Run stopped: adapter_failed. Last report from the connector: Agent needs a sign\\-in on its computer (agent\\_auth\\_required): Agent reports that it needs a sign\\-in on its computer');
    expect(body).not.toContain('Falcon');
    const run = (await store.listRuns(room.id))[0]!;
    expect(run.status).toBe('failed');
    // The completion's report is the latest; it replaced the earlier event.
    expect(run.failureReport).toMatchObject({code: 'agent_auth_required', reason: 'Agent reports that it needs a sign-in on its computer'});
    const events = (await pool.query("SELECT type,payload FROM run_events WHERE run_id=$1 AND type IN ('failure_report','failed')", [work.lease.runId])).rows;
    // Run events keep codes only, never the reason.
    expect(events).toEqual(expect.arrayContaining([{type: 'failure_report', payload: {code: 'agent_rate_limited'}}, {type: 'failed', payload: {code: 'adapter_failed', failureCode: 'agent_auth_required'}}]));
    expect(JSON.stringify(events)).not.toContain('usage limit');
  });

  it('keeps the last report through abrupt connector loss and lease expiry', async () => {
    const {room, work, report} = await setup();
    await report('server_unreachable', 'Connector could not reach Synauta during the turn');
    await report('agent_exited', 'Agent process exited with code 137 during the turn');
    // The connector exits without completing; the lease runs out.
    await expire(work.lease.runId);
    expect(await store.recoverExpired()).toBe(1);
    const body = await lastMessage(room.id);
    expect(body).toContain('Connection lease expired. Last report from the connector: Agent process exited (agent\\_exited): Agent process exited with code 137 during the turn');
    expect(body).toContain('No terminal acknowledgement was received.');
    const run = (await store.listRuns(room.id))[0]!;
    expect(run).toMatchObject({status: 'interrupted', errorCode: 'lease_expired', failureReport: {code: 'agent_exited'}});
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

  it('rejects stale reports: wrong fence, after the lease expired, after completion, and from a retried run', async () => {
    const {runner, room, work, report} = await setup();
    await report('agent_exited', 'Agent process exited with code 1 during the turn');
    await expect(report('other', 'Wrong fence', work.lease.fencingToken + 1)).rejects.toMatchObject({code: 'stale_lease'});
    await expire(work.lease.runId);
    await expect(report('other', 'After expiry')).rejects.toMatchObject({code: 'stale_lease'});
    await store.recoverExpired();
    await expect(report('other', 'After recovery')).rejects.toMatchObject({code: 'stale_lease'});
    expect(await stored(work.lease.runId)).toEqual({code: 'agent_exited', reason: 'Agent process exited with code 1 during the turn'});
    // The owner retries: the new run starts without a report, and the old lease cannot report into it.
    // The connector acknowledges that the interrupted run has stopped, which frees its capacity.
    await pool.query("UPDATE execution_allocations SET released_at=now(),resolution='connector_quiescent_acknowledgement' WHERE run_id=$1", [work.lease.runId]);
    await store.retry(work.lease.runId, randomUUID());
    const next = (await runners.claim(runner.runner.id, randomUUID())).work!;
    expect(next.lease.runId).not.toBe(work.lease.runId);
    expect(await stored(next.lease.runId)).toBeNull();
    // The old lease still cannot report into its own run, and its report does not carry over to the retry.
    await expect(report('other', 'Old lease after retry')).rejects.toMatchObject({code: 'stale_lease'});
    expect((await store.listRuns(room.id)).find(r => r.id === next.lease.runId)!.failureReport).toBeNull();
    // After a completion the run is closed for reports.
    await runners.complete(runner.runner.id, CompletePost.parse({runId: next.lease.runId, fencingToken: next.lease.fencingToken, status: 'succeeded', text: 'Done'}));
    await expect(runners.event(runner.runner.id, EventPost.parse({runId: next.lease.runId, fencingToken: next.lease.fencingToken, sequence: 1, event: {type: 'failure_report', report: {code: 'other', reason: 'Too late'}}}))).rejects.toMatchObject({code: 'stale_lease'});
    expect(await stored(next.lease.runId)).toBeNull();
    expect((await store.listRuns(room.id)).find(r => r.id === next.lease.runId)!.failureReport).toBeNull();
  });

  it('rejects malformed reports and sanitizes untrusted reasons', async () => {
    const {runner, room, work, report} = await setup();
    const post = (report: unknown) => EventPost.parse({runId: work.lease.runId, fencingToken: work.lease.fencingToken, sequence: 1, event: {type: 'failure_report', report}});
    expect(() => post({code: 'not_documented', reason: 'x'})).toThrow();
    expect(() => post({code: 'other', reason: 'x'.repeat(161)})).toThrow();
    expect(() => post({code: 'other', reason: 'two\nlines'})).toThrow();
    expect(() => post({code: 'other', reason: 'hidden‮order'})).toThrow();
    expect(() => post({code: 'other', reason: ''})).toThrow();
    expect(() => post({code: 'other', reason: 'x', extra: true})).toThrow();
    expect(() => CompletePost.parse({runId: work.lease.runId, fencingToken: 1, status: 'failed', failure: {code: 'nope', reason: 'x'}})).toThrow();
    // A reason that is nothing but markup is refused, and nothing is stored.
    await expect(report('other', '<<>>')).rejects.toMatchObject({code: 'invalid_failure_report'});
    expect(await stored(work.lease.runId)).toBeNull();
    // Untrusted markup, links, credentials and paths are neutralized.
    await report('adapter_failed', '<img src=x onerror=alert(1)> [click](javascript:alert(1)) ![i](https://example.com/a.png) Bearer abc.def token=s3cr3t /workspace/someone/work/file.txt');
    const kept = (await stored(work.lease.runId))!;
    expect(kept.reason).not.toMatch(/[<>]|s3cr3t|abc\.def|someone/);
    await expire(work.lease.runId);
    await store.recoverExpired();
    const body = await lastMessage(room.id);
    // In the room message every Markdown character of the reason is escaped, so it renders as text.
    expect(body).not.toContain('[click](');
    expect(body).not.toContain('![');
    expect(body).toContain('\\[click\\]');
    expect(body).not.toContain('<img');
    void runner;
  });

  it('refuses reports when the feature was not negotiated, and caps reports per run', async () => {
    const old = await setup(['execution-timing']);
    await expect(old.report('other', 'Not negotiated')).rejects.toMatchObject({code: 'feature_not_negotiated'});
    await expect(runners.complete(old.runner.runner.id, CompletePost.parse({runId: old.work.lease.runId, fencingToken: old.work.lease.fencingToken, status: 'failed', failure: {code: 'other', reason: 'x'}}))).rejects.toMatchObject({code: 'feature_not_negotiated'});
    const {work, report} = await setup();
    for (let n = 0; n < 20; n++) await report('other', `Report ${n}`);
    // Beyond the cap the sequence is consumed but nothing changes.
    await report('agent_exited', 'Over the cap');
    expect(await stored(work.lease.runId)).toEqual({code: 'other', reason: 'Report 19'});
  });

  it('handles reconnect races: a replayed claim keeps reporting, and a report racing lease expiry is either kept or rejected whole', async () => {
    const {runner, room, work, requestId, report, instance} = await setup();
    // The connector lost the claim reply and reconnects: it re-registers and replays the claim, which keeps the same lease.
    await runners.register(runner.runner.id, {protocol: 'v1', features: ['execution-timing', 'failure-reports'], instances: [{id: instance.id, capabilities: caps}], repositoryBindings: []});
    const replay = (await runners.claim(runner.runner.id, requestId, true)).work!;
    expect(replay.lease).toMatchObject({runId: work.lease.runId, fencingToken: work.lease.fencingToken});
    await report('connector_stopping', 'Connector was stopped on the agent computer');
    // Two reports in flight at once: sequence order decides; the later one is the latest.
    await Promise.all([report('agent_exited', 'Agent process exited with code 1 during the turn'), report('agent_exited', 'Agent process was ended by SIGKILL during the turn')]).catch(() => undefined);
    const afterBoth = (await stored(work.lease.runId))!;
    expect(['Agent process exited with code 1 during the turn', 'Agent process was ended by SIGKILL during the turn']).toContain(afterBoth.reason);
    // A report racing lease expiry: the expiry holds the run's lock first, so the report waits and is then refused.
    const locker = await pool.connect();
    try {
      await locker.query('BEGIN');
      await locker.query('SELECT 1 FROM runs WHERE id=$1 FOR UPDATE', [work.lease.runId]);
      const racing = report('resource_exhausted', 'Agent computer ran out of memory or disk space');
      await new Promise(resolve => setTimeout(resolve, 150));
      await locker.query("UPDATE runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [work.lease.runId]);
      await locker.query('COMMIT');
      await expect(racing).rejects.toMatchObject({code: 'stale_lease'});
    } finally { locker.release(); }
    // Recovery and a late report run concurrently: the room shows exactly the report kept before expiry.
    const [count] = await Promise.all([store.recoverExpired(), report('other', 'Late').catch(error => error)]);
    expect(count).toBe(1);
    expect(await stored(work.lease.runId)).toEqual(afterBoth);
    expect(await lastMessage(room.id)).toContain(`Agent process exited (agent\\_exited): ${afterBoth.reason.replace(/[-.]/g, ch => `\\${ch}`)}`);
  });
});
