// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { roomTemplate } from '@synauta/contracts/room-templates';
import { NEW_ROOM_TEMPLATE, replacingNeedsConfirmation, rulesForTemplate } from '../src/room-rules.js';

it('starts a new room from the general template', () => {
  expect(NEW_ROOM_TEMPLATE).toBe('general');
});

it('asks before replacing rules the owner wrote or changed, not unchanged template text', () => {
  const general = roomTemplate('general').rules, software = roomTemplate('software').rules;
  expect(replacingNeedsConfirmation('', software)).toBe(false);
  expect(replacingNeedsConfirmation(general, software)).toBe(false);
  expect(replacingNeedsConfirmation(general + '\n- Reply in French.', software)).toBe(true);
  expect(replacingNeedsConfirmation('Our own rules', '')).toBe(true);
  expect(replacingNeedsConfirmation('Our own rules', 'Our own rules')).toBe(false);
});

it('keeps edited rules when the owner cancels, and asks again on retry', () => {
  const edited = roomTemplate('general').rules + '\n- Reply in French.';
  const questions: string[] = [];
  expect(rulesForTemplate(edited, 'software', question => { questions.push(question); return false; })).toBeNull();
  expect(rulesForTemplate(edited, 'software', question => { questions.push(question); return true; })).toBe(roomTemplate('software').rules);
  expect(questions).toHaveLength(2);
  expect(rulesForTemplate(roomTemplate('general').rules, 'blank', () => { throw new Error('No question for unchanged template text'); })).toBe('');
});

it('replaces template text as shipped before 0.4.1 without asking', () => {
  const general = roomTemplate('general').rules, software = roomTemplate('software').rules;
  const earlier = general.split('\n').filter(l => !l.startsWith('- Own the work you are given') && !l.startsWith('- Sign-ins, two-factor codes')).join('\n');
  expect(replacingNeedsConfirmation(earlier, software)).toBe(false);
  expect(replacingNeedsConfirmation(earlier + '\n- My own rule.', software)).toBe(true);
});
