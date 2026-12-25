// SPDX-License-Identifier: AGPL-3.0-only
import {RUNNER_POLICY, RUNNER_UPGRADE, RunnerSoftware, runnerCompatibility} from '@synauta/contracts';
import type {Pool, PoolClient} from 'pg';
import {DomainError} from './errors.js';

export function unsupportedRunner() {
  return new DomainError('runner_unsupported',409,{
    minimumVersion:RUNNER_POLICY.minimumVersion, protocol:RUNNER_POLICY.protocol, message:RUNNER_UPGRADE,
  });
}

// Rows may predate enforcement. Never renew a lease or replay a claim on the
// strength of a credential alone, even during a rolling server upgrade.
export function requireRegisteredSoftware(value:unknown) {
  const report=RunnerSoftware.safeParse(value);
  if(!report.success || runnerCompatibility(report.data).status==='unsupported') throw unsupportedRunner();
}

/** Only active, previously registered or refused connectors. SQL NULL means no registration yet.
 * A refusal stores JSON null. Recompute on read so a successful registration clears the warning. */
export async function upgradesFor(db: Pool | PoolClient, owner: string, participants: string[]) {
  const upgrades = new Map<string, string>();
  if (!participants.length) return upgrades;
  const {rows} = await db.query(`SELECT p.id, r.name, r.software FROM room_participants p
    JOIN participant_templates t ON t.id=p.template_id
    JOIN runners r ON 'runner:'||r.id::text=t.execution_target
    WHERE p.id=ANY($1::uuid[]) AND r.owner_id=$2 AND r.status='active' AND r.software IS NOT NULL`, [participants, owner]);
  for (const row of rows) {
    const software = RunnerSoftware.safeParse(row.software);
    if (runnerCompatibility(software.data).status === 'unsupported') upgrades.set(row.id, row.name);
  }
  return upgrades;
}
