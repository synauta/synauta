// SPDX-License-Identifier: AGPL-3.0-only
import { createHmac } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { governanceWebhook } from '../../src/governance-webhook.js';

it('accepts a signed push as a poll hint, never as a governance revision', async () => {
  const query = vi.fn().mockResolvedValue({rowCount: 1});
  const secret = 'synthetic-webhook-secret-at-least-32-characters';
  const handle = governanceWebhook({query} as unknown as Pool, secret);
  const body = JSON.stringify({ref:'refs/heads/main',repository:{full_name:'example/governance'},installation:{id:12}});
  const request = (payload=body, signature=createHmac('sha256',secret).update(body).digest('hex')) => new Request('http://localhost/hooks/github-governance',{method:'POST',headers:{'x-github-event':'push','x-hub-signature-256':`sha256=${signature}`},body:payload});
  expect((await handle(request())).status).toBe(202);
  expect(query).toHaveBeenCalledWith(expect.stringContaining('SET poll_after=LEAST'),['example/governance','12','main']);
  expect(query.mock.calls[0]?.[0]).not.toContain('active_revision_id');
  query.mockClear();
  expect((await handle(request(body+' '))).status).toBe(401);
  expect((await handle(request('x'.repeat(65537)))).status).toBe(413);
  expect(query).not.toHaveBeenCalled();
});
