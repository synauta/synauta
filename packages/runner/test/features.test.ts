// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { mkdtemp,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect,it } from 'vitest';
import { RunnerClient,type Executor } from '../src/client.js';
import { failureText } from '../src/client.js';

it('falls back to unchanged registration on a legacy server without retrying an agent',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'synauta-feature-test-'));const file=join(directory,'credential');await writeFile(file,'a'.repeat(64),{mode:0o600});
  try {
    const calls:Record<string,unknown>[]=[];
    const fetcher:typeof fetch=async(_input,init)=>{const body=JSON.parse(String(init?.body)) as Record<string,unknown>;calls.push(body);return body.features || body.software?new Response('{}',{status:400}):Response.json({runner:{id:randomUUID(),name:'Fixture',status:'active',online:true,lastHeartbeat:null,rotatedAt:new Date().toISOString()},instances:[]});};
    const executor:Executor={features:()=>['task-handoff'],capabilities:()=>{throw new Error('No instances');},execute:async()=>{throw new Error('Must not execute');}};
    const client=new RunnerClient({server:'http://127.0.0.1:1',credentialFile:file,stateDirectory:directory,instances:[]},executor,fetcher);
    await client.register();expect(calls).toHaveLength(4);expect(calls[0]?.features).toEqual(['task-handoff','execution-timing']);expect(calls[1]?.features).toEqual(['task-handoff']);expect(calls[2]).not.toHaveProperty('software');expect(calls[3]).not.toHaveProperty('features');
  }finally{await rm(directory,{recursive:true,force:true});}
});

it.each([
  ['task-handoff','work-status','artifacts'],
  ['task-handoff','work-status','artifacts','execution-timing','concurrent-execution'],
  ['task-handoff','work-status','artifacts','execution-timing','concurrent-execution','admission-readiness'],
  ['task-handoff','work-status','artifacts','governance-decisions','execution-timing','concurrent-execution','admission-readiness'],
  ['task-handoff','work-status','artifacts','governance-decisions','action-approvals','execution-timing','concurrent-execution','admission-readiness'],
])('negotiates a concurrent client down to the server feature set %j without sending readiness fields',async(...supported:string[])=>{
  const directory=await mkdtemp(join(tmpdir(),'synauta-compatibility-')),file=join(directory,'credential');await writeFile(file,'a'.repeat(64),{mode:0o600});
  try{
    const registrations:Record<string,unknown>[]=[],heartbeats:Record<string,unknown>[]=[];
    const fetcher:typeof fetch=async(url,init)=>{
      const body=JSON.parse(String(init?.body)) as Record<string,unknown>;
      if(String(url).endsWith('/register')){
        registrations.push(body);
        if((body.features as string[]).some(f=>!supported.includes(f)))return Response.json({}, {status:400});
        return Response.json({features:body.features,runner:{id:randomUUID(),name:'Compatibility fixture',status:'active',online:true,lastHeartbeat:null,rotatedAt:new Date().toISOString()},instances:[]});
      }
      if(String(url).endsWith('/heartbeat')){heartbeats.push(body);client.stop();return Response.json({cancellations:[],leases:[]});}
      throw new Error('No work should be claimed');
    };
    const executor:Executor={concurrency:()=>3,features:()=>['task-handoff','work-status','artifacts','governance-decisions','action-approvals'],capabilities:()=>{throw new Error('No instances');},execute:async()=>{throw new Error('Must not execute');}};
    const client=new RunnerClient({server:'http://127.0.0.1:1',credentialFile:file,stateDirectory:directory,instances:[]},executor,fetcher);
    await client.run();
    expect(registrations[0]?.features).toContain('admission-readiness');expect(registrations.at(-1)?.features).toEqual(supported);
    expect(heartbeats).toHaveLength(supported.includes('admission-readiness')?2:1);expect(Object.hasOwn(heartbeats[0]??{},'acceptingWork')).toBe(supported.includes('admission-readiness'));
    expect(Boolean(registrations.at(-1)?.capacity)).toBe(supported.includes('concurrent-execution'));
  }finally{await rm(directory,{recursive:true,force:true});}
});

it('retries registration without dispatch on a server that does not know it',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'synauta-feature-test-'));const file=join(directory,'credential');await writeFile(file,'a'.repeat(64),{mode:0o600});
  try {
    const calls:Record<string,unknown>[]=[];
    const fetcher:typeof fetch=async(_input,init)=>{const body=JSON.parse(String(init?.body)) as {features?:string[]};calls.push(body);return body.features?.includes('dispatch')?new Response('{}',{status:400}):Response.json({runner:{id:randomUUID(),name:'Fixture',status:'active',online:true,lastHeartbeat:null,rotatedAt:new Date().toISOString()},instances:[],features:body.features});};
    const executor:Executor={features:()=>['task-handoff','dispatch'],capabilities:()=>{throw new Error('No instances');},execute:async()=>{throw new Error('Must not execute');}};
    const client=new RunnerClient({server:'http://127.0.0.1:1',credentialFile:file,stateDirectory:directory,instances:[]},executor,fetcher);
    await client.register();expect(calls).toHaveLength(2);expect(calls[0]?.features).toContain('dispatch');expect(calls[1]?.features).toEqual(['task-handoff','execution-timing']);
  }finally{await rm(directory,{recursive:true,force:true});}
});

