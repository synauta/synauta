// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { GovernanceSourceConfig } from '@synauta/contracts';
import { GitHubGovernanceSource } from '../../src/governance-source.js';
const config = GovernanceSourceConfig.parse({provider:'github',repository:'example/project',branch:'main',workspace:'example-project',installationId:'12',approvedHumanIds:['17']});
const commit='a'.repeat(40);
const names=['charter.yaml','policies.yaml','roles.yaml','goals/next-release.yaml'];
function github(overrides:Record<string,unknown>={}) {
  const files=names.map(path=>{const content=readFileSync(`examples/governance/${path}`);return {path,content,sha:createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex')};});
  const responses:Record<string,unknown>={
    '':{id:23,default_branch:'main'},
    '/branches/main':{protected:true,commit:{sha:commit}},
    [`/commits/${commit}/pulls?per_page=100`]:[{number:8}],
    '/pulls/8':{merged:true,merge_commit_sha:commit,merged_by:{id:17,type:'User'},base:{ref:'main',repo:{id:23}}},
    [`/git/trees/${commit}?recursive=1`]:{truncated:false,tree:files.map(f=>({path:`governance/${f.path}`,mode:'100644',type:'blob',sha:f.sha,size:f.content.length}))},
    ...Object.fromEntries(files.map(f=>[`/git/blobs/${f.sha}`,{encoding:'base64',content:f.content.toString('base64'),size:f.content.length,sha:f.sha}])),...overrides,
  };
  const requests:string[]=[];
  const fetcher:typeof fetch=async (input,init)=>{
    const url=new URL(String(input)); requests.push(String(input));
    expect(url.origin).toBe('https://api.github.com');expect(init?.redirect).toBe('error');
    expect(init?.method).toBe('GET');
    const key=url.pathname.replace('/repos/example/project','')+url.search;
    return new Response(JSON.stringify(responses[key]),{status:200,headers:{'content-type':'application/json'}});
  };
  return {source:new GitHubGovernanceSource(async()=>'synthetic-test-token',fetcher),requests};
}
it('verifies protected default branch, actual human merger, exact commit and blob bytes',async()=>{
  const {source,requests}=github();const result=await source.read(config);
  expect(result).toMatchObject({commit,mergedBy:'17',pullRequest:8});expect(Object.keys(result.files)).toHaveLength(4);
  expect(requests.filter(url=>url.endsWith('/branches/main'))).toHaveLength(2);
});
it.each([
  ['unprotected branch','/branches/main',{protected:false,commit:{sha:commit}},'governance_branch_unprotected'],
  ['non-default branch','',{id:23,default_branch:'develop'},'governance_requires_default_branch'],
  ['direct commit',`/commits/${commit}/pulls?per_page=100`,[],'governance_human_merge_unverified'],
  ['bot merger','/pulls/8',{merged:true,merge_commit_sha:commit,merged_by:{id:17,type:'Bot'},base:{ref:'main',repo:{id:23}}},'governance_human_merge_unverified'],
  ['unapproved merger','/pulls/8',{merged:true,merge_commit_sha:commit,merged_by:{id:18,type:'User'},base:{ref:'main',repo:{id:23}}},'governance_human_merge_unverified'],
  ['open PR','/pulls/8',{merged:false,merge_commit_sha:commit,merged_by:null,base:{ref:'main',repo:{id:23}}},'governance_human_merge_unverified'],
  ['different repository','/pulls/8',{merged:true,merge_commit_sha:commit,merged_by:{id:17,type:'User'},base:{ref:'main',repo:{id:99}}},'governance_human_merge_unverified'],
  ['truncated tree',`/git/trees/${commit}?recursive=1`,{truncated:true,tree:[]},'governance_tree_truncated'],
])('rejects %s',async(_name,path,response,code)=>{await expect(github({[path as string]:response}).source.read(config)).rejects.toMatchObject({code});});
it('refuses a symlink in the governance bundle',async()=>{
  const response={truncated:false,tree:[{path:'governance/roles.yaml',mode:'120000',type:'blob',sha:commit,size:10}]};
  await expect(github({[`/git/trees/${commit}?recursive=1`]:response}).source.read(config)).rejects.toMatchObject({code:'governance_unsafe_file'});
});
const proposal={baseCommit:commit,affectedFiles:['policies.yaml'],pullRequest:{repository:'example/project',number:9,headCommit:'b'.repeat(40)}};
const pull={number:9,state:'open',merged:false,draft:false,head:{sha:'b'.repeat(40)},base:{sha:commit,ref:'main',repo:{full_name:'example/project'}},changed_files:1};
it('verifies a PR reference against its exact base, head and affected files without activating it',async()=>{
  const f=github({'/pulls/9':pull,[`/compare/${commit}...${'b'.repeat(40)}?per_page=1&page=1`]:{base_commit:{sha:commit},merge_base_commit:{sha:commit},files:[{filename:'governance/policies.yaml'}]}});
  expect(await f.source.verifyProposal(config,proposal)).toMatchObject({state:'open',baseCommit:commit,headCommit:'b'.repeat(40)});
  expect(f.requests).toHaveLength(3);expect(f.requests.some(url=>url.includes('/pulls/9/files'))).toBe(false);
});
it('refuses foreign repositories, moved PR heads and unrelated files',async()=>{
  await expect(github().source.verifyProposal(config,{...proposal,pullRequest:{...proposal.pullRequest,repository:'other/project'}})).rejects.toMatchObject({code:'proposal_repository_mismatch'});
  await expect(github({'/pulls/9':{...pull,head:{sha:'c'.repeat(40)}}}).source.verifyProposal(config,proposal)).rejects.toMatchObject({code:'proposal_revision_mismatch'});
  await expect(github({'/pulls/9':pull,[`/compare/${commit}...${'b'.repeat(40)}?per_page=1&page=1`]:{base_commit:{sha:commit},merge_base_commit:{sha:commit},files:[{filename:'app.ts'}]}}).source.verifyProposal(config,proposal)).rejects.toMatchObject({code:'proposal_files_mismatch'});
});
it('cannot attest transient PR file contents when the PR head moves away and back',async()=>{
  const f=github({'/pulls/9':pull,'/pulls/9/files?per_page=100&page=1':[{filename:'governance/policies.yaml'}],
    [`/compare/${commit}...${'b'.repeat(40)}?per_page=1&page=1`]:{base_commit:{sha:commit},merge_base_commit:{sha:commit},files:[{filename:'app.ts'}]}});
  await expect(f.source.verifyProposal(config,proposal)).rejects.toMatchObject({code:'proposal_files_mismatch'});
});
