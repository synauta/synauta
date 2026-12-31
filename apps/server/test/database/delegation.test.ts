// SPDX-License-Identifier: AGPL-3.0-only
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, FinishTarget, RoomDelegation, WorkItemCreate, type GrantUseInput, type GrantSettings, type Feature, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Delegation test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

const CURRENT: Feature[] = ['standing-grants', 'tool-sign-in', 'task-handoff', 'execution-timing', 'dispatch', 'work-planning', 'criteria-status', 'external-checks', 'check-gates', 'finish-integration'];

const REPO = 'example/fair';
const TARGET = {kind: 'repository', repository: REPO, branch: 'next'} as const;
const FINISH = 'Merge the accepted branch into next and report the checks.';
async function setup() {
  const room = await store.createRoom({title: 'Fair website', mode: 'collaborative', limits: {}});
  const a = await store.createModel({name: 'Builder', providerRef: 'mock', model: 'a'}), b = await store.createModel({name: 'Checker', providerRef: 'mock', model: 'b'});
  const makerSeat = await store.addParticipant(room.id, {modelId: a.id, handle: 'builder', displayName: 'Builder', position: 0});
  const reviewer = await store.addParticipant(room.id, {modelId: b.id, handle: 'checker', displayName: 'Checker', position: 1});
  const register = (target: string, id: string, features: Feature[]) => runners.register(target.slice(7), {protocol: 'v1', software:testSoftware, features, instances: [{id, capabilities: chatCapabilities}], repositoryBindings: []});
  await register(a.executionTarget, a.id, CURRENT);
  await register(b.executionTarget, b.id, CURRENT);
  const spec = (extra: object = {}) => WorkItemCreate.parse({title: 'Publish the fair page', brief: 'A page for the fair.', acceptance: ['The page builds'], makerId: makerSeat.id, reviewerIds: [reviewer.id],  ...extra});
  return {room, a, b, spec};
}
const claim = async (target: string) => (await runners.claim(target.slice(7), randomUUID())).work!;
const submitAs = async (target: string, w: RemoteWork, result: object, sequence = 1) => runners.event(target.slice(7), EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence, event: {type: 'turn_result', result: result as TurnResultInput}}));
const submit = (w: RemoteWork, result: object, sequence = 1) => submitAs(w.instance.executionTarget, w, result, sequence);
const complete = (w: RemoteWork, costUsd?: number) => runners.complete(w.instance.executionTarget.slice(7), CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic reply', usage: costUsd == null ? null : {costUsd}}));
async function turn(w: RemoteWork, result: object) { await submit(w, result); await complete(w); }
const A = 'a'.repeat(40);
/** Observation times within the last hour, from one fixed start so repeated calls agree. */
const START = Date.now() - 60 * 60000;
const at = (minutes: number) => new Date(START + minutes * 60000).toISOString();
const PR = {kind: 'pull_request', url: 'https://example.com/fair/pull/7'};
const BRANCH = {kind: 'branch', repository: REPO, branch: 'work/fair'};
const ON_A = {kind: 'commit', repository: REPO, branch: 'work/fair', commit: A};
const check = (name: string, status: string, minute: number, revision = A, output = 1) => ({output, name, status, observedAt: at(minute), revision, ...status === 'failing' ? {summary: 'Two tests failed.'} : {}});
const ready = {type: 'ready_for_review', summary: 'Built.', checks: 'All tests pass locally.', outputs: [PR, BRANCH, ON_A], externalChecks: [check('CI / test', 'passing', 1)]};
const approve = {type: 'verdict', verdict: 'approve', summary: 'Fine.', findings: [], outputs: [PR, BRANCH, ON_A], criteria: [{criterion: 1, status: 'met', reason: 'Built.'}], externalChecks: [check('CI / test', 'passing', 2)]};

async function start(settings: object = {}, extra: object = {}, milestone = false, autonomy: 'milestones' | 'every_step' = 'every_step') {
  const {room, spec, a, b} = await setup();
  const delegation = RoomDelegation.parse({enabled: true, ...settings});
  await store.updateRoom(room.id, {delegation});
  const plan = await store.work.plans.create(room.id, {title: 'Fair', autonomy, items: [spec(extra)]});
  expect(plan.delegation).toEqual(delegation);
  if (milestone) await store.work.plans.updateItem(plan.id, plan.items[0]!.id, {milestone: 'Try the page'});
  const running = await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  const id = running.items[0]!.workItemId!;
  const detail = () => store.work.get(id);
  const events = async () => (await detail()).events.filter(e => e.type === 'delegated');
  const rules = async () => (await events()).map(e => e.detail.rule).sort();
  return {id, room, plan, detail, rules, events, make: () => claim(a.executionTarget), review: () => claim(b.executionTarget)};
}

it.each([{enabled: false}, {acceptReview: false}, {optionalChecks: false}, {integrate: false}, {}])('accepts and integrates only with all applicable rules enabled %j', async settings => {
  const {make, review, detail, rules, id, events} = await start(settings, {finishInstruction: FINISH, finishTarget: TARGET});
  await store.work.setChecksNotRequired(id, ['Preview']);
  await turn(await make(), {...ready, externalChecks: [...ready.externalChecks, check('Preview', 'failing', 1)]});
  await turn(await review(), {...approve, externalChecks: [...approve.externalChecks, check('Preview', 'failing', 2)]});
  if (Object.keys(settings).length) {
    expect((await detail()).item.state).toBe('ready_for_you');
    expect(await rules()).toEqual([]);
  } else {
    expect((await detail()).item).toMatchObject({stage: 'finish', pending: null});
    expect(await rules()).toEqual(['acceptReview', 'integrate', 'optionalChecks']);
    for (const event of await events()) expect(event.detail.description).toEqual(expect.any(String));
    const finish = await make();
    expect(finish.task?.work?.carry).toContain('non-production');
    await expect(store.work.undoDelegation(id, (await events())[0]!.id)).rejects.toMatchObject({code: 'delegation_already_advanced'});
    const integratedRevision = 'b'.repeat(40);
    await turn(finish, {type: 'ready_for_review', summary: 'Integrated.', checks: 'Passed.',
      outputs: [{kind: 'commit', repository: REPO, branch: 'next', commit: integratedRevision}],
      externalChecks: [check('CI / test', 'passing', 10, integratedRevision)],
      integration: {target: TARGET, sourceBranch: ON_A.branch, sourceRevision: A, integratedRevision, method: 'merge', pullRequest: PR.url}});
    expect((await detail()).item.state).toBe('accepted');
  }
});

it('returns automatic acceptance to the owner once and preserves the audit trail', async () => {
  const {make, review, detail, rules, id, events, plan} = await start();
  await turn(await make(), ready);
  await turn(await review(), approve);
  expect((await detail()).item.state).toBe('accepted');
  expect((await store.work.plans.get(plan.id)).state).toBe('completed');
  expect(await rules()).toEqual(['acceptReview']);
  const event = (await events())[0]!;
  expect((await store.work.undoDelegation(id, event.id)).state).toBe('ready_for_you');
  expect((await store.work.plans.get(plan.id)).state).toBe('running');
  await expect(store.work.undoDelegation(id, event.id)).rejects.toMatchObject({code: 'delegation_already_advanced'});
  expect((await detail()).events.some(e => e.type === 'delegation_undone')).toBe(true);
});

it('keeps milestones and item plans with the owner even after the old timer', async () => {
  const {make, review, detail, id, plan} = await start({}, {planFirst: true}, true, 'milestones');
  await turn(await make(), {type: 'plan', plan: 'Build the page.'});
  await pool.query("UPDATE work_items SET updated_at=now()-interval '2 days' WHERE id=$1", [id]);
  await pool.query("UPDATE work_plans SET updated_at=now()-interval '2 days' WHERE id=$1", [plan.id]);
  await store.work.takeDefaults();
  expect((await detail()).item.pending?.kind).toBe('approve_plan');
  await store.work.decide(id, 'accept', '');
  await turn(await make(), ready);
  await turn(await review(), approve);
  await pool.query("UPDATE work_plans SET paused_at=now()-interval '2 days' WHERE id=$1", [plan.id]);
  await store.work.plans.takeDefaults();
  expect((await store.work.plans.get(plan.id)).state).toBe('paused');
});

const fail = async (w: RemoteWork) => runners.complete(w.instance.executionTarget.slice(7), CompletePost.parse({
  runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'failed', text: '', errorCode: 'adapter_failed',
}));

it.each([true, false])('retries at most once with retryFailure=%s', async retryFailure => {
  const {make, detail, rules} = await start({retryFailure}, {}, false, 'milestones');
  await fail(await make());
  if (retryFailure) {
    expect((await detail()).item.pending).toBeNull();
    await fail(await make());
  }
  expect((await detail()).item.pending?.kind).toBe('turn_failed');
  expect(await rules()).toEqual(retryFailure ? ['retryFailure'] : []);
  expect(await make()).toBeNull();
});

it.each([true, false])('sends a repeated finding back once with repeatFinding=%s', async repeatFinding => {
  const {make, review, detail, rules} = await start({repeatFinding}, {}, false, 'milestones');
  for (let i = 0; i < (repeatFinding ? 3 : 2); i++) {
    await turn(await make(), ready);
    await turn(await review(), {...approve, verdict: 'changes_requested', findings: [{severity: 'medium', description: 'Fix layout', repeated: i > 0}]});
  }
  expect((await detail()).item.pending?.kind).toBe('repeated_finding');
  expect(await rules()).toEqual(repeatFinding ? ['repeatFinding'] : []);
});

it.each(['allowed', 'disabled', 'exhausted'])('extends within the plan only (%s)', async scenario => {
  const {make, detail, rules, plan} = await start({extendLimits: scenario !== 'disabled'}, {limits: {turns: 1}});
  const w = await make();
  if (scenario === 'exhausted') {
    await pool.query('UPDATE work_plans SET limits=$2 WHERE id=$1', [plan.id, {seconds: 60}]);
    await pool.query("UPDATE runs SET started_at=now()-interval '61 seconds' WHERE id=$1", [w.lease.runId]);
  }
  await turn(w, ready);
  expect(await rules()).toEqual(scenario === 'allowed' ? ['extendLimits'] : []);
  if (scenario === 'allowed') expect((await detail()).item).toMatchObject({stage: 'review', pending: null, limits: {turns: 2}});
  else expect((await detail()).item.pending?.kind).toBe('limit');
});

it.each(['allowed', 'disabled', 'expanded', 'resource'])('splits only a partition of the original scope (%s)', async scenario => {
  const {make, detail, rules, id, events} = await start({scopedSplit: scenario !== 'disabled'}, {acceptance: ['Build', 'Test']});
  const items = ['Build', 'Test'].map((title, i) => ({title, key: title, maker: 'builder', reviewers: ['checker'], brief: 'A page for the fair.', acceptance: [title],
    ...(i && scenario === 'expanded' ? {brief: 'Create a new account.'} : {}), ...(i && scenario === 'resource' ? {finishInstruction: FINISH, finishTarget: TARGET} : {})}));
  await turn(await make(), {type: 'split', reason: 'Separate criteria.', briefing: {done: 'Proposed parts.', problems: 'None.', decision: 'Approve?', next: 'Start parts.'}, items});
  if (scenario === 'allowed') {
    expect(await rules()).toEqual(['scopedSplit']);
    expect((await detail()).item.state).toBe('stopped');
    await store.work.undoDelegation(id, (await events())[0]!.id);
  } else expect(await rules()).toEqual([]);
  expect((await detail()).item.pending?.kind).toBe('approve_split');
});

it.each([{type: 'sign_in', signIn: {tool: 'example-cli', flow: 'command', command: 'example-cli login'}}, {type: 'question', question: 'Which design?', options: []}, {type: 'blocked', reason: 'Production change', needed: 'Owner permission'}])('leaves $type in the Inbox', async result => {
  const {make, detail, rules} = await start();
  await turn(await make(), result);
  expect((await detail()).item.state).toBe('waiting_for_you');
  expect(await rules()).toEqual([]);
});

it('leaves unstructured finishes and protected targets to the owner', async () => {
  expect(() => FinishTarget.parse({...TARGET, branch: 'main'})).toThrow();
  const {make, review, detail, rules} = await start({}, {finishInstruction: 'Publish the release.'});
  await turn(await make(), ready);
  await turn(await review(), approve);
  expect((await detail()).item.state).toBe('ready_for_you');
  expect(await rules()).toEqual([]);
});

it('keeps a production instruction in the Inbox even with a valid integration target', async () => {
  const {make, review, detail, rules} = await start({}, {finishInstruction: 'Merge into next and deploy to production.', finishTarget: TARGET});
  await turn(await make(), ready);
  await turn(await review(), approve);
  expect((await detail()).item.state).toBe('ready_for_you');
  expect(await rules()).toEqual([]);
});

it.each([1, 2])('extends metered item cost only below the plan budget of %s', async costUsd => {
  const {room, spec, a, b} = await setup();
  await store.updateRoom(room.id, {delegation: RoomDelegation.parse({enabled: true})});
  for (const agent of [a, b]) await store.updateModel(agent.id, {billing: 'metered'});
  const plan = await store.work.plans.create(room.id, {title: 'Fair', autonomy: 'every_step', limits: {costUsd}, items: [spec({limits: {costUsd: 1}})]});
  const running = await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  const w = await claim(a.executionTarget);
  await submit(w, ready);
  await complete(w, 1);
  const {item, events} = await store.work.get(running.items[0]!.workItemId!);
  expect(item.limits.costUsd).toBe(costUsd);
  expect(events.filter(e => e.type === 'delegated').map(e => e.detail.rule)).toEqual(costUsd === 1 ? [] : ['extendLimits']);
  if (costUsd === 1) expect(item.pending?.kind).toBe('limit');
  else expect(item.stage).toBe('review');
  expect((await store.work.plans.get(plan.id)).limits.costUsd).toBe(costUsd);
});

it('does not accept a failing required check', async () => {
  const {make, review, detail, rules} = await start();
  await turn(await make(), {...ready, externalChecks: [check('CI / test', 'failing', 1)]});
  await expect(submit(await review(), {...approve, externalChecks: [check('CI / test', 'failing', 2)]})).rejects.toMatchObject({code: 'work_checks_failing'});
  expect((await detail()).item.stage).toBe('review');
  expect(await rules()).toEqual([]);
});

it('withdraws an unclaimed retry and keeps the prior failure available', async () => {
  const {make, id, events} = await start();
  await complete(await make());
  const restored = await store.work.undoDelegation(id, (await events())[0]!.id);
  expect(restored.pending?.kind).toBe('turn_failed');
  expect(await make()).toBeNull();
});

it('delegates a routine non-production finish without a repository and tells the maker when to stop', async () => {
  const {make, review, rules, detail} = await start({}, {
    finishInstruction: 'Integrate the reviewed work into the non-production destination and report checks.',
    brief: 'Add the reviewed text to the draft booklet.', acceptance: ['The caption is present.'],
  });
  await turn(await make(), {type: 'ready_for_review', summary: 'Caption ready.', checks: 'Proofread.', outputs: [{kind: 'file', path: 'caption.txt', label: 'Caption'}]});
  await turn(await review(), {...approve, outputs: [], externalChecks: [], criteria: [{criterion: 1, status: 'met', reason: 'Caption present.'}]});
  expect(await rules()).toEqual(['acceptReview', 'integrate']);
  const finish = await make();
  expect(finish.task?.work?.carry).toContain('Integrate into a non-production destination');
  expect(finish.task?.work?.carry).toContain('destination is unclear');
  expect(finish.task?.work?.carry).toContain('irreversible');
  await turn(finish, {type: 'ready_for_review', summary: 'Updated draft.', checks: 'Read back.', outputs: [{kind: 'file', path: 'draft.txt', label: 'Draft'}]});
  expect((await detail()).item.state).toBe('accepted');
});

it.each([
  ['Integrate into production.', false],
  ['Integrate into a non-production destination and delete the source.', false],
  ['Integrate into a non-production destination.', true],
] as const)('leaves unsafe or unpinned work with the owner for %s', async (finishInstruction, repository) => {
  const {make, review, detail, rules} = await start({}, {finishInstruction});
  const evidence = repository ? {} : {outputs: [{kind: 'file', path: 'draft.txt', label: 'Draft'}], externalChecks: []};
  await turn(await make(), {...ready, ...evidence});
  await turn(await review(), {...approve, ...evidence});
  expect((await detail()).item.state).toBe('ready_for_you');
  expect(await rules()).toEqual([]);
});

it('records only changed policy names and redacts private text in room history', async () => {
  const room = await store.createRoom({title: 'Drafts', checksNotRequired: ['Preview']});
  const delegation = RoomDelegation.parse({enabled: true, integrate: false});
  const checksNotRequired = ['Spelling', 'token=examplevalue'];
  await store.updateRoom(room.id, {delegation, checksNotRequired, rules: 'Unrelated private text'});
  await store.updateRoom(room.id, {delegation, checksNotRequired});
  expect(await store.getRoom(room.id)).toMatchObject({delegation, checksNotRequired});
  const messages = (await store.history(room.id)).messages.map(m => m.body);
  expect(messages).toHaveLength(2);
  expect(messages[0]).toContain('Preview');
  expect(messages[1]).toContain('Room delegation switched on');
  expect(messages[1]).toContain('Integrate into a non-production destination switched off');
  expect(messages[1]).toContain('Spelling');
  expect(messages[1]).toContain('Room exemptions removed: Preview');
  expect(messages[1]).not.toMatch(/examplevalue|Unrelated private text|Retry a failed turn/);
});

const scope: GrantSettings = {repository: REPO, base: 'next', actions: ['createBranch', 'pushBranch', 'openReview', 'integrate']};
const use = (w: RemoteWork, grant: GrantUseInput) => runners.consumeApproval(w.instance.executionTarget.slice(7), w.lease.runId, w.lease.fencingToken, grant);
const destination = {finishInstruction: FINISH, finishTarget: TARGET};

it('delivers exact maker and accepted finish grants and records use only for that turn', async () => {
  const {room, id, make, review, events} = await start({}, destination);
  await store.updateRoom(room.id, {standingGrants: [scope]});
  const revision = (await store.getRoom(room.id)).standingGrants![0]!.revision;
  const maker = await make(), branch = 'work/' + id;
  const grants = maker.task!.work!.standingGrants!;
  expect(grants).toEqual(scope.actions.slice(0, 3).map(action => ({action, branch, base: 'next', repository: REPO, revision})));
  expect(await events()).toEqual([]);
  for (const grant of grants) await use(maker, grant);
  await use(maker, grants[0]!);
  expect(await events()).toHaveLength(3);
  for (const patch of [{branch: 'main'}, {repository: 'example/other'}, {revision: randomUUID()}, {action: 'integrate'}] as const)
    await expect(use(maker, {...grants[0]!, ...patch})).rejects.toMatchObject({code: 'standing_grant_unavailable'});
  const outputs = [PR, {...ON_A, branch}];
  await turn(maker, {...ready, outputs});
  const reviewer = await review();
  expect(reviewer.task!.work!.standingGrants).toEqual([]);
  await expect(use(reviewer, grants[0]!)).rejects.toMatchObject({code: 'standing_grant_unavailable'});
  await turn(reviewer, {...approve, outputs});
  const finish = await make();
  const integration = {...grants[0]!, action: 'integrate' as const, commit: A};
  expect(finish.task!.work!.standingGrants).toEqual([integration]);
  await expect(use(finish, {...integration, commit: 'b'.repeat(40)})).rejects.toMatchObject({code: 'standing_grant_unavailable'});
  await use(finish, integration);
  expect((await events()).map(e => e.detail)).toContainEqual(expect.objectContaining({
    rule: 'standingApproval', grant: integration, description: expect.stringContaining('accepted revision'),
  }));
});

it('rejects stale use, narrows the next retry and preserves the original decision after revocation', async () => {
  const {room, make, review, events} = await start({}, destination);
  await store.updateRoom(room.id, {standingGrants: [scope]});
  const first = await make(), grant = first.task!.work!.standingGrants![0]!;
  await use(first, grant);
  const original = (await events())[0]!;
  await store.updateRoom(room.id, {standingGrants: [{...scope, actions: ['createBranch']}]});
  await expect(use(first, grant)).rejects.toMatchObject({code: 'standing_grant_unavailable'});
  await fail(first);
  const retry = await make(), grants = retry.task!.work!.standingGrants!;
  expect(grants).toEqual([{...grant, revision: expect.not.stringMatching(grant.revision)}]);
  await store.updateRoom(room.id, {standingGrants: []});
  await expect(use(retry, grants[0]!)).rejects.toMatchObject({code: 'standing_grant_unavailable'});
  await turn(retry, ready);
  await turn(await review(), approve);
  expect((await make()).task!.work!.standingGrants).toEqual([]);
  expect(await events()).toContainEqual(original);
  expect((await store.history(room.id)).messages.filter(m => m.body.includes('standing approval')).map(m => m.body))
    .toEqual([expect.stringContaining('Granted'), expect.stringContaining('Revoked'), expect.stringContaining('Revoked')]);
});

it('confines approvals to the owner, room and exact destination', async () => {
  const first = await start({}, destination);
  await store.updateRoom(first.room.id, {standingGrants: [scope]});
  const grant = (await first.make()).task!.work!.standingGrants![0]!;
  const second = await start({}, destination);
  const other = await second.make();
  expect(other.task!.work!.standingGrants).toEqual([]);
  await expect(use(other, grant)).rejects.toMatchObject({code: 'standing_grant_unavailable'});
  await expect(new ProtocolRoomStore(pool, randomUUID()).updateRoom(first.room.id, {standingGrants: []})).rejects.toMatchObject({code: 'room_not_found'});
  await store.updateRoom(second.room.id, {standingGrants: [{...scope, repository: 'example/other'}]});
  await fail(other);
  expect((await second.make()).task!.work!.standingGrants).toEqual([]);
});

it('asks the owner when a plain review link cannot identify a revision or destination', async () => {
  const {make, review, detail, rules} = await start({}, {finishInstruction: 'Integrate into a non-production destination.'});
  const evidence = {outputs: [{kind: 'link', url: PR.url}], externalChecks: []};
  await turn(await make(), {...ready, ...evidence});
  await turn(await review(), {...approve, ...evidence});
  expect((await detail()).item.state).toBe('ready_for_you');
  expect(await rules()).toEqual([]);
});

it('hides sensitive plan check names in history just like room policy changes', async () => {
  const {room, plan} = await start();
  await store.work.plans.update(plan.id, {checksNotRequired: ['Preview', 'token=examplevalue']});
  const message = (await store.history(room.id)).messages.at(-1)!.body;
  expect(message).toContain('Preview');
  expect(message).toContain('[redacted]');
  expect(message).not.toContain('examplevalue');
});
