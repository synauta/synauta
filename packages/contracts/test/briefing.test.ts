// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';
import { BRIEFING_LANGUAGES, Briefing, RoomCreate, RoomPatch, StoredBriefing, TurnResult, WorkTurnContext, briefingHeadings, briefingLanguageName, briefingRequired, builtInBriefingLanguage, withoutBriefing } from '../src/index.js';

const briefing = {done: 'The venue is booked.', problems: 'Catering is not confirmed.', decision: 'Approve the budget or ask for a cheaper option.', next: 'Invitations go out after approval.'};

it('requires a briefing on every result that can stop for the owner, not on a handoff to the reviewer', () => {
  for (const type of ['plan', 'question', 'blocked', 'verdict'] as const) for (const stage of ['plan', 'make', 'review', 'finish'] as const) expect(briefingRequired(stage, type)).toBe(true);
  expect(briefingRequired('make', 'ready_for_review')).toBe(false);
  expect(briefingRequired('finish', 'ready_for_review')).toBe(true);
});

it('takes a four-part briefing on any result and rejects a partial one', () => {
  expect(TurnResult.parse({type: 'plan', plan: 'Steps', briefing}).briefing).toEqual(briefing);
  expect(TurnResult.parse({type: 'verdict', verdict: 'approve', summary: 'Fine', briefing}).briefing).toEqual(briefing);
  expect(TurnResult.parse({type: 'plan', plan: 'Steps'}).briefing).toBeUndefined();
  expect(() => TurnResult.parse({type: 'plan', plan: 'Steps', briefing: {...briefing, next: ''}})).toThrow();
  expect(() => Briefing.parse({done: 'x', problems: 'y', decision: 'z'})).toThrow();
});

it('gives agents earlier results without the owner\'s briefing', () => {
  const result = TurnResult.parse({type: 'blocked', reason: 'No access', needed: 'A key', briefing});
  expect(withoutBriefing(result)).toEqual({type: 'blocked', reason: 'No access', needed: 'A key'});
  // What an older connector's strict context schema accepts: no briefing anywhere.
  expect(JSON.stringify(withoutBriefing(result))).not.toContain('briefing');
});

it('carries the briefing language only as an optional context field', () => {
  const base = {itemId: crypto.randomUUID(), turnId: crypto.randomUUID(), title: 'T', playbook: 'make_and_review', stage: 'plan', role: 'maker', round: 1, allowedResults: ['plan'], brief: 'B', acceptance: [], finishInstruction: null, notes: [], previous: [], carry: ''};
  expect(WorkTurnContext.parse(base).briefingLanguage).toBeUndefined();
  expect(WorkTurnContext.parse({...base, briefingLanguage: {tag: 'zh-CN', name: 'Chinese (China)'}}).briefingLanguage?.tag).toBe('zh-CN');
});

it('sets the briefing language in room settings as a language tag, English by default', () => {
  expect(RoomCreate.parse({title: 'Room'}).briefingLanguage).toBe('en');
  expect(RoomPatch.parse({briefingLanguage: 'zh-CN'}).briefingLanguage).toBe('zh-CN');
  expect(RoomPatch.parse({briefingLanguage: 'pt-BR'}).briefingLanguage).toBe('pt-BR');
  for (const bad of ['', 'Chinese', 'zh_CN', 'e', 'en-']) expect(() => RoomPatch.parse({briefingLanguage: bad})).toThrow();
  for (const {tag} of BRIEFING_LANGUAGES) expect(RoomPatch.parse({briefingLanguage: tag}).briefingLanguage).toBe(tag);
});

it('names languages for prompts and has built-in headings for English and Simplified Chinese', () => {
  expect(briefingLanguageName('en')).toBe('English');
  expect(briefingLanguageName('zh-CN')).toContain('Chinese');
  expect(builtInBriefingLanguage('zh-CN')).toEqual({lang: 'zh', fallback: false});
  expect(builtInBriefingLanguage('zh-Hans-CN')).toEqual({lang: 'zh', fallback: false});
  expect(builtInBriefingLanguage('zh-TW')).toEqual({lang: 'en', fallback: true});
  expect(builtInBriefingLanguage('en-GB')).toEqual({lang: 'en', fallback: false});
  expect(builtInBriefingLanguage('de')).toEqual({lang: 'en', fallback: true});
  expect(briefingHeadings('zh-CN').decision).toBe('你需要决定什么');
  expect(briefingHeadings('fr').done).toBe('What was done');
});

it('stores who wrote a briefing', () => {
  const stored = StoredBriefing.parse({...briefing, source: 'system', language: 'en', reason: 'limit', createdAt: new Date().toISOString()});
  expect(stored).toMatchObject({participantId: null, fallback: false, reason: 'limit'});
  expect(() => StoredBriefing.parse({...briefing, source: 'other', language: 'en', createdAt: new Date().toISOString()})).toThrow();
});
