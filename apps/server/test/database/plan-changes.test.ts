// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.6: a plan changes while it runs, through a small review. The goal here is a neighbourhood clean-up day.
import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, beforeEach, expect, it} from 'vitest';
import pg from 'pg';
import {CHANGE_QUESTIONS, CompletePost, EventPost, TurnResult, type Feature, type RemoteWork, type WorkPlan} from '@synauta/contracts';
import {applyMigrations} from '../../src/database.js';
import {asAssistant} from '../../src/assistant.js';
import {RunnerStore} from '../../src/runner-store.js';
import {ProtocolRoomStore, chatCapabilities} from './fixtures.js';
import {page, review} from './goal-fixture.js';
import {testSoftware} from './software.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8});
let store: ProtocolRoomStore, runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => {
  const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Changes test',$1) RETURNING id", [randomUUID()]);
  store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store);
});

const FEATURES: Feature[] = ['task-handoff', 'execution-timing', 'dispatch', 'owner-briefing', 'work-planning', 'reviewed-plans', 'criteria-status', 'plan-lead', 'plan-changes'];
const briefing = {done: 'Done.', problems: 'None known.', decision: 'Nothing.', next: 'The plan goes on.'};
const item = (key: string, extra: object = {}) => ({key, title: `Arrange ${key}`, brief: `Arrange ${key} for the day.`, acceptance: [`${key} confirmed`], maker: 'maker', reviewers: ['checker'], ...extra});
const evidence = {reason: 'It holds.', evidence: 'The items say so.'};
const approve = {type: 'verdict', verdict: 'approve', summary: 'Fine.', criteria: CHANGE_QUESTIONS.map((_, i) => ({criterion: i + 1, status: 'met', ...evidence})), briefing};
const ready = {type: 'ready_for_review', summary: 'Arranged.'};

