// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.1 work plans: proposed items, owner selection, and items running one after another.
import {asAssistant} from '../../src/assistant.js';
import * as outbox from '../../src/contitext-outbox.js';
import {checkpoint,enqueueSuggestion} from '../../src/contitext-outbox.js';
import {itemTransition,planTransition,recordDecision} from '../../src/milestones.js';
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, WorkItemCreate, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Plan test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

async function setup() {
  const room = await store.createRoom({title: 'Plan room', mode: 'collaborative', limits: {}});
  const a = await store.createModel({name: 'Maker', providerRef: 'mock', model: 'a'}), b = await store.createModel({name: 'Reviewer', providerRef: 'mock', model: 'b'});
  const maker = await store.addParticipant(room.id, {modelId: a.id, handle: 'maker', displayName: 'Maker', position: 0});
  const reviewer = await store.addParticipant(room.id, {modelId: b.id, handle: 'reviewer', displayName: 'Reviewer', position: 1});
  for (const m of [a, b]) await runners.register(m.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: ['task-handoff', 'execution-timing', 'dispatch', 'work-status'], instances: [{id: m.id, capabilities: chatCapabilities}], repositoryBindings: []});
  return {room, a, b, maker, reviewer};
}
// Not software: a plan for an event, as any owner might start.
const spec = (makerId: string, reviewerId: string, title: string) => WorkItemCreate.parse({title, brief: `${title} for a team offsite in spring.`, acceptance: ['Fits the budget'], makerId, reviewerIds: [reviewerId]});
const claim = async (target: string) => (await runners.claim(target.slice(7), randomUUID())).work;
async function turn(w: RemoteWork, result: TurnResultInput) {
  const runner = w.instance.executionTarget.slice(7);
  await runners.event(runner, EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result}}));
  await runners.complete(runner, CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic turn reply'}));
}
const ready: TurnResultInput = {type: 'ready_for_review', summary: 'Draft ready.', checks: 'Checked the budget.', outputs: []};
const approve: TurnResultInput = {type: 'verdict', verdict: 'approve', summary: 'Looks good.', findings: [], outputs: []};
/** Runs the open item of the plan to Ready for you. */
async function toReady(a: {executionTarget: string}, b: {executionTarget: string}) {
  await turn((await claim(a.executionTarget))!, ready);
  await turn((await claim(b.executionTarget))!, approve);
}

it('proposes items without starting anything, and lets the owner edit, add and remove them first', async ({onTestFinished}) => {
  const {room, a, maker, reviewer} = await setup();
  await recording(room.id);
  onTestFinished(async()=>{await pool.query('UPDATE rooms SET record_milestones=false WHERE id=$1',[room.id]);});
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Team offsite', goal: 'Plan the spring offsite.', items: [spec(maker.id, reviewer.id, 'Choose a venue'), spec(maker.id, reviewer.id, 'Draft the agenda')]});
  expect(plan).toMatchObject({state: 'draft', pending: null});
  expect(plan.items.map(i => [i.position, i.spec.title, i.status])).toEqual([[1, 'Choose a venue', 'proposed'], [2, 'Draft the agenda', 'proposed']]);
  expect(await claim(a.executionTarget)).toBeNull();
  expect(await store.work.list(room.id)).toEqual([]);
  const edited = await store.work.plans.updateItem(plan.id, plan.items[1]!.id, {spec: spec(maker.id, reviewer.id, 'Draft a two-day agenda')});
  expect(edited.items[1]!.spec.title).toBe('Draft a two-day agenda');
  const added = await store.work.plans.addItem(plan.id, spec(maker.id, reviewer.id, 'Book travel'));
  expect(added.items.map(i => i.position)).toEqual([1, 2, 3]);
  const removed = await store.work.plans.removeItem(plan.id, added.items[2]!.id);
  expect(removed.items).toHaveLength(2);
  expect(await entries(room.id)).toEqual([]);
  await expect(store.work.plans.addItem(plan.id, spec(maker.id, randomUUID(), 'Unknown reviewer'))).rejects.toMatchObject({code: 'work_role_unavailable'});
});

