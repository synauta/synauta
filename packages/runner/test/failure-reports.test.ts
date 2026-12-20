// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.2: the connector reports a documented code and a templated reason, never the error text.
import {randomUUID} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expect,it} from 'vitest';
import {RunnerInstance,RoomLimits,connectorLimits,CompletePost,EventPost,type Completion,type RemoteWork,type Feature} from '@synauta/contracts';
import {RunnerClient,type Executor} from '../src/client.js';
import {ReportedFailure,agentExited,classifyFailure} from '../src/failures.js';

const secretText='the secret plan for project Falcon at /workspace/someone/work';

it('classifies failures into documented codes with templated reasons only', () => {
  const spawn=Object.assign(new Error(`spawn ${secretText} ENOENT`),{code:'ENOENT',syscall:'spawn'});
  expect(classifyFailure(new Error('ACP process failed to start',{cause:spawn}))).toEqual({code:'agent_start_failed',reason:'Agent command could not be started (ENOENT)'});
  expect(classifyFailure(new Error('turn failed',{cause:new Error(`401 Unauthorized: ${secretText}`)}))?.code).toBe('agent_auth_required');
  expect(classifyFailure(new Error(`429 Too Many Requests ${secretText}`))?.code).toBe('agent_rate_limited');
  expect(classifyFailure(new Error(`Model overloaded ${secretText}`))?.code).toBe('agent_unavailable');
  expect(classifyFailure(Object.assign(new Error('write failed'),{code:'ENOSPC'}))?.code).toBe('resource_exhausted');
  expect(classifyFailure(new Error('Repository binding has no local mapping'))?.code).toBe('repository_unavailable');
  expect(classifyFailure(new Error(secretText))).toEqual({code:'adapter_failed',reason:'Agent turn failed in the connector adapter'});
  for(const error of [spawn,new Error(secretText)])expect(JSON.stringify(classifyFailure(error))).not.toMatch(/Falcon|someone/);
  // Abort reasons the server already knows produce no report; a stop or lost connection does.
  expect(classifyFailure(new Error('x'),'run_timeout')).toBeNull();
  expect(classifyFailure(new Error('x'),'server_cancelled')).toBeNull();
  expect(classifyFailure(new Error('x'),'runner_stopped')?.code).toBe('connector_stopping');
  expect(classifyFailure(new Error('x'),'connection_lost')?.code).toBe('server_unreachable');
  // An executor's own report wins, and its reason is sanitized.
  expect(classifyFailure(new Error('wrapped',{cause:new ReportedFailure(agentExited(137,null))}))).toEqual({code:'agent_exited',reason:'Agent process exited with code 137 during the turn'});
  expect(agentExited(null,'SIGKILL').reason).toBe('Agent process was ended by SIGKILL during the turn');
  expect(agentExited(null,'not a signal').reason).toBe('Agent process exited during the turn');
  expect(classifyFailure(new ReportedFailure({code:'other',reason:'token=abc <b>x</b>'}))!.reason).not.toMatch(/abc|[<>]/);
});