/** A running reviewed plan: park (promised on the goal page), then helpers, posters (waits for helpers), tools and waste in order. */
async function running({level = 'balanced', features = FEATURES, limits = {seconds: 7200}}: {level?: 'careful' | 'balanced' | 'hands_off'; features?: Feature[]; limits?: object} = {}) {
  const room = await store.createRoom({title: 'Neighbourhood', mode: 'collaborative', limits: {}, briefingLanguage: 'en', authorization: {level, rows: {}}});
  const seats: Record<string, {id: string; runner: string}> = {};
  for (const [position, handle] of ['planner', 'critic', 'maker', 'checker'].entries()) {
    const model = await store.createModel({name: handle, providerRef: 'mock', model: handle}), runner = model.executionTarget.slice(7);
    seats[handle] = {id: (await store.addParticipant(room.id, {modelId: model.id, handle, displayName: handle, position})).id, runner};
    await runners.register(runner, {protocol: 'v1', software: testSoftware, features, instances: [{id: model.id, capabilities: chatCapabilities}], repositoryBindings: []});
  }
  // Fair turns between agents are tested elsewhere: here each agent takes its turn when the test says so.
  const claim = async (who: string) => { await pool.query('DELETE FROM admission_rounds WHERE owner_id=$1', [store.ownerId]); return (await runners.claim(seats[who]!.runner, randomUUID())).work; };
  const submit = (w: RemoteWork, result: object) => runners.event(w.instance.executionTarget.slice(7), EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result: TurnResult.parse(result)}}));
  const finish = async (w: RemoteWork, result: object) => { await submit(w, result); await runners.complete(w.instance.executionTarget.slice(7), CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic reply'})); };
  const turn = async (who: string, result: object) => { const w = await claim(who); if (!w) throw new Error(`No turn for ${who}`); await finish(w, result); return w.task!.work!; };
  const plans = store.work.plans, {id} = await plans.create(room.id, {title: 'Clean-up', goal: 'A clean park', planner: {participantId: seats.planner!.id, reviewerId: seats.critic!.id}, limits});
  await turn('planner', {type: 'proposal', goalPage: page, briefing, items: [item('park'), item('helpers'), item('posters', {dependsOn: ['helpers']}), item('tools'), item('waste')]});
  await turn('critic', review);
  const plan = () => plans.get(id), draft = await plan();
  await plans.start(id, draft.items.map(i => i.id), draft.goalDecisionId!);
  const of = (p: WorkPlan, key: string) => p.items.find(i => i.key === key)!;
  const get = async (key: string) => of(await plan(), key);
  const work = async (key: string) => (await store.work.get((await get(key)).workItemId!)).item;
  const verdict = {...approve, criteria: [{criterion: 1, status: 'met', reason: 'Confirmed.'}]};
  /** The maker works on the item whose turn it is, and the checker approves it. */
  const accepted = async () => { await turn('maker', ready); await turn('checker', verdict); };
  /** The planner writes the change for the version it was given, and the critic approves it. */
  const write = (parts: object) => turn('planner', {type: 'change', baseVersion: 0, summary: 'A smaller change.', briefing, ...parts});
  const written = async (parts: object) => { const w = (await claim('planner'))!; await finish(w, {type: 'change', baseVersion: w.task!.work!.planChange!.version, summary: 'A smaller change.', briefing, ...parts}); return w.task!.work!; };
  const reviewed = async (parts: object, more: object = {}) => { await written(parts); return turn('critic', {...approve, ...more}); };
  const last = async () => (await plan()).changes[0]!;
  const card = async () => (await store.work.get((await plan()).changes.find(c => c.workItemId)!.workItemId!)).item;
  const decide = async (decision: 'accept' | 'send_back' | 'stop', note = '') => { const c = await card(); return store.work.decide(c.id, decision, note, [], undefined, c.decision!.decisionId); };
  return {room, seats, claim, submit, finish, turn, plans, id, plan, get, work, accepted, write, written, reviewed, last, card, decide, verdict, ask: (note: string) => plans.revise(id, note)};
}
const refusal = (reason: string) => ({type: 'change_refused', reason, recommendation: `Keep it: ${reason}`, briefing});

it('changes a criterion after review: only the item and what depends on it wait, and other work goes on and starts', async () => {
  const s = await running(), helpers = await s.get('helpers');
  const first = (await s.claim('maker'))!;
  expect(first.task?.work).toMatchObject({planChange: {use: 'ask', version: 1}});
  await expect(s.submit(first, {...ready, planChange: {reason: 'More people come.', items: ['nothing']}})).rejects.toMatchObject({code: 'change_invalid'});
  await s.finish(first, {...ready, planChange: {reason: 'More people come.', items: [helpers.id]}});
  let plan = await s.plan();
  expect(plan.items.map(i => i.held)).toEqual([false, true, true, false, false]);
  // The item that asked goes on to its review, and once it is accepted the next free item starts instead of the held one.
  await s.turn('checker', s.verdict);
  plan = await s.plan();
  expect(plan.items.map(i => i.status)).toEqual(['accepted', 'selected', 'selected', 'queued', 'selected']);
  const writing = (await s.claim('planner'))!, about = writing.task!.work!;
  expect(about).toMatchObject({planChange: {use: 'write', version: 1}, acceptance: CHANGE_QUESTIONS, allowedResults: ['change', 'change_refused', 'blocked', 'question']});
  expect(about.brief).toContain('More people come.');
  expect(about.brief).toContain('helpers confirmed');
  await s.finish(writing, {type: 'change', baseVersion: 1, summary: 'Ten helpers.', update: [{item: helpers.id, acceptance: ['Ten helpers confirmed']}], briefing});
  const checking = await s.turn('critic', approve);
  expect(checking).toMatchObject({planChange: {use: 'review'}, carry: expect.stringMatching(/Before: 1\. helpers confirmed\nAfter: 1\. Ten helpers confirmed/)});
  plan = await s.plan();
  expect(plan).toMatchObject({version: 2, confirmed: {version: 1}});
  expect(plan.items.some(i => i.held)).toBe(false);
  expect(plan.changes).toMatchObject([{step: 'applied', requestedBy: s.seats.maker!.id, reviewedBy: s.seats.critic!.id, reason: 'More people come.', changesGoal: false,
    parts: [{kind: 'criteria', before: '1. helpers confirmed', after: '1. Ten helpers confirmed'}], waited: ['NEI-2 Arrange helpers', 'NEI-3 Arrange posters']}]);
  await s.accepted();
  expect((await s.work('helpers')).acceptance).toEqual(['Ten helpers confirmed']);
});

it('asks the owner about anything the goal page names, its dependencies included, and shows what changes on the page', async () => {
  for (const parts of [{update: [{item: 'park', brief: 'A smaller park.'}]}, {update: [{item: 'park', dependsOn: ['tools']}]}, {update: [{item: 'park', acceptance: ['Two parks confirmed', 'park confirmed']}]}, {split: [{item: 'park', into: [item('north'), item('south')]}]},
    {remove: ['park'], add: [item('hall')], goalPage: {...page, outcomes: [{use: 'A hall', deliveredBy: [{item: 'hall', criterion: 1}]}]}}]) {
    const s = await running();
    await s.ask('A routine clean-up of the text.');
    await s.reviewed(parts);
    expect(await s.last()).toMatchObject({step: 'owner', changesGoal: true});
    expect((await s.card()).decision!.options.map(o => o.action)).toEqual(['accept', 'send_back', 'stop']);
    expect((await s.plan()).version).toBe(1);
    await s.decide('accept');
    expect(await s.plan()).toMatchObject({version: 2, changes: [{step: 'applied'}]});
  }
  const s = await running();
  await s.ask('The park needs the tools first.');
  const w = (await s.claim('planner'))!;
  await expect(s.submit(w, {type: 'change', baseVersion: 1, summary: 'No park.', remove: ['park'], briefing})).rejects.toMatchObject({code: 'change_invalid', details: {problem: expect.stringContaining('goalPage')}});
  await s.finish(w, {type: 'change', baseVersion: 1, summary: 'Scope.', goalPage: {...page, excluded: ['Parking']}, briefing});
  await s.turn('critic', approve);
  expect(await s.last()).toMatchObject({step: 'owner', parts: [{kind: 'goal_page', before: 'Left out: Catering', after: 'Left out: Parking'}]});
  expect((await s.card()).pending?.detail).toMatch(/Before: Left out: Catering\nAfter: Left out: Parking/);
  await s.decide('accept');
  await s.ask('Waste needs the tools.');
  await s.reviewed({update: [{item: 'waste', dependsOn: ['tools']}]});
  expect(await s.last()).toMatchObject({step: 'applied', changesGoal: false});
});

it('keeps that a change was said to affect the goal through a correction and a newer plan version', async () => {
  const parts = {update: [{item: 'helpers', brief: 'Fewer helpers.'}]}, fix = {verdict: 'changes_requested', findings: [{severity: 'low', description: 'Say how many.'}]};
  for (const who of ['maker', 'reviewer', 'older version']) {
    const s = await running();
    await s.ask('Fewer people.');
    if (who === 'older version') {
      const w = (await s.claim('planner'))!, tools = await s.get('tools');
      await s.plans.updateItem(s.id, tools.id, {spec: {...tools.spec, brief: 'Borrow rakes.'}});
      await s.finish(w, {type: 'change', baseVersion: 1, summary: 'Old.', affectsGoal: true, briefing, ...parts});
    } else await s.reviewed({...parts, ...who === 'maker' ? {affectsGoal: true} : {}}, {...fix, ...who === 'reviewer' ? {affectsGoal: true} : {}});
    await s.reviewed(parts);
    expect(await s.last()).toMatchObject({step: 'owner', changesGoal: true});
  }
});

it('asks the owner when the requester, the maker or the reviewer says that the goal changes, and lets the owner keep the plan', async () => {
  const parts = {update: [{item: 'helpers', brief: 'Fewer helpers.'}]};
  for (const who of ['requester', 'maker', 'reviewer']) {
    const s = await running();
    await s.turn('maker', {...ready, planChange: {reason: 'Fewer people.', items: ['helpers'], ...who === 'requester' ? {affectsGoal: true} : {}}});
    await s.reviewed({...parts, ...who === 'maker' ? {affectsGoal: true} : {}}, who === 'reviewer' ? {affectsGoal: true} : {});
    expect(await s.last()).toMatchObject({step: 'owner', changesGoal: true});
    await s.decide('stop');
    expect(await s.plan()).toMatchObject({state: 'running', version: 1, changes: [{step: 'declined'}]});
    expect((await s.get('helpers')).held).toBe(false);
  }
});

it('asks the owner about the total budget at every level, and writes a new confirmed version', async () => {
  const s = await running({level: 'hands_off'});
  await s.ask('It takes longer.');
  await s.reviewed({limits: {seconds: 14400}});
  expect(await s.last()).toMatchObject({step: 'owner', parts: [{kind: 'budget', before: '2 h', after: '4 h'}]});
  await s.decide('accept');
  expect(await s.plan()).toMatchObject({limits: {seconds: 14400}, confirmed: {version: 2, limits: {seconds: 14400}}});
});

it('updates a change for the newer plan before its review, after its review and before the owner agrees', async () => {
  const s = await running({level: 'careful'}), tools = await s.get('tools');
  const edit = async (brief: string) => { await s.plans.updateItem(s.id, tools.id, {spec: {...(await s.get('tools')).spec, brief}}); };
  await s.ask('Fewer helpers.');
  const parts = {update: [{item: 'helpers', brief: 'Five helpers.'}]};
  const w = (await s.claim('planner'))!;
  await edit('Borrow rakes.');
  await s.finish(w, {type: 'change', baseVersion: 1, summary: 'Old.', briefing, ...parts});
  // No review of a change for an older plan.
  expect(await s.claim('critic')).toBeNull();
  const again = await s.written(parts);
  expect(again).toMatchObject({planChange: {version: 2}, carry: expect.stringContaining('item changed: Arrange tools')});
  await edit('Borrow gloves.');
  await s.turn('critic', approve);
  await s.reviewed(parts);
  await edit('Borrow bags.');
  await s.decide('accept');
  expect(await s.last()).toMatchObject({step: 'writing'});
  await s.reviewed(parts);
  await s.decide('accept');
  expect(await s.plan()).toMatchObject({version: 5});
  expect([(await s.get('tools')).spec.brief, (await s.get('helpers')).spec.brief]).toEqual(['Borrow bags.', 'Five helpers.']);
});

it('takes a refused change once more with new evidence, and gives the owner both reasons after a second refusal', async () => {
  for (const choice of ['accept', 'stop'] as const) {
    const s = await running();
    const request = {reason: 'Print in colour.', items: ['posters'], evidence: 'People like colour.'};
    await s.turn('maker', {...ready, planChange: request});
    await s.turn('planner', refusal('Colour costs more.'));
    expect(await s.last()).toMatchObject({step: 'refused', refusals: [{by: s.seats.planner!.id, reason: 'Colour costs more.'}]});
    await s.turn('checker', {...s.verdict, verdict: 'changes_requested', findings: [{severity: 'low', description: 'Name the date.'}]});
    const w = (await s.claim('maker'))!;
    await expect(s.submit(w, {...ready, planChange: request})).rejects.toMatchObject({code: 'change_invalid'});
    await s.finish(w, {...ready, planChange: {...request, evidence: 'The printer is free.'}});
    await s.written({update: [{item: 'posters', brief: 'Colour posters.'}]});
    await s.turn('critic', refusal('Nobody needs colour.'));
    const card = await s.card();
    expect(card.pending?.detail).toMatch(/The printer is free\.[^]*Colour costs more\.[^]*Nobody needs colour\./);
    expect(card.decision).toMatchObject({recommendation: 'Keep it: Nobody needs colour.', options: [{action: 'accept'}, {action: 'stop'}]});
    await s.decide(choice);
    if (choice === 'accept') {
      const writing = (await s.claim('planner'))!;
      expect(writing.task!.work!.allowedResults).not.toContain('change_refused');
      await s.finish(writing, {type: 'change', baseVersion: 1, summary: 'Colour.', update: [{item: 'posters', brief: 'Colour posters.'}], briefing});
      await s.turn('critic', approve);
      expect((await s.get('posters')).spec.brief).toBe('Colour posters.');
    } else {
      expect(await s.last()).toMatchObject({step: 'declined'});
      await s.turn('checker', {...s.verdict, verdict: 'changes_requested', findings: [{severity: 'low', description: 'Name the place.'}]});
      await expect(s.submit((await s.claim('maker'))!, {...ready, planChange: {...request, evidence: 'Still free.'}})).rejects.toMatchObject({code: 'change_invalid', details: {problem: expect.stringContaining('owner kept')}});
    }
  }
});

it('adds, removes and splits items and changes dependencies, and refuses a circle, an unknown item and a repeated key', async () => {
  const s = await running();
  await s.ask('Plan the food, drop the posters, and split the tools.');
  const w = (await s.claim('planner'))!, base = {type: 'change', baseVersion: 1, summary: 'Food.', briefing};
  for (const bad of [{update: [{item: 'helpers', dependsOn: ['posters']}]}, {update: [{item: 'missing', brief: 'x'}]}, {add: [item('tools')]}, {split: [{item: 'tools', into: [item('tools'), item('rakes')]}]}, {add: [item('food', {reviewers: ['nobody']})]}, {update: [{item: 'helpers', brief: 'Arrange helpers for the day.'}]}])
    await expect(s.submit(w, {...base, ...bad})).rejects.toMatchObject({code: 'change_invalid'});
  expect(await s.plan()).toMatchObject({version: 1, items: [{}, {}, {}, {}, {}]});
  await s.finish(w, {...base, add: [item('food')], remove: ['posters'], split: [{item: 'tools', into: [item('rakes'), item('gloves')]}], update: [{item: 'helpers', dependsOn: ['food', 'tools']}]});
  await s.turn('critic', approve);
  const plan = await s.plan(), id = (key: string) => plan.items.find(i => i.key === key)!.id;
  // What an item waits for comes before it.
  expect(plan.items.map(i => i.key)).toEqual(['park', 'tools', 'rakes', 'gloves', 'food', 'helpers', 'waste']);
  expect(plan.items.find(i => i.key === 'helpers')!.dependsOn.sort()).toEqual([id('food'), id('rakes'), id('gloves')].sort());
  expect(plan.changes[0]!.parts.map(p => p.kind)).toEqual(['added', 'dependencies', 'split', 'removed']);
  await s.accepted(); await s.accepted(); await s.accepted();
  expect((await s.plan()).items.map(i => i.status)).toEqual(['accepted', 'selected', 'accepted', 'accepted', 'queued', 'selected', 'selected']);
});

it('lets a running turn end and starts the item over with the changed text, keeping its work', async () => {
  const s = await running();
  await s.accepted();
  const making = (await s.claim('maker'))!, key = 'helpers';
  await s.ask('Say how it is sorted.');
  await s.reviewed({update: [{item: key, acceptance: ['Sorted', 'Collected']}]});
  // The change is made while the turn still runs.
  expect(await s.last()).toMatchObject({step: 'applied'});
  expect((await s.work(key)).acceptance).toEqual([`${key} confirmed`]);
  await s.finish(making, ready);
  expect(await s.work(key)).toMatchObject({state: 'queued', stage: 'make', round: 2, acceptance: ['Sorted', 'Collected'], limits: {rounds: 5}});
  expect((await s.claim('maker'))!.task!.work).toMatchObject({acceptance: ['Sorted', 'Collected'], carry: expect.stringContaining('your earlier work is kept'), previous: [{result: {summary: 'Arranged.'}}]});
});

it('keeps a result that comes while its item waits: it is not accepted under the old criteria, and is used when the change is refused', async () => {
  for (const refused of [false, true]) {
    const s = await running();
    await s.turn('maker', ready);
    const checking = (await s.claim('checker'))!;
    await s.ask('Name the park.');
    const w = (await s.claim('planner'))!;
    await s.finish(w, {type: 'change', baseVersion: 1, summary: 'Name it.', update: [{item: 'park', acceptance: ['Oak Park confirmed']}], briefing});
    await s.finish(checking, s.verdict);
    expect(await s.work('park')).toMatchObject({state: 'queued', currentParticipantId: null});
    expect((await s.get('park')).held).toBe(true);
    // Its place in the order is free meanwhile.
    expect((await s.get('helpers')).status).toBe('queued');
    if (refused) {
      await s.turn('critic', refusal('The name is not known.'));
      expect((await s.work('park')).state).toBe('accepted');
    } else {
      await s.turn('critic', approve);
      await s.decide('accept');
      expect(await s.work('park')).toMatchObject({state: 'queued', acceptance: ['Oak Park confirmed'], criteria: [{status: 'not_checked'}]});
      await s.accepted();
      expect((await s.claim('maker'))!.task!.work).toMatchObject({title: 'NEI-1 Arrange park', stage: 'make', round: 2});
    }
  }
});

it('ends an item that is removed or split after its running turn, and makes a started item wait for a new dependency', async () => {
  const s = await running();
  const making = (await s.claim('maker'))!;
  await s.ask('Split the park booking.');
  await s.reviewed({split: [{item: 'park', into: [item('north', {independent: true}), item('south')]}]});
  await s.decide('accept');
  expect((await s.work('park')).state).toBe('working');
  // Also an independent part waits for the turn that still runs.
  expect((await s.get('north')).workItemId).toBeNull();
  await s.finish(making, ready);
  expect((await s.work('park')).state).toBe('stopped');
  const north = (await s.claim('maker'))!, started = (await s.get('north')).workItemId;
  await s.ask('The north needs the tools.');
  await s.reviewed({update: [{item: 'north', dependsOn: ['tools']}]});
  await s.finish(north, ready);
  expect((await s.work('north')).state).toBe('queued');
  // Work that only comes after the split in the order goes on while a part of it waits for the owner.
  await s.accepted();
  expect((await s.get('helpers')).status).toBe('queued');
  await s.decide('accept');
  const seen: string[] = [];
  for (let w = await s.claim('maker'); w; w = await s.claim('maker')) { seen.push(w.task!.work!.title.split(' ').at(-1)!); await s.finish(w, ready); await s.turn('checker', s.verdict); if (seen.at(-1) === 'tools') await s.turn('checker', s.verdict); }
  // Its result was kept: the maker does not do it again.
  expect(seen).toEqual(['helpers', 'tools', 'posters', 'waste']);
  expect((await s.get('north')).workItemId).toBe(started);
  expect(await s.plan()).toMatchObject({state: 'completed'});

  const other = await running();
  await other.accepted();
  const work = (await other.claim('maker'))!, removed = (await other.get('helpers')).workItemId!;
  await other.ask('No helpers are needed.');
  await other.reviewed({remove: ['helpers'], update: [{item: 'posters', dependsOn: []}]});
  expect((await store.work.get(removed)).item.state).toBe('working');
  await other.finish(work, ready);
  expect((await store.work.get(removed)).item.state).toBe('stopped');
  expect((await other.plan()).items.map(i => i.status)).toEqual(['accepted', 'queued', 'selected', 'selected']);
});

it('turns an owner comment on an accepted result into a change, also in a completed plan, and nothing stops', async () => {
  const s = await running();
  await s.accepted();
  await store.work.note((await s.get('park')).workItemId!, 'We also need a permit.');
  expect(await s.plan()).toMatchObject({state: 'running', changes: [{step: 'writing', requestedBy: null, reason: 'We also need a permit.', items: ['NEI-1 Arrange park'], waited: []}]});
  await s.turn('planner', refusal('The park has one.'));
  for (let w = await s.claim('maker'); w; w = await s.claim('maker')) { await s.finish(w, ready); await s.turn('checker', s.verdict); }
  expect((await s.plan()).state).toBe('completed');
  await store.work.note((await s.get('park')).workItemId!, 'The permit ends on Friday.');
  expect((await s.last()).evidence).toBe('The permit ends on Friday.');
  await s.reviewed({add: [item('permit')]});
  expect(await s.plan()).toMatchObject({state: 'running'});
  await s.accepted();
  expect((await s.plan()).state).toBe('completed');
});

it('waits for the owner under Careful, and for an assistant with the right permissions', async () => {
  const s = await running({level: 'careful'});
  await s.ask('Fewer helpers.');
  await s.reviewed({update: [{item: 'helpers', brief: 'Five helpers.'}]});
  expect(await s.last()).toMatchObject({step: 'owner', changesGoal: false});
  const helper = {name: 'Helper', id: randomUUID(), rooms: [s.room.id], startPlans: false, acceptWork: true};
  await expect(asAssistant(helper, () => s.decide('accept'))).rejects.toMatchObject({code: 'assistant_permission_required'});
  await s.decide('send_back', 'Six helpers.');
  expect((await s.claim('planner'))!.task!.work!.carry).toContain('Six helpers.');
});

it('waits with a blocked item for the change it needs, and turns a split and a lead item into changes', async () => {
  const s = await running();
  await s.turn('maker', {type: 'blocked', reason: 'No park is free.', needed: 'Another date.', briefing, planChange: {reason: 'Use another date.'}});
  expect(await s.work('park')).toMatchObject({state: 'queued', pending: null});
  await s.turn('planner', refusal('The date is fixed.'));
  // Another item took its place meanwhile.
  await s.accepted();
  const w = (await s.claim('maker'))!;
  expect(w.task!.work!.carry).toContain('The date is fixed.');
  await s.finish(w, {type: 'split', reason: 'Two parks.', items: [item('north'), item('south')], briefing});
  // One change at a time: a second request waits for the first.
  await s.ask('Buy gloves.');
  expect((await s.plan()).changes.map(x => x.step)).toEqual(['queued', 'writing', 'refused']);
  expect((await s.written({split: [{item: 'park', into: [item('north'), item('south')]}]})).brief).toContain('"key":"north"');
  await s.turn('critic', approve);
  await s.decide('accept');
  expect(await s.plan()).toMatchObject({changes: [{step: 'writing'}, {step: 'applied'}, {step: 'refused'}]});
  await s.plans.control(s.id, 'stop');
  expect((await s.last()).step).toBe('declined');

  const other = await running();
  await other.plans.update(other.id, {lead: {participantId: other.seats.critic!.id, integration: 'Read it.'}});
  await other.accepted();
  await other.turn('critic', {type: 'lead', summary: 'A permit is missing.', items: [item('permit')], briefing});
  expect(await other.plan()).toMatchObject({items: [{}, {}, {}, {}, {}], changes: [{step: 'writing', requestedBy: other.seats.critic!.id}]});
});

it('offers no change through older connectors, and the owner can still edit what has not started', async () => {
  const s = await running({features: FEATURES.filter(f => f !== 'plan-changes')});
  const w = (await s.claim('maker'))!;
  expect(w.task!.work!.planChange).toBeUndefined();
  await expect(s.submit(w, {...ready, planChange: {reason: 'More.', items: []}})).rejects.toMatchObject({code: 'result_not_allowed_for_stage'});
  await expect(s.ask('More.')).rejects.toMatchObject({code: 'work_connector_update_required'});
  // A split still waits for the owner, as in a plan from before the update.
  await s.finish(w, {type: 'split', reason: 'Two parks.', items: [item('north'), item('south')], briefing});
  const park = await s.work('park');
  expect(park.pending?.kind).toBe('approve_split');
  await store.work.decide(park.id, 'accept', '');
  expect((await s.plan()).items.map(i => i.key).slice(0, 3)).toEqual(['park', 'north', 'south']);
  await s.plans.removeItem(s.id, (await s.get('tools')).id);
  expect((await s.plan()).version).toBe(3);
});
