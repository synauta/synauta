// SPDX-License-Identifier: AGPL-3.0-only
// C1: a database made by the 0.4.5 migrations is upgraded. Nothing may be automatic afterwards that was not before.
import {legacyPlan} from './legacy-plan.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, expect, it } from 'vitest';
import pg from 'pg';
import { AuthorizationRow, authorizationValue, CompletePost, EventPost, WorkItemCreate, WorkLimits, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { RunnerStore } from '../../src/runner-store.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { testSoftware } from './software.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const admin = new pg.Pool({connectionString: url, max: 1}), name = `synauta_test_up_${randomBytes(4).toString('hex')}`;
const own = new URL(url); own.pathname = `/${name}`;
let pool: pg.Pool, store: ProtocolRoomStore, runners: RunnerStore, folder: string;

const REPO = 'example/fair', SWITCHES = ['acceptReview', 'extendLimits', 'retryFailure', 'repeatFinding', 'scopedSplit', 'optionalChecks', 'integrate'] as const;
type Case = {delegation?: object | null; grants?: string[]; plans?: ('milestones' | 'every_step')[]; planState?: string; lead?: boolean; minutes?: number | null; status?: string;
  /** What is automatic afterwards: rows, exceptions as `row target`, and whether the room's timer still runs. */
  rows?: string[]; named?: string[]; timer?: boolean};
const on = (off?: string) => ({enabled: true, ...Object.fromEntries(SWITCHES.map(s => [s, s !== off]))});
const git = (...actions: string[]) => actions.map(a => `own_work git:${a}:${REPO}:next`);
const CASES: Record<string, Case> = {
  'delegation on': {delegation: on(), rows: ['accept', 'share']},
  'delegation on, with defaults left out': {delegation: {enabled: true}, rows: ['accept', 'share']},
  'without acceptReview': {delegation: on('acceptReview'), rows: ['share']},
  'without extendLimits': {delegation: on('extendLimits'), rows: ['accept', 'share']},
  'without retryFailure': {delegation: on('retryFailure'), rows: ['accept', 'share']},
  'without repeatFinding': {delegation: on('repeatFinding'), rows: ['accept', 'share']},
  'without scopedSplit': {delegation: on('scopedSplit'), rows: ['accept', 'share']},
  'without optionalChecks': {delegation: on('optionalChecks'), rows: ['share']},
  'without integrate': {delegation: on('integrate'), rows: ['accept']},
  'delegation off, with stored switches and grants': {delegation: {...on(), enabled: false}, grants: ['pushBranch', 'integrate'], timer: true},
  'one grant': {delegation: on(), grants: ['pushBranch'], rows: ['accept', 'share'], named: git('pushBranch')},
  'some grants': {delegation: on(), grants: ['createBranch', 'integrate'], rows: ['accept', 'share'], named: git('createBranch')},
  'all grants': {delegation: on('integrate'), grants: ['createBranch', 'pushBranch', 'openReview', 'integrate'], rows: ['accept'], named: git('createBranch', 'openReview', 'pushBranch')},
  'a plan at milestones': {plans: ['milestones'], named: ['accept plan', 'own_work approach', 'share plan'], timer: true},
  'a plan at every step': {plans: ['every_step']},
  'mixed plans': {plans: ['milestones', 'every_step']},
  'only ended plans': {plans: ['milestones', 'every_step'], planState: 'completed', timer: true},
  'every decision waits': {plans: ['milestones'], minutes: null, named: ['accept plan', 'own_work approach', 'share plan']},
  'a plan with a lead': {delegation: on(), plans: ['milestones'], lead: true, rows: ['accept', 'share']},
  'archived': {delegation: on(), status: 'archived', rows: ['accept', 'share']},
};
const rooms: Record<string, {id: string; plans: string[]}> = {};

beforeAll(async () => {
  await admin.query(`CREATE DATABASE "${name}"`);
  pool = new pg.Pool({connectionString: own.toString(), max: 6});
  // The migrations up to 0.4.5: the same files, with a journal that ends before this item's migration.
  folder = await mkdtemp(join(tmpdir(), 'synauta-migrations-'));
  await cp(fileURLToPath(new URL('../../migrations', import.meta.url)), folder, {recursive: true});
  const path = join(folder, 'meta/_journal.json'), journal = JSON.parse(await readFile(path, 'utf8')) as {entries: {idx: number}[]};
  await writeFile(path, JSON.stringify({...journal, entries: journal.entries.filter(e => e.idx < 80)}));
  await migrate(drizzle(pool), {migrationsFolder: folder});

  const owner = (await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Upgrade test',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
  store = new ProtocolRoomStore(pool, owner); runners = new RunnerStore(store);
  const insert = async (table: string, values: Record<string, unknown>) => (await pool.query<{id: string}>(`INSERT INTO ${table}(${Object.keys(values).map(k => `"${k}"`).join(',')}) VALUES (${Object.keys(values).map((_, i) => `$${i + 1}`).join(',')}) RETURNING id`, Object.values(values))).rows[0]!.id;
  const agent = await insert('participant_templates', {owner_id: owner, name: 'Lead', provider_ref: 'mock', model: 'm'});
  let n = 0;
  for (const [title, c] of Object.entries(CASES)) {
    const id = await insert('rooms', {owner_id: owner, title, code: `R${String.fromCharCode(65 + n++)}`, mode: 'collaborative', limits: '{}', status: c.status ?? 'active', delegation: c.delegation ? JSON.stringify(c.delegation) : null, decide_after_minutes: c.minutes === undefined ? 60 : c.minutes,
      standing_grants: JSON.stringify(c.grants ? [{repository: REPO, base: 'next', actions: c.grants, revision: randomUUID()}] : [])});
    const lead = c.lead ? await insert('room_participants', {room_id: id, template_id: agent, handle: 'lead', display_name: 'Lead', position: 9}) : null, plans = [];
    for (const [i, autonomy] of (c.plans ?? []).entries()) plans.push(await insert('work_plans', {owner_id: owner, room_id: id, ref: i + 1, title: `Plan ${i + 1}`, autonomy, state: c.planState ?? 'draft', lead_id: lead}));
    if (plans[0]) await pool.query("INSERT INTO work_plan_events(plan_id,type,detail) VALUES ($1,'changed',$2)", [plans[0], JSON.stringify({autonomy: 'milestones', title: 'Plan'})]);
    rooms[title] = {id, plans};
  }
  // An old item with what delegation did, and what the owner undid.
  const seat = await insert('room_participants', {room_id: rooms['delegation on']!.id, template_id: agent, handle: 'maker', display_name: 'Maker', position: 8});
  const accepted = {owner_id: owner, room_id: rooms['delegation on']!.id, ref: 1, title: 'Old work', brief: 'Old.', acceptance: '[]', playbook: 'make_and_review', playbook_snapshot: '{"version":1}', maker_id: seat, reviewer_ids: JSON.stringify([seat]), state: 'accepted', outcome: 'completed', stage: 'review', limits: JSON.stringify(WorkLimits.parse({}))};
  const item = await insert('work_items', accepted);
  for (const [type, detail] of [['delegated', {rule: 'acceptReview', description: 'Accepted the reviewed work.', readOnly: true}], ['delegation_undone', {rule: 'acceptReview', events: []}]] as const)
    await pool.query('INSERT INTO work_events(work_item_id,type,detail) VALUES ($1,$2,$3)', [item, type, JSON.stringify(detail)]);
  oldItem = item;
  const spec = WorkItemCreate.parse({title: 'Try the map', brief: 'Read the map.', playbook: 'review', reviewerIds: [seat]});
  for (const state of ['running','paused']) {
    const id = await insert('work_plans', {owner_id: owner, room_id: rooms['delegation on']!.id, ref: state === 'running' ? 3 : 4,
      title: 'Park map', state, autonomy: 'every_step', pending: state === 'paused' ? 'Check the map' : null});
    await insert('work_plan_items', {plan_id: id, position: 1, ref: state === 'running' ? 2 : 3, spec: JSON.stringify(spec),
      milestone: 'Read the map', selected: true, milestone_at: state === 'paused' ? new Date() : null,
      work_item_id: state === 'running' ? item : await insert('work_items', {...accepted, ref: 3})});
    oldPlans.push(id);
  }
  // C5: a plan paused for the experimental lead's question, an item parked for the lead, and an open lead turn.
  const leadRoom = rooms['a plan with a lead']!.id;
  const leadSeat = await insert('room_participants', {room_id: leadRoom, template_id: agent, handle: 'old-lead', display_name: 'Old lead', position: 7});
  leadPlan = await insert('work_plans', {owner_id: owner, room_id: leadRoom, ref: 9, title: 'Asked plan', state: 'paused', lead_id: leadSeat, integration: 'Merge it.',
    lead_ask: JSON.stringify({question: 'Which park?', options: ['North', 'South'], recommendation: 'North'}), briefing: JSON.stringify({reason: 'plan_lead_ask', question: 'Which park?', options: ['North', 'South'], recommendation: 'North'}), paused_at: new Date()});
  parked = await insert('work_items', {...accepted, room_id: leadRoom, ref: 20, maker_id: leadSeat, reviewer_ids: '[]', state: 'waiting_for_agent', stage: 'make', outcome: null, pending: JSON.stringify({kind: 'with_lead', detail: 'Settling.'})});
  leadTurn = await insert('work_items', {...accepted, room_id: leadRoom, ref: 21, maker_id: leadSeat, reviewer_ids: '[]', playbook: 'lead', state: 'working', stage: 'lead', outcome: null});
  // A running plan whose only work is an open turn of its lead.
  leadRunning = await insert('work_plans', {owner_id: owner, room_id: leadRoom, ref: 10, title: 'Running plan', state: 'running', lead_id: leadSeat});
  await insert('work_items', {...accepted, room_id: leadRoom, ref: 22, maker_id: leadSeat, reviewer_ids: '[]', playbook: 'lead', state: 'queued', stage: 'lead', outcome: null, references: JSON.stringify({lead: {planId: leadRunning}})});
  await applyMigrations(pool);
}, 120_000);
let oldItem: string, leadPlan: string, parked: string, leadTurn: string, leadRunning: string;
const oldPlans: string[] = [];

it('keeps running and waiting plans without retroactive review and preserves their milestone stops', async () => {
  const [running, paused] = oldPlans;
  expect(await store.work.plans.get(running!)).toMatchObject({state: 'running', planningItemId: null, items: [{waitForMe: true}]});
  const waiting = await store.work.plans.get(paused!);
  expect(waiting).toMatchObject({state: 'paused', pending: 'Check the map', planningItemId: null, items: [{waitForMe: true}]});
  expect(waiting.reviewerId).toBeUndefined();
  await store.work.plans.control(running!, 'pause');
  expect(await store.work.plans.control(running!, 'resume')).toMatchObject({state: 'paused', pending: 'Read the map'});
  for (const id of oldPlans) expect(await store.work.plans.control(id, 'resume')).toMatchObject({state: 'completed', planningItemId: null});
});
it('keeps the lead of an experimental plan, and gives what waited for it to the owner', async () => {
  const columns = (await pool.query<{column_name: string}>("SELECT column_name FROM information_schema.columns WHERE table_name='work_plans'")).rows.map(r => r.column_name);
  expect(columns).toContain('lead_id');
  expect(columns).not.toEqual(expect.arrayContaining(['integration']));
  expect(columns).not.toContain('lead_ask');
  expect((await store.work.get(parked)).item).toMatchObject({state: 'waiting_for_you', pending: {kind: 'limit'}});
  expect((await store.work.get(leadTurn)).item.state).toBe('stopped');
  const plan = await store.work.plans.get(leadPlan);
  expect(plan).toMatchObject({state: 'paused', leadId: expect.any(String)});
  expect(plan.decision?.options.map(o => o.action)).toContain('resume');
  expect(await store.work.plans.get(leadRunning)).toMatchObject({state: 'paused', leadId: expect.any(String), decision: {options: expect.arrayContaining([expect.objectContaining({action: 'resume'})])}});
});
afterAll(async () => { await pool.end(); await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`); await admin.end(); await rm(folder, {recursive: true, force: true}); });

it.each(Object.entries(CASES))('allows nothing new in a room with %s', async (title, c) => {
  const {id, plans} = rooms[title]!, room = await store.getRoom(id);
  expect(AuthorizationRow.options.filter(r => authorizationValue(room.authorization, r) === 'automatic').sort()).toEqual([...c.rows ?? []].sort());
  const named = (await pool.query<{row: string; target: string}>('SELECT "row",target FROM authorization_exceptions WHERE room_id=$1', [id])).rows;
  expect(named.map(e => `${e.row} ${e.target.replace(`:${plans[0]}`, '')}`).sort()).toEqual(c.named ?? []);
  expect(room.decideAfterMinutes).toBe(c.timer ? 60 : null);
});

async function seat(roomId: string, handle: string, n: number) {
  const model = await store.createModel({name: `${handle} ${randomUUID().slice(0, 8)}`, providerRef: 'mock', model: String(n)});
  await runners.register(model.executionTarget.slice(7), {protocol: 'v1', software: testSoftware, features: ['dispatch', 'task-handoff', 'execution-timing', 'criteria-status', 'external-checks', 'check-gates', 'finish-integration'], instances: [{id: model.id, capabilities: chatCapabilities}], repositoryBindings: []});
  return {target: model.executionTarget.slice(7), model: model.id, id: (await store.addParticipant(roomId, {modelId: model.id, handle: `${handle}${randomUUID().slice(0, 6)}`, displayName: handle, position: n})).id};
}
const outputs = [{kind: 'branch', repository: REPO, branch: 'work/fair'}, {kind: 'commit', repository: REPO, branch: 'work/fair', commit: 'a'.repeat(40)}];
async function reviewed(roomId: string, planId?: string, repository = REPO) {
  const seats: {target: string; id: string}[] = [];
  for (const [n, handle] of ['builder', 'checker'].entries()) {
    seats.push(await seat(roomId, handle, n));
  }
  const spec = WorkItemCreate.parse({title: 'Fair page', brief: 'A page.', acceptance: ['It builds'], makerId: seats[0]!.id, reviewerIds: [seats[1]!.id], planFirst: true,
    finishInstruction: 'Merge the accepted branch into next and report the checks.', finishTarget: {kind: 'repository', repository, branch: 'next'}});
  let id: string;
  if (planId) {
    const plan = await store.work.plans.addItem(planId, spec);
    id = (await store.work.plans.start(planId, [plan.items.at(-1)!.id])).items.at(-1)!.workItemId!;
  } else id = (await store.work.create(roomId, spec)).id;
  const turn = async (n: number, result: object) => {
    const w = (await runners.claim(seats[n]!.target, randomUUID())).work as RemoteWork, lease = {runId: w.lease.runId, fencingToken: w.lease.fencingToken};
    await runners.event(seats[n]!.target, EventPost.parse({...lease, sequence: 1, event: {type: 'turn_result', result: result as TurnResultInput}}));
    await runners.complete(seats[n]!.target, CompletePost.parse({...lease, status: 'succeeded', text: 'Synthetic reply'}));
    return w.task!.work!.carry;
  };
  const planned = await turn(0, {type: 'plan', plan: 'Build the page.'});
  const waited = (await store.work.get(id)).item.pending?.kind === 'approve_plan';
  if (waited) await store.work.decide(id, 'accept', '');
  const made = await turn(0, {type: 'ready_for_review', summary: 'Built.', checks: '', outputs});
  await turn(1, {type: 'verdict', verdict: 'approve', summary: 'Fine.', findings: [], outputs, criteria: [{criterion: 1, status: 'met', reason: 'Built.'}]});
  const {state} = (await store.work.get(id)).item;
  await store.work.decide(id, 'stop', '');
  return {state, waited, id, planned, made};
}
it('starts on the maker’s plan and accepts the reviewed work of the upgraded plan only, not of a new item or a new plan in its room', async () => {
  const {id, plans} = rooms['a plan at milestones']!;
  expect(await reviewed(id)).toMatchObject({waited: true, state: 'ready_for_you'});
  expect(await reviewed(id, (await legacyPlan(store.work.plans, id, {title: 'New', items: []})).id)).toMatchObject({waited: true, state: 'ready_for_you'});
  const running = await reviewed(id, plans[0]);
  expect(running).toMatchObject({waited: false, state: 'finishing'});
  // Only the start on the plan is automatic: the maker's own steps still ask.
  expect(running.made).toContain('Automatic, inside this item’s scope: nothing.');
  expect(running.made).not.toMatch(/Authorized now: |exact targets only/);
  expect((await store.getRoom(id)).exceptions.map(e => e.target)).toContainEqual(expect.stringMatching(/^Start on the maker’s plan for an item of .*Plan 1$/));
  expect(await reviewed(rooms['delegation on']!.id)).toMatchObject({waited: true, state: 'finishing'});
  expect(await reviewed(rooms['a plan at every step']!.id, rooms['a plan at every step']!.plans[0])).toMatchObject({waited: true, state: 'ready_for_you'});
});

it('offers an upgraded standing approval only to a maker at work, for its own branch and target', async () => {
  const {id, planned, made} = await reviewed(rooms['one grant']!.id), push = 'Push the item’s review branch';
  expect(planned).not.toContain(push);
  expect(made).toContain(`${push}: ${REPO} → next, only from the branch work/${id}`);
  expect((await reviewed(rooms['one grant']!.id, undefined, 'example/other')).made).not.toContain(push);
});

it('keeps what was done before readable, and removes the old settings', async () => {
  const events = (await store.work.get(oldItem)).events.map(e => [e.type, e.detail]);
  expect(events).toEqual([['automatic', {what: 'accepted', description: 'Accepted the reviewed work.'}], ['automatic', {what: 'undone'}]]);
  expect((await pool.query("SELECT detail FROM work_plan_events WHERE detail->>'title'='Plan' LIMIT 1")).rows).toEqual([{detail: {title: 'Plan'}}]);
  const old = await pool.query("SELECT 1 FROM information_schema.columns WHERE table_name IN ('rooms','work_plans') AND column_name IN ('delegation','standing_grants','autonomy')");
  expect(old.rowCount).toBe(0);
});

// The Run row also replaces a busy reviewer, which 0.4.5 never did: an upgraded room asks, a new Balanced room does it.
const active = Object.keys(CASES).filter(t => CASES[t]!.status !== 'archived');
it.each([...active, 'a new Balanced room'])('replaces a busy reviewer only in a new Balanced room: %s', async title => {
  const roomId = rooms[title]?.id ?? (await store.createRoom({title, mode: 'collaborative', limits: {}, authorization: {level: 'balanced', rows: {}}})).id;
  const [maker, checker] = [await seat(roomId, 'builder', 0), await seat(roomId, 'checker', 1)], spare = await seat(roomId, 'spare', 2);
  const other = await store.createRoom({title: 'Other work', mode: 'collaborative', limits: {}});
  const busy = await store.addParticipant(other.id, {agentId: checker.model});
  const elsewhere = await store.work.create(other.id, WorkItemCreate.parse({title: 'Other', brief: 'Read it', acceptance: ['Read'], playbook: 'review', reviewerIds: [busy.id]}));
  expect((await runners.claim(checker.target, randomUUID())).work).toBeTruthy();
  const {id} = await store.work.create(roomId, WorkItemCreate.parse({title: 'Fair page', brief: 'A page.', acceptance: ['It builds'], makerId: maker.id, reviewerIds: [checker.id]}));
  const w = (await runners.claim(maker.target, randomUUID())).work as RemoteWork, lease = {runId: w.lease.runId, fencingToken: w.lease.fencingToken};
  await runners.event(maker.target, EventPost.parse({...lease, sequence: 1, event: {type: 'turn_result', result: {type: 'ready_for_review', summary: 'Built.', checks: '', outputs} as TurnResultInput}}));
  await runners.complete(maker.target, CompletePost.parse({...lease, status: 'succeeded', text: 'Synthetic reply'}));
  await pool.query("UPDATE work_turns SET created_at=now()-interval '3 minutes' WHERE work_item_id=$1 AND stage='review'", [id]);
  await pool.query("UPDATE execution_allocations SET created_at=now()-interval '3 minutes' WHERE instance_id=$1", [checker.model]);
  await store.tasks.tick();
  const {item, events} = await store.work.get(id), replaced = events.some(e => e.detail.what === 'reviewer_replaced');
  for (const done of [id, elsewhere.id]) await store.work.decide(done, 'stop', '');
  expect({state: item.state, reviewers: item.reviewerIds, replaced}).toEqual(rooms[title]
    ? {state: 'waiting_for_you', reviewers: [checker.id], replaced: false} : {state: 'queued', reviewers: [spare.id], replaced: true});
});
