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
import {RunnerInstance, RoomLimits, type ActivityUpdateInput, type RemoteWork, type TurnResultInput, type WorkTurnContextInput} from '@synauta/contracts';
import type {TurnChannel} from '@synauta/runner';
import {AcpExecutor} from '../dist/adapter.js';
import {NoticeFilter, withoutNotices} from '../dist/notices.js';
import {stepTitle} from '../dist/activity.js';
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

const ITEM = randomUUID(), ROOM = randomUUID(), SEAT = randomUUID();
const turnContext = (): WorkTurnContextInput => ({itemId: ITEM, turnId: randomUUID(), title: 'Summarise the survey', playbook: 'make_and_review', stage: 'make', role: 'maker', round: 1,
  allowedResults: ['ready_for_review', 'blocked', 'question'], brief: 'Summarise the neighbourhood survey in three points.', acceptance: ['Three points'], finishInstruction: null, notes: [], previous: [], carry: ''});
let seq = 0;
const history: {id: string; seq: number; author: string; body: string; late: boolean; attachments: never[]}[] = [];
function work(body: string, features = ['dispatch', 'work-status', 'long-turns']): RemoteWork {
  const message = {id: randomUUID(), seq: ++seq, author: 'Owner', body, late: false, attachments: []};
  history.push(message);
  return {lease: {runId: randomUUID(), fencingToken: 1, expiresAt: new Date(Date.now() + 45000).toISOString()}, instance, capabilities: executor.capabilities(instance.id), roomId: ROOM, participantId: SEAT, handle: 'agent', collaborative: true,
    deadlineAt: new Date(Date.now() + 3600000).toISOString(), limits: RoomLimits.parse({}), features,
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
  expect(turn.updates.some(u => u.hiddenNotices === 1)).toBe(true);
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
