// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, createSign } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { z } from '@hono/zod-openapi';
import { EntityId, GovernanceSourceConfig } from '@synauta/contracts';

export class DecisionWriterError extends Error {
  constructor(readonly code:string){super(code);}
}
export interface DecisionWriter {
  destination(decisionId:string):string;
  append(decisionId:string,markdown:string):Promise<void>;
}
export type DecisionWriterFactory=(ownerId:string)=>DecisionWriter|undefined;
const destinationSchema=z.strictObject({repository:GovernanceSourceConfig.shape.repository,branch:GovernanceSourceConfig.shape.branch,directory:GovernanceSourceConfig.shape.directory});
type Destination=z.infer<typeof destinationSchema>;
const fail=(code:string):never=>{throw new DecisionWriterError(code);};
async function request(fetcher:typeof fetch,path:string,token:string,signal:AbortSignal,method='GET',body?:object) {
  try {
    const response=await fetcher('https://api.github.com'+path,{method,redirect:'error',signal,headers:{accept:'application/vnd.github+json',authorization:'Bearer '+token,'User-Agent':'Synauta-Decision-Projection','X-GitHub-Api-Version':'2026-03-10',...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    const chunks:Uint8Array[]=[];let length=0;const reader=response.body?.getReader();
    if(!reader)return fail('decision_projection_unavailable');
    try {for(;;){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>2_097_152)return fail('decision_projection_invalid_response');chunks.push(value);}}finally{void reader.cancel();}
    return {status:response.status,value:JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown};
  }catch(error){if(error instanceof DecisionWriterError)throw error;return fail('decision_projection_unavailable');}
}
/** Create-only writes: a pre-existing different file is never replaced. */
export class GitHubDecisionWriter implements DecisionWriter {
  constructor(private readonly target:Destination,private readonly token:()=>Promise<string>,private readonly fetcher:typeof fetch=fetch){}
  private file(id:string){return `${this.target.directory}/${EntityId.parse(id)}.md`;}
  destination(id:string){return `https://github.com/${this.target.repository}/blob/${encodeURIComponent(this.target.branch)}/${this.file(id)}`;}
  async append(id:string,markdown:string) {
    const bytes=Buffer.from(markdown);if(bytes.length>1_048_576)return fail('decision_export_too_large');
    const path=this.file(id),prefix=`/repos/${this.target.repository}/contents/${path}`,token=await this.token(),signal=AbortSignal.timeout(45000);
    const hash=createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    const read=()=>request(this.fetcher,`${prefix}?ref=${encodeURIComponent(this.target.branch)}`,token,signal);
    const identical=(value:unknown)=>{
      const result=z.object({type:z.literal('file'),path:z.literal(path),encoding:z.literal('base64'),content:z.string(),sha:z.literal(hash),size:z.literal(bytes.length)}).safeParse(value);
      return result.success && Buffer.from(result.data.content,'base64').equals(bytes);
    };
    const before=await read();
    if(before.status===200){if(!identical(before.value))return fail('decision_projection_conflict');return;}
    if(before.status!==404)return fail('decision_projection_unavailable');
    // Omitting sha makes this create-only, including a concurrent writer race.
    const created=await request(this.fetcher,prefix,token,signal,'PUT',{branch:this.target.branch,message:`Record Synauta decision ${id}`,content:bytes.toString('base64')});
    if(![201,409,422].includes(created.status))return fail('decision_projection_unavailable');
    const after=await read();
    if(after.status!==200)return fail('decision_projection_unavailable');
    if(!identical(after.value))return fail('decision_projection_conflict');
  }
}
const writerConfig=z.strictObject({appId:z.string().regex(/^[1-9]\d*$/),privateKeyFile:z.string().min(1),grants:z.array(destinationSchema.extend({ownerId:z.uuid(),installationId:z.string().regex(/^[1-9]\d*$/)})).min(1).max(1000)}).refine(v=>new Set(v.grants.map(g=>g.ownerId)).size===v.grants.length);
/** This is a separate operator-provisioned App; the read-only source is never reused. */
export function loadDecisionWriterFactory(path:string|undefined,fetcher:typeof fetch=fetch):DecisionWriterFactory {
  if(!path)return()=>undefined;
  try {
    const config=writerConfig.parse(JSON.parse(readFileSync(path,'utf8')) as unknown);
    const stat=lstatSync(config.privateKeyFile);
    if(!stat.isFile()||stat.size>16384||process.platform!=='win32'&&(stat.mode&0o077))throw new Error();
    const key=readFileSync(config.privateKeyFile,'utf8');
    return ownerId=>{
      const grant=config.grants.find(g=>g.ownerId===ownerId);if(!grant)return undefined;
      return new GitHubDecisionWriter(grant,async()=>{
        const now=Math.floor(Date.now()/1000),unsigned=Buffer.from(JSON.stringify({alg:'RS256',typ:'JWT'})).toString('base64url')+'.'+Buffer.from(JSON.stringify({iss:config.appId,iat:now-30,exp:now+300})).toString('base64url');
        const jwt=unsigned+'.'+createSign('RSA-SHA256').update(unsigned).sign(key,'base64url');
        const response=await request(fetcher,`/app/installations/${grant.installationId}/access_tokens`,jwt,AbortSignal.timeout(15000),'POST',{repositories:[grant.repository.split('/')[1]],permissions:{contents:'write'}});
        if(response.status!==201)return fail('decision_projection_unavailable');
        return z.object({token:z.string().min(1)}).parse(response.value).token;
      },fetcher);
    };
  }catch{throw new Error('Invalid decision writer configuration');}
}
