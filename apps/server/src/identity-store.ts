// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import type { OidcConfig } from './auth-config.js';
import type { OidcIdentity } from './oidc.js';
import { DomainError } from './errors.js';

/** Identity is (issuer, subject), never an email address or a display name. */
export class IdentityStore {
  constructor(private readonly pool: Pool, private readonly config: OidcConfig, private readonly bootstrapOwner: string) {}
  async resolve(identity: OidcIdentity) {
    if (identity.issuer !== this.config.issuer) throw new DomainError('authentication_failed', 401);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Serializes first login, capacity checks and the one-time legacy mapping.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('synauta:login-enrollment', 0))");
      const existing = (await client.query<{owner_id: string}>('SELECT owner_id FROM login_identities WHERE issuer=$1 AND subject=$2', [identity.issuer, identity.subject])).rows[0];
      let ownerId = existing?.owner_id;
      if (identity.subject === this.config.bootstrapSubject) {
        if (ownerId && ownerId !== this.bootstrapOwner) throw new DomainError('identity_mapping_conflict', 409);
        const prior = (await client.query<{subject: string}>('SELECT subject FROM login_identities WHERE issuer=$1 AND owner_id=$2', [identity.issuer, this.bootstrapOwner])).rows[0];
        if (prior && prior.subject !== identity.subject) throw new DomainError('identity_mapping_conflict', 409);
      }
      if (!ownerId) {
        const count = Number((await client.query('SELECT count(*) FROM login_identities WHERE owner_id<>$1', [this.bootstrapOwner])).rows[0].count);
        if (identity.subject !== this.config.bootstrapSubject && count >= this.config.maxWorkspaces - 1) throw new DomainError('workspace_limit', 409);
        ownerId = identity.subject === this.config.bootstrapSubject ? this.bootstrapOwner : (await client.query<{id: string}>(
          'INSERT INTO owners(display_name,auth_identity) VALUES($1,$2) RETURNING id',
          [identity.name, 'oidc:' + createHash('sha256').update(JSON.stringify([identity.issuer, identity.subject])).digest('hex')])).rows[0]!.id;
        await client.query('INSERT INTO login_identities(issuer,subject,owner_id) VALUES($1,$2,$3)', [identity.issuer, identity.subject, ownerId]);
      }
      // Take the identity provider's name until the owner picks their own.
      if (identity.name !== 'Workspace owner') await client.query("UPDATE owners SET display_name=$1 WHERE id=$2 AND display_name IN ('Owner','Workspace owner')", [identity.name, ownerId]);
      await client.query('COMMIT');
      return ownerId;
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
}
