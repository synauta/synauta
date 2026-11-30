import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { Codex } from '@openai/codex-sdk';
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { SpawnOptions } from '@anthropic-ai/claude-agent-sdk';

const dirs: string[] = [];
async function workspace() { const dir = await mkdtemp(join(tmpdir(), 'synauta-spike-')); dirs.push(dir); return dir; }
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, {recursive: true, force: true}))); });
const codexFixture = new URL('../fixtures/codex.mjs', import.meta.url);
const claudeFixture = fileURLToPath(new URL('../fixtures/claude.mjs', import.meta.url));
async function codex(mode = 'success') {
  const dir = await workspace();
  const executable = join(dir, 'codex-fixture');
  const capture = join(dir, 'capture.json');
  await writeFile(executable, `#!${process.execPath}\nimport ${JSON.stringify(codexFixture.href)};\n`, {mode: 0o700});
  return {capture, client: new Codex({codexPathOverride: executable, env: {
    HOME: dir, CODEX_HOME: dir, PATH: dirname(process.execPath), SPIKE_MODE: mode, SPIKE_CAPTURE: capture
  }})};
}

describe('Codex SDK on Node: real SDK, synthetic executable', () => {
  it('streams final output/usage, exposes session id and passes resume through', async () => {
    const {client, capture} = await codex();
    const options = {sandboxMode: 'read-only', approvalPolicy: 'never', networkAccessEnabled: false, webSearchMode: 'disabled', skipGitRepoCheck: true} as const;
    const thread = client.startThread(options);
    const turn = await thread.run('Synthetic prompt');
    expect(turn.finalResponse).toBe('Offline reply');
    expect(turn.usage?.output_tokens).toBe(2);
    expect(thread.id).toBe('22222222-2222-4222-8222-222222222222');
    const resumed = client.resumeThread(thread.id!, options);
    const {events} = await resumed.runStreamed('Synthetic follow-up');
    const seen = [];
    for await (const event of events) seen.push(event.type);
    expect(seen).toContain('turn.completed');
    const recorded = JSON.parse(await readFile(capture, 'utf8')) as {args: string[]; envKeys: string[]};
    expect(recorded.args).toContain('resume');
    expect(recorded.args).toContain(thread.id);
    expect(recorded.envKeys).not.toContain('OPENAI_API_KEY');
    expect(recorded.envKeys).not.toContain('ANTHROPIC_API_KEY');
  });
  it('surfaces a provider failure', async () => {
    const {client} = await codex('fail');
    await expect(client.startThread().run('Synthetic prompt')).rejects.toThrow('Synthetic failure');
  });
  it('cancels a running subprocess through AbortSignal', async () => {
    const {client} = await codex('hang');
    const controller = new AbortController();
    const {events} = await client.startThread().runStreamed('Synthetic prompt', {signal: controller.signal});
    await expect((async () => {
      for await (const event of events) if (event.type === 'thread.started') controller.abort();
    })()).rejects.toThrow();
    expect(controller.signal.aborted).toBe(true);
  });
});

describe('Claude Agent SDK on Node: real SDK, synthetic subprocess', () => {
  async function fixture(mode = 'success', resume?: string) {
    const dir = await workspace();
    const controller = new AbortController();
    let captured: SpawnOptions | undefined;
    let exited = false;
    const stream = query({prompt: 'Synthetic prompt', options: {
      cwd: dir, env: {HOME: dir, CLAUDE_CONFIG_DIR: dir}, settingSources: [], tools: [], strictMcpConfig: true,
      mcpServers: {}, persistSession: false, includePartialMessages: true, abortController: controller,
      ...(resume ? {resume} : {}),
      spawnClaudeCodeProcess(options) {
        captured = options;
        // Do not forward the SDK's inherited environment or invoke a real logged-in CLI.
        const child = spawn(process.execPath, [claudeFixture], {cwd: dir, env: {HOME: dir, SPIKE_MODE: mode}, stdio: ['pipe', 'pipe', 'pipe']});
        child.once('exit', () => { exited = true; });
        return child;
      }
    }});
    return {stream, controller, capture: () => captured, exited: () => exited};
  }
  it('initializes, streams results and passes a native resume id', async () => {
    const session = '11111111-1111-4111-8111-111111111111';
    const run = await fixture('success', session);
    const seen: string[] = [];
    try {
      for await (const message of run.stream) {
        seen.push(message.type);
        if (message.type === 'result' && message.subtype === 'success') {
          expect(message.result).toBe('Offline reply');
          expect(message.session_id).toBe(session);
          expect(message.usage.output_tokens).toBe(2);
        }
      }
      expect(seen).toContain('stream_event');
      expect(seen).toContain('result');
      expect(run.capture()?.args).toContain(`--resume=${session}`);
      expect(run.capture()?.args).toContain('--strict-mcp-config');
    } finally { run.stream.close(); }
    await expect.poll(run.exited).toBe(true);
  });
  it('closes the child when cancelled during a streamed turn', async () => {
    const run = await fixture('hang');
    let received = false;
    try {
      for await (const message of run.stream) if (message.type === 'stream_event') { received = true; run.controller.abort(); }
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect(run.controller.signal.aborted).toBe(true);
    } finally { run.stream.close(); }
    expect(received).toBe(true);
    await expect.poll(run.exited).toBe(true);
  });
});
