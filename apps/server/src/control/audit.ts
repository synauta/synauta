// SPDX-License-Identifier: AGPL-3.0-only
import { z } from '@hono/zod-openapi';

// Isolated volatile security service. No database, export, application logger
// or persistent queue. Each mirror expires independently, even when detached.
const outcomes = {
  open: 'requested', denial: 'denied', acquisition: 'watching', revocation: 'revoked',
  expiry: 'timeout', disconnect: 'closed', handback: 'discarded'
} as const;
export type Transition = keyof typeof outcomes;
const subject = z.strictObject({owner: z.uuid(), room: z.uuid(), instance: z.uuid(), correlation: z.uuid()});
export type Subject = z.infer<typeof subject>;
type Entry = Readonly<Subject & {at: number; transition: Transition; outcome: typeof outcomes[Transition]}>;
const week = 7 * 86400000;
export class AuditMirror {
  #events = new Set<Entry>();
  #online = true;
  offline() { this.#online = false; }
  check() {
    if (!this.#online || this.#events.size >= 10000) throw Error('audit unavailable');
  }
  write(ids: Subject, transition: Transition, at: number) {
    this.check();
    if (!Object.hasOwn(outcomes, transition)) throw Error('invalid event');
    const event = Object.freeze({...subject.parse(ids), at, transition, outcome: outcomes[transition]});
    this.#events.add(event);
    setTimeout(() => this.#events.delete(event), Math.max(0, at + week - Date.now())).unref();
  }
  // Keep this capability inside the security service.
  inspect() {
    for (const event of this.#events) if (event.at + week <= Date.now()) this.#events.delete(event);
    return [...this.#events];
  }
}
export class Audit {
  constructor(private readonly primary: AuditMirror, private readonly replica: AuditMirror) {
    if (primary === replica) throw Error('audit unavailable');
  }
  check() { this.primary.check(); this.replica.check(); }
  record(ids: Subject, transition: Transition) {
    this.check();
    const at = Date.now();
    this.primary.write(ids, transition, at);
    this.replica.write(ids, transition, at);
  }
  forOwner(owner: string) { return this.primary.inspect().filter(event => event.owner === owner); }
}