it('retries registration without room rules on a server that does not know them',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'synauta-feature-test-'));const file=join(directory,'credential');await writeFile(file,'a'.repeat(64),{mode:0o600});
  try {
    const calls:{features?:string[]}[]=[];
    const fetcher:typeof fetch=async(_input,init)=>{const body=JSON.parse(String(init?.body)) as {features?:string[]};calls.push(body);return body.features?.includes('room-rules')?new Response('{}',{status:400}):Response.json({runner:{id:randomUUID(),name:'Fixture',status:'active',online:true,lastHeartbeat:null,rotatedAt:new Date().toISOString()},instances:[]});};
    const executor:Executor={features:()=>['task-handoff','dispatch','room-rules'],capabilities:()=>{throw new Error('No instances');},execute:async()=>{throw new Error('Must not execute');}};
    const client=new RunnerClient({server:'http://127.0.0.1:1',credentialFile:file,stateDirectory:directory,instances:[]},executor,fetcher);
    await client.register();expect(calls[0]?.features).toContain('room-rules');expect(calls.at(-1)?.features).toEqual(['task-handoff','dispatch','execution-timing']);
  }finally{await rm(directory,{recursive:true,force:true});}
});

it('retries registration without owner briefings on a server that does not know them',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'synauta-feature-test-'));const file=join(directory,'credential');await writeFile(file,'a'.repeat(64),{mode:0o600});
  try {
    const calls:{features?:string[]}[]=[];
    const fetcher:typeof fetch=async(_input,init)=>{const body=JSON.parse(String(init?.body)) as {features?:string[]};calls.push(body);return body.features?.includes('owner-briefing')?new Response('{}',{status:400}):Response.json({runner:{id:randomUUID(),name:'Fixture',status:'active',online:true,lastHeartbeat:null,rotatedAt:new Date().toISOString()},instances:[]});};
    const executor:Executor={features:()=>['task-handoff','dispatch','room-rules','owner-briefing'],capabilities:()=>{throw new Error('No instances');},execute:async()=>{throw new Error('Must not execute');}};
    const client=new RunnerClient({server:'http://127.0.0.1:1',credentialFile:file,stateDirectory:directory,instances:[]},executor,fetcher);
    await client.register();expect(calls[0]?.features).toContain('owner-briefing');expect(calls.at(-1)?.features).toEqual(['task-handoff','dispatch','room-rules','execution-timing']);
  }finally{await rm(directory,{recursive:true,force:true});}
});

it('retries registration without work planning on a 0.4.1 server before it, keeping owner briefings',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'synauta-feature-test-'));const file=join(directory,'credential');await writeFile(file,'a'.repeat(64),{mode:0o600});
  try {
    const calls:{features?:string[]}[]=[];
    const fetcher:typeof fetch=async(_input,init)=>{const body=JSON.parse(String(init?.body)) as {features?:string[]};calls.push(body);return body.features?.includes('work-planning')?new Response('{}',{status:400}):Response.json({runner:{id:randomUUID(),name:'Fixture',status:'active',online:true,lastHeartbeat:null,rotatedAt:new Date().toISOString()},instances:[]});};
    const executor:Executor={features:()=>['task-handoff','dispatch','room-rules','owner-briefing','work-planning'],capabilities:()=>{throw new Error('No instances');},execute:async()=>{throw new Error('Must not execute');}};
    const client=new RunnerClient({server:'http://127.0.0.1:1',credentialFile:file,stateDirectory:directory,instances:[]},executor,fetcher);
    await client.register();expect(calls[0]?.features).toContain('work-planning');expect(calls.at(-1)?.features).toEqual(['task-handoff','dispatch','room-rules','owner-briefing','execution-timing']);
  }finally{await rm(directory,{recursive:true,force:true});}
});

it('falls back without criteria-status on a server that does not know it',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'synauta-feature-test-'));const file=join(directory,'credential');await writeFile(file,'a'.repeat(64),{mode:0o600});
  try {
    const calls:{features?:string[]}[]=[];
    const fetcher:typeof fetch=async(_input,init)=>{const body=JSON.parse(String(init?.body)) as {features?:string[]};calls.push(body);return body.features?.includes('criteria-status')?new Response('{}',{status:400}):Response.json({runner:{id:randomUUID(),name:'Fixture',status:'active',online:true,lastHeartbeat:null,rotatedAt:new Date().toISOString()},instances:[]});};
    const executor:Executor={features:()=>['task-handoff','dispatch','room-rules','owner-briefing','work-planning','criteria-status'],capabilities:()=>{throw new Error('No instances');},execute:async()=>{throw new Error('Must not execute');}};
    const client=new RunnerClient({server:'http://127.0.0.1:1',credentialFile:file,stateDirectory:directory,instances:[]},executor,fetcher);
    await client.register();expect(calls[0]?.features).toContain('criteria-status');expect(calls.at(-1)?.features).toEqual(['task-handoff','dispatch','room-rules','owner-briefing','work-planning','execution-timing']);
  }finally{await rm(directory,{recursive:true,force:true});}
});

it('names a failure and its causes on one line', () => {
  const inner = Object.assign(new Error('Authentication required\nmore'), {code: -32000});
  expect(failureText(new Error('ACP turn failed', {cause: inner}))).toBe('ACP turn failed ← Authentication required (-32000)');
  expect(failureText('plain')).toBe('plain');
});