async function failingRun(features:Feature[],failure:Error) {
  const directory=await mkdtemp(join(tmpdir(),'synauta-failure-')),credential=join(directory,'credential');
  await writeFile(credential,'a'.repeat(64),{mode:0o600});
  try {
    const capabilities={imageInput:false,fileInput:false,fileOutput:false,tools:false,nativeSessions:false,streaming:true,cancellation:true,usage:false,readOnlyEnforced:false};
    const id=randomUUID(),message=randomUUID();
    const work:RemoteWork={features,lease:{runId:id,fencingToken:1,expiresAt:new Date(Date.now()+45000).toISOString()},instance:RunnerInstance.parse({id:randomUUID(),name:'Synthetic agent',kind:'agent',adapter:'external-agent',providerRef:'external',model:'fixture',executionTarget:`runner:${randomUUID()}`,enabled:true}),capabilities,roomId:randomUUID(),participantId:randomUUID(),handle:'agent',collaborative:false,deadlineAt:new Date(Date.now()+600000).toISOString(),deadlineReason:'run_timeout',limits:connectorLimits(RoomLimits.parse({})),context:{fromSeq:1,uptoSeq:1,triggerMessageId:message,roomTitle:'Fixture',messages:[{id:message,seq:1,author:'Owner',body:'Test',late:false,attachments:[]}],summary:null},nativeSession:null,repositoryBindingId:null};
    const calls:string[]=[];let completion:Completion|undefined;const events:unknown[]=[];
    const executor:Executor={capabilities:()=>capabilities,execute:async()=>{throw failure;}};
    const fetcher:typeof fetch=async(url,init)=>{
      const path=String(url);
      if(path.endsWith('/claim'))return Response.json({work,cancellations:[]});
      if(path.endsWith('/events')){calls.push('event');events.push(EventPost.parse(JSON.parse(String(init?.body))).event);return Response.json({cancellations:[],leases:[]});}
      if(path.endsWith('/heartbeat'))return Response.json({cancellations:[],leases:[]});
      if(path.endsWith('/complete')){calls.push('complete');completion=CompletePost.parse(JSON.parse(String(init?.body)));return Response.json({});}
      throw new Error('Unexpected test request '+path);
    };
    const client=new RunnerClient({server:'http://127.0.0.1:1',credentialFile:credential,stateDirectory:directory,instances:[]},executor,fetcher);
    const log=console.error;console.error=()=>{};
    try {await client.once();} finally {console.error=log;}
    return {calls,completion:completion!,events};
  } finally {await rm(directory,{recursive:true,force:true});}
}

it('sends the report as an event before completing, and again with the completion', async () => {
  const {calls,completion,events}=await failingRun(['failure-reports'],new Error('ACP turn failed',{cause:new ReportedFailure(agentExited(1,null),{cause:new Error(secretText)})}));
  expect(calls).toEqual(['event','complete']);
  expect(events).toEqual([{type:'failure_report',report:{code:'agent_exited',reason:'Agent process exited with code 1 during the turn'}}]);
  expect(completion).toMatchObject({status:'failed',errorCode:'adapter_failed',failure:{code:'agent_exited'}});
  expect(completion.errorDetail).toBeUndefined();
  expect(JSON.stringify(completion)).not.toMatch(/Falcon|someone/);
});

it('sends no report to a server without failure-reports, and no error text either', async () => {
  const {calls,completion}=await failingRun([],new Error(secretText));
  expect(calls).toEqual(['complete']);
  expect(completion.failure).toBeUndefined();
  expect(JSON.stringify(completion)).not.toMatch(/Falcon|someone/);
});

it('drops failure-reports first when registering with a server that does not know it', async () => {
  const directory=await mkdtemp(join(tmpdir(),'synauta-feature-test-'));const file=join(directory,'credential');await writeFile(file,'a'.repeat(64),{mode:0o600});
  try {
    const calls:{features?:string[]}[]=[];
    const fetcher:typeof fetch=async(_input,init)=>{const body=JSON.parse(String(init?.body)) as {features?:string[]};calls.push(body);return body.features?.includes('failure-reports')?new Response('{}',{status:400}):Response.json({runner:{id:randomUUID(),name:'Fixture',status:'active',online:true,lastHeartbeat:null,rotatedAt:new Date().toISOString()},instances:[]});};
    const executor:Executor={features:()=>['task-handoff','long-turns','failure-reports'],capabilities:()=>{throw new Error('No instances');},execute:async()=>{throw new Error('Must not execute');}};
    const client=new RunnerClient({server:'http://127.0.0.1:1',credentialFile:file,stateDirectory:directory,instances:[]},executor,fetcher);
    await client.register();
    expect(calls[0]?.features).toContain('failure-reports');
    expect(calls).toHaveLength(2);
    expect(calls[1]?.features).toEqual(['task-handoff','long-turns','execution-timing']);
  }finally{await rm(directory,{recursive:true,force:true});}
});
