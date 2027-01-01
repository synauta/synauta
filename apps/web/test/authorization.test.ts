// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AUTHORIZATION_ROWS, AuthorizationRow } from '@synauta/contracts';
import { AuthorizationField, automaticDetail } from '../src/authorization.js';
import { permissionText } from '../src/permission-text.js';

const {marks} = permissionText().table;

it('shows for every action its value and a mark for who makes it hold, explained once above the rows', () => {
  const html = renderToStaticMarkup(createElement(AuthorizationField, {value: {level: 'balanced', rows: {spend: 'never'}}, change: () => {}}));
  const rows = html.split('<li>').slice(1);
  expect(rows).toHaveLength(12);
  AuthorizationRow.options.forEach((row, i) => {
    const {label, enforced, note} = AUTHORIZATION_ROWS[row];
    for (const text of [label, `<span class="sr-only">Who makes a row hold: </span>${marks[enforced][0]}</span>`, note ?? '', `for="authorization-${row}"`, `aria-describedby="authorization-${row}-note"`]) expect(rows[i], row).toContain(text);
  });
  expect(html.match(/· changed/g)).toHaveLength(1);
  expect(rows[7]).toContain('<option value="never" selected="">Not allowed</option>');
  expect(rows[8]).toMatch(/disabled=""/);
  expect(rows[9]).toContain('Program asks');
  const [top] = html.split('<li>');
  for (const [mark, meaning] of Object.values(marks)) { expect(top).toContain(`>${mark}</span></dt><dd>${meaning}</dd>`); expect(html.split(meaning)).toHaveLength(2); }
});

it('is in Chinese in a room with a Chinese language, with the same rows and values', () => {
  const zh = renderToStaticMarkup(createElement(AuthorizationField, {value: {level: 'balanced', rows: {spend: 'never'}}, change: () => {}, language: 'zh-CN'}));
  const en = renderToStaticMarkup(createElement(AuthorizationField, {value: {level: 'balanced', rows: {spend: 'never'}}, change: () => {}, language: 'de'}));
  expect(zh).toContain('这个房间可以自己做什么'); expect(zh).toContain('<option value="never" selected="">不允许</option>'); expect(zh).toContain('仅告知');
  expect(zh.replace(/<[^>]*>/g, ' ').replace(/Synauta|Claude Code|Codex|Hermes/g, '')).not.toMatch(/[A-Za-z]{2,}/);
  expect(en).toContain(AUTHORIZATION_ROWS.spend.label);
  const values = (html: string) => [...html.matchAll(/value="([a-z_]+)"/g)].map(m => m[1]);
  expect(values(zh)).toEqual(values(en));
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
