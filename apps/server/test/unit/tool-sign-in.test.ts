// SPDX-License-Identifier: AGPL-3.0-only
// tool-sign-in: the sign-in card names the tool and the computer, offers what fits the request's state, and always
// warns against putting passwords or codes in the room, in each built-in language. It never takes a default.
import { expect, it } from 'vitest';
import { SIGN_IN_WARNING, itemCard, itemDefault } from '../../src/decision-card.js';

const facts = (signIn: {tool: string; computer: string | null; flow: string; expired: boolean}) => ({title: 'Publish the notes', state: 'waiting_for_you', playbook: 'make_and_review', submitted: false, finishing: false,
  pending: {kind: 'sign_in' as const, detail: 'gh needs a sign-in.'}, finishInstruction: null, unmet: 0, planner: false, signIn});

it('shows the tool, the computer and the warning on every sign-in card, in English and Chinese (2a, 5a, 5c)', () => {
  for (const [lang, warning] of [['en', SIGN_IN_WARNING.en], ['zh-CN', SIGN_IN_WARNING.zh]] as const) {
    const device = itemCard(facts({tool: 'gh', computer: 'build-laptop', flow: 'device', expired: false}), lang)!;
    expect(device.question).toContain('gh');
    expect(device.question).toContain('build-laptop');
    expect(device.recommendation).toContain(warning);
    expect(device.options.map(o => o.action)).toEqual(['signed_in', 'decline_sign_in', 'stop']);
    const command = itemCard(facts({tool: 'cloud-cli', computer: 'build-laptop', flow: 'command', expired: false}), lang)!;
    expect(command.question).toContain('build-laptop');
    expect(command.recommendation).toContain(warning);
  }
});

it('offers a new code first once the request expired, and never answers for the owner (3a)', () => {
  const card = itemCard(facts({tool: 'gh', computer: null, flow: 'device', expired: true}), 'en')!;
  expect(card.question).toBe('The sign-in for gh expired.');
  expect(card.options.map(o => o.action)).toEqual(['renew_sign_in', 'decline_sign_in', 'stop']);
  expect(itemDefault({kind: 'sign_in', detail: ''}, 'waiting_for_you', false, 'make')).toBeNull();
  // Blocking checks do not replace the sign-in warning.
  expect(itemCard({...facts({tool: 'gh', computer: null, flow: 'device', expired: false}), blocking: 2}, 'en')!.recommendation).toContain(SIGN_IN_WARNING.en);
});

it('discards personal links at provider expiry or one hour, including without a reader', async () => {
  const {vi} = await import('vitest');
  const {currentLink, keepLink} = await import('../../src/personal-links.js');
  vi.useFakeTimers();
  try {
    for (const [id, seconds] of [['early', 120], ['long', 7200]] as const)
      keepLink(id, 'synthetic', new Date(Date.now() + seconds * 1000).toISOString());
    vi.advanceTimersByTime(120000);
    expect(currentLink('early')).toBeUndefined();
    expect(currentLink('long')).toBeDefined();
    vi.advanceTimersByTime(3480000);
    expect(vi.getTimerCount()).toBe(0);
    expect(currentLink('long')).toBeUndefined();
  } finally { vi.useRealTimers(); }
});