it('runs selected items one at a time, starting the next when the owner accepts the previous, and skips unselected ones', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Team offsite', items: ['Choose a venue', 'Draft the agenda', 'Book travel'].map(t => spec(maker.id, reviewer.id, t))});
  const [first, second, third] = plan.items;
  const running = await store.work.plans.start(plan.id, [first!.id, third!.id]);
  expect(running.state).toBe('running');
  expect(running.items.map(i => i.status)).toEqual(['queued', 'proposed', 'selected']);
  await toReady(a, b);
  // The next item waits until the owner accepts this one.
  expect(await claim(a.executionTarget)).toBeNull();
  expect((await store.work.plans.get(plan.id)).items[0]!.status).toBe('ready_for_you');
  await store.work.decide((await store.work.plans.get(plan.id)).items[0]!.workItemId!, 'accept', '');
  const next = await store.work.plans.get(plan.id);
  expect(next.items.map(i => i.status)).toEqual(['accepted', 'proposed', 'queued']);
  expect((await claim(a.executionTarget))?.task?.title).toContain('Book travel');
  const messages = (await pool.query<{body: string}>('SELECT body FROM messages WHERE room_id=$1 ORDER BY seq', [room.id])).rows.map(m => m.body).join('\n');
  expect(messages).toContain('item 1 of 2 started: PR-1 "Choose a venue"');
  expect(messages).toContain('item 2 of 2 started: PR-3 "Book travel"');
  expect(next.items[1]!.id).toBe(second!.id);
});

it('starts every item chosen with Select all at most once, in plan order and after its dependencies', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Offsite', items: ['Choose a venue', 'Draft the agenda', 'Book travel'].map(t => spec(maker.id, reviewer.id, t))});
  const [first, second, third] = plan.items;
  // "Book travel" waits for "Choose a venue" and may run beside the order once it is accepted.
  await store.work.plans.updateItem(plan.id, third!.id, {dependsOn: [first!.id], independent: true});
  const all = [third!.id, first!.id, second!.id, first!.id];
  const running = await store.work.plans.start(plan.id, all);
  expect(running.items.map(i => i.status)).toEqual(['queued', 'selected', 'selected']);
  // A second Start with the same items, as after a stale page, starts nothing again.
  const again = await store.work.plans.start(plan.id, all);
  expect(again.items.map(i => [i.status, i.workItemId])).toEqual(running.items.map(i => [i.status, i.workItemId]));
  expect(await store.work.list(room.id)).toHaveLength(1);
  await toReady(a, b);
  await store.work.decide(again.items[0]!.workItemId!, 'accept', '');
  const next = await store.work.plans.get(plan.id);
  expect(next.items.map(i => i.status)).toEqual(['accepted', 'queued', 'queued']);
  expect(new Set(next.items.map(i => i.workItemId)).size).toBe(3);
});

it('finishes when every selected item has ended, and continues when more items are selected', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Offsite', items: [spec(maker.id, reviewer.id, 'Choose a venue'), spec(maker.id, reviewer.id, 'Draft the agenda')]});
  await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  await toReady(a, b);
  await store.work.decide((await store.work.plans.get(plan.id)).items[0]!.workItemId!, 'accept', '');
  expect((await store.work.plans.get(plan.id)).state).toBe('completed');
  const more = await store.work.plans.start(plan.id, [plan.items[1]!.id]);
  expect(more).toMatchObject({state: 'running'});
  expect(more.items[1]!.status).toBe('queued');
});

it('pauses for the owner when an item is stopped, and resumes with the next item', async () => {
  const {room, a, maker, reviewer} = await setup();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Offsite', items: [spec(maker.id, reviewer.id, 'Choose a venue'), spec(maker.id, reviewer.id, 'Draft the agenda')]});
  const started = await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await store.work.decide(started.items[0]!.workItemId!, 'stop', 'Venue is decided elsewhere.');
  const paused = await store.work.plans.get(plan.id);
  expect(paused).toMatchObject({state: 'paused'});
  expect(paused.pending).toContain('ended as stopped');
  // The next item waits for the stopped one (the one-at-a-time order).
  expect(paused.items[1]).toMatchObject({status: 'blocked', blockedBy: 'PR-1 "Choose a venue" ended as stopped'});
  const resumed = await store.work.plans.control(plan.id, 'resume');
  expect(resumed).toMatchObject({state: 'running', pending: null});
  expect(resumed.items[1]!.status).toBe('queued');
  expect(resumed.items[0]!.waived).toBe(true);
  expect(await claim(a.executionTarget)).not.toBeNull();
});

