// SPDX-License-Identifier: AGPL-3.0-only
// P3 and P6 in the connector: a work turn owns its item until its result, continues when the agent stops
// without one, keeps agent-internal notices out of the reply, relays steps without private reasoning,
// delivers owner guidance, and reopens the item's conversation where the harness supports it.
import {afterEach, beforeEach, expect, it} from 'vitest';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {RunnerInstance, RoomLimits, connectorLimits, type ActivityUpdateInput, type RemoteWork, type TurnResultInput, type WorkTurnContextInput} from '@synauta/contracts';
import {classifyFailure, type TurnChannel} from '@synauta/runner';
import {AcpExecutor} from '../dist/adapter.js';
import {NoticeFilter, withoutNotices} from '../dist/notices.js';
import {ActivityRelay, stepTitle} from '../dist/activity.js';
import {ownershipPrompt, workTurnPrompt} from '../dist/work-prompt.js';
import type {AcpConfig} from '../dist/config.js';

let root: string; let executor: AcpExecutor; let config: AcpConfig; let instance: ReturnType<typeof RunnerInstance.parse>;
const deny = async () => ({outcome: {outcome: 'cancelled' as const}});
async function start(...flags: string[]) {
  config = {connection: {server: 'http://127.0.0.1:18790', credentialFile: join(root, 'credential'), stateDirectory: join(root, 'state'), instances: [{id: instance.id}]},
    agents: [{instanceId: instance.id, command: process.execPath, args: [fileURLToPath(new URL('./fixture.mjs', import.meta.url)), join(root, 'events.jsonl'), 'ok', ...flags], cwd: root}]};
  executor = new AcpExecutor(config, deny); await executor.start();
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'synauta-long-turns-'));
  instance = RunnerInstance.parse({id: randomUUID(), name: 'Synthetic external agent', kind: 'agent', adapter: 'external-agent', providerRef: 'external', model: 'user-owned', executionTarget: 'runner:' + randomUUID(), enabled: true});
});
afterEach(async () => { await executor?.close(); await rm(root, {recursive: true, force: true}); });
const events = async () => (await readFile(join(root, 'events.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);

/** A valid 1×1 PNG, as a browser tool's screenshot. */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ITEM = randomUUID(), ROOM = randomUUID(), SEAT = randomUUID();
const turnContext = (): WorkTurnContextInput => ({itemId: ITEM, turnId: randomUUID(), title: 'Summarise the survey', playbook: 'make_and_review', stage: 'make', role: 'maker', round: 1,
  allowedResults: ['ready_for_review', 'blocked', 'question'], brief: 'Summarise the neighbourhood survey in three points.', acceptance: ['Three points'], finishInstruction: null, notes: [], previous: [], carry: ''});
let seq = 0;
const history: {id: string; seq: number; author: string; body: string; late: boolean; attachments: never[]}[] = [];
function work(body: string, features = ['dispatch', 'work-status', 'long-turns', 'artifacts']): RemoteWork {
  const message = {id: randomUUID(), seq: ++seq, author: 'Owner', body, late: false, attachments: []};
  history.push(message);
  return {lease: {runId: randomUUID(), fencingToken: 1, expiresAt: new Date(Date.now() + 45000).toISOString()}, instance, capabilities: executor.capabilities(instance.id), roomId: ROOM, participantId: SEAT, handle: 'agent', collaborative: true,
    deadlineAt: new Date(Date.now() + 3600000).toISOString(), limits: connectorLimits(RoomLimits.parse({})), features,
    context: {participants: ['agent'], fromSeq: 1, uptoSeq: seq, triggerMessageId: message.id, roomTitle: 'Synthetic room', messages: [...history], summary: null},
    task: {id: randomUUID(), rootId: randomUUID(), parentId: null, title: 'Make', depth: 0, work: turnContext()}, nativeSession: null, repositoryBindingId: null} as unknown as RemoteWork;
}
function channel(pending: {id: string; text: string}[] = []) {
  const updates: ActivityUpdateInput[] = [], delivered: string[] = [];
  const value: TurnChannel = {activity: async update => { updates.push(update); }, deadline: () => Date.now() + 3600000,
    guidance: () => pending.filter(g => !delivered.includes(g.id)), delivered: async ids => { delivered.push(...ids); }};
  return {value, updates, delivered};
}
async function run(w: RemoteWork, turn?: TurnChannel) {
  const results: TurnResultInput[] = [], streamed: string[] = [];
  const result = await executor.execute(w, new AbortController().signal, async text => { streamed.push(text); }, async () => { throw new Error('No files'); }, async () => {}, async () => false, undefined,
    async r => { results.push(r); return null; }, turn);
  return {result, results, streamed: streamed.join('')};
}

it('frames a work turn as owning its item until its result, and keeps the reply framing for other turns', () => {
  const owning = ownershipPrompt(turnContext(), {id: 'm1', seq: 4}, 90);
  expect(owning).toContain('You are responsible for the item until you submit its result');
  expect(owning).toContain('about 90 more minutes');
  expect(owning).not.toContain('Respond to triggering message');
  // Long steps: with the agent's own tools, reporting progress, without ending the turn to wait. Not software-specific wording only.
  expect(workTurnPrompt(turnContext(), ['dispatch'])).toMatch(/Long steps, such as a build, a test run, a download, a render or a large search.*report progress.*Do not end the turn to wait/);
});

it('removes agent-internal notices from streamed text, also when a tag is split across chunks', () => {
  const filter = new NoticeFilter();
  const out = ['Building.\n<task-no', 'tification>\n<status>done</status>\n</task-notifi', 'cation>\nDone.'].map(chunk => filter.push(chunk)).join('') + filter.end();
  expect(out).toBe('Building.\nDone.');
  expect(filter.hidden).toBe(1);
  // Look-alike text stays: inline mentions, unknown tags and an unclosed block are not notices.
  expect(withoutNotices('Use the `<system-reminder>` tag.\n<details>x</details>').text).toBe('Use the `<system-reminder>` tag.\n<details>x</details>');
  expect(withoutNotices('Text\n<system-reminder>never closed').text).toBe('Text\n<system-reminder>never closed');
  expect(withoutNotices('<system-reminder>a</system-reminder>\n  <task-notification id="1">b</task-notification>\nAfter')).toEqual({text: 'After', hidden: 2});
  // Ordinary text is not held back.
  const live = new NoticeFilter();
  expect(live.push('Hello <b>world</b>')).toBe('Hello <b>world</b>');
});

it('shows step titles with the working and home directories shortened and other local paths and secrets redacted', () => {
  expect(stepTitle('Read /workspace/project/docs/a.md', '/workspace/project', '/workspace')).toBe('Read ./docs/a.md');
  expect(stepTitle('Read /workspace/other/b.md', '/workspace/project', '/workspace')).toBe('Read ~/other/b.md');
  expect(stepTitle('Run curl -H "Authorization: Bearer abc.def"\nnext', '/workspace/project', '/workspace')).toBe('Run curl -H "Authorization: Bearer [redacted] next');
  expect(stepTitle('Open /tmp/secret-file', '/workspace/project', '/workspace')).toBe('Open [local path]');
  expect(stepTitle('x'.repeat(500), '/workspace/project', '/workspace')).toHaveLength(200);
});

it('relays steps and the plan without thoughts or tool output, and delivers owner guidance with the next room tool response', async () => {
  await start();
  const turn = channel([{id: randomUUID(), text: 'Use the March results only.'}]);
  const {result, results} = await run(work('fixture:guide'), turn.value);
  expect(result.text).toBe('Done.');
  expect(results).toMatchObject([{type: 'ready_for_review', summary: 'Done with guidance'}]);
  const guided = (await events()).find(e => e.type === 'guided') as {content: string[]};
  expect(guided.content.join('\n')).toContain('Guidance from the room owner');
  expect(guided.content.join('\n')).toContain('- Use the March results only.');
  expect(turn.delivered).toHaveLength(1);
  const sent = JSON.stringify(turn.updates);
  expect(turn.updates[0]).toMatchObject({session: 'new'});
  expect(turn.updates.flatMap(u => u.steps)).toContainEqual({id: 'private', kind: 'read', title: 'Private tool', status: 'completed'});
  expect(turn.updates.find(u => u.plan)?.plan).toEqual([{content: 'Read the brief', status: 'completed'}, {content: 'Write the summary', status: 'in_progress'}]);
  for (const hidden of ['PRIVATE_REASONING_SENTINEL', 'PRIVATE_TOOL_SENTINEL', 'PRIVATE_THINK_SENTINEL']) expect(sent).not.toContain(hidden);
  // Without the feature there is no channel, so nothing is relayed.
  const plain = await run(work('Hello', ['dispatch', 'work-status']));
  expect(plain.result.text).toContain('Public reply');
});

it('keeps internal notices out of the reply and counts them as activity', async () => {
  await start();
  const turn = channel();
  const {result, streamed} = await run(work('fixture:notice'), turn.value);
  // The fixture submits no result here, so the turn continues once; the notice is gone from both parts.
  expect(result.text).toBe('Started the build.\nThe build passed. Inline `<system-reminder>` stays.\n\nSubmitted now.');
  expect(streamed).toBe(result.text);
  expect(turn.updates.some(u => u.hiddenNotices === 2)).toBe(true);
});

it('continues in the same conversation when the agent stops without a result, and gives late guidance as a prompt', async () => {
  await start();
  const turn = channel();
  const {result, results} = await run(work('fixture:noresult'), turn.value);
  expect(results).toMatchObject([{type: 'ready_for_review', summary: 'Finished after a reminder'}]);
  expect(result.text).toBe('I will look at this.\n\nSubmitted now.');
  const followups = (await events()).filter(e => e.type === 'followup');
  expect(followups).toHaveLength(1);
  expect(String(followups[0]!.input)).toContain('The work item is still yours');
  // Guidance that no tool call carried is given when the prompt ends, before the turn closes.
  const late = channel([{id: randomUUID(), text: 'Keep it under 100 words.'}]);
  await run(work('Hello'), late.value);
  expect((await events()).filter(e => e.type === 'followup').some(e => String(e.input).includes('- Keep it under 100 words.'))).toBe(true);
  expect(late.delivered).toHaveLength(1);
});

it('keeps one conversation per item across turns, sending only new messages', async () => {
  await start();
  await run(work('fixture:submit'), channel().value);
  const second = channel();
  const w = work('fixture:submit');
  await run(w, second.value);
  expect(second.updates[0]).toMatchObject({session: 'continued'});
  const prompts = (await events()).filter(e => e.type === 'prompt');
  expect(prompts.at(-1)?.sessionId).toBe(prompts.at(-2)?.sessionId);
  const context = JSON.parse(String(prompts.at(-1)!.input).split('Shared room context follows as JSON:\n')[1]!.split('\n')[0]!) as {messages: {seq: number}[]};
  expect(context.messages.map(m => m.seq)).toEqual([seq]);
});

it.each([
  ['--resume', 'session/resume', 'resumed'],
  ['--load', 'session/load', 'loaded'],
  [null, 'session/new', 'new'],
] as const)('reopens the item conversation after a restart where the harness supports it (%s)', async (flag, method, start_) => {
  await start(...(flag ? [flag] : []));
  await run(work('fixture:submit'), channel().value);
  const first = (await events()).find(e => e.type === 'session')!.sessionId;
  await executor.close();
  await start(...(flag ? [flag] : []));
  const turn = channel();
  const {streamed} = await run(work('fixture:submit'), turn.value);
  const sessions = (await events()).filter(e => e.type === 'session');
  expect(sessions.at(-1)).toMatchObject({method});
  expect(turn.updates[0]).toMatchObject({session: start_});
  if (flag) expect(sessions.at(-1)!.sessionId).toBe(first);
  // History replayed by session/load is never relayed to the room.
  expect(streamed).not.toContain('REPLAYED_HISTORY_SENTINEL');
  const saved = JSON.parse(await readFile(join(root, 'state', 'sessions.json'), 'utf8')) as {entries: Record<string, {sessionId: string}>};
  expect(Object.keys(saved.entries)).toEqual([`${instance.id}:${ITEM}:maker:unbound`]);
  expect(JSON.stringify(saved)).not.toContain('Summarise');
});

it('never shows a thinking step, also when a later update for it carries a title but no kind', async () => {
  const sent: ActivityUpdateInput[] = [];
  const relay = new ActivityRelay(async update => { sent.push(update); }, '/workspace/project');
  relay.update({sessionUpdate: 'tool_call', toolCallId: 'think-1', title: 'PRIVATE_A', kind: 'think', status: 'in_progress'});
  relay.update({sessionUpdate: 'tool_call_update', toolCallId: 'think-1', title: 'PRIVATE_B', status: 'completed'});
  // An update for a call never announced, without a kind, is not shown either.
  relay.update({sessionUpdate: 'tool_call_update', toolCallId: 'unknown', title: 'PRIVATE_C'});
  relay.update({sessionUpdate: 'tool_call', toolCallId: 'read-1', title: 'Read ./a.md', kind: 'read', status: 'completed'});
  // A call announced without a kind and classified as thinking later: its title is never sent, in any batch.
  relay.update({sessionUpdate: 'tool_call', toolCallId: 'late', title: 'PRIVATE_D', status: 'pending'});
  await relay.flush();
  relay.update({sessionUpdate: 'tool_call_update', toolCallId: 'late', title: 'PRIVATE_D2'});
  await relay.flush();
  relay.update({sessionUpdate: 'tool_call_update', toolCallId: 'late', kind: 'think', title: 'PRIVATE_E'});
  await relay.flush();
  // A call announced without a kind and classified as public later shows its title from then on.
  relay.update({sessionUpdate: 'tool_call', toolCallId: 'later', title: 'Search ./notes', status: 'in_progress'});
  await relay.flush();
  relay.update({sessionUpdate: 'tool_call_update', toolCallId: 'later', kind: 'search', status: 'completed'});
  await relay.close();
  for (const [index, batch] of sent.entries()) for (const hidden of ['PRIVATE_A', 'PRIVATE_B', 'PRIVATE_C', 'PRIVATE_D', 'PRIVATE_E']) expect(JSON.stringify(batch), `batch ${index}`).not.toContain(hidden);
  expect(sent.flatMap(u => u.steps)).toEqual([
    {id: 'read-1', kind: 'read', title: 'Read ./a.md', status: 'completed'},
    {id: 'late', kind: 'other', title: '', status: 'pending'},
    {id: 'late', kind: 'think', title: '', status: 'pending'},
    {id: 'later', kind: 'other', title: '', status: 'in_progress'},
    {id: 'later', kind: 'search', title: 'Search ./notes', status: 'completed'},
  ]);
});

it('removes a notice that opens the reply to a continuation prompt', async () => {
  const filter = new NoticeFilter();
  expect(filter.push('Answer') + filter.end()).toBe('Answer');
  expect(filter.push('<task-notification>\n<status>done</status>\n</task-notification>\nNext') + filter.end()).toBe('Next');
  // Through the adapter: the continuation reply starts with a notice; neither the streamed nor the final reply has it.
  await start();
  const {result, streamed} = await run(work('fixture:noresult'), channel().value);
  expect(result.text).toBe('I will look at this.\n\nSubmitted now.');
  expect(streamed).toBe(result.text);
});

it('gives pending guidance before a result is recorded, so the agent can submit again; later guidance is not delivered', async () => {
  await start();
  const turn = channel([{id: randomUUID(), text: 'Mention the volunteers.'}]);
  const {results} = await run(work('fixture:submit-first'), turn.value);
  const record = (await events()).find(e => e.type === 'submit-first') as {firstError: boolean; firstText: string; secondError: boolean};
  expect(record.firstError).toBe(true);
  expect(record.firstText).toContain('guidance_pending');
  expect(record.firstText).toContain('- Mention the volunteers.');
  expect(record.secondError).toBe(false);
  expect(results).toMatchObject([{summary: 'Submitted after guidance'}]);
  expect(turn.delivered).toHaveLength(1);
  // Guidance that arrives once the result is recorded: no guidance prompt follows, and it stays undelivered.
  const recorded: TurnResultInput[] = [], delivered: string[] = [];
  const late: TurnChannel = {activity: async () => {}, deadline: () => Date.now() + 3600000, delivered: async ids => { delivered.push(...ids); },
    guidance: () => recorded.length ? [{id: 'late-1', text: 'Too late.'}] : []};
  await executor.execute(work('Hello'), new AbortController().signal, async () => {}, async () => { throw new Error('No files'); }, async () => {}, async () => false, undefined,
    async r => { recorded.push(r); return null; }, late);
  expect(recorded).toHaveLength(1);
  expect(delivered).toEqual([]);
  expect((await events()).some(e => e.type === 'followup' && String(e.input).includes('Too late.'))).toBe(false);
});

it('saves a new item conversation at once, so a first turn that fails can be reopened after a restart', async () => {
  await start('--resume');
  const controller = new AbortController();
  const w = work('fixture:wait');
  const failed = executor.execute(w, controller.signal, async () => {}, async () => { throw new Error('No files'); }, async () => {}, async () => false, undefined, async () => null, channel().value);
  await expect.poll(async () => { try { return (await events()).some(e => e.type === 'prompt'); } catch { return false; } }).toBe(true);
  controller.abort('connection_lost');
  await expect(failed).rejects.toThrow();
  const first = (await events()).find(e => e.type === 'session')!.sessionId;
  await executor.close();
  await start('--resume');
  const turn = channel();
  await run(work('fixture:submit'), turn.value);
  expect((await events()).filter(e => e.type === 'session').at(-1)).toMatchObject({method: 'session/resume', sessionId: first});
  expect(turn.updates[0]).toMatchObject({session: 'resumed'});
});

it('attaches a screenshot the agent saved, by path, and refuses a file outside its folders (P4)', async () => {
  await start();
  const {result} = await run(work('fixture:attach'));
  expect(result.files).toMatchObject([{filename: 'screenshot.png'}]);
  expect(Buffer.from(result.files[0]!.bytes).toString('base64')).toBe(PNG);
  const record = (await events()).find(e => e.type === 'attach') as {ok: boolean; okText: string; outside: boolean; outsideText: string; signIn: boolean};
  expect(record).toMatchObject({ok: false, outside: true, signIn: true});
  expect(record.outsideText).toContain('outside the folders this agent may share from');
});

it('asks the owner when a site needs a sign-in, and continues in the same conversation after the answer (P4)', async () => {
  await start();
  const first = await run(work('fixture:signin'), channel().value);
  expect(first.results).toMatchObject([{type: 'question'}]);
  expect(String(first.results[0] && 'question' in first.results[0] ? first.results[0].question : '')).toContain('sign in to example.com in my browser window');
  const next = work('fixture:signin');
  next.task!.work!.carry = 'The owner answered: Signed in now, please continue.';
  const turn = channel();
  const second = await run(next, turn.value);
  expect(second.results).toMatchObject([{type: 'ready_for_review', summary: 'Booked after the owner signed in'}]);
  expect(turn.updates[0]).toMatchObject({session: 'continued'});
});

it('stops before a reminder and keeps a provider error out of the stream', async () => {
  await start();
  const streamed: string[] = [];
  const failure = await executor.execute(work('fixture:model-error'), new AbortController().signal,
    async text => { streamed.push(text); }, async () => { throw new Error('No files'); }).catch(classifyFailure);
  expect(failure).toEqual({code: 'unsupported_model'});
  expect(streamed).toEqual([]);
  expect((await events()).some(e => e.type === 'followup')).toBe(false);
});

it('fails before prompting when the harness accepts a session without starting MCP', async () => {
  await start('--skip-mcp');
  await expect(run(work('Hello'))).rejects.toMatchObject({report: {code: 'room_tools_start_failed'}});
  expect((await events()).map(e => e.type)).toContain('skipped');
  expect((await events()).map(e => e.type)).not.toContain('unexpected-prompt');
}, 45000);
