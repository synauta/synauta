// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RoomDelegation, RoomPatch } from '@synauta/contracts';
import { DelegationField, GrantField, delegationLabel, decisionDetail } from '../src/delegation.js';

it('shows all effective room rules and keeps individual choices across the master switch', () => {
  const render = (enabled: boolean) => renderToStaticMarkup(createElement(DelegationField, {
    value: RoomDelegation.parse({enabled, retryFailure: false}), change: () => {},
  }));
  expect(render(false).match(/· Off/g)).toHaveLength(8);
  expect(render(true).match(/· On/g)).toHaveLength(7);
  expect(render(true)).toContain('Retry a failed turn · Off');
  expect(render(true)).toContain('Integrate into a non-production destination');
  expect(render(true)).not.toMatch(/branch|pull request|merge|commit|into next/i);
  expect(render(true)).toContain('production and irreversible actions');
  expect(render(true)).toContain('You still decide plans, milestones');
  expect(RoomPatch.safeParse({delegation: {publish: true}}).success).toBe(false);
});

it('shows only the changes to limits and the integration destination in history', () => {
  expect(decisionDetail({before: {turns: 2, rounds: 1}, after: {turns: 3, rounds: 1}})).toBe(' · Turns 2 → 3');
  expect(decisionDetail({target: {repository: 'example/app', branch: 'next'}})).toBe(' · example/app → next');
});

it('shows the grant scope and excludes unsafe actions and sensitive history text', () => {
  const grant = {repository: 'example/app', base: 'next' as const, actions: ['pushBranch' as const]};
  const html = renderToStaticMarkup(createElement(GrantField, {value: [grant], enabled: true, integrate: false, change: () => {}}));
  expect(html).toContain('example/app');
  expect(html).toContain('Revoke approvals');
  expect(html).toContain('Integration approvals are inactive');
  for (const patch of [{base: 'main'}, {base: 'production'}, {repository: '*'}, ...['spend', 'provision', 'contact', 'delete', 'publish', 'deploy'].map(action => ({actions: [action]}))])
    expect(RoomPatch.safeParse({standingGrants: [{...grant, ...patch}]}).success).toBe(false);
  expect(delegationLabel('standingApproval')).toBe('Standing approval');
  expect(decisionDetail({description: 'Permission confirmed to push the item branch'})).toContain('push');
  expect(decisionDetail({names: ['Preview', 'token=examplevalue']})).toBe(' · Preview, token=[redacted]');
});
