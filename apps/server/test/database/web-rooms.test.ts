// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { RoomLimits, TaskRequest } from '@synauta/contracts';
import type { LimitsInput, Mode, ReplyRequest } from '@synauta/contracts';
import type { z } from '@hono/zod-openapi';
import { RoomStore } from '../../src/store.js';
import { applyMigrations } from '../../src/database.js';
import { createApp } from '../../src/app.js';
import { ProtocolRoomStore } from './fixtures.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 12});
const token = 'b'.repeat(64);
const request = (target = 'beta'): z.infer<typeof ReplyRequest> => ({type: 'request_reply', target, reason: 'Independent synthetic follow-up'});
let store: RoomStore;
beforeAll(async () => { await applyMigrations(pool); });
beforeEach(async () => {
  const owner = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Web test', $1) RETURNING id", [`web-test:${crypto.randomUUID()}`]);
  store = new ProtocolRoomStore(pool, owner.rows[0]!.id);
});
afterAll(async () => { await pool.end(); });
async function setup(limits: LimitsInput = {}, mode: Mode = 'collaborative', estimate: number | null = null) {
  const room = await store.createRoom({title: 'Synthetic Web room', mode, limits});
  const model = await store.createModel({name: 'Synthetic', providerRef: 'mock', model: 'synthetic', estimatedRunCostUsd: estimate});
  const alpha = await store.addParticipant(room.id, {modelId: model.id, handle: 'alpha', displayName: 'Alpha', position: 0});
  const beta = await store.addParticipant(room.id, {modelId: model.id, handle: 'beta', displayName: 'Beta', position: 1});
  return {room, alpha, beta};
}
async function reply(requests: z.infer<typeof ReplyRequest>[] = [], costUsd: number | null = null) {
  const claim = await store.claim(); expect(claim).not.toBeNull();
  await store.finish(claim!, {status: 'succeeded', text: 'Synthetic reply', replyRequests: requests, usage: {inputTokens: 20, outputTokens: 10, costUsd}});
  return claim!;
}

