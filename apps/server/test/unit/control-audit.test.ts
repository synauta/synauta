// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { Audit, AuditMirror } from '../../src/control/audit.js';
import { provision } from '../../src/control/operator.js';

it('only provisions under isolation and clears the temporary key after protected persistence', () => {
  const store = vi.fn();
  expect(() => provision(() => false, store)).toThrow();
  expect(store).not.toHaveBeenCalled();
  expect(provision(() => true, store)).toContain('PUBLIC KEY');
  expect(store.mock.calls[0]![0].every((b: number) => !b)).toBe(true);
});
it('limits audit to a closed schema, restricts owner reads and expires both volatile mirrors after seven days', () => {
  vi.useFakeTimers();
  try {
    const primary = new AuditMirror(), replica = new AuditMirror();
    const audit = new Audit(primary, replica);
    const ids = {room: randomUUID(), owner: randomUUID(), instance: randomUUID(), correlation: randomUUID()};
    for (const type of ['open','denial','acquisition','revocation','disconnect','expiry','handback'] as const)
      audit.record(ids, type);
    const extra = {...ids, url: 'https://example.com'};
    expect(() => audit.record(extra, 'open')).toThrow();
    expect(() => audit.record(ids, 'free text' as 'open')).toThrow();
    expect(audit.forOwner(randomUUID())).toEqual([]);
    expect(audit.forOwner(ids.owner)).toHaveLength(7);
    expect(primary.inspect()).toEqual(replica.inspect());
    expect(primary.inspect()[0]).toEqual({...ids, at: Date.now(), transition: 'open', outcome: 'requested'});
    expect(JSON.stringify(audit)).not.toContain(ids.owner);
    replica.offline();
    expect(() => audit.record(ids, 'open')).toThrow();
    vi.advanceTimersByTime(7 * 86400000 - 1);
    expect(replica.inspect()).toHaveLength(7);
    vi.advanceTimersByTime(1);
    expect(primary.inspect()).toEqual([]);
    expect(replica.inspect()).toEqual([]);
  } finally { vi.useRealTimers(); }
});