it('pauses when an item cannot start, without leaving a partial work item, and refuses changes to started items', async () => {
  const {room, maker, reviewer} = await setup();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Offsite', items: [spec(maker.id, reviewer.id, 'Choose a venue')]});
  await store.updateParticipant(room.id, reviewer.id, {enabled: false});
  const paused = await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  expect(paused).toMatchObject({state: 'paused'});
  expect(paused.pending).toContain('work_role_unavailable');
  expect(paused.items[0]!.workItemId).toBeNull();
  expect(await store.work.list(room.id)).toEqual([]);
  await store.updateParticipant(room.id, reviewer.id, {enabled: true});
  const running = await store.work.plans.control(plan.id, 'resume');
  expect(running.items[0]!.status).toBe('queued');
  await expect(store.work.plans.updateItem(plan.id, plan.items[0]!.id, {selected: false})).rejects.toMatchObject({code: 'work_plan_item_started'});
  await expect(store.work.plans.removeItem(plan.id, plan.items[0]!.id)).rejects.toMatchObject({code: 'work_plan_item_started'});
});

it('pauses with no linked item when the first turn of an item cannot start', async () => {
  const {room, a, maker, reviewer} = await setup();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Offsite', items: [spec(maker.id, reviewer.id, 'Choose a venue')]});
  // The maker's connection is revoked after the item was proposed: the role exists, its target does not.
  await pool.query("UPDATE runners SET status='revoked' WHERE id=$1", [a.executionTarget.slice(7)]);
  const paused = await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  expect(paused).toMatchObject({state: 'paused'});
  expect(paused.pending).toContain('could not start');
  expect(paused.items[0]).toMatchObject({workItemId: null, status: 'selected'});
  expect(await store.work.list(room.id)).toEqual([]);
});

it('pauses with no linked item when an item has no allowance to start', async () => {
  const {room, a, maker, reviewer} = await setup();
  // A cost limit holds only a metered agent (P5).
  await store.updateModel(a.id, {billing: 'metered'});
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Offsite', items: [WorkItemCreate.parse({...spec(maker.id, reviewer.id, 'Choose a venue'), limits: {costUsd: 0}})]});
  const paused = await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  expect(paused).toMatchObject({state: 'paused'});
  expect(paused.items[0]).toMatchObject({workItemId: null, status: 'selected'});
});

it('stops a plan: no further items start, and a stopped plan takes no changes', async () => {
  const {room, a, b, maker, reviewer} = await setup();
  const plan = await store.work.plans.create(room.id, {autonomy: 'every_step', title: 'Offsite', items: [spec(maker.id, reviewer.id, 'Choose a venue'), spec(maker.id, reviewer.id, 'Draft the agenda')]});
  await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  await store.work.plans.control(plan.id, 'stop');
  await toReady(a, b);
  await store.work.decide((await store.work.plans.get(plan.id)).items[0]!.workItemId!, 'accept', '');
  const stopped = await store.work.plans.get(plan.id);
  expect(stopped.state).toBe('stopped');
  expect(stopped.items.map(i => i.status)).toEqual(['accepted', 'selected']);
  await expect(store.work.plans.start(plan.id, [plan.items[1]!.id])).rejects.toMatchObject({code: 'work_plan_stopped'});
});

async function recording(id:string) {
  await pool.query("UPDATE rooms SET contitext_project='example/demo',contitext_connection=gen_random_uuid(),record_milestones=true WHERE id=$1",[id]);
}
async function entries(id:string) {
  return (await pool.query("SELECT *,due_at<=now() AS due FROM contitext_outbox WHERE room_id=$1 ORDER BY created_at",[id])).rows;
}