describe('Web room controls and bounded collaboration', () => {
  it('lists pinned rooms first, then by latest message', async () => {
    const quiet = await store.createRoom({title: 'Quiet', mode: 'human_only', limits: {}});
    const busy = await store.createRoom({title: 'Busy', mode: 'human_only', limits: {}});
    const newest = await store.createRoom({title: 'Newest', mode: 'human_only', limits: {}});
    await store.postMessage(busy.id, 'Recent activity', 'pin-order');
    expect((await store.listRooms()).map(r => r.title)).toEqual(['Busy', 'Newest', 'Quiet']);
    expect((await store.updateRoom(quiet.id, {pinned: true})).pinned).toBe(true);
    expect((await store.listRooms()).map(r => [r.title, r.pinned])).toEqual([['Quiet', true], ['Busy', false], ['Newest', false]]);
    expect((await store.listRooms())[1]!.lastActivityAt).toBeDefined();
    await store.updateRoom(quiet.id, {pinned: false});
    expect((await store.listRooms())[0]!.title).toBe('Busy');
    expect(newest.pinned).toBe(false);
  });
  it('pages history backwards from the latest message', async () => {
    const room = await store.createRoom({title: 'Long room', mode: 'human_only', limits: {}});
    for (let i = 1; i <= 5; i++) await store.postMessage(room.id, `Message ${i}`, `page-${i}`);
    const latest = await store.history(room.id, 0, 2, 2147483647);
    expect(latest.messages.map(m => m.body)).toEqual(['Message 4', 'Message 5']); expect(latest.hasMore).toBe(true);
    const earlier = await store.history(room.id, 0, 2, latest.messages[0]!.seq);
    expect(earlier.messages.map(m => m.body)).toEqual(['Message 2', 'Message 3']); expect(earlier.hasMore).toBe(true);
    const first = await store.history(room.id, 0, 2, earlier.messages[0]!.seq);
    expect(first.messages.map(m => m.body)).toEqual(['Message 1']); expect(first.hasMore).toBe(false);
    expect((await store.history(room.id, latest.messages[1]!.seq, 2)).messages).toEqual([]);
  });
  it('delivers the structured invitation reason as the follow-up trigger exactly once', async () => {
    const {room} = await setup();
    await store.postMessage(room.id, '@alpha Review the proposal', 'invitation');
    const first = (await store.claim())!;
    const reason = 'Check the rollback plan and explain whether it preserves pending work.';
    const outcome = {status: 'succeeded' as const, text: 'My initial review is complete.', replyRequests: [{...request(), reason}]};
    await store.finish(first, outcome);
    await store.finish(first, outcome);
    const second = (await store.claim())!;
    expect(second.handle).toBe('beta');
    expect(second.run.parentRunId).toBe(first.run.id);
    const trigger = second.context.messages.find(message => message.id === second.context.triggerMessageId);
    expect(trigger?.body).toContain(reason);
    expect(trigger?.body).toContain('@alpha');
    expect(trigger?.body).toContain('@beta');
    expect(second.context.messages.some(message => message.body === outcome.text)).toBe(true);
    const history = (await store.history(room.id)).messages;
    const invitation = history.filter(message => message.body.includes(reason));
    expect(invitation).toHaveLength(1);
    expect(invitation[0]).toMatchObject({id: second.run.triggerMessageId, authorKind: 'system', replyTo: history.find(message => message.body === outcome.text)!.id, runId: first.run.id});
    expect(await store.listRuns(room.id)).toHaveLength(2);
  });
  it('caps chained replies at the room limit, persists the pause across restart, and continues only once per key', async () => {
    expect((await setup()).room.limits.maxFollowups).toBe(8);
    const {room} = await setup({maxFollowups: 3});
    const accepted = await store.postMessage(room.id, '@alpha Begin', 'start');
    for (let n = 0; n < 4; n++) await reply([request()]);
    expect(await store.claim()).toBeNull();
    store = new ProtocolRoomStore(pool, store.ownerId);
    expect(await store.listRuns(room.id)).toHaveLength(4);
    expect((await store.listChains(room.id))[0]).toMatchObject({status: 'paused', reason: 'followup_limit', followups: 3, invocations: 4});
    expect((await store.history(room.id)).messages.at(-1)!.body).toBe("Chain paused: followup_limit. The agents have asked each other for 3 replies in this chain, the room's limit (Agent follow-ups in the room's limits). Continue explicitly grants another allowance.");
    const chain = accepted.runs[0]!.chainId;
    await Promise.all([store.continueChain(room.id, chain, 'continue-once'), store.continueChain(room.id, chain, 'continue-once')]);
    expect(await store.listRuns(room.id)).toHaveLength(5);
    const continued = await reply();
    expect(continued.context.messages.find(message => message.id === continued.context.triggerMessageId)?.body).toContain(request().reason);
    expect((await store.history(room.id)).messages.filter(message => message.body.includes(request().reason))).toHaveLength(4);
    expect((await store.listChains(room.id))[0]?.status).toBe('completed');
    expect((await pool.query("SELECT id FROM run_events WHERE run_id=$1 AND type='chain_continued'", [accepted.runs[0]!.id])).rowCount).toBe(1);
  });
  it('does not count the initial fan-out and executes admitted replies before pausing a batch', async () => {
    const {room} = await setup({maxFollowups: 3});
    await store.postMessage(room.id, '@all Begin', 'all');
    await reply([request(), request(), request(), request()]);
    for (let n = 0; n < 4; n++) await reply();
    expect(await store.claim()).toBeNull();
    expect((await store.listRuns(room.id)).filter(run => run.status === 'succeeded')).toHaveLength(5);
    expect((await store.listChains(room.id))[0]).toMatchObject({status: 'paused', followups: 3, invocations: 5});
  });
  it('ignores model actions in human-only mode and rejects unavailable targets in collaborative mode', async () => {
    const first = await setup({}, 'human_only');
    await store.postMessage(first.room.id, '@alpha Begin', 'human');
    expect((await reply([request()])).collaborative).toBe(false);
    expect(await store.listRuns(first.room.id)).toHaveLength(1);
    expect((await store.history(first.room.id)).messages.some(message => message.body.includes(request().reason))).toBe(false);
    const second = await setup();
    await store.postMessage(second.room.id, '@alpha Begin', 'collaborative');
    await reply([request('missing'), request('all')]);
    expect(await store.listRuns(second.room.id)).toHaveLength(1);
    expect((await store.history(second.room.id)).messages.some(message => message.body.includes(request().reason))).toBe(false);
    expect((await store.listChains(second.room.id))[0]?.status).toBe('completed');
  });
  it('keeps a chain allowance snapshot and applies edited limits only to new or explicitly continued work', async () => {
    const {room} = await setup({maxInvocations: 1});
    const accepted = await store.postMessage(room.id, '@all Begin', 'snapshot');
    await store.updateRoom(room.id, {limits: RoomLimits.parse({maxInvocations: 3})});
    await reply(); expect(await store.claim()).toBeNull();
    expect((await store.listChains(room.id))[0]).toMatchObject({reason: 'invocation_limit', limits: {maxInvocations: 1}});
    await store.continueChain(room.id, accepted.runs[0]!.chainId, 'new-allowance');
    await reply();
    expect((await store.listChains(room.id))[0]).toMatchObject({status: 'completed', limits: {maxInvocations: 3}});
  });
  it('reserves estimates before a call and reconciles actual usage before the next admission', async () => {
    const {room} = await setup({maxChainCostUsd: 1}, 'human_only', 0.6);
    await store.postMessage(room.id, '@all Begin', 'reserve');
    const first = (await store.claim())!;
    expect((await store.listChains(room.id))[0]?.reservedUsd).toBe(0.6);
    await store.finish(first, {status: 'succeeded', text: 'Actual cost is lower', usage: {inputTokens: 10, outputTokens: 10, costUsd: 0.2}});
    const second = (await store.claim())!;
    expect(second).not.toBeNull();
    expect((await store.listChains(room.id))[0]).toMatchObject({spentUsd: 0.2, reservedUsd: 0.6});
    await store.finish(second, {status: 'succeeded', text: 'Done', usage: {inputTokens: 10, outputTokens: 10, costUsd: 0.1}});
    expect((await store.listChains(room.id))[0]?.spentUsd).toBeCloseTo(0.3);
  });
  it('applies tighter ceilings immediately to existing chains and cancels dispatched work with looser bounds', async () => {
    const {room} = await setup({maxChainCostUsd: 100, maxOutputTokens: 1000}, 'human_only', 2);
    await store.postMessage(room.id, '@all Begin', 'tighten');
    await store.updateRoom(room.id, {limits: RoomLimits.parse({maxChainCostUsd: 1, maxOutputTokens: 1000})});
    expect(await store.claim()).toBeNull();
    expect((await store.listChains(room.id))[0]).toMatchObject({reason: 'cost_limit', limits: {maxChainCostUsd: 1}});
    const second = await setup({maxOutputTokens: 1000});
    await store.postMessage(second.room.id, '@all Begin', 'tighten-running');
    const claim = (await store.claim())!;
    await store.updateRoom(second.room.id, {limits: RoomLimits.parse({maxOutputTokens: 100})});
    expect(await store.cancellationRequested(claim)).toBe(true);
    await store.finish(claim, {status: 'cancelled'});
    expect((await store.getRun(claim.run.id)).errorCode).toBe('limits_tightened');
    expect((await store.listRuns(second.room.id)).every(run => run.status === 'cancelled')).toBe(true);
  });
  it('retains unknown cost estimates conservatively and blocks overruns before another call', async () => {
    const first = await setup({maxChainCostUsd: 1}, 'human_only', 0.6);
    await store.postMessage(first.room.id, '@all Begin', 'unknown'); await reply();
    expect(await store.claim()).toBeNull();
    expect((await store.listChains(first.room.id))[0]).toMatchObject({reason: 'cost_limit', spentUsd: 0.6, unknownCost: true});
    const second = await setup({maxChainCostUsd: 1}, 'human_only', 0.1);
    await store.postMessage(second.room.id, '@all Begin', 'overrun'); await reply([], 1.5);
    expect(await store.claim()).toBeNull();
    expect((await store.listChains(second.room.id))[0]).toMatchObject({status: 'paused', reason: 'cost_overrun', spentUsd: 1.5});
  });
  it('pauses dispatch without discarding queued work, and enforces cumulative chain execution time', async () => {
    const {room} = await setup({maxChainSeconds: 1});
    const accepted = await store.postMessage(room.id, '@all Begin', 'pause');
    const first = (await store.claim())!;
    await store.updateRoom(room.id, {paused: true});
    await store.finish(first, {status: 'succeeded', text: 'Current turn finishes'});
    expect(await store.claim()).toBeNull();
    await pool.query("UPDATE runs SET started_at=finished_at-interval '3 seconds' WHERE id=$1", [accepted.runs[0]!.id]);
    await store.updateRoom(room.id, {paused: false});
    expect(await store.claim()).toBeNull();
    expect((await store.listChains(room.id))[0]?.reason).toBe('chain_duration_limit');
  });
  it('stops current and queued work, stores a late result once, and never admits its follow-ups', async () => {
    const {room} = await setup();
    await store.postMessage(room.id, '@all Begin', 'stop');
    const first = (await store.claim())!;
    await store.stopRun(first.run.id); await store.stopRun(first.run.id);
    expect(await store.cancellationRequested(first)).toBe(true);
    await store.finish(first, {status: 'succeeded', text: 'Late output', replyRequests: [request()], usage: {inputTokens: 1, outputTokens: 1, costUsd: 0.1}});
    await store.finish(first, {status: 'succeeded', text: 'Duplicate'});
    expect(await store.claim()).toBeNull();
    expect((await store.listRuns(room.id)).map(run => run.status)).toEqual(['cancelled', 'cancelled']);
    expect((await store.history(room.id)).messages.filter(message => message.late)).toHaveLength(1);
    // The agent is not marked metered, so its reported cost does not count toward the room's cost limit (P5).
    expect((await store.listChains(room.id))[0]).toMatchObject({status: 'stopped', spentUsd: 0, unknownCost: false});
  });

  it('archives a room by cancelling active chains and rejects cross-owner controls', async () => {
    const {room, alpha} = await setup();
    const accepted = await store.postMessage(room.id, '@all Begin', 'archive');
    const other = new RoomStore(pool, crypto.randomUUID());
    await expect(other.updateRoom(room.id, {paused: true})).rejects.toMatchObject({code: 'room_not_found'});
    await expect(other.stopRun(accepted.runs[0]!.id)).rejects.toMatchObject({code: 'run_not_found'});
    await expect(other.updateParticipant(room.id, alpha.id, {enabled: false})).rejects.toMatchObject({code: 'room_not_found'});
    await store.updateRoom(room.id, {status: 'archived'});
    expect(await store.claim()).toBeNull();
    expect((await store.listRuns(room.id)).every(run => run.status === 'cancelled')).toBe(true);
  });
});

