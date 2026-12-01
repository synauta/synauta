import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RoomLimits } from '@synauta/contracts';
import type { Message, RoomParticipant } from '@synauta/contracts';
import { routeHuman } from '../../src/routing.js';
import { buildContext } from '../../src/context.js';
import { loadProviders } from '../../src/providers.js';
import { OpenAICompatibleAdapter } from '../../src/model-adapter.js';

const uuid = '11111111-1111-4111-8111-111111111111';
const participant = (handle: string, position: number, enabled = true): RoomParticipant => ({id: `${uuid}-${handle}`, roomId: uuid, modelId: uuid, handle, position, enabled, available: true, displayName: handle});
const message = (seq: number, body = 'Synthetic message'): Message => ({id: `${uuid}-${seq}`, roomId: uuid, seq, authorKind: 'human', author: 'Example', body, replyTo: null, runId: null, late: false, attachments: [], createdAt: '2026-11-30T00:00:00Z'});
describe('human routing', () => {
  const participants = [participant('alpha', 2), participant('beta', 1), participant('disabled', 0, false)];
  it('stores plain text without selecting anyone and does not mistake email addresses for mentions', () => {
    expect(routeHuman('Plain question for user@example.invalid', participants)).toEqual([]);
  });
  it('deduplicates in mention order and expands all in room order', () => {
    expect(routeHuman('@alpha @beta @alpha', participants).map(p => p.handle)).toEqual(['alpha', 'beta']);
    expect(routeHuman('@all', participants).map(p => p.handle)).toEqual(['beta', 'alpha']);
    expect(routeHuman('@alpha @all', participants).map(p => p.handle)).toEqual(['alpha', 'beta']);
  });
  it('rejects unknown and disabled handles', () => {
    for (const text of ['@unknown', '@disabled']) expect(() => routeHuman(text, participants)).toThrow('unknown_participant_handle');
  });
});
describe('stateless context snapshots', () => {
  it('includes previous participant replies in full for short rooms', () => {
    const messages = [message(1), {...message(2, 'A prior answer'), authorKind: 'participant' as const}];
    const context = buildContext('Example', 2, messages, messages[0]!, RoomLimits.parse({}));
    expect(context.messages.map(m => m.seq)).toEqual([1, 2]);
    expect(context.summary).toBeNull();
    expect(context.uptoSeq).toBe(2);
  });
  it('bounds long multibyte context, preserves the trigger and identifies omitted history', () => {
    const messages = Array.from({length: 128}, (_, i) => message(i + 100, '測試'.repeat(300)));
    const trigger = message(1, 'Original request');
    const context = buildContext('Example', 227, messages, trigger, RoomLimits.parse({maxInputTokens: 4096}));
    expect(Buffer.byteLength(JSON.stringify(context))).toBeLessThanOrEqual(2048);
    expect(context.messages.some(m => m.id === trigger.id)).toBe(true);
    expect(context.summary?.omittedMessages).toBeGreaterThan(0);
    expect(context.fromSeq).toBe(1);
    expect(context.uptoSeq).toBe(227);
  });
  it('refuses an oversized trigger instead of silently dropping it', () => {
    expect(() => buildContext('Example', 1, [], message(1, 'x'.repeat(4000)), RoomLimits.parse({maxInputTokens: 4096}))).toThrow('trigger_exceeds_context_budget');
  });
});
describe('provider boundary', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true}); });
  it('loads local secret references and rejects credential-bearing URLs with a generic error', () => {
    const dir = mkdtempSync(join(tmpdir(), 'synauta-provider-')); dirs.push(dir);
    writeFileSync(join(dir, 'key'), 'synthetic-key');
    const file = join(dir, 'providers.json');
    writeFileSync(file, JSON.stringify({gateway: {baseUrl: 'https://gateway.example.invalid/v1', apiKeyFile: 'key'}}));
    expect(loadProviders(file).get('gateway')?.apiKey).toBe('synthetic-key');
    for (const baseUrl of ['https://user:password@example.invalid/v1', 'http://example.invalid/v1', 'https://example.invalid/v1?key=private']) {
      writeFileSync(file, JSON.stringify({gateway: {baseUrl}}));
      expect(() => loadProviders(file)).toThrow('Provider configuration unavailable or invalid');
    }
    expect(loadProviders(undefined).size).toBe(0);
  });
  const context = buildContext('Example', 1, [message(1)], message(1), RoomLimits.parse({}));
  const input = {runId: uuid, roomId: uuid, participantId: uuid, idempotencyKey: uuid, context: {fromSeq: 1, uptoSeq: 1}, messages: [], maxOutputTokens: 100, repositoryBindingId: null};
  it('sends no tools and maps optional usage without exposing provider fields', async () => {
    let sent: RequestInit | undefined;
    const adapter = new OpenAICompatibleAdapter({baseUrl: 'https://example.invalid/v1', apiKey: 'synthetic-key', tokenParameter: 'max_tokens'}, 'model-a', 'reviewer', context, async (_url, options) => {
      sent = options;
      return Response.json({choices: [{message: {content: '@all remains ordinary text'}}], usage: {prompt_tokens: 3, completion_tokens: 4}});
    });
    const events = [];
    for await (const event of adapter.run(input, new AbortController().signal)) events.push(event);
    expect(events).toEqual([{type: 'usage', usage: {inputTokens: 3, outputTokens: 4}}, {type: 'final', text: '@all remains ordinary text'}]);
    expect(sent?.redirect).toBe('error');
    const body = JSON.parse(String(sent?.body)) as Record<string, unknown>;
    expect(body).not.toHaveProperty('tools');
    expect(body.stream).toBe(true);
    expect(body.max_tokens).toBe(100);
    expect(adapter.capabilities().nativeSessions).toBe(false);
  });
  it('redacts provider failures and malformed successful responses', async () => {
    for (const response of [new Response('private provider details', {status: 500}), Response.json({choices: []})]) {
      const adapter = new OpenAICompatibleAdapter({baseUrl: 'https://example.invalid/v1', apiKey: undefined, tokenParameter: 'max_tokens'}, 'model-a', 'reviewer', context, async () => response);
      await expect((async () => { for await (const event of adapter.run(input, new AbortController().signal)) { void event; } })()).rejects.toThrow(/^model_(unavailable|response_invalid)$/);
    }
  });
  it('redacts a configured credential if a broken provider echoes it in a successful reply', async () => {
    const adapter = new OpenAICompatibleAdapter({baseUrl: 'https://example.invalid/v1', apiKey: 'synthetic-key', tokenParameter: 'max_tokens'}, 'model-a', 'reviewer', context,
      async () => Response.json({choices: [{message: {content: 'Do not expose synthetic-key'}}]}));
    const events = [];
    for await (const event of adapter.run(input, new AbortController().signal)) events.push(event);
    expect(events).toEqual([{type: 'final', text: 'Do not expose [redacted]'}]);
  });
});
