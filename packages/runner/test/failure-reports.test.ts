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

// Synthetic turn content and a synthetic credential that must reach neither the server nor the log.
const credential='sk-'+'q'.repeat(32);
const secretText=`the secret plan for project Falcon at /workspace/someone/work with ${credential}`;
const leaked=/Falcon|someone|qqqqqqqq/;

it('classifies failures into documented codes with parameters only, never text', () => {
  const spawn=Object.assign(new Error(`spawn ${secretText} ENOENT`),{code:'ENOENT',syscall:'spawn'});
  expect(classifyFailure(new Error('ACP process failed to start',{cause:spawn}))).toEqual({code:'agent_start_failed',errno:'ENOENT'});
  expect(classifyFailure(new Error('turn failed',{cause:new Error(`401 Unauthorized: ${secretText}`)}))).toEqual({code:'agent_auth_required'});
  expect(classifyFailure(new Error(`429 Too Many Requests ${secretText}`))).toEqual({code:'agent_rate_limited'});
  expect(classifyFailure(new Error(`Model overloaded ${secretText}`))).toEqual({code:'agent_unavailable'});
  expect(classifyFailure(Object.assign(new Error('write failed'),{code:'ENOSPC'}))).toEqual({code:'resource_exhausted',errno:'ENOSPC'});
  expect(classifyFailure(new Error('Repository binding has no local mapping'))).toEqual({code:'repository_unavailable'});
  expect(classifyFailure(new Error(secretText))).toEqual({code:'adapter_failed'});
  // A word that looks like an error or signal name but is not on the closed lists is dropped (review round 2).
  expect(classifyFailure(Object.assign(new Error('spawn failed'),{code:'EMBARGOFRIDAY',syscall:'spawn'}))).toEqual({code:'agent_start_failed'});
  expect(classifyFailure(Object.assign(new Error('write failed'),{code:'ENOSPC',cause:Object.assign(new Error('x'),{code:'EMBARGOFRIDAY'})}))).toEqual({code:'resource_exhausted',errno:'ENOSPC'});
  expect(agentExited(null,'SIGNOFF')).toEqual({code:'agent_exited'});
  expect(agentExited(3,'SIGNOFF')).toEqual({code:'agent_exited',exitCode:3});
  expect(agentExited(3,'SIGKILL')).toEqual({code:'agent_exited',signal:'SIGKILL'});
  // An executor's own report that does not validate becomes the fixed code `other`.
  expect(classifyFailure(new ReportedFailure({code:secretText} as never))).toEqual({code:'other'});
  expect(classifyFailure(new ReportedFailure({code:'agent_start_failed',errno:'EMBARGOFRIDAY'} as never))).toEqual({code:'other'});
  expect(new ReportedFailure({code:secretText} as never).message).toBe('Connector failure');
  // An errno-like code that is not an errno is ignored, not passed on.
  expect(classifyFailure(Object.assign(new Error('x'),{code:secretText,syscall:'spawn'}))).toEqual({code:'agent_start_failed'});
  // Abort reasons the server already knows produce no report; a stop or lost connection does.
  expect(classifyFailure(new Error('x'),'run_timeout')).toBeNull();
  expect(classifyFailure(new Error('x'),'server_cancelled')).toBeNull();
  expect(classifyFailure(new Error('x'),'runner_stopped')).toEqual({code:'connector_stopping'});
  expect(classifyFailure(new Error('x'),'connection_lost')).toEqual({code:'server_unreachable'});
  // An executor's own report wins.
  expect(classifyFailure(new Error('wrapped',{cause:new ReportedFailure(agentExited(137,null),{cause:new Error(secretText)})}))).toEqual({code:'agent_exited',exitCode:137});
  expect(agentExited(null,'SIGKILL')).toEqual({code:'agent_exited',signal:'SIGKILL'});
  expect(agentExited(null,secretText)).toEqual({code:'agent_exited'});
  expect(new ReportedFailure(agentExited(2,null)).message).toBe('Agent process exited with code 2 during the turn');
});

