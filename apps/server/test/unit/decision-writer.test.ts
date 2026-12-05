// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { GitHubDecisionWriter, loadDecisionWriterFactory } from '../../src/decision-writer.js';
const target={repository:'example/audit',branch:'records',directory:'decisions'};
function fixture(existing?:string,race?:string) {
  const id=randomUUID(),markdown='# Synthetic record\n';let stored=existing;
  const puts:unknown[]=[];
  const fetcher:typeof fetch=async(input,init)=>{
    expect(String(input).startsWith('https://api.github.com/repos/example/audit/contents/decisions/')).toBe(true);
    expect(init?.redirect).toBe('error');
    if(init?.method==='PUT') {const body=JSON.parse(String(init.body)) as {sha?:string;content:string;branch:string};expect(body.sha).toBeUndefined();expect(body.branch).toBe('records');puts.push(body);stored=race??Buffer.from(body.content,'base64').toString();return Response.json({}, {status:race?422:201});}
    if(stored===undefined)return Response.json({message:'Not Found'},{status:404});
    const bytes=Buffer.from(stored),sha=createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    return Response.json({type:'file',path:`decisions/${id}.md`,content:bytes.toString('base64'),encoding:'base64',size:bytes.length,sha});
  };
  return {id,markdown,puts,writer:new GitHubDecisionWriter(target,async()=>'synthetic-token',fetcher)};
}
it('creates once and reconciles retries by exact bytes without update or delete',async()=>{
  const f=fixture();await f.writer.append(f.id,f.markdown);await f.writer.append(f.id,f.markdown);expect(f.puts).toHaveLength(1);
});
it('never overwrites existing or concurrently created different content',async()=>{
  const old=fixture('Different record');await expect(old.writer.append(old.id,old.markdown)).rejects.toMatchObject({code:'decision_projection_conflict'});expect(old.puts).toHaveLength(0);
  const race=fixture(undefined,'Competing record');await expect(race.writer.append(race.id,race.markdown)).rejects.toMatchObject({code:'decision_projection_conflict'});expect(race.puts).toHaveLength(1);
});
it('accepts an identical race winner and defaults to no write credentials',async()=>{
  const f=fixture(undefined,'# Synthetic record\n');await f.writer.append(f.id,f.markdown);expect(f.puts).toHaveLength(1);
  expect(loadDecisionWriterFactory(undefined)(randomUUID())).toBeUndefined();
});

it('exports a maximal accepted review set within the persistent size bound',async()=>{
  const {DecisionView}=await import('@synauta/contracts');
  const {renderDecisionRecord}=await import('../../src/decision-record-store.js');
  const input={statement:'😀'.repeat(2000),rationale:'😀'.repeat(4000),goal:'sample',category:'planning',estimatedCostUsd:null,changesGovernance:false,dissent:Array.from({length:16},()=> '😀'.repeat(1000))};
  const decision=DecisionView.parse({id:randomUUID(),sessionId:randomUUID(),roomId:randomUUID(),revisionId:randomUUID(),runId:randomUUID(),statement:input.statement,rationale:input.rationale,goal:input.goal,dissent:input.dissent,level:'L2',rule:'charter.default',status:'approved',malformed:false,classificationInput:input,createdAt:new Date().toISOString()});
  const reviews=Array.from({length:100},()=>({...decision,id:randomUUID()}));
  const record=renderDecisionRecord(decision,'a'.repeat(40),reviews,null,null);
  expect(Buffer.byteLength(record)).toBeLessThan(1_048_576);expect(record).toContain(reviews[99]!.id);expect(record).toContain('rationaleExcerpt');
});
