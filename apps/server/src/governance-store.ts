// SPDX-License-Identifier: AGPL-3.0-only
import { GovernanceOverview, GovernanceBundle, GOVERNANCE_TEMPLATE, validateGovernanceDocument, type GovernanceIssue } from '@synauta/contracts';
import type { RoomStore } from './store.js';
import { DomainError } from './errors.js';
import { governanceTightens } from './governance-policy.js';

type Row = Record<string, unknown>;
const iso = (v:unknown) => v instanceof Date ? v.toISOString() : String(v);
export class GovernanceInvalid extends Error {
  constructor(readonly issues:GovernanceIssue[]) { super('governance_invalid'); }
}
/** The owner's rules live in Synauta: each save is a new immutable, numbered revision. */
export class GovernanceStore {
  constructor(readonly store:RoomStore) {}
  async overview() {
    const revision = (await this.store.pool.query<Row>('SELECT r.* FROM workspace_governance g JOIN governance_revisions r ON r.id=g.active_revision_id WHERE g.owner_id=$1',[this.store.ownerId])).rows[0];
    return GovernanceOverview.parse({template:GOVERNANCE_TEMPLATE, revision:revision ? {id:revision.id,number:revision.number,document:revision.document,snapshot:revision.snapshot,activatedAt:iso(revision.activated_at)} : null});
  }
  async save(document:string, expectedRevisionId:string|null) {
    const validation = validateGovernanceDocument(document);
    if (!validation.ok) throw new GovernanceInvalid(validation.issues);
    const snapshot = GovernanceBundle.parse(validation.snapshot);
    await this.store.transaction(async c => {
      await c.query('INSERT INTO workspace_governance(owner_id) VALUES ($1) ON CONFLICT(owner_id) DO NOTHING',[this.store.ownerId]);
      const current = (await c.query<Row>('SELECT g.active_revision_id,r.document FROM workspace_governance g LEFT JOIN governance_revisions r ON r.id=g.active_revision_id WHERE g.owner_id=$1 FOR UPDATE OF g',[this.store.ownerId])).rows[0]!;
      if ((current.active_revision_id ?? null) !== expectedRevisionId) throw new DomainError('governance_changed',409);
      if (current.document === document) return;
      const revision = (await c.query<{id:string;number:number}>(`INSERT INTO governance_revisions(owner_id,number,document,snapshot)
        VALUES ($1,(SELECT coalesce(max(number),0)+1 FROM governance_revisions WHERE owner_id=$1),$2,$3) RETURNING id,number`,[this.store.ownerId,document,JSON.stringify(snapshot)])).rows[0]!;
      // Tighter rules stop Councils that started under looser ones.
      const active=(await c.query<Row>(`SELECT s.task_id,s.room_id,r.snapshot FROM council_sessions s JOIN governance_revisions r ON r.id=s.revision_id JOIN tasks t ON t.id=s.task_id WHERE s.owner_id=$1 AND EXISTS (SELECT 1 FROM tasks family WHERE coalesce(family.root_task_id,family.id)=t.id AND family.active) ORDER BY s.room_id,s.id`,[this.store.ownerId])).rows;
      for(const session of active) {
        if(!governanceTightens(GovernanceBundle.parse(session.snapshot),snapshot))continue;
        const room=await this.store.room(c,String(session.room_id),true);
        await this.store.tasks.cancelTree(c,room,String(session.task_id),'governance_tightened');
        await c.query("INSERT INTO task_events(task_id,type,detail) VALUES ($1,'governance_tightened',$2)",[session.task_id,JSON.stringify({revisionId:revision.id})]);
      }
      await c.query('UPDATE workspace_governance SET active_revision_id=$2 WHERE owner_id=$1',[this.store.ownerId,revision.id]);
      await c.query("INSERT INTO governance_events(owner_id,revision_id,kind,detail) VALUES ($1,$2,'revision_activated',$3)",[this.store.ownerId,revision.id,JSON.stringify({number:revision.number})]);
    });
    return this.overview();
  }
}