async function failingRun(features:Feature[],failure:Error) {
  const directory=await mkdtemp(join(tmpdir(),'synauta-failure-')),credentialFile=join(directory,'credential');
  await writeFile(credentialFile,'a'.repeat(64),{mode:0o600});
  try {
    const capabilities={imageInput:false,fileInput:false,fileOutput:false,tools:false,nativeSessions:false,streaming:true,cancellation:true,usage:false,readOnlyEnforced:false};
    const id=randomUUID(),message=randomUUID();
    const work:RemoteWork={features,lease:{runId:id,fencingToken:1,expiresAt:new Date(Date.now()+45000).toISOString()},instance:RunnerInstance.parse({id:randomUUID(),name:'Synthetic agent',kind:'agent',adapter:'external-agent',providerRef:'external',model:'fixture',executionTarget:`runner:${randomUUID()}`,enabled:true}),capabilities,roomId:randomUUID(),participantId:randomUUID(),handle:'agent',collaborative:false,deadlineAt:new Date(Date.now()+600000).toISOString(),deadlineReason:'run_timeout',limits:connectorLimits(RoomLimits.parse({})),context:{fromSeq:1,uptoSeq:1,triggerMessageId:message,roomTitle:'Fixture',messages:[{id:message,seq:1,author:'Owner',body:'Test',late:false,attachments:[]}],summary:null},nativeSession:null,repositoryBindingId:null};
    const calls:string[]=[];let completion:Completion|undefined;const events:unknown[]=[];const bodies:string[]=[];
    const executor:Executor={capabilities:()=>capabilities,execute:async()=>{throw failure;}};
    const fetcher:typeof fetch=async(url,init)=>{
      const path=String(url);bodies.push(String(init?.body ?? ''));
      if(path.endsWith('/claim'))return Response.json({work,cancellations:[]});
      if(path.endsWith('/events')){calls.push('event');events.push(EventPost.parse(JSON.parse(String(init?.body))).event);return Response.json({cancellations:[],leases:[]});}
      if(path.endsWith('/heartbeat'))return Response.json({cancellations:[],leases:[]});
      if(path.endsWith('/complete')){calls.push('complete');completion=CompletePost.parse(JSON.parse(String(init?.body)));return Response.json({});}
      throw new Error('Unexpected test request '+path);
    };
    const client=new RunnerClient({server:'http://127.0.0.1:1',credentialFile,stateDirectory:directory,instances:[]},executor,fetcher);
    // The connector's log is captured, not discarded: it must not carry the error text either.
    const logged:string[]=[];const log=console.error;console.error=(...parts:unknown[])=>{logged.push(parts.map(String).join(' '));};
    try {await client.once();} finally {console.error=log;}
    return {calls,completion:completion!,events,logged,bodies};
  } finally {await rm(directory,{recursive:true,force:true});}
}

it('sends the report as an event before completing, and again with the completion, and logs only the code', async () => {
  const {calls,completion,events,logged,bodies}=await failingRun(['failure-reports'],new Error('ACP turn failed',{cause:new ReportedFailure(agentExited(1,null),{cause:new Error(secretText)})}));
  expect(calls).toEqual(['event','complete']);
  expect(events).toEqual([{type:'failure_report',report:{code:'agent_exited',exitCode:1}}]);
  expect(completion).toMatchObject({status:'failed',errorCode:'adapter_failed',failure:{code:'agent_exited',exitCode:1}});
  expect(completion.errorDetail).toBeUndefined();
  expect(bodies.join('\n')).not.toMatch(leaked);
  expect(logged.some(line=>line.includes('failed: agent_exited (Agent process exited with code 1 during the turn).'))).toBe(true);
  expect(logged.join('\n')).not.toMatch(leaked);
});

it('logs and sends no error text from nested causes when the outer error looks safe', async () => {
  const {completion,logged,bodies}=await failingRun(['failure-reports'],new Error('ACP turn failed or cancelled.',{cause:new Error('Prompt failed',{cause:new Error(secretText)})}));
  expect(completion.failure).toEqual({code:'adapter_failed'});
  expect(logged.join('\n')).not.toMatch(leaked);
  expect(bodies.join('\n')).not.toMatch(leaked);
});

it('replaces an invalid executor report with `other` before logging or sending it, and still completes the turn', async () => {
  for(const invalid of [{code:secretText},{code:'agent_start_failed',errno:'EMBARGOFRIDAY'},{code:'agent_exited',signal:'SIGNOFF'},{code:'agent_exited',exitCode:1,signal:'SIGKILL'}]) {
    const {calls,completion,events,logged,bodies}=await failingRun(['failure-reports'],new Error('ACP turn failed',{cause:new ReportedFailure(invalid as never,{cause:new Error(secretText)})}));
    expect(calls,JSON.stringify(invalid)).toEqual(['event','complete']);
    expect(events).toEqual([{type:'failure_report',report:{code:'other'}}]);
    expect(completion).toMatchObject({status:'failed',failure:{code:'other'}});
    const out=bodies.join('\n')+logged.join('\n');
    expect(out).not.toMatch(leaked);
    expect(out).not.toMatch(/EMBARGOFRIDAY|SIGNOFF/);
  }
});

it('drops an error code from the turn that only looks like a system name', async () => {
  const {completion,logged,bodies}=await failingRun(['failure-reports'],new Error('ACP process failed to start',{cause:Object.assign(new Error(secretText),{code:'EMBARGOFRIDAY',syscall:'spawn'})}));
  expect(completion.failure).toEqual({code:'agent_start_failed'});
  expect(bodies.join('\n')+logged.join('\n')).not.toMatch(/EMBARGOFRIDAY|Falcon/);
});

it('sends no report to a server without failure-reports, and no error text either', async () => {
  const {calls,completion,logged,bodies}=await failingRun([],new Error(secretText));
  expect(calls).toEqual(['complete']);
  expect(completion.failure).toBeUndefined();
  expect(bodies.join('\n')).not.toMatch(leaked);
  expect(logged.join('\n')).not.toMatch(leaked);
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

it.each([
  ['The model is not supported', 'unsupported_model', 'agent_unavailable'],
  ['Failed to start synauta_room', 'room_tools_start_failed', 'adapter_failed'],
])('reports %s without sending private diagnostics and downgrades for older servers', async (message, code, fallback) => {
  const error = new Error(message + ' ' + secretText);
  const {events, completion, logged, bodies} = await failingRun(['failure-reports', 'work-failures'], error);
  expect(events).toEqual([{type:'failure_report', report:{code}}]);
  expect(completion).toMatchObject({status:'failed', failure:{code}});
  expect([...logged, ...bodies].join(' ')).not.toMatch(leaked);
  expect((await failingRun(['failure-reports'], error)).completion.failure).toEqual({code:fallback});
});
