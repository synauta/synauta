// SPDX-License-Identifier: AGPL-3.0-only
import { GovernanceOverview, GovernanceSourceConfig, GovernanceBundle, validateGovernanceFiles, type GovernanceSourceInput } from '@synauta/contracts';
import type { RoomStore } from './store.js';
import { DomainError } from './errors.js';
import { randomUUID } from 'node:crypto';
import { governanceTightens } from './governance-policy.js';
import { GovernanceSourceError, type GovernanceSourceFactory } from './governance-source.js';

type Row = Record<string, unknown>;
const iso = (v:unknown) => v instanceof Date ? v.toISOString() : String(v);
export class GovernanceStore {
  constructor(readonly store:RoomStore, readonly sourceFactory:GovernanceSourceFactory = () => undefined) {}
  async overview() {
    const source = (await this.store.pool.query<Row>('SELECT * FROM governance_sources WHERE owner_id=$1',[this.store.ownerId])).rows[0];
    const revision = source?.active_revision_id ? (await this.store.pool.query<Row>('SELECT * FROM governance_revisions WHERE id=$1 AND owner_id=$2',[source.active_revision_id,this.store.ownerId])).rows[0] : undefined;
    const config = source ? GovernanceSourceConfig.parse(source.config) : null;
    return GovernanceOverview.parse({source:config, revision:revision ? {id:revision.id,commit:revision.commit_sha,mergedBy:revision.merged_by,pullRequest:revision.pull_request,snapshot:revision.snapshot,activatedAt:iso(revision.activated_at)} : null,
      lastCheckedAt:source?.checked_at ? iso(source.checked_at) : null, lastError:source?.last_error ?? null, configured:config ? Boolean(this.sourceFactory(this.store.ownerId,config)) : false});
  }
  async configure(input:GovernanceSourceInput) {
    const config = GovernanceSourceConfig.parse(input);
    if (!this.sourceFactory(this.store.ownerId,config)) throw new DomainError('governance_installation_not_configured',409);
    await this.store.transaction(async c => {
      await c.query(`INSERT INTO governance_sources(owner_id,config) VALUES ($1,$2) ON CONFLICT(owner_id)
        DO UPDATE SET config=EXCLUDED.config,generation=governance_sources.generation+1,poll_after=now(),last_error=NULL`,[this.store.ownerId,JSON.stringify(config)]);
      await c.query("INSERT INTO governance_events(owner_id,kind,detail) VALUES ($1,'source_configured','{}')",[this.store.ownerId]);
    });
    return this.overview();
  }
  async reconcile(force = false) {
    const reserved = await this.store.transaction(async c => {
      const source = (await c.query<Row>('SELECT * FROM governance_sources WHERE owner_id=$1 FOR UPDATE',[this.store.ownerId])).rows[0];
      if (!source) return undefined;
      const now = new Date();
      if (!force && new Date(String(source.poll_after)) > now) return undefined;
      if (force && source.checked_at && now.getTime()-new Date(String(source.checked_at)).getTime() < 5000) throw new DomainError('governance_sync_rate_limited',429);
      source.poll_fence = randomUUID();
      await c.query("UPDATE governance_sources SET poll_after=now()+interval '2 minutes',checked_at=now(),poll_fence=$2 WHERE id=$1",[source.id,source.poll_fence]);
      return source;
    });
    if (!reserved) return this.overview();
    const config = GovernanceSourceConfig.parse(reserved.config);
    try {
      const provider = this.sourceFactory(this.store.ownerId,config);
      if (!provider) throw new GovernanceSourceError('governance_installation_not_configured');
      const candidate = await provider.read(config);
      const validation = validateGovernanceFiles(candidate.files);
      if (!validation.ok) throw new GovernanceSourceError('governance_validation_failed');
      const snapshot = validation.snapshot;
      if (snapshot.charter.workspace !== config.workspace) throw new GovernanceSourceError('governance_workspace_mismatch');
      await this.store.transaction(async c => {
        const current = (await c.query<Row>('SELECT * FROM governance_sources WHERE id=$1 AND owner_id=$2 FOR UPDATE',[reserved.id,this.store.ownerId])).rows[0];
        if (!current || current.generation !== reserved.generation || current.poll_fence !== reserved.poll_fence) throw new GovernanceSourceError('governance_source_changed');
        const found = (await c.query<Row>('SELECT id FROM governance_revisions WHERE source_id=$1 AND generation=$2 AND commit_sha=$3',[current.id,current.generation,candidate.commit])).rows[0];
        if (found) { await c.query('UPDATE governance_sources SET last_error=NULL WHERE id=$1',[current.id]); return; }
        const revision = (await c.query<{id:string}>(`INSERT INTO governance_revisions(owner_id,source_id,generation,commit_sha,merged_by,pull_request,snapshot,source_config)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,[this.store.ownerId,current.id,current.generation,candidate.commit,candidate.mergedBy,candidate.pullRequest,JSON.stringify(GovernanceBundle.parse(snapshot)),JSON.stringify(config)])).rows[0]!;
        const active=(await c.query<Row>(`SELECT s.task_id,s.room_id,r.snapshot FROM council_sessions s JOIN governance_revisions r ON r.id=s.revision_id JOIN tasks t ON t.id=s.task_id WHERE s.owner_id=$1 AND EXISTS (SELECT 1 FROM tasks family WHERE coalesce(family.root_task_id,family.id)=t.id AND family.active) ORDER BY s.room_id,s.id`,[this.store.ownerId])).rows;
        for(const session of active) {
          if(!governanceTightens(GovernanceBundle.parse(session.snapshot),snapshot))continue;
          const room=await this.store.room(c,String(session.room_id),true);
          await this.store.tasks.cancelTree(c,room,String(session.task_id),'governance_tightened');
          await c.query("INSERT INTO task_events(task_id,type,detail) VALUES ($1,'governance_tightened',$2)",[session.task_id,JSON.stringify({revisionId:revision.id})]);
        }
        await c.query('UPDATE governance_sources SET active_revision_id=$2,last_error=NULL WHERE id=$1',[current.id,revision.id]);
        await c.query("INSERT INTO governance_events(owner_id,revision_id,kind,detail) VALUES ($1,$2,'revision_activated',$3)",[this.store.ownerId,revision.id,JSON.stringify({commit:candidate.commit,pullRequest:candidate.pullRequest})]);
      });
    } catch (error) {
      const code = error instanceof GovernanceSourceError ? error.code : 'governance_sync_failed';
      await this.store.transaction(async c => {
        const updated = await c.query('UPDATE governance_sources SET last_error=$3 WHERE id=$1 AND generation=$2 AND owner_id=$4 AND poll_fence=$5 RETURNING id',[reserved.id,reserved.generation,code,this.store.ownerId,reserved.poll_fence]);
        if (updated.rowCount) await c.query("INSERT INTO governance_events(owner_id,kind,detail) VALUES ($1,'revision_rejected',$2)",[this.store.ownerId,JSON.stringify({reason:code})]);
      });
    }
    return this.overview();
  }
}
