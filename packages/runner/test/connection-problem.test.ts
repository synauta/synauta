// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { mkdtemp,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect,it,vi } from 'vitest';
import { RunnerClient,ProtocolError,connectionProblem,type Executor } from '../src/client.js';

const config={server:'https://synauta.invalid',credentialFile:'/private/connection/credential'};
it('explains rejected credentials, authorization, busy repositories and network failures',()=>{
  expect(connectionProblem(new ProtocolError(401),config)).toMatch(/rejected this connector's credential \(\/private\/connection\/credential\).*rotated or revoked/);
  expect(connectionProblem(new ProtocolError(403,'x',false,'instance_not_authorized'),config)).toContain('instance_not_authorized');
  expect(connectionProblem(new ProtocolError(409,'x',false,'repository_mapping_busy'),config)).toContain('active work');
  expect(connectionProblem(new ProtocolError(502),config)).toContain('HTTP 502');
  expect(connectionProblem(new TypeError('fetch failed'),config)).toBe('Cannot reach https://synauta.invalid (fetch failed). Retrying.');
});

it('reports a rejected credential once, keeps retrying, and announces recovery',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'synauta-connection-problem-')),file=join(directory,'credential');await writeFile(file,'a'.repeat(64),{mode:0o600});
  const errors:string[]=[];const spy=vi.spyOn(console,'error').mockImplementation((message:unknown)=>{errors.push(String(message));});
  vi.useFakeTimers();
  try{
    let registrations=0;
    const fetcher:typeof fetch=async(url)=>{
      if(String(url).endsWith('/register')){
        registrations++;
        if(registrations<=3)return Response.json({error:'unauthorized'},{status:401});
        return Response.json({runner:{id:randomUUID(),name:'Fixture',status:'active',online:true,lastHeartbeat:null,rotatedAt:new Date().toISOString()},instances:[]});
      }
      if(String(url).endsWith('/heartbeat')){client.stop();return Response.json({cancellations:[],leases:[]});}
      throw new Error('No work should be claimed');
    };
    const executor:Executor={capabilities:()=>{throw new Error('No instances');},execute:async()=>{throw new Error('Must not execute');}};
    const client=new RunnerClient({server:'http://127.0.0.1:1',credentialFile:file,stateDirectory:directory,instances:[]},executor,fetcher);
    const running=client.run();
    await vi.advanceTimersByTimeAsync(2000+4000+8000);
    await running;
    expect(registrations).toBe(4);
    const credentialErrors=errors.filter(e=>e.includes("rejected this connector's credential"));
    expect(credentialErrors).toHaveLength(1);
    expect(errors.at(-1)).toBe('Connected to Synauta.');
  }finally{vi.useRealTimers();spy.mockRestore();await rm(directory,{recursive:true,force:true});}
});

it('keeps saved run journals without blaming them when the credential is rejected',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'synauta-journal-credential-')),file=join(directory,'credential');await writeFile(file,'a'.repeat(64),{mode:0o600});
  for(let i=0;i<3;i++){const id=randomUUID();await writeFile(join(directory,`run-${id}.json`),JSON.stringify({phase:'claiming',requestId:id}));}
  const errors:string[]=[];const spy=vi.spyOn(console,'error').mockImplementation((message:unknown)=>{errors.push(String(message));});
  try{
    const fetcher:typeof fetch=async()=>Response.json({error:'unauthorized'},{status:401});
    const executor:Executor={capabilities:()=>{throw new Error('No instances');},execute:async()=>{throw new Error('Must not execute');}};
    const client=new RunnerClient({server:'http://127.0.0.1:1',credentialFile:file,stateDirectory:directory,instances:[]},executor,fetcher);
    await client.recover();
    expect(errors.filter(e=>e.includes('awaiting reconciliation'))).toHaveLength(0);
    const {readdir}=await import('node:fs/promises');
    expect((await readdir(directory)).filter(f=>f.startsWith('run-'))).toHaveLength(3);
  }finally{spy.mockRestore();await rm(directory,{recursive:true,force:true});}
});
