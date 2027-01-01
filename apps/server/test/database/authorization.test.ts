// SPDX-License-Identifier: AGPL-3.0-only
// C1: what a room's authorization table lets happen without the owner, its named exceptions, and what always waits.
import {legacyPlan} from './legacy-plan.js';
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import pg from 'pg';
import {StepApprovals} from '../../src/step-approvals.js';
import { type StepFacts, CompletePost, EventPost, FinishTarget, WorkItemCreate, type Feature, type RemoteWork, type RoomAuthorization, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { RoomStore } from '../../src/store.js';
import { ASKS, ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Authorization test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

/** What a 0.4.5 connector announces for work, and the fields its strict context schema knows. */
const FEATURES_045: Feature[] = ['standing-grants', 'tool-sign-in', 'task-handoff', 'execution-timing', 'dispatch', 'work-planning', 'criteria-status', 'external-checks', 'check-gates', 'finish-integration'];
const CONTEXT_045 = ['standingGrants', 'issueSignIn', 'itemId', 'turnId', 'title', 'playbook', 'stage', 'role', 'round', 'allowedResults', 'brief', 'acceptance', 'finishInstruction', 'notes', 'previous', 'carry', 'briefingLanguage', 'planning', 'lead', 'checks', 'finish'];
const CURRENT: Feature[] = [...FEATURES_045.slice(1), 'release-restore'];
const BALANCED: RoomAuthorization = {level: 'balanced', rows: {}};
const REPO = 'example/fair', TARGET = {kind: 'repository', repository: REPO, branch: 'next'} as const;
const MERGE = {finishInstruction: 'Merge the accepted branch into next and report the checks.', finishTarget: TARGET};
const RELEASE = {finishInstruction: 'Release 1.2.0 to example.com.'};

async function start(authorization: RoomAuthorization, extra: object = {}, {features = CURRENT, limits, milestone}: {features?: Feature[]; limits?: object; milestone?: string} = {}) {
  const binding = features.includes('step-rules') ? await store.admission.createBinding('Fair project') : undefined;
  const room = await store.createRoom({title: 'Fair website', ...binding ? {repositoryBindingId:binding.id} : {}, mode: 'collaborative', limits: {}, authorization});
  const seats: {model: Awaited<ReturnType<ProtocolRoomStore['createModel']>>; id: string}[] = [];
  for (const [n, handle] of ['builder', 'checker'].entries()) {
    const model = await store.createModel({name: handle, providerRef: 'mock', model: String(n)});
    await runners.register(model.executionTarget.slice(7), {protocol: 'v1', software: testSoftware, features, instances: [{id: model.id, capabilities: chatCapabilities}], repositoryBindings: binding ? [binding] : [],
      ...binding ? {capacity:{connector:2, mappingRevision:randomUUID(),agents:[{id:model.id,maximum:1,verified:1,repositoryBindingIds:[binding.id]}]}} : {}});
    seats.push({model, id: (await store.addParticipant(room.id, {modelId: model.id, handle, displayName: handle, position: n})).id});
  }
  const spec = (more: object = {}) => WorkItemCreate.parse({title: 'Publish the fair page', brief: 'A page for the fair.', acceptance: ['The page builds'], makerId: seats[0]!.id, reviewerIds: [seats[1]!.id], ...more});
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Fair', ...limits ? {limits} : {}, items: [spec(extra)]});
  if (milestone) await store.work.plans.updateItem(plan.id, plan.items[0]!.id, {milestone});
  const id = (await store.work.plans.start(plan.id, [plan.items[0]!.id])).items[0]!.workItemId!;
  const claim = (n: number) => async () => (await runners.claim(seats[n]!.model.executionTarget.slice(7), randomUUID())).work!;
  const item = async () => (await store.work.get(id)).item;
  const did = async () => (await store.work.get(id)).events.filter(e => e.type === 'automatic').map(e => String(e.detail.what)).sort();
  return {room, plan, id, spec, item, did, make: claim(0), review: claim(1), models: seats.map(s => s.model)};
}
const submit = (w: RemoteWork, result: object) => runners.event(w.instance.executionTarget.slice(7), EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result: result as TurnResultInput}}));
const end = (w: RemoteWork, more: object = {}) => runners.complete(w.instance.executionTarget.slice(7), CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic reply', ...more}));
const fail = (w: RemoteWork) => end(w, {status: 'failed', text: '', errorCode: 'adapter_failed'});
async function turn(w: RemoteWork, result: object) { await submit(w, result); await end(w); }

const A = 'a'.repeat(40), B = 'b'.repeat(40), START = Date.now() - 60 * 60000;
const check = (name: string, status: string, minute: number, revision = A) => ({output: 1, name, status, observedAt: new Date(START + minute * 60000).toISOString(), revision, ...status === 'failing' ? {summary: 'Two tests failed.'} : {}});
const PR = {kind: 'pull_request', url: 'https://example.com/fair/pull/7'}, ON_A = {kind: 'commit', repository: REPO, branch: 'work/fair', commit: A};
const outputs = [PR, {kind: 'branch', repository: REPO, branch: 'work/fair'}, ON_A];
/** The same branch handed in at B, while the pull request's checks ran on A. */
const ON_B = [PR, {...ON_A, commit: B}];
const ready = {type: 'ready_for_review', summary: 'Built.', checks: 'All tests pass locally.', outputs, externalChecks: [check('CI / test', 'passing', 1)]};
const approve = {type: 'verdict', verdict: 'approve', summary: 'Fine.', findings: [], outputs, criteria: [{criterion: 1, status: 'met', reason: 'Built.'}], externalChecks: [check('CI / test', 'passing', 2)]};
const merged = {type: 'ready_for_review', summary: 'Integrated.', checks: 'Passed.', outputs: [{kind: 'commit', repository: REPO, branch: 'next', commit: B}], externalChecks: [check('CI / test', 'passing', 10, B)],
  integration: {target: TARGET, sourceBranch: 'work/fair', sourceRevision: A, integratedRevision: B, method: 'merge', pullRequest: PR.url}};

it('starts every new room at Balanced', async () => {
  expect((await new RoomStore(pool, store.ownerId).createRoom({title: 'Plain'})).authorization).toEqual(BALANCED);
});

it('accepts reviewed work and starts its finish in Balanced, and waits for the owner in Careful', async () => {
  const balanced = await start(BALANCED, MERGE);
  await store.work.setChecksNotRequired(balanced.id, ['Preview']);
  const maker = await balanced.make();
  expect(maker.task!.work!.carry).toContain(`Authorized now: push this item’s own work branch in ${REPO} and open its review into next.`);
  await turn(maker, {...ready, externalChecks: [...ready.externalChecks, check('Preview', 'failing', 1)]});
  await turn(await balanced.review(), {...approve, externalChecks: [...approve.externalChecks, check('Preview', 'failing', 2)]});
  expect(await balanced.did()).toEqual(['accepted', 'checks_exempted', 'finish_started']);
  const finish = await balanced.make();
  expect(finish.task!.work!.carry).toContain(`Authorized now: integrate the accepted work from work/fair at commit ${A} into ${REPO}, branch next, and nothing else.`);
  await turn(finish, merged);
  expect((await balanced.item()).state).toBe('accepted');

  const careful = await start({level: 'careful', rows: {}}, MERGE);
  await turn(await careful.make(), ready);
  await turn(await careful.review(), approve);
  expect((await careful.item()).state).toBe('ready_for_you');
  expect(await careful.did()).toEqual([]);
  await store.work.decide(careful.id, 'accept', '');
  expect((await careful.make()).task!.work).toMatchObject({stage: 'finish', carry: expect.stringContaining('The owner accepted this work.')});
});

const draft = {outputs: [{kind: 'file', path: 'draft.txt', label: 'Draft'}], externalChecks: []};
const NEUTRAL = 'Integrate into a non-production destination.';
it.each<[string, object, object, object]>([
  ['a check that the reviewer did not report', MERGE, {}, {externalChecks: []}],
  ['an unmet criterion', MERGE, {}, {criteria: [{criterion: 1, status: 'not_checked', reason: 'No build.'}]}],
  ['two possible sources', MERGE, {outputs: [...outputs, {...ON_A, branch: 'work/other', commit: B}]}, {outputs: [...outputs, {...ON_A, branch: 'work/other', commit: B}]}],
  ['checks that ran on another commit than the source', MERGE, {outputs: ON_B}, {outputs: ON_B}],
  ['work from another repository', MERGE, {outputs: [{...ON_A, repository: 'example/other'}]}, {outputs: [{...ON_A, repository: 'example/other'}]}],
  ['a deployment besides the merge', {...MERGE, finishInstruction: 'Merge into next and deploy to production.'}, {}, {}],
  ['a final destination', {finishInstruction: 'Integrate into production.'}, draft, draft],
  ['a deletion besides the merge', {finishInstruction: 'Integrate into a non-production destination and delete the source.'}, draft, draft],
  ['repository work without a target', {finishInstruction: NEUTRAL}, {}, {}],
  ['a plain link', {finishInstruction: NEUTRAL}, {outputs: [{kind: 'link', url: PR.url}], externalChecks: []}, {outputs: [{kind: 'link', url: PR.url}], externalChecks: []}],
])('asks the owner at any level about %s', async (_name, extra, made, verdict) => {
  const s = await start({level: 'hands_off', rows: {}}, extra);
  await turn(await s.make(), {...ready, ...made});
  await turn(await s.review(), {...approve, ...verdict});
  expect((await s.item()).state).toBe('ready_for_you');
  expect(await s.did()).toEqual([]);
});

it('refuses an approval over a failed check, and a protected branch as the shared version', async () => {
  expect(() => FinishTarget.parse({...TARGET, branch: 'main'})).toThrow();
  const s = await start(BALANCED);
  await turn(await s.make(), {...ready, externalChecks: [check('CI / test', 'failing', 1)]});
  await expect(submit(await s.review(), {...approve, externalChecks: [check('CI / test', 'failing', 2)]})).rejects.toMatchObject({code: 'work_checks_failing'});
  expect(await s.did()).toEqual([]);
});

it('starts a routine finish of a draft that is no repository', async () => {
  const s = await start(BALANCED, {finishInstruction: NEUTRAL});
  await turn(await s.make(), {...ready, ...draft});
  await turn(await s.review(), {...approve, ...draft});
  expect(await s.did()).toEqual(['accepted', 'finish_started']);
  expect((await s.make()).task!.work!.carry).toContain('Stop if the destination is unclear, final or production');
});

it.each([BALANCED, ASKS])('retries a failed turn and returns a repeated finding once if the table says so %j', async authorization => {
  const automatic = authorization === BALANCED;
  const failed = await start(authorization);
  await fail(await failed.make());
  if (automatic) await fail(await failed.make());
  expect((await failed.item()).pending?.kind).toBe('turn_failed');
  expect(await failed.did()).toEqual(automatic ? ['retried'] : []);

  const finding = await start(authorization);
  for (let i = 0; i < (automatic ? 3 : 2); i++) {
    await turn(await finding.make(), ready);
    await turn(await finding.review(), {...approve, verdict: 'changes_requested', findings: [{severity: 'medium', description: 'Fix layout', repeated: i > 0}]});
  }
  expect((await finding.item()).pending?.kind).toBe('repeated_finding');
  expect(await finding.did()).toEqual(automatic ? ['finding_returned'] : []);
});

it.each<[string, RoomAuthorization, number, string[]]>([['extends', BALANCED, 2, ['extended']], ['stops at the plan’s total for', BALANCED, 1, []], ['asks about', ASKS, 2, []]])('%s an item that used its allowance', async (_name, authorization, costUsd, did) => {
  const s = await start(authorization, {limits: {costUsd: 1}}, {limits: {costUsd}});
  for (const model of s.models) await store.updateModel(model.id, {billing: 'metered'});
  const w = await s.make();
  await submit(w, ready); await end(w, {usage: {costUsd: 1}});
  expect(await s.did()).toEqual(did);
  if (did.length) expect(await s.item()).toMatchObject({stage: 'review', pending: null, limits: {costUsd: 2}});
  else expect((await s.item()).pending?.kind).toBe('limit');
  expect((await store.work.plans.get(s.plan.id)).limits.costUsd).toBe(costUsd);
});

it.each(['careful', 'balanced', 'hands_off'] as const)('starts on a maker’s plan without the owner at the level %s, after the owner answered its question, and gives it to the reviewer', async level => {
  const s = await start({level, rows: {}}, {planFirst: true}), first = await s.make();
  expect(first.task!.work!.carry).toContain('end with "question" and ask for that choice first');
  await turn(first, {type: 'question', question: 'May I add a map service?', options: []});
  expect(await s.item()).toMatchObject({state: 'waiting_for_you', pending: {kind: 'question'}});
  await store.work.decide(s.id, 'answer', 'No, use an image.');
  await turn(await s.make(), {type: 'plan', plan: 'Build the page with an image.'});
  expect(await s.did()).toEqual(['plan_approved']);
  const make = await s.make();
  expect(make.task!.work).toMatchObject({stage: 'make', carry: expect.stringContaining('The owner did not review it:\nBuild the page with an image.')});
  await turn(make, ready);
  expect((await s.review()).task!.work).toMatchObject({carry: expect.stringContaining('a plan that the owner did not review'), previous: expect.arrayContaining([expect.objectContaining({result: {type: 'plan', plan: 'Build the page with an image.'}})])});
});

it('leaves a maker’s plan to the owner where work in one’s own copy asks', async () => {
  const s = await start({level: 'balanced', rows: {own_work: 'ask'}}, {planFirst: true});
  await turn(await s.make(), {type: 'plan', plan: 'Build the page.'});
  expect(await s.item()).toMatchObject({pending: {kind: 'approve_plan'}});
  expect(await s.did()).toEqual([]);
});

it('leaves a split to the owner at any level, because nobody reviews it', async () => {
  const s = await start({level: 'hands_off', rows: {}}, {acceptance: ['Build', 'Test']});
  await turn(await s.make(), {type: 'split', reason: 'Separate criteria.', briefing: {done: 'Proposed parts.', problems: 'None.', decision: 'Approve?', next: 'Start parts.'},
    items: ['Build', 'Test'].map(title => ({title, key: title, maker: 'builder', reviewers: ['checker'], brief: 'A page for the fair.', acceptance: [title]}))});
  expect(await s.item()).toMatchObject({pending: {kind: 'approve_split'}});
  expect(await s.did()).toEqual([]);
});

it.each([{type: 'sign_in', signIn: {tool: 'example-cli', flow: 'command', command: 'example-cli login'}}, {type: 'question', question: 'Which design?', options: []}, {type: 'blocked', reason: 'Production change', needed: 'Owner permission'}])('leaves $type to the owner at any level', async result => {
  const s = await start({level: 'hands_off', rows: {}});
  await turn(await s.make(), result);
  expect((await s.item()).state).toBe('waiting_for_you');
  expect(await s.did()).toEqual([]);
});

it('makes an exception count for its exact target in its room, until it is withdrawn', async () => {
  const reviewed = async (target: string | null, withdraw = false) => {
    const s = await start({level: 'balanced', rows: {share: 'ask'}}, MERGE);
    if (target) await store.changeException(s.room.id, {add: {row: 'share', target}});
    await turn(await s.make(), ready);
    const reviewer = await s.review();
    if (withdraw) await store.changeException(s.room.id, {withdraw: (await store.getRoom(s.room.id)).exceptions[0]!.id});
    await turn(reviewer, approve);
    return s;
  };
  // An exception in another room, for another repository, or withdrawn between two turns: each asks.
  const elsewhere = await store.createRoom({title: 'Other', authorization: {level: 'balanced', rows: {share: 'ask'}}});
  await store.changeException(elsewhere.id, {add: {row: 'share', target: REPO}});
  for (const s of [await reviewed(null), await reviewed('example/fair-2'), await reviewed(REPO, true)]) expect((await s.item()).state).toBe('ready_for_you');
  const exact = await reviewed(REPO);
  expect(await exact.did()).toEqual(['accepted', 'finish_started']);
  // Withdrawn after the finish was started, before its agent has it: the turn is told to stop.
  await store.changeException(exact.room.id, {withdraw: (await store.getRoom(exact.room.id)).exceptions[0]!.id});
  expect((await exact.make()).task!.work!.carry).toContain('The authorization for this finish was withdrawn.');
  expect((await store.history(exact.room.id)).messages.map(m => m.body).filter(b => /^(Automatic for|Withdrawn)/.test(b)).map(b => b.split(':')[0])).toEqual(['Automatic for one target', 'Withdrawn']);
});

it('keeps an exception of one work item to that item', async () => {
  const s = await start({level: 'balanced', rows: {share: 'ask'}}, MERGE), other = await store.work.create(s.room.id, s.spec(MERGE));
  for (const [row, target] of [['share', `repository:${REPO}:next`], ['spend', 'named:Hosting of the other item']]) await pool.query("INSERT INTO authorization_exceptions(room_id,work_item_id,row,target,allowed_by) VALUES ($1,$2,$3,$4,'Owner')", [s.room.id, other.id, row, target]);
  await store.work.control(other.id, true);
  const maker = await s.make();
  expect(maker.task!.work!).toMatchObject({itemId: s.id, carry: expect.not.stringContaining('Hosting of the other item')});
  await turn(maker, ready);
  await turn(await s.review(), approve);
  expect((await s.item()).state).toBe('ready_for_you');
});

it('tells an agent only what it can use in its turn', async () => {
  const s = await start({level: 'hands_off', rows: {}}, {...RELEASE, planFirst: true});
  for (const add of [{row: 'publish', target: 'Newsletter'}, {row: 'spend', target: 'Hosting'}, {row: 'release', target: 'example.com', version: '1.2.0'}, {row: 'release', target: 'test.example.com'}] as const) await store.changeException(s.room.id, {add});
  await store.updateRoom(s.room.id, {authorization: {level: 'hands_off', rows: {publish: 'never'}}});
  const plan = await s.make();
  expect(plan.task!.work!.carry).not.toMatch(/Automatic|Authorized now:/);
  await turn(plan, {type: 'plan', plan: 'Build the page.'});
  const make = await s.make(), said = make.task!.work!.carry;
  const automatic = said.slice(said.indexOf('Automatic, inside'), said.indexOf('Not yours to start'));
  expect(automatic).toContain('Architecture and important data structures (after review: keep it in your own copy until the reviewer approves, and tell the owner about it in your result)');
  expect(automatic).not.toMatch(/Accept work|Add accepted work|Change the plan|release/);
  const named = said.slice(said.indexOf('Automatic for these exact targets only'), said.indexOf('This item’s finish is a release'));
  expect(named).toContain('Hosting'); expect(named).toContain('test.example.com (test environment, not a release)');
  expect(named).not.toMatch(/Newsletter|1\.2\.0|: example\.com/);
  await turn(make, {...ready, restore: 'Deploy 1.1.0 again from its tag.'});
  await turn(await s.review(), approve);
  const finish = (await s.make()).task!.work!.carry;
  expect(finish).toContain('Authorized now: release version 1.2.0 to example.com, and nothing else.');
  expect(finish).not.toMatch(/Automatic|Hosting/);
});

it('cannot make an exception for a changed goal, or for a row that does not ask', async () => {
  const {room} = await start(BALANCED);
  await expect(store.changeException(room.id, {add: {row: 'change_goal', target: 'New goal'}})).rejects.toThrow();
  await expect(pool.query("INSERT INTO authorization_exceptions(room_id,row,target,allowed_by) VALUES ($1,'change_goal','named:x','Owner')", [room.id])).rejects.toMatchObject({code: '23514'});
  await expect(store.changeException(room.id, {add: {row: 'share', target: REPO}})).rejects.toMatchObject({code: 'authorization_row_not_ask'});
  await expect(new ProtocolRoomStore(pool, randomUUID()).changeException(room.id, {add: {row: 'spend', target: 'Hosting'}})).rejects.toMatchObject({code: 'room_not_found'});
});

const restore = {restore: 'Deploy 1.1.0 again from its tag.'};
it.each<[string, {version?: string | null; target?: string | null; made?: object; verdict?: object; features?: Feature[]; withdraw?: boolean}, boolean]>([
  ['with every condition met', {}, true],
  ['with another version authorized', {version: '1.2.1'}, false],
  ['with another destination authorized', {target: 'staging.example.com'}, false],
  ['with no version authorized', {version: null}, false],
  ['with nothing authorized', {target: null}, false],
  ['with checks that ran on another commit', {made: {outputs: ON_B}, verdict: {outputs: ON_B}}, false],
  ['with a commit id of 41 characters', {made: {outputs: [PR, {...ON_A, commit: `${A}a`}]}, verdict: {outputs: [PR]}}, false],
  ['with a check that was not evaluated', {verdict: {externalChecks: []}}, false],
  ['with an unmet criterion', {verdict: {criteria: [{criterion: 1, status: 'not_checked', reason: 'Not tried.'}]}}, false],
  ['without a way to restore the previous version', {made: {restore: undefined}}, false],
  ['with a withdrawn exception', {withdraw: true}, false],
  ['from a 0.4.5 connector', {features: FEATURES_045, made: {restore: undefined}}, false],
])('goes on with a release authorized in advance only %s', async (_name, {version = '1.2.0', target = 'example.com', made, verdict, features, withdraw}, goes) => {
  const s = await start(BALANCED, RELEASE, features ? {features} : {});
  const room = target ? await store.changeException(s.room.id, {add: {row: 'release', target, ...version ? {version} : {}}}) : null;
  await turn(await s.make(), {...ready, ...restore, ...made});
  const reviewer = await s.review();
  if (goes) expect(reviewer.task!.work!.carry).toContain(restore.restore);
  if (withdraw) await store.changeException(s.room.id, {withdraw: room!.exceptions[0]!.id});
  await turn(reviewer, {...approve, ...verdict});
  expect((await s.item()).state).toBe(goes ? 'finishing' : 'ready_for_you');
  expect(await s.did()).toEqual(goes ? ['accepted', 'finish_started'] : []);
  if (goes) expect((await s.make()).task!.work!.carry).toContain('Authorized now: release version 1.2.0 to example.com, and nothing else.');
});

it('lets a 0.4.5 connector take and finish every turn', async () => {
  const s = await start(BALANCED, MERGE, {features: FEATURES_045});
  await store.changeException(s.room.id, {add: {row: 'spend', target: 'Hosting'}});
  for (const [take, result] of [[s.make, ready], [s.review, approve], [s.make, merged]] as const) {
    const w = await take();
    expect(Object.keys(w.task!.work!).filter(key => !CONTEXT_045.includes(key))).toEqual([]);
    expect(w.task!.work!.carry.length).toBeLessThanOrEqual(8000);
    await turn(w, result);
  }
  expect((await s.item()).state).toBe('accepted');
});

it('keeps a full list of long exceptions within what a connector takes', async () => {
  const s = await start(BALANCED);
  for (let i = 0; i < 12; i++) await store.changeException(s.room.id, {add: {row: 'spend', target: `${i} ${'x'.repeat(290)}`}});
  expect((await s.make()).task!.work!.carry).toContain('Automatic for these exact targets only: ');
});

it('says in the room only what changed, without private text', async () => {
  const room = await store.createRoom({title: 'Drafts', authorization: BALANCED, checksNotRequired: ['Preview']});
  const change = {authorization: {level: 'careful' as const, rows: {accept: 'automatic' as const}}, checksNotRequired: ['Spelling', 'token=examplevalue'], rules: 'Unrelated private text'};
  await store.updateRoom(room.id, change); await store.updateRoom(room.id, change);
  expect(await store.getRoom(room.id)).toMatchObject({authorization: change.authorization, checksNotRequired: change.checksNotRequired});
  const messages = (await store.history(room.id)).messages.map(m => m.body);
  expect(messages).toHaveLength(2);
  for (const said of ['Authorization level: Careful.', 'such as an integration branch or a shared draft: Ask me.', 'Spelling', 'Room exemptions removed: Preview']) expect(messages[1]).toContain(said);
  expect(messages[1]).not.toMatch(/examplevalue|Unrelated private text|Accept work/);
});

it('keeps a milestone with the owner when every decision waits', async () => {
  const s = await start(BALANCED, {}, {milestone: 'Try the page'});
  await store.updateRoom(s.room.id, {decideAfterMinutes: null});
  await turn(await s.make(), ready); await turn(await s.review(), approve);
  await pool.query("UPDATE work_plans SET paused_at=now()-interval '2 days' WHERE id=$1", [s.plan.id]);
  await store.work.plans.takeDefaults();
  expect((await store.work.plans.get(s.plan.id)).state).toBe('paused');
});

it('hides sensitive plan check names in history just like room policy changes', async () => {
  const {room, plan} = await start(BALANCED);
  await store.work.plans.update(plan.id, {checksNotRequired: ['Preview', 'token=examplevalue']});
  const message = (await store.history(room.id)).messages.at(-1)!.body;
  expect(message).toContain('Preview'); expect(message).toContain('[redacted]'); expect(message).not.toContain('examplevalue');
});

async function steps() {
  const s = await start(BALANCED,{}, {features:[...CURRENT,'step-approvals','step-rules','concurrent-execution']});
  const w = await s.make(), a = new StepApprovals(runners), runner = w.instance.executionTarget.slice(7);
  const scope = {item:s.id,binding:w.repositoryBindingId!};
  const file: StepFacts = {kind:'edit',target:'private-name.txt',agentReason:'private reason',reversible:null,proof:{...scope,rule:'file'}};
  const options = [{optionId:'once',kind:'allow_once' as const,name:'Approve'},{optionId:'deny',kind:'reject_once' as const,name:'No'}];
  const ask = (facts: StepFacts=file) => ({fencingToken:w.lease.fencingToken,requestKey:randomUUID(),title:'private title',detail:'private input',options,facts});
  const post = (input: ReturnType<typeof ask>, use?:string) => a.request(runner,w.lease.runId,{...input,...use?{use}:{}});
  const poll = (id:string) => a.state(runner,w.lease.runId,id,w.lease.fencingToken);
  const change = (rows:RoomAuthorization['rows'])=>store.updateRoom(s.room.id,{authorization:{level:'balanced',rows}});
  return {s,w,a,scope,ask,post,poll,change};
}
it('allows once on consumption, records only the rule and kind, and rejects swapped requests and replays', async()=>{
  const {s,a,ask,post,scope}=await steps();
  for(const [kind,rule] of [['read','file'],['edit','file'],['command','local']] as const) {
    const q=ask({...ask().facts,kind,proof:{...scope,rule}});
    const check=await post(q);
    expect(check.recheck).toBeTruthy();
    expect(await a.pending()).toEqual([]);
    await expect(post({...q,detail:'changed'},check.recheck)).rejects.toThrow('step_request_changed');
    expect(await post(q,check.recheck)).toMatchObject({status:'selected',optionId:'once'});
    expect((await post(q,check.recheck)).status).toBe('cancelled');
    expect((await post(q)).status).toBe('cancelled');
  }
  const events=(await store.work.get(s.id)).events.filter(e=>e.detail.what==='step');
  expect(events.map(e=>e.detail.rule)).toEqual(['file','file','local']);
  expect(JSON.stringify(events)).not.toMatch(/private|pwd/);
  expect(events.every(e=>e.type==='automatic' && e.detail.row==='own_work')).toBe(true);
});
it('matches an active command by binding, item, complete command, and rechecks withdrawal',async()=>{
  const {s,ask,post,scope,change}=await steps();
  const target='pnpm test';
  const command:StepFacts={...ask().facts,kind:'command',target,proof:{...scope,rule:'command'}};
  expect((await post(ask(command))).status).toBe('pending');
  const grant=async(item:string|null)=>store.changeException(s.room.id,{add:{row:'own_work',binding:scope.binding,target,...item ? {itemId:item} : {}}});
  await grant(s.id);
  for(const facts of [{...command,target:'pnpm test --changed'},{...command,target:'pnpm test && other'},
    {...command,proof:{...command.proof!,binding:randomUUID()}},{...command,kind:'push' as const,proof:{...scope,rule:'local' as const}}]){
    expect((await post(ask(facts))).recheck).toBeUndefined();
  }
  const q=ask(command), check=await post(q);
  expect(check.recheck).toBeTruthy();
  await store.changeException(s.room.id,{withdraw:(await store.getRoom(s.room.id)).exceptions.find(e=>e.itemId===s.id)!.id});
  expect(await post(q,check.recheck)).toMatchObject({status:'pending',optionId:null});
  expect((await post(ask(command))).recheck).toBeUndefined();
  await grant(null);
  const allowed=ask(command);
  expect((await post(allowed,(await post(allowed)).recheck)).optionId).toBe('once');
  await change({own_work:'ask'});
  expect((await post(ask(command))).recheck).toBeUndefined();
});
it('applies the current row at use, preserves manual questions and returns reasons for refusals',async()=>{
  const {a,ask,post,poll,change}=await steps();
  const q=ask(), first=await post(q);
  await change({own_work:'ask'});
  const pending=await post(q,first.recheck);
  expect(await a.pending()).toMatchObject([{id:pending.id,row:'own_work',facts:q.facts,options:q.options}]);
  await a.decide(pending.id,'once');
  await change({own_work:'never'});
  expect(await poll(pending.id)).toMatchObject({status:'cancelled',refusal:expect.stringContaining('Not allowed')});
  expect((await post(ask())).refusal).toBeTruthy();
  await change({own_work:'ask'});
  expect((await poll(pending.id)).optionId).toBeNull();
  const manual=await post(ask());
  await a.decide(manual.id,'once');
  expect((await poll(manual.id)).optionId).toBe('once');
  // Retry the same poll after losing its first response.
  expect((await poll(manual.id)).optionId).toBe('once');
});
it('does not elevate missing, ambiguous or longer-lived choices, stale leases, stopped turns or unrelated items',async()=>{
  const {w,ask,post}=await steps();
  const q=ask();
  for(const options of [[{...q.options[0]!,kind:'allow_always' as const}],[...q.options,q.options[0]!],[...q.options,{...q.options[0]!,optionId:'two'}]])
    expect((await post({...ask(),options} as ReturnType<typeof ask>)).recheck).toBeUndefined();
  await expect(post({...q,fencingToken:999})).rejects.toThrow('stale_lease');
  expect((await post(ask({...q.facts,proof:{...q.facts.proof!,item:randomUUID()}}))).optionId).toBeNull();
  const before=await post(q);
  expect(before.recheck).toBeTruthy();
  await pool.query('UPDATE runs SET cancel_requested=true WHERE id=$1',[w.lease.runId]);
  await expect(post(q,before.recheck)).rejects.toThrow('stale_lease');
});
it('keeps important actions on their own rows, and does not infer release or shared-branch checks from text',async()=>{
  const {s,ask,post,a,change}=await steps();
  const q=(kind:StepFacts['kind'],target='example')=>ask({kind,target,agentReason:null,reversible:null});
  for(const [kind,row] of [['push','share'],['release','release'],['send','publish'],['spend','spend'],['delete','delete'],
    ['permissions','delete'],['install','dependency'],['unknown',null]] as const){
    await change({});
    const asked=await post(q(kind));
    expect(asked.recheck).toBeUndefined();
    expect(await a.pending()).toMatchObject([{id:asked.id,row,facts:{kind,agentReason:null}}]);
    if(row && row!=='share'){
      await change({[row]:'never'});
      expect((await post(q(kind))).refusal).toContain('Not allowed');
    }
  }
  await change({share:'ask'});
  await store.changeException(s.room.id,{add:{row:'release',target:'example',version:'1.0'}});
  await store.changeException(s.room.id,{add:{row:'share',target:'example'}});
  for(const [kind,target] of [['release','example'],['release','other'],['push','next'],['push','main']] as const)
    expect((await post(q(kind,target))).recheck).toBeUndefined();
  await store.changeException(s.room.id,{add:{row:'dependency',target:'example'}});
  expect((await post(q('install','other'))).recheck).toBeUndefined();
  expect((await post(q('install'))).recheck).toBeUndefined();
  await change({dependency:'never'});
  expect((await post(q('install'))).refusal).toBeTruthy();
});
it('refuses a repository command allowance for another binding or an arbitrary shell string',async()=>{
  const {s,scope}=await steps();
  const add={row:'own_work',target:'npm test',binding:scope.binding};
  for(const patch of [{binding:randomUUID()},{target:'npm test && other'},{itemId:randomUUID()},{target:'npm test --other'}])
    await expect(store.changeException(s.room.id,{add:{...add,...patch}})).rejects.toThrow();
});

it('checks a changed row at consumption and refuses a step after its item goes on',async()=>{
  const {s,ask,post,change}=await steps();
  const q=ask(), first=await post(q);
  expect(first.recheck).toBeTruthy();
  await change({own_work:'never'});
  expect((await post(q,first.recheck)).refusal).toContain('Not allowed');
  await change({});
  const other=ask(), second=await post(other);
  await pool.query("UPDATE work_turns SET state='done' WHERE work_item_id=$1",[s.id]);
  expect(await post(other,second.recheck)).toMatchObject({status:'cancelled',optionId:null});
  expect((await store.work.get(s.id)).events.some(e=>e.detail.what==='step')).toBe(false);
});

// C4: exercise the scheduler and the same result, admission and authorization paths as a connector.
const githubPR = {kind:'pull_request', url:'https://github.com/example/fair/pull/7'};
const githubOutputs = [githubPR, ...outputs.slice(1)];
const pending = {...check('build','pending',5), system:'GitHub Actions', url:'https://github.com/example/fair/actions/runs/12/job/34'};
const job = {html_url:pending.url, name:pending.name, head_sha:A, app:{slug:'github-actions'},status:'completed',conclusion:'success'};
async function poll(body: object | ((url:string) => object)) {
  const fetcher = vi.spyOn(globalThis,'fetch').mockImplementation(async url => Response.json(typeof body === 'function' ? body(String(url)) : body));
  try { await store.tasks.tick(); return fetcher.mock.calls.map(([url]) => String(url)); }
  finally { fetcher.mockRestore(); }
}
async function finish(authorization = BALANCED) {
  const s = await start(authorization, MERGE, {features:[...CURRENT,'finish-recovery']});
  await turn(await s.make(),{...ready,outputs:githubOutputs});
  await turn(await s.review(),{...approve,outputs:githubOutputs});
  if ((await s.item()).state === 'ready_for_you') await store.work.decide(s.id,'accept','');
  return s;
}

it.each(['same','different','missing','ask'] as const)('checks the two commit trees before carrying passes: %s',async mode => {
  const s = await finish(mode === 'ask' ? {level:'balanced',rows:{run:'ask'}} : BALANCED);
  await turn(await s.make(),{...merged,integration:{...merged.integration,pullRequest:githubPR.url,sameTreeAsSource:true},externalChecks:[]});
  expect((await s.item()).state).not.toBe('accepted');
  const read = await poll((url:string) => ({sha:url.split('/').at(-1),tree:{sha:mode === 'missing' ? null : mode === 'different' && url.endsWith(A) ? A : B}}));
  expect(read).toHaveLength(mode === 'ask' ? 0 : 2);
  expect((await s.item()).state).toBe(mode === 'same' ? 'accepted' : 'waiting_for_you');
  expect((await s.did()).includes('checks_carried')).toBe(mode === 'same');
});

it.each(['merged','direct','open','unknown','ask'] as const)('checks what a failed finish did before a retry: %s',async mode => {
  const s = await finish(mode === 'ask' ? {level:'balanced',rows:{run:'ask'}} : BALANCED);
  await fail(await s.make());
  const read = await poll({head:{sha:mode === 'unknown' ? B : A,ref:'work/fair'},base:{ref:'next'},merged:mode === 'merged',merge_commit_sha:B,state:'open',merge_base_commit:{sha:mode === 'direct' ? A : B}});
  expect(read).toEqual(mode === 'ask' ? [] : ['https://api.github.com/repos/example/fair/pulls/7',
    ...mode === 'open' || mode === 'direct' ? ['https://api.github.com/repos/example/fair/compare/'+A+'...next?per_page=1'] : []]);
  if (mode === 'direct') {
    expect((await s.make()).task?.work?.finish?.integrated?.[0]?.integratedRevision).toBe(A);
    return;
  }
  if (mode === 'merged' || mode === 'open') {
    const retry = await s.make();
    expect(retry.task?.work?.finish?.integrated).toEqual(mode === 'merged' ? [{sourceBranch:'work/fair',sourceRevision:A,integratedRevision:B}] : []);
    if (mode === 'merged') {
      expect(retry.task?.work?.carry).toContain('Do not merge again');
      await expect(submit(retry,{...merged,integration:{...merged.integration,integratedRevision:'c'.repeat(40)}})).rejects.toMatchObject({code:'finish_result_invalid'});
      await turn(retry,{...merged,integration:{...merged.integration,reconciled:true}});
      expect((await s.item()).state).toBe('accepted');
    } else {
      await fail(retry);
      expect((await s.item()).pending?.kind).toBe('turn_failed');
      expect((await s.did()).filter(x => x === 'retried')).toHaveLength(1);
    }
  } else expect((await s.item()).pending?.kind).toBe('turn_failed');
});

it.each(['passing','failing','timeout','ask'] as const)('waits outside execution for the matching GitHub job: %s',async mode => {
  const s = await start(mode === 'ask' ? ASKS : BALANCED);
  await turn(await s.make(), {...ready,outputs:githubOutputs,externalChecks:[{...pending,status:'passing',observedAt:check('build','passing',1).observedAt}]});
  await turn(await s.review(),{...approve,outputs:githubOutputs,externalChecks:[pending]});
  const before = await s.item();
  if (mode === 'ask') {
    expect(before.state).toBe('ready_for_you');
    expect(await poll({check_runs:[job]})).toEqual([]);
    return;
  }
  expect(before).toMatchObject({state:'waiting_for_agent',currentParticipantId:null,pending:{kind:'checks_blocking'}});
  expect((await pool.query('SELECT 1 FROM execution_allocations WHERE room_id=$1 AND released_at IS NULL',[s.room.id])).rowCount).toBe(0);
  expect(await poll({check_runs:[{...job,head_sha:B},{...job,name:'different'},{...job,html_url:pending.url+'1'}]}))
    .toEqual(['https://api.github.com/repos/example/fair/commits/'+A+'/check-runs?per_page=100']);
  expect((await s.item()).used).toEqual(before.used);
  await pool.query("UPDATE work_items SET next_turn=next_turn-'pollAt' WHERE id=$1",[s.id]);
  if (mode === 'timeout') await pool.query("UPDATE work_turns SET finished_at=now()-interval '31 minutes' WHERE work_item_id=$1 AND stage='review'",[s.id]);
  await poll({check_runs:[{...job,conclusion:mode === 'failing' ? 'failure':'success'}]});
  const after = await s.item();
  expect(after.state).toBe(mode === 'passing' ? 'accepted':'ready_for_you');
  expect(after.used).toEqual(before.used);
  expect(after.externalChecks[0]?.status).toBe(mode === 'timeout'?'unavailable':mode);
  expect(await s.did()).toContain('checks_read');
});

it('releases the maker, then starts one review when a pending check passes',async () => {
  const s = await start(BALANCED);
  await turn(await s.make(),{...ready,outputs:githubOutputs,externalChecks:[pending]});
  expect(await s.review()).toBeNull();
  await poll({check_runs:[job]});
  expect((await s.review()).task?.work?.stage).toBe('review');
});

it('does not retry a failed turn after a refused step', async () => {
  const {w, a, ask, post, s, change} = await steps();
  await change({own_work:'ask'});
  const request = await post(ask());
  await a.decide(request.id,'deny');
  await fail(w);
  expect((await s.item()).pending?.kind).toBe('turn_failed');
  expect(await s.did()).not.toContain('retried');
});

it('retries a failed turn once after a step was refused in an earlier turn', async () => {
  const {w, a, ask, post, s, change} = await steps();
  await change({own_work:'ask'});
  await a.decide((await post(ask())).id,'deny');
  await fail(w);
  await store.work.decide(s.id,'answer','Go on without it.');
  await end(await s.make(),{status:'failed',text:'',errorCode:'adapter_failed',quiescent:true});
  expect(await s.did()).toEqual(['retried']);
});

it('extends the limits once after an automatic retry in the same stage and round', async () => {
  const s = await start(BALANCED,{limits:{seconds:60}},{limits:{seconds:120}});
  await fail(await s.make());
  const w = await s.make(), runner = w.instance.executionTarget.slice(7);
  await pool.query("UPDATE runs SET started_at=now()-interval '60 seconds',deadline_at=now()-interval '1 millisecond' WHERE id=$1",[w.lease.runId]);
  await runners.control(runner,{runnerId:runner,leases:[{runId:w.lease.runId,fencingToken:w.lease.fencingToken}]});
  await end(w,{status:'cancelled',errorCode:'server_cancelled',text:''});
  expect(await s.did()).toEqual(['extended','retried']);
  expect((await s.make()).task?.work?.stage).toBe('make');
});

it('records an error with one item and goes on with the others', async () => {
  const [first, second] = [await start(BALANCED), await start(BALANCED)];
  for (const s of [first, second]) await turn(await s.make(),{...ready,outputs:githubOutputs,externalChecks:[pending]});
  const locked = store.work.locked.bind(store.work);
  const spy = vi.spyOn(store.work, 'locked').mockImplementation(((id: string, fn: never) => id === first.id ? Promise.reject(new Error('connection lost')) : locked(id, fn)) as typeof locked);
  try { await poll({check_runs:[job]}); } finally { spy.mockRestore(); }
  expect((await store.work.get(first.id)).events.find(e => e.type === 'rule_error')?.detail).toEqual({detail:'connection lost'});
  expect((await second.review()).task?.work?.stage).toBe('review');
});

it('does not retry a cancelled task',async () => {
  const s = await start(BALANCED);
  const task = (await store.work.get(s.id)).turns[0]!.taskId;
  await store.transaction(async c => {
    const room = await store.room(c,s.room.id,true);
    await store.tasks.cancelTree(c,room,task);
    await store.tasks.reconcile(c,s.room.id);
  });
  expect((await s.item()).pending?.kind).toBe('turn_failed');
  expect(await s.did()).toEqual([]);
});

it.each([90,60])('extends time only up to the plan total of %i seconds',async seconds => {
  const s = await start(BALANCED,{limits:{seconds:60}}, {limits:{seconds}});
  const w = await s.make();
  await submit(w,ready);
  await pool.query("UPDATE runs SET started_at=now()-interval '60 seconds',deadline_at=now()+interval '1 minute' WHERE id=$1",[w.lease.runId]);
  await end(w);
  const item = await s.item();
  expect(item.limits.seconds).toBeLessThanOrEqual(seconds);
  expect(await s.did()).toEqual(seconds > 60 ? ['extended'] : []);
  if (seconds > 60) expect(item.limits.seconds).toBeGreaterThan(60);
});

it.each(['free','none','started','ask'] as const)('replaces only an unstarted review after two minutes: %s', async mode => {
  const s = await start(mode === 'ask' ? ASKS : BALANCED);
  const other = await store.createRoom({title:'Other work',mode:'collaborative',limits:{}});
  const checker = s.models[1]!;
  const busy = await store.addParticipant(other.id,{agentId:checker.id});
  const seat = async (handle:string,model:string) => {
    const m = await store.createModel({name:handle,providerRef:'mock',model});
    await runners.register(m.executionTarget.slice(7),{protocol:'v1',software:testSoftware,features:CURRENT,instances:[{id:m.id,capabilities:chatCapabilities}],repositoryBindings:[]});
    return store.addParticipant(s.room.id,{agentId:m.id});
  };
  if (mode !== 'none') await seat('similar','0');
  const different = mode === 'none' ? null : await seat('different','2');
  if (mode !== 'started') {
    await store.work.create(other.id,WorkItemCreate.parse({title:'Other',brief:'Read it',acceptance:['Read'],playbook:'review',reviewerIds:[busy.id]}));
    expect((await s.review()).task?.work?.stage).toBe('review');
  }
  await turn(await s.make(),ready);
  if (mode === 'started') expect((await s.review()).task?.work?.stage).toBe('review');
  const original = (await s.item()).reviewerIds;
  await pool.query("UPDATE work_turns SET created_at=now()-interval '3 minutes' WHERE work_item_id=$1 AND stage='review'",[s.id]);
  await store.tasks.tick();
  expect((await s.item()).reviewerIds).toEqual(original);
  await pool.query("UPDATE execution_allocations SET created_at=now()-interval '3 minutes' WHERE instance_id=$1",[checker.id]);
  await store.tasks.tick();
  const view = await s.item();
  expect(view.reviewerIds).toEqual(mode === 'free' ? [different!.id] : original);
  if (mode === 'free') {
    expect(await s.did()).toEqual(['reviewer_replaced']);
    expect(view.currentParticipantId).toBe(different!.id);
  }
  if (mode === 'ask') expect(view.state).toBe('waiting_for_you');
  if (mode === 'started') expect(view.state).toBe('working');
  if (mode === 'none' || mode === 'free') {
    await store.tasks.tick();
    const notices = await pool.query("SELECT body FROM messages WHERE room_id=$1 AND body LIKE '%has been busy for two minutes%'",[s.room.id]);
    expect(notices.rows).toHaveLength(1);
    expect(notices.rows[0].body).toContain(mode === 'none' ? 'no suitable reviewer' : '@different');
  }
});

it('settles pending checks on a recorded merge without scheduling another finish', async () => {
  const s = await finish();
  const finishJob = {...pending,name:'CI / test',revision:B};
  await turn(await s.make(),{...merged,externalChecks:[finishJob]});
  expect(await s.item()).toMatchObject({state:'waiting_for_agent', currentParticipantId:null,finishStatus:{state:'queued'}});
  await poll({check_runs:[{...job,name:finishJob.name,head_sha:B}]});
  expect(await s.item()).toMatchObject({state:'accepted',integration:{integratedRevision:B}});
  expect((await store.work.get(s.id)).turns.filter(t => t.stage === 'finish')).toHaveLength(1);
});

it('honours a change to Ask me while the check is pending', async () => {
  const s = await start(BALANCED);
  await turn(await s.make(),{...ready,outputs:githubOutputs,externalChecks:[pending]});
  await store.updateRoom(s.room.id,{authorization:ASKS});
  await poll({check_runs:[job]});
  expect(await s.item()).toMatchObject({state:'waiting_for_you',pending:{kind:'blocked'}});
  expect(await s.review()).toBeNull();
});

it('reconciles a merge even when the item ran out of time during the finish', async () => {
  const s = await start(BALANCED,{...MERGE,limits:{seconds:60}},{limits:{seconds:120},features:[...CURRENT,'finish-recovery']});
  await turn(await s.make(),{...ready,outputs:githubOutputs});
  await turn(await s.review(),{...approve,outputs:githubOutputs});
  const w = await s.make(), runner = w.instance.executionTarget.slice(7);
  await pool.query("UPDATE runs SET started_at=now()-interval '60 seconds',deadline_at=now()-interval '1 millisecond' WHERE id=$1",[w.lease.runId]);
  await runners.control(runner,{runnerId:runner,leases:[{runId:w.lease.runId,fencingToken:w.lease.fencingToken}]});
  await end(w,{status:'cancelled',errorCode:'server_cancelled',text:''});
  expect(await s.did()).toContain('extended');
  expect(await s.make()).toBeNull();
  await poll({head:{sha:A,ref:'work/fair'},base:{ref:'next'},merged:true,merge_commit_sha:B});
  expect((await s.make()).task?.work?.finish?.integrated?.[0]?.integratedRevision).toBe(B);
});

it('offers wider answers only for a placed repository command, keeps them to their scope and asks after withdrawal',async()=>{
  const {s,a,ask,post,scope}=await steps();
  const command:StepFacts={...ask().facts,kind:'command',target:'pnpm test',proof:{...scope,rule:'command'}};
  const always={optionId:'always',kind:'allow_always' as const,name:'Always'};
  const asked=async(facts:StepFacts)=>{const q=ask(facts); return (await post({...q,options:[...q.options,always] as typeof q.options})).id;};
  const first=await asked(command);
  expect((await a.pending()).find(p=>p.id===first)).toMatchObject({allow:['item','room'],repository:'Fair project',options:[{kind:'allow_once'},{kind:'reject_once'}]});
  await expect(a.decide(first,'always')).rejects.toThrow('step_approval_option_unknown');
  await expect(a.decide(first,'deny','room')).rejects.toThrow('step_scope_not_offered');
  // A made-up wider answer for a file, a deletion, a payment, a message or a permission change is refused.
  for(const facts of [{...ask().facts,proof:undefined},{...command,kind:'delete' as const},{...command,kind:'spend' as const},{...command,kind:'send' as const},
    {...command,kind:'permissions' as const},{...command,target:'rm -rf data'},{...command,proof:undefined}]){
    const id=await asked(facts);
    expect((await a.pending()).find(p=>p.id===id)?.allow).toEqual([]);
    for(const wide of ['item','room'] as const) await expect(a.decide(id,'once',wide)).rejects.toThrow('step_scope_not_offered');
  }
  expect((await store.getRoom(s.room.id)).exceptions).toEqual([]);
  const item=await asked(command);
  await a.decide(item,'once','item');
  expect((await store.getRoom(s.room.id)).exceptions).toMatchObject([{row:'own_work',target:'Repository command · pnpm test',itemId:s.id,itemCode:expect.stringMatching(/-/),bindingId:scope.binding,repository:'Fair project',allowedBy:'Owner'}]);
  const again=ask(command);
  expect((await post(again,(await post(again)).recheck)).optionId).toBe('once');
  expect((await store.history(s.room.id)).messages.at(-1)!.body).toContain('until it ends');
  await pool.query("UPDATE work_items SET state='accepted' WHERE id=$1",[s.id]);
  expect((await store.getRoom(s.room.id)).exceptions).toEqual([]);
  await pool.query("UPDATE work_items SET state='working' WHERE id=$1",[s.id]);
  await pool.query('UPDATE authorization_exceptions SET withdrawn_at=now() WHERE room_id=$1',[s.room.id]);
  const room=await asked(command);
  await a.decide(room,'once','room');
  const [allowance]=(await store.getRoom(s.room.id)).exceptions;
  expect(allowance).toMatchObject({itemId:null,itemCode:null});
  await store.changeException(s.room.id,{withdraw:allowance!.id});
  expect((await post(ask(command))).recheck).toBeUndefined();
});
it('offers no wider answer while the room’s own work row asks, because it would not stop a question',async()=>{
  const {s,a,ask,post,scope,change}=await steps();
  await change({own_work:'ask'});
  const id=(await post(ask({...ask().facts,kind:'command',target:'pnpm test',proof:{...scope,rule:'command'}}))).id;
  expect((await a.pending()).find(p=>p.id===id)).toMatchObject({allow:[],rowValue:'ask'});
  for(const wide of ['item','room'] as const) await expect(a.decide(id,'once',wide)).rejects.toThrow('step_scope_not_offered');
  expect((await store.getRoom(s.room.id)).exceptions).toEqual([]);
});
