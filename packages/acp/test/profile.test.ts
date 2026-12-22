// SPDX-License-Identifier: AGPL-3.0-only
import {expect, it, vi} from 'vitest';
import {profile, type Adapter} from '../dist/broker/profile.js';

const binding = {connection: 'one', instance: 'first'};
const unavailable = 'browser unavailable';
function fixture() {
  const allowed = vi.fn(() => true);
  const adapter = {
    fresh: vi.fn(async () => {}),
    verify: vi.fn(async () => {}),
    run: vi.fn(async () => 'synthetic'),
    discard: vi.fn(async () => {})
  } satisfies Adapter;
  return {...profile(adapter, binding, allowed), adapter, allowed};
}

it('reserves the entire profile synchronously, drains work and cancels queued operations', async () => {
  const {agent, control, adapter} = fixture();
  await control.initialize();
  const first = agent.open(binding);
  const second = agent.open(binding);
  let finish!: (value: string) => void;
  let start!: () => void;
  const running = new Promise<void>(resolve => { start = resolve; });
  adapter.run.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; start(); }));
  const inFlight = expect(agent.run(first, 'activate')).rejects.toThrow(unavailable);
  await running;
  const queued = expect(agent.run(second, 'title')).rejects.toThrow(unavailable);
  const winner = control.acquire(binding);
  await queued;
  for (const other of [binding, {...binding, connection: 'two'}, {...binding, instance: 'second'}]) {
    expect(() => agent.open(other)).toThrow(unavailable);
    await expect(control.acquire(other)).rejects.toThrow(unavailable);
  }
  expect(control.state()).toBe('acquiring');
  finish('late');
  await inFlight;
  const lease = await winner;
  expect(control.state()).toBe('fenced');
  await expect(control.renew({...lease})).rejects.toThrow(unavailable);
  await control.renew(lease);
  await expect(control.discard(lease)).rejects.toThrow(unavailable);
  await expect(agent.run(first, 'title')).rejects.toThrow(unavailable);
  await expect(agent.run(second, 'activate')).rejects.toThrow(unavailable);
  control.stop();
  await expect(control.renew(lease)).rejects.toThrow(unavailable);
  await expect(control.discard({})).rejects.toThrow(unavailable);
  expect(() => agent.open(binding)).toThrow(unavailable);
  expect(adapter.run).toHaveBeenCalledTimes(1);
  await control.discard(lease);
  expect(adapter.discard).toHaveBeenCalledOnce();
  expect(adapter.fresh).toHaveBeenCalledTimes(2);
  await expect(agent.run(first, 'title')).rejects.toThrow(unavailable);
  expect(await agent.run(agent.open(binding), 'title')).toEqual('synthetic');
  await control.acquire(binding);
  control.stop();
  await expect(control.discard(lease)).rejects.toThrow(unavailable);
});

it('keeps the fence when an in-flight action fails during acquisition', async () => {
  const {agent, control, adapter} = fixture();
  await control.initialize();
  let acquisition!: Promise<object>;
  adapter.run.mockImplementationOnce(async () => {
    acquisition = control.acquire(binding);
    throw Error('private detail');
  });
  await expect(agent.run(agent.open(binding), 'activate')).rejects.toThrow(unavailable);
  await expect(acquisition).rejects.toThrow(unavailable);
  expect(control.state()).toBe('quarantine');
  await expect(control.initialize()).rejects.toThrow(unavailable);
});

it.each(['acquire', 'renew', 'discard'] as const)('rechecks permission on %s', async stage => {
  const {control, allowed, agent} = fixture();
  await control.initialize();
  const lease = stage === 'acquire' ? undefined : await control.acquire(binding);
  if (stage === 'discard') control.stop();
  allowed.mockReturnValue(false);
  await expect(lease ? control[stage as 'renew' | 'discard'](lease) : control.acquire(binding)).rejects.toThrow(unavailable);
  allowed.mockReturnValue(true);
  expect(control.state()).toBe('quarantine');
  expect(() => agent.open(binding)).toThrow(unavailable);
});

it('does not reopen after Stop during reset or after failed disposal', async () => {
  for (const failure of ['stop', 'error']) {
    const {control, adapter, agent} = fixture();
    await control.initialize();
    const lease = await control.acquire(binding);
    control.stop();
    adapter.discard.mockImplementationOnce(async () => {
      if (failure === 'stop') control.stop();
      else throw Error();
    });
    await expect(control.discard(lease)).rejects.toThrow(unavailable);
    expect(adapter.fresh).toHaveBeenCalledOnce();
    expect(() => agent.open(binding)).toThrow(unavailable);
  }
});

it('starts quarantined, rejects old capabilities and refuses an unverified restart', async () => {
  const old = fixture();
  await old.control.initialize();
  const handle = old.agent.open(binding);
  const token = await old.control.acquire(binding);
  const {agent, control, adapter} = fixture();
  expect(control.state()).toBe('quarantine');
  await expect(agent.run(handle, 'title')).rejects.toThrow(unavailable);
  await expect(control.discard(token)).rejects.toThrow(unavailable);
  adapter.fresh.mockRejectedValueOnce(Error());
  await expect(control.initialize()).rejects.toThrow(unavailable);
  expect(() => agent.open(binding)).toThrow(unavailable);
});
