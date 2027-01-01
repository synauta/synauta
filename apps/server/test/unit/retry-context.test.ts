// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import type { Message } from '@synauta/contracts';
import { DEFAULT_ROOM_LIMITS } from '@synauta/contracts/defaults';
import { RETRY_NOTE, RETRY_PREFIX, buildContext, markRetriedAttemptNotices } from '../../src/context.js';

const room = '00000000-0000-4000-8000-000000000001';
const earlier = '00000000-0000-4000-8000-0000000000aa';
const other = '00000000-0000-4000-8000-0000000000bb';
const message = (seq: number, authorKind: Message['authorKind'], body: string, runId: string | null = null): Message => ({
  id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`, roomId: room, seq, authorKind, author: authorKind === 'system' ? 'System' : 'Owner',
  body, replyTo: null, runId, late: false, attachments: [], createdAt: '2026-12-15T00:00:00.000Z'});

it('marks only system notices of the retried attempts after the trigger', () => {
  const messages = [
    message(1, 'system', 'Run stopped: adapter_failed.', earlier),
    message(2, 'human', '@alpha Reply only OK'),
    message(3, 'system', 'Run stopped: adapter_failed.', earlier),
    message(4, 'system', 'Run cancelled by the owner.', other),
    message(5, 'participant', 'Partial reply', earlier),
  ];
  const marked = markRetriedAttemptNotices(messages, new Set([earlier]), 2).map(m => m.body);
  expect(marked[0]).toBe('Run stopped: adapter_failed.');
  expect(marked[1]).toBe('@alpha Reply only OK');
  expect(marked[2]).toBe(`${RETRY_PREFIX}Run stopped: adapter_failed.\n\n(${RETRY_NOTE})`);
  expect(marked.slice(3)).toEqual(['Run cancelled by the owner.', 'Partial reply']);
  expect(markRetriedAttemptNotices(messages, new Set(), 2)).toBe(messages);
  // Only the earlier attempt's stop is lifted; what it reported still holds.
  expect(RETRY_NOTE).toContain('does not stop this turn');
  expect(RETRY_NOTE).toContain('still holds');
});

it('keeps the retry mark when a compacted context only shows the notice as an excerpt', () => {
  const trigger = message(1, 'human', '@alpha Reply only OK');
  const failure = message(2, 'system', `Run stopped: adapter_failed. Reason: ${'a'.repeat(100)}`, earlier);
  const later = message(3, 'human', 'x'.repeat(950));
  const recent = markRetriedAttemptNotices([trigger, failure, later], new Set([earlier]), trigger.seq);
  const context = buildContext('Synthetic', 3, recent, trigger, {...DEFAULT_ROOM_LIMITS, maxInputTokens: 4096});
  expect(context.messages.map(m => m.seq)).toEqual([1, 3]);
  const excerpt = context.summary?.excerpts.find(e => e.seq === 2)?.excerpt;
  expect(excerpt).toBeDefined();
  expect(excerpt!.startsWith(RETRY_PREFIX)).toBe(true);
  expect(excerpt).toContain('Run stopped: adapter_failed.');
});
