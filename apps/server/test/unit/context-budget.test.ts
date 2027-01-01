// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { RoomLimits, roomTemplate, type Message } from '@synauta/contracts';
import { buildContext } from '../../src/context.js';

const room = '00000000-0000-4000-8000-000000000001';
const message = (seq: number, body: string): Message => ({
  id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`, roomId: room, seq, authorKind: 'human', author: 'Owner',
  body, replyTo: null, runId: null, late: false, attachments: [], createdAt: '2026-12-15T00:00:00.000Z'});
const limits = RoomLimits.parse({maxInputTokens: 8192});
const budget = limits.maxInputTokens - 2048;
const history = Array.from({length: 99}, (_, index) => message(index + 1, 'x'.repeat(900)));
const trigger = message(100, '@agent Status?');

it('reserves room rules before history, so a long conversation keeps the rules and the trigger', () => {
  // Large enough for the longest template and some history; the smallest limits keep only the rules and the trigger.
  const rules = roomTemplate('software').rules, roomy = RoomLimits.parse({maxInputTokens: 12288});
  const context = buildContext('Long room', 100, [...history, trigger], trigger, roomy, {participants: ['agent', 'peer'], rules});
  expect(Buffer.byteLength(JSON.stringify(context))).toBeLessThanOrEqual(roomy.maxInputTokens - 2048);
  expect(context.rules).toBe(rules);
  expect(context.participants).toEqual(['agent', 'peer']);
  expect(context.messages.at(-1)?.id).toBe(trigger.id);
  expect(context.messages.length).toBeGreaterThan(1);
  expect(context.summary?.omittedMessages).toBe(100 - context.messages.length);
});

it('reserves a long Contitext handoff too', () => {
  const context = buildContext('Long room', 100, [...history, trigger], trigger, limits, {rules: roomTemplate('general').rules, contitext: {project: 'example', handoff: 'h'.repeat(2000)}});
  expect(Buffer.byteLength(JSON.stringify(context))).toBeLessThanOrEqual(budget);
  expect(context.contitext?.handoff).toHaveLength(2000);
  expect(context.messages.at(-1)?.id).toBe(trigger.id);
});

it('names the rules when a room limit is too small for them', () => {
  expect(() => buildContext('Small room', 1, [trigger], trigger, RoomLimits.parse({maxInputTokens: 4096}), {rules: 'r'.repeat(3000)}))
    .toThrow(expect.objectContaining({code: 'room_rules_exceed_context_budget'}));
});

it('keeps contexts without reserved fields as before', () => {
  const context = buildContext('Long room', 100, [...history, trigger], trigger, limits);
  expect(context).not.toHaveProperty('rules');
  expect(Buffer.byteLength(JSON.stringify(context))).toBeLessThanOrEqual(budget);
});
