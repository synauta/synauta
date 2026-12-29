// SPDX-License-Identifier: AGPL-3.0-only
// B7 change 9: a question for an agent never takes a work worker's place.
import {randomUUID} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expect,it} from 'vitest';
import {RunnerClient,type Executor} from '../src/client.js';

const capabilities={imageInput:false,fileInput:false,fileOutput:false,tools:false,nativeSessions:false,streaming:true,cancellation:true,usage:false,readOnlyEnforced:false};

it('claims advice only in its own loop, never in a work claim, and sends the reply',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'synauta-advice-')),credential=join(directory,'credential');
  await writeFile(credential,'a'.repeat(64),{mode:0o600});
  try {
    const paths:string[]=[],replies:unknown[]=[],jobId=randomUUID(),instance=randomUUID();
    const advised:string[]=[];
    const fetcher:typeof fetch=async(url,init)=>{
      const path=String(url),body=init?.body?JSON.parse(String(init.body)) as Record<string,unknown>:{};
      paths.push(path.replace('http://127.0.0.1:1',''));
      if(path.endsWith('/register'))return Response.json({features:body.features,runner:{id:randomUUID(),name:'Fixture',status:'active',online:true,lastHeartbeat:null,rotatedAt:new Date().toISOString()},instances:[]});
      if(path.endsWith('/advisor/claim'))return Response.json({id:jobId,instanceId:instance,context:'{}'});
      if(path.endsWith('/advisor/reply')){replies.push(body);return Response.json({accepted:true});}
      if(path.endsWith('/runs/claim'))return Response.json({work:null,cancellations:[]});
      return Response.json({cancellations:[],leases:[]});
    };
    const executor:Executor={features:()=>['task-handoff','advisor'],capabilities:()=>capabilities,
      execute:async()=>{throw new Error('Must not execute');},advise:async(id,context)=>{advised.push(id+context);return 'Advice text';}};
    const client=new RunnerClient({server:'http://127.0.0.1:1',credentialFile:credential,stateDirectory:directory,instances:[{id:instance}]},executor,fetcher);
    await client.register();
    expect(await client.once()).toBe(false);
    expect(paths.some(p=>p.includes('/advisor/'))).toBe(false);
    expect(await client.adviseOnce()).toBe(true);
    expect(advised).toEqual([instance+'{}']);
    expect(replies).toEqual([{id:jobId,text:'Advice text'}]);
    expect(paths.filter(p=>p.includes('/runs/claim'))).toHaveLength(1);
  }finally{await rm(directory,{recursive:true,force:true});}
});

it('stops a held advice session when the server says it is no longer wanted, and reports its end',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'synauta-advice-')),credential=join(directory,'credential');
  await writeFile(credential,'a'.repeat(64),{mode:0o600});
  try {
    const replies:unknown[]=[],jobId=randomUUID(),instance=randomUUID();
    let active=true,aborted=false;
    const fetcher:typeof fetch=async(url,init)=>{
      const path=String(url),body=init?.body?JSON.parse(String(init.body)) as Record<string,unknown>:{};
      if(path.endsWith('/register'))return Response.json({features:body.features,runner:{id:randomUUID(),name:'Fixture',status:'active',online:true,lastHeartbeat:null,rotatedAt:new Date().toISOString()},instances:[]});
      if(path.endsWith('/advisor/claim'))return Response.json({id:jobId,instanceId:instance,context:'{}'});
      if(path.endsWith('/advisor/status'))return Response.json({active});
      if(path.endsWith('/advisor/reply')){replies.push(body);return Response.json({accepted:false});}
      return Response.json({cancellations:[],leases:[]});
    };
    const executor:Executor={features:()=>['task-handoff','advisor'],capabilities:()=>capabilities,execute:async()=>{throw new Error('Must not execute');},
      // Held until its signal stops it, as a slow agent would be.
      advise:(_id,_context,signal)=>new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>{aborted=true;reject(new Error('stopped'));},{once:true}))};
    const client=new RunnerClient({server:'http://127.0.0.1:1',credentialFile:credential,stateDirectory:directory,instances:[{id:instance}]},executor,fetcher);
    client.adviceCheckMs=20;
    await client.register();
    const running=client.adviseOnce();
    await new Promise(resolve=>setTimeout(resolve,60));
    expect(aborted).toBe(false);
    active=false;
    expect(await running).toBe(true);
    expect(aborted).toBe(true);
    expect(replies).toEqual([{id:jobId,failure:'timeout'}]);
  }finally{await rm(directory,{recursive:true,force:true});}
});
