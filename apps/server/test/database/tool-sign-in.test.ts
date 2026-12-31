// SPDX-License-Identifier: AGPL-3.0-only
// tool-sign-in: an agent ends its turn with a sign-in request for one of its own tools; the owner completes it on the
// tool's own page and confirms on the item's card; the same work resumes. Synauta keeps no code once the request ends.
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, WorkItemCreate, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { StepApprovals } from '../../src/step-approvals.js';
import { RunnerStore } from '../../src/runner-store.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Sign-in test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

const FEATURES = ['task-handoff', 'execution-timing', 'dispatch', 'tool-sign-in'] as const;
async function setup(features: readonly string[] = FEATURES) {
  const room = await store.createRoom({title: 'Sign-in room', mode: 'collaborative', limits: {}});
  const a = await store.createModel({name: 'Maker', providerRef: 'mock', model: 'a'}), b = await store.createModel({name: 'Reviewer', providerRef: 'mock', model: 'b'});
  const maker = await store.addParticipant(room.id, {modelId: a.id, handle: 'maker', displayName: 'Maker', position: 0});
  const reviewer = await store.addParticipant(room.id, {modelId: b.id, handle: 'reviewer', displayName: 'Reviewer', position: 1});
  for (const m of [a, b]) await runners.register(m.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: [...features] as never, instances: [{id: m.id, capabilities: chatCapabilities}], repositoryBindings: []});
  const item = await store.work.create(room.id, WorkItemCreate.parse({title: 'Publish the notes', brief: 'Publish the meeting notes with the gh tool.', acceptance: ['Notes are published'], makerId: maker.id, reviewerIds: [reviewer.id]}));
  return {room, a, b, maker, reviewer, item};
}
const claim = async (target: string) => (await runners.claim(target.slice(7), randomUUID())).work;
async function submit(w: RemoteWork, result: TurnResultInput) {
  await runners.event(w.instance.executionTarget.slice(7), EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result}}));
}
async function turn(w: RemoteWork, result: TurnResultInput) {
  await submit(w, result);
  await runners.complete(w.instance.executionTarget.slice(7), CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic turn reply'}));
}
const inMinutes = (m: number) => new Date(Date.now() + m * 60000).toISOString();
const device = (extra: object = {}): TurnResultInput => ({type: 'sign_in', signIn: {tool: 'gh', flow: 'device', url: 'https://github.com/login/device', code: 'WXYZ-1234', expiresAt: inMinutes(15), instructions: 'Approve the GitHub CLI.', ...extra}});
const command: TurnResultInput = {type: 'sign_in', signIn: {tool: 'cloud-cli', flow: 'command', command: 'cloud-cli auth login', instructions: 'Choose the work account.'}};
const storedSignIns = async (itemId: string) => (await pool.query<{result: {signIn: Record<string, unknown>}}>("SELECT result FROM work_turns WHERE work_item_id=$1 AND result->>'type'='sign_in' ORDER BY created_at", [itemId])).rows.map(r => r.result.signIn);

it('waits with a sign-in card naming the tool and the computer, and resumes the same stage after the owner signs in (1a, 2a, 2b)', async () => {
  const {a, item} = await setup();
  const w1 = (await claim(a.executionTarget))!;
  expect(w1.task?.work?.allowedResults).toContain('sign_in');
  await turn(w1, device({computer: 'not what the agent says'}));
  const waiting = (await store.work.get(item.id)).item;
  expect(waiting).toMatchObject({state: 'waiting_for_you', pending: {kind: 'sign_in'}, stage: 'make', round: 1, outcome: 'needs_you'});
  expect(waiting.signIn).toMatchObject({tool: 'gh', flow: 'device', url: 'https://github.com/login/device', code: 'WXYZ-1234', computer: 'Synthetic external connection', expired: false});
  expect(waiting.decision?.options.map(o => o.action)).toEqual(['signed_in', 'decline_sign_in', 'stop']);
  expect(waiting.decision?.recommendation).toContain('Never post passwords or verification codes in the room.');
  // The code reaches the card only: not the pending detail, the room's messages or the item's events.
  expect(waiting.pending?.detail).not.toContain('WXYZ-1234');
  const messages = await pool.query("SELECT body FROM messages WHERE room_id=$1", [item.roomId]);
  expect(JSON.stringify(messages.rows)).not.toContain('WXYZ-1234');
  expect(await claim(a.executionTarget)).toBeNull();

  const after = await store.work.decide(item.id, 'answer', 'my password is hunter2', [], {requestId: waiting.signIn!.requestId, outcome: 'completed'});
  expect(after).toMatchObject({stage: 'make', round: 1, signIn: null});
  const w2 = (await claim(a.executionTarget))!;
  expect(w2.task?.work).toMatchObject({stage: 'make', round: 1, role: 'maker'});
  expect(w2.task?.work?.carry).toContain('The owner completed the sign-in for gh on Synthetic external connection');
  // Nothing the owner typed reaches the agent with a sign-in answer.
  expect(JSON.stringify(w2.task)).not.toContain('hunter2');
  // The agent sees its earlier request without the code.
  expect(JSON.stringify(w2.task?.work?.previous)).not.toContain('WXYZ-1234');
});

it('ends the request without its code or page query, and logs neither (4a, 4b)', async () => {
  const {a, item} = await setup();
  const logs = [vi.spyOn(console, 'log'), vi.spyOn(console, 'info'), vi.spyOn(console, 'error'), vi.spyOn(console, 'warn')];
  try {
    await turn((await claim(a.executionTarget))!, device({url: 'https://example.com/activate?user_code=WXYZ-1234'}));
    expect(JSON.stringify(await storedSignIns(item.id))).toContain('WXYZ-1234');
    const requestId = (await store.work.get(item.id)).item.signIn!.requestId;
    await store.work.decide(item.id, 'answer', '', [], {requestId, outcome: 'completed'});
    const [ended] = await storedSignIns(item.id);
    expect(ended).toEqual({tool: 'gh', flow: 'device', url: 'https://example.com/activate', expiresAt: expect.any(String), instructions: 'Approve the GitHub CLI.', computer: 'Synthetic external connection'});
    for (const log of logs) expect(JSON.stringify(log.mock.calls)).not.toMatch(/WXYZ-1234|example\.com\/activate/);
  } finally { for (const log of logs) log.mockRestore(); }
});

it('refuses a request that is not public, and keeps nothing of it (1b, 4d, 5b)', async () => {
  const {a, item} = await setup();
  const w = (await claim(a.executionTarget))!;
  for (const bad of [
    device({url: 'http://github.com/login/device'}),
    device({url: 'https://github.com/login/device?access_token=abc'}),
    device({url: 'https://user:pass@github.com/login/device'}),
    device({code: 'has spaces in it'}),
    device({expiresAt: undefined}),
    device({expiresAt: inMinutes(180)}),
    device({instructions: 'Use token ghp_abcdefghijklmnop1234 to sign in.'}),
    device({instructions: 'Paste the verification code in the room when asked.'}),
    device({url: 'https://github.com/ghp_abcdefghijklmnop1234/device'}),
    device({url: 'https://github.com/login/device?user_code=ghp_abcdefghijklmnop1234'}),
    device({expiresAt: new Date(Date.now() + 3600000 + 45000).toISOString()}),
    {type: 'sign_in', signIn: {tool: 'cloud-cli', flow: 'command', command: 'cloud-cli auth login', instructions: '运行命令后，请把验证码发到房间里。'}},
    {type: 'sign_in', signIn: {tool: 'cloud-cli', flow: 'command', command: 'cloud-cli auth login', instructions: 'Then paste the code in the room.'}},
  ] as TurnResultInput[]) await expect(submit(w, bad)).rejects.toMatchObject({code: 'sign_in_invalid'});
  expect(await storedSignIns(item.id)).toEqual([]);
});

it('refuses sign-in requests from connectors that do not know them, and keeps them from their earlier results (1c)', async () => {
  const {a, item} = await setup(['task-handoff', 'execution-timing', 'dispatch']);
  const w = (await claim(a.executionTarget))!;
  expect(w.task?.work?.allowedResults).not.toContain('sign_in');
  await expect(submit(w, device())).rejects.toMatchObject({code: 'result_not_allowed_for_stage'});
  expect((await store.work.get(item.id)).item.state).toBe('working');
});

it('shows a command fallback with the computer Synauta knows, and the warning (5a, 5c)', async () => {
  const {a, item} = await setup();
  await turn((await claim(a.executionTarget))!, command);
  const view = (await store.work.get(item.id)).item;
  expect(view.signIn).toMatchObject({flow: 'command', command: 'cloud-cli auth login', computer: 'Synthetic external connection', url: null, code: null, expiresAt: null, expired: false});
  expect(view.decision?.question).toContain('on Synthetic external connection: run the command below there');
  expect(view.decision?.recommendation).toContain('Never post passwords or verification codes in the room.');
});

it('refuses confirming an expired request, and asking for a new code runs the turn again (3a)', async () => {
  const {a, item} = await setup();
  const w = (await claim(a.executionTarget))!;
  await turn(w, device({expiresAt: inMinutes(1)}));
  const requestId = (await store.work.get(item.id)).item.signIn!.requestId;
  vi.useFakeTimers({toFake: ['Date'], now: Date.now() + 2 * 60000});
  try {
    const view = (await store.work.get(item.id)).item;
    expect(view.signIn?.expired).toBe(true);
    expect(view.decision?.options.map(o => o.action)).toEqual(['renew_sign_in', 'decline_sign_in', 'stop']);
    await expect(store.work.decide(item.id, 'answer', '', [], {requestId, outcome: 'completed'})).rejects.toMatchObject({code: 'sign_in_expired'});
    expect((await store.work.get(item.id)).item.pending?.kind).toBe('sign_in');
    await store.work.decide(item.id, 'answer', '', [], {requestId, outcome: 'renew'});
  } finally { vi.useRealTimers(); }
  const again = (await claim(a.executionTarget))!;
  expect(again.task?.work?.carry).toContain('The owner asked for a new sign-in for gh');
  expect(again.task?.work?.carry).toContain('the earlier code expired');
});

it('resumes with the decline when the owner cannot sign in (3c)', async () => {
  const {a, item} = await setup();
  await turn((await claim(a.executionTarget))!, device());
  const requestId = (await store.work.get(item.id)).item.signIn!.requestId;
  await store.work.decide(item.id, 'answer', '', [], {requestId, outcome: 'declined'});
  const w = (await claim(a.executionTarget))!;
  expect(w.task?.work).toMatchObject({stage: 'make', round: 1});
  expect(w.task?.work?.carry).toContain('The owner could not complete the sign-in for gh');
  const events = await pool.query("SELECT detail FROM work_events WHERE work_item_id=$1 AND type='sign_in_ended'", [item.id]);
  expect(events.rows.map(r => r.detail)).toEqual([{requestId, tool: 'gh', outcome: 'declined'}]);
});

it('refuses answers after the item was stopped (3b)', async () => {
  const {a, item} = await setup();
  await turn((await claim(a.executionTarget))!, device());
  const requestId = (await store.work.get(item.id)).item.signIn!.requestId;
  await store.work.decide(item.id, 'stop', '');
  await expect(store.work.decide(item.id, 'answer', '', [], {requestId, outcome: 'completed'})).rejects.toMatchObject({code: 'sign_in_ended'});
  expect(JSON.stringify(await storedSignIns(item.id))).not.toContain('WXYZ-1234');
  expect(await claim(a.executionTarget)).toBeNull();
});

it('starts one turn when the same answer arrives twice, from two devices at once (3d)', async () => {
  const {a, item} = await setup();
  await turn((await claim(a.executionTarget))!, device());
  const requestId = (await store.work.get(item.id)).item.signIn!.requestId;
  const answers = await Promise.allSettled([1, 2].map(() => store.work.decide(item.id, 'answer', '', [], {requestId, outcome: 'completed'})));
  expect(answers.map(a => a.status)).toEqual(['fulfilled', 'fulfilled']);
  const turns = (await store.work.get(item.id)).turns;
  expect(turns.map(t => [t.stage, t.round, t.state])).toEqual([['make', 1, 'done'], ['make', 1, 'open']]);
  // A different answer to the same request after it ended is refused.
  await expect(store.work.decide(item.id, 'answer', '', [], {requestId, outcome: 'declined'})).rejects.toMatchObject({code: 'sign_in_ended', details: {problem: 'the request already ended: completed'}});
});

it('refuses answers to a request a newer one replaced, and shows only the newest (3e)', async () => {
  const {a, item} = await setup();
  await turn((await claim(a.executionTarget))!, device());
  const first = (await store.work.get(item.id)).item.signIn!.requestId;
  await store.work.decide(item.id, 'answer', '', [], {requestId: first, outcome: 'completed'});
  await turn((await claim(a.executionTarget))!, device({code: 'NEWC-5678'}));
  const view = (await store.work.get(item.id)).item;
  expect(view.signIn).toMatchObject({code: 'NEWC-5678'});
  expect(view.signIn?.requestId).not.toBe(first);
  await expect(store.work.decide(item.id, 'answer', '', [], {requestId: first, outcome: 'completed'})).rejects.toMatchObject({code: 'sign_in_superseded'});
  await expect(store.work.decide(item.id, 'answer', '', [], {requestId: randomUUID(), outcome: 'completed'})).rejects.toMatchObject({code: 'sign_in_not_found'});
  await expect(store.work.decide(item.id, 'accept', '')).rejects.toMatchObject({code: 'sign_in_answer_required'});
  expect((await store.work.get(item.id)).item.pending?.kind).toBe('sign_in');
});

it('keeps the code out of the briefing the room shows (4b)', async () => {
  const {a, item} = await setup([...FEATURES, 'owner-briefing']);
  const briefing = {done: 'Started the gh sign-in; the code is WXYZ-1234.', problems: 'None.', decision: 'Sign in with code WXYZ-1234.', next: 'The work continues.'};
  await turn((await claim(a.executionTarget))!, {...device(), briefing} as TurnResultInput);
  const view = (await store.work.get(item.id)).item;
  expect(view.signIn?.code).toBe('WXYZ-1234');
  expect(JSON.stringify(view.briefing)).not.toContain('WXYZ-1234');
  expect(view.briefing?.done).toContain('[sign-in code]');
  const messages = await pool.query("SELECT body FROM messages WHERE room_id=$1", [item.roomId]);
  expect(JSON.stringify(messages.rows)).not.toContain('WXYZ-1234');
});

it('refuses a briefing that carries a credential or asks for a code in the room, and posts nothing (4b, 4d, 5b)', async () => {
  const {a, item} = await setup([...FEATURES, 'owner-briefing']);
  const w = (await claim(a.executionTarget))!;
  const briefing = (done: string) => ({done, problems: 'None.', decision: 'Sign in on the card.', next: 'The work continues.'});
  for (const done of ['Earlier I used ghp_abcdefghijklmnop1234.', 'When done, reply here with the code.', '完成后请在房间里回复验证码。'])
    await expect(submit(w, {...device(), briefing: briefing(done)} as TurnResultInput)).rejects.toMatchObject({code: 'sign_in_invalid'});
  expect(await storedSignIns(item.id)).toEqual([]);
  const messages = await pool.query("SELECT body FROM messages WHERE room_id=$1", [item.roomId]);
  expect(JSON.stringify(messages.rows)).not.toMatch(/ghp_abcdefghijklmnop1234|回复验证码|reply here with the code/);
});

it('ends and clears a request recorded by a turn that is stopped before it completes (3b, 4a)', async () => {
  const {a, item} = await setup();
  const w = (await claim(a.executionTarget))!;
  await submit(w, device({url: 'https://example.com/activate?user_code=WXYZ-1234'}));
  expect(JSON.stringify(await storedSignIns(item.id))).toContain('WXYZ-1234');
  await store.work.decide(item.id, 'stop', '');
  const stored = await storedSignIns(item.id);
  expect(JSON.stringify(stored)).not.toContain('WXYZ-1234');
  expect(stored[0]).toMatchObject({url: 'https://example.com/activate'});
  const requestId = (await pool.query<{id: string}>("SELECT id FROM work_turns WHERE work_item_id=$1", [item.id])).rows[0]!.id;
  const events = await pool.query("SELECT detail FROM work_events WHERE work_item_id=$1 AND type='sign_in_ended'", [item.id]);
  expect(events.rows.map(r => r.detail)).toEqual([{requestId, tool: 'gh', outcome: 'cancelled'}]);
  await expect(store.work.decide(item.id, 'answer', '', [], {requestId, outcome: 'completed'})).rejects.toMatchObject({code: 'sign_in_ended'});
});

it.each(['device','browser'] as const)('issues %s material only after opening and renews once per expiry', async flow => {
  const {a,item} = await setup([...FEATURES,'sign-in-on-open']);
  const first = (await claim(a.executionTarget))!;
  const deferred = {type:'sign_in',signIn:{tool:'gh',flow,deferred:true,instructions:''}} as const;
  await expect(submit(first,device())).rejects.toMatchObject({code:'sign_in_invalid'});
  await turn(first,deferred);
  const read = async () => (await store.work.get(item.id)).item.signIn!;
  const card = await read();
  expect(card).toMatchObject({deferred:true, url:null, code:null, expiresAt:null});
  expect(await claim(a.executionTarget)).toBeNull();
  const open = (requestId:string) => store.work.decide(item.id,'answer','',[],{requestId,outcome:'renew'});
  await expect(store.work.decide(item.id,'answer','',[],{requestId:card.requestId,outcome:'completed'})).rejects.toMatchObject({code:'sign_in_not_started'});
  const announcements = async () => (await pool.query("SELECT count(*) FROM messages WHERE room_id=$1 AND author='Work item'", [item.roomId])).rows[0].count;
  const before = await announcements();
  await Promise.all([open(card.requestId),open(card.requestId)]);
  const issuance = (await claim(a.executionTarget))!;
  expect(issuance.task?.work?.issueSignIn).toBe('gh');
  await expect(submit(issuance,deferred)).rejects.toMatchObject({code:'sign_in_invalid'});
  await turn(issuance,device({flow,code:flow==='device'?'ABCD-1234':undefined}));
  const live = await read();
  expect(live.url).toBeTruthy();
  await open(live.requestId);
  expect(await read()).toEqual(live);
  expect(await claim(a.executionTarget)).toBeNull();
  await pool.query("UPDATE work_turns SET result=jsonb_set(result,'{signIn,expiresAt}',to_jsonb($2::text)) WHERE id=$1",[live.requestId,inMinutes(-1)]);
  expect(await read()).toMatchObject({expired:true,url:null,code:null});
  await Promise.all([open(live.requestId),open(live.requestId)]);
  const renewal = (await claim(a.executionTarget))!;
  expect(renewal.task?.work?.issueSignIn).toBe('gh');
  await turn(renewal,device({flow,url:'https://example.com/fresh',code:flow==='device'?'NEWC-5678':undefined}));
  expect(await read()).toMatchObject({expired:false,url:'https://example.com/fresh'});
  expect((await store.work.get(item.id)).turns).toHaveLength(3);
  expect(await announcements()).toEqual(before);
});

it('refuses another owner and reports a failed renewal without the old material', async () => {
  const {a,item} = await setup([...FEATURES,'sign-in-on-open']);
  await turn((await claim(a.executionTarget))!,{type:'sign_in',signIn:{tool:'gh',flow:'device',deferred:true,instructions:''}});
  const requestId = (await store.work.get(item.id)).item.signIn!.requestId;
  const answer = {requestId,outcome:'renew' as const};
  const other = new ProtocolRoomStore(pool,randomUUID());
  await expect(other.work.decide(item.id,'answer','',[],answer)).rejects.toMatchObject({code:'work_item_not_found'});
  await store.work.decide(item.id,'answer','',[],answer);
  expect((await store.work.get(item.id)).item.preparingSignIn).toBe('gh');
  await turn((await claim(a.executionTarget))!,device());
  const live = (await store.work.get(item.id)).item.signIn!;
  await pool.query("UPDATE work_turns SET result=jsonb_set(result,'{signIn,expiresAt}',to_jsonb($2::text)) WHERE id=$1",[live.requestId,inMinutes(-1)]);
  await store.work.decide(item.id,'answer','',[],{...answer,requestId:live.requestId});
  await turn((await claim(a.executionTarget))!,{type:'blocked',reason:'Provider unavailable',needed:'Try later'});
  const failed = await store.work.get(item.id);
  expect(failed.item.pending?.detail).toContain('Provider unavailable');
  expect(failed.item.signIn).toBeNull();
  expect(JSON.stringify(failed)).not.toMatch(/WXYZ-1234|github.com\/login\/device/);
});

it('refuses links in other results during issuance and accepts a correction in the same turn', async () => {
  const {a, item} = await setup([...FEATURES, 'sign-in-on-open']);
  await turn((await claim(a.executionTarget))!, {type: 'sign_in', signIn: {flow: 'link', tool: 'Example', instructions: '', deferred: true}});
  const requestId = (await store.work.get(item.id)).item.signIn!.requestId;
  await store.work.decide(item.id, 'answer', '', [], {requestId, outcome: 'renew'});
  const w = (await claim(a.executionTarget))!;
  const url = 'https://login.example.com/synthetic-marker';
  const leaks: TurnResultInput[] = [
    {type: 'blocked', reason: 'Failed at ' + url, needed: 'Retry.'},
    {type: 'question', question: 'Open ' + url + '?', options: []},
    {type: 'ready_for_review', summary: url, checks: '', outputs: []},
    {type: 'blocked', reason: 'Failed.', needed: 'Retry.', briefing: {done: 'Started.', problems: url, decision: 'Retry?', next: 'Wait.'}},
    {type: 'ready_for_review', summary: 'Finished.', checks: '', outputs: [{kind: 'link', url, label: 'Page'}]},
  ];
  for (const result of leaks) {
    await expect(submit(w, result)).rejects.toMatchObject({code: 'sign_in_invalid'});
    const messages = await pool.query('SELECT body FROM messages WHERE room_id=$1', [item.roomId]);
    for (const surface of [await store.work.get(item.id), messages.rows, await store.exportSnapshot(item.roomId)])
      expect(JSON.stringify(surface).includes('synthetic-marker')).toBe(false);
  }
  await turn(w, {type: 'blocked', reason: 'Sign-in failed.', needed: 'Retry.'});
});

it.each(['renew', 'completed', 'declined', 'expiry'] as const)('keeps a personal link off public surfaces and erases it on %s', async outcome => {
  const {a, item} = await setup([...FEATURES, 'sign-in-on-open', 'step-approvals']);
  const base = {flow: 'link', tool: 'Example', instructions: ''} as const;
  const read = async () => (await store.work.get(item.id)).item.signIn!;
  await turn((await claim(a.executionTarget))!, {type: 'sign_in', signIn: {...base, deferred: true}});
  await store.work.decide(item.id, 'answer', '', [], {requestId: (await read()).requestId, outcome: 'renew'});
  const url = 'https://login.example.com/approval-private-marker?code=true&token_usage=remote&id_token_add_organizations=true&state=' + 'a'.repeat(4096);
  const issue = (url: string): TurnResultInput => ({type: 'sign_in', signIn: {...base, url, expiresAt: inMinutes(15), account: 'Team', remaining: 1, choice: 'Select Work.'}});
  const w = (await claim(a.executionTarget))!;
  const logs = [vi.spyOn(console, 'log'), vi.spyOn(console, 'info'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')];
  try {
    // A legacy connector sends the raw result before submitting it, cut at the wire limit.
    const approvals = new StepApprovals(runners);
    const step = await approvals.request(a.executionTarget.slice(7), w.lease.runId, {
      fencingToken:w.lease.fencingToken, requestKey:randomUUID(), title:('submit_turn_result '+url).slice(0,300),
      detail:JSON.stringify({arguments:JSON.stringify({result:issue(url)})}).slice(0,4000),
      options:[{optionId:'once', name:'Allow once', kind:'allow_once'}],
    });
    const pending = await approvals.pending(item.roomId);
    expect(JSON.stringify(pending).includes('approval-private-marker')).toBe(false);
    expect(pending[0]).toMatchObject({title:expect.stringContaining('submit_turn_result'),detail:expect.stringContaining('Example')});
    await approvals.decide(step.id,'once');
    await expect(submit(w, issue(url + '&access_token=sample'))).rejects.toMatchObject({code: 'sign_in_invalid'});
    await submit(w, issue(url));
    await runners.complete(w.instance.executionTarget.slice(7), CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: url}));
    const {requestId} = await read();
    const other = new ProtocolRoomStore(pool, randomUUID());
    await expect(other.work.openLink(item.id, requestId)).rejects.toMatchObject({code: 'work_item_not_found'});
    const open = () => store.work.openLink(item.id, requestId);
    expect((await open()).url === url).toBe(true);
    const {cardFor, advisorContext} = await import('../../src/advisor-context.js');
    const card = await store.transaction(c => cardFor(store, c, item.roomId, {kind: 'item', id: item.id}));
    const clean = (v: unknown) => expect(JSON.stringify(v).includes('approval-private-marker')).toBe(false);
    clean(advisorContext(card!, []));
    clean(advisorContext(card!, [], 'explain'));
    clean(await store.work.get(item.id));
    clean(await store.exportSnapshot(item.roomId));
    clean(await storedSignIns(item.id));
    clean((await pool.query('SELECT payload FROM run_events WHERE run_id=$1', [w.lease.runId])).rows);
    clean((await pool.query('SELECT * FROM notification_deliveries WHERE owner_id=$1', [store.ownerId])).rows);
    if (outcome === 'expiry') {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60000);
      try {
        await expect(open()).rejects.toMatchObject({code: 'sign_in_expired'});
        expect((await read()).expired).toBe(true);
        await expect(store.work.decide(item.id, 'answer', '', [], {requestId, outcome: 'completed'})).rejects.toMatchObject({code: 'sign_in_expired'});
      } finally { clock.mockRestore(); }
      // Even rolling back the clock cannot recover the discarded entry.
      await expect(open()).rejects.toMatchObject({code: 'sign_in_expired'});
      return;
    }
    const answer = () => store.work.decide(item.id, 'answer', '', [], {requestId, outcome});
    await Promise.all([answer(), answer()]);
    await expect(open()).rejects.toMatchObject({code: 'sign_in_ended'});
    expect((await import('../../src/personal-links.js')).currentLink(requestId) === undefined).toBe(true);
    const next = (await claim(a.executionTarget))!;
    clean(next);
    if (outcome === 'renew') {
      await turn(next, issue(url.replace('approval-private-marker', 'replacement')));
      await expect(open()).rejects.toMatchObject({code: 'sign_in_ended'});
      await expect(answer()).rejects.toMatchObject({code: 'sign_in_superseded'});
      const current = (await read()).requestId;
      expect((await store.work.openLink(item.id, current)).url.includes('replacement')).toBe(true);
      await store.work.decide(item.id, 'answer', '', [], {requestId: current, outcome: 'declined'});
    }
    clean(await store.exportSnapshot(item.roomId));
    clean(await store.work.get(item.id));
    if (outcome === 'completed') {
      // Look for the marker across all application tables, without printing any row.
      const tables = await pool.query<{name:string}>("SELECT quote_ident(tablename) AS name FROM pg_tables WHERE schemaname='public'");
      for (const {name} of tables.rows) {
        const found = await pool.query(`SELECT 1 FROM public.${name} t WHERE to_jsonb(t)::text LIKE '%approval-private-marker%' LIMIT 1`);
        expect(found.rowCount, name).toBe(0);
      }
    }
    clean((await pool.query('SELECT * FROM step_approvals WHERE id=$1',[step.id])).rows);
    for (const log of logs) clean(log.mock.calls);
  } finally { for (const log of logs) log.mockRestore(); }
});
