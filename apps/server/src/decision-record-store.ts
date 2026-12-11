// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { DecisionExport, DecisionRecord, type GovernanceDecision } from '@synauta/contracts';
import type { PoolClient } from 'pg';
import type { GovernanceStore } from './governance-store.js';
import { decisionView } from './council-store.js';
import { DomainError } from './errors.js';
type Row=Record<string,unknown>;
const iso=(value:unknown)=>value instanceof Date?value.toISOString():String(value);
const block=(value:unknown)=>JSON.stringify(value,null,2).split('\n').map(line=>'    '+line).join('\n');
export function renderDecisionRecord(decision:GovernanceDecision,revision:number,reviews:GovernanceDecision[],action:unknown) {
  const references=reviews.map(review=>({id:review.id,runId:review.runId,level:review.level,status:review.status,createdAt:review.createdAt,
    sha256:createHash('sha256').update(JSON.stringify(review)).digest('hex'),statementExcerpt:review.statement.slice(0,160),rationaleExcerpt:review.rationale.slice(0,400),dissentCount:review.dissent.length}));
  return `# Synauta decision ${decision.id}\n\nImmutable record snapshot. Planning ratification is not permission to execute an external action. Later reviews remain in the application.\n\n## Decision\n\n${block(decision)}\n\n## Rules version\n\n${block(revision)}\n\n## Peer reviews at export\n\nReview references include bounded excerpts. Each hash covers the UTF-8 JSON.stringify representation of the complete DecisionView at export; full reviews remain available through their decision IDs.\n\n${block(references)}\n\n## Owner action\n\n${block(action)}\n`;
}
export class DecisionRecordStore {
  constructor(readonly governance:GovernanceStore){}
  get store(){return this.governance.store;}
  private async row(id:string,c:Pick<PoolClient,'query'>=this.store.pool,lock=false) {
    const row=(await c.query<Row>(`SELECT d.*,r.number AS revision_number FROM governance_decisions d JOIN governance_revisions r ON r.id=d.revision_id WHERE d.id=$1 AND d.owner_id=$2${lock?' FOR UPDATE OF d':''}`,[id,this.store.ownerId])).rows[0];
    if(!row)throw new DomainError('decision_not_found',404);return row;
  }
  private async reviews(id:string,c:Pick<PoolClient,'query'>=this.store.pool) {
    const rows=(await c.query<Row>("SELECT * FROM governance_decisions WHERE owner_id=$1 AND classification_input->>'reviewOf'=$2 ORDER BY created_at,id LIMIT 101",[this.store.ownerId,id])).rows;
    if(rows.length>100)throw new DomainError('decision_reviews_limit',409);return rows.map(decisionView);
  }
  async detail(id:string) {
    const row=await this.row(id),reviews=await this.reviews(id);
    const exported=(await this.store.pool.query<Row>('SELECT * FROM decision_exports WHERE decision_id=$1 AND owner_id=$2',[id,this.store.ownerId])).rows[0];
    return DecisionRecord.parse({decision:decisionView(row),reviews,export:exported?{sha256:exported.sha256,createdAt:iso(exported.created_at)}:null});
  }
  async export(id:string) {
    return this.store.transaction(async c=>{
      const row=await this.row(id,c,true);
      if(row.status==='pending')throw new DomainError('decision_not_final',409);
      let exported=(await c.query<Row>('SELECT * FROM decision_exports WHERE decision_id=$1 AND owner_id=$2',[id,this.store.ownerId])).rows[0];
      if(!exported){
        const reviews=await this.reviews(id,c);
        const action=(await c.query<Row>('SELECT action,reason,created_at FROM decision_actions WHERE decision_id=$1 AND owner_id=$2',[id,this.store.ownerId])).rows[0]??null;
        const markdown=renderDecisionRecord(decisionView(row),Number(row.revision_number),reviews,action),sha=createHash('sha256').update(markdown).digest('hex');
        if(Buffer.byteLength(markdown)>1_048_576)throw new DomainError('decision_export_too_large',409);
        exported=(await c.query<Row>('INSERT INTO decision_exports(decision_id,owner_id,markdown,sha256) VALUES ($1,$2,$3,$4) RETURNING *',[id,this.store.ownerId,markdown,sha])).rows[0]!;
      }
      return DecisionExport.parse({filename:`${id}.md`,markdown:exported.markdown,sha256:exported.sha256});
    });
  }
}
