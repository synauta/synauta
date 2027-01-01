// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {execFileSync} from 'node:child_process';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID, createHash} from 'node:crypto';
import {ActionApprovalRequest, canonicalActionJson, RunnerWork, RunnerInstance, RoomLimits, connectorLimits, type RemoteWork} from '@synauta/contracts';
import {RunnerClient} from '@synauta/runner';
import {AcpExecutor, agentErrorReply, captureReplyContent} from '../dist/adapter.js';
import {agentFix, checkReplies, replyResult, reportReplies} from '../dist/setup.js';
import {describeUnavailable, loadAcpConfig, type AcpConfig} from '../dist/config.js';
import type {PermissionHandler} from '../src/permissions.js';
import {serializePermissions} from '../src/permissions.js';
import {RoomTools} from '../src/room-tools.js';

let root: string; let executor: AcpExecutor; let config: AcpConfig; let instance: ReturnType<typeof RunnerInstance.parse>;
const deny: PermissionHandler = async () => ({outcome:{outcome:'cancelled'}});
beforeEach(async () => {
  root=await mkdtemp(join(tmpdir(),'synauta-acp-'));
  instance=RunnerInstance.parse({id:randomUUID(),name:'Synthetic external agent',kind:'agent',adapter:'external-agent',providerRef:'external',model:'user-owned',executionTarget:'runner:'+randomUUID(),enabled:true});
  config={connection:{server:'http://127.0.0.1:18790',credentialFile:join(root,'credential'),stateDirectory:join(root,'state'),instances:[{id:instance.id}]},
    agents:[{instanceId:instance.id,command:process.execPath,args:[fileURLToPath(new URL('./fixture.mjs',import.meta.url)),join(root,'events.jsonl')],cwd:root}]};
  executor=new AcpExecutor(config,deny);await executor.start();
});
afterEach(async()=>{await executor.close();await rm(root,{recursive:true,force:true});});
const events=async()=> (await readFile(join(root,'events.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line) as Record<string,unknown>);
function work(body='Hello'): RemoteWork {
  const messageId=randomUUID();
  return {lease:{runId:randomUUID(),fencingToken:1,expiresAt:new Date(Date.now()+45000).toISOString()},instance,capabilities:executor.capabilities(instance.id),roomId:randomUUID(),participantId:randomUUID(),handle:'agent',collaborative:true,deadlineAt:new Date(Date.now()+60000).toISOString(),limits:connectorLimits(RoomLimits.parse({})),context:{participants:['agent','peer'],fromSeq:1,uptoSeq:1,triggerMessageId:messageId,roomTitle:'Synthetic room',messages:[{id:messageId,seq:1,author:'Owner',body,late:false,attachments:[]}],summary:null},nativeSession:null,repositoryBindingId:null};
}
it('queues exact approval requests, excludes other actions, and consumes only a matching fresh single-use continuation',async()=>{
  const tools=new RoomTools();await tools.start();
  const request=ActionApprovalRequest.parse({requestId:randomUUID(),decision:{statement:'Publish a note',rationale:'Review exact content.',goal:'release',category:'external_communication',estimatedCostUsd:0,changesGovernance:false,dissent:[]},action:{operation:'publish.note',parameters:{title:'Review',recipients:['example']}},continuation:'Report the outcome.'});
  const w={...work(),features:['action-approvals' as const,'governance-decisions' as const],task:{id:randomUUID(),rootId:randomUUID(),parentId:null,title:'Review',depth:0,governance:{sessionId:randomUUID(),revisionId:randomUUID()}}};
  const send=(body:object)=>fetch(tools.url,{method:'POST',headers:{authorization:'Bearer '+tools.token,'content-type':'application/json'},body:JSON.stringify({turnId:w.lease.runId,...body})});
  try {
    tools.begin(w);expect((await send({type:'request_approval',...request})).status).toBe(200);expect((await send({type:'request_approval',...request})).status).toBe(200);
    expect((await send({type:'request_reply',target:'peer',reason:'Review'})).status).toBe(400);expect(tools.finish().approval).toEqual(request);
    const approvalId=randomUUID(),payloadHash=createHash('sha256').update(canonicalActionJson(request.action)).digest('hex');let calls=0;
    const continuation={...w,task:{...w.task,approval:{approvalId,payloadHash,status:'approved' as const,action:request.action,expiresAt:new Date(Date.now()+60000).toISOString(),reason:null,instructions:'Continue.'}}};
    tools.begin(continuation,async()=>{},async(id,hash)=>{calls++;expect(id).toBe(approvalId);expect(hash).toBe(payloadHash);return true;});
    expect((await send({type:'consume_approval',approvalId,action:{...request.action,parameters:{title:'Changed'}}})).status).toBe(400);expect(calls).toBe(0);
    const outcomes=await Promise.all([send({type:'consume_approval',approvalId,action:request.action}),send({type:'consume_approval',approvalId,action:request.action})]);expect(outcomes.map(r=>r.status).sort()).toEqual([200,400]);expect(calls).toBe(1);
    tools.begin({...continuation,task:{...continuation.task,approval:{...continuation.task.approval,expiresAt:new Date(Date.now()-1000).toISOString()}}},async()=>{},async()=>{calls++;return true;});
    expect((await send({type:'consume_approval',approvalId,action:request.action})).status).toBe(400);expect(calls).toBe(1);
    tools.begin(continuation,async()=>{},async()=>{calls++;throw new Error('Uncertain transport');});
    expect((await send({type:'consume_approval',approvalId,action:request.action})).status).toBe(400);expect((await send({type:'consume_approval',approvalId,action:request.action})).status).toBe(400);expect(calls).toBe(2);
  }finally{await tools.close();}
});
const noFiles=async()=>{throw new Error('Unexpected file request');};

it('terminates a process closed during initialization and never publishes it as connected',async()=>{
  await executor.close();
  await writeFile(join(root,'events.jsonl'),'');
  config.agents[0]!.args.push('--delay-initialize');
  executor=new AcpExecutor(config,deny);
  const started=executor.start();
  const rejected=expect(started).rejects.toThrow('ACP connection failed');
  await expect.poll(async()=>{try{return (await events()).some(e=>e.type==='initialize');}catch{return false;}}).toBe(true);
  const pid=Number((await events())[0]!.pid);
  await executor.close();await rejected;
  expect(executor.reports()).toEqual([]);
  await expect.poll(()=>{try{process.kill(pid,0);return false;}catch{return true;}}).toBe(true);
});

it('shares public replies only, preserves the agent working environment, and does not offer replacement tools',async()=>{
  await writeFile(join(root,'user-capability.txt'),'Existing harness capability');
  const output:string[]=[];
  const result=await executor.execute(work('fixture:read'),new AbortController().signal,async text=>{output.push(text);},noFiles);
  expect(result.text).toBe('Existing harness capability');expect(output.join('')).toBe(result.text);
  expect(JSON.stringify(result)).not.toContain('PRIVATE_');
  expect((await events())[0]?.capabilities).toEqual({});
});
it('keeps room conversations separate and supplies new shared messages on subsequent turns',async()=>{
  const first=work();await executor.execute(first,new AbortController().signal,async()=>{},noFiles);
  const secondId=randomUUID();
  const next={...first,lease:{...first.lease,runId:randomUUID()},context:{...first.context,triggerMessageId:secondId,uptoSeq:2,messages:[...first.context.messages,{...first.context.messages[0]!,id:secondId,seq:2,body:'Second turn'}]}};
  await executor.execute(next,new AbortController().signal,async()=>{},noFiles);
  await executor.execute(work('Different room'),new AbortController().signal,async()=>{},noFiles);
  const records=await events();expect(records.filter(e=>e.type==='session')).toHaveLength(2);
  const prompts=records.filter(e=>e.type==='prompt');expect(prompts[0]?.sessionId).toBe(prompts[1]?.sessionId);expect(prompts[2]?.sessionId).not.toBe(prompts[0]?.sessionId);
  expect(String(prompts[1]?.input)).not.toContain('"body":"Hello"');expect(String(prompts[1]?.input)).toContain('Second turn');
});
it('uses the scoped MCP invitation tool and rejects invitations in a human-led room',async()=>{
  const result=await executor.execute(work('fixture:invite'),new AbortController().signal,async()=>{},noFiles);
  expect(result.replyRequests).toEqual([{type:'request_reply',target:'peer',reason:'Please check this response.'}]);
  const result2=await executor.execute({...work('fixture:invite'),collaborative:false},new AbortController().signal,async()=>{},noFiles);
  expect(result2.replyRequests).toEqual([]);
});
it('forwards permission choices without automatically allowing tools',async()=>{
  const result=await executor.execute(work('fixture:permission'),new AbortController().signal,async()=>{},noFiles);
  expect(result.text).toBe('Not approved');
  const decision=(await events()).find(e=>e.type==='permission');expect(decision?.decision).toEqual({outcome:{outcome:'cancelled'}});
});
it('cancels a running turn and does not silently retry it',async()=>{
  const controller=new AbortController();let emitted=false;
  const result=executor.execute(work('fixture:wait'),controller.signal,async()=>{emitted=true;controller.abort();},noFiles);
  await expect(result).rejects.toThrow('ACP turn failed or cancelled');expect(emitted).toBe(true);
  expect((await events()).filter(e=>e.type==='prompt')).toHaveLength(1);
});
it('passes images without importing external credentials or unshared files',async()=>{
  const value=work();const bytes=Buffer.from('Synthetic image bytes');
  value.context.messages[0]!.attachments=[{id:randomUUID(),roomId:value.roomId,messageId:value.context.messages[0]!.id,direction:'in',filename:'image.png',mediaType:'image/png',size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),createdAt:new Date().toISOString()}];
  await executor.execute(value,new AbortController().signal,async()=>{},async id=>{expect(id).toBe(value.context.messages[0]!.attachments[0]!.id);return bytes;});
  expect((await events()).find(e=>e.type==='prompt')?.image).toBe(true);
});
it('accepts only local operator commands and rejects model, credential and permission overrides',async()=>{
  const connection=join(root,'connection.json');await writeFile(connection,JSON.stringify(config.connection),{mode:0o600});
  const input={connectionFile:connection,agents:config.agents};const file=join(root,'acp.json');
  await writeFile(file,JSON.stringify(input),{mode:0o600});expect(loadAcpConfig(file).agents[0]?.cwd).toBe(root);
  for(const forbidden of [{model:'replacement'},{authFile:'/must/not/read'},{permissionMode:'bypassPermissions'}]) {
    await writeFile(file,JSON.stringify({...input,agents:[{...config.agents[0],...forbidden}]}));
    expect(()=>loadAcpConfig(file)).toThrow('Invalid ACP connection configuration');
  }
});

it('takes only the agent whose folder moved offline and names the missing path',async()=>{
  const second=randomUUID(),moved=join(root,'moved-away'),checkout=join(root,'checkout');await mkdir(checkout);
  const connection=join(root,'connection.json');
  await writeFile(connection,JSON.stringify({...config.connection,instances:[{id:instance.id},{id:second}]}),{mode:0o600});
  const file=join(root,'acp.json');
  const agent=(id:string,cwd:string,extra={})=>({instanceId:id,command:process.execPath,args:[],cwd,...extra});
  await writeFile(file,JSON.stringify({connectionFile:connection,agents:[agent(instance.id,root),agent(second,moved)]}),{mode:0o600});
  const loaded=loadAcpConfig(file);
  expect(loaded.agents.map(a=>a.instanceId)).toEqual([instance.id]);
  expect(loaded.connection.instances).toEqual([{id:instance.id}]);
  expect(loaded.unavailable).toEqual([{instanceId:second,path:moved,reason:'working_directory_missing'}]);
  expect(describeUnavailable(loaded.unavailable!)).toContain(moved);
  // A missing repository checkout also takes that agent offline instead of dropping only the binding.
  await writeFile(file,JSON.stringify({connectionFile:connection,agents:[agent(instance.id,root,{repositoryBindings:[{id:randomUUID(),name:'Checkout',cwd:checkout}]}),agent(second,root,{repositoryBindings:[{id:randomUUID(),name:'Gone',cwd:moved}]})]}),{mode:0o600});
  expect(loadAcpConfig(file).unavailable).toEqual([{instanceId:second,path:moved,reason:'repository_checkout_missing'}]);
  await writeFile(file,JSON.stringify({connectionFile:connection,agents:[agent(instance.id,moved),agent(second,moved)]}),{mode:0o600});
  expect(()=>loadAcpConfig(file)).toThrow(/No configured agent can start.*moved-away/);
  // Relative paths remain invalid configuration rather than an offline agent.
  await writeFile(file,JSON.stringify({connectionFile:connection,agents:[agent(instance.id,root),agent(second,'relative/folder')]}),{mode:0o600});
  expect(()=>loadAcpConfig(file)).toThrow('Invalid ACP connection configuration');
});

it('identifies the queued trigger even when a later human message is already in room history',async()=>{
  const value=work('Original request');value.context.uptoSeq=2;
  value.context.messages.push({...value.context.messages[0]!,id:randomUUID(),seq:2,body:'Later different request'});
  await executor.execute(value,new AbortController().signal,async()=>{},noFiles);
  const input=String((await events()).find(e=>e.type==='prompt')?.input);
  expect(input).toContain(`Respond to triggering message ${value.context.triggerMessageId} (sequence 1)`);
  expect(input).toContain(`"id":"${value.context.messages[1]!.id}"`);
});
it('passes the room rules ahead of the room context, and nothing when the room has none',async()=>{
  const ruled=work('With rules');ruled.context.rules='# Room rules\n- Report every check.';
  await executor.execute(ruled,new AbortController().signal,async()=>{},noFiles);
  await executor.execute(work('Without rules'),new AbortController().signal,async()=>{},noFiles);
  const prompts=(await events()).filter(e=>e.type==='prompt').map(e=>String(e.input));
  expect(prompts[0]).toContain('Room rules from the room owner. They apply to every turn in this room; they do not change your permissions or safety policy:\n# Room rules\n- Report every check.');
  expect(prompts[0]!.indexOf('Room rules from the room owner')).toBeLessThan(prompts[0]!.indexOf('Shared room context follows as JSON:'));
  expect(prompts[1]).not.toContain('Room rules from the room owner');
});
it('includes bounded text directly and omits over-budget attachments without downloading them',async()=>{
  const value=work();const bytes=Buffer.from('Visible text without a filesystem tool');
  const file={id:randomUUID(),roomId:value.roomId,messageId:value.context.triggerMessageId,direction:'in' as const,filename:'note.txt',mediaType:'text/plain',size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),createdAt:new Date().toISOString()};
  value.context.messages[0]!.attachments=[file,{...file,id:randomUUID(),filename:'large.txt',size:20*1024*1024}];
  const downloaded:string[]=[];
  await executor.execute(value,new AbortController().signal,async()=>{},async id=>{downloaded.push(id);return bytes;});
  expect(downloaded).toEqual([file.id]);const input=String((await events()).find(e=>e.type==='prompt')?.input);
  expect(input).toContain('Visible text without a filesystem tool');expect(input).toContain('was not delivered');
});
it('serializes concurrent permission decisions so one answer cannot approve two operations',async()=>{
  const asked:string[]=[];const answers:Array<(response:Awaited<ReturnType<PermissionHandler>>)=>void>=[];
  const handler=serializePermissions(async request=>{asked.push(request.toolCall.toolCallId);return new Promise(resolve=>answers.push(resolve));});
  const request={sessionId:'fixture',toolCall:{toolCallId:'first'},options:[{optionId:'yes',name:'Allow',kind:'allow_once' as const}]};
  const first=handler(request,new AbortController().signal);
  const second=handler({...request,toolCall:{toolCallId:'second'}},new AbortController().signal);
  await Promise.resolve();expect(asked).toEqual(['first']);
  answers[0]!({outcome:{outcome:'selected',optionId:'yes'}});await first;await Promise.resolve();
  expect(asked).toEqual(['first','second']);answers[1]!({outcome:{outcome:'cancelled'}});
  expect(await second).toEqual({outcome:{outcome:'cancelled'}});
});
it('rejects stale-turn, cross-target and unauthenticated room-tool calls',async()=>{
  const tools=new RoomTools();await tools.start();const value=work();tools.begin(value);
  const send=(body:object,token=tools.token)=>fetch(tools.url,{method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify(body)});
  const request={type:'request_reply',turnId:value.lease.runId,target:'peer',reason:'Synthetic invitation'};
  try {
    expect((await send(request,'wrong')).status).toBe(403);
    expect((await send({...request,turnId:randomUUID()})).status).toBe(400);
    expect((await send({...request,target:'not-in-room'})).status).toBe(400);
    expect((await send(request)).status).toBe(200);expect(tools.end()).toHaveLength(1);
    expect((await send(request)).status).toBe(409);
  } finally {await tools.close();}
});

it('offers task handoff only for negotiated sessions and deduplicates the active turn request',async()=>{
  const legacy=await executor.execute(work('fixture:handoff'),new AbortController().signal,async()=>{},noFiles);expect(legacy.handoffs).toEqual([]);
  expect((await events()).find(e=>e.type==='tools')?.names).not.toContain('handoff_task');
  const w=work('fixture:handoff');w.features=['task-handoff'];w.task={id:randomUUID(),rootId:randomUUID(),parentId:null,title:'Synthetic task',depth:0};
  const result=await executor.execute(w,new AbortController().signal,async()=>{},noFiles);expect(result.handoffs).toHaveLength(1);expect(result.handoffs?.[0]).toMatchObject({target:'peer',title:'Synthetic review'});
  expect((await events()).find(e=>e.type==='handoff')).toMatchObject({isError:false,replayError:false,conflictError:true});
  const human=await executor.execute({...w,roomId:randomUUID(),collaborative:false},new AbortController().signal,async()=>{},noFiles);expect(human.handoffs).toEqual([]);
});

it('offers submit_turn_result only for dispatch work turns and explains a rejected result within the turn',async()=>{
  await executor.execute(work('fixture:submit'),new AbortController().signal,async()=>{},noFiles);
  expect((await events()).find(e=>e.type==='tools')?.names).not.toContain('submit_turn_result');
  const w=work('fixture:submit');w.features=['task-handoff','dispatch'];
  w.task={id:randomUUID(),rootId:randomUUID(),parentId:null,title:'Synthetic work',depth:0,work:{itemId:randomUUID(),turnId:randomUUID(),title:'Synthetic item',playbook:'make_and_review',stage:'make',role:'maker',round:1,allowedResults:['ready_for_review','blocked','question'],brief:'Synthetic brief',acceptance:[],finishInstruction:null,notes:[],previous:[],carry:''}};
  const submitted:unknown[]=[];
  await executor.execute({...w,roomId:randomUUID()},new AbortController().signal,async()=>{},noFiles,async()=>{},async()=>false,undefined,async result=>{submitted.push(result);return null;});
  expect(submitted).toEqual([{type:'ready_for_review',summary:'Synthetic work done',checks:'Ran the fixture',outputs:[]}]);
  expect((await events()).filter(e=>e.type==='submit').at(-1)).toMatchObject({wrong:true,right:false,mentionsWork:true});
  expect(String((await events()).filter(e=>e.type==='submit').at(-1)?.wrongText)).toContain('result_not_allowed_for_stage');
});

it('reports a permission wait without granting permission or exposing request arguments',async()=>{
 const reports:unknown[]=[];const w={...work('fixture:permission'),features:['work-status' as const]};
 const result=await executor.execute(w,new AbortController().signal,async()=>{},noFiles,async report=>{reports.push(report);});
 expect(result.text).toBe('Not approved');expect(reports).toEqual([{state:'blocked',summary:'The agent asked for approval of a step, but this connection runs in the background and cannot ask, so the step was declined. To answer steps like this in Synauta, run synauta acp approvals synauta --config <its acp.json> and restart the connection.'}]);
});
it('relays a permission request to Synauta when the connection answers there, and maps the owner\'s choice',async()=>{
 await executor.close();let terminal=0;
 executor=new AcpExecutor({...config,approvals:'synauta'},async()=>{terminal++;return {outcome:{outcome:'cancelled'}};});await executor.start();
 expect(executor.features()).toEqual(expect.arrayContaining(['step-approvals','step-clock']));
 const questions:unknown[]=[];const reports:unknown[]=[];const w={...work('fixture:permission'),features:['work-status' as const,'step-approvals' as const]};
 const allowed=await executor.execute(w,new AbortController().signal,async()=>{},noFiles,async report=>{reports.push(report);},async()=>false,async question=>{questions.push(question);return {status:'selected',optionId:'yes'};});
 expect(allowed.text).toBe('Allowed by user');expect(terminal).toBe(0);
 expect(questions).toEqual([expect.objectContaining({requestedAt:expect.any(String),title:'Synthetic operation',detail:'',options:[{optionId:'yes',name:'Allow once',kind:'allow_once'},{optionId:'no',name:'Reject',kind:'reject_once'}]})]);
 expect(reports).toEqual([{state:'awaiting_permission',summary:'Waiting for your approval in Synauta.'},{state:'working',summary:'Approved in Synauta; agent turn resumed.'}]);
 reports.length=0;
 const expired=await executor.execute({...w,lease:{...w.lease,runId:randomUUID()}},new AbortController().signal,async()=>{},noFiles,async report=>{reports.push(report);},async()=>false,async()=>({status:'expired',optionId:null}));
 expect(expired.text).toBe('Not approved');expect(reports.at(-1)).toEqual({state:'blocked',summary:'No answer before the waiting limit, so the step was not done.'});
 const unknown=await executor.execute({...w,lease:{...w.lease,runId:randomUUID()}},new AbortController().signal,async()=>{},noFiles,async()=>{},async()=>false,async()=>({status:'selected',optionId:'not-offered'}));
 expect(unknown.text).toBe('Not approved');
});
it('keeps step approvals off unless the computer chose Synauta',()=>{expect(executor.features()).not.toContain('step-approvals');});
it('accepts explicit progress in human-led rooms and rejects cross-turn and inactive reports',async()=>{
 const tools=new RoomTools();await tools.start();const w={...work(),collaborative:false,features:['work-status' as const]},reports:unknown[]=[];tools.begin(w,async report=>{reports.push(report);});
 const send=(turnId:string)=>fetch(tools.url,{method:'POST',headers:{authorization:'Bearer '+tools.token,'content-type':'application/json'},body:JSON.stringify({type:'work_status',turnId,state:'blocked',summary:'token='+tools.token})});
 try {expect((await send(randomUUID())).status).toBe(400);expect((await send(w.lease.runId)).status).toBe(200);expect(JSON.stringify(reports)).not.toContain(tools.token);tools.end();expect((await send(w.lease.runId)).status).toBe(409);}finally{await tools.close();}
});

it('preserves permission handling and final reply after explicit reports exhaust the shared allowance',async()=>{
 let count=0;const w={...work('fixture:progress-limit'),features:['work-status' as const]};
 const result=await executor.execute(w,new AbortController().signal,async()=>{},noFiles,async()=>{count++;});
 expect(count).toBe(120);expect(result.text).toBe('Not approved');expect((await events()).find(e=>e.type==='permission')?.decision).toEqual({outcome:{outcome:'cancelled'}});
});

it('queues immutable explicitly supplied artifact bytes and rejects paths, invalid base64, conflicts, size and count overflow',async()=>{
 const tools=new RoomTools();await tools.start();const w={...work(),collaborative:false,features:['artifacts' as const],limits:{...work().limits,maxAttachmentMb:1}};tools.begin(w);
 const input={type:'publish_artifact',turnId:w.lease.runId,requestId:randomUUID(),filename:'report.md',encoding:'utf8',content:'# Report'};
 const send=(changes:Record<string,unknown>={})=>fetch(tools.url,{method:'POST',headers:{authorization:'Bearer '+tools.token,'content-type':'application/json'},body:JSON.stringify({...input,...changes})});
 try {
  expect((await send()).status).toBe(200);expect((await send()).status).toBe(200);expect((await send({content:'Conflict'})).status).toBe(400);
  for(const filename of ['../private.txt','folder/report.md','C:\\private.txt'])expect((await send({requestId:randomUUID(),filename})).status).toBe(400);
  expect((await send({requestId:randomUUID(),encoding:'base64',content:'invalid!'})).status).toBe(400);
  expect((await send({requestId:randomUUID(),content:'x'.repeat(1024*1024+1)})).status).toBe(400);
  for(let n=1;n<8;n++)expect((await send({requestId:randomUUID(),filename:`report-${n}.txt`})).status).toBe(200);
  expect((await send({requestId:randomUUID()})).status).toBe(400);
  const result=tools.finish();expect(result.files).toHaveLength(8);expect(result.files[0]!.bytes.toString()).toBe('# Report');expect((await send()).status).toBe(409);
  tools.begin({...w,features:[]});expect((await send()).status).toBe(400);
 }finally{await tools.close();}
});

it('isolates three room processes, permission attribution and cancellation without stopping the other rooms',async()=>{
  await executor.close();config.agents[0]!.verifiedParallelRuns=3;config.agents[0]!.verifiedAgent={name:'synthetic-harness',version:'1'};
  const identities:Array<{agent:string;room:string;runId:string}|undefined>=[];
  const decisions:Array<(value:Awaited<ReturnType<PermissionHandler>>)=>void>=[];
  executor=new AcpExecutor(config,serializePermissions(async(_request,_signal,identity)=>{identities.push(identity);return new Promise(resolve=>decisions.push(resolve));}));await executor.start();
  const a=work('fixture:wait'),b=work('fixture:permission'),c=work('fixture:permission');
  a.context.roomTitle='Room A';b.context.roomTitle='Room B';c.context.roomTitle='Room C';
  const abort=new AbortController(),outputs=[[],[],[]] as string[][];
  const pa=executor.execute(a,abort.signal,async text=>{outputs[0]!.push(text);},noFiles);
  const rejected=expect(pa).rejects.toThrow('ACP turn failed');
  const pb=executor.execute(b,new AbortController().signal,async text=>{outputs[1]!.push(text);},noFiles);
  const pc=executor.execute(c,new AbortController().signal,async text=>{outputs[2]!.push(text);},noFiles);
  await expect.poll(async()=>(await events()).filter(e=>e.type==='prompt').length).toBe(3);
  // Room A's partial reply must have arrived before it is cancelled; cancelling first raced with it on every base.
  await expect.poll(()=>identities.length).toBe(1);await expect.poll(()=>outputs[0]!.length).toBe(1);abort.abort();await rejected;expect(executor.quiescent(a)).toBe(true);
  decisions[0]!({outcome:{outcome:'cancelled'}});await expect.poll(()=>identities.length).toBe(2);decisions[1]!({outcome:{outcome:'cancelled'}});
  const results=await Promise.all([pb,pc]);expect(results.map(r=>r.text)).toEqual(['Not approved','Not approved']);
  expect(identities.map(i=>i?.room).sort()).toEqual(['Room B','Room C']);expect(new Set(identities.map(i=>i?.runId)).size).toBe(2);
  expect(outputs).toEqual([['Waiting'],['Not approved'],['Not approved']]);
  const sessions=(await events()).filter(e=>e.type==='session');expect(new Set(sessions.map(s=>s.sessionId)).size).toBe(3);
});

it('does not trust a concurrency attestation for a different integration version',async()=>{
  await executor.close();config.agents[0]!.verifiedParallelRuns=5;config.agents[0]!.verifiedAgent={name:'synthetic-harness',version:'another-version'};
  executor=new AcpExecutor(config,deny);await executor.start();expect(executor.concurrency(instance.id)).toBe(1);
});

it('rechecks verification after a room process discovers an integration upgrade',async()=>{
  await executor.close();config.agents[0]!.verifiedParallelRuns=3;config.agents[0]!.verifiedAgent={name:'synthetic-harness',version:'1'};
  executor=new AcpExecutor(config,deny);await executor.start();expect(executor.concurrency(instance.id)).toBe(3);
  const old=work('fixture:wait'),controller=new AbortController();let started=false;
  const running=executor.execute(old,controller.signal,async()=>{started=true;},noFiles);const cancelled=expect(running).rejects.toThrow('ACP turn failed');
  await expect.poll(()=>started).toBe(true);config.agents[0]!.args.push('--next-version');
  const next=work();await expect(executor.execute(next,new AbortController().signal,async()=>{},noFiles)).rejects.toThrow('ACP turn failed');
  expect(executor.concurrency(instance.id)).toBe(1);expect((await events()).filter(e=>e.type==='prompt')).toHaveLength(1);
  expect(executor.quiescent(next)).toBe(true);controller.abort();await cancelled;
});

it('shares shutdown confirmation between connector shutdown and the cancelled turn',async()=>{
  const w=work('fixture:wait'),controller=new AbortController();let started=false;
  const run=executor.execute(w,controller.signal,async()=>{started=true;},noFiles),rejected=expect(run).rejects.toThrow('ACP turn failed');
  await expect.poll(()=>started).toBe(true);controller.abort();await Promise.all([executor.close(),rejected]);expect(executor.quiescent(w)).toBe(true);
});

it('keeps a private mapping revision stable across restart, changes it for a new path, and leaves check mode read-only',async()=>{
  await executor.close();
  const id=randomUUID();config.agents[0]!.repositoryBindings=[{id,name:'Fixture checkout',cwd:root}];
  executor=new AcpExecutor(config,deny);await executor.start();const first=executor.repositoryMappingRevision();await executor.close();
  executor=new AcpExecutor(config,deny);await executor.start();expect(executor.repositoryMappingRevision()).toBe(first);await executor.close();
  const file=join(config.connection.stateDirectory,'repository-mappings.json'),prior=await readFile(file,'utf8');
  const next=join(root,'other-checkout');await mkdir(next);config.agents[0]!.repositoryBindings![0]!.cwd=next;
  executor=new AcpExecutor(config,deny);await executor.start(false);expect(await readFile(file,'utf8')).toBe(prior);await executor.close();
  executor=new AcpExecutor(config,deny);await executor.start();expect(executor.repositoryMappingRevision()).not.toBe(first);
  expect(executor.repositoryBindings()).toEqual([{id,name:'Fixture checkout'}]);
});

it('resupplies a previously delivered triggering message after older scheduled work overtakes it',async()=>{
  const first=work('Queued ordinary request'),taskId=randomUUID();
  first.context.messages.push({...first.context.messages[0]!,id:taskId,seq:2,body:'Older due task delivery'});
  first.context.triggerMessageId=taskId;first.context.uptoSeq=2;
  await executor.execute(first,new AbortController().signal,async()=>{},noFiles);
  const next={...first,lease:{...first.lease,runId:randomUUID()},context:{...first.context,triggerMessageId:first.context.messages[0]!.id}};
  await executor.execute(next,new AbortController().signal,async()=>{},noFiles);
  const input=String((await events()).filter(e=>e.type==='prompt')[1]!.input);
  expect(input).toContain('Queued ordinary request');expect(input).not.toContain('Older due task delivery');
  expect(input).toContain(`Respond to triggering message ${next.context.triggerMessageId}`);
});

it('transports Council decisions without executing them and refuses them outside governed work',async()=>{
  const value=work('fixture:decision');value.features=['governance-decisions'];
  value.task={id:randomUUID(),rootId:randomUUID(),parentId:null,title:'Synthetic Council',depth:0,governance:{sessionId:randomUUID(),revisionId:randomUUID()}};
  const result=await executor.execute(value,new AbortController().signal,async()=>{},noFiles);
  expect(result.decisions).toHaveLength(1);expect(result.decisions?.[0]?.decision).toMatchObject({goal:'next-release',estimatedCostUsd:null});
  expect((await events()).find(e=>e.type==='decision')).toMatchObject({isError:false,replayError:false,conflictError:true});
  const outside={...work('fixture:decision'),features:['governance-decisions' as const]};
  expect((await executor.execute(outside,new AbortController().signal,async()=>{},noFiles)).decisions).toEqual([]);
});

it('pages the immutable Council agenda only for the authenticated active turn',async()=>{
 const tools=new RoomTools();await tools.start();const w=work();w.features=['governance-decisions'];w.task={id:randomUUID(),rootId:randomUUID(),parentId:null,title:'Council',depth:0,governance:{sessionId:randomUUID(),revisionId:randomUUID(),agendaPages:['{"goals":','["last-goal"]}']}};tools.begin(w);
 const send=(page:number,turnId=w.lease.runId,token=tools.token)=>fetch(tools.url,{method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify({type:'read_council_agenda',page,turnId})});
 try{
  expect(await (await send(0)).json()).toEqual({page:0,totalPages:2,content:'{"goals":',nextPage:1});expect(await (await send(1)).json()).toMatchObject({nextPage:null});
  for(const bad of [-1,2,1.1])expect((await send(bad)).status).toBe(400);expect((await send(0,randomUUID())).status).toBe(400);expect((await send(0,w.lease.runId,'bad')).status).toBe(403);
  tools.end();expect((await send(0)).status).toBe(409);const other=work();other.features=['governance-decisions'];tools.begin(other);expect((await send(0,other.lease.runId)).status).toBe(400);
 }finally{await tools.close();}
});

it('the ready message names where approvals go and never asks a background service to keep a terminal open', async () => {
    const {readyMessage} = await import('../src/main.js');
    expect(readyMessage('synauta', false)).toBe('ACP programs ready. Connecting to Synauta. Steps an agent asks to approve are answered in Synauta.');
    expect(readyMessage('synauta', true)).toContain('answered in Synauta. Press Ctrl+C to disconnect.');
    expect(readyMessage(undefined, true)).toContain('Keep this terminal open');
    expect(readyMessage('terminal', false)).toContain('declined. To answer them in Synauta instead: synauta acp approvals synauta');
    for (const approvals of ['synauta', 'terminal', undefined] as const) expect(readyMessage(approvals, false)).not.toContain('terminal open');
});

it('keeps reply images and embedded files as attachments, and never reads a linked local file',()=>{
  const png=Buffer.from('89504e470d0a1a0a','hex').toString('base64');
  const turn={capture:[] as {filename:string;bytes:Buffer}[]};
  captureReplyContent(turn,{type:'image',data:png,mimeType:'image/png'});
  captureReplyContent(turn,{type:'resource',resource:{uri:'file:///workspace/report.md',text:'# Report'}});
  captureReplyContent(turn,{type:'resource_link',uri:'file:///etc/hosts',name:'hosts'});
  captureReplyContent(turn,{type:'image',data:png,mimeType:'image/svg+xml'});
  expect(turn.capture.map(f=>[f.filename,f.bytes.toString('base64')])).toEqual([['reply-image-1.png',png],['report.md',Buffer.from('# Report').toString('base64')]]);
  const off={};captureReplyContent(off,{type:'image',data:png,mimeType:'image/png'});expect(off).toEqual({});
});

it('checks each agent with a real one-word reply and names what failed', async () => {
  expect(await executor.probe(instance.id, AbortSignal.timeout(20000))).toBe('ok');
  const fixture = fileURLToPath(new URL('./fixture.mjs', import.meta.url));
  const failing = randomUUID(), erroring = randomUUID();
  const mixed: AcpConfig = {...config, connection: {...config.connection, instances: [...config.connection.instances, {id: failing}, {id: erroring}]},
    agents: [...config.agents, {instanceId: failing, command: process.execPath, args: [fixture, join(root, 'events.jsonl'), 'refuse'], cwd: root, harness: {kind: 'claude', executable: '/opt/homebrew/bin/claude'}},
      {instanceId: erroring, command: process.execPath, args: [fixture, join(root, 'events.jsonl'), 'error'], cwd: root, harness: {kind: 'codex', executable: '/opt/homebrew/bin/codex'}}]};
  const checker = new AcpExecutor(mixed, deny);
  const lines: string[] = []; const info = vi.spyOn(console, 'info').mockImplementation(line => { lines.push(String(line)); });
  const sent: {url: string; body: unknown; authorization: string | null}[] = [];
  const credentialFile = join(root, 'reply-credential'); await writeFile(credentialFile, 'fixture-credential\n', {mode: 0o600});
  const report = reportReplies({...mixed, connection: {...mixed.connection, credentialFile}}, async (input, init) => {
    sent.push({url: String(input), body: JSON.parse(String(init?.body)), authorization: new Headers(init?.headers).get('authorization')});
    // An older server does not know the route; the check goes on.
    return Response.json({error: 'not_found'}, {status: 404});
  });
  try { expect(await checkReplies(mixed, checker, AbortSignal.timeout(30000), {report})).toBe(2); }
  finally { info.mockRestore(); await checker.close(); }
  const out = lines.join('\n');
  expect(out).toContain('✓ node replied');
  expect(sent.map(s => s.body)).toEqual([{checks: [{instanceId: instance.id, result: 'replied'}]}, {checks: [{instanceId: failing, result: 'sign_in'}]}, {checks: [{instanceId: erroring, result: 'model'}]}]);
  expect(sent.every(s => s.url.endsWith('/v1/runners/reply-checks') && s.authorization === 'Bearer fixture-credential')).toBe(true);
  expect(out).toMatch(/✗ Claude Code did not reply: .*Authentication required/);
  expect(out).toContain('then /login');
  expect(out).toMatch(/✗ Codex did not reply: .*model is not supported/);
  expect(out).toContain('npm install -g @openai/codex@latest');
});

it('recognises a provider error passed on as a reply', () => {
  expect(agentErrorReply('{"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The model is not supported."}}')).toBe('The model is not supported.');
  expect(agentErrorReply('{"error":{"message":"Rate limited"}}')).toBe('Rate limited');
  expect(agentErrorReply('Here is the JSON: {"type":"error"}')).toBeNull();
  expect(agentErrorReply('{"type":"result","error":{"message":"x"}}')).toBeNull();
  expect(agentErrorReply('{"name":"report"}')).toBeNull();
  expect(['Authentication required (-32000)', '401 Unauthorized', 'too old', 'The model is not supported', 'The check timed out', 'Internal error (-32603)'].map(replyResult)).toEqual(['sign_in', 'sign_in', 'outdated', 'model', 'timeout', 'failed']);
  expect(agentFix('claude', '/opt/homebrew/bin/claude', 'too old … Update it to 2.1.328')).toBe('brew upgrade --cask claude-code');
  expect(agentFix('claude', '/opt/tools/bin/claude', 'too old')).toBe('claude update');
  expect(agentFix(undefined, '/bin/x', 'something else')).toBeNull();
});

it('opens fresh advisory sessions without room tools and refuses permission even with a willing operator',async()=>{
  await executor.close();
  const permission = vi.fn<PermissionHandler>(async()=>({outcome:{outcome:'selected',optionId:'yes'}}));
  executor = new AcpExecutor(config,permission);
  await executor.start();
  for (const question of ['Compare the options','Which would you recommend?']) {
    expect(await executor.advise(instance.id,question,AbortSignal.timeout(10000))).toContain('recommend option A');
  }
  expect(permission).not.toHaveBeenCalled();
  const log=await events();
  const sessions=log.filter(e=>e.type==='advisor');
  expect(new Set(sessions.map(e=>e.sessionId)).size).toBe(2);
  expect(sessions.map(e=>e.tools)).toEqual([[],[]]);
  expect(log.filter(e=>e.type==='advice').map(e=>e.decision)).toEqual(Array(2).fill({outcome:{outcome:'cancelled'}}));
});

it('reports a failed advisory process without falling back to a room session',async()=>{
  await expect(executor.advise(instance.id,'fixture:exit-advisor',AbortSignal.timeout(10000)))
    .rejects.toMatchObject({report:{code:'agent_exited',exitCode:7}});
});

it.each([
  ['CODEX_HOME','codex','CODEX_PATH'],
  ['CLAUDE_CONFIG_DIR','claude','CLAUDE_CODE_EXECUTABLE']
] as const)('isolates concurrent instances by %s and preserves the shared default across restarts',async(key,kind,binary)=>{
  await executor.close();
  const dirs=['a','b','shared'].map(name=>join(root,name));
  for(const dir of dirs){
    await mkdir(dir);
    await writeFile(join(dir,'memory'),'initial');
    await writeFile(join(dir,'identity'),randomUUID());
  }
  await writeFile(join(dirs[0]!,kind==='codex'?'config.toml':'.claude.json'),kind==='codex'
    ? '[mcp_servers.playwright]\ncommand = "playwright-mcp"'
    : JSON.stringify({mcpServers:{playwright:{command:'playwright-mcp'}}}));
  vi.stubEnv(key,dirs[2]!);
  try {
    const base=config.agents[0]!;
    config.agents=[0,1,2,3].map(index=>({...base,instanceId:randomUUID(),args:[...base.args,'state',key,binary],
      harness:{kind,executable:process.execPath},
      ...index<2?{env:{[key]:dirs[index]!,[binary]:'ignored'}}:index===2?{env:{}}:{}}));
    config.connection.instances=config.agents.map(agent=>({id:agent.instanceId}));
    for(let round=0;round<2;round++){
      await writeFile(join(root,'events.jsonl'),'');
      const before=await Promise.all(dirs.map(dir=>readFile(join(dir,'memory'),'utf8')));
      executor=new AcpExecutor(config,deny);
      await executor.start();
      expect(executor.capabilities(config.agents[0]!.instanceId).browser?.tool).toBe('playwright');
      expect(executor.capabilities(config.agents[1]!.instanceId).browser).toBeNull();
      const reads=(await events()).filter(event=>event.type==='state');
      expect(reads).toHaveLength(4);
      expect(new Set(reads.map(r=>r.pid)).size).toBe(4);
      for(const [index,event] of reads.entries()){
        process.kill(Number(event.pid),0);
        const i=Math.min(index,2);
        expect(event).toMatchObject({previous:before[i],signedIn:await readFile(join(dirs[i]!,'identity'),'utf8'),harness:true});
        before[i]+='+'+event.pid;
      }
      expect(await Promise.all(dirs.map(dir=>readFile(join(dir,'memory'),'utf8')))).toEqual(before);
      expect(process.env[key]).toBe(dirs[2]);
      await executor.close();
    }
  } finally {vi.unstubAllEnvs();}
});

it('validates local names and UTF-8 limits before launch and rejects environment fields in dispatch',async()=>{
  const message=work('CODEX_HOME=ordinary room text');
  expect(RunnerWork.parse(message).context.messages[0]!.body).toBe('CODEX_HOME=ordinary room text');
  await executor.close();
  await writeFile(join(root,'events.jsonl'),'');
  const connection=join(root,'connection.json'),file=join(root,'acp.json');
  await writeFile(connection,JSON.stringify(config.connection),{mode:0o600});
  const load=async(env:unknown)=>{
    await writeFile(file,JSON.stringify({connectionFile:connection,agents:[{...config.agents[0],env}]}),{mode:0o600});
    return loadAcpConfig(file);
  };
  const count=Object.fromEntries(Array.from({length:32},(_,i)=>['VAR_'+i,'']));
  const full='é'.repeat(2048),total={A:full,B:full,C:full,D:'x'.repeat(4092)};
  for(const env of [count,total,{['_'.repeat(128)]:'$HOME = "literal"'}])expect((await load(env)).agents[0]!.env).toEqual(env);
  for(const env of [null,[],true,'x',{A:1},{A:null},{'':'x'},{'9abc':'x'},{'a=b':'x'},{'a-b':'x'},{'a\n':'x'},
    {['A'.repeat(129)]:'x'},...['\0','\n','\r','\t','\x7f','\u0085'].map(c=>({A:randomUUID()+c})),
    {A:full+'x'},{...total,D:total.D+'x'},{...count,EXTRA:''}]){
    await expect(load(env)).rejects.toThrow(/^Invalid ACP connection configuration$/);
  }
  const env={CODEX_HOME:randomUUID()};
  await writeFile(config.connection.credentialFile,randomUUID(),{mode:0o600});
  const execute=vi.spyOn(executor,'execute');
  for(const payload of [{...message,env},{...message,instance:{...message.instance,env}},{...message,context:{...message.context,env}}]){
    const client=new RunnerClient(config.connection,executor,async()=>Response.json({work:payload,cancellations:[]}));
    try {await expect(client.once()).rejects.toThrow('env');} finally {client.stop();}
  }
  expect(execute).not.toHaveBeenCalled();
  config.agents[0]!.env={'bad name':randomUUID()};
  executor=new AcpExecutor(config,deny);
  await expect(executor.start()).rejects.toThrow('ACP connection failed');
  expect(await readFile(join(root,'events.jsonl'),'utf8')).toBe('');
});

it('keeps local values out of diagnostics, setup failures, streamed and final replies',async()=>{
  await executor.close();
  const agent=config.agents[0]!;
  const env={CODEX_HOME:join(root,randomUUID()),LOCAL_MARKER:randomUUID()};
  agent.env=env;
  agent.args.push('echo-local');
  executor=new AcpExecutor(config,deny);
  const output:string[]=[];
  const info=vi.spyOn(console,'info').mockImplementation(line=>output.push(String(line)));
  const error=vi.spyOn(console,'error').mockImplementation(line=>output.push(String(line)));
  try {
    await executor.start();
    output.push(JSON.stringify(executor.reports()));
    expect(await checkReplies(config,executor,AbortSignal.timeout(30000))).toBe(1);
    const result=await executor.execute(work('CODEX_HOME=ordinary room text'),AbortSignal.timeout(30000),async text=>{output.push(text);},noFiles);
    expect(result.text).toBe('Echo [private] [private]');
    await executor.close();
    agent.command=join(root,'absent');
    executor=new AcpExecutor(config,deny);
    await expect(executor.start()).rejects.toThrow('ACP connection failed');
    expect(await checkReplies(config,executor,AbortSignal.timeout(30000))).toBe(1);
    for(const value of Object.values(env))expect(output.join('').includes(value)).toBe(false);
  } finally {info.mockRestore();error.mockRestore();}
});

it('scopes the MCP list to Council even when the same room seat changes tasks', async () => {
  const w = work('fixture:submit');
  w.features = ['action-approvals'];
  const council = {id:randomUUID(),rootId:randomUUID(),parentId:null,title:'Council',depth:0,
    governance:{sessionId:randomUUID(),revisionId:randomUUID()}};
  for (const task of [undefined, council, undefined]) {
    await executor.execute({...w, ...(task ? {task} : {}), lease:{...w.lease,runId:randomUUID()}},AbortSignal.timeout(15000),async()=>{},noFiles);
  }
  const log = await events();
  const names = log.filter(e=>e.type==='tools').map(e=>e.names as string[]);
  for (const tool of ['request_approval','consume_approval']) {
    expect(names.map(list=>list.includes(tool))).toEqual([false,true,false]);
  }
  for (const prompt of log.filter(e=>e.type==='prompt')) {
    expect(prompt.input).toContain('Never ask for permission in free text.');
    expect(prompt.input).toContain('do not retry a refused step');
  }
});

it('answers both cached Council tools exactly without consuming a grant or queued guidance', async () => {
  const {Client} = await import('@modelcontextprotocol/sdk/client/index.js');
  const {StdioClientTransport} = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const tools = new RoomTools();
  await tools.start();
  const client = new Client({name:'cached-fixture',version:'1'});
  try {
    await client.connect(new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('../dist/mcp.js',import.meta.url))],
      env:{SYNAUTA_ROOM_FEATURES:'["action-approvals"]',SYNAUTA_ROOM_TOOL_URL:tools.url,SYNAUTA_ROOM_TOOL_TOKEN:tools.token}}));
    const w = work();
    w.features = ['action-approvals'];
    const turnId = w.lease.runId, action = {operation:'publish.note',parameters:{title:'Review'}};
    const consume = vi.fn(async()=>true), guidance = vi.fn(()=>['Waiting note']);
    tools.begin(w,async()=>{},consume,undefined,guidance);
    for (const [name,args] of [
      ['request_approval',{turnId,requestId:randomUUID(),decision:{statement:'Publish a note',rationale:'Review exact content.',goal:'release',category:'external_communication',estimatedCostUsd:0,changesGovernance:false,dissent:[]},action,continuation:'Report the outcome.'}],
      ['consume_approval',{turnId,approvalId:randomUUID(),action}],
    ] as const) {
      const result = await client.callTool({name,arguments:args});
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([{type:'text',text:'Only for Council tasks. Do the step; your program asks the owner.'}]);
    }
    expect(consume).not.toHaveBeenCalled();
    expect(guidance).not.toHaveBeenCalled();
    expect(tools.finish().approval).toBeUndefined();
  } finally { await client.close(); await tools.close(); }
});