it('records three accepted items as one plan handoff, with distinct decisions and one UTC checkpoint', async ({onTestFinished})=>{
  const {room,a,b,maker,reviewer} = await setup();
  await recording(room.id);
  onTestFinished(async()=>{await pool.query('UPDATE rooms SET record_milestones=false WHERE id=$1',[room.id]);});
  const plans = store.work.plans;
  const plan = await plans.create(room.id,{autonomy:'every_step',title:'Spring',items:['Venue','Travel','Agenda'].map(t=>spec(maker.id,reviewer.id,t))});
  const running = await plans.start(plan.id,plan.items.map(i=>i.id),undefined,true);
  await plans.updateItem(plan.id,plan.items[2]!.id,{spec:spec(maker.id,reviewer.id,'Short agenda')});
  const first = running.items[0]!.workItemId!;
  await turn((await claim(a.executionTarget))!,{type:'question',question:'Which dates?',options:[]});
  expect((await entries(room.id)).filter(r=>r.due)).toHaveLength(1);
  await asAssistant({id:randomUUID(),name:'Planner',rooms:[room.id],acceptWork:false,startPlans:false},
    ()=>store.work.decide(first,'answer','May for better weather.'));
  await toReady(a,b);
  await store.work.decide(first,'send_back','Include accessible seating.');
  await runners.register(b.executionTarget.slice(7),{protocol:'v1',software:testSoftware,
    features:['task-handoff','execution-timing','dispatch','owner-briefing'],instances:[{id:b.id,capabilities:chatCapabilities}],repositoryBindings:[]});
  for (let i=0;i<3;i++) {
    await turn((await claim(a.executionTarget))!,{...ready,summary:`Result ${i}. `+'Detail. '.repeat(150)});
    await turn((await claim(b.executionTarget))!,{...approve,briefing:{
      done:'Reviewed.',problems:`Open point ${i}. `+'Details. '.repeat(25),decision:'Accept.',next:`Follow up ${i}.`}});
    const item = (await plans.get(plan.id)).items[i]!;
    await store.work.decide(item.workItemId!,'accept','');
    const queued = await entries(room.id);
    expect(queued.filter(r=>r.kind==='handoff')).toHaveLength(0);
    expect(queued.filter(r=>r.kind==='checkpoint')).toHaveLength(1);
  }
  const queued = await entries(room.id);
  expect(queued.filter(r=>r.kind==='decision').map(r=>r.payload.text)).toEqual([
    expect.stringContaining('Short agenda'),expect.stringContaining('May for better weather.'),expect.stringContaining('Include accessible seating.')]);
  expect(queued.find(r=>r.payload.text.includes('May for better weather.')).actor).toEqual({kind:'agent',name:'Assistant Planner'});
  const daily = queued.find(r=>r.kind==='checkpoint');
  expect(daily.due).toBe(false);
  expect(daily.due_at.toISOString()).toMatch(/T00:00:00.000Z$/);
  expect(daily.payload.text).toContain('PR-1 Venue, PR-2 Travel, PR-3 Short agenda');
  // Move the plan's closing event across UTC midnight before the worker has run.
  const update = outbox.checkpoint;
  const midnight = vi.spyOn(outbox,'checkpoint').mockImplementation((c,roomId,planId,change)=>update(c,roomId,planId,change,daily.due_at));
  try { await plans.control(plan.id,'accept'); } finally { midnight.mockRestore(); }
  await expect(plans.control(plan.id,'accept')).rejects.toThrow();
  const all = await entries(room.id);
  expect(all).toHaveLength(5);
  const end = all.filter(r=>r.kind==='handoff');
  expect(end).toHaveLength(1);
  expect(end[0].payload).toMatchObject({target:{kind:'plan',id:plan.id},next_action:'Follow up 2.'});
  const text=end[0].payload.text;
  expect(text).toContain('completed');
  for (const [i,title] of ['Venue','Travel','Short agenda'].entries()) {
    expect(text).toContain(`${title} — Result ${i}.`);
    expect(text).toContain(`${title} — Open point ${i}.`);
  }
  expect(text).toContain('…');
  expect(JSON.stringify(all)).not.toContain('Synthetic turn reply');
});

