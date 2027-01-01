// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {evaluateCla, auditPullRequest, validatePolicy, CLA_CONTEXT} from '../scripts/check-cla.mjs';
const policy=JSON.parse(readFileSync(new URL('../.github/cla-policy.json',import.meta.url),'utf8'));
const owner=policy.owner;
const head='a'.repeat(40);
const fixture=(ref='main')=>({pull:{user:{...owner},base:{ref,repo:{full_name:policy.repository}},head:{sha:head},commits:1},commits:[{sha:head,author:{...owner},committer:{...owner},commit:{message:'Owner change',verification:{verified:false}}}]});
for (const base of ['main', 'next']) {
  test(base + ' owner-only success does not claim a signed CLA',()=>{const f=fixture(base);const r=evaluateCla(policy,f.pull,f.commits);assert.equal(r.state,'success');assert.match(r.description,/no external CLA signature claimed/);});
  for(const [name,change] of [
   ['external PR author',f=>{f.pull.user.id=123;}],
   ['owner name spoof with different immutable ID',f=>{f.commits[0].author.id=123;}],
   ['unattributed commit',f=>{f.commits[0].author=null;}],
   ['external committer',f=>{f.commits[0].committer.id=123;}],
   ['unverified platform committer',f=>{f.commits[0].committer={id:19864447,login:'web-flow'};}],
   ['co-authored contribution',f=>{f.commits[0].commit.message+='\n\n Co-authored-by: Contributor <example@example.invalid>';}],
   ['truncated commit list',f=>{f.pull.commits=2;}],
   ['commit API limit exceeded',f=>{f.pull.commits=251;}],
   ['wrong head',f=>{f.pull.head.sha='b'.repeat(40);}],
   ['duplicate commits',f=>{f.commits.push(f.commits[0]);f.pull.commits=2;}],
   ['wrong repository',f=>{f.pull.base.repo.full_name='example/other';}],
   ['wrong target branch',f=>{f.pull.base.ref='other';}],
  ])test(`${base} blocks ${name}`,()=>{const f=fixture(base);change(f);assert.equal(evaluateCla(policy,f.pull,f.commits).state,'failure');});
}
test('verified platform committer is allowed only with the owner as author',()=>{const f=fixture();f.commits[0].committer={id:19864447,login:'web-flow'};f.commits[0].commit.verification.verified=true;assert.equal(evaluateCla(policy,f.pull,f.commits).state,'success');f.commits[0].author={id:19864447,login:'web-flow'};assert.equal(evaluateCla(policy,f.pull,f.commits).state,'failure');});
test('a policy flag cannot pretend external signing is enabled',()=>assert.throws(()=>validatePolicy({...policy,mode:'signatures-enabled'}),/Unsupported CLA policy/));
test('reports pending and success only on the exact checked revision',async()=>{const f=fixture();const writes=[];const api=async(path,method,body)=>{if(method==='POST'){writes.push({path,body});return {};}return path.includes('/commits?')?f.commits:f.pull;};const r=await auditPullRequest(api,policy,18,head,true);assert.equal(r.state,'success');assert.deepEqual(writes.map(w=>w.body.state),['pending','success']);for(const w of writes){assert.ok(w.path.endsWith('/'+head));assert.equal(w.body.context,CLA_CONTEXT);}});
test('does not report success after a concurrent head update',async()=>{const f=fixture();let reads=0;const writes=[];const api=async(path,method,body)=>{if(method==='POST'){writes.push(body);return {};}if(path.includes('/commits?'))return f.commits;return ++reads===1?f.pull:{...f.pull,head:{sha:'b'.repeat(40)}};};await assert.rejects(auditPullRequest(api,policy,18,head,true),/incomplete/);assert.deepEqual(writes.map(w=>w.state),['pending','failure']);});
test('failed commit lookup stays blocked',async()=>{const f=fixture();const writes=[];const api=async(path,method,body)=>{if(method==='POST'){writes.push(body);return {};}if(path.includes('/commits?'))throw Error('Unavailable');return f.pull;};await assert.rejects(auditPullRequest(api,policy,18,head,true),/incomplete/);assert.deepEqual(writes.map(w=>w.state),['pending','failure']);});
test('checks every commit page',async()=>{const f=fixture();f.commits=Array.from({length:101},(_,i)=>({...f.commits[0],sha:i.toString(16).padStart(40,'0')}));f.pull.commits=101;f.pull.head.sha=f.commits.at(-1).sha;const pages=[];const api=async path=>{if(!path.includes('/commits?'))return f.pull;const page=Number(new URL('https://example.invalid/'+path).searchParams.get('page'));pages.push(page);return f.commits.slice((page-1)*100,page*100);};assert.equal((await auditPullRequest(api,policy,18,f.pull.head.sha)).state,'success');assert.deepEqual(pages,[1,2]);});
test('invalidates prior success before an initial lookup failure',async()=>{const writes=[];const api=async(path,method,body)=>{if(method==='POST'){writes.push(body);return {};}throw Error('Initial lookup unavailable');};await assert.rejects(auditPullRequest(api,policy,18,head,true),/incomplete/);assert.deepEqual(writes.map(w=>w.state),['pending','failure']);});
test('head mismatch invalidates the expected revision instead of retaining success',async()=>{const f=fixture();f.pull.head.sha='b'.repeat(40);const writes=[];const api=async(path,method,body)=>{if(method==='POST'){writes.push({path,body});return {};}return f.pull;};await assert.rejects(auditPullRequest(api,policy,18,head,true),/incomplete/);assert.deepEqual(writes.map(w=>w.body.state),['pending','failure']);assert.ok(writes.every(w=>w.path.endsWith('/'+head)));});
test('manual rechecks require a fixed head before any API work',async()=>{let called=false;await assert.rejects(auditPullRequest(async()=>{called=true;},policy,18,undefined,true),/Invalid pull request or expected revision/);assert.equal(called,false);});
