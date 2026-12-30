// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.4: the whole loop of a plan with only the command line. Runs the built CLI as its users do, against a server
// on a loopback port; the agents are synthetic.
import { chatClient } from './chat-client.js';
import { testSoftware } from './software.js';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve, type ServerType } from '@hono/node-server';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, WorkItemCreate, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { LocalAttachmentStorage } from '../../src/attachment-storage.js';
import { applyMigrations } from '../../src/database.js';
import { GovernanceStore } from '../../src/governance-store.js';
import { RunnerStore } from '../../src/runner-store.js';
import { StepApprovals } from '../../src/step-approvals.js';
import { createWorkspaces } from '../../src/workspaces.js';
import { ProtocolRoomStore, chatCapabilities, governanceDocument } from './fixtures.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 12}), cli = fileURLToPath(new URL('../../../../js/cli.mjs', import.meta.url));
const FEATURES = ['task-handoff', 'execution-timing', 'dispatch', 'owner-briefing', 'long-turns', 'work-planning', 'criteria-status', 'plan-lead', 'step-approvals', 'tool-sign-in', 'external-checks'] as const;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Ran = {code: number | null; json: Json; error: Json; text: string; ms: number};
let dir: string, home: string, owner: string, key: string, port: number, server: ServerType, workspaces: ReturnType<typeof createWorkspaces>, store: ProtocolRoomStore, runners: RunnerStore;

