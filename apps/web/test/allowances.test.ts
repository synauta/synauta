// SPDX-License-Identifier: AGPL-3.0-only
// Room settings list every allowance, and the goal page allows each expected command only by its own choice.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { Room } from '@synauta/contracts';
import { Allowances, NoRepository } from '../src/authorization.js';
import { ExpectedCommandList } from '../src/goal-page.js';

const at = '2026-12-30T10:00:00.000Z';
const room = {id: 'r', repositoryBindingId: '00000000-0000-4000-8000-000000000001', authorization: {level: 'balanced', rows: {}}, exceptions: [
  {id: 'e1', row: 'own_work', target: 'Repository command · pnpm test', version: null, itemId: 'i1', itemCode: 'WEB-7', bindingId: '00000000-0000-4000-8000-000000000001', repository: 'example/app', allowedBy: 'Owner', createdAt: at},
  {id: 'e2', row: 'own_work', target: 'Repository command · pnpm build', version: null, itemId: null, itemCode: null, bindingId: '00000000-0000-4000-8000-000000000001', repository: 'example/app', allowedBy: 'Owner', createdAt: at},
  {id: 'e3', row: 'release', target: 'test.example.com (test environment, not a release)', version: null, itemId: null, itemCode: null, bindingId: null, repository: null, allowedBy: 'Owner', createdAt: at},
]} as unknown as Room;
const html = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element);

it('lists both kinds of allowance with who allowed them and when, each with its own withdraw button', () => {
  const list = html(createElement(Allowances, {room, busy: false, withdraw: () => {}}));
  expect(list).toContain('Only in WEB-7, until it ends'); expect(list).toContain('In every item of this room');
  expect(list.match(/Allowed by Owner, <time dateTime="2026-12-30T10:00:00.000Z">/g)).toHaveLength(3);
  for (const target of ['pnpm test', 'pnpm build', 'test.example.com']) expect(list).toMatch(new RegExp(`aria-label="Withdraw [^"]*${target}`));
  expect(list.match(/can do whatever that code does/g)).toHaveLength(2);
  expect(list).toContain('pnpm build</strong> · example/app'); expect(list).not.toContain('no effect now');
  const other = html(createElement(Allowances, {room: {...room, repositoryBindingId: '00000000-0000-4000-8000-000000000009'}, busy: false, withdraw: () => {}}));
  expect(other.match(/no effect now, because the room uses another repository/g)).toHaveLength(2);
  const asking = html(createElement(Allowances, {room: {...room, authorization: {level: 'balanced', rows: {own_work: 'ask'}}}, busy: false, withdraw: () => {}}));
  expect(asking).toContain('no effect now, because “Work in one’s own branch or copy, and submit it for review” asks you');
  expect(html(createElement(NoRepository))).toMatch(/This room has no repository, so no agent step is allowed by rule and each one asks you\. <a href="#room-repository">Choose the repository<\/a>/);
});
it('offers each exact command on the goal page by itself, with the warning, and says why others ask', () => {
  const list = (r: Room | null) => html(createElement(ExpectedCommandList, {room: r, commands: ['pnpm test', 'pnpm build', 'pnpm lint', 'yarn build'], busy: false, allow: () => {}}));
  const page = list({...room, exceptions: room.exceptions.filter(e => e.id !== 'e2')});
  expect(page).toContain('aria-label="Allow pnpm build in this room"'); expect(page).toContain('aria-label="Allow yarn build in this room"');
  // An allowance for one item does not count for the room.
  expect(page).toContain('aria-label="Allow pnpm test in this room"');
  expect(page).toContain('Synauta cannot allow this command by rule, so it asks each time.');
  expect(page).toContain('can do whatever that code does');
  expect(list({...room, exceptions: [room.exceptions[1]!]})).toContain('Allowed in this room.');
  expect(list({...room, repositoryBindingId: null})).not.toContain('<button');
  // After the room changes its repository, a command allowed for the old one is offered again.
  expect(list({...room, repositoryBindingId: '00000000-0000-4000-8000-000000000009', exceptions: [room.exceptions[1]!]})).toContain('aria-label="Allow pnpm build in this room"');
  const asking = list({...room, authorization: {level: 'balanced', rows: {own_work: 'ask'}}} as Room);
  expect(asking).not.toContain('<button'); expect(asking).toContain('Asks each time: “Work in one’s own branch or copy, and submit it for review” is set to ask you.');
});
