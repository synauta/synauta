// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { profile } from './profile.js';

type Indicator = {owner: string; label: string; warning: 'idle' | 'hard' | null};
type Clock = {mono(): number; wall(): number};
const clock: Clock = {mono: () => performance.now(), wall: Date.now};
const denied = () => Error('browser unavailable');

// A single epoch. Neither transport can answer the other transport's nonce.
// All deadlines are measured here, including time spent awaiting a response.
export class Lease {
  #start: number;
  #last: number;
  #wall: number;
  #input: number;
  #issued = -Infinity;
  #service = '';
  #viewer = '';
  #serviceUntil = 0;
  #viewerUntil = 0;
  #ended = false;
  constructor(private readonly stop: () => void, private readonly time: Clock = clock) {
    this.#input = this.#last = this.#start = time.mono();
    this.#wall = time.wall();
  }
  #check(valid: boolean): asserts valid {
    if (!valid || this.#ended) {
      if (!this.#ended) { this.#ended = true; this.stop(); }
      throw denied();
    }
  }
  check() {
    const now = this.time.mono(), wall = this.time.wall();
    this.#check(now >= this.#last && wall >= this.#wall && Math.abs(wall - this.#wall - (now - this.#last)) < 500 &&
      now < this.#start + 600000 && now < this.#input + 120000 &&
      now < (this.#serviceUntil || this.#start + 3000) && now < (this.#viewerUntil || this.#start + 3000));
    this.#last = now;
    this.#wall = wall;
    return now;
  }
  issue() {
    const now = this.check();
    this.#check(!this.#viewer && !this.#service && now - this.#issued >= 900);
    this.#issued = now;
    this.#viewer = randomUUID();
    this.#service = randomUUID();
    return {viewer: this.#viewer, service: this.#service};
  }
  foreground(nonce: string) {
    this.check();
    this.#check(!!nonce && nonce === this.#viewer);
    this.#viewer = '';
    this.#viewerUntil = this.#issued + 3000;
  }
  authorized(nonce: string) {
    this.check();
    this.#check(!!nonce && nonce === this.#service);
    this.#service = '';
    this.#serviceUntil = this.#issued + 3000;
  }
  beforeDelivery() {
    const now = this.check();
    this.#check(this.#serviceUntil > now && this.#viewerUntil > now);
  }
  acceptedInput() { this.beforeDelivery(); this.#input = this.#last; }
  warning() {
    const now = this.check();
    return now >= this.#start + 570000 ? 'hard' : now >= this.#input + 90000 ? 'idle' : null;
  }
}

const scope = z.strictObject({connection: z.uuid(), instance: z.uuid(), room: z.uuid(), seat: z.uuid(), question: z.uuid().nullable()});
const pin = z.string().regex(/^[a-f0-9]{64}$/);
const grant = scope.extend({protocol: z.literal('synauta-live/1'), lease: z.uuid(), profile: z.uuid(), tab: z.uuid(),
  viewer: pin, broker: pin, session: pin, pin, revision: z.uuid(), generation: z.string(), owner: z.uuid()});
const identity = z.strictObject({owner: z.uuid(), label: z.string().min(1).max(100)});
const command = z.discriminatedUnion('type', [
  z.strictObject({type: z.literal('enroll'), nonce: z.uuid()}),
  z.strictObject({type: z.literal('target'), lease: z.uuid(), scope}),
  z.strictObject({type: z.literal('fence'), binding: z.string().max(4096)}),
  z.strictObject({type: z.literal('prove'), lease: z.uuid(), binding: z.string()}),
  z.strictObject({type: z.literal('challenge'), lease: z.uuid()}),
  z.strictObject({type: z.literal('authorize'), lease: z.uuid(), challenge: z.uuid(), identity}),
  z.strictObject({type: z.literal('discard'), lease: z.uuid()}),
  z.strictObject({type: z.literal('stop'), lease: z.uuid()})
]);

// Implemented only by the isolated inner endpoint. prove completes the pinned
// mutual handshake and protected binding comparison before returning.
export interface Inner {
  fingerprint: string;
  prove(binding: string): Promise<boolean>;
  foreground(challenge: string): Promise<string>;
  warning(reason: Indicator['warning']): void;
  close(): void;
}
type Assignment = {connection: string; instance: string; room: string; profile: string; tab: string};
type Environment = {
  permitted(): boolean;
  targets(): Assignment[];
  create(): Inner;
  indicator(value: Indicator | null): void;
  pin: string; generation: string; nonce: string;
};

// One protected profile, one direct channel. A stopped profile stays fenced.
export function brokerControl(control: ReturnType<typeof profile>['control'], env: Environment) {
  let offer: {lease: string; where: z.infer<typeof scope>; target: Assignment; inner: Inner} | undefined;
  let token: object | undefined, binding: string | undefined, lease: Lease | undefined;
  let timer: NodeJS.Timeout | undefined;
  let expired: string | undefined;
  function stop() {
    clearTimeout(timer);
    timer = undefined;
    lease = undefined;
    token = undefined;
    binding = undefined;
    const old = offer;
    offer = undefined;
    if (old && control.state() !== 'available') control.stop();
    try { old?.inner.close(); } finally { env.indicator(null); }
  }
  function check(valid: unknown): asserts valid {
    if (!valid) throw denied();
  }
  function target(t: z.infer<typeof scope>) {
    const all = env.targets();
    const one = all[0];
    check(env.permitted() && all.length === 1 && one && one.room === t.room &&
      one.connection === t.connection && one.instance === t.instance);
    return one;
  }
  function current() {
    check(offer && JSON.stringify(target(offer.where)) === JSON.stringify(offer.target));
    return offer;
  }
  function beforeDelivery() {
    try {
      current();
      check(lease && control.state() === 'fenced');
      lease.beforeDelivery();
    } catch { stop(); throw denied(); }
  }
  async function receive(message: unknown) {
    const c = command.parse(message);
    check(env.permitted());
    if (c.type === 'enroll') return c.nonce === env.nonce;
    if (c.type === 'stop') {
      if (offer?.lease === c.lease) stop();
      return true;
    }
    if (c.type === 'target') {
      if (offer || control.state() !== 'available') return false;
      const t = target(c.scope);
      offer = {lease: c.lease, where: c.scope, target: {...t}, inner: env.create()};
      timer = setTimeout(stop, 30000);
      return {profile: t.profile, tab: t.tab, broker: offer.inner.fingerprint, capable: true, permitted: true, unique: true};
    }
    if (c.type === 'challenge' && expired === c.lease) return 'expired';
    const a = current();
    if (c.type === 'fence') {
      const b = grant.parse(JSON.parse(c.binding));
      check(!binding && b.lease === a.lease && b.pin === env.pin && b.generation === env.generation &&
        b.broker === a.inner.fingerprint && b.tab === a.target.tab && b.profile === a.target.profile &&
        Object.entries(a.where).every(([k, v]) => b[k as keyof typeof a.where] === v));
      binding = c.binding;
      token = await control.acquire(a.where);
      check(current() === a);
      return true;
    }
    check(c.lease === a.lease && token && binding);
    if (c.type === 'prove') {
      check(!lease && binding === c.binding && await a.inner.prove(binding) === true && current() === a);
      await control.renew(token);
      check(current() === a);
      clearTimeout(timer);
      lease = new Lease(() => { expired = a.lease; stop(); });
      timer = setInterval(() => {
        try { current(); lease?.check(); } catch { stop(); }
      }, 100);
      return true;
    }
    check(lease);
    if (c.type === 'discard') {
      beforeDelivery();
      const held = token;
      stop();
      await control.discard(held);
      return true;
    }
    if (c.type === 'challenge') {
      const challenge = lease.issue();
      await control.renew(token);
      const response = await a.inner.foreground(challenge.viewer);
      check(current() === a);
      lease.foreground(response);
      return challenge.service;
    }
    check(c.identity.owner === JSON.parse(binding).owner);
    lease.authorized(c.challenge);
    beforeDelivery();
    const warning = lease.warning();
    a.inner.warning(warning);
    env.indicator({...c.identity, warning});
    return true;
  }
  return {stop, beforeDelivery, acceptedInput() { beforeDelivery(); lease!.acceptedInput(); },
    async receive(message: unknown) {
      try { return await receive(message); }
      catch { stop(); throw denied(); }
    }};
}
