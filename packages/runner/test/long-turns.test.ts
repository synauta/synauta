// SPDX-License-Identifier: AGPL-3.0-only
// P3 and P6 in the connector's transport: an extended deadline re-arms the turn's timer, owner guidance reaches
// the executor, and steps go out as optional events that never consume a sequence when refused.
import {randomUUID} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expect,it,vi} from 'vitest';
import {RunnerInstance,RoomLimits, connectorLimits,CompletePost,type Completion,type RemoteWork} from '@synauta/contracts';
import {RunnerClient,type Executor,type TurnChannel} from '../src/client.js';

const capabilities={imageInput:false,fileInput:false,fileOutput:false,tools:false,nativeSessions:false,streaming:true,cancellation:true,usage:false,readOnlyEnforced:false};
function remote(features:RemoteWork['features'],deadlineMs:number):RemoteWork {
  const message=randomUUID();
  return {features,lease:{runId:randomUUID(),fencingToken:1,expiresAt:new Date(Date.now()+45000).toISOString()},instance:RunnerInstance.parse({id:randomUUID(),name:'Synthetic agent',kind:'agent',adapter:'external-agent',providerRef:'external',model:'fixture',executionTarget:`runner:${randomUUID()}`,enabled:true}),capabilities,roomId:randomUUID(),participantId:randomUUID(),handle:'agent',collaborative:false,deadlineAt:new Date(Date.now()+deadlineMs).toISOString(),deadlineReason:'run_timeout',limits:connectorLimits(RoomLimits.parse({})),context:{fromSeq:1,uptoSeq:1,triggerMessageId:message,roomTitle:'Fixture',messages:[{id:message,seq:1,author:'Owner',body:'Test',late:false,attachments:[]}],summary:null},nativeSession:null,repositoryBindingId:null};
}

it('follows an extended deadline and hands owner guidance to the executor',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'synauta-long-turns-')),credential=join(directory,'credential');
  await writeFile(credential,'a'.repeat(64),{mode:0o600});
  vi.useFakeTimers();
  try {
    const work=remote(['long-turns','execution-timing'],60000),later=new Date(Date.now()+7200000).toISOString(),guidanceId=randomUUID();
    const events:{sequence:number;event:{type:string}}[]=[];let completion:Completion|undefined;let channel:TurnChannel|undefined;let seenGuidance:{id:string;text:string}[]=[];
    let release!:()=>void;const resume=new Promise<void>(resolve=>{release=resolve;});
    const executor:Executor={capabilities:()=>capabilities,execute:async(_w,signal,_emit,_d,_r,_c,_a,_s,turn)=>{
      channel=turn;
      // The server answers the first steps with a later deadline and the owner's guidance.
      await turn!.activity({steps:[{id:'s1',kind:'read',title:'Read the brief',status:'completed'}]});
      seenGuidance=turn!.guidance();await turn!.delivered(seenGuidance.map(g=>g.id));
      await resume;
      if(signal.aborted)throw new Error('Timed out');
      return {text:'Done',files:[],nativeSession:null,resumed:false,usage:null,replyRequests:[]};
    }};
    const fetcher:typeof fetch=async(url,init)=>{
      const path=String(url),body=init?.body?JSON.parse(String(init.body)) as {sequence:number;event:{type:string}}:undefined;
      if(path.endsWith('/claim'))return Response.json({work,cancellations:[]});
      if(path.endsWith('/events')){events.push(body!);return Response.json({cancellations:[],leases:[],deadlines:[{runId:work.lease.runId,deadlineAt:later}],guidance:body!.event.type==='activity'?[{id:guidanceId,runId:work.lease.runId,text:'Use the March answers.'}]:[]});}
      if(path.endsWith('/heartbeat'))return Response.json({cancellations:[],leases:[{...work.lease,expiresAt:new Date(Date.now()+45000).toISOString()}],deadlines:[{runId:work.lease.runId,deadlineAt:later}],guidance:[]});
      if(path.endsWith('/complete')){completion=CompletePost.parse(JSON.parse(String(init?.body)));return Response.json({});}
      throw new Error('Unexpected test request '+path);
    };
    const client=new RunnerClient({server:'http://127.0.0.1:1',credentialFile:credential,stateDirectory:directory,instances:[]},executor,fetcher);
    const run=client.once();
    await vi.waitFor(()=>expect(events.length).toBe(2),{timeout:8000});
    // Past the original one-minute deadline: the turn keeps running.
    await vi.advanceTimersByTimeAsync(5*60000);
    release();await run;
    expect(channel?.deadline()).toBe(Date.parse(later));
    expect(seenGuidance).toEqual([{id:guidanceId,text:'Use the March answers.'}]);
    expect(events.map(e=>[e.sequence,e.event.type])).toEqual([[1,'activity'],[2,'guidance_delivered']]);
    expect(completion).toMatchObject({status:'succeeded',text:'Done'});
  }finally{vi.useRealTimers();await rm(directory,{recursive:true,force:true});}
});

