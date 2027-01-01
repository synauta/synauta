// SPDX-License-Identifier: AGPL-3.0-only
import { readFile } from 'node:fs/promises';
import { chainExecutionSeconds, runTiming } from '../../src/execution.js';
import { NotificationStore } from '../../src/notification-store.js';
import { notificationLink, NotificationError, type NotificationPayload } from '../../src/notification-adapters.js';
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
async function claimed(features: ('execution-timing' | 'step-approvals' | 'program-checks' | 'step-clock' | 'long-turns')[] = ['execution-timing', 'step-approvals']) {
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
    expect(await approvals.state(runnerId, runId, first.id, fence)).toEqual({id: first.id, status: 'lapsed', optionId: null});
    await expect(approvals.decide(first.id, 'yes')).rejects.toMatchObject({code: 'step_approval_closed'});
    const again = await approvals.request(runnerId, runId, ask(fence));
    expect(await approvals.state(runnerId, runId, replaced.id, fence)).toMatchObject({status: 'lapsed'});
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

async function clock(runId: string) {
  const row = (await pool.query('SELECT * FROM runs WHERE id=$1', [runId])).rows[0];
  return {...runTiming(row), deadline: +row.deadline_at, wait: Number(row.step_wait_ms), paused: row.step_paused_at !== null,
    charged: await chainExecutionSeconds(pool, row.chain_id)};
}

// Move the whole running turn back, keeping the lease alive like a heartbeat.
async function advance(runId: string, seconds: number) {
  await pool.query(`UPDATE runs SET started_at=started_at-$2*interval '1 second', deadline_at=deadline_at-$2*interval '1 second',
    step_paused_at=step_paused_at-$2*interval '1 second',step_pause_until=step_pause_until-$2*interval '1 second' WHERE id=$1`, [runId, seconds]);
  await pool.query(`UPDATE step_approvals SET created_at=created_at-$2*interval '1 second',expires_at=expires_at-$2*interval '1 second',
    program_expires_at=program_expires_at-$2*interval '1 second' WHERE run_id=$1 AND status='pending'`, [runId, seconds]);
}

it('keeps the agent and the original execution allowance after ten minutes, once across retries', async () => {
  const {runnerId, runId, fence} = await claimed(['execution-timing','step-approvals','step-clock','long-turns']);
  await pool.query(`UPDATE runs SET deadline_at=clock_timestamp()+interval '1 minute',runner_capabilities='{"permissionWaitSeconds":900}' WHERE id=$1`, [runId]);
  const before = await clock(runId), input = ask(fence);
  const first = await approvals.request(runnerId, runId, input);
  expect(Date.parse(first.deadlineAt!)).toBe(before.deadline + 900000);
  await advance(runId, 600);
  expect((await approvals.request(runnerId, runId, input)).id).toBe(first.id);
  const during = await clock(runId);
  expect(during.paused).toBe(true);
  expect(during.executionRemainingSeconds).toBeCloseTo(before.executionRemainingSeconds, 0);
  expect(during.charged).toBeCloseTo(before.charged, 0);
  expect(during.executionSeconds).toBeCloseTo(before.executionSeconds, 0);
  expect((await pool.query('SELECT 1 FROM execution_allocations WHERE run_id=$1 AND released_at IS NULL',[runId])).rowCount).toBe(1);
  const results = await Promise.allSettled([approvals.decide(first.id,'yes'),approvals.decide(first.id,'yes')]);
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  const after = await clock(runId);
  expect(after.paused).toBe(false);
  expect(after.wait / 1000).toBeCloseTo(600, 0);
  expect(after.executionRemainingSeconds).toBeCloseTo(before.executionRemainingSeconds, 0);
  expect(after.charged).toBeCloseTo(before.charged, 0);
  expect(await approvals.state(runnerId,runId,first.id,fence)).toMatchObject({optionId:'yes', deadlineAt:new Date(after.deadline).toISOString()});
  expect((await clock(runId)).wait).toBe(after.wait);
});

it('uses the original program request time, lapses at 300 seconds and charges late polling as execution', async () => {
  const {runnerId,runId,fence} = await claimed(['execution-timing','step-approvals','program-checks']);
  await pool.query("UPDATE runs SET deadline_at=clock_timestamp()+interval '2 hours' WHERE id=$1",[runId]);
  const requestedAt = new Date(Date.now()-5000).toISOString();
  const first = await approvals.request(runnerId,runId,{...ask(fence),requestedAt});
  const [card] = await approvals.pending();
  expect(card).toMatchObject({title:ask(fence).title,detail:ask(fence).detail,options});
  expect(card?.programExpiresAt).toBe(new Date(Date.parse(requestedAt)+300000).toISOString());
  expect(card?.expiresAt).toBe(card?.programExpiresAt);
  await advance(runId,300);
  expect((await clock(runId)).charged).toBeCloseTo(5,0);
  await expect(approvals.decide(first.id,'yes')).rejects.toMatchObject({code:'step_approval_closed'});
  expect(await approvals.pending()).toEqual([]);
  expect((await approvals.state(runnerId,runId,first.id,fence)).status).toBe('lapsed');
  const after = await clock(runId);
  expect(after.wait / 1000).toBeCloseTo(295,0);
  expect(after.charged).toBeCloseTo(5,0);
});

it('shares the two-hour maximum across refusal, lapse and unknown waits without granting more time', async () => {
  const {runnerId,runId,fence} = await claimed();
  const request = () => approvals.request(runnerId,runId,ask(fence));
  const a = await request();
  expect((await approvals.pending())[0]?.programExpiresAt).toBeNull();
  await advance(runId,1200);
  await approvals.decide(a.id,'no');
  const b = await request();
  await advance(runId,5900);
  await approvals.lapse(runnerId,runId,b.id,fence);
  await approvals.lapse(runnerId,runId,b.id,fence);
  const c = await request(), [card] = await approvals.pending();
  expect((Date.parse(card!.expiresAt)-Date.parse(card!.createdAt))/1000).toBeCloseTo(100,0);
  await advance(runId,110);
  expect((await approvals.state(runnerId,runId,c.id,fence)).status).toBe('expired');
  const after = await clock(runId);
  expect(after.wait).toBe(7200000);
  expect(after.charged).toBeCloseTo(10,0);
  expect((await request()).status).toBe('expired');
  expect((await clock(runId)).deadline).toBe(after.deadline);
  expect(await approvals.pending()).toEqual([]);
});

it('stops accounting at cancellation without restoring an answer or extending the stop deadline', async () => {
  const {runnerId,runId,fence} = await claimed();
  const a = await approvals.request(runnerId,runId,ask(fence));
  await advance(runId,90);
  await store.stopRun(runId);
  const stopped = await clock(runId);
  expect(stopped.paused).toBe(false);
  expect((await approvals.state(runnerId,runId,a.id,fence)).status).toBe('cancelled');
  const after = await clock(runId);
  expect(after.deadline).toBe(stopped.deadline);
  expect(after.wait/1000).toBeCloseTo(90,0);
  expect(after.paused).toBe(false);
});

it('delivers just the agent, room and item once per enabled channel, with stable retry identity', async () => {
  const sent = new Map<string,NotificationPayload>(), attempts: string[] = [];
  const notices = new NotificationStore(store, () => (['email','webhook'] as const).map(channel => ({
    channel, targetKey:channel, label:channel, async send(id,payload) {
      sent.set(id,payload); attempts.push(id);
      if (attempts.length === 1) throw new NotificationError('delivery_unconfirmed');
    },
  })));
  const targets = {email:'email',webhook:'webhook'};
  const {runnerId,runId,fence,room} = await claimed();
  const request = () => approvals.request(runnerId,runId,{
    ...ask(fence,'submit_turn_result ABCD-7890'),
    detail:JSON.stringify({result:{type:'sign_in',signIn:{tool:'Example',code:'ABCD-7890'}}}),
  });
  const later = () => new Date(Date.now()+31000);
  await request(); await notices.decisions(later());
  expect((await notices.list()).items).toHaveLength(0);
  await notices.configure({email:true,webhook:true},targets);
  await notices.decisions(later());
  expect((await notices.list()).items).toHaveLength(0);
  await request();
  await Promise.all([notices.decisions(later()),notices.decisions(later())]);
  await notices.deliverOne(); await notices.deliverOne();
  await pool.query("UPDATE notification_deliveries SET next_attempt_at=now() WHERE owner_id=$1 AND status='pending'",[store.ownerId]);
  await notices.deliverOne(); await notices.decisions(later()); await notices.deliverOne();
  expect(attempts).toHaveLength(3);
  expect(attempts[2]).toBe(attempts[0]);
  expect(sent.size).toBe(2);
  const open = (await approvals.pending(room.id))[0]!;
  for (const payload of sent.values()) {
    expect(payload).toMatchObject({subject:'Synauta: decide · Remote',path:'#step='+open.id,decisions:[{key:'step_requested:'+open.id}]});
    expect(payload.decisions![0]!.summary).toContain('Remote · Approval room\nDecide: An agent asks to allow a step.');
    expect(JSON.stringify(payload)).not.toMatch(/ABCD-7890|submit_turn_result|sign_in/);
    expect(notificationLink('https://example.com',payload)).toBe('https://example.com/#step='+open.id);
  }
  await notices.configure({email:false,webhook:true},targets);
  await request(); await notices.decisions(later());
  expect((await notices.list()).items.map(i=>i.channel).sort()).toEqual(['email','webhook','webhook']);
  await notices.configure({email:false,webhook:false},targets);
  await notices.deliverOne();
  expect(attempts).toHaveLength(3);
});

it('cleans old sign-in approvals and their receipts while retaining normal commands', async () => {
  const {runnerId,runId,fence,room} = await claimed();
  const command = ask(fence, 'git status');
  const ordinary = await approvals.request(runnerId,runId,command);
  await approvals.decide(ordinary.id,'yes');
  const old = await approvals.request(runnerId,runId,ask(fence));
  const detail = JSON.stringify({args:JSON.stringify({signIn:{tool:'Example',code:'ZYXW-5678',url:'https://example.com/old-private'}})});
  await pool.query('UPDATE step_approvals SET title=$2,detail=$3 WHERE id=$1',[old.id,'submit_turn_result ZYXW-5678',detail]);
  await approvals.decide(old.id,'yes');
  const migration = await readFile(new URL('../../migrations/0079_private_sign_in_steps.sql',import.meta.url),'utf8');
  await pool.query(migration);
  await expect(pool.query('UPDATE messages SET body=body WHERE run_id=$1',[runId])).rejects.toThrow('append_only_record');
  const rows = (await pool.query('SELECT title,detail FROM step_approvals WHERE run_id=$1',[runId])).rows;
  expect(rows).toContainEqual({title:command.title,detail:command.detail});
  expect(JSON.stringify(rows)).toContain('Example');
  expect(JSON.stringify([rows,await store.history(room.id)])).not.toMatch(/old-private|ZYXW-5678/);
});