it('includes queued and unstarted selected items when a plan stops',async ({onTestFinished})=>{
  const {room,a,b,maker,reviewer}=await setup();
  await recording(room.id);
  onTestFinished(async()=>{await pool.query('UPDATE rooms SET record_milestones=false WHERE id=$1',[room.id]);});
  const plans=store.work.plans;
  const plan=await plans.create(room.id,{title:'Spring',autonomy:'every_step',items:['Venue','Travel','Agenda'].map(t=>spec(maker.id,reviewer.id,t))});
  const running=await plans.start(plan.id,plan.items.map(i=>i.id));
  await toReady(a,b);
  await store.work.decide(running.items[0]!.workItemId!,'accept','');
  await plans.control(plan.id,'stop',false,undefined,'Trip cancelled.');
  expect(await entries(room.id)).toMatchObject([{kind:'handoff',payload:{
    text:expect.stringMatching(/Trip cancelled[\s\S]*Venue — Draft ready[\s\S]*Open: PR-2 Travel \(queued\)[\s\S]*PR-3 Agenda \(not started\)/)}}]);
});

it('records one reason for accepting despite a review objection',async ({onTestFinished})=>{
  const {room,a,b,maker,reviewer}=await setup();
  await recording(room.id);
  onTestFinished(async()=>{await pool.query('UPDATE rooms SET record_milestones=false WHERE id=$1',[room.id]);});
  const item=await store.work.create(room.id,WorkItemCreate.parse({...spec(maker.id,reviewer.id,'Venue'),limits:{rounds:1}}));
  await turn((await claim(a.executionTarget))!,ready);
  await turn((await claim(b.executionTarget))!,{type:'verdict',verdict:'changes_requested',summary:'Cost too high.',
    findings:[{severity:'medium',location:'Venue',description:'Check price.',repeated:false}],outputs:[]});
  await store.work.decide(item.id,'accept','The price includes catering.');
  expect((await entries(room.id)).filter(r=>r.kind==='decision')).toMatchObject([{payload:{
    text:expect.stringContaining('The price includes catering.')}}]);
});

it('cancels the same-day checkpoint on stop, even if an active child later finishes',async ({onTestFinished})=>{
  const {room,a,b,maker,reviewer}=await setup();
  await recording(room.id);
  onTestFinished(async()=>{await pool.query('UPDATE rooms SET record_milestones=false WHERE id=$1',[room.id]);});
  const plans=store.work.plans;
  const p=await plans.create(room.id,{title:'Spring',autonomy:'every_step',items:[spec(maker.id,reviewer.id,'Venue')]});
  const run=await plans.start(p.id,[p.items[0]!.id]);
  await toReady(a,b);
  expect((await entries(room.id)).map(r=>r.kind)).toEqual(['checkpoint']);
  await plans.control(p.id,'stop',false,undefined,'Venue unavailable.');
  await store.work.decide(run.items[0]!.workItemId!,'accept','');
  expect(await entries(room.id)).toMatchObject([{kind:'handoff',payload:{text:expect.stringContaining('Venue unavailable.')}}]);
});

it('keeps chat, progress, turns, ordinary questions, approvals, retries and review rounds out of standalone handoffs',async ({onTestFinished})=>{
  const {room,a,b,maker,reviewer}=await setup();
  await recording(room.id);
  onTestFinished(async()=>{await pool.query('UPDATE rooms SET record_milestones=false WHERE id=$1',[room.id]);});
  await store.postMessage(room.id,'Unrelated chat',randomUUID());
  const item=await store.work.create(room.id,{...spec(maker.id,reviewer.id,'Venue'),planFirst:true});
  await turn((await claim(a.executionTarget))!,{type:'plan',plan:'Compare venues.'});
  await store.work.decide(item.id,'accept','');
  const w=(await claim(a.executionTarget))!;
  await runners.event(a.executionTarget.slice(7),EventPost.parse({runId:w.lease.runId,fencingToken:w.lease.fencingToken,sequence:1,event:{type:'work_status',state:'working',summary:'Comparing venues'}}));
  expect(await entries(room.id)).toEqual([]);
  await runners.complete(a.executionTarget.slice(7),CompletePost.parse({runId:w.lease.runId,fencingToken:w.lease.fencingToken,status:'failed',errorCode:'adapter_failed',text:''}));
  expect(await entries(room.id)).toEqual([]);
  await store.work.decide(item.id,'answer','Retry the failed turn.');
  await turn((await claim(a.executionTarget))!,{type:'question',question:'Which day?',options:[]});
  expect(await entries(room.id)).toEqual([]);
  await store.work.decide(item.id,'answer','');
  await toReady(a,b);
  expect(await entries(room.id)).toEqual([]);
  await store.work.decide(item.id,'send_back','');
  await toReady(a,b);
  expect(await entries(room.id)).toEqual([]);
  await store.work.decide(item.id,'accept','');
  expect(await entries(room.id)).toMatchObject([{kind:'handoff',payload:{target:{kind:'item',id:item.id},text:expect.stringContaining('Draft ready.')}}]);
  const other=await store.work.create(room.id,spec(maker.id,reviewer.id,'Travel'));
  await store.work.decide(other.id,'stop','Trip cancelled.');
  expect((await entries(room.id))[1].payload.text).toContain('Trip cancelled.');
});