it('gives no channel without long-turns, and stops sending steps that the server refuses without losing a sequence',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'synauta-long-turns-')),credential=join(directory,'credential');
  await writeFile(credential,'a'.repeat(64),{mode:0o600});
  try {
    for(const features of [[],['long-turns']] as RemoteWork['features'][]){
      const work=remote(features,600000);const events:{sequence:number;event:{type:string}}[]=[];let had:boolean|undefined;
      const executor:Executor={capabilities:()=>capabilities,execute:async(_w,_s,emit,_d,_r,_c,_a,_sub,turn)=>{
        had=Boolean(turn);
        await turn?.activity({steps:[{id:'s1',kind:'other',title:'One',status:'completed'}]});
        await turn?.activity({steps:[{id:'s2',kind:'other',title:'Two',status:'completed'}]});
        await emit('Done');return {text:'Done',files:[],nativeSession:null,resumed:false,usage:null,replyRequests:[]};
      }};
      const fetcher:typeof fetch=async(url,init)=>{
        const path=String(url);
        if(path.endsWith('/claim'))return Response.json({work,cancellations:[]});
        if(path.endsWith('/events')){const body=JSON.parse(String(init?.body)) as {sequence:number;event:{type:string}};events.push(body);return body.event.type==='activity'?Response.json({error:'feature_not_negotiated'},{status:409}):Response.json({cancellations:[],leases:[]});}
        if(path.endsWith('/complete'))return Response.json({});
        return Response.json({cancellations:[],leases:[]});
      };
      await new RunnerClient({server:'http://127.0.0.1:1',credentialFile:credential,stateDirectory:directory,instances:[]},executor,fetcher).once();
      expect(had).toBe(features?.includes('long-turns'));
      // One refused step event, then none; the reply still goes out as sequence 1.
      expect(events.map(e=>[e.sequence,e.event.type])).toEqual(features?.length?[[1,'activity'],[1,'delta']]:[[1,'delta']]);
    }
  }finally{await rm(directory,{recursive:true,force:true});}
});

