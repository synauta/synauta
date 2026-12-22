// SPDX-License-Identifier: AGPL-3.0-only
// One authority per private browser pipe. No connector or room entry point.
export type Operation = 'title' | 'activate';
export interface Adapter {
  fresh(): Promise<void>;
  verify(): Promise<void>;
  run(operation: Operation): Promise<string>;
  discard(): Promise<void>;
}
type Phase = 'quarantine' | 'resetting' | 'available' | 'acquiring' | 'fenced' | 'stopped';
type Binding = {connection: string; instance: string};
type Job = {operation: Operation; resolve(value: string): void; reject(error: Error): void};
const denied = () => new Error('browser unavailable');

// The trusted control endpoint keeps these object identities in process. Never
// deserialize a capability or give the control half to an agent-facing client.
export function profile(adapter: Adapter, binding: Binding, permitted: () => boolean) {
  const {connection, instance} = binding;
  let phase: Phase = 'quarantine';
  let started = false;
  let generation = 0;
  let lease: object = Object.freeze({});
  let handles = new WeakSet<object>();
  let active: Promise<void> | undefined;
  const queue: Job[] = [];

  function fence(next: Phase) {
    phase = next;
    generation++;
    handles = new WeakSet();
    for (const job of queue.splice(0)) job.reject(denied());
  }
  function quarantine() {
    fence('quarantine');
    lease = Object.freeze({});
  }
  function check() {
    try {
      if (permitted() === true) return;
    } catch { /* Unknown protection is a denial. */ }
    quarantine();
    throw denied();
  }
  function validate(epoch: number) {
    if (epoch !== generation) throw denied();
    check();
  }
  function pump() {
    if (active || !queue.length || phase !== 'available') return;
    const job = queue.shift()!;
    const epoch = generation;
    active = (async () => {
      // Yield once so even a synchronous failure sees the active marker.
      await Promise.resolve();
      try {
        validate(epoch);
        let value: string;
        try {
          await adapter.verify();
          if (epoch !== generation) { job.reject(denied()); return; }
          check();
          value = await adapter.run(job.operation);
        } catch { quarantine(); throw denied(); }
        validate(epoch);
        job.resolve(value);
      } catch {
        job.reject(denied());
      }
    })().finally(() => { active = undefined; pump(); });
  }
  function match(target: Binding) {
    if (phase !== 'available' || target.connection !== connection || target.instance !== instance) throw denied();
    check();
  }
  const agent = {
    open(target: Binding) {
      match(target);
      const handle = Object.freeze({});
      handles.add(handle);
      return handle;
    },
    async run(handle: object, operation: Operation) {
      if (!handles.has(handle) || phase !== 'available' || queue.length >= 32 ||
          (operation !== 'title' && operation !== 'activate')) throw denied();
      check();
      return new Promise<string>((resolve, reject) => {
        queue.push({operation, resolve, reject});
        pump();
      });
    }
  };
  const control = {
    state: () => phase,
    quarantine,
    stop() {
      if (phase === 'acquiring' || phase === 'fenced') fence('stopped');
      else if (phase !== 'stopped') quarantine();
    },
    // Local protected operator only. A process restart cannot resurrect a
    // context. fresh() refuses any surviving or unmanaged browser context.
    async initialize() {
      if (started || phase !== 'quarantine' || active) throw denied();
      started = true;
      check();
      fence('resetting');
      const epoch = generation;
      try {
        await adapter.fresh();
        validate(epoch);
        fence('available');
      } catch { quarantine(); throw denied(); }
    },
    async acquire(target: Binding) {
      match(target);
      fence('acquiring');
      const epoch = generation;
      lease = Object.freeze({});
      try {
        await active;
        validate(epoch);
        await adapter.verify();
        validate(epoch);
        // Exclusion only. No viewer, capture, input or live transition.
        phase = 'fenced';
        return lease;
      } catch { quarantine(); throw denied(); }
    },
    async renew(token: object) {
      if (phase !== 'fenced' || token !== lease) throw denied();
      const epoch = generation;
      check();
      try {
        await adapter.verify();
        validate(epoch);
      } catch { quarantine(); throw denied(); }
    },
    async discard(token: object) {
      if (phase !== 'stopped' || token !== lease || active) throw denied();
      check();
      fence('resetting');
      const epoch = generation;
      try {
        await adapter.discard();
        validate(epoch);
        await adapter.fresh();
        validate(epoch);
        lease = Object.freeze({});
        fence('available');
      } catch { quarantine(); throw denied(); }
    }
  };
  return {agent, control};
}
