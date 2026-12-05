// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, createSign } from 'node:crypto';
import { readFileSync, lstatSync } from 'node:fs';
import { z } from '@hono/zod-openapi';
import { GOVERNANCE_LIMITS, type GovernanceSourceInput, type ProposalVerification, type GovernanceDecision } from '@synauta/contracts';

export class GovernanceSourceError extends Error {
  constructor(readonly code: string) { super(code); }
}
export interface GovernanceCandidate { commit: string; mergedBy: string; pullRequest: number; files: Record<string,string> }
/** Implementations must verify evidence themselves; callers cannot supply approval proofs. */
export interface GovernanceSource {
  read(config: GovernanceSourceInput): Promise<GovernanceCandidate>;
  verifyProposal?(config:GovernanceSourceInput,proposal:NonNullable<GovernanceDecision['classificationInput']['proposal']>):Promise<ProposalVerification>;
}
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const githubUser = z.object({id:z.number().int().positive().safe(), type:z.string()});
const fail = (code: string): never => { throw new GovernanceSourceError(code); };

async function githubJson(fetcher: typeof fetch, path: string, token: string, body?: object, signal?:AbortSignal): Promise<unknown> {
  try {
    const response = await fetcher(`https://api.github.com${path}`, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(15000),...(signal ? [signal] : [])]),
      headers: {accept:'application/vnd.github+json', authorization:`Bearer ${token}`, 'X-GitHub-Api-Version':'2026-03-10', 'User-Agent':'Synauta-Governance', ...(body ? {'content-type':'application/json'} : {})},
      ...(body ? {body:JSON.stringify(body)} : {}),
    });
    if (!response.ok) return fail(response.status === 403 || response.status === 429 ? 'github_access_or_rate_limit' : 'github_unavailable');
    const reader = response.body?.getReader(); if (!reader) return fail('github_invalid_response');
    const chunks: Uint8Array[] = []; let size = 0;
    try {
      for (;;) { const {value,done} = await reader.read(); if (done) break; size += value.length; if (size > 2_097_152) return fail('github_response_too_large'); chunks.push(value); }
    } finally { void reader.cancel(); }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch (error) { if (error instanceof GovernanceSourceError) throw error; return fail('github_unavailable'); }
}

