// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { createWorkspaces } from '../../src/workspaces.js';
import { LocalAttachmentStorage } from '../../src/attachment-storage.js';

it('preserves the actual network peer when forwarding authentication requests', async () => {
  const query = vi.fn();
  const {app} = createWorkspaces({pool: {query} as unknown as Pool, bootstrapOwner: 'synthetic-owner', storage: new LocalAttachmentStorage('/unused-synthetic-storage'), ownerToken: 'a'.repeat(64), publicOrigin: 'https://rooms.example.invalid', ready: async () => {}, loginConfig: {ownerKeyLogin: false}});
  const peer = (remoteAddress: string) => ({incoming: {socket: {remoteAddress}}});
  for (let i = 0; i < 120; i++) expect((await app.request('/auth/methods', {}, peer('192.0.2.1'))).status).toBe(200);
  expect((await app.request('/auth/methods', {}, peer('192.0.2.1'))).status).toBe(429);
  expect((await app.request('/auth/methods', {}, peer('192.0.2.2'))).status).toBe(200);
  expect(query).not.toHaveBeenCalled();
});
