// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { createHash, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { PairingAgents, PairingPolled, DeviceRequestView } from '@synauta/contracts';
import type { z } from '@hono/zod-openapi';
import type { RunnerStore } from './runner-store.js';
import { recordRequestPoll, reserveRequestSlot } from './device-requests.js';
import { DomainError } from './errors.js';

type Row = Record<string, unknown>;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const fingerprint = (value: string) => value.slice(0, 16).toUpperCase().match(/.{4}/g)!.join('-');
export class PairingStore {
  constructor(readonly runners: RunnerStore) {}
  get store() { return this.runners.store; }
  private async lock(client: PoolClient) {
    await client.query('SELECT id FROM owners WHERE id=$1 FOR UPDATE', [this.store.ownerId]);
  }
  // A computer that asked to connect. Any signed-in owner may see a waiting
  // request by its id; opening the approval binds it to that owner.
  private async device(client: PoolClient, id: string) {
    const row = (await client.query<Row>('SELECT * FROM device_requests WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!row || row.owner_id && row.owner_id !== this.store.ownerId) throw new DomainError('device_request_not_found', 404);
    return row;
  }
  private async deviceView(client: PoolClient, row: Row) {
    const expired = row.status === 'waiting' && (row.expires_at as Date).getTime() <= Date.now();
    const approval = row.approval_expires_at as Date | null;
    const approvalExpired = approval && approval.getTime() <= Date.now();
    const status = expired || (row.status === 'waiting' && approvalExpired) ? 'expired' : row.status;
    let reconnects: {id: string; name: string} | null = null, reconnectable: {id: string; name: string}[] = [];
    if (!row.runner_id && status === 'approved') {
      reconnects = (await client.query<{id: string; name: string}>('SELECT r.id,r.name FROM agent_pairings p JOIN runners r ON r.id=p.replaces_runner_id WHERE p.id=$1 AND p.owner_id=$2', [row.id, this.store.ownerId])).rows[0] ?? null;
    } else if (!row.runner_id && status === 'waiting') {
      // The owner's disconnected computers this one may take over; the computer's own hint is preselected.
      reconnectable = (await client.query<{id: string; name: string}>("SELECT id,name FROM runners WHERE owner_id=$1 AND status='revoked' ORDER BY name,id LIMIT 50", [this.store.ownerId])).rows;
      if (row.previous_agent) {
        const hinted = (await client.query<{id: string}>("SELECT r.id FROM participant_templates t JOIN runners r ON t.execution_target='runner:'||r.id::text WHERE t.id=$1 AND t.owner_id=$2 AND r.owner_id=$2", [row.previous_agent, this.store.ownerId])).rows[0]?.id;
        reconnects = reconnectable.find(item => item.id === hinted) ?? null;
      }
    }
    return DeviceRequestView.parse({id: row.id, status, approvalExpiresAt: approval?.toISOString() ?? null, expiresAt: (row.expires_at as Date).toISOString(), deviceName: row.device_name,
      agents: row.agents, fingerprint: status === 'expired' ? '' : fingerprint(String(row.credential_hash)), pairingId: status === 'approved' && !row.runner_id ? row.id : null, connectionId: row.runner_id ?? null,
      reconnects, reconnectable: reconnectable.map(({id, name}) => ({id: String(id), name}))});
  }
  async getDevice(id: string) { return this.runners.transaction(async client => this.deviceView(client, await this.device(client, id))); }
  // The terminal polls the durable request. Only an authenticated POST starts its
  // approval window. A second tab sees the same window, even after it expires.
  async openDevice(id: string, renew: boolean) {
    return this.runners.transaction(async client => {
      const row = await this.device(client, id);
      if (row.status !== 'waiting') {
        if (renew) throw new DomainError('device_request_not_pending', 409);
        return this.deviceView(client, row);
      }
      if ((row.expires_at as Date).getTime() <= Date.now()) throw new DomainError('connection_request_expired_run_connect_again', 409);
      if (row.runner_id && !(await client.query("SELECT 1 FROM runners WHERE id=$1 AND owner_id=$2 AND status='active'", [row.runner_id, this.store.ownerId])).rowCount)
        throw new DomainError('connection_not_active', 409);
      const approval = row.approval_expires_at as Date | null;
      if (!approval || (renew && approval.getTime() <= Date.now())) {
        const updated = await client.query<Row>(`UPDATE device_requests SET owner_id=$2,
          approval_expires_at=clock_timestamp()+interval '10 minutes',
          expires_at=greatest(expires_at,clock_timestamp()+interval '10 minutes') WHERE id=$1 RETURNING *`, [id, this.store.ownerId]);
        return this.deviceView(client, updated.rows[0]!);
      }
      return this.deviceView(client, row);
    });
  }
  /**
   * Approves a computer's request, bound to the fingerprint of the credential it
   * generated. `reconnects` names a disconnected computer of this owner that the
   * request takes over, keeping its identity and agents. Approving again is idempotent.
   */
  async approveDevice(id: string, expected: string, reconnects: string | null = null, approvalExpiresAt?: string) {
    return this.runners.transaction(async client => {
      await this.lock(client);
      const row = await this.device(client, id), current = await this.deviceView(client, row);
      if (current.status !== 'waiting' && current.status !== 'approved') throw new DomainError('device_request_not_pending', 409);
      if (current.fingerprint !== expected) throw new DomainError('fingerprint_mismatch', 409);
      if (current.status === 'approved') return current;
      if (!current.approvalExpiresAt || current.approvalExpiresAt !== approvalExpiresAt) throw new DomainError('open_current_approval', 409);
      if (row.runner_id) {
        // An existing connection adds agents: register them on it, nothing else changes.
        if (reconnects) throw new DomainError('invalid_request', 400);
        const runner = (await client.query<{status: string}>('SELECT status FROM runners WHERE id=$1 AND owner_id=$2', [row.runner_id, this.store.ownerId])).rows[0];
        if (runner?.status !== 'active') throw new DomainError('connection_not_active', 409);
        const registrations = [];
        for (const agent of PairingAgents.parse(row.agents)) {
          const instance = (await client.query<{id: string}>("INSERT INTO participant_templates(owner_id,name,kind,adapter,execution_target,provider_ref,model) VALUES($1,$2,'agent','external-agent',$3,'external','user-owned') RETURNING id", [this.store.ownerId, agent.name, 'runner:' + row.runner_id])).rows[0]!;
          registrations.push({...agent, id: instance.id});
        }
        await client.query("UPDATE device_requests SET status='approved',registrations=$2 WHERE id=$1", [id, JSON.stringify(registrations)]);
        return this.deviceView(client, {...row, status: 'approved'});
      }
      if (reconnects && (await client.query<{status: string}>('SELECT status FROM runners WHERE id=$1 AND owner_id=$2 FOR UPDATE', [reconnects, this.store.ownerId])).rows[0]?.status !== 'revoked') throw new DomainError('connection_not_disconnected', 409);
      // The connection record takes the request's id, so the computer's poll finds its registrations.
      await client.query("INSERT INTO agent_pairings(id,owner_id,credential_hash,device_name,agents,status,expires_at,replaces_runner_id) VALUES($1,$2,$3,$4,$5,'review',$6,$7)",
        [id, this.store.ownerId, row.credential_hash, row.device_name, JSON.stringify(row.agents), row.expires_at, reconnects]);
      await client.query("UPDATE device_requests SET status='approved',owner_id=$2 WHERE id=$1", [id, this.store.ownerId]);
      await this.connect(client, id);
      return this.deviceView(client, {...row, status: 'approved', owner_id: this.store.ownerId});
    });
  }
  /** An active connection asks to add agents; the owner approves it like a new computer. */
  async requestAgents(runnerId: string, agents: z.infer<typeof PairingAgents>) {
    return this.runners.transaction(async client => {
      await this.lock(client);
      const runner = (await client.query<{name: string}>("SELECT name FROM runners WHERE id=$1 AND owner_id=$2 AND status='active'", [runnerId, this.store.ownerId])).rows[0];
      if (!runner) throw new DomainError('unauthorized', 401);
      await reserveRequestSlot(client, runnerId);
      // The request has its own random fingerprint so the terminal and the browser can be compared.
      const hash = digest(randomBytes(32).toString('hex'));
      const row = (await client.query<Row>("INSERT INTO device_requests(credential_hash,device_name,agents,owner_id,runner_id,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '24 hours') RETURNING *", [hash, runner.name, JSON.stringify(agents), this.store.ownerId, runnerId])).rows[0]!;
      return {id: String(row.id), expiresAt: (row.expires_at as Date).toISOString(), fingerprint: fingerprint(hash)};
    });
  }
  async pollAgents(runnerId: string, id: string) {
    const row = (await this.store.pool.query<Row>('SELECT * FROM device_requests WHERE id=$1 AND runner_id=$2 AND owner_id=$3', [id, runnerId, this.store.ownerId])).rows[0];
    if (!row) throw new DomainError('device_request_not_found', 404);
    const expired = row.status === 'waiting' && (row.expires_at as Date).getTime() <= Date.now();
    const status = expired ? 'expired' : row.status as 'waiting' | 'approved' | 'rejected';
    if (status === 'waiting') await recordRequestPoll(this.store.pool, id);
    return PairingPolled.parse({status, runnerId: status === 'approved' ? runnerId : null, registrations: status === 'approved' ? row.registrations : []});
  }
  async rejectDevice(id: string) {
    return this.runners.transaction(async client => {
      const row = await this.device(client, id);
      if (row.status === 'approved') throw new DomainError('pairing_already_approved', 409);
      await client.query("UPDATE device_requests SET status='rejected' WHERE id=$1", [id]);
      return this.deviceView(client, {...row, status: 'rejected'});
    });
  }
  // Creates the connection of an approved request, or reconnects the disconnected one it replaces.
  private async connect(client: PoolClient, id: string) {
    const row = (await client.query<Row>('SELECT p.*,o.status AS replaces_status FROM agent_pairings p LEFT JOIN runners o ON o.id=p.replaces_runner_id AND o.owner_id=p.owner_id WHERE p.id=$1 AND p.owner_id=$2 FOR UPDATE OF p', [id, this.store.ownerId])).rows[0]!;
    const takeover = row.replaces_runner_id ? String(row.replaces_runner_id) : null;
    if (takeover && row.replaces_status !== 'revoked') throw new DomainError('connection_not_disconnected', 409);
    // Reconnecting a disconnected connection keeps its identity, name and
    // agents, so rooms that include those agents keep working.
    const runner = takeover
      ? (await client.query<{id: string}>("UPDATE runners SET status='active',credential_hash=$3,previous_hash=NULL,previous_until=NULL,rotated_at=now(),last_heartbeat=NULL,software=NULL,instances='[]',accepting_work=true WHERE id=$1 AND owner_id=$2 RETURNING id", [takeover, this.store.ownerId, row.credential_hash])).rows[0]!
      : (await client.query<{id: string}>('INSERT INTO runners(owner_id,name,credential_hash) VALUES($1,$2,$3) RETURNING id', [this.store.ownerId, row.device_name, row.credential_hash])).rows[0]!;
    const existing = takeover ? await this.previousAgents(client, takeover) : [];
    const registrations = [];
    for (const agent of PairingAgents.parse(row.agents)) {
      // Saved setups reuse instance IDs within this owner-approved takeover.
      // Older setups match by kind and name. Registrations echo the
      // claimed names, which connectors verify; the agent keeps its own.
      const match = existing.find(old => !old.used && old.kind === agent.kind && old.id === agent.localId)
        ?? existing.find(old => !old.used && old.kind === agent.kind && old.name === agent.name) ?? existing.find(old => !old.used && old.kind === agent.kind);
      if (match) { match.used = true; await client.query('UPDATE participant_templates SET enabled=true,reply_check=NULL WHERE id=$1', [match.id]); registrations.push({...agent, id: match.id}); continue; }
      const instance = (await client.query<{id: string}>("INSERT INTO participant_templates(owner_id,name,kind,adapter,execution_target,provider_ref,model) VALUES($1,$2,'agent','external-agent',$3,'external','user-owned') RETURNING id", [this.store.ownerId, agent.name, 'runner:' + runner.id])).rows[0]!;
      registrations.push({...agent, id: instance.id});
    }
    const retired = existing.filter(old => !old.used).map(old => old.id);
    if (retired.length) await client.query('UPDATE participant_templates SET enabled=false WHERE id=ANY($1::uuid[])', [retired]);
    await client.query("UPDATE agent_pairings SET status='approved',runner_id=$2,registrations=$3 WHERE id=$1", [id, runner.id, JSON.stringify(registrations)]);
  }
  // Agents of a connection with the kind each was registered as: when it connected, or added later.
  private async previousAgents(client: PoolClient, runnerId: string) {
    const kinds = new Map<string, string>();
    for (const {registrations} of (await client.query<{registrations: {id: string; kind: string}[]}>(
      `SELECT registrations,created_at FROM agent_pairings WHERE runner_id=$1 AND owner_id=$2 AND status='approved'
       UNION ALL SELECT registrations,created_at FROM device_requests WHERE runner_id=$1 AND owner_id=$2 AND status='approved' ORDER BY created_at`, [runnerId, this.store.ownerId])).rows)
      for (const registration of registrations) kinds.set(registration.id, registration.kind);
    const templates = (await client.query<{id: string; name: string}>("SELECT id,name FROM participant_templates WHERE owner_id=$1 AND execution_target=$2 AND adapter='external-agent' ORDER BY name,id", [this.store.ownerId, 'runner:' + runnerId])).rows;
    return templates.map(template => ({...template, kind: kinds.get(template.id) ?? 'custom', used: false}));
  }
}