describe('authenticated browser HTTP, reconnect and export', () => {
  it('replays only messages after the SSE cursor and exports an identical redacted snapshot', async () => {
    const {room} = await setup();
    await store.postMessage(room.id, `Private synthetic key ${token}`, 'one');
    await store.postMessage(room.id, 'Second note', 'two');
    const app = createApp({ownerToken: token, publicOrigin: 'http://localhost', ready: async () => {}, store});
    expect((await app.request(`/v1/rooms/${room.id}/events`)).status).toBe(401);
    const login = await app.request('/auth/login', {method: 'POST', headers: {origin: 'http://localhost', 'content-type': 'application/json'}, body: JSON.stringify({token})});
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const session = await login.json() as {csrf: string};
    const patch = {method: 'PATCH', headers: {cookie, origin: 'http://localhost', 'content-type': 'application/json'}, body: JSON.stringify({title: `Renamed Web room ${token}`})};
    expect((await app.request(`/v1/rooms/${room.id}`, patch)).status).toBe(403);
    expect((await app.request(`/v1/rooms/${room.id}`, {...patch, headers: {...patch.headers, 'x-synauta-csrf': session.csrf}})).status).toBe(200);
    const first = await app.request(`/v1/rooms/${room.id}/export`, {headers: {cookie}});
    const second = await app.request(`/v1/rooms/${room.id}/export`, {headers: {cookie}});
    const markdown = await first.text();
    expect(markdown).toBe(await second.text()); expect(markdown).toContain('[redacted]'); expect(markdown).not.toContain(token);
    expect(first.headers.get('content-disposition')).toBe(second.headers.get('content-disposition'));
    expect(first.headers.get('content-disposition')).not.toContain(token.slice(0, 32));
    const server = serve({fetch: app.fetch, hostname: '127.0.0.1', port: 0});
    if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const controller = new AbortController();
    try {
      const response = await fetch(`${base}/v1/rooms/${room.id}/events?after=0`, {headers: {cookie, 'last-event-id': '1'}, signal: controller.signal});
      const reader = response.body!.getReader(); let text = '';
      while (!text.includes('event: state')) { const chunk = await reader.read(); if (chunk.done) break; text += new TextDecoder().decode(chunk.value); }
      expect(text).toContain('id: 2'); expect(text).toContain('Second note'); expect(text).not.toContain('Private synthetic key');
      controller.abort(); await reader.cancel().catch(() => {});
    } finally { controller.abort(); if ('closeAllConnections' in server) server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });
});


describe('background task live delivery',()=>{
  it('streams a new task and its completed reply to a browser that was already connected',async()=>{
    const {room,alpha}=await setup();
    const app=createApp({ownerToken:token,publicOrigin:'http://localhost',ready:async()=>{},store});
    const server=serve({fetch:app.fetch,hostname:'127.0.0.1',port:0});
    if(!server.listening)await new Promise<void>(resolve=>server.once('listening',resolve));
    const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),12000);
    try {
      const response=await fetch(`${base}/v1/rooms/${room.id}/events?after=0`,{headers:{authorization:`Bearer ${token}`},signal:controller.signal});
      expect(response.headers.get('cache-control')).toContain('no-store');expect(response.headers.get('cache-control')).toContain('no-transform');
      const reader=response.body!.getReader();let received='';
      const until=async(needle:string)=>{while(!received.includes(needle)){const chunk=await reader.read();if(chunk.done)throw new Error('Stream closed before persisted result');received+=new TextDecoder().decode(chunk.value);}};
      await until('event: state');
      const task=await store.tasks.create(room.id,{request:TaskRequest.parse({title:'Background status',instructions:'Return a synthetic report.',participantId:alpha.id})},crypto.randomUUID());
      const claim=(await store.claim())!;await store.finish(claim,{status:'succeeded',text:'Background task reply arrived without a page reload.'});
      await until('Background task reply arrived without a page reload.');
      expect(received).toContain(`"taskId":"${task.id}"`);
      controller.abort();await reader.cancel().catch(()=>{});
    } finally {clearTimeout(timeout);controller.abort();if ('closeAllConnections' in server) server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
  });
});