it('freezes only open plans at the UTC boundary and keeps each room separate',async({onTestFinished})=>{
  const one=await setup(), two=await setup();
  const a=randomUUID(), b=randomUUID();
  const accepted={title:'A',accepted:{id:randomUUID(),title:'Venue'},actor:{kind:'person' as const,name:'Room owner'}};
  const wait={title:'B',actor:{kind:'agent' as const,name:'Coordinator'}};
  const before=new Date('2025-01-31T23:59:59.999Z'), after=new Date('2025-02-01T00:00:00Z');
  for (const {room} of [one,two]) {
    await recording(room.id);
    onTestFinished(async()=>{await pool.query('UPDATE rooms SET record_milestones=false WHERE id=$1',[room.id]);});
  }
  await store.transaction(async c=>{
    await checkpoint(c,one.room.id,a,accepted,before);
    await checkpoint(c,one.room.id,a,accepted,before);
    await checkpoint(c,one.room.id,b,wait,before);
    await checkpoint(c,two.room.id,b,wait,before);
    await checkpoint(c,one.room.id,b,null,before);
    await checkpoint(c,one.room.id,a,null,after);
    await checkpoint(c,one.room.id,b,wait,after);
  });
  const rows=await entries(one.room.id);
  expect(rows).toHaveLength(2);
  const first=rows.find(r=>r.payload.text.includes('2025-01-31'));
  expect(first.due_at).toEqual(after);
  expect(first.payload.text.match(/Venue/g)).toHaveLength(1);
  expect(first.payload.text).not.toContain('Requested owner input');
  const second=rows.find(r=>r.payload.text.includes('2025-02-01'));
  expect(second.payload.text).toContain('Requested owner input');
  expect(second.payload.text).not.toContain('Venue');
  expect(await entries(two.room.id)).toHaveLength(1);
});

it('does not queue automatic, scheduled or marked results without a recording project',async()=>{
  const {room}=await setup();
  const row={room_id:room.id,id:randomUUID(),decision_id:randomUUID(),title:'Plan'};
  for (const value of [false,null,true]) {
    await pool.query("UPDATE rooms SET contitext_connection=gen_random_uuid(),record_milestones=$2,contitext_project=CASE WHEN $2 THEN NULL ELSE 'team/demo' END WHERE id=$1",[room.id,value]);
    await store.transaction(async c=>{
      await recordDecision(c,row,'plan','example','Revised','Shorter agenda');
      await planTransition(c,row,'done',true);
      await planTransition(c,row,'completed',false);
      await itemTransition(c,row,'accepted');
      await enqueueSuggestion(c,room.id,randomUUID(),{kind:'question',text:'When?',agent:'Maker',target:{kind:'plan',id:row.id}});
    });
    expect(await entries(room.id)).toEqual([]);
  }
});