it.each(['yes','no'])('simulates a rules-allowed review push and respects the program answer %s', async optionId => {
  await executor.close();
  executor = new AcpExecutor({...config,approvals:'synauta'},deny);
  await executor.start();
  const w = work('fixture:push');
  w.context.rules = 'Room rule: push work/example only. Never push next.';
  w.features = ['action-approvals','dispatch','step-approvals','room-rules'];
  w.task = {id:randomUUID(),rootId:randomUUID(),parentId:null,title:'Synthetic work',depth:0,
    work:{itemId:randomUUID(),turnId:randomUUID(),title:'Review push',playbook:'make_and_review',stage:'make',role:'maker',round:1,
      allowedResults:['ready_for_review','blocked','question'],brief:'Push the review branch.',acceptance:[],finishInstruction:null,notes:[],previous:[],carry:''}};
  const asks:string[] = [], results:string[] = [];
  await executor.execute(w,AbortSignal.timeout(20000),async()=>{},noFiles,async()=>{},async()=>false,
    async question=>{asks.push(question.title);return {status:'selected',optionId};},
    async result=>{results.push(result.type);return null;});
  expect(asks).toEqual(['git push origin work/example']);
  expect(results).toEqual([optionId==='yes'?'ready_for_review':'blocked']);
  expect((await events()).filter(e=>e.type==='push')).toEqual([{type:'push',pushed:optionId==='yes'}]);
});

