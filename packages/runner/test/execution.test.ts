// SPDX-License-Identifier: AGPL-3.0-only
import {randomUUID} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expect,it,vi} from 'vitest';
import {ModelView,RoomLimits,CompletePost,type Completion,type RemoteWork} from '@synauta/contracts';
import {RunnerClient,type Executor} from '../src/client.js';

it.each(['run_timeout','chain_duration_limit','task_family_duration_limit','runner_stopped','server_cancelled','connection_lost'] as const)('persists %s without automatically re-executing the agent',async(reason)=>{
  const directory=await mkdtemp(join(tmpdir(),'synauta-execution-')),credential=join(directory,'credential');
  await writeFile(credential,'a'.repeat(64),{mode:0o600});
  vi.useFakeTimers();
  try {
    const capabilities={imageInput:false,fileInput:false,fileOutput:false,tools:false,nativeSessions:false,streaming:true,cancellation:true,usage:false,readOnlyEnforced:false};
    const message=randomUUID(),id=randomUUID();
    const work:RemoteWork={features:['execution-timing'],lease:{runId:id,fencingToken:1,expiresAt:new Date(Date.now()+45000).toISOString()},instance:ModelView.parse({id:randomUUID(),name:'Synthetic agent',kind:'agent',adapter:'external-agent',providerRef:'external',model:'fixture',executionTarget:`runner:${randomUUID()}`,enabled:true}),capabilities,roomId:randomUUID(),participantId:randomUUID(),handle:'agent',collaborative:false,deadlineAt:new Date(Date.now()+60000).toISOString(),deadlineReason:reason==='chain_duration_limit'||reason==='task_family_duration_limit'?reason:'run_timeout',limits:RoomLimits.parse({}),context:{fromSeq:1,uptoSeq:1,triggerMessageId:message,roomTitle:'Fixture',messages:[{id:message,seq:1,author:'Owner',body:'Test',late:false,attachments:[]}],summary:null},nativeSession:null,repositoryBindingId:null};
    let entered!:()=>void;const started=new Promise<void>(resolve=>{entered=resolve;});let calls=0;let completion:Completion|undefined;
    const executor:Executor={capabilities:()=>capabilities,execute:async(_work,signal)=>{calls++;entered();return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('Synthetic cancellation')),{once:true}));}};
    const fetcher:typeof fetch=async(url,init)=>{
      const path=String(url);
      if(path.endsWith('/claim'))return Response.json({work,cancellations:[]});
      if(path.endsWith('/heartbeat')) {
        if(reason==='connection_lost')return Response.json({error:'unavailable'},{status:503});
        return Response.json({cancellations:reason==='server_cancelled'?[id]:[],leases:[]});
      }
      if(path.endsWith('/complete')){completion=CompletePost.parse(JSON.parse(String(init?.body)));return Response.json({});}
      throw new Error('Unexpected test request');
    };
    const client=new RunnerClient({server:'http://127.0.0.1:1',credentialFile:credential,stateDirectory:directory,instances:[]},executor,fetcher);
    const run=client.once();await started;
    if(reason==='runner_stopped')client.stop();
    else await vi.advanceTimersByTimeAsync(reason==='connection_lost'?18500:reason==='server_cancelled'?15001:60001);
    await run;
    expect(calls).toBe(1);expect(completion).toMatchObject({errorCode:reason,status:reason==='runner_stopped'||reason==='server_cancelled'?'cancelled':'failed'});
  }finally{vi.useRealTimers();await rm(directory,{recursive:true,force:true});}
});

it('sends a paused partial reply without waiting for the next chunk',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'synauta-delta-')),credential=join(directory,'credential');
  await writeFile(credential,'a'.repeat(64),{mode:0o600});
  // Yield to real I/O between fake ticks so the client's file access completes on slow machines.
  const realImmediate=globalThis.setImmediate;
  vi.useFakeTimers();
  try {
    const capabilities={imageInput:false,fileInput:false,fileOutput:false,tools:false,nativeSessions:false,streaming:true,cancellation:true,usage:false,readOnlyEnforced:false};
    const id=randomUUID();
    const message=randomUUID();
    const work:RemoteWork={features:[],lease:{runId:id,fencingToken:1,expiresAt:new Date(Date.now()+45000).toISOString()},instance:ModelView.parse({id:randomUUID(),name:'Synthetic agent',kind:'agent',adapter:'external-agent',providerRef:'external',model:'fixture',executionTarget:`runner:${randomUUID()}`,enabled:true}),capabilities,roomId:randomUUID(),participantId:randomUUID(),handle:'agent',collaborative:false,deadlineAt:new Date(Date.now()+600000).toISOString(),deadlineReason:'run_timeout',limits:RoomLimits.parse({}),context:{fromSeq:1,uptoSeq:1,triggerMessageId:message,roomTitle:'Fixture',messages:[{id:message,seq:1,author:'Owner',body:'Test',late:false,attachments:[]}],summary:null},nativeSession:null,repositoryBindingId:null};
    const deltas:string[]=[];let release!:()=>void;const paused=new Promise<void>(resolve=>{release=resolve;});
    const executor:Executor={capabilities:()=>capabilities,execute:async(_work,_signal,delta)=>{await delta('Half a ');await delta('sentence');await paused;await delta('.');return {text:'Half a sentence.',files:[],nativeSession:null,resumed:false,usage:null} as never;}};
    const fetcher:typeof fetch=async(url,init)=>{
      const path=String(url);
      if(path.endsWith('/claim'))return Response.json({work,cancellations:[]});
      if(path.endsWith('/events')){const body=JSON.parse(String(init?.body)) as {event:{type:string;text?:string}};if(body.event.type==='delta')deltas.push(body.event.text!);return Response.json({cancellations:[],leases:[]});}
      if(path.endsWith('/heartbeat'))return Response.json({cancellations:[],leases:[]});
      if(path.endsWith('/complete'))return Response.json({});
      throw new Error('Unexpected test request '+path);
    };
    const client=new RunnerClient({server:'http://127.0.0.1:1',credentialFile:credential,stateDirectory:directory,instances:[]},executor,fetcher);
    let done=false;const run=client.once().finally(()=>{done=true;});
    const tick=async(until:()=>boolean)=>{
      const started=performance.now();let advanced=0;
      while(!until()&&performance.now()-started<10000){
        await new Promise<void>(resolve=>realImmediate(()=>resolve()));
        if(advanced<2000){await vi.advanceTimersByTimeAsync(10);advanced+=10;}
      }
    };
    await tick(()=>deltas.join('')==='Half a sentence');
    expect(deltas.join('')).toBe('Half a sentence');
    release();await tick(()=>done);await run;
    expect(deltas.join('')).toBe('Half a sentence.');
  }finally{vi.useRealTimers();await rm(directory,{recursive:true,force:true});}
});