it('records definitive failures, a marked result and automatic completion once per event, atomically',async({onTestFinished})=>{
  const {room}=await setup();
  await recording(room.id);
  onTestFinished(async()=>{await pool.query('UPDATE rooms SET record_milestones=false WHERE id=$1',[room.id]);});
  const row={room_id:room.id,id:randomUUID(),decision_id:randomUUID(),title:'Plan'};
  const work={...row,id:randomUUID(),title:'Venue'};
  const turnId=randomUUID();
  const mark={kind:'question' as const,agent:'Analyst',text:'Confirm seating?',target:{kind:'item' as const,id:work.id}};
  await expect(store.transaction(async c=>{
    await planTransition(c,row,'failed',false,'No venue available.');
    throw new Error('rollback');
  })).rejects.toThrow('rollback');
  expect(await entries(room.id)).toEqual([]);
  await store.transaction(async c=>{
    await enqueueSuggestion(c,room.id,turnId,mark);
    await enqueueSuggestion(c,room.id,turnId,{...mark,text:'Second suggestion'});
  });
  expect(await entries(room.id)).toMatchObject([{kind:'question',due:false,payload:{text:mark.text}}]);
  const complete={...row,id:randomUUID(),decision_id:randomUUID()};
  await store.transaction(async c=>{
    for (let i=0;i<2;i++) {
      await planTransition(c,row,'failed',false,'No venue available.');
      await itemTransition(c,work,'failed','Budget exhausted.');
      await planTransition(c,complete,'completed',false);
    }
  });
  const rows=await entries(room.id);
  expect(rows).toHaveLength(4);
  expect(rows.every(r=>r.due)).toBe(true);
  expect(rows.find(r=>r.payload.target.id===row.id).payload.text).toContain('No venue available.');
  expect(rows.find(r=>r.kind==='handoff' && r.payload.target.id===work.id).payload.text).toContain('Budget exhausted.');
  expect(rows.find(r=>r.payload.target.id===complete.id).actor.name).toBe('Synauta automation');
});

it('keeps the accepting assistant and final briefing across an asynchronous finish',async ({onTestFinished})=>{
  const {room,a,b,maker,reviewer}=await setup();
  await recording(room.id);
  onTestFinished(async()=>{await pool.query('UPDATE rooms SET record_milestones=false WHERE id=$1',[room.id]);});
  const item=await store.work.create(room.id,{...spec(maker.id,reviewer.id,'Venue'),finishInstruction:'Prepare booking details.'});
  await toReady(a,b);
  await asAssistant({id:randomUUID(),name:'Planner',rooms:[room.id],acceptWork:true,startPlans:false},
    ()=>store.work.decide(item.id,'accept',''));
  expect(await entries(room.id)).toEqual([]);
  await runners.register(a.executionTarget.slice(7),{protocol:'v1',software:testSoftware,
    features:['task-handoff','execution-timing','dispatch','owner-briefing'],instances:[{id:a.id,capabilities:chatCapabilities}],repositoryBindings:[]});
  await turn((await claim(a.executionTarget))!,{type:'ready_for_review',summary:'Booking prepared.',outputs:[],checks:'',
    briefing:{done:'Reserved the hall.',problems:'Catering undecided.',decision:'No decision needed.',next:'Choose a menu.'}});
  const [entry]=await entries(room.id);
  expect(entry.actor).toEqual({kind:'agent',name:'Assistant Planner'});
  expect(entry.payload.text).toMatch(/Booking prepared.*Reserved the hall.*Catering undecided/);
  expect(entry.payload.next_action).toBe('Choose a menu.');
});

it('closes once with one automatic handoff and no second acceptance', async ({onTestFinished}) => {
  const {room,a,b,maker,reviewer} = await setup();
  await recording(room.id);
  onTestFinished(async()=>{await pool.query('UPDATE rooms SET record_milestones=false WHERE id=$1',[room.id]);});
  const plans = store.work.plans;
  const plan = await plans.create(room.id,{autonomy:'every_step',title:'Offsite',items:[spec(maker.id,reviewer.id,'Venue')]});
  const ids = plan.items.map(i=>i.id);
  const running = await plans.start(plan.id,ids);
  await toReady(a,b);
  const id = running.items[0]!.workItemId!;
  const before = (await store.work.get(id)).item.decision!;
  expect(before.waitingSince).toBeTruthy();
  await pool.query("UPDATE work_items SET updated_at=updated_at + interval '1 hour' WHERE id=$1",[id]);
  expect((await store.work.get(id)).item.decision).toMatchObject({decisionId:before.decisionId,waitingSince:before.waitingSince});
  expect((await plans.get(plan.id)).state).toBe('running');
  await store.work.decide(id,'accept','');
  expect(await plans.get(plan.id)).toMatchObject({state:'completed',decision:null,waitingFor:null});
  await plans.start(plan.id,ids);
  expect((await entries(room.id)).filter(r=>r.kind==='handoff')).toHaveLength(1);
});