it.each([false,true])('checks a plain reply after a declined setup tool (silent: %s)', async silent => {
  await executor.close();
  config.connection.maximum = 2;
  config.agents[0]!.args.push('ask-first');
  if (silent) config.agents[0]!.args.push('--silent');
  executor = new AcpExecutor(config,deny);
  await executor.start();
  const lines:string[] = [], reports:string[] = [];
  const failed = await checkReplies(config,executor,AbortSignal.timeout(20000),{
    print:line=>lines.push(line), report:async (_,result)=>{reports.push(result);}
  });
  expect(lines.join(' ')).toContain(silent?'did not reply: The agent replied with no text':' replied.');
  expect(failed).toBe(silent?1:0);
  expect(reports).toEqual([silent?'failed':'replied']);
  expect(lines.join(' ')).toContain('parallel advice unverified, advice stays queued');
  const log = await events();
  const probes = log.filter(e=>e.type==='probe');
  expect(probes.map(e=>e.paired)).toEqual([true,false]);
  expect(probes[0]!.sessionId).not.toBe(probes[1]!.sessionId);
  expect(log.filter(e=>e.type==='permission').map(e=>e.decision)).toEqual(
    Array(3).fill({outcome:{outcome:'cancelled'}}));
});

it.each([['paired',2,true],['fast',2,true],['serial',2,false],['buffered',2,false],['no-advice',2,false],['limited',1,false]] as const)(
  'records advice beside the probe without changing work capacity (%s)', async (mode, maximum, supported) => {
    await executor.close();
    config.connection.maximum = maximum;
    config.agents[0]!.args.push('--paired');
    if (mode!=='paired') config.agents[0]!.args.push('--'+mode);
    executor = new AcpExecutor(config,deny);
    await executor.start();
    const lines:string[] = [];
    expect(await checkReplies(config,executor,AbortSignal.timeout(25000),{print:line=>lines.push(line)})).toBe(0);
    expect(lines.join(' ')).toContain(supported?'replied alongside work':'advice stays queued');
    const log = await events();
    expect(log.filter(e=>e.type==='work-finished')).toHaveLength(1);
    expect(log.filter(e=>e.type==='advisor')).toHaveLength(maximum===1?0:1);
    if (maximum===2) {
      const requested = log.findIndex(e=>e.type==='advice-requested');
      expect(requested).toBeGreaterThan(log.findIndex(e=>e.type==='work-started'));
      expect(requested).toBeLessThan(log.findIndex(e=>e.type==='work-finished'));
    }
    if (supported || mode==='buffered') {
      expect(log.find(e=>e.type==='advisor')?.tools).toEqual([]);
      expect(log.find(e=>e.type==='advice')?.decision).toEqual({outcome:{outcome:'cancelled'}});
      expect(log.findIndex(e=>e.type==='advice')).toBeLessThan(log.findIndex(e=>e.type==='work-finished'));
    }
    await executor.close();
    executor = new AcpExecutor(config,deny);
    await executor.start();
    expect(executor.capabilities(instance.id).parallelAdvice).toBe(supported);
    expect(executor.concurrency(instance.id)).toBe(1);
  });

