// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it, vi } from 'vitest';
import { Lease } from '../broker/src/lease.js';

function fixture() {
  let now = 0, jump = 0;
  const stop = vi.fn();
  const gate = new Lease(stop, {mono: () => now, wall: () => now + jump});
  const tick = (time: number) => {
    now = time;
    const {viewer, service} = gate.issue();
    gate.foreground(viewer);
    gate.authorized(service);
    gate.beforeDelivery();
  };
  return {gate, stop, tick, at(time: number, drift = 0) { now = time; jump = drift; }};
}
it('requires distinct foreground and service proof and expires both from issuance', () => {
  for (const missing of ['service', 'viewer', 'neither']) {
    const {gate, at, stop} = fixture();
    const {service, viewer} = gate.issue();
    expect(service).not.toBe(viewer);
    at(2999);
    if (missing !== 'service') gate.authorized(service);
    if (missing !== 'viewer') gate.foreground(viewer);
    if (missing === 'neither') gate.beforeDelivery();
    at(3000);
    expect(() => gate.beforeDelivery()).toThrow();
    expect(() => gate.authorized(service)).toThrow();
    expect(stop).toHaveBeenCalledOnce();
  }
});
it('denies replay, late proof, the other leg, an early challenge and clock discontinuity', () => {
  for (const mode of ['replay','late','swap','early','jump','reverse']) {
    const {gate, at, stop} = fixture();
    const c = gate.issue();
    gate.foreground(c.viewer);
    if (mode === 'late') at(3000);
    if (mode === 'jump') at(20, 4000);
    if (mode === 'reverse') at(-1);
    expect(() => {
      if (mode === 'early') { gate.authorized(c.service); gate.issue(); }
      else if (mode === 'replay') gate.foreground(c.viewer);
      else gate.authorized(mode === 'swap' ? c.viewer : c.service);
    }).toThrow();
    expect(stop).toHaveBeenCalledOnce();
  }
});
it('warns before input idle and total expiry, even with continuous frames and dual renewals', () => {
  for (const input of [false, true]) {
    const {gate, tick, at} = fixture();
    const end = input ? 600000 : 120000;
    for (let t = 0; t < end; t += 1000) {
      tick(t);
      if (input) gate.acceptedInput();
      expect(gate.warning()).toBe(t < end - 30000 ? null : input ? 'hard' : 'idle');
    }
    at(end);
    expect(() => gate.beforeDelivery()).toThrow();
  }
});