beforeAll(async () => { await applyMigrations(pool); dir = await mkdtemp(join(tmpdir(), 'synauta-cli-loop-')); });
afterAll(async () => { await pool.end(); await rm(dir, {recursive: true, force: true}); });
const listen = (at: number) => new Promise<void>(resolve => { server = serve({fetch: workspaces.app.fetch, port: at, hostname: '127.0.0.1'}, info => { port = (info as AddressInfo).port; resolve(); }); });
const hangUp = () => new Promise<void>(resolve => { server.close(() => resolve()); if ('closeAllConnections' in server) server.closeAllConnections(); });
beforeEach(async () => {
  owner = (await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES('Synthetic owner',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
  key = randomBytes(32).toString('hex'); home = await mkdtemp(join(dir, 'home-')); await writeFile(join(home, 'key'), key, {mode: 0o600});
  workspaces = createWorkspaces({mcpEnabled: true, pool, bootstrapOwner: owner, storage: new LocalAttachmentStorage(dir), ownerToken: key, publicOrigin: 'https://rooms.example.invalid', ready: async () => {}, loginConfig: {ownerKeyLogin: false}});
  store = new ProtocolRoomStore(pool, owner); runners = new RunnerStore(store);
  await listen(0);
});
afterEach(hangUp);

function run(args: string[], as: 'owner' | 'assistant' = 'owner'): Promise<Ran> {
  const env: NodeJS.ProcessEnv = {PATH: process.env.PATH, SYNAUTA_HOME: home, ...as === 'owner' ? {SYNAUTA_URL: `http://127.0.0.1:${port}`, SYNAUTA_OWNER_TOKEN_FILE: join(home, 'key')} : {}};
  const started = Date.now(), child = spawn(process.execPath, [cli, ...args], {env}), out: Buffer[] = [], err: Buffer[] = [];
  child.stdout.on('data', d => out.push(d)); child.stderr.on('data', d => err.push(d));
  const json = (text: string) => { try { return JSON.parse(text) as Json; } catch { return {}; } };
  return new Promise(resolve => child.on('close', code => { const text = Buffer.concat(out).toString(), error = Buffer.concat(err).toString(); resolve({code, json: json(text), error: json(error), text, ms: Date.now() - started}); }));
}
/** A command that must succeed. Every answer is bounded, and has a link and the next commands. */
async function ok(...args: string[]) {
  const r = await run(args);
  expect(r.code, `${args.join(' ')}: ${JSON.stringify(r.error)}`).toBe(0);
  answered(r); return r.json;
}
function answered(r: Ran) {
  expect(r.text.length).toBeLessThanOrEqual(24000);
  expect(r.json.link).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${port}/#`));
  expect(Array.isArray(r.json.next)).toBe(true);
}
/** Runs a command that an answer offered, split into words by a shell, with its placeholder filled in. */
function offered(command: string, text = 'Go on.') {
  const words = spawnSync('/bin/sh', ['-c', `synauta() { printf '%s\\0' "$@"; }; ${command}`]).stdout.toString().split('\0').slice(0, -1);
  return ok(...words.map(w => w === 'TEXT' ? text : w));
}
const exitOf = (wait: Json, does: string) => { const e = (wait.exits as Json[]).find(x => String(x.do).includes(does)); expect(e, `${does} in ${JSON.stringify(wait.exits)}`).toBeTruthy(); return e!; };

const briefing = {done: 'Done.', problems: 'None.', decision: 'Decide.', next: 'Next.'};
const ready: TurnResultInput = {type: 'ready_for_review', summary: 'Draft ready.', checks: '', outputs: []};
const approve: TurnResultInput = {type: 'verdict', verdict: 'approve', summary: 'Looks good.', findings: [], outputs: [], criteria: [{criterion: 1, status: 'met', reason: 'Checked.'}], briefing};
const question: TurnResultInput = {type: 'question', question: 'Which day?', options: ['Saturday', 'Sunday'], briefing};
const proposed = (k: string, title: string, extra: object = {}) => ({key: k, title, brief: `${title} for the clean-up day.`, acceptance: [`${title} is confirmed`], maker: 'maker', reviewers: ['reviewer'], ...extra});
const proposal = (...items: object[]): TurnResultInput => ({type: 'proposal', summary: 'Two steps.', items, briefing} as never);

async function room(title = `Room ${randomUUID().slice(0, 8)}`) {
  const made = await store.createRoom({title, mode: 'collaborative', limits: {}}), agents: Record<string, {id: string; runner: string}> = {};
  for (const [position, handle] of ['maker', 'reviewer', 'planner'].entries()) {
    const m = await store.createModel({name: `${title} ${handle}`, providerRef: 'mock', model: handle});
    const p = await store.addParticipant(made.id, {modelId: m.id, handle, displayName: handle, position});
    await runners.register(m.executionTarget.slice(7), {protocol: 'v1', software: testSoftware, features: [...FEATURES] as never, instances: [{id: m.id, capabilities: chatCapabilities}], repositoryBindings: []});
    agents[handle] = {id: p.id, runner: m.executionTarget.slice(7)};
  }
  const claim = async (handle: string) => { const w = (await runners.claim(agents[handle]!.runner, randomUUID())).work; expect(w, `${handle} has a turn`).toBeTruthy(); return w!; };
  const finish = async (handle: string, w: RemoteWork, result: TurnResultInput) => {
    const lease = {runId: w.lease.runId, fencingToken: w.lease.fencingToken};
    await runners.event(agents[handle]!.runner, EventPost.parse({...lease, sequence: 1, event: {type: 'turn_result', result}}));
    await runners.complete(agents[handle]!.runner, CompletePost.parse({...lease, status: 'succeeded', text: 'Synthetic turn reply'}));
  };
  const turn = async (handle: string, result: TurnResultInput) => finish(handle, await claim(handle), result);
  const spec = (name: string, extra: object = {}) => WorkItemCreate.parse({title: name, brief: `${name} for the offsite.`, acceptance: ['Fits the budget'], makerId: agents.maker!.id, reviewerIds: [agents.reviewer!.id], ...extra});
  return {id: made.id, title, agents, claim, finish, turn, spec};
}
const file = async (text: string) => { const path = join(home, `${randomUUID()}.md`); await writeFile(path, text); return path; };
/** Signs an assistant in and stores its token where `synauta login --assistant` does. */
async function assistant(rooms: string[], permissions: object = {}) {
  const session = workspaces.auth.issue(owner), secret = randomBytes(32).toString('hex');
  const call = async (path: string, body: object, headers: object) => (await workspaces.app.request(path, {method: 'POST', headers: {'content-type': 'application/json', ...headers}, body: JSON.stringify(body)})).json() as Promise<Json>;
  const made = await call('/v1/login-requests', {name: 'Helper', scope: 'assistant', secretHash: createHash('sha256').update(secret).digest('hex')}, {});
  await call(`/v1/login-requests/${made.id}/approve`, {code: made.code, rooms, ...permissions}, {cookie: session.cookie, origin: 'https://rooms.example.invalid', 'x-synauta-csrf': session.session.csrf});
  const {token} = await call('/v1/login-requests/poll', {id: made.id}, {authorization: `Bearer ${secret}`});
  await mkdir(join(home, 'share', 'cli'), {recursive: true});
  await writeFile(join(home, 'share', 'cli', 'assistant.json'), JSON.stringify({server: `http://127.0.0.1:${port}`, token, name: 'Helper'}), {mode: 0o600});
}

it('takes a goal to an accepted plan with only the command line', {timeout: 90000}, async () => {
  const r = await room();
  const made = await ok('work', 'plan', '--room', r.title, '--planner', 'planner', '--goal', await file('# Clean-up day\n\nA clean park by spring.'), '--asks', 'every-step');
  expect(made).toMatchObject({title: 'Clean-up day', state: 'draft', waiting: [], items: []});
  const plan = String(made.id), watching = run(['watch', '--plan', plan, '--minutes', '1']);
  await r.turn('planner', proposal(proposed('park', 'Book the park'), proposed('poster', 'Print posters'), proposed('band', 'Hire a band')));
  const proposedNow = await watching; answered(proposedNow);
  expect(proposedNow).toMatchObject({code: 0, json: {result: 'needs_person', plan, waiting: [{kind: 'item', needs: 'review_proposal'}]}});
  // Review and change the items.
  expect(await ok('plan', 'item', '--plan', plan, '--item', '1')).toMatchObject({position: 1, title: 'Book the park', brief: 'Book the park for the clean-up day.', acceptance: ['Book the park is confirmed'], maker: '@maker'});
  expect(await ok('plan', 'edit', '--plan', plan, '--item', '2', '--title', 'Print and hang posters', '--brief', await file('Print twenty and hang them.'), '--acceptance', await file('- Twenty posters hang'), '--after', '1'))
    .toMatchObject({title: 'Print and hang posters', brief: 'Print twenty and hang them.', acceptance: ['Twenty posters hang'], dependsOn: [expect.stringMatching(/^[A-Z0-9]+-1$/)]});
  await ok('plan', 'remove', '--plan', plan, '--item', '3');
  expect(await ok('plan', 'add', '--plan', plan, '--title', 'Thank the volunteers', '--brief', await file('Write a note.'), '--reviewer', 'reviewer', '--after', '2', '--selected', 'no')).toMatchObject({title: 'Thank the volunteers', maker: null});
  // Start two of the three, follow, answer the question, accept each item.
  expect(await ok('plan', 'start', '--plan', plan, '--items', '1,2')).toMatchObject({state: 'running', items: [{status: 'queued'}, {status: 'selected'}, {status: 'proposed'}]});
  await r.turn('maker', question);
  const asked = await ok('watch', '--plan', plan, '--minutes', '1');
  expect(asked.waiting[0]).toMatchObject({needs: 'question', question: 'Which day?', choices: ['Saturday', 'Sunday']});
  const waitingItem = (await store.work.plans.get(plan)).items[0]!.workItemId!;
  for (const response of [asked, await ok('inbox'), await ok('work', 'show', '--item', waitingItem)]) {
    expect(JSON.stringify(response)).not.toContain('work accept');
  }
  expect(await run(['work', 'accept', '--item', waitingItem])).toMatchObject({code: 7, error: {error: 'work_decision_not_allowed'}});
  await ok('plan', 'answer', '--plan', plan, '--text', 'Saturday');
  const again = await r.claim('maker'); expect(again.task?.work?.carry).toContain('Saturday');
  await r.finish('maker', again, ready); await r.turn('reviewer', approve);
  const first = await ok('watch', '--plan', plan);
  expect(first.waiting[0]).toMatchObject({needs: 'ready', title: 'Book the park'});
  expect(await offered(exitOf(first.waiting[0], 'Accept').command)).toMatchObject({state: 'accepted', outcome: 'completed'});
  await r.turn('maker', ready); await r.turn('reviewer', approve);
  const item = (await ok('work', 'show', '--plan', plan)).items[1].workItemId as string;
  expect(await ok('work', 'accept', '--item', item)).toMatchObject({state: 'accepted'});
  const done = await ok('watch', '--plan', plan);
  expect(done.waiting).toEqual([]);
  expect(await ok('watch', '--plan', plan)).toMatchObject({result: 'ended', summary: expect.stringMatching(/^[A-Z0-9]+-P1 "Clean-up day" ended: completed\.$/)});
});

it('pauses, resumes, runs again and stops a plan, and answers its lead', {timeout: 90000}, async () => {
  const r = await room(), plans = store.work.plans;
  const plan = await plans.create(r.id, {title: 'Offsite', autonomy: 'every_step', items: [r.spec('Venue'), r.spec('Food')]});
  expect((await ok('watch', '--plan', plan.id)).waiting[0]).toMatchObject({needs: 'start', exits: [{command: expect.stringContaining('plan start --plan')}]});
  await ok('plan', 'start', '--plan', plan.id);
  expect(await ok('plan', 'pause', '--plan', plan.id)).toMatchObject({state: 'paused', waiting: [{kind: 'plan', needs: 'paused'}]});
  expect(await ok('plan', 'resume', '--plan', plan.id)).toMatchObject({state: 'running'});
  const venue = (await plans.get(plan.id)).items[0]!.workItemId!;
  await ok('work', 'stop', '--item', venue);
  const ended = (await ok('work', 'show', '--plan', plan.id)).waiting[0];
  await offered(exitOf(ended, '-1 again').command);
  expect((await plans.get(plan.id)).items[0]!).toMatchObject({status: 'queued'});
  // A lead that asks: the option itself is the command.
  await plans.update(plan.id, {lead: {participantId: r.agents.planner!.id, integration: ''}});
  await r.turn('maker', ready); await r.turn('reviewer', approve);
  await ok('work', 'accept', '--item', (await plans.get(plan.id)).items[0]!.workItemId!);
  await r.turn('planner', {type: 'lead', summary: 'Merged.', outputs: [], items: [], guidance: null, ask: {question: 'It\'s 80 euros. Pay?', options: ['Yes, it\'s fine', 'No'], recommendation: 'Yes.'}, briefing} as never);
  const lead = (await ok('watch', '--plan', plan.id)).waiting[0];
  expect(lead).toMatchObject({kind: 'plan', question: 'It\'s 80 euros. Pay?'});
  const old = exitOf(lead, 'it\'s fine').command as string;
  expect(await offered(old)).toMatchObject({state: 'running'});
  expect((await r.claim('planner')).task?.work?.carry).toContain('Yes, it\'s fine');
  // The same command again names a wait that is over.
  const late = await run(['plan', 'pause', '--plan', plan.id, '--wait', 'aaaaaaaaaa']);
  expect(late).toMatchObject({code: 7, error: {error: 'decision_closed_or_changed'}});
  expect(await ok('plan', 'stop', '--plan', plan.id)).toMatchObject({state: 'stopped', outcome: 'ended_unmet'});
  expect(await run(['plan', 'resume', '--plan', plan.id])).toMatchObject({code: 7, error: {error: 'work_plan_stopped', link: expect.stringContaining(`plan=${plan.id}`)}});
});

it('waives only the blocking checks that the owner saw', {timeout: 60000}, async () => {
  const r = await room(), item = await store.work.create(r.id, r.spec('Site')), commit = 'a'.repeat(40);
  const outputs = [{kind: 'commit' as const, repository: 'example/site', commit}], externalChecks = ['Lint', 'Build'].map(name => ({output: 1, name, status: 'pending' as const, revision: commit, observedAt: new Date().toISOString()}));
  await r.turn('maker', {...ready, outputs, externalChecks} as never); await r.turn('reviewer', {...approve, outputs} as never);
  await store.work.setChecksNotRequired(item.id, ['Build']);
  const seen = (await ok('inbox')).waiting[0]; expect(seen.blockingChecks).toEqual(['Lint: pending']);
  const choice = exitOf(seen, 'Waive');
  expect(choice).toMatchObject({number: 1, sends: 'I accept without these checks'});
  const words = choice.command.split(' ').slice(1);
  // Build is required again: the old command does nothing, and a watch reports the changed list.
  await store.work.setChecksNotRequired(item.id, []);
  expect(await run(words)).toMatchObject({code: 7, error: {error: 'decision_closed_or_changed'}});
  expect((await pool.query('SELECT state,check_waivers FROM work_items WHERE id=$1', [item.id])).rows[0]).toMatchObject({state: 'ready_for_you', check_waivers: []});
  const now = (await ok('watch', '--item', item.id, '--seen', seen.id)).waiting[0]; expect([...now.blockingChecks].sort()).toEqual(['Build: pending', 'Lint: pending']);
  expect(await offered(exitOf(now, 'Waive').command)).toMatchObject({state: 'accepted'});
  const history = await store.work.get(item.id);
  expect(history.events.find(e => e.type === 'checks_waived')?.detail).toMatchObject({
    note: choice.sends, explanation: 'The owner gave no other reason.', checks: expect.arrayContaining([expect.objectContaining({name: 'Build'}), expect.objectContaining({name: 'Lint'})])});
});

it('offers identical numbered reasons in the CLI and MCP, with waivers reserved for the owner', async () => {
  const r = await room(), {call, client} = await chatClient(workspaces, owner, {rooms: [r.id], acceptWork: true});
  for (const via of ['cli', 'mcp']) {
    const item = await store.work.create(r.id, r.spec('Site'));
    const outputs = [{kind: 'commit', repository: 'example/site', commit: 'a'.repeat(40)}];
    const externalChecks = [{output: 1, name: 'Build', status: 'cancelled', observedAt: new Date().toISOString()}];
    await r.turn('maker', {...ready, outputs, externalChecks} as never);
    await r.turn('reviewer', {...approve, outputs} as never);
    const shown = (await ok('watch', '--item', item.id)).waiting[0];
    const reasons = (wait: Json) => wait.exits.filter((e: Json) => e.number).map(({number, sends}: Json) => ({number, sends}));
    const chat = (await call('watch', {item: item.id})).waiting as Json[];
    expect(reasons(chat[0]!)).toEqual(reasons(shown));
    expect(exitOf(chat[0]!, 'Waive')).toMatchObject({needs: 'the owner'});
    expect(exitOf(chat[0]!, 'Waive').command).toBeUndefined();
    const back = exitOf(shown, 'Send back');
    expect(back).toMatchObject({number: 1, sends: 'Run the cancelled checks again'});
    if (via === 'cli') await offered(back.command);
    else await call('work', {action: 'send-back', item: item.id, wait: shown.id, choose: 1});
    expect((await store.work.get(item.id)).events.find(e => e.type === 'note')?.detail.note).toBe(back.sends);
    await store.work.decide(item.id, 'stop', '');
  }
  await client.close();
});

it('keeps watching a room while an item of a stopped plan goes on', {timeout: 60000}, async () => {
  const r = await room(), plan = await store.work.plans.create(r.id, {title: 'Offsite', items: [r.spec('Venue')]});
  await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  const turn = await r.claim('maker'), before = run(['watch', '--room', r.id, '--minutes', '1']);
  await new Promise(resolve => setTimeout(resolve, 2500));
  await ok('plan', 'stop', '--plan', plan.id);
  expect(await run(['watch', '--room', r.id, '--minutes', '0.05'])).toMatchObject({code: 3, json: {result: 'time_limit', progress: {underWay: [expect.stringMatching(/^[A-Z0-9]+-1 "Venue"$/)]}}});
  // A watch from before the stop goes on too, until the item needs a person.
  await r.finish('maker', turn, question);
  const asked = await before; expect(asked).toMatchObject({code: 0, json: {result: 'needs_person', waiting: [{needs: 'question', title: 'Venue'}]}});
  const last = run(['watch', '--room', r.id, '--minutes', '1', '--seen', asked.json.waiting[0].id]);
  await new Promise(resolve => setTimeout(resolve, 2500)); await ok('work', 'stop', '--item', (await store.work.plans.get(plan.id)).items[0]!.workItemId!);
  expect(await last).toMatchObject({code: 0, json: {result: 'ended', summary: expect.stringMatching(/-1 "Venue" ended_unmet/)}});
});

it('leaves out whole outputs that do not fit, and says where all of them are', {timeout: 60000}, async () => {
  const r = await room(), item = await store.work.create(r.id, r.spec('Site'));
  const links = (who: string) => Array.from({length: 8}, (_, i) => ({kind: 'link' as const, url: `https://example.com/${who}${i}/${'x'.repeat(1800)}`}));
  await r.turn('maker', {...ready, outputs: links('m')} as never); await r.turn('reviewer', {...approve, outputs: links('r')} as never);
  const shown = await ok('work', 'show', '--item', item.id), all = JSON.parse((await run(['work', 'show', '--item', item.id, '--full'])).text).item.outputs as Json[];
  expect(all).toHaveLength(16); expect(shown.outputs.length).toBeGreaterThan(0);
  expect(shown.outputs).toEqual(all.slice(0, shown.outputs.length)); expect(shown.moreOutputs).toBe(16 - shown.outputs.length);
  expect(shown.next).toContain(`synauta work show --item ${item.id} --full`);
});

it('returns from watch within seconds, waits out a lost connection, skips what was seen and ends at its limit', {timeout: 90000}, async () => {
  const r = await room(), item = await store.work.create(r.id, r.spec('Venue'));
  // Time limit: its own result and exit code, close to the limit.
  const limit = await run(['watch', '--item', item.id, '--minutes', '0.05']); answered(limit);
  expect(limit).toMatchObject({code: 3, json: {result: 'time_limit', item: item.id, progress: {state: 'queued'}}});
  expect(limit.ms).toBeLessThan(12000);
  // The server goes away and comes back; the change meanwhile is reported.
  const watching = run(['watch', '--item', item.id, '--minutes', '1']);
  await new Promise(resolve => setTimeout(resolve, 2500));
  await hangUp(); await new Promise(resolve => setTimeout(resolve, 5000));
  await r.turn('maker', question); await listen(port);
  const changed = Date.now(), back = await watching;
  expect(back).toMatchObject({code: 0, json: {result: 'needs_person', connectionLost: 1, waiting: [{needs: 'question'}]}});
  expect(Date.now() - changed).toBeLessThan(10000);
  // What was reported is skipped; the next thing is not.
  const seen = back.json.waiting[0].id as string;
  expect(back.json.next).toContainEqual(expect.stringContaining(`--seen ${seen}`));
  expect(await run(['watch', '--item', item.id, '--minutes', '0.05', '--seen', seen])).toMatchObject({code: 3, json: {stillWaiting: 1}});
  await ok('work', 'answer', '--item', item.id, '--text', 'Sunday'); await r.turn('maker', question);
  expect(await ok('watch', '--item', item.id, '--seen', seen)).toMatchObject({result: 'needs_person'});
  // A room: ends when its work ends.
  const other = run(['watch', '--room', r.title, '--minutes', '1', '--seen', (await ok('inbox')).waiting[0].id]);
  await new Promise(resolve => setTimeout(resolve, 2500)); await store.work.decide(item.id, 'stop', '');
  expect(await other).toMatchObject({code: 0, json: {result: 'ended', summary: expect.stringMatching(/-1 "Venue" ended_unmet/)}});
  // Without a server there is nothing to wait for.
  await hangUp(); expect(await run(['watch', '--item', item.id])).toMatchObject({code: 8, error: {error: 'unreachable'}}); await listen(port);
});

it('lists in the inbox what the page lists, with a way out for each, and decides it', {timeout: 90000}, async () => {
  const r = await room(), one = await store.work.create(r.id, r.spec('Venue'));
  expect(await ok('inbox')).toMatchObject({total: 0, waiting: [], summary: 'Nothing needs the owner.'});
  // A step inside a running turn.
  const w = await r.claim('maker'), steps = new StepApprovals(runners);
  const step = await steps.request(r.agents.maker!.runner, w.lease.runId, {fencingToken: w.lease.fencingToken, requestKey: randomUUID(), title: 'Run make deploy', detail: 'make deploy', options: [{optionId: 'yes', name: 'Allow', kind: 'allow_once'}, {optionId: 'no', name: 'Refuse', kind: 'reject_once'}]});
  const stepped = await ok('watch', '--item', one.id);
  expect(stepped.waiting[0]).toMatchObject({kind: 'step', title: 'Run make deploy'});
  // Approving is a way out, but never the next command: that is to read it.
  expect(stepped.next[0]).toBe(`synauta inbox show --id ${step.id}`); expect(stepped.next.join()).not.toContain('decide');
  // An action and a Council decision, as their agents leave them.
  await new GovernanceStore(store).save(governanceDocument, null);
  const {action, decision} = await governance(r);
  await store.work.plans.create(r.id, {title: 'Paused', items: [r.spec('Food')]}).then(async p => { await store.work.plans.start(p.id, [p.items[0]!.id]); await store.work.plans.control(p.id, 'pause'); });
  const inbox = await ok('inbox');
  expect(inbox.waiting.map((x: Json) => x.kind).sort()).toEqual(['action', 'decision', 'plan', 'step']);
  for (const x of inbox.waiting as Json[]) { expect(x.link).toContain('/#'); for (const e of x.exits as Json[]) expect(e.command, `${x.kind} ${e.do}`).toMatch(/^synauta /); }
  // Read, then decide, with the owner's own sign-in.
  expect(await ok('inbox', 'show', '--id', action)).toMatchObject({kind: 'action', summary: 'Publish the note', action: {operation: 'publish'}});
  await ok('inbox', 'decide', '--id', action, '--choose', 'reject', '--text', 'Not yet.');
  await ok('inbox', 'decide', '--id', decision, '--choose', 'reject');
  await ok('inbox', 'decide', '--id', step.id, '--choose', '2');
  expect((await pool.query('SELECT option_id FROM step_approvals WHERE id=$1', [step.id])).rows[0]).toEqual({option_id: 'no'});
  expect((await ok('inbox', '--room', r.id)).waiting.map((x: Json) => x.kind)).toEqual(['plan']);
});
/** One pending action approval and one pending Council decision, copied into the tables their agents fill. */
async function governance(r: Awaited<ReturnType<typeof room>>) {
  const revision = (await pool.query<{id: string}>('SELECT active_revision_id AS id FROM workspace_governance WHERE owner_id=$1', [owner])).rows[0]!.id;
  const run = (await pool.query<{id: string; task_id: string}>('SELECT r.id,a.task_id FROM runs r JOIN task_attempts a ON a.chain_id=r.chain_id WHERE r.room_id=$1 LIMIT 1', [r.id])).rows[0]!;
  const said = {statement: 'Publish the note', rationale: 'It is ready.', goal: 'next-release', category: 'governance', estimatedCostUsd: 0, changesGovernance: true, dissent: []};
  const request = {requestId: randomUUID(), decision: said, action: {operation: 'publish', parameters: {note: 'note.md'}}, urgency: 'normal', continuation: 'Publish it.'};
  const action = (await pool.query<{id: string}>(`INSERT INTO approval_requests(owner_id,room_id,task_id,root_task_id,requester_id,participant_id,source_run_id,revision_id,request_key,request_hash,request,payload_hash,rule,urgency,expires_at,requester_name)
    SELECT $1,$2,$3,$3,p.template_id,p.id,$4,$5,$6,$7,$8,$7,'rule','normal',now()+interval '1 day','maker' FROM room_participants p WHERE p.id=$9 RETURNING id`, [owner, r.id, run.task_id, run.id, revision, request.requestId, 'a'.repeat(64), JSON.stringify(request), r.agents.maker!.id])).rows[0]!.id;
  const session = (await pool.query<{id: string}>(`INSERT INTO council_sessions(owner_id,room_id,revision_id,task_id,request_key,request_hash,agenda,agents,reserved_budget_usd,created_at) VALUES ($1,$2,$3,$4,$5,$6,'{}','[]',0,now()) RETURNING id`, [owner, r.id, revision, run.task_id, randomUUID(), 'b'.repeat(64)])).rows[0]!.id;
  const decision = (await pool.query<{id: string}>(`INSERT INTO governance_decisions(owner_id,session_id,revision_id,room_id,run_id,request_key,goal,statement,rationale,dissent,level,rule,status,malformed,classification_input)
    VALUES ($1,$2,$3,$4,$5,$6,'next-release','Choose the slower plan','It is safer.','[]','L2','rule','pending',false,$7) RETURNING id`, [owner, session, revision, r.id, run.id, randomUUID(), JSON.stringify({...said, statement: 'Choose the slower plan'})])).rows[0]!.id;
  return {action, decision};
}

it('tells an assistant which permission is missing and where the owner can do it', {timeout: 90000}, async () => {
  const mine = await room(), other = await room(), plan = await store.work.plans.create(mine.id, {title: 'Offsite', autonomy: 'every_step', items: [mine.spec('Venue')]});
  await assistant([mine.id]);
  const as = (...args: string[]) => run([...args, '--assistant'], 'assistant'), link = `http://127.0.0.1:${port}/#room=${mine.id}&plan=${plan.id}`;
  const start = await as('plan', 'start', '--plan', plan.id);
  expect(start).toMatchObject({code: 5, text: '', error: {error: 'assistant_permission_required', permission: 'start_plans', message: expect.stringContaining('start_plans'), link}});
  // It can prepare the plan. What it may not do is offered as the owner's, with the link.
  expect(await as('plan', 'edit', '--plan', plan.id, '--item', '1', '--title', 'Book the venue')).toMatchObject({code: 0, json: {title: 'Book the venue'}});
  expect((await as('watch', '--plan', plan.id)).json.waiting[0].exits).toEqual([{do: 'Start the plan', needs: expect.stringContaining('start_plans'), link}]);
  await store.work.plans.start(plan.id, [plan.items[0]!.id]);
  await mine.turn('maker', ready); await mine.turn('reviewer', approve); await store.work.create(other.id, other.spec('Secret')); await other.turn('maker', question);
  const inbox = await as('inbox');
  expect(inbox.json).toMatchObject({total: 1, waiting: [{title: 'Book the venue'}]});
  expect(inbox.text).not.toContain('Secret');
  const exits = inbox.json.waiting[0].exits;
  expect(exits).toMatchObject([
    {number: 1, sends: 'Please revise and resubmit', command: expect.stringMatching(/work send-back .* --choose 1 --assistant$/)},
    {needs: expect.stringContaining('accept_work'), link: expect.stringContaining('#room=')},
    {command: expect.stringMatching(/work send-back .* --text TEXT --assistant$/)},
    {command: expect.stringMatching(/work stop .* --assistant$/)},
  ]);
  expect(exits[1].command).toBeUndefined();
  const item = (await store.work.plans.get(plan.id)).items[0]!.workItemId!;
  expect(await as('work', 'accept', '--item', item)).toMatchObject({code: 5, error: {permission: 'accept_work', link: expect.stringContaining(item)}});
  expect(await as('work', 'extend', '--item', item)).toMatchObject({code: 5, error: {error: 'assistant_not_allowed', link: expect.stringContaining(item)}});
  // It learns the codes and the rule with the answers, and can use a code in place of an id.
  const {code} = (await store.work.get(item)).item;
  expect(inbox.json).toMatchObject({naming: expect.stringContaining('fixed codes'), waiting: [{code: `${code} Q1`}]});
  expect(await as('work', 'show', '--item', code!.toLowerCase())).toMatchObject({code: 0, json: {id: item, code, naming: expect.stringContaining('fixed codes')}});
  expect(await as('work', 'show', '--item', (await store.work.list(other.id))[0]!.code!)).toMatchObject({code: 6, error: {error: 'code_not_found'}});
  // Something in another room does not exist for it.
  expect(await as('watch', '--room', other.id)).toMatchObject({code: 6});
  // It learns that an action and a Council decision wait, not what they are, and cannot decide them.
  await new GovernanceStore(store).save(governanceDocument, null);
  const {action} = await governance(mine), waiting = await as('inbox');
  expect(waiting.json.waiting.map((x: Json) => x.kind)).toEqual(['item', 'action', 'decision']);
  expect(waiting.text).not.toContain('Publish the note'); expect(waiting.text).not.toContain('slower plan');
  expect(await as('inbox', 'decide', '--id', action, '--choose', 'approve')).toMatchObject({code: 5, error: {error: 'assistant_not_allowed', link: expect.stringContaining(`approval=${action}`)}});
  // With the permission, the same command works.
  await pool.query("UPDATE access_tokens SET accept_work=true WHERE owner_id=$1 AND scope='assistant'", [owner]);
  expect(await as('work', 'accept', '--item', item)).toMatchObject({code: 0, json: {state: 'accepted'}});
});

it('uses its own exit code for each kind of error, and says what to do', {timeout: 60000}, async () => {
  const r = await room(), item = await store.work.create(r.id, r.spec('Venue'));
  expect(await run(['plan', 'start'])).toMatchObject({code: 2, text: '', error: {message: 'Missing --plan'}});
  expect(await run(['work', 'start', '--room', r.id, '--maker', 'nobody', '--reviewer', 'reviewer', '--brief', await file('Brief')])).toMatchObject({code: 2, error: {message: expect.stringContaining('It has: @maker, @reviewer, @planner')}});
  expect(await run(['watch', '--plan', randomUUID()])).toMatchObject({code: 6, error: {error: 'work_plan_not_found'}});
  expect(await run(['work', 'accept', '--item', item.id])).toMatchObject({code: 7, error: {error: 'work_decision_not_allowed', link: expect.stringContaining(item.id)}});
  await writeFile(join(home, 'key'), 'f'.repeat(64));
  expect(await run(['inbox'])).toMatchObject({code: 4});
  expect(await run(['inbox', '--assistant'])).toMatchObject({code: 4, error: {error: 'not_signed_in'}});
});

it('lists the files of a room and saves one, without replacing a file or reaching another room', {timeout: 60000}, async () => {
  const r = await room(), other = await room(), auth = {authorization: `Bearer ${key}`};
  const upload = async (at: string, name: string, text: string) => {
    const sent = await workspaces.app.request(`/v1/rooms/${at}/attachments`, {method: 'POST', headers: {...auth, 'x-synauta-filename': encodeURIComponent(name), 'x-synauta-file-size': String(Buffer.byteLength(text))}, body: text}), file = await sent.json() as Json;
    expect(sent.status, JSON.stringify(file)).toBe(200); return String(file.id);
  };
  const post = async (at: string, ...attachmentIds: string[]) => { const sent = await workspaces.app.request(`/v1/rooms/${at}/messages`, {method: 'POST', headers: {...auth, 'content-type': 'application/json', 'idempotency-key': randomUUID()}, body: JSON.stringify({body: 'Files.', attachmentIds})}); expect(sent.status, await sent.text()).toBe(200); };
  expect(await ok('file', 'list', '--room', r.title)).toMatchObject({summary: 'No files.', files: [], next: []});
  for (let i = 1; i <= 7; i++) {
    const ids: string[] = [];
    for (const k of ['a', 'b', 'c', 'd']) ids.push(await upload(r.id, `${k}${i}.md`, `Grüße ${k}${i}`));
    await post(r.id, ...ids);
  }
  const secret = await upload(other.id, 'other.md', 'Elsewhere'); await post(other.id, secret);
  // Twenty at a time and none left out, with an assistant that may use only this room.
  await assistant([r.id]);
  const first = await run(['file', 'list', '--room', r.id, '--assistant']); answered(first);
  expect(first.json.files).toHaveLength(20); expect(first.json.files[0]).toMatchObject({name: expect.stringMatching(/7\.md$/), size: 10, from: expect.any(String)});
  expect(first.json.next).toHaveLength(1); expect(first.json.next[0]).toContain('--assistant');
  const rest = await run(['file', 'list', '--room', r.id, '--before', String(first.json.files[19].message), '--assistant']);
  expect(rest.json).toMatchObject({next: []}); expect(new Set([...first.json.files, ...rest.json.files].map((f: Json) => f.name)).size).toBe(28);
  const out = join(home, 'saved.md'), id = first.json.files[0].id as string;
  const chat = await chatClient(workspaces,owner,{rooms:[r.id]});
  expect((await chat.call('files',{action:'list',room:r.id})).files).toEqual(first.json.files);
  const resource = (await chat.raw('files',{action:'get',id})).content[1];
  if (resource?.type !== 'resource' || !('blob' in resource.resource)) throw new Error('Missing file');
  expect(Buffer.from(resource.resource.blob,'base64').toString()).toBe('Grüße '+String(first.json.files[0].name).slice(0,2));
  const missing = (id:string) => chat.call('files',{action:'get',id},true);
  expect(await missing(secret)).toEqual(await missing(randomUUID()));
  const large = await upload(r.id,'large.txt','a'.repeat(256*1024+1)); await post(r.id,large);
  expect(await missing(large)).toMatchObject({error:'file_too_large'});
  await chat.client.close();
  const saved = await run(['file', 'get', '--id', id, '--out', out, '--assistant']); answered(saved);
  expect(saved.json).toMatchObject({id, saved: out, size: 10}); expect(await readFile(out, 'utf8')).toBe(`Grüße ${String(first.json.files[0].name).slice(0, 2)}`);
  expect(await run(['file', 'get', '--id', first.json.files[1].id, '--out', out, '--assistant'])).toMatchObject({code: 7, error: {error: 'file_exists'}});
  expect(await readFile(out, 'utf8')).toContain(String(first.json.files[0].name).slice(0, 2));
  expect(await run(['file', 'get', '--id', secret, '--out', join(home, 'no.md'), '--assistant'])).toMatchObject({code: 6});
  expect(await run(['file', 'list', '--room', other.id, '--assistant'])).toMatchObject({code: 6});
  expect(await run(['file', 'get', '--id', id, '--assistant'])).toMatchObject({code: 2});
  await expect(readFile(join(home, 'no.md'))).rejects.toThrow();
});

it('shows the numbered answers of a question and sends the one chosen for that question only', {timeout: 90000}, async () => {
  const r = await room(), work = await store.work.create(r.id, r.spec('Venue'));
  for (const a of Object.values(r.agents)) await pool.query("UPDATE runners SET features=features || '[\"ready-answers\"]'::jsonb WHERE id=$1", [a.runner]);
  const answers = [{label: 'Book the park', text: 'Book the park for Saturday. Do not pay yet.', recommended: true}, {label: 'Book the hall', text: 'Book the hall instead.'}];
  const asks = (ask: string): TurnResultInput => ({type: 'question', question: 'Both are free.', ask, answers, briefing} as never);
  await r.turn('maker', asks('Which place shall I book?'));
  const wait = (await ok('inbox')).waiting[0];
  expect(wait).toMatchObject({needs: 'question', question: 'Which place shall I book?', exits: [{do: 'Book the park', number: 1, sends: answers[0]!.text, recommended: true}, {do: 'Book the hall', number: 2, sends: answers[1]!.text}, {do: 'Write something else'}, {do: 'Stop work item'}]});
  // An assistant sees the same answers in the same order.
  await assistant([r.id]);
  const seen = (await run(['inbox', '--assistant'], 'assistant')).json.waiting[0];
  expect(seen.exits.slice(0, 2).map((e: Json) => [e.number, e.do, e.sends])).toEqual(wait.exits.slice(0, 2).map((e: Json) => [e.number, e.do, e.sends]));
  const [, waitId] = /--wait (\S+)/.exec(wait.exits[0].command)!, at = ['work', 'answer', '--item', work.id];
  for (const bad of [['--choose', '1'], ['--wait', waitId!, '--choose', '4'], ['--wait', waitId!, '--choose', 'one'], ['--wait', waitId!, '--choose', '1', '--text', 'Also pay.']]) expect((await run([...at, ...bad])).code, bad.join(' ')).toBe(2);
  expect(await run([...at, '--wait', waitId!, '--choose', '3'])).toMatchObject({code: 7, error: {error: 'ready_answer_not_found'}});
  expect((await run(['work', 'accept', '--item', work.id, '--wait', waitId!, '--choose', '1'])).code).toBe(2);
  const sent = await run(/ (.*)$/.exec(seen.exits[1].command)![1]!.split(' '), 'assistant');
  expect(sent.code, JSON.stringify(sent.error)).toBe(0);
  const next = await r.claim('maker'); expect(next.task?.work?.carry).toContain('Book the hall instead.');
  // The next question is another wait. The number seen before does not answer it.
  await r.finish('maker', next, asks('May I pay the deposit?'));
  expect((await run([...at, '--wait', waitId!, '--choose', '1'])).code).toBe(7);
  expect((await ok('inbox')).waiting[0]).toMatchObject({question: 'May I pay the deposit?'});
});

it('never hides the end of an answer it offers to send, however many long ones wait', {timeout: 90000}, async () => {
  const r = await room(), text = (n: number, i: number) => `Item ${n}, answer ${i}. `.padEnd(1286, 'Go on. ') + 'Do not publish.', all: string[] = [];
  for (const a of Object.values(r.agents)) await pool.query("UPDATE runners SET features=features || '[\"ready-answers\"]'::jsonb WHERE id=$1", [a.runner]);
  for (let n = 1; n <= 6; n++) {
    await store.work.create(r.id, r.spec(`Item ${n}`));
    const answers = [1, 2, 3].map(i => ({label: `Answer ${i}`, text: text(n, i)})); all.push(...answers.map(a => a.text));
    await r.turn('maker', {type: 'question', question: 'Which one?', ask: 'Which one shall I take?', answers, briefing} as never);
  }
  const first = await ok('inbox'), found: Json[] = [...first.waiting];
  expect(first).toMatchObject({total: 6, page: 1}); expect(first.pages).toBeGreaterThan(1);
  for (let page = 2; page <= first.pages; page++) found.push(...(await ok('inbox', '--page', String(page))).waiting);
  expect(found).toHaveLength(6);
  const offers = found.flatMap(w => (w.exits as Json[]).filter(e => e.number));
  expect(offers.map(e => e.sends).sort()).toEqual([...all].sort());
  const watched = await ok('watch', '--room', r.id, '--minutes', '1');
  expect(watched.waiting.length + watched.more).toBe(6);
  for (const e of (watched.waiting as Json[]).flatMap(w => w.exits as Json[]).filter(e => e.number)) expect(all).toContain(e.sends);
  await offered(offers[0]!.command);
  expect((await r.claim('maker')).task?.work?.carry).toContain(offers[0]!.sends);
});

it('offers work acceptance only after submission and never for a missed permission', {timeout: 60000}, async () => {
  const r = await room(), item = await store.work.create(r.id, r.spec('Map'));
  const blocked: TurnResultInput = {type: 'blocked', reason: 'Missing map.', needed: 'Send a map.', briefing};
  const check = async (kind: string) => {
    for (const response of [await ok('inbox'), await ok('work', 'show', '--item', item.id)]) {
      expect(response.waiting[0].needs).toBe(kind);
      expect(JSON.stringify(response)).not.toContain('work accept');
    }
    expect(await run(['work', 'accept', '--item', item.id])).toMatchObject({code: 7, error: {error: 'work_decision_not_allowed'}});
  };
  await r.turn('maker', blocked);
  await check('blocked');
  await ok('work', 'answer', '--item', item.id, '--text', 'Use the draft.');
  const w = await r.claim('maker');
  await new StepApprovals(runners).request(r.agents.maker!.runner, w.lease.runId, {fencingToken: w.lease.fencingToken,
    requestKey: randomUUID(), title: 'Save draft', detail: 'Save draft', options: [{optionId: 'yes', name: 'Allow', kind: 'allow_once'}]});
  await r.finish('maker', w, blocked);
  await check('permission');
  await ok('work', 'ask-again', '--item', item.id);
  await r.turn('maker', ready);
  await r.turn('reviewer', blocked);
  const after = (await ok('inbox')).waiting[0];
  expect(after.needs).toBe('blocked');
  expect(await offered(exitOf(after, 'Accept').command)).toMatchObject({state: 'accepted'});
});

it('records the SDK path from room creation through a proposal, current answers and accepted result', {timeout:60000}, async()=>{
  const models = await Promise.all(['maker','reviewer','planner'].map(name=>store.createModel({name,providerRef:'mock',model:name})));
  for (const model of models) await runners.register(model.executionTarget.slice(7),{protocol:'v1',software:testSoftware,
    features:[...FEATURES,'ready-answers'] as never,instances:[{id:model.id,capabilities:chatCapabilities}],repositoryBindings:[]});
  const turn = async (position:number,result:object,carry?:string)=>{
    const runner = models[position]!.executionTarget.slice(7), w = (await runners.claim(runner,randomUUID())).work!;
    if (carry) expect(w.task?.work?.carry).toContain(carry);
    const lease = {runId:w.lease.runId,fencingToken:w.lease.fencingToken};
    await runners.event(runner,EventPost.parse({...lease,sequence:1,event:{type:'turn_result',result}}));
    await runners.complete(runner,CompletePost.parse({...lease,status:'succeeded',text:'Synthetic reply'}));
  };
  const {call,calls,client} = await chatClient(workspaces,owner,{rooms:[],startPlans:true,acceptWork:true,
    createRooms:{agentIds:models.map(m=>m.id),projects:[]}});
  const made = await call('rooms',{action:'create',title:'Park',agents:'maker,reviewer,planner',mode:'collaborative',template:'general'});
  const id = String(made.id);
  await assistant([id],{startPlans:true,acceptWork:true});
  const cli = (...args:string[])=>run([...args,'--assistant'],'assistant');
  const plan = (await call('propose_plan',{room:id,goal:'Plan a picnic',planner:'planner',asks:'every-step'})).id;
  expect(await call('watch',{plan})).toHaveProperty('poll');
  await turn(2,proposal(proposed('park','Book the park')));
  await call('plans',{action:'edit',plan,item:'1',title:'Choose a park'});
  expect(await call('plans',{action:'start',plan})).toMatchObject({state:'running'});
  const item = (await store.work.plans.get(String(plan))).items[0]!.workItemId!;
  const answers = [{label:'Use the park',text:'Choose the park. Do not pay.',recommended:true},{label:'Use the hall',text:'Reserve the hall.'}];
  let previous = '';
  for (const type of ['question','blocked']) {
    await turn(0,{type,briefing,ask:'Which place?',answers,...type==='question'?{question:'Which place?'}:{reason:'No venue.',needed:'Choose one.'}},previous ? answers[1]!.text : undefined);
    const shown = (await cli('inbox')).json.waiting[0];
    const wait = String(shown.id);
    expect(await call('inbox')).toMatchObject({waiting:[{id:wait,needs:type,exits:shown.exits}]});
    expect(JSON.stringify(shown.exits)).not.toContain('work accept');
    const refused = await cli('work','accept','--item',item);
    expect(refused.error.error).toBe('work_decision_not_allowed');
    expect(await call('work',{action:'accept',item},true)).toMatchObject({error:refused.error.error});
    for (const [key,choose] of [[wait,3],[previous || 'stale',1]] as const) {
      const failed = await cli('work','answer','--item',item,'--wait',key,'--choose',String(choose));
      expect(failed.code).toBe(7);
      expect(await call('work',{action:'answer',item,wait:key,choose},true)).toMatchObject({error:failed.error.error});
    }
    await call('plans',{action:'answer',plan,wait,choose:2});
    previous = wait;
  }
  await turn(0,ready,answers[1]!.text); await turn(1,approve);
  expect(await call('work',{action:'accept',item})).toMatchObject({state:'accepted'});
  expect(await call('plans',{action:'show',plan})).toMatchObject({outcome:'completed'});
  expect(calls.slice(0,5)).toEqual(['rooms create','propose_plan','watch','plans edit','plans start']);
  expect(calls.filter(s=>s==='plans answer')).toHaveLength(2);
  expect(calls.slice(-2)).toEqual(['work accept','plans show']);
  await client.close();
});

it.each([0,1,2,3,4,5,6,7])('matches the CLI with Start, Accept and Create mask %i', {timeout:90000}, async mask=>{
  const startPlans = Boolean(mask&1), acceptWork = Boolean(mask&2), create = Boolean(mask&4);
  const access = {startPlans,acceptWork,...create ? {createRooms:{agentIds:[],projects:[]}} : {}};
  const a = await room(), b = await room(), hidden = await room(), ids = [a.id,b.id];
  await assistant(ids,access);
  const {client,call,raw} = await chatClient(workspaces,owner,{rooms:ids,...access});
  const cli = (...args:string[])=>run([...args,'--assistant'],'assistant');
  const compare = async (args:string[],name:string,params:Json,permission?:string) => {
    const left = await cli(...args), right = await call(name,params,Boolean(permission));
    expect(left.code,JSON.stringify(left.error)).toBe(permission ? 5 : 0);
    if (permission) {
      expect(left.error.permission).toBe(permission);
      expect(right).toMatchObject({error:left.error.error,permission,message:left.error.message,
        link:left.error.link.replace(new URL(left.error.link).origin,workspaces.auth.origin)});
    }
    return right;
  };
  // State-dependent actions can reach the same business refusal on both surfaces.
  const refused = async (args:string[],name:string,params:Json) => {
    const left = await cli(...args), right = await call(name,params,true);
    expect(left.code).not.toBe(0);
    expect(right.error).toBe(left.error.error);
    expect(right.permission).toBe(left.error.permission);
  };
  const creation = create ? undefined : 'create_rooms';
  await compare(['room','list'],'rooms',{action:'list'});
  await compare(['rooms','say','--room',a.id,'--text','Hello','--no-wait'],'messages',{action:'send',room:a.id,text:'Hello'});
  await compare(['rooms','history','--room',a.id],'messages',{action:'list',room:a.id});
  await refused(['contitext','save','--room',a.id,'--message','1','--kind','decision'],'save_to_project',{room:a.id,message:1,kind:'decision'});
  const absent = randomUUID();
  await refused(['file','get','--id',absent,'--out',join(home,'absent.md')],'files',{action:'get',id:absent});
  await compare(['contitext','project','list'],'room_choices',{action:'projects'},creation);
  await compare(['room','options'],'room_choices',{action:'options'},creation);
  await compare(['template','list'],'room_choices',{action:'templates'},creation);
  await compare(['room','create','--title','CLI','--template','general'],'rooms',{action:'create',title:'Chat',template:'general'},creation);
  await compare(['room','show','--room',a.id],'rooms',{action:'show',room:a.id});
  await compare(['inbox'],'inbox',{});
  await compare(['work','list'],'work',{action:'list'});
  await compare(['file','list','--room',a.id],'files',{action:'list',room:a.id});
  const missing = (room:string)=>call('rooms',{action:'show',room},true);
  expect(await missing(hidden.id)).toEqual(await missing(randomUUID()));
  expect(await missing(hidden.title)).toEqual(await missing('Absent room'));
  expect(JSON.stringify(await call('rooms',{action:'list'}))).not.toContain(hidden.id);
  for (const [name,args] of [
    ['work',{action:'signed-in'}],['work',{action:'refuse-step'}],['work',{action:'extend'}],
    ['work',{action:'accept','waive-checks':true}],['plans',{action:'edit',plan:randomUUID(),limits:{}}],
    ['rooms',{action:'create',title:'Unsafe',template:'general',standingGrants:[]}],
    ['inbox',{action:'decide'}],['request_approval',{}],['consume_approval',{}]
  ] as const) await expect(raw(name,args)).rejects.toMatchObject({code:-32602});
  const plan = await store.work.plans.create(a.id,{title:'Venue',autonomy:'every_step',items:[a.spec('Map')]});
  await compare(['plan','edit','--plan',plan.id,'--item','1','--title','Map'],'plans',{action:'edit',plan:plan.id,item:'1',title:'Map'});
  const other = await store.work.plans.create(b.id,{title:'Venue',autonomy:'every_step',items:[b.spec('Map')]});
  await compare(['work','show','--plan',plan.id],'plans',{action:'show',plan:plan.id});
  await compare(['watch','--plan',plan.id],'watch',{plan:plan.id});
  await compare(['plan','item','--plan',plan.id,'--item','1'],'plans',{action:'item',plan:plan.id,item:'1'});
  await compare(['plan','add','--plan',plan.id,'--title','Extra','--brief',await file('Test'),'--reviewer','reviewer'],
    'plans',{action:'add',plan:other.id,title:'Extra',brief:'Test',reviewer:'reviewer'});
  await compare(['plan','remove','--plan',plan.id,'--item','2'],'plans',{action:'remove',plan:other.id,item:'2'});
  await refused(['plan','accept','--plan',plan.id],'plans',{action:'accept',plan:plan.id});
  await refused(['plan','rerun','--plan',plan.id,'--item','1'],'plans',{action:'rerun',plan:plan.id,item:'1'});
  if (!startPlans) {
    await compare(['plan','start','--plan',plan.id],'plans',{action:'start',plan:plan.id},'start_plans');
    for (const p of [plan,other]) await store.work.plans.start(p.id,[p.items[0]!.id]);
  } else {
    await compare(['plan','start','--plan',plan.id],'plans',{action:'start',plan:other.id});
  }
  await compare(['plan','pause','--plan',plan.id],'plans',{action:'pause',plan:other.id});
  if (startPlans) await compare(['plan','resume','--plan',plan.id],'plans',{action:'resume',plan:other.id});
  else {
    await compare(['plan','resume','--plan',plan.id],'plans',{action:'resume',plan:plan.id},'start_plans');
    for (const p of [plan,other]) await store.work.plans.control(p.id,'resume');
  }
  const [one,two] = await Promise.all([plan,other].map(async p=>(await store.work.plans.get(p.id)).items[0]!.workItemId!));
  for (const r of [a,b]) await r.turn('maker',question);
  await compare(['work','show','--item',one!],'work',{action:'show',item:one});
  await compare(['work','note','--item',one!,'--text','Draft'],'work',{action:'note',item:two,text:'Draft'});
  await refused(['work','ask-again','--item',one!],'work',{action:'ask-again',item:one});
  await refused(['work','guide','--item',one!,'--text','Draft'],'work',{action:'guide',item:one,text:'Draft'});
  await compare(['work','answer','--item',one!,'--text','Saturday'],'work',{action:'answer',item:two,text:'Saturday'});
  for (const r of [a,b]) await r.turn('maker',question);
  await compare(['plan','answer','--plan',plan.id,'--text','Saturday'],'plans',{action:'answer',plan:other.id,text:'Saturday'});
  for (const r of [a,b]) await r.turn('maker',ready);
  for (const r of [a,b]) await r.turn('reviewer',approve);
  await compare(['work','accept','--item',one!],'work',{action:'accept',item:acceptWork ? two : one},acceptWork ? undefined : 'accept_work');
  if (!acceptWork) await compare(['work','send-back','--item',one!,'--text','Revise'],'work',{action:'send-back',item:two,text:'Revise'});
  else await refused(['work','send-back','--item',one!,'--text','Revise'],'work',{action:'send-back',item:one,text:'Revise'});
  const start = ['work','start','--room',a.id,'--maker','maker','--reviewer','reviewer','--brief',await file('Draft')];
  await compare(start,'work',{action:'start',room:a.id,maker:'maker',reviewer:'reviewer',brief:'Draft'},startPlans ? undefined : 'start_plans');
  const goal = 'Write a note';
  const proposed = await compare(['work','plan','--room',a.id,'--goal',await file(goal),'--planner','planner'],
    'propose_plan',{room:b.id,goal,planner:'planner'});
  const draft = String(proposed.id);
  await refused(['work','plan','--plan',draft,'--text','Revise'],'plans',{action:'revise',plan:draft,text:'Revise'});
  const removable = await store.work.plans.create(a.id,{title:'Extra',items:[]});
  const second = await store.work.plans.create(b.id,{title:'Extra',items:[]});
  await compare(['plan','stop','--plan',removable.id],'plans',{action:'stop',plan:second.id});
  const aWork = await store.work.create(a.id,a.spec('Extra')), bWork = await store.work.create(b.id,b.spec('Extra'));
  await compare(['work','stop','--item',aWork.id],'work',{action:'stop',item:bWork.id});
  await client.close();
});

it('uses legacy recommendations, free text and an owner-only missed step with the SDK',async()=>{
  const r = await room(), {id:item} = await store.work.create(r.id,r.spec('Map'));
  await assistant([r.id]);
  const {client,call} = await chatClient(workspaces,owner,{rooms:[r.id]});
  const wait = async()=>{
    const shown = (await run(['inbox','--assistant'],'assistant')).json.waiting[0];
    const exits = JSON.parse(JSON.stringify(shown.exits).replaceAll(new URL(shown.link).origin,workspaces.auth.origin));
    expect(await call('inbox')).toMatchObject({waiting:[{id:shown.id,needs:shown.needs,exits}]});
    return shown.id;
  };
  await r.turn('maker',{...question,question:'I recommend the park.',briefing:{...briefing,decision:'I recommend the park.'}});
  await call('work',{action:'answer',item,wait:await wait(),choose:1});
  const again = await r.claim('maker');
  expect(again.task?.work?.carry).toContain('I recommend the park.');
  await r.finish('maker',again,question);
  const current = await wait();
  expect(await call('work',{action:'answer',item,wait:current,choose:1},true)).toMatchObject({error:'ready_answer_not_found'});
  await call('work',{action:'answer',item,wait:current,text:'Saturday'});
  const w = await r.claim('maker');
  await new StepApprovals(runners).request(r.agents.maker!.runner,w.lease.runId,{fencingToken:w.lease.fencingToken,
    requestKey:randomUUID(),title:'Private step',detail:'Private detail',options:[{optionId:'yes',name:'Allow',kind:'allow_once'}]});
  expect(JSON.stringify(await call('inbox'))).not.toMatch(/Private step|Private detail|allow_once/);
  await r.finish('maker',w,{type:'blocked',reason:'Missing map.',needed:'Send a map.',briefing});
  const missed = await wait();
  for (const choice of [{text:'Allow'},{choose:1}]) await call('work',{action:'answer',item,wait:missed,...choice},true);
  expect(await wait()).toBe(missed);
  await client.close();
});