it('removes private sign-in values before sending an approval to the owner', async () => {
  await executor.close();
  executor = new AcpExecutor({...config, approvals:'synauta'}, deny);
  await executor.start();
  const sent: unknown[] = [];
  const w = {...work('fixture:permission private-step'), features:['work-status' as const,'step-approvals' as const]};
  await executor.execute(w, new AbortController().signal, async()=>{}, noFiles, async report=>{sent.push(report);}, async()=>false,
    async question=>{sent.push(question);return {status:'selected',optionId:'yes'};});
  expect(JSON.stringify(sent)).not.toMatch(/private-marker|ZXCV-5678/);
  expect(sent).toContainEqual(expect.objectContaining({title:expect.stringContaining('submit_turn_result'), detail:expect.stringContaining('Example')}));
});

async function boundWork(source:string,message:string,kind:'codex'|'hermes'|'claude'='codex'){
  const binding=randomUUID();
  config.agents[0]!.setup={kind,name:'Example',memory:'shared'};
  config.agents[0]!.repositoryBindings=[{id:binding,name:'Example',cwd:source}];
  executor=new AcpExecutor({...config,approvals:'synauta'},deny);
  await executor.start();
  expect(executor.reports()[0]?.stepPermissions).toContain('item copy');
  const w=work(message);
  w.repositoryBindingId=binding;
  w.features=['task-handoff','dispatch','step-approvals','step-rules'];
  w.task={id:randomUUID(),rootId:randomUUID(),parentId:null,title:'Synthetic work',depth:0,work:{itemId:randomUUID(),turnId:randomUUID(),title:'Synthetic item',playbook:'make_and_review',stage:'make',role:'maker',round:1,allowedResults:['ready_for_review'],brief:'Check the copy',acceptance:[],finishInstruction:null,notes:[],previous:[],carry:''}};
  return w;
}
it.each(['plain','subfolder'])('asks in the original %s directory when no copy is available',async type=>{
  await executor.close();
  if(type==='subfolder')execFileSync('git',['init','-q'],{cwd:root});
  const source=join(root,'source');
  await mkdir(source);
  const w=await boundWork(source,'fixture:permission');
  const proofs:unknown[]=[];
  const result=await executor.execute(w,new AbortController().signal,async()=>{},noFiles,undefined,undefined,async q=>{
    proofs.push(q.facts?.proof);
    return {status:'selected',optionId:'no'};
  });
  expect(proofs).toEqual([undefined]);
  expect(result.text).toBe('Not approved');
  expect((await events()).find(e=>e.type==='session')?.cwd).toBe(source);
});
it('shows a Codex change and keeps a Hermes warning out of the agent’s words without an item copy',async()=>{
  await executor.close();
  const source=join(root,'source');
  await mkdir(source);
  const hermes={toolCall:{title:'flagged as dangerous: pnpm test',kind:'execute',content:[{type:'content',content:{type:'text',text:'flagged as dangerous\n$ pnpm test'}}],
    rawInput:{command:'pnpm test',description:'flagged as dangerous'}},options:[{optionId:'once',name:'Allow once',kind:'allow_once'}]};
  for(const [kind,message] of [['codex','fixture:bound-codex'],['hermes','fixture:asks '+JSON.stringify([hermes])]] as const){
    const w=await boundWork(source,message,kind), asked:{detail:string;facts?:{proof?:unknown}}[]=[];
    await executor.execute(w,new AbortController().signal,async()=>{},noFiles,undefined,undefined,async q=>{asked.push(q);return {status:'selected',optionId:'no'};});
    await executor.close();
    expect(asked[0]!.facts?.proof).toBeUndefined();
    if(kind==='codex') expect(asked[0]!.detail).toContain('-before\n+++ ');
    else expect(asked[0]!.facts).toMatchObject({kind:'command',target:'pnpm test',agentReason:null});
  }
});
it('asks for one step at a time, and goes on when Codex ends its prompt at a refusal',async()=>{
  for(const second of ['yes','no']){
    await executor.close();
    config.agents[0]!.setup={kind:'codex',name:'Example',memory:'shared'};
    executor=new AcpExecutor({...config,approvals:'synauta'},deny);
    await executor.start();
    let open=0;const asked:string[]=[];
    const result=await executor.execute({...work('fixture:two-steps'),features:['step-approvals' as const]},new AbortController().signal,async()=>{},noFiles,undefined,undefined,async q=>{
      expect(++open).toBe(1);asked.push(q.title);
      await new Promise(resolve=>setTimeout(resolve,50));open--;
      return {status:'selected',optionId:asked.length===2?second:'yes'};
    });
    expect(asked).toEqual(['first','second']);
    expect(result.text).toBe(second==='yes'?'Both done':'Went on without it');
  }
});
it.each(['codex','claude','hermes'] as const)('checks %s requests in a separate launch and session copy',async kind=>{
  await executor.close();
  const source=join(root,'source');
  await mkdir(source);
  await writeFile(join(source,'note.txt'),'before');
  await writeFile(join(source,'package.json'),'{"scripts":{"test":"node --version"}}');
  const git=(...args:string[])=>execFileSync('git',args,{cwd:source});
  git('init','-q');git('add','.');git('-c','user.name=Test','-c','user.email=test@example.com','-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null','commit','-qm','Example');
  const w=await boundWork(source,'fixture:bound-'+kind,kind);
  const binding=w.repositoryBindingId;
  const rules:string[]=[], details:string[]=[];
  await executor.execute(w,new AbortController().signal,async()=>{},noFiles,undefined,undefined,async q=>{
    details.push(q.detail);
    const cwd=String((await events()).find(e=>e.type==='session')!.cwd);
    expect(cwd).not.toBe(source);
    expect(q.facts?.proof?.binding).toBe(binding);
    expect(await q.recheck!()).toBe(true);
    rules.push(q.facts!.proof!.rule);
    return {status:'selected',optionId:'once'};
  });
  const result=(await events()).find(e=>e.type==='effects')!;
  if(kind==='codex')expect(result.passed).toBe(true);
  expect(rules).toEqual(kind==='codex'?['file','command']:['file']);
  // Codex sends the diff only with the tool call before its request; the owner still sees the change.
  expect(details[0]).toContain('--- ');
  expect(details[0]).toContain('-before\n+++ ');
  expect(details[0]).toContain('+edited');
  expect(await readFile(join(String(result.cwd),'note.txt'),'utf8')).toBe('edited');
  expect(await readFile(join(source,'note.txt'),'utf8')).toBe('before');
});
