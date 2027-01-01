// SPDX-License-Identifier: AGPL-3.0-only
// Synauta's own room tools are allowed once without asking the owner; everything else still asks.
import {randomUUID} from 'node:crypto';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {afterEach, beforeEach, expect, it} from 'vitest';
import {RoomLimits, RunnerInstance, WorkFeatures, connectorLimits, type RemoteWork} from '@synauta/contracts';
import {AcpExecutor} from '../dist/adapter.js';
import {allowOwnTool, codexStart, ROOM_TOOLS} from '../src/own-tools.js';

const always = {optionId: 'always-allow', name: 'always allow', kind: 'allow_always' as const};
const once = {optionId: 'allow-once', name: 'allow once', kind: 'allow_once' as const};
const reject = {optionId: 'reject-once', name: 'reject once', kind: 'reject_once' as const};
const options = [always, once, reject];
const allowed = {outcome: {outcome: 'selected', optionId: 'allow-once'}};
/** As Grok Build sends it. */
const grok = (tool: string, input: object = {}) => ({title: tool, rawInput: {variant: 'MCPTool', tool_name: tool, tool_input: input}});
/** As Claude Code's ACP adapter sends it: the input is the model's, the tool name and server are the program's. */
const claude = (tool: string, input: object = {}, mcpServer: object | undefined = {name: 'synauta_room', source: 'dynamic'}) => ({title: tool, rawInput: input, _meta: {claudeCode: {toolName: tool, ...mcpServer && {mcpServer}}}});
const decide = (kind: string | undefined, toolCall: object, choices: object[] = options) =>
  allowOwnTool({setup: kind && {kind}} as never, {sessionId: 's', toolCall: {toolCallId: 'a', ...toolCall}, options: choices} as never);

it('allows every room tool once for the programs that name it', () => {
  for (const tool of ROOM_TOOLS) {
    expect(decide('grok', grok('synauta_room__' + tool))).toEqual(allowed);
    expect(decide('claude', claude('mcp__synauta_room__' + tool))).toEqual(allowed);
  }
});
it('asks for everything else', () => {
  const name = 'synauta_room__submit_turn_result', full = 'mcp__' + name;
  const cases: [string | undefined, object][] = [
    // Another server, also the owner's own Synauta connection for assistants.
    ['grok', grok('Synauta__connection_status')], ['grok', grok('other__submit_turn_result')], ['grok', grok('my_' + name)], ['grok', grok('Synauta_Room__submit_turn_result')],
    ['claude', claude('mcp__synauta_room_2__submit_turn_result')], ['claude', claude('mcp__other__' + name)],
    // Claude Code gives these servers the same tool name: one from a project's settings, one whose name only looks alike.
    ['claude', claude(full, {}, {name: 'synauta.room', source: 'project'})], ['claude', claude(full, {}, {name: 'synauta_room', source: 'project'})],
    ['claude', claude(full, {}, {name: 'synauta.room', source: 'dynamic'})], ['claude', claude(full, {}, {name: 'synauta_room'})], ['claude', {title: full, _meta: {claudeCode: {toolName: full}}}],
    // A tool that the server does not offer in a turn.
    ['grok', grok(name + '_extra')], ['grok', grok('synauta_room__check_connection')], ['grok', grok('synauta_room__')], ['claude', claude(name)],
    // A command that only mentions the tool, or a title without the program's own data.
    ['grok', {title: name, rawInput: {variant: 'Bash', command: name, tool_name: name}}], ['claude', {...claude('Bash', {command: full}), title: full}],
    ['grok', {title: name}], ['claude', {title: full, rawInput: {}}], ['grok', {title: name, rawInput: name}],
    // One program's shape in another program's request can be input that the model wrote.
    ['claude', {...claude('mcp__other__run'), ...grok(name)}], ['grok', claude(full)],
    ['codex', grok(name)], ['hermes', grok(name)], ['custom', claude(full)], [undefined, grok(name)],
  ];
  for (const [kind, call] of cases) expect(decide(kind, call), JSON.stringify([kind, call])).toBeNull();
});
it('allows the room tools that Codex reported before it asks, by their own call', () => {
  const ask = (start: string | undefined, _meta: object = {is_mcp_tool_approval: true}) => allowOwnTool({setup: {kind: 'codex'}} as never, {sessionId: 's', toolCall: {toolCallId: 'a', kind: 'execute'}, options, _meta} as never, start);
  const call = (server: string, tool: string, _meta: object = {is_mcp_tool_call: true}) => codexStart({toolCallId: 'a', kind: 'execute', rawInput: {server, tool, arguments: {}}, _meta} as never, '/workspace');
  for (const tool of ROOM_TOOLS) expect(ask(call('synauta_room', tool))).toEqual(allowed);
  for (const start of [undefined, call('other', 'submit_turn_result'), call('synauta_room', 'other'), call('synauta_room', 'submit_turn_result', {})]) expect(ask(start)).toBeNull();
  expect(ask(call('synauta_room', 'submit_turn_result'), {})).toBeNull();
});
it('asks when the program offers no one-time allow', () => {
  expect(decide('grok', grok('synauta_room__report_work_status'), [always, reject])).toBeNull();
});
it('knows exactly the tools the room server offers', async () => {
  const client = new Client({name: 'test', version: '1'});
  await client.connect(new StdioClientTransport({command: process.execPath, args: [fileURLToPath(new URL('../dist/mcp.js', import.meta.url))],
    env: {SYNAUTA_ROOM_TOOL_URL: 'http://127.0.0.1:9/request-reply', SYNAUTA_ROOM_TOOL_TOKEN: 'a'.repeat(64), SYNAUTA_ROOM_FEATURES: JSON.stringify(allFeatures)}}));
  try { expect((await client.listTools()).tools.map(t => t.name).sort()).toEqual([...ROOM_TOOLS].sort()); }
  finally { await client.close(); }
});
const allFeatures = WorkFeatures.parse(['action-approvals', 'governance-decisions', 'task-handoff', 'work-status', 'artifacts', 'dispatch']);