it('sends an agent\'s browser tool only with browser-tools, and drops both for an older server (P4)',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'synauta-browser-')),credential=join(directory,'credential');
  await writeFile(credential,'a'.repeat(64),{mode:0o600});
  try {
    const id=randomUUID(),calls:{features?:string[];instances:{capabilities:Record<string,unknown>}[]}[]=[];
    const fetcher:typeof fetch=async(_url,init)=>{const body=JSON.parse(String(init?.body)) as (typeof calls)[number];calls.push(body);
      return body.features?.includes('browser-tools')?Response.json({error:'invalid'},{status:400}):Response.json({features:body.features,runner:{id:randomUUID(),name:'Fixture',status:'active',online:true,lastHeartbeat:null,rotatedAt:new Date().toISOString()},instances:[]});};
    const executor:Executor={features:()=>['task-handoff','browser-tools','program-checks','contitext-recording'],capabilities:()=>({...capabilities,permissionWaitSeconds:300,parallelAdvice:true,browser:{tool:'playwright',visible:true,persistentProfile:true}}),execute:async()=>{throw new Error('Must not execute');}};
    await new RunnerClient({server:'http://127.0.0.1:1',credentialFile:credential,stateDirectory:directory,instances:[{id}]},executor,fetcher).register();
    expect(calls[0]?.instances[0]?.capabilities).toMatchObject({permissionWaitSeconds:300,parallelAdvice:true});
    expect(calls[0]?.features).toContain('contitext-recording');
    expect(calls[1]?.features).not.toContain('contitext-recording');
    expect(calls[1]?.features).toContain('program-checks');
    expect(calls[2]?.features).not.toContain('program-checks');
    expect(calls[2]?.instances[0]?.capabilities).not.toHaveProperty('permissionWaitSeconds');
    expect(calls[2]?.instances[0]?.capabilities).not.toHaveProperty('parallelAdvice');
    expect(calls[0]?.features).toContain('browser-tools');
    expect(calls[0]?.instances[0]?.capabilities.browser).toEqual({tool:'playwright',visible:true,persistentProfile:true});
    expect(calls.at(-1)?.features).not.toContain('browser-tools');
    expect(calls.at(-1)?.instances[0]?.capabilities).not.toHaveProperty('browser');
    // No registration without the feature ever carries the field.
    expect(calls.filter(c=>!c.features?.includes('browser-tools')).every(c=>!('browser' in (c.instances[0]?.capabilities??{})))).toBe(true);
  }finally{await rm(directory,{recursive:true,force:true});}
});

it('re-arms before a heartbeat, relays one Allow after ten minutes and resumes the same turn with its time left', async () => {
  const directory=await mkdtemp(join(tmpdir(),'synauta-step-clock-')),credentialFile=join(directory,'credential');
  await writeFile(credentialFile,'a'.repeat(64),{mode:0o600});
  vi.useFakeTimers();
  try {
    const work=remote(['long-turns','step-approvals','step-clock'],10000);
    const start=Date.now(), id=randomUUID(), cutoff=new Date(start+900000).toISOString();
    const paused=new Date(start+910000).toISOString(), resumed=new Date(start+610000).toISOString();
    let polls=0, ran=0, remaining=0;
    const executor:Executor={capabilities:()=>capabilities,execute:async(w,signal,_emit,_d,_r,_c,ask,_s,turn)=>{
      const answer=await ask!({requestKey:randomUUID(),requestedAt:new Date(start).toISOString(),title:'Write sample',detail:'',
        options:[{optionId:'yes',name:'Allow once',kind:'allow_once'}]},signal);
      if(!signal.aborted && answer.optionId==='yes' && w.lease.runId===work.lease.runId)ran++;
      remaining=turn!.deadline()-Date.now();
      return {text:'Done',files:[],nativeSession:null,resumed:false,usage:null,replyRequests:[]};
    }};
    const fetcher:typeof fetch=async(url,init)=>{
      const path=String(url);
      if(path.endsWith('/claim'))return Response.json({work,cancellations:[]});
      if(path.endsWith('/heartbeat'))return Response.json({cancellations:[],leases:[{...work.lease,expiresAt:new Date(Date.now()+45000).toISOString()}]});
      if(path.includes('/step-approvals')){
        if(!polls)expect(JSON.parse(String(init?.body)).requestedAt).toBe(new Date(start).toISOString());
        polls++;
        const selected=Date.now()-start>=600000;
        return Response.json({id,expiresAt:cutoff,deadlineAt:selected?resumed:paused,status:selected?'selected':'pending',optionId:selected?'yes':null});
      }
      return Response.json({});
    };
    const run=new RunnerClient({server:'http://127.0.0.1:1',credentialFile,stateDirectory:directory,instances:[]},executor,fetcher).once();
    await vi.waitFor(()=>expect(polls).toBeGreaterThan(0));
    await vi.advanceTimersByTimeAsync(601000);
    await run;
    expect(ran).toBe(1);
    expect(remaining).toBeGreaterThan(9000);
    expect(remaining).toBeLessThanOrEqual(10000);
  } finally {vi.useRealTimers();await rm(directory,{recursive:true,force:true});}
});
