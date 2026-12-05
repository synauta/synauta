// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, randomUUID } from 'node:crypto';
import { DecisionExport, DecisionRecord, GovernanceSourceConfig, type GovernanceDecision } from '@synauta/contracts';
import type { PoolClient } from 'pg';
import type { GovernanceStore } from './governance-store.js';
import { decisionView } from './council-store.js';
import { DomainError } from './errors.js';
import { GovernanceSourceError } from './governance-source.js';
import { DecisionWriterError, type DecisionWriterFactory } from './decision-writer.js';
type Row=Record<string,unknown>;
const iso=(value:unknown)=>value instanceof Date?value.toISOString():String(value);
const block=(value:unknown)=>JSON.stringify(value,null,2).split('\n').map(line=>'    '+line).join('\n');
export function renderDecisionRecord(decision:GovernanceDecision,commit:string,reviews:GovernanceDecision[],action:unknown,evidence:unknown) {
  const references=reviews.map(review=>({id:review.id,runId:review.runId,level:review.level,status:review.status,createdAt:review.createdAt,
    sha256:createHash('sha256').update(JSON.stringify(review)).digest('hex'),statementExcerpt:review.statement.slice(0,160),rationaleExcerpt:review.rationale.slice(0,400),dissentCount:review.dissent.length}));
  return `# Synauta decision ${decision.id}\n\nImmutable record snapshot. Planning ratification is not governance activation or permission to execute an external action. Later reviews remain in the application.\n\n## Decision\n\n${block(decision)}\n\n## Governance commit\n\n${block(commit)}\n\n## Peer reviews at export\n\nReview references include bounded excerpts. Each hash covers the UTF-8 JSON.stringify representation of the complete DecisionView at export; full reviews remain available through their decision IDs.\n\n${block(references)}\n\n## Owner action\n\n${block(action)}\n\n## Proposal verification at export\n\n${block(evidence)}\n`;
}
export class DecisionRecordStore {
  constructor(readonly governance:GovernanceStore,readonly writerFactory:DecisionWriterFactory=()=>undefined){}
  get store(){return this.governance.store;}
  private async row(id:string,c:Pick<PoolClient,'query'>=this.store.pool,lock=false) {
    const row=(await c.query<Row>(`SELECT d.*,r.commit_sha,r.source_config FROM governance_decisions d JOIN governance_revisions r ON r.id=d.revision_id WHERE d.id=$1 AND d.owner_id=$2${lock?' FOR UPDATE OF d':''}`,[id,this.store.ownerId])).rows[0];
    if(!row)throw new DomainError('decision_not_found',404);return row;
  }
  private async reviews(id:string,c:Pick<PoolClient,'query'>=this.store.pool) {
    const rows=(await c.query<Row>("SELECT * FROM governance_decisions WHERE owner_id=$1 AND classification_input->>'reviewOf'=$2 ORDER BY created_at,id LIMIT 101",[this.store.ownerId,id])).rows;
    if(rows.length>100)throw new DomainError('decision_reviews_limit',409);return rows.map(decisionView);
  }
  async detail(id:string) {
    const row=await this.row(id),reviews=await this.reviews(id);
    const check=(await this.store.pool.query<Row>('SELECT * FROM decision_proposal_checks WHERE decision_id=$1 AND owner_id=$2',[id,this.store.ownerId])).rows[0];
    const exported=(await this.store.pool.query<Row>('SELECT * FROM decision_exports WHERE decision_id=$1 AND owner_id=$2',[id,this.store.ownerId])).rows[0];
    const writer=this.writerFactory(this.store.ownerId);
    return DecisionRecord.parse({decision:decisionView(row),reviews,proposalCheck:check?{evidence:check.evidence,error:check.error}:null,export:exported?{sha256:exported.sha256,createdAt:iso(exported.created_at),status:exported.status,lastError:exported.last_error,destination:exported.destination}:null,writerConfigured:Boolean(writer),configuredDestination:writer?.destination(id)??null});
  }
  async verifyProposal(id:string) {
    const row=await this.row(id),proposal=decisionView(row).classificationInput.proposal;
    if(!proposal?.pullRequest)throw new DomainError('proposal_reference_missing',409);
    if(!row.source_config)throw new DomainError('proposal_source_evidence_missing',409);
    const config=GovernanceSourceConfig.parse(row.source_config),source=this.governance.sourceFactory(this.store.ownerId,config);
    if(!source?.verifyProposal)throw new DomainError('proposal_verifier_unavailable',409);
    // Reserve before remote IO: no database lock is held during an external request.
    const fence=randomUUID();
    const reserved=await this.store.pool.query(`INSERT INTO decision_proposal_checks(decision_id,owner_id,fence) VALUES ($1,$2,$3) ON CONFLICT(decision_id) DO UPDATE SET checked_at=now(),fence=EXCLUDED.fence WHERE decision_proposal_checks.checked_at<now()-interval '2 minutes' RETURNING decision_id`,[id,this.store.ownerId,fence]);
    if(!reserved.rowCount)throw new DomainError('proposal_check_rate_limited',429);
    let evidence:unknown=null,error:string|null=null;
    try{evidence=await source.verifyProposal(config,proposal);}catch(e){error=e instanceof GovernanceSourceError?e.code:'proposal_verification_failed';}
    await this.store.transaction(async c=>{
      const updated=await c.query('UPDATE decision_proposal_checks SET evidence=$3,error=$4 WHERE decision_id=$1 AND owner_id=$2 AND fence=$5',[id,this.store.ownerId,evidence?JSON.stringify(evidence):null,error,fence]);
      if(updated.rowCount)await c.query("INSERT INTO governance_events(owner_id,revision_id,kind,detail) VALUES ($1,$2,'proposal_checked',$3)",[this.store.ownerId,row.revision_id,JSON.stringify({decisionId:id,evidence,error})]);
    });
    return this.detail(id);
  }
  async export(id:string) {
    return this.store.transaction(async c=>{
      const row=await this.row(id,c,true);
      if(row.status==='pending')throw new DomainError('decision_not_final',409);
      let exported=(await c.query<Row>('SELECT * FROM decision_exports WHERE decision_id=$1 AND owner_id=$2',[id,this.store.ownerId])).rows[0];
      if(!exported){
        const reviews=await this.reviews(id,c);
        const action=(await c.query<Row>('SELECT action,reason,created_at FROM decision_actions WHERE decision_id=$1 AND owner_id=$2',[id,this.store.ownerId])).rows[0]??null;
        const evidence=(await c.query<Row>('SELECT evidence,error FROM decision_proposal_checks WHERE decision_id=$1 AND owner_id=$2',[id,this.store.ownerId])).rows[0]??null;
        const markdown=renderDecisionRecord(decisionView(row),String(row.commit_sha),reviews,action,evidence),sha=createHash('sha256').update(markdown).digest('hex');
        if(Buffer.byteLength(markdown)>1_048_576)throw new DomainError('decision_export_too_large',409);
        exported=(await c.query<Row>('INSERT INTO decision_exports(decision_id,owner_id,markdown,sha256) VALUES ($1,$2,$3,$4) RETURNING *',[id,this.store.ownerId,markdown,sha])).rows[0]!;
      }
      return DecisionExport.parse({filename:`${id}.md`,markdown:exported.markdown,sha256:exported.sha256});
    });
  }
  async publish(id:string,expectedDestination:string) {
    const exported=await this.export(id),writer=this.writerFactory(this.store.ownerId);
    if(!writer)throw new DomainError('decision_writer_not_configured',409);
    const destination=writer.destination(id),fence=randomUUID();
    if(destination!==expectedDestination)throw new DomainError('decision_destination_changed',409);
    const reserved=await this.store.transaction(async c=>{
      const row=(await c.query<Row>('SELECT * FROM decision_exports WHERE decision_id=$1 AND owner_id=$2 FOR UPDATE',[id,this.store.ownerId])).rows[0]!;
      if(row.destination && row.destination!==destination)throw new DomainError('decision_destination_changed',409);
      if(row.status==='sent')return false;
      if(row.reserved_until && new Date(String(row.reserved_until)).getTime()>Date.now())throw new DomainError('decision_projection_busy',409);
      await c.query("UPDATE decision_exports SET destination=$3,status='sending',fence=$4,reserved_until=now()+interval '2 minutes',last_error=NULL WHERE decision_id=$1 AND owner_id=$2",[id,this.store.ownerId,destination,fence]);return true;
    });
    if(reserved){
      let error:string|null=null;
      try{await writer.append(id,exported.markdown);}catch(e){error=e instanceof DecisionWriterError?e.code:'decision_projection_unavailable';}
      await this.store.pool.query("UPDATE decision_exports SET status=$4,last_error=$5,reserved_until=NULL WHERE decision_id=$1 AND owner_id=$2 AND fence=$3",[id,this.store.ownerId,fence,error?'failed':'sent',error]);
    }
    return this.detail(id);
  }
}