let root: string, executor: AcpExecutor | undefined;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'synauta-own-tools-')); });
afterEach(async () => { await executor?.close(); executor = undefined; await rm(root, {recursive: true, force: true}); });

async function turn(approvals: 'synauta' | 'terminal', asks: object[]) {
  const instance = RunnerInstance.parse({id: randomUUID(), name: 'Synthetic agent', kind: 'agent', adapter: 'external-agent', providerRef: 'external', model: 'user-owned', executionTarget: 'runner:' + randomUUID(), enabled: true});
  const terminal: unknown[] = [], questions: {title: string}[] = [], reports: {state: string}[] = [];
  executor = new AcpExecutor({approvals, connection: {server: 'http://127.0.0.1:18790', credentialFile: join(root, 'credential'), stateDirectory: join(root, 'state'), instances: [{id: instance.id}]},
    agents: [{instanceId: instance.id, command: process.execPath, args: [fileURLToPath(new URL('./fixture.mjs', import.meta.url)), join(root, 'events.jsonl')], cwd: root, setup: {kind: 'grok', name: 'example', memory: 'shared'}}]} as never,
  async request => { terminal.push(request); return {outcome: {outcome: 'cancelled'}}; });
  await executor.start();
  const id = randomUUID();
  const work: RemoteWork = {lease: {runId: randomUUID(), fencingToken: 1, expiresAt: new Date(Date.now() + 45000).toISOString()}, instance, capabilities: executor.capabilities(instance.id), roomId: randomUUID(), participantId: randomUUID(), handle: 'agent', collaborative: true,
    deadlineAt: new Date(Date.now() + 60000).toISOString(), limits: connectorLimits(RoomLimits.parse({})), features: ['work-status', 'step-approvals'], context: {participants: ['agent'], fromSeq: 1, uptoSeq: 1, triggerMessageId: id, roomTitle: 'Synthetic room', messages: [{id, seq: 1, author: 'Owner', body: 'fixture:asks ' + JSON.stringify(asks), late: false, attachments: []}], summary: null}, nativeSession: null, repositoryBindingId: null};
  await executor.execute(work, new AbortController().signal, async () => {}, async () => { throw new Error('No files'); }, async report => { reports.push(report as never); }, async () => false,
    async question => { questions.push(question); return {status: 'selected', optionId: 'reject-once'}; });
  const decisions = (await readFile(join(root, 'events.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as {type: string; decision: unknown}).filter(e => e.type === 'asked').map(e => e.decision);
  return {decisions, questions, reports, terminal};
}
const own = {toolCall: grok('synauta_room__report_work_status', {state: 'working'}), options};
it('makes no card for a room tool and still asks for a command', async () => {
  const {decisions, questions, reports} = await turn('synauta', [own, {toolCall: {title: 'Execute `synauta_room__report_work_status`', rawInput: {variant: 'Bash', command: 'synauta_room__report_work_status'}}, options}, own]);
  expect(decisions).toEqual([allowed, {outcome: {outcome: 'selected', optionId: 'reject-once'}}, allowed]);
  expect(questions.map(q => q.title)).toEqual(['Execute `synauta_room__report_work_status`']);
  expect(reports.filter(r => r.state === 'awaiting_permission')).toHaveLength(1);
});
it('allows a room tool when approvals stay in the terminal, and never for another session', async () => {
  const {decisions, questions, terminal} = await turn('terminal', [own, {...own, foreign: true}]);
  expect(decisions).toEqual([allowed, {outcome: {outcome: 'cancelled'}}]);
  expect(questions).toEqual([]); expect(terminal).toEqual([]);
});
