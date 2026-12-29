// SPDX-License-Identifier: AGPL-3.0-only
// The Inbox and each room read one list: every kind of wait in two rooms, once each, through the API the page uses.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { linkedWait, ownerWaits, roomStatus, type InboxData } from '../../../web/src/waits.js';
import { LocalAttachmentStorage } from '../../src/attachment-storage.js';
import { applyMigrations } from '../../src/database.js';
import { GovernanceStore } from '../../src/governance-store.js';
import { createWorkspaces } from '../../src/workspaces.js';
import { governanceDocument, ProtocolRoomStore } from './fixtures.js';
import { KINDS, waitingRoom, type Kind } from './waiting.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 10});
let dir: string, key: string, store: ProtocolRoomStore, workspaces: ReturnType<typeof createWorkspaces>;
beforeAll(async () => { await applyMigrations(pool); dir = await mkdtemp(join(tmpdir(), 'synauta-inbox-')); });
afterAll(async () => { await pool.end(); await rm(dir, {recursive: true, force: true}); });
beforeEach(async () => {
  const owner = (await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Inbox',$1) RETURNING id", [randomUUID()])).rows[0]!.id; key = randomBytes(32).toString('hex');
  workspaces = createWorkspaces({pool, bootstrapOwner: owner, storage: new LocalAttachmentStorage(dir), ownerToken: key, publicOrigin: 'https://rooms.example.invalid', ready: async () => {}, loginConfig: {ownerKeyLogin: false}});
  store = new ProtocolRoomStore(pool, owner); await new GovernanceStore(store).save(governanceDocument, null);
});
async function call<T>(path: string, body?: object): Promise<T> {
  const r = await workspaces.app.request(path, {method: body ? 'POST' : 'GET', headers: {authorization: `Bearer ${key}`, ...body ? {'content-type': 'application/json', 'idempotency-key': randomUUID()} : {}}, ...body ? {body: JSON.stringify(body)} : {}});
  if (!r.ok) throw new Error(`${path} ${r.status} ${await r.text()}`);
  return await r.json() as T;
}
const read = () => call<InboxData>('/v1/inbox');
/** Independent comparison with the six original reads. */
const separate = async (): Promise<InboxData> => ({
  items: await call('/v1/work'), plans: await call('/v1/plans/waiting'), steps: await call('/v1/step-approvals'), limits: await call('/v1/chains/paused'),
  actions: (await call<{items: InboxData['actions']}>('/v1/governance/approvals?history=false')).items, decisions: (await call<{items: InboxData['decisions']}>('/v1/governance/decisions?pending=true')).items,
});

it('lists every kind of wait in two rooms exactly once, and each room lists its own', async () => {
  const rooms = [await waitingRoom(store, 'Garden'), await waitingRoom(store, 'Library')], made: {kind: Kind; id: string; roomId: string}[] = [];
  for (const kind of KINDS) for (const r of rooms) made.push({kind, id: await r.make(kind), roomId: r.room.id});
  const data = await read(), waits = ownerWaits(data);
  const subject = (w: typeof waits[number]) => w.kind === 'item' ? w.item.id : w.kind === 'plan' ? w.plan.id : w.kind === 'step' ? w.step.id : w.kind === 'action' ? w.action.id : w.kind === 'council' ? w.decision.id : w.limit.id;
  for (const {kind, id, roomId} of made) {
    const found = waits.filter(w => subject(w) === id);
    expect(found, kind).toHaveLength(1);
    expect(found[0]!.roomId).toBe(roomId);
    if (found[0]!.kind === 'item') expect(found[0]!.item.pending?.kind ?? 'ready').toBe(kind);
  }
  expect(waits).toHaveLength(made.length);
  expect(new Set(waits.map(w => w.key)).size).toBe(waits.length);
  for (const r of rooms) {
    expect(ownerWaits(data, r.room.id)).toEqual(waits.filter(w => w.roomId === r.room.id));
    expect(roomStatus(data, r.room.id)).toEqual({kind: 'waiting', count: KINDS.length, text: `Needs you ${KINDS.length}`});
  }
  // The longest wait is first, whatever kind it is.
  const since = waits.map(w => Date.parse(w.since));
  expect(since).toEqual([...since].sort((a, b) => a - b));
}, 60000);

it('takes a decided wait out of the list, whichever kind it is', async () => {
  const r = await waitingRoom(store, 'Garden'), ids = Object.fromEntries(await (async () => { const all: [Kind, string][] = []; for (const kind of ['question', 'council', 'action', 'conversation', 'step'] as const) all.push([kind, await r.make(kind)]); return all; })());
  const count = async () => ownerWaits(await read()).length, question = (await read()).items.find(i => i.id === ids.question)!;
  expect(await count()).toBe(5);
  await call(`/v1/step-approvals/${ids.step}/decide`, {optionId: 'no'}); expect(await count()).toBe(4);
  await call(`/v1/rooms/${r.room.id}/chains/${ids.conversation}/stop`, {}); expect(await count()).toBe(3);
  await call(`/v1/governance/approvals/${ids.action}/actions`, {action: 'reject', reason: ''}); expect(await count()).toBe(2);
  await call(`/v1/governance/decisions/${ids.council}/actions`, {action: 'approve', reason: ''}); expect(await count()).toBe(1);
  await call(`/v1/work/${ids.question}/decision`, {decision: 'answer', decisionId: question.decision!.decisionId, note: 'Agreed.'}); expect(await count()).toBe(0);
}, 60000);

it('names the limit of a paused conversation, and leaves an action to approve to its own card', async () => {
  const r = await waitingRoom(store, 'Garden'), id = await r.make('conversation');
  expect((await read()).limits).toEqual([{id, pauseId: expect.any(String), roomId: r.room.id, reason: 'followup_limit', explanation: expect.stringContaining("the room's limit"), followups: 0, invocations: 1, pausedAt: expect.any(String)}]);
  await r.make('action');
  expect(ownerWaits(await read()).map(w => w.kind)).toEqual(['limit', 'action']);
  // An archived room asks nothing.
  await pool.query("UPDATE rooms SET status='archived' WHERE id=$1", [r.room.id]);
  expect((await read()).limits).toEqual([]);
});

it('opens the item that a missed step belongs to from the link of that step', async () => {
  const r = await waitingRoom(store, 'Garden'), id = await r.make('permission'), data = await read(), missed = data.items[0]!.missedSteps[0]!.id;
  expect(linkedWait(ownerWaits(data), {kind: 'step', id: missed})?.key).toBe(`item/${id}`);
});

/** Two pages show the same pause; the Inbox continues it before the room's page has read the list again. */
async function continuedElsewhere(maxFollowups: number) {
  const r = await waitingRoom(store, 'Garden'), id = await r.make('conversation'), [old] = (await read()).limits;
  await store.updateRoom(r.room.id, {limits: {...r.room.limits, maxFollowups}});
  const answer = (action: 'stop' | 'continue', pause: string) => call(`/v1/rooms/${r.room.id}/chains/${id}/${action}?pause=${pause}`, {});
  await answer('continue', old!.pauseId);
  const chain = async () => (await store.listChains(r.room.id)).find(c => c.id === id)!;
  return {r, id, old: old!, answer, chain};
}
it('refuses an outdated answer to a limit once the conversation goes on, and Stop replies still stops it', async () => {
  const {r, id, old, answer, chain} = await continuedElsewhere(4), w = await r.claim(1), before = await chain();
  const run = async () => (await pool.query('SELECT status,cancel_requested,error_code FROM runs WHERE id=$1', [w.lease.runId])).rows[0];
  for (const action of ['stop', 'continue'] as const) await expect(answer(action, old.pauseId)).rejects.toThrow(/409 .*decision_closed_or_changed/);
  expect(await chain()).toEqual(before);
  expect(await run()).toEqual({status: 'running', cancel_requested: false, error_code: null});
  await call(`/v1/rooms/${r.room.id}/chains/${id}/stop`, {});
  expect(await run()).toMatchObject({cancel_requested: true, error_code: 'owner_stopped'});
});
it('refuses an outdated answer to a limit when the conversation has paused again, and takes the current one', async () => {
  const {old, answer, chain} = await continuedElsewhere(0), [now] = (await read()).limits, before = await chain();
  expect(now!.id).toBe(old.id);
  expect(now!.pauseId).not.toBe(old.pauseId);
  for (const action of ['stop', 'continue'] as const) await expect(answer(action, old.pauseId)).rejects.toThrow(/409 .*decision_closed_or_changed/);
  expect(await chain()).toEqual(before);
  expect((await read()).limits).toEqual([now]);
  await answer('stop', now!.pauseId);
  expect((await read()).limits).toEqual([]);
});

it('returns an owner inbox snapshot with the selected room and rejects anonymous requests', async()=>{
  const r=await waitingRoom(store,'Library');
  await r.make('question');
  const path='/v1/inbox?roomId='+r.room.id;
  expect((await workspaces.app.request(path)).status).toBe(401);
  const data=await call<InboxData & {roomItems:unknown[];roomPlans:unknown[]}>(path);
  expect(ownerWaits(data)).toEqual(ownerWaits(await separate()));
  expect(data.roomItems).toEqual(await call('/v1/rooms/'+r.room.id+'/work'));
  expect(data.roomPlans).toEqual(await call('/v1/rooms/'+r.room.id+'/plans'));
});
