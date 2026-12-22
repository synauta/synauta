// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { generation } from './access.js';
import { requireControl } from './direct.js';

type Deliver = (ticket: string) => void;
const digest = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

// The issuer owns these two adapters. Provision sends digests only to the
// relay supervisor. The separate connector control adapter supplies the
// current credential and receives only its forwarding capability.
export class Routes {
  constructor(private readonly pool: Pool,
    private readonly provision: (viewer: string, connector: string, signal: AbortSignal) => Promise<() => void>,
    private readonly channel: (id: string) => {credential: string; deliver: Deliver}) {}
  async issue(connection: string, epoch: string, deliver: Deliver) {
    const channel = this.channel(connection);
    requireControl(/^[a-f0-9]{64}$/.test(channel.credential) && (await this.pool.query(
      `SELECT id FROM runners r WHERE id=$1 AND status='active' AND ${generation}=$2 AND credential_hash=$3`,
      [connection, epoch, digest(channel.credential)])).rowCount === 1);
    const viewer = randomBytes(32), connector = randomBytes(32);
    let release: (() => void) | undefined;
    try {
      const until = performance.now() + 1000;
      const deadline = AbortSignal.timeout(1000);
      release = await this.provision(digest(viewer), digest(connector), deadline);
      requireControl(!deadline.aborted && performance.now() < until);
      deliver(viewer.toString('hex'));
      channel.deliver(connector.toString('hex'));
      return release;
    } catch { release?.(); throw Error('route unavailable'); }
    finally { viewer.fill(0); connector.fill(0); }
  }
}
