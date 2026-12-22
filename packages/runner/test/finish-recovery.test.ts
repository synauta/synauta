// SPDX-License-Identifier: AGPL-3.0-only
// finish-recovery is newer than finish-integration: against a server that knows only the older feature, the
// connector drops finish-recovery first and keeps dispatch and finish-integration.
import {randomUUID} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expect,it} from 'vitest';
import {RunnerClient,type Executor} from '../src/client.js';

it('drops finish-recovery first and keeps finish-integration against a server that does not know it', async () => {
  const directory=await mkdtemp(join(tmpdir(),'synauta-feature-test-'));const file=join(directory,'credential');await writeFile(file,'a'.repeat(64),{mode:0o600});
  try {
    const calls:{features?:string[]}[]=[];
    const fetcher:typeof fetch=async(_input,init)=>{const body=JSON.parse(String(init?.body)) as {features?:string[]};calls.push(body);return body.features?.includes('finish-recovery')?new Response('{}',{status:400}):Response.json({runner:{id:randomUUID(),name:'Fixture',status:'active',online:true,lastHeartbeat:null,rotatedAt:new Date().toISOString()},features:body.features,instances:[]});};
    const executor:Executor={features:()=>['task-handoff','dispatch','check-gates','finish-integration','finish-recovery'],capabilities:()=>{throw new Error('No instances');},execute:async()=>{throw new Error('Must not execute');}};
    const client=new RunnerClient({server:'http://127.0.0.1:1',credentialFile:file,stateDirectory:directory,instances:[]},executor,fetcher);
    await client.register();
    expect(calls[0]?.features).toContain('finish-recovery');
    expect(calls).toHaveLength(2);
    expect(calls[1]?.features).toEqual(expect.arrayContaining(['dispatch','check-gates','finish-integration']));
    expect(calls[1]?.features).not.toContain('finish-recovery');
  }finally{await rm(directory,{recursive:true,force:true});}
});
