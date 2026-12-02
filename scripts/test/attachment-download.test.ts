// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { expect, it } from 'vitest';
import { downloadQueue } from '../../apps/web/src/attachment-download.js';

it('queues eight previews below the server limit and releases slots after errors', async () => {
  const queued = downloadQueue(2); let active = 0; let maximum = 0;
  const result = await Promise.allSettled(Array.from({length:8}, (_, index) => queued(async () => {
    active++; maximum = Math.max(maximum, active);
    try { await new Promise(resolve => setTimeout(resolve, 5)); if (index===2) throw new Error('Synthetic failure'); return index; }
    finally { active--; }
  })));
  expect(maximum).toBe(2); expect(active).toBe(0);
  expect(result.filter(value => value.status==='fulfilled')).toHaveLength(7);
  expect(await queued(async () => 'available')).toBe('available');
});
