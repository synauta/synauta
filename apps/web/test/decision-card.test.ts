// SPDX-License-Identifier: AGPL-3.0-only
// P10: a decision card shows the question, the recommendation, and each option with what it leads to.
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DecisionCardView } from '../src/decision-card.js';

const card = {question: 'Accept "Book the park"?', recommendation: 'Accept: the review found every acceptance criterion met.', options: [
  {action: 'accept' as const, label: 'Accept', leadsTo: 'The maker carries out the finish: Post the booking.'},
  {action: 'send_back' as const, label: 'Send back with a note', leadsTo: 'Another round: the maker works on your note.'},
  {action: 'stop' as const, label: 'Stop', leadsTo: 'The work ends here; what was done is kept.'}], byDefault: null};

it('shows the question, the recommendation and what each option leads to; sending back needs a note', () => {
  const html = renderToStaticMarkup(createElement(DecisionCardView, {card, busy: false, note: '', choose: () => {}}));
  expect(html).toContain('Accept &quot;Book the park&quot;?');
  expect(html).toContain('Recommended: Accept: the review found every acceptance criterion met.');
  expect(html).toContain('The maker carries out the finish: Post the booking.');
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*title="Write a note first"[^>]*>Send back with a note/);
  expect(renderToStaticMarkup(createElement(DecisionCardView, {card, busy: false, note: 'Add the date.', choose: () => {}}))).not.toContain('Write a note first');
});

it('says when Synauta takes the default of a decision the owner does not answer (P10)', () => {
  const html = renderToStaticMarkup(createElement(DecisionCardView, {card: {...card, byDefault: {action: 'accept' as const, label: 'Accept', at: '2026-12-20T09:00:00.000Z'}}, busy: false, note: '', choose: () => {}}));
  expect(html).toContain('Synauta chooses &quot;Accept&quot;');
  expect(renderToStaticMarkup(createElement(DecisionCardView, {card, busy: false, note: '', choose: () => {}}))).not.toContain('Synauta chooses');
});
