// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AUTHORIZATION_ROWS, AuthorizationRow, ENFORCED } from '@synauta/contracts';
import { AuthorizationField, automaticDetail } from '../src/authorization.js';

it('shows for every action its value and what Synauta can enforce', () => {
  const html = renderToStaticMarkup(createElement(AuthorizationField, {value: {level: 'balanced', rows: {spend: 'never'}}, change: () => {}}));
  const rows = html.split('<li>').slice(1);
  expect(rows).toHaveLength(12);
  AuthorizationRow.options.forEach((row, i) => {
    const {label, enforced, note} = AUTHORIZATION_ROWS[row];
    for (const text of [label, ENFORCED[enforced], note ?? '', `for="authorization-${row}"`, `aria-describedby="authorization-${row}-note"`]) expect(rows[i], row).toContain(text);
  });
  expect(html.match(/· changed/g)).toHaveLength(1);
  expect(rows[7]).toContain('<option value="never" selected="">Not allowed</option>');
  expect(rows[8]).toMatch(/disabled=""/);
  expect(rows[9]).toContain('The agent asks first');
});

it('shows which action allowed an automatic step and only the limits that changed', () => {
  expect(automaticDetail({row: 'run', before: {turns: 2, rounds: 1}, after: {turns: 3, rounds: 1}})).toBe(`Allowed by: ${AUTHORIZATION_ROWS.run.label} · Turns 2 → 3`);
  expect(automaticDetail({names: ['Preview', 'token=examplevalue']})).toBe('Preview, token=[redacted]');
});

it('previews the effective differences from Balanced, including overrides of Hands-off', () => {
  const html = renderToStaticMarkup(createElement(AuthorizationField, {
    value: {level:'hands_off',rows:{dependency:'ask',spend:'never'}},
  }));
  expect(html).toContain('Suggested authorization · Hands-off');
  expect(html).not.toContain('<select');
  const rows = html.split('<li>').slice(1);
  expect(rows).toHaveLength(12);
  expect(rows.filter(row => row.includes('Balanced uses'))).toEqual([
    expect.stringContaining('Automatic after review, and tell me<em> · Balanced uses Ask me'),
    expect.stringContaining('Not allowed<em> · Balanced uses Ask me'),
  ]);
});
