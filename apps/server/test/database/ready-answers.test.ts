// SPDX-License-Identifier: AGPL-3.0-only
// Ready answers on the server: what a question or blocker must bring, what an older connector's question offers, and
// how every client answers the wait it saw by number, through the built app and with real tokens.
import { testSoftware } from './software.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, WorkItemCreate, answerByNumber, readyQuestion, type RemoteWork, type TurnResultInput, type WorkItem } from '@synauta/contracts';
import { LocalAttachmentStorage } from '../../src/attachment-storage.js';
import { applyMigrations } from '../../src/database.js';
import { RunnerStore } from '../../src/runner-store.js';
import { StepApprovals } from '../../src/step-approvals.js';
import { createWorkspaces } from '../../src/workspaces.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 10}), ORIGIN = 'https://rooms.example.invalid';
let dir: string, owner: string, key: string, workspaces: ReturnType<typeof createWorkspaces>, store: ProtocolRoomStore, runners: RunnerStore, steps: StepApprovals;
beforeAll(async () => { await applyMigrations(pool); dir = await mkdtemp(join(tmpdir(), 'synauta-ready-answers-')); });
afterAll(async () => { await pool.end(); await rm(dir, {recursive: true, force: true}); });
beforeEach(async () => {
  owner = (await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Ready answers',$1) RETURNING id", [randomUUID()])).rows[0]!.id; key = randomBytes(32).toString('hex');
  workspaces = createWorkspaces({pool, bootstrapOwner: owner, storage: new LocalAttachmentStorage(dir), ownerToken: key, publicOrigin: ORIGIN, ready: async () => {}, loginConfig: {ownerKeyLogin: false}});
  store = new ProtocolRoomStore(pool, owner); runners = new RunnerStore(store); steps = new StepApprovals(runners);
});

type Call = {status: number; json: any}; // eslint-disable-line @typescript-eslint/no-explicit-any
async function request(path: string, token: string, body?: object): Promise<Call> {
  const r = await workspaces.app.request(path, {method: body ? 'POST' : 'GET', headers: {authorization: `Bearer ${token}`, ...body ? {'content-type': 'application/json', 'idempotency-key': randomUUID()} : {}}, ...body ? {body: JSON.stringify(body)} : {}});
  return {status: r.status, json: await r.json().catch(() => null)};
}
const see = async (id: string, token = key) => (await request(`/v1/work/${id}`, token)).json.item as WorkItem;
const decide = (id: string, body: object, token = key) => request(`/v1/work/${id}/decision`, token, body);
async function assistant(rooms: string[]) {
  const session = workspaces.auth.issue(owner), secret = randomBytes(32).toString('hex');
  const call = async (path: string, body: object, headers: object) => (await workspaces.app.request(path, {method: 'POST', headers: {'content-type': 'application/json', ...headers}, body: JSON.stringify(body)})).json() as Promise<Record<string, string>>;
  const made = await call('/v1/login-requests', {name: 'Helper', scope: 'assistant', secretHash: createHash('sha256').update(secret).digest('hex')}, {});
  await call(`/v1/login-requests/${made.id}/approve`, {code: made.code, rooms}, {cookie: session.cookie, origin: ORIGIN, 'x-synauta-csrf': session.session.csrf});
  return (await call('/v1/login-requests/poll', {id: made.id}, {authorization: `Bearer ${secret}`})).token!;
}

const FEATURES = ['task-handoff', 'execution-timing', 'dispatch', 'owner-briefing', 'step-approvals', 'tool-sign-in', 'ready-answers'];
async function setup(over: {language?: string; without?: string} = {}) {
  const room = await store.createRoom({title: 'Answers', mode: 'collaborative', limits: {}, ...over.language ? {briefingLanguage: over.language} : {}} as never), at: string[] = [], ids: string[] = [];
  for (const [position, handle] of ['maker', 'reviewer'].entries()) {
    const m = await store.createModel({name: `${handle} ${randomUUID().slice(0, 6)}`, providerRef: 'mock', model: handle});
    ids.push((await store.addParticipant(room.id, {modelId: m.id, handle, displayName: handle, position})).id); at.push(m.executionTarget.slice(7));
    await runners.register(at.at(-1)!, {protocol: 'v1', software: testSoftware, features: FEATURES.filter(f => f !== over.without) as never, instances: [{id: m.id, capabilities: chatCapabilities}], repositoryBindings: []});
  }
  const machine = at[0]!, item = (title = 'Publish the notes') => store.work.create(room.id, WorkItemCreate.parse({title, brief: 'Publish the notes.', makerId: ids[0], reviewerIds: [ids[1]]}));
  const claim = async () => (await runners.claim(machine, randomUUID())).work!;
  const send = (w: RemoteWork, result: object) => runners.event(machine, EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result}}));
  const end = async (w: RemoteWork, result: object) => { await send(w, result); await runners.complete(machine, CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic turn reply'})); };
  const ask = (w: RemoteWork, title: string) => steps.request(machine, w.lease.runId, {fencingToken: w.lease.fencingToken, requestKey: randomUUID(), title, detail: '{"branch":"work/example"}', options: [{optionId: 'yes', name: 'Allow once', kind: 'allow_once'}, {optionId: 'no', name: 'Deny', kind: 'reject_once'}]});
  const lapse = async (w: RemoteWork, title: string) => { const {id} = await ask(w, title); await steps.lapse(machine, w.lease.runId, id, w.lease.fencingToken); return id; };
  return {room, machine, item, claim, send, end, ask, lapse};
}
const briefing = {done: 'The branch is ready.', problems: 'None.', decision: 'Whether to push.', next: 'The work goes on.'};
const push = {label: 'Push it', text: 'Push work/example and open one pull request. Do not merge.', recommended: true}, keep = {label: 'Keep it local', text: 'Do not push. Hand in the commit.'};
const asking = (type: 'question' | 'blocked', over: object = {}) => ({type, ...type === 'question' ? {question: 'The branch is ready.'} : {reason: 'The branch is ready.', needed: 'A decision.'}, briefing, ask: 'May I push the branch?', answers: [push, keep], ...over}) as TurnResultInput;

it.each(['question', 'blocked'] as const)('keeps a %s out until its answers are usable, then shows them once on the card', async type => {
  const s = await setup(), {id} = await s.item(), w = await s.claim();
  for (const over of [{answers: undefined}, {ask: undefined}, {answers: [push, {...keep, recommended: true}]}, {answers: [{label: 'Open it', text: 'Open https://login.example.com/start?state=synthetic now.'}]}])
    await expect(s.send(w, asking(type, over))).rejects.toMatchObject({code: 'answers_invalid', status: 409, details: {problem: expect.stringMatching(/ask|answers/)}});
  expect((await see(id)).state).not.toBe('waiting_for_you');
  await s.end(w, asking(type));
  const item = await see(id);
  expect(item).toMatchObject({state: 'waiting_for_you', pending: {kind: type}, decision: {question: 'May I push the branch?', recommendation: null, answers: [{number: 1, ...push}, {number: 2, ...keep, recommended: false}]}});
  expect(item.decision!.options.map(o => o.label)).toEqual(['Write something else', ...item.decision!.options.slice(1).map(o => o.label)]);
  expect(item.pending).not.toHaveProperty('answers'); expect(item.pending).not.toHaveProperty('ask');
  expect((await decide(id, answerByNumber(readyQuestion(item), 2)!)).status).toBe(200);
  expect((await s.claim()).task!.work!.carry).toContain(keep.text);
});

it('sends the edited or own text of the owner as an ordinary answer', async () => {
  const s = await setup(), {id} = await s.item(); await s.end(await s.claim(), asking('question'));
  const {decision} = await see(id);
  expect((await decide(id, {decision: 'answer', decisionId: decision!.decisionId, note: push.text + ' Ask me before you merge.'})).status).toBe(200);
  expect((await s.claim()).task!.work!.carry).toContain('Do not merge. Ask me before you merge.');
});

it('offers an older connector one answer when it recommends something, and free text when it does not', async () => {
  for (const [language, said, label] of [['en', 'I recommend the park.', 'Continue as you recommend'], ['zh-CN', '建议使用公园。', '按你的建议继续']] as const) for (const type of ['question', 'blocked'] as const) {
    const s = await setup({without: 'ready-answers', language}), {id} = await s.item();
    await s.end(await s.claim(), {...asking(type), ask: undefined, answers: undefined, ...type === 'question' ? {question: said} : {needed: said}, briefing: {...briefing, decision: said}});
    const item = await see(id);
    expect(item.decision!.answers).toEqual([{number: 1, label, text: expect.stringContaining(said), recommended: false}]);
    expect((await decide(id, answerByNumber(readyQuestion(item), 1)!)).status).toBe(200);
    expect((await s.claim()).task!.work!.carry).toContain(said);
  }
  const s = await setup({without: 'ready-answers'}), {id} = await s.item();
  await s.end(await s.claim(), {...asking('question'), ask: undefined, answers: undefined, question: 'Which day?', options: ['Saturday', 'Sunday']});
  const item = await see(id);
  expect(readyQuestion(item)).toBeNull();
  expect(item).toMatchObject({pending: {options: ['Saturday', 'Sunday']}, decision: {question: 'Which day?'}});
  expect((await decide(id, {decision: 'answer', decisionId: item.decision!.decisionId, answer: 1})).json).toMatchObject({error: 'ready_answer_not_found'});
  expect((await decide(id, {decision: 'answer', decisionId: item.decision!.decisionId, note: 'Saturday'})).status).toBe(200);
});

it('lets a client built only on the shared contract read and answer the current wait, and refuses everything else', async () => {
  const s = await setup(), other = await setup(), token = await assistant([s.room.id]), {id} = await s.item(), hidden = await other.item();
  await s.end(await s.claim(), asking('question')); await other.end(await other.claim(), asking('question'));
  // This is the path of the B4 MCP server: an assistant token, the public item, and the two shared helpers.
  const asked = readyQuestion(await see(id, token))!;
  expect(asked).toEqual(readyQuestion(await see(id)));
  expect(asked.answers.map(a => a.number)).toEqual([1, 2]);
  const second = answerByNumber(asked, 2)!;
  expect((await decide(id, {...second, answer: 3}, token)).json).toMatchObject({error: 'ready_answer_not_found'});
  for (const wrong of [{...second, answer: 0}, {...second, answer: 4}, {...second, answer: '1'}, {decision: 'answer', answer: 1}, {...second, note: 'And merge.'}, {...second, decision: 'accept'}]) expect((await decide(id, wrong, token)).status).toBe(400);
  expect((await decide(id, second, 'synthetic-wrong-token')).status).toBe(401);
  expect((await decide(hidden.id, answerByNumber(readyQuestion(await see(hidden.id)), 1)!, token)).status).toBeGreaterThanOrEqual(403);
  expect((await see(id)).decision!.decisionId).toBe(asked.decisionId);
  // Two clients answer together: one wins and the other hears that the wait is over.
  const both = await Promise.all([decide(id, second, token), decide(id, answerByNumber(asked, 1)!)]);
  expect(both.map(r => r.status).sort()).toEqual([200, 409]);
  expect(both.find(r => r.status === 409)!.json).toMatchObject({error: 'decision_closed_or_changed'});
  // The next question of the same item is another wait: the old number does not reach it.
  await s.end(await s.claim(), asking('question', {ask: 'May I merge it?'}));
  expect((await decide(id, second, token)).json).toMatchObject({error: 'decision_closed_or_changed'});
  expect((await see(id)).decision!.question).toBe('May I merge it?');
});

it('never allows a step through an answer, whoever sends it and however', async () => {
  const s = await setup(), token = await assistant([s.room.id]), {id} = await s.item(), w = await s.claim();
  // While the step waits, only its own card can allow it.
  const open = await s.ask(w, 'git push origin work/example');
  for (const who of [token, key]) for (const body of [{decision: 'answer', note: 'Yes, allow it.'}, {decision: 'answer', decisionId: randomUUID(), answer: 1}]) expect((await decide(id, body, who)).status).toBeGreaterThanOrEqual(400);
  expect((await request(`/v1/step-approvals/${open.id}/decision`, token, {optionId: 'yes'})).status).toBeGreaterThanOrEqual(403);
  expect((await steps.pending(s.room.id)).map(p => p.id)).toEqual([open.id]);
  await steps.lapse(s.machine, w.lease.runId, open.id, w.lease.fencingToken);
  // A blocker about that step becomes its permission wait: its own choices, no numbered answers.
  await s.end(w, asking('blocked'));
  const wait = (await see(id)).decision!;
  expect(wait.options.map(o => o.action)).toEqual(['ask_again', 'refuse_step', 'stop']);
  expect(wait.answers).toBeUndefined();
  for (const who of [token, key]) expect((await decide(id, {decision: 'answer', decisionId: wait.decisionId, answer: 1}, who)).status).toBeGreaterThanOrEqual(400);
  expect((await decide(id, {decision: 'refuse_step', decisionId: wait.decisionId}, token)).status).toBeGreaterThanOrEqual(403);
  expect((await decide(id, {decision: 'ask_again', decisionId: wait.decisionId})).status).toBe(200);
  // The next turn has to ask again: nothing was allowed.
  const again = await s.claim();
  expect(again.task!.work!.carry).toContain('This was not a refusal');
  expect(await s.ask(again, 'git push origin work/example')).toMatchObject({status: 'pending'});
});

it('asks the question first with its unanswered steps below, and answering it neither allows nor refuses them', async () => {
  const s = await setup(), {id} = await s.item(), w = await s.claim();
  await s.lapse(w, 'git push origin work/example'); await s.lapse(w, 'npm publish --dry-run');
  await s.end(w, asking('question'));
  const item = await see(id);
  expect(item.decision).toMatchObject({question: 'May I push the branch?', answers: [{number: 1}, {number: 2}]});
  expect(item.missedSteps.map(m => m.title)).toEqual(['git push origin work/example', 'npm publish --dry-run']);
  expect((await decide(id, answerByNumber(readyQuestion(item), 1)!)).status).toBe(200);
  const {carry} = (await s.claim()).task!.work!;
  expect(carry).toContain(push.text); expect(carry).toContain('This was not a refusal'); expect(carry).not.toContain('The owner refused');
});

it('needs no typing for a question, a missed step and something to do first', async () => {
  const s = await setup(), ids: string[] = [];
  for (const [title, step, result] of [['Question', null, asking('question')], ['Missed step', 'git push origin work/example', asking('blocked')],
    ['Prerequisite', null, asking('question', {ask: 'Is the example service turned on?', steps: ['Open https://example.com/settings.', 'Turn on the example service.'], answers: [{label: 'Done', text: 'The service is on. Continue.'}, {label: 'I cannot do this', text: 'I cannot turn it on. Continue without it.'}]})]] as const) {
    ids.push((await s.item(title)).id); const w = await s.claim();
    if (step) await s.lapse(w, step);
    await s.end(w, result);
  }
  const [asked, missed, first] = await Promise.all(ids.map(id => see(id)));
  expect(first!.decision).toMatchObject({steps: ['Open https://example.com/settings.', 'Turn on the example service.'], answers: [{number: 1, label: 'Done'}, {number: 2, label: 'I cannot do this'}]});
  const bodies = [answerByNumber(readyQuestion(asked!), 1)!, {decision: 'refuse_step', decisionId: missed!.decision!.decisionId}, answerByNumber(readyQuestion(first!), 2)!];
  for (const body of bodies) expect(body).not.toHaveProperty('note');
  for (const [i, id] of ids.entries()) expect((await decide(id, bodies[i]!)).status).toBe(200);
  for (const id of ids) expect((await see(id)).state).not.toBe('waiting_for_you');
  expect((await s.claim()).task!.work!.carry).toMatch(/Push work\/example|refused|cannot turn it on/);
});

it('keeps a sign-in on its own card: no numbered answers, and no number, text or assistant completes it', async () => {
  const s = await setup(), token = await assistant([s.room.id]), {id} = await s.item();
  await s.end(await s.claim(), {type: 'sign_in', signIn: {tool: 'gh', flow: 'device', url: 'https://github.com/login/device', code: 'WXYZ-1234', expiresAt: new Date(Date.now() + 900000).toISOString(), instructions: 'Approve the GitHub CLI.'}, briefing});
  const item = await see(id), seen = await see(id, token);
  expect(item.pending!.kind).toBe('sign_in');
  expect(readyQuestion(item)).toBeNull(); expect(readyQuestion(seen)).toBeNull();
  expect(JSON.stringify(seen)).not.toContain('WXYZ-1234');
  for (const who of [token, key]) for (const body of [{decision: 'answer', decisionId: item.decision!.decisionId, answer: 1}, {decision: 'answer', decisionId: item.decision!.decisionId, note: 'I have signed in.'}]) expect((await decide(id, body, who)).status).toBeGreaterThanOrEqual(400);
  expect((await see(id)).pending!.kind).toBe('sign_in');
});

it.each(['question', 'blocked'] as const)('keeps a personal link in the path of an answer from the assistant and the next turn of a %s', async type => {
  const s = await setup(), token = await assistant([s.room.id]), {id} = await s.item(), w = await s.claim(), secret = '3f2b8c1e-5d4a-4c6b-9e7f-0a1b2c3d4e5f';
  await expect(s.send(w, asking(type, {answers: [{label: 'Sign in', text: `Open https://login.example.com/magic/${secret} and sign in.`}]}))).rejects.toMatchObject({code: 'answers_invalid'});
  const review = {label: 'Merge it', text: 'Merge https://github.com/example/auth/pull/156 into next.'};
  await s.end(w, asking(type, {answers: [review]}));
  const seen = await see(id, token);
  expect(readyQuestion(seen)!.answers[0]!.text).toBe(review.text);
  expect(JSON.stringify(seen)).not.toContain(secret);
  expect((await decide(id, answerByNumber(readyQuestion(seen), 1)!, token)).status).toBe(200);
  const next = JSON.stringify(await s.claim());
  expect(next).toContain('auth/pull/156'); expect(next).not.toContain(secret);
});
