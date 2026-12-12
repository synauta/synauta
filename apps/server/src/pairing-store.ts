// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { createHash, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { PairingClaim, PairingView, PairingPolled, DeviceRequestView } from '@synauta/contracts';
import type { z } from '@hono/zod-openapi';
import type { RunnerStore } from './runner-store.js';
import { DomainError } from './errors.js';

type Row = Record<string, unknown>;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const fingerprint = (value: string) => value.slice(0, 16).toUpperCase().match(/.{4}/g)!.join('-');
function view(row: Row) {
  const expired = (row.expires_at as Date).getTime() <= Date.now();
  const disconnected = row.status === 'approved' && (row.runner_status !== 'active' || row.runner_hash !== row.credential_hash);
  return PairingView.parse({id: row.id, roomId: row.room_id, status: disconnected ? 'disconnected' : expired && row.status !== 'approved' && row.status !== 'rejected' ? 'expired' : row.status,
    expiresAt: (row.expires_at as Date).toISOString(), deviceName: row.device_name, agents: row.agents,
    fingerprint: row.credential_hash ? fingerprint(String(row.credential_hash)) : null, runnerId: row.runner_id, registrations: row.registrations,
    replaces: row.replaces_runner_id ? {id: row.replaces_runner_id, name: row.replaces_name} : null});
}
export class PairingStore {
  constructor(readonly runners: RunnerStore) {}
  get store() { return this.runners.store; }
  private async lock(client: PoolClient) {
    await client.query('SELECT id FROM owners WHERE id=$1 FOR UPDATE', [this.store.ownerId]);
  }
  private async row(client: PoolClient, id: string) {
    const row = (await client.query<Row>('SELECT p.*,r.status AS runner_status,r.credential_hash AS runner_hash,o.name AS replaces_name,o.status AS replaces_status FROM agent_pairings p LEFT JOIN runners r ON r.id=p.runner_id LEFT JOIN runners o ON o.id=p.replaces_runner_id WHERE p.id=$1 AND p.owner_id=$2 FOR UPDATE OF p', [id, this.store.ownerId])).rows[0];
    if (!row) throw new DomainError('pairing_not_found', 404);
    return row;
  }
  async create(roomId: string | null, replacesRunnerId: string | null = null) {
    return this.runners.transaction(async client => {
      await this.lock(client);
      if (replacesRunnerId && (await client.query<{status: string}>('SELECT status FROM runners WHERE id=$1 AND owner_id=$2', [replacesRunnerId, this.store.ownerId])).rows[0]?.status !== 'revoked') throw new DomainError('connection_not_disconnected', 409);
      if (roomId && !(await client.query("SELECT id FROM rooms WHERE id=$1 AND owner_id=$2 AND status='active'", [roomId, this.store.ownerId])).rowCount) throw new DomainError('room_not_found', 404);
      await client.query("DELETE FROM agent_pairings WHERE owner_id=$1 AND expires_at < now()-interval '24 hours'", [this.store.ownerId]);
      if (Number((await client.query("SELECT count(*) FROM agent_pairings WHERE owner_id=$1 AND status IN ('waiting','review') AND expires_at>now()", [this.store.ownerId])).rows[0].count) >= 20) throw new DomainError('pairing_limit', 429);
      const code = randomBytes(6).toString('hex').toUpperCase().match(/.{4}/g)!.join('-');
      const row = (await client.query<Row>("INSERT INTO agent_pairings(owner_id,room_id,code_hash,expires_at,replaces_runner_id) VALUES($1,$2,$3,now()+interval '10 minutes',$4) RETURNING *", [this.store.ownerId, roomId, digest(code), replacesRunnerId])).rows[0]!;
      return {id: String(row.id), code, expiresAt: (row.expires_at as Date).toISOString()};
    });
  }
  async get(id: string) { return this.runners.transaction(async client => view(await this.row(client, id))); }
  async claim(input: z.infer<typeof PairingClaim>, request?: Request) {
    return this.runners.transaction(async client => {
      await this.lock(client);
      const row = (await client.query<Row>('SELECT * FROM agent_pairings WHERE owner_id=$1 AND code_hash=$2 FOR UPDATE', [this.store.ownerId, digest(input.code)])).rows[0];
      if (!row) throw new DomainError('pairing_not_found', 404);
      const expired = (row.expires_at as Date).getTime() <= Date.now();
      const token = request?.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
      const recovery = row.status === 'approved' && (row.expires_at as Date).getTime() + 24*3600*1000 > Date.now() && token && digest(token) === row.credential_hash;
      if (expired && !recovery || row.status === 'rejected') throw new DomainError('pairing_expired', 409);
      if (row.credential_hash) {
        const agents = PairingClaim.shape.agents.parse(row.agents);
        if (row.credential_hash !== input.credentialHash || row.device_name !== input.deviceName || JSON.stringify(agents) !== JSON.stringify(input.agents)) throw new DomainError('pairing_already_claimed', 409);
      } else {
        const reused = await client.query('SELECT id FROM runners WHERE credential_hash=$1 OR previous_hash=$1 UNION ALL SELECT id FROM agent_pairings WHERE credential_hash=$1 UNION ALL SELECT id FROM device_requests WHERE credential_hash=$1', [input.credentialHash]);
        if (reused.rowCount) throw new DomainError('credential_already_used', 409);
        await client.query("UPDATE agent_pairings SET credential_hash=$2,device_name=$3,agents=$4,status='review' WHERE id=$1", [row.id, input.credentialHash, input.deviceName, JSON.stringify(input.agents)]);
      }
      return {id: String(row.id), expiresAt: (row.expires_at as Date).toISOString(), fingerprint: fingerprint(input.credentialHash)};
    });
  }
  async approve(id: string, expected: string) {
    return this.runners.transaction(async client => { await this.lock(client); return this.approveIn(client, id, expected); });
  }
  // A computer that asked to connect without a code. Any signed-in owner may
  // see a waiting request by its id; once approved it belongs to that owner.
  private async device(client: PoolClient, id: string) {
    const row = (await client.query<Row>('SELECT * FROM device_requests WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!row || row.owner_id && row.owner_id !== this.store.ownerId) throw new DomainError('device_request_not_found', 404);
    return row;
  }
  private deviceView(row: Row) {
    const expired = row.status === 'waiting' && (row.expires_at as Date).getTime() <= Date.now();
    return DeviceRequestView.parse({id: row.id, status: expired ? 'expired' : row.status, expiresAt: (row.expires_at as Date).toISOString(), deviceName: row.device_name,
      agents: row.agents, fingerprint: fingerprint(String(row.credential_hash)), pairingId: row.status === 'approved' && !row.runner_id ? row.id : null, connectionId: row.runner_id ?? null});
  }
  async getDevice(id: string) { return this.runners.transaction(async client => this.deviceView(await this.device(client, id))); }
  async approveDevice(id: string, expected: string) {
    return this.runners.transaction(async client => {
      await this.lock(client);
      const row = await this.device(client, id), current = this.deviceView(row);
      if (current.fingerprint !== expected) throw new DomainError('fingerprint_mismatch', 409);
      if (current.status === 'approved') return current;
      if (current.status !== 'waiting') throw new DomainError('device_request_not_pending', 409);
      if (row.runner_id) {
        // An existing connection adds agents: register them on it, nothing else changes.
        const runner = (await client.query<{status: string}>('SELECT status FROM runners WHERE id=$1 AND owner_id=$2', [row.runner_id, this.store.ownerId])).rows[0];
        if (runner?.status !== 'active') throw new DomainError('connection_not_active', 409);
        const registrations = [];
        for (const agent of PairingClaim.shape.agents.parse(row.agents)) {
          const instance = (await client.query<{id: string}>("INSERT INTO participant_templates(owner_id,name,kind,adapter,execution_target,provider_ref,model) VALUES($1,$2,'agent','external-agent',$3,'external','user-owned') RETURNING id", [this.store.ownerId, agent.name, 'runner:' + row.runner_id])).rows[0]!;
          registrations.push({...agent, id: instance.id});
        }
        await client.query("UPDATE device_requests SET status='approved',registrations=$2 WHERE id=$1", [id, JSON.stringify(registrations)]);
        return this.deviceView({...row, status: 'approved'});
      }
      // The pairing takes the request's id, so the computer's poll finds its registrations.
      await client.query("INSERT INTO agent_pairings(id,owner_id,code_hash,credential_hash,device_name,agents,status,expires_at) VALUES($1,$2,$3,$4,$5,$6,'review',$7)",
        [id, this.store.ownerId, digest(randomBytes(32).toString('hex')), row.credential_hash, row.device_name, JSON.stringify(row.agents), row.expires_at]);
      await client.query("UPDATE device_requests SET status='approved',owner_id=$2 WHERE id=$1", [id, this.store.ownerId]);
      await this.approveIn(client, id, expected);
      return this.deviceView({...row, status: 'approved', owner_id: this.store.ownerId});
    });
  }
  /** An active connection asks to add agents; the owner approves it like a new computer. */
  async requestAgents(runnerId: string, agents: z.infer<typeof PairingClaim>['agents']) {
    return this.runners.transaction(async client => {
      await this.lock(client);
      const runner = (await client.query<{name: string}>("SELECT name FROM runners WHERE id=$1 AND owner_id=$2 AND status='active'", [runnerId, this.store.ownerId])).rows[0];
      if (!runner) throw new DomainError('unauthorized', 401);
      if (Number((await client.query("SELECT count(*) FROM device_requests WHERE runner_id=$1 AND status='waiting' AND expires_at>now()", [runnerId])).rows[0].count) >= 5) throw new DomainError('rate_limited', 429);
      // The request has its own random fingerprint so the terminal and the browser can be compared.
      const hash = digest(randomBytes(32).toString('hex'));
      const row = (await client.query<Row>("INSERT INTO device_requests(credential_hash,device_name,agents,owner_id,runner_id,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '10 minutes') RETURNING *", [hash, runner.name, JSON.stringify(agents), this.store.ownerId, runnerId])).rows[0]!;
      return {id: String(row.id), expiresAt: (row.expires_at as Date).toISOString(), fingerprint: fingerprint(hash)};
    });
  }
  async pollAgents(runnerId: string, id: string) {
    const row = (await this.store.pool.query<Row>('SELECT * FROM device_requests WHERE id=$1 AND runner_id=$2 AND owner_id=$3', [id, runnerId, this.store.ownerId])).rows[0];
    if (!row) throw new DomainError('device_request_not_found', 404);
    const current = this.deviceView(row);
    return PairingPolled.parse({status: current.status, runnerId: current.status === 'approved' ? runnerId : null, registrations: current.status === 'approved' ? row.registrations : []});
  }
  async rejectDevice(id: string) {
    return this.runners.transaction(async client => {
      const row = await this.device(client, id);
      if (row.status === 'approved') throw new DomainError('pairing_already_approved', 409);
      await client.query("UPDATE device_requests SET status='rejected' WHERE id=$1", [id]);
      return this.deviceView({...row, status: 'rejected'});
    });
  }
  private async approveIn(client: PoolClient, id: string, expected: string) {
    {
      const row = await this.row(client, id);
      const current = view(row);
      if (current.fingerprint !== expected) throw new DomainError('fingerprint_mismatch', 409);
      if (current.status === 'approved') return current;
      if (current.status !== 'review') throw new DomainError('pairing_not_pending', 409);
      const takeover = row.replaces_runner_id ? String(row.replaces_runner_id) : null;
      if (takeover && row.replaces_status !== 'revoked') throw new DomainError('connection_not_disconnected', 409);
      // Reconnecting a disconnected connection keeps its identity, name and
      // agents, so rooms that include those agents keep working.
      const runner = takeover
        ? (await client.query<{id: string}>("UPDATE runners SET status='active',credential_hash=$3,previous_hash=NULL,previous_until=NULL,rotated_at=now(),last_heartbeat=NULL,software=NULL,instances='[]',accepting_work=true WHERE id=$1 AND owner_id=$2 RETURNING id", [takeover, this.store.ownerId, row.credential_hash])).rows[0]!
        : (await client.query<{id: string}>('INSERT INTO runners(owner_id,name,credential_hash) VALUES($1,$2,$3) RETURNING id', [this.store.ownerId, row.device_name, row.credential_hash])).rows[0]!;
      const existing = takeover ? await this.previousAgents(client, takeover) : [];
      const registrations = [];
      for (const agent of current.agents) {
        // Match by kind, preferring the same name. Registrations echo the
        // claimed names, which older connectors verify; the agent keeps its own.
        const match = existing.find(old => !old.used && old.kind === agent.kind && old.name === agent.name) ?? existing.find(old => !old.used && old.kind === agent.kind);
        if (match) { match.used = true; await client.query('UPDATE participant_templates SET enabled=true WHERE id=$1', [match.id]); registrations.push({...agent, id: match.id}); continue; }
        const instance = (await client.query<{id: string}>("INSERT INTO participant_templates(owner_id,name,kind,adapter,execution_target,provider_ref,model) VALUES($1,$2,'agent','external-agent',$3,'external','user-owned') RETURNING id", [this.store.ownerId, agent.name, 'runner:' + runner.id])).rows[0]!;
        registrations.push({...agent, id: instance.id});
      }
      const retired = existing.filter(old => !old.used).map(old => old.id);
      if (retired.length) await client.query('UPDATE participant_templates SET enabled=false WHERE id=ANY($1::uuid[])', [retired]);
      await client.query("UPDATE agent_pairings SET status='approved',runner_id=$2,registrations=$3 WHERE id=$1", [id, runner.id, JSON.stringify(registrations)]);
      return view(await this.row(client, id));
    }
  }
  // Agents of a connection with the kind each was paired as.
  private async previousAgents(client: PoolClient, runnerId: string) {
    const kinds = new Map<string, string>();
    for (const {registrations} of (await client.query<{registrations: {id: string; kind: string}[]}>("SELECT registrations FROM agent_pairings WHERE runner_id=$1 AND owner_id=$2 AND status='approved' ORDER BY created_at", [runnerId, this.store.ownerId])).rows)
      for (const registration of registrations) kinds.set(registration.id, registration.kind);
    const templates = (await client.query<{id: string; name: string}>("SELECT id,name FROM participant_templates WHERE owner_id=$1 AND execution_target=$2 AND adapter='external-agent' ORDER BY name,id", [this.store.ownerId, 'runner:' + runnerId])).rows;
    return templates.map(template => ({...template, kind: kinds.get(template.id) ?? 'custom', used: false}));
  }
  async reject(id: string) {
    return this.runners.transaction(async client => {
      await this.lock(client);
      const row = await this.row(client, id);
      if (row.status === 'approved') throw new DomainError('pairing_already_approved', 409);
      await client.query("UPDATE agent_pairings SET status='rejected' WHERE id=$1", [id]);
      return view({...row, status: 'rejected'});
    });
  }
  async poll(id: string, request: Request) {
    const token = request.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    if (!token) throw new DomainError('unauthorized', 401);
    return this.runners.transaction(async client => {
      const row = await this.row(client, id);
      if (row.credential_hash !== digest(token) || (row.expires_at as Date).getTime() + 24*3600*1000 <= Date.now()) throw new DomainError('unauthorized', 401);
      const current = view(row);
      return PairingPolled.parse({status: current.status, runnerId: current.status === 'approved' ? current.runnerId : null, registrations: current.status === 'approved' ? current.registrations : []});
    });
  }
}
