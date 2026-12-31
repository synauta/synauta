// SPDX-License-Identifier: AGPL-3.0-only
import {randomUUID} from 'node:crypto';
import {mkdtemp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {it,expect,vi} from 'vitest';
import {RunnerInstance,RoomLimits, connectorLimits,type RemoteWork,type Completion} from '@synauta/contracts';
import {RunnerClient,type Executor} from '../src/client.js';
import {requestUpgrade,clearUpgrade} from '../src/upgrade-state.js';
const caps={imageInput:false,fileInput:false,fileOutput:false,tools:false,nativeSessions:false,streaming:true,cancellation:true,usage:false,readOnlyEnforced:false};
function work():RemoteWork {
  const message=randomUUID();return {features:['concurrent-execution'],lease:{runId:randomUUID(),fencingToken:1,expiresAt:new Date(Date.now()+45000).toISOString()},instance:RunnerInstance.parse({id:randomUUID(),name:'Fixture',kind:'agent',adapter:'external-agent',providerRef:'external',model:'fixture',executionTarget:`runner:${randomUUID()}`,enabled:true}),capabilities:caps,roomId:randomUUID(),participantId:randomUUID(),handle:'agent',collaborative:false,deadlineAt:new Date(Date.now()+60000).toISOString(),limits:connectorLimits(RoomLimits.parse({})),context:{fromSeq:1,uptoSeq:1,triggerMessageId:message,roomTitle:'Fixture',messages:[{id:message,seq:1,author:'Owner',body:'Synthetic work',late:false,attachments:[]}],summary:null},nativeSession:null,repositoryBindingId:null};
}
async function fixture(fn:(root:string,config:ConstructorParameters<typeof RunnerClient>[0])=>Promise<void>) {
  const root=await mkdtemp(join(tmpdir(),'synauta-journals-')),credentialFile=join(root,'credential');await writeFile(credentialFile,'a'.repeat(64),{mode:0o600});
  try{await fn(root,{server:'http://127.0.0.1:1',credentialFile,stateDirectory:root,instances:[]});}finally{await rm(root,{recursive:true,force:true});}
}
it('does not retry an uncertain approval consumption or replay the agent',async()=>fixture(async(_root,config)=>{
  const w={...work(),features:['action-approvals' as const]},approvalId=randomUUID(),payloadHash='b'.repeat(64);let consumed=0,executed=0;
  const executor:Executor={capabilities:()=>caps,execute:async(_w,_signal,_emit,_download,_report,consume)=>{executed++;expect(await consume!(approvalId,payloadHash)).toBe(false);return {text:'Consumption was not confirmed; no action executed.',nativeSession:null,resumed:false,usage:null,replyRequests:[],files:[]};}};
  const fetcher:typeof fetch=async(url,init)=>{
    if(String(url).endsWith('/claim'))return Response.json({work:w,cancellations:[]});
    if(String(url).endsWith('/consume-approval')){consumed++;expect(JSON.parse(String(init?.body))).toEqual({approvalId,payloadHash,fencingToken:w.lease.fencingToken});throw new Error('Response lost after consumption');}
    if(String(url).endsWith('/complete')){expect(JSON.parse(String(init?.body)).quiescent).toBe(true);return Response.json({});}
    throw new Error('Unexpected request');
  };
  await new RunnerClient(config,executor,fetcher).once();expect(consumed).toBe(1);expect(executed).toBe(1);
}));
it('keeps independent journals and retries a lost completion without replaying either execution',async()=>fixture(async(root,config)=>{
  const a=work(),b=work(),queue=[a,b],calls:string[]=[],completions:Completion[]=[];let fail=true;
  const gates=new Map<string,()=>void>();
  const executor:Executor={capabilities:()=>caps,execute:async w=>{calls.push(w.lease.runId);await new Promise<void>(resolve=>gates.set(w.lease.runId,resolve));return {text:w.roomId,nativeSession:null,resumed:false,usage:null,replyRequests:[],files:[]};}};
  const fetcher:typeof fetch=async(url,init)=>{
    if(String(url).endsWith('/claim'))return Response.json({work:queue.shift()??null,cancellations:[]});
    if(String(url).endsWith('/complete')){const completion=JSON.parse(String(init?.body)) as Completion;completions.push(completion);if(fail&&completion.runId===a.lease.runId)return Response.json({}, {status:503});return Response.json({});}
    throw new Error('Unexpected request');
  };
  const client=new RunnerClient(config,executor,fetcher);const outcomes=Promise.allSettled([client.once(),client.once()]);
  await expect.poll(()=>calls.length).toBe(2);
  const records=await Promise.all((await readdir(root)).filter(f=>/^run-.*\.json$/.test(f)).map(async f=>JSON.parse(await readFile(join(root,f),'utf8'))));expect(records).toHaveLength(2);expect(new Set(records.map(r=>r.work.roomId)).size).toBe(2);
  await client.recover();expect(calls).toHaveLength(2);gates.get(a.lease.runId)!();gates.get(b.lease.runId)!();expect((await outcomes).map(r=>r.status).sort()).toEqual(['fulfilled','rejected']);
  expect((await readdir(root)).filter(f=>/^run-.*\.json$/.test(f))).toHaveLength(1);fail=false;await client.recover();expect(calls).toHaveLength(2);expect((await readdir(root)).filter(f=>/^run-.*\.json$/.test(f))).toHaveLength(0);
  expect(completions.filter(c=>c.runId===b.lease.runId)).toHaveLength(1);expect(completions.every(c=>c.quiescent===true)).toBe(true);
}));
it('recovers uncertain executing journals without replay, and settles only work known not to have started',async()=>fixture(async(root,config)=>{
  const uncertain=work(),neverStarted=work(),key=randomUUID(),sent:Completion[]=[];
  await writeFile(join(root,`run-${randomUUID()}.json`),JSON.stringify({phase:'executing',requestId:randomUUID(),work:uncertain}),{mode:0o600});
  await writeFile(join(root,`run-${key}.json`),JSON.stringify({phase:'claiming',requestId:key}),{mode:0o600});
  const executor:Executor={capabilities:()=>caps,execute:async()=>{throw new Error('Must never execute during recovery');}};
  const fetcher:typeof fetch=async(url,init)=>{
    if(String(url).endsWith('/claim')){const body=JSON.parse(String(init?.body));expect(body.requestId).toBe(key);expect(body).not.toHaveProperty('recover');return Response.json({work:neverStarted,cancellations:[]});}
    if(String(url).endsWith('/complete')){sent.push(JSON.parse(String(init?.body)));return Response.json({});}
    throw new Error('Unexpected request');
  };
  await new RunnerClient(config,executor,fetcher).recover();expect(sent.find(c=>c.runId===uncertain.lease.runId)).toMatchObject({quiescent:false,errorCode:'runner_restarted'});expect(sent.find(c=>c.runId===neverStarted.lease.runId)).toMatchObject({quiescent:true,errorCode:'runner_restarted'});
}));

it('asks a dispatch server only for the run an interrupted claim already got',async()=>fixture(async(root,config)=>{
  const key=randomUUID(),bodies:Record<string,unknown>[]=[];
  await writeFile(join(root,`run-${key}.json`),JSON.stringify({phase:'claiming',requestId:key}),{mode:0o600});
  const executor:Executor={capabilities:()=>caps,execute:async()=>{throw new Error('Must never execute during recovery');}};
  const fetcher:typeof fetch=async(url,init)=>{
    if(String(url).endsWith('/claim')){bodies.push(JSON.parse(String(init?.body)));return Response.json({work:null,cancellations:[]});}
    throw new Error('Unexpected request');
  };
  const client=new RunnerClient(config,executor,fetcher);(client as unknown as {recoversClaims:boolean}).recoversClaims=true;
  await client.recover();expect(bodies).toEqual([expect.objectContaining({requestId:key,recover:true})]);expect((await readdir(root)).filter(f=>/^run-.*\.json$/.test(f))).toHaveLength(0);
}));

it('continues other rooms while one result awaits acknowledgement in the background',async()=>fixture(async(root,config)=>{
  const a=work(),b=work(),c=work(),queue=[a,b,c],calls:string[]=[];let rejected=false;
  config.maximum=2;config.instances=[a,b,c].map(w=>({id:w.instance.id}));
  const runnerId=randomUUID();
  const executor:Executor={concurrency:()=>3,capabilities:()=>caps,execute:async w=>{calls.push(w.lease.runId);if(w.lease.runId===c.lease.runId)client.stop();return {text:'Fixture result',nativeSession:null,resumed:false,usage:null,replyRequests:[],files:[]};}};
  const fetcher:typeof fetch=async(url,init)=>{
    const path=String(url);
    if(path.endsWith('/register'))return Response.json({features:['concurrent-execution'],runner:{id:runnerId,name:'Fixture',status:'active',online:true,lastHeartbeat:null,rotatedAt:new Date().toISOString(),capacity:{policy:{connector:2,agents:[]},connector:2,active:0,agents:[]}},instances:[a,b,c].map(w=>w.instance)});
    if(path.endsWith('/claim'))return Response.json({work:queue.shift()??null,cancellations:[]});
    if(path.endsWith('/heartbeat'))return Response.json({cancellations:[],leases:[]});
    if(path.endsWith('/complete')){if(JSON.parse(String(init?.body)).runId===a.lease.runId){rejected=true;return Response.json({}, {status:503});}return Response.json({});}
    throw new Error('Unexpected request');
  };
  const client=new RunnerClient(config,executor,fetcher);await client.run();expect(rejected).toBe(true);expect(calls.sort()).toEqual([a,b,c].map(w=>w.lease.runId).sort());expect((await readdir(root)).filter(f=>/^run-.*\.json$/.test(f))).toHaveLength(1);
}));

it('keeps reconnecting after a temporary startup outage without executing work',async()=>fixture(async(_root,config)=>{
  let attempts=0;let client:RunnerClient;
  const executor:Executor={capabilities:()=>caps,execute:async()=>{throw new Error('No work should start');}};
  const fetcher:typeof fetch=async url=>{
    if(String(url).endsWith('/register')){if(++attempts<=3)return Response.json({}, {status:503});return Response.json({runner:{id:randomUUID(),name:'Fixture',status:'active',online:true,lastHeartbeat:null,rotatedAt:new Date().toISOString()},instances:[]});}
    if(String(url).endsWith('/heartbeat')){client.stop();return Response.json({cancellations:[],leases:[]});}
    throw new Error('Unexpected request');
  };
  vi.useFakeTimers();
  try{client=new RunnerClient(config,executor,fetcher);const running=client.run();await vi.advanceTimersByTimeAsync(5001);vi.useRealTimers();await running;expect(attempts).toBe(4);}
  finally{vi.useRealTimers();}
}));

it('advertises upgrade drain while every worker is busy and resumes after an abandoned upgrade',async()=>fixture(async(root,config)=>{
  const w=work(),runnerId=randomUUID(),readiness:boolean[]=[];let started=false,claimed=false,finish=()=>{};
  config.maximum=1;config.instances=[{id:w.instance.id}];
  const executor:Executor={concurrency:()=>3,capabilities:()=>caps,execute:async()=>{
    started=true;await new Promise<void>(resolve=>{finish=resolve;});
    return {text:'Fixture result',nativeSession:null,resumed:false,usage:null,replyRequests:[],files:[]};
  }};
  const fetcher:typeof fetch=async(url,init)=>{
    const path=String(url),body=JSON.parse(String(init?.body));
    if(path.endsWith('/register'))return Response.json({features:['concurrent-execution','admission-readiness'],runner:{id:runnerId,name:'Fixture',status:'active',online:true,lastHeartbeat:null,rotatedAt:new Date().toISOString(),capacity:{policy:{connector:1,agents:[]},connector:1,active:0,agents:[]}},instances:[w.instance]});
    if(path.endsWith('/heartbeat')){if(body.acceptingWork!==undefined)readiness.push(body.acceptingWork);return Response.json({cancellations:[],leases:[]});}
    if(path.endsWith('/claim')){expect(claimed).toBe(false);claimed=true;return Response.json({work:w,cancellations:[]});}
    if(path.endsWith('/complete')){client.stop();return Response.json({});}
    throw new Error('Unexpected request');
  };
  const client=new RunnerClient(config,executor,fetcher),running=client.run();
  try{
    await expect.poll(()=>started).toBe(true);
    const pause=await requestUpgrade(root);
    await expect.poll(()=>readiness,{timeout:7000}).toEqual([true,false]);
    await clearUpgrade(root,pause);
    await expect.poll(()=>readiness,{timeout:7000}).toEqual([true,false,true]);
  }finally{finish();await running;}
}),20000);

it('negotiates advice and sends only text or a safe failure code without invoking work',async()=>fixture(async(_root,config)=>{
  const id=randomUUID(), instanceId=randomUUID();
  let calls=0;
  const executor:Executor={capabilities:()=>caps,features:()=>['advisor'],
    execute:async()=>{throw new Error('Unexpected work');},
    advise:async(agent,context)=>{
      expect(agent).toBe(instanceId);
      expect(context).toBe('Compare');
      if(calls++)throw new Error('Rate limit PRIVATE_DETAIL');
      return 'Choose A';
    }};
  const replies:unknown[]=[];
  const fetcher:typeof fetch=async(url,init)=>{
    if(String(url).endsWith('/register'))return Response.json({features:['advisor'],runner:{id:randomUUID(),name:'Fixture',
      status:'active',online:true,lastHeartbeat:null,rotatedAt:new Date().toISOString()},instances:[]});
    if(String(url).endsWith('/advisor/claim'))return Response.json({id,instanceId,context:'Compare'});
    if(String(url).endsWith('/advisor/reply')){replies.push(JSON.parse(String(init?.body)));return Response.json({accepted:true});}
    throw new Error('Unexpected request');
  };
  const client=new RunnerClient(config,executor,fetcher);
  await client.register();
  await client.adviseOnce();
  await client.adviseOnce();
  expect(replies).toEqual([{id,text:'Choose A'},{id,failure:{code:'agent_rate_limited'}}]);
}));