export class GitHubGovernanceSource implements GovernanceSource {
  constructor(private readonly token: () => Promise<string>, private readonly fetcher: typeof fetch = fetch) {}
  async verifyProposal(config:GovernanceSourceInput,proposal:NonNullable<GovernanceDecision['classificationInput']['proposal']>):Promise<ProposalVerification> {
    const reference=proposal.pullRequest;
    if(!reference || reference.repository.toLowerCase()!==config.repository.toLowerCase())return fail('proposal_repository_mismatch');
    const token=await this.token(),signal=AbortSignal.timeout(60000),prefix=`/repos/${config.repository.split('/').map(encodeURIComponent).join('/')}/pulls/${reference.number}`;
    const get=(path:string)=>githubJson(this.fetcher,prefix+path,token,undefined,signal);
    try {
      const shape=z.object({number:z.number(),state:z.enum(['open','closed']),merged:z.boolean(),draft:z.boolean(),head:z.object({sha}),base:z.object({sha,ref:z.string(),repo:z.object({full_name:z.string()})}),changed_files:z.number().int().nonnegative()});
      const pr=shape.parse(await get(''));
      if(pr.number!==reference.number || pr.base.repo.full_name.toLowerCase()!==config.repository.toLowerCase() || pr.base.ref!==config.branch || pr.base.sha!==proposal.baseCommit || pr.head.sha!==reference.headCommit)return fail('proposal_revision_mismatch');
      if(pr.changed_files!==proposal.affectedFiles.length)return fail('proposal_files_mismatch');
      // File evidence is pinned to immutable SHAs, never the mutable PR files route.
      const comparison=z.object({base_commit:z.object({sha}),merge_base_commit:z.object({sha}),files:z.array(z.object({filename:z.string(),previous_filename:z.string().optional()})).max(300)}).parse(await githubJson(this.fetcher,`/repos/${config.repository}/compare/${proposal.baseCommit}...${reference.headCommit}?per_page=1&page=1`,token,undefined,signal));
      if(comparison.base_commit.sha!==proposal.baseCommit || comparison.merge_base_commit.sha!==proposal.baseCommit)return fail('proposal_revision_mismatch');
      const files=comparison.files;
      const expected=new Set(proposal.affectedFiles.map(path=>config.directory+'/'+path));
      if(files.length!==expected.size || files.some(file=>!expected.delete(file.filename) || file.previous_filename && !proposal.affectedFiles.some(path=>config.directory+'/'+path===file.previous_filename)) || expected.size)return fail('proposal_files_mismatch');
      const latest=shape.parse(await get(''));
      if(JSON.stringify(latest)!==JSON.stringify(pr))return fail('proposal_changed_during_check');
      return {repository:config.repository,number:pr.number,baseCommit:pr.base.sha,headCommit:pr.head.sha,state:pr.merged?'merged':pr.state,draft:pr.draft,checkedAt:new Date().toISOString(),url:`https://github.com/${config.repository}/pull/${pr.number}`};
    }catch(error){if(error instanceof GovernanceSourceError)throw error;return fail('github_invalid_response');}
  }
  async read(config: GovernanceSourceInput): Promise<GovernanceCandidate> {
    const signal = AbortSignal.timeout(90000);
    const token = await this.token();
    const prefix = `/repos/${config.repository.split('/').map(encodeURIComponent).join('/')}`;
    const get = (path: string) => githubJson(this.fetcher, `${prefix}${path}`, token,undefined,signal);
    try {
      const repository = z.object({id:z.number().int().positive(), default_branch:z.string()}).parse(await get(''));
      if (repository.default_branch !== config.branch) return fail('governance_requires_default_branch');
      const branch = z.object({protected:z.boolean(), commit:z.object({sha})}).parse(await get(`/branches/${encodeURIComponent(config.branch)}`));
      if (!branch.protected) return fail('governance_branch_unprotected');
      const commit = branch.commit.sha;
      const prs = z.array(z.object({number:z.number().int().positive()})).max(100).parse(await get(`/commits/${commit}/pulls?per_page=100`));
      let proof: {mergedBy:string;pullRequest:number} | undefined;
      // An exact merged commit is required; an open branch or commit author is never proof.
      for (const item of prs.slice(0,20)) {
        const pr = z.object({merged:z.boolean(), merge_commit_sha:z.string().nullable(), merged_by:githubUser.nullable(), base:z.object({ref:z.string(),repo:z.object({id:z.number()})})}).parse(await get(`/pulls/${item.number}`));
        if (pr.merged && pr.merge_commit_sha === commit && pr.base.ref === config.branch && pr.base.repo.id === repository.id && pr.merged_by?.type === 'User' && config.approvedHumanIds.includes(String(pr.merged_by.id))) {
          proof = {mergedBy:String(pr.merged_by.id),pullRequest:item.number}; break;
        }
      }
      if (!proof) return fail('governance_human_merge_unverified');
      const tree = z.object({truncated:z.boolean(),tree:z.array(z.object({path:z.string(),mode:z.string(),type:z.string(),sha,size:z.number().optional()})).max(20000)}).parse(await get(`/git/trees/${commit}?recursive=1`));
      if (tree.truncated) return fail('governance_tree_truncated');
      const directory = config.directory + '/';
      const selected = tree.tree.filter(item => item.path.startsWith(directory)).map(item => ({...item,path:item.path.slice(directory.length)})).filter(item => /^(charter|policies|roles)\.yaml$|^goals\//.test(item.path) && item.type !== 'tree');
      if (selected.length > GOVERNANCE_LIMITS.files || selected.reduce((n, f) => n+(f.size ?? GOVERNANCE_LIMITS.fileBytes+1),0) > GOVERNANCE_LIMITS.bundleBytes) return fail('governance_files_too_large');
      const files: Record<string,string> = Object.create(null) as Record<string,string>;
      for (const item of selected) {
        if (item.mode !== '100644' || item.type !== 'blob' || item.size === undefined || item.size > GOVERNANCE_LIMITS.fileBytes) return fail('governance_unsafe_file');
        const blob = z.object({encoding:z.literal('base64'),content:z.string().max(100000),size:z.number(),sha}).parse(await get(`/git/blobs/${item.sha}`));
        const bytes = Buffer.from(blob.content,'base64');
        const hash = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
        if (bytes.length !== item.size || blob.size !== item.size || hash !== item.sha || blob.sha !== item.sha) return fail('governance_blob_mismatch');
        files[item.path] = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
      }
      // Avoid activating a snapshot superseded while the API calls were in flight.
      const latest = z.object({protected:z.boolean(),commit:z.object({sha})}).parse(await get(`/branches/${encodeURIComponent(config.branch)}`));
      if (!latest.protected || latest.commit.sha !== commit) return fail('governance_head_changed');
      return {commit,...proof,files};
    } catch (error) { if (error instanceof GovernanceSourceError) throw error; return fail('github_invalid_response'); }
  }
}

const appConfig = z.strictObject({appId:z.string().regex(/^[1-9]\d*$/), privateKeyFile:z.string().min(1), grants:z.array(z.strictObject({ownerId:z.uuid(), repository:z.string(), installationId:z.string().regex(/^[1-9]\d*$/)})).min(1).max(1000)});
export type GovernanceSourceFactory = (ownerId:string, config:GovernanceSourceInput) => GovernanceSource | undefined;
/** Operator-only allowlist prevents one workspace borrowing another installation's access. */
export function loadGovernanceSourceFactory(path: string | undefined, fetcher: typeof fetch = fetch): GovernanceSourceFactory {
  if (!path) return () => undefined;
  try {
    const config = appConfig.parse(JSON.parse(readFileSync(path,'utf8')) as unknown);
    const stat = lstatSync(config.privateKeyFile);
    if (!stat.isFile() || stat.size > 16384 || process.platform !== 'win32' && (stat.mode & 0o077)) throw new Error();
    const key = readFileSync(config.privateKeyFile,'utf8');
    return (ownerId, source) => {
      if (!config.grants.some(grant => grant.ownerId === ownerId && grant.repository === source.repository && grant.installationId === source.installationId)) return undefined;
      return new GitHubGovernanceSource(async () => {
        const now = Math.floor(Date.now()/1000);
        const unsigned = Buffer.from(JSON.stringify({alg:'RS256',typ:'JWT'})).toString('base64url') + '.' + Buffer.from(JSON.stringify({iat:now-30,exp:now+300,iss:config.appId})).toString('base64url');
        const jwt = unsigned + '.' + createSign('RSA-SHA256').update(unsigned).sign(key,'base64url');
        const result = z.object({token:z.string().min(1)}).parse(await githubJson(fetcher, `/app/installations/${source.installationId}/access_tokens`, jwt, {repositories:[source.repository.split('/')[1]],permissions:{contents:'read',pull_requests:'read'}}));
        return result.token;
      }, fetcher);
    };
  } catch { throw new Error('Invalid governance App configuration'); }
}
