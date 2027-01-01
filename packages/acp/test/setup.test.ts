// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {mkdtemp,mkdir,rm,symlink,chmod,readFile,writeFile,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {AcpExecutor} from '../dist/adapter.js';
import {checkReplies,savedAgents,setApprovals,startSetup,loadSetup,claimSetup,pollSetup,retireSetups,chooseWorkingFolder,existingConnections,otherInstallation,extendConnection,setupOrigin,quoteArgument,chooseAgents,detectAgents,agentName,machineSlug,findExecutable,type DetectedAgent} from '../dist/setup.js';
import {loadAcpConfig} from '../dist/config.js';
let root:string;
beforeEach(async()=>{root=await mkdtemp(join(tmpdir(),'synauta-setup-'));});
afterEach(async()=>{await rm(root,{recursive:true,force:true});});
const agents=()=>[{name:'Existing Codex',kind:'codex' as const,config:{instanceId:randomUUID(),command:process.execPath,args:[],cwd:root,harness:{kind:'codex' as const,executable:process.execPath}}}];
function answers(map:Record<string,string>) {
  return async(question:string,fallback='')=>{
    for(const [prefix,value] of Object.entries(map))if(question.startsWith(prefix))return value;
    return fallback;
  };
}
const detected=(cwd:string):DetectedAgent[]=>[
  {kind:'claude',label:'Claude Code',config:{command:process.execPath,args:[],cwd,harness:{kind:'claude',executable:process.execPath}},missing:null},
  {kind:'codex',label:'Codex',config:null,missing:'its ACP adapter codex-acp is not installed',install:'@agentclientprotocol/codex-acp'},
  {kind:'hermes',label:'Hermes',config:{command:process.execPath,args:['acp'],cwd},missing:null},
];
it('names agents after the computer and adds every ready agent by default',async()=>{
  const selected=await chooseAgents(answers({}),'Jessy’s MacBook Pro',root,detected(root));
  expect(selected.map(a=>[a.name,a.kind])).toEqual([['jessy-s-macbook-pro-claude','claude'],['jessy-s-macbook-pro-hermes','hermes']]);
  expect(selected[0]!.config).toMatchObject({command:process.execPath,cwd:root,harness:{kind:'claude',executable:process.execPath}});
  expect(selected[1]!.config.args).toEqual(['acp']);expect(selected[0]!.config.instanceId).not.toBe(selected[1]!.config.instanceId);
});
it('picks by number, adds custom programs, and keeps names unique',async()=>{
  const program=join(root,'my agent');await writeFile(program,'#!/bin/sh\nexit 99\n',{mode:0o700});
  let more=0;
  const ask=async(question:string,fallback='')=>{
    if(question.startsWith('Connect which'))return '2, 3';
    if(question.startsWith('ACP program'))return program;
    if(question.startsWith('Arguments'))return '["--acp"]';
    if(question.startsWith('Add another custom'))return more++ ? 'no' : 'yes';
    return fallback;
  };
  const selected=await chooseAgents(ask,'jsw-mbp16',root,detected(root),findExecutable);
  expect(selected.map(a=>a.name)).toEqual(['jsw-mbp16-hermes','jsw-mbp16-my-agent','jsw-mbp16-my-agent-2']);
  expect(selected[1]).toMatchObject({kind:'custom',config:{command:program,args:['--acp'],cwd:root}});
});
it('asks for the working folder and never defaults to the home folder',async()=>{
  const asked:string[]=[];
  const ask=(answers:string[])=>async(question:string,fallback='')=>{asked.push(question+'|'+fallback);return answers.shift() ?? fallback;};
  expect(await chooseWorkingFolder(ask([]),root,'/home/someone')).toBe(root);
  expect(asked.at(-1)).toBe('Working folder for these agents|'+root);
  await expect(chooseWorkingFolder(ask([]),root,root)).rejects.toThrow('existing working folder');
  expect(asked.at(-1)).toContain('not your home folder)|');
  expect(await chooseWorkingFolder(ask(['',join(root,'missing'),root]),root,root)).toBe(root);
});
it('rejects numbers outside the list and requires an installed custom program',async()=>{
  await expect(chooseAgents(answers({'Connect which':'4'}),'m',root,detected(root))).rejects.toThrow('1 to 3');
  await expect(chooseAgents(answers({'Connect which':'3','ACP program':'relative'}),'m',root,detected(root))).rejects.toThrow('absolute path');
});
it('offers only the custom program when nothing is detected, and labels machines safely',async()=>{
  expect(machineSlug('  ')).toBe('computer');expect(agentName('A/B','claude',['a-b-claude'])).toBe('a-b-claude-2');
  expect(agentName('Studio','hermes-qa',['studio-hermes'])).toBe('studio-hermes-qa');
  const ask=answers({'ACP program':process.execPath,'Add another':'no'});
  expect((await chooseAgents(ask,'m',root,[]))[0]).toMatchObject({kind:'custom',name:'m-node'});
});
it('gives the command that installs a missing adapter',async()=>{
  const lines:string[]=[];const info=vi.spyOn(console,'info').mockImplementation(line=>{lines.push(String(line));});
  try{await chooseAgents(answers({}),'m',root,detected(root));}finally{info.mockRestore();}
  expect(lines.join('\n')).toContain('npm install -g @agentclientprotocol/codex-acp');
});
it('detects installed agents without running them',async()=>{
  const seen:string[]=[];
  const found=await detectAgents(root,async name=>{seen.push(name);return name==='claude'||name==='hermes'?'/bin/'+name:null;},root);
  expect(found.map(a=>[a.kind,!!a.config])).toEqual([['claude',false],['hermes',true]]);
  expect(found[0]!.missing).toContain('claude-agent-acp');
  expect(found[0]!.install).toBe('@agentclientprotocol/claude-agent-acp');
});
it('restricts pairing origins and quotes local paths without shell interpolation',()=>{
  expect(setupOrigin('https://example.invalid/')).toBe('https://example.invalid');
  expect(setupOrigin('http://127.0.0.1:1234')).toBe('http://127.0.0.1:1234');
  for(const input of ['http://example.invalid','https://user:secret@example.invalid','https://example.invalid/path','https://example.invalid/?token=x','file:///tmp/setup'])expect(()=>setupOrigin(input)).toThrow();
  expect(quoteArgument("path'$(cmd)" )).toBe("'path'\\''$(cmd)'");
});
it('keeps the local credential and harness configuration out of the claim',async()=>{
  await chmod(root,0o755);
  const directory=await startSetup('https://example.invalid','My computer',agents(),root);
  expect((await stat(directory)).mode & 0o077).toBe(0);
  const {pending,token}=await loadSetup(directory);expect(JSON.stringify(pending.claim)).not.toContain(token);expect(JSON.stringify(pending.claim)).not.toContain(root);expect(JSON.stringify(pending.claim)).not.toContain(process.execPath);
  expect(pending.agents[0]!.harness?.executable).toBe(process.execPath);
  await chmod(join(directory,'credential'),0o644);await expect(loadSetup(directory)).rejects.toThrow('private');
});
it('refuses symlinked private roots and recovery files',async()=>{
  const link=join(root,'link');await symlink(root,link);
  await expect(startSetup('https://example.invalid','My computer',agents(),link)).rejects.toThrow('symbolic');
  const directory=await startSetup('https://example.invalid','My computer',agents(),root);
  await rm(join(directory,'setup.json'));await symlink(join(directory,'credential'),join(directory,'setup.json'));
  await expect(loadSetup(directory)).rejects.toThrow('regular');
});
it('rejects server-supplied command fields and mismatched registrations before writing executable config',async()=>{
  const directory=await startSetup('https://example.invalid','My computer',agents(),root);
  const {pending}=await loadSetup(directory);const id=randomUUID();
  await claimSetup(directory,async()=>Response.json({id,expiresAt:new Date().toISOString(),fingerprint:pending.claim.credentialHash.slice(0,16).toUpperCase().match(/.{4}/g)!.join('-')}));
  const malicious:typeof fetch=async()=>Response.json({status:'approved',runnerId:randomUUID(),registrations:[{...pending.claim.agents[0],id:randomUUID(),command:'untrusted'}]});
  await expect(pollSetup(directory,malicious)).rejects.toThrow();
  await expect(readFile(join(directory,'acp.json'))).rejects.toMatchObject({code:'ENOENT'});
  const mismatch:typeof fetch=async()=>Response.json({status:'approved',runnerId:randomUUID(),registrations:[{...pending.claim.agents[0],id:randomUUID(),localId:randomUUID()}]});
  await expect(pollSetup(directory,mismatch)).rejects.toThrow('Unexpected');
});

it('asks to connect, sends no credential, and polls the request (1a, 6a)',async()=>{
  const directory=await startSetup('https://example.invalid','My computer',agents(),root);
  const {pending,token}=await loadSetup(directory);expect(pending.claim).not.toHaveProperty('code');expect(pending.claim.previousAgent).toBeNull();
  const id=randomUUID(),calls:{url:string;auth:string|null;body:string}[]=[];
  const fingerprint=pending.claim.credentialHash.slice(0,16).toUpperCase().match(/.{4}/g)!.join('-');
  const server:typeof fetch=async(input,init)=>{
    const headers=new Headers(init?.headers);calls.push({url:String(input),auth:headers.get('authorization'),body:String(init?.body)});
    return String(input).endsWith('/v1/device-requests')?Response.json({id,expiresAt:new Date().toISOString(),fingerprint}):Response.json({status:'waiting',runnerId:null,registrations:[]});
  };
  const claim=await claimSetup(directory,server);
  expect(claim).toMatchObject({url:`https://example.invalid/#device=${id}`,fingerprint});
  expect(calls[0]).toMatchObject({url:'https://example.invalid/v1/device-requests',auth:null});expect(calls[0]!.body).not.toContain(token);expect(JSON.parse(calls[0]!.body)).not.toHaveProperty('code');
  expect(await pollSetup(directory,server)).toEqual({status:'waiting',file:null});
  expect(calls[1]).toMatchObject({url:'https://example.invalid/v1/device-requests/poll',auth:'Bearer '+token});
});
it('sends only an agent id of the earlier connection as a reconnect hint, never its credential (3b, 6a)',async()=>{
  const previous=randomUUID();
  const directory=await startSetup('https://example.invalid','My computer',agents(),root,'synauta',{agent:previous,directory:join(root,'earlier')});
  const {pending,token}=await loadSetup(directory);const bodies:string[]=[];
  const fingerprint=pending.claim.credentialHash.slice(0,16).toUpperCase().match(/.{4}/g)!.join('-');
  await claimSetup(directory,async(_input,init)=>{bodies.push(String(init?.body));return Response.json({id:randomUUID(),expiresAt:new Date().toISOString(),fingerprint});});
  expect(JSON.parse(bodies[0]!)).toEqual({credentialHash:pending.claim.credentialHash,deviceName:'My computer',agents:pending.claim.agents,previousAgent:previous});
  expect(bodies[0]).not.toContain(token);
});
// An earlier connection of this computer whose credential was revoked in Synauta.
async function earlier(instance:string){
  const dir=join(root,'earlier');await mkdir(dir,{mode:0o700});
  await writeFile(join(dir,'credential'),'e'.repeat(64)+'\n',{mode:0o600});
  await writeFile(join(dir,'connection.json'),JSON.stringify({server:'https://example.invalid',credentialFile:'credential',stateDirectory:'state',instances:[{id:instance}]}),{mode:0o600});
  await writeFile(join(dir,'acp.json'),JSON.stringify({connectionFile:'connection.json',approvals:'synauta',agents:[{instanceId:instance,command:process.execPath,args:[],cwd:root}]}),{mode:0o600});
  return dir;
}
async function approvedAs(directory:string,ids:(localId:string)=>string){
  const {pending}=await loadSetup(directory);
  const fingerprint=pending.claim.credentialHash.slice(0,16).toUpperCase().match(/.{4}/g)!.join('-');
  await claimSetup(directory,async()=>Response.json({id:randomUUID(),expiresAt:new Date().toISOString(),fingerprint}));
  return async()=>Response.json({status:'approved',runnerId:randomUUID(),registrations:pending.claim.agents.map(a=>({...a,id:ids(a.localId)}))});
}
it('writes a reconnect into the earlier connection, leaving one working connection at its original path (3c, 4e)',async()=>{
  const old=randomUUID(),dir=await earlier(old);
  const directory=await startSetup('https://example.invalid','My computer',agents(),root,'synauta',{agent:old,directory:dir});
  const {token}=await loadSetup(directory);
  const server=await approvedAs(directory,()=>old);
  const result=await pollSetup(directory,server);
  expect(result).toEqual({status:'approved',file:join(dir,'acp.json')});
  expect((await readFile(join(dir,'credential'),'utf8')).trim()).toBe(token);
  expect((await stat(join(dir,'credential'))).mode & 0o077).toBe(0);
  const config=loadAcpConfig(join(dir,'acp.json'));expect(config.agents.map(a=>a.instanceId)).toEqual([old]);expect(config.connection.instances).toEqual([{id:old}]);
  expect((await existingConnections(root,'https://example.invalid')).map(c=>c.file)).toEqual([join(dir,'acp.json')]);
  // Interrupted before the connection started (for example during the agent check):
  // the printed resume directory and the original one both recover without a new approval.
  expect(await pollSetup(directory,server)).toEqual({status:'approved',file:join(dir,'acp.json')});
  expect((await loadSetup(dir)).token).toBe(token);
  expect(await pollSetup(dir,server)).toEqual({status:'approved',file:join(dir,'acp.json')});
  expect((await readFile(join(dir,'credential'),'utf8')).trim()).toBe(token);
  expect((await existingConnections(root,'https://example.invalid')).map(c=>c.file)).toEqual([join(dir,'acp.json')]);
  // Once the connection has started, the temporary setup is removed; the original stays.
  await retireSetups(join(dir,'acp.json'));
  await expect(stat(directory)).rejects.toMatchObject({code:'ENOENT'});
  expect(loadAcpConfig(join(dir,'acp.json')).agents.map(a=>a.instanceId)).toEqual([old]);
  expect((await existingConnections(root,'https://example.invalid')).map(c=>c.file)).toEqual([join(dir,'acp.json')]);
});
it('keeps a separate connection when the owner approves the computer as new, and leaves the earlier one untouched (3b)',async()=>{
  const old=randomUUID(),dir=await earlier(old);
  const directory=await startSetup('https://example.invalid','My computer',agents(),root,'synauta',{agent:old,directory:dir});
  const result=await pollSetup(directory,await approvedAs(directory,()=>randomUUID()));
  expect(result.file).toBe(join(directory,'acp.json'));
  expect((await readFile(join(dir,'credential'),'utf8')).trim()).toBe('e'.repeat(64));
  expect((await existingConnections(root,'https://example.invalid')).map(c=>c.file).sort()).toEqual([join(dir,'acp.json'),join(directory,'acp.json')].sort());
  // Starting either connection removes neither.
  await retireSetups(join(directory,'acp.json'));await retireSetups(join(dir,'acp.json'));
  expect((await existingConnections(root,'https://example.invalid')).length).toBe(2);
});
it('after a reconnect starts, removes only its own setup, never another approved one still waiting to be collected (4e)',async()=>{
  const old=randomUUID(),dir=await earlier(old);
  // A: approved as a new computer, interrupted before it collected the approval.
  const a=await startSetup('https://example.invalid','My computer',agents(),root,'synauta',{agent:old,directory:dir});
  const aServer=await approvedAs(a,()=>randomUUID());
  const {token:aToken}=await loadSetup(a);
  // B: approved as reconnecting the earlier connection, collected and started.
  const b=await startSetup('https://example.invalid','My computer',agents(),root,'synauta',{agent:old,directory:dir});
  expect((await pollSetup(b,await approvedAs(b,()=>old))).file).toBe(join(dir,'acp.json'));
  await retireSetups(join(dir,'acp.json'));
  await expect(stat(b)).rejects.toMatchObject({code:'ENOENT'});
  // A keeps its only credential and still collects its own approval.
  expect((await loadSetup(a)).token).toBe(aToken);
  expect((await pollSetup(a,aServer)).file).toBe(join(a,'acp.json'));
  expect((await existingConnections(root,'https://example.invalid')).map(c=>c.file).sort()).toEqual([join(dir,'acp.json'),join(a,'acp.json')].sort());
});
it('reports a denied, expired or disconnected request and writes no connection (2b, 4d)',async()=>{
  for(const status of ['rejected','expired','disconnected'] as const){
    const directory=await startSetup('https://example.invalid','My computer',agents(),root);
    const {pending}=await loadSetup(directory);
    const fingerprint=pending.claim.credentialHash.slice(0,16).toUpperCase().match(/.{4}/g)!.join('-');
    await claimSetup(directory,async()=>Response.json({id:randomUUID(),expiresAt:new Date().toISOString(),fingerprint}));
    expect(await pollSetup(directory,async()=>Response.json({status,runnerId:null,registrations:[]}))).toEqual({status,file:null});
    await expect(readFile(join(directory,'acp.json'))).rejects.toMatchObject({code:'ENOENT'});
  }
});
it('refuses a request whose fingerprint does not match the local credential (4b)',async()=>{
  const directory=await startSetup('https://example.invalid','My computer',agents(),root);
  await expect(claimSetup(directory,async()=>Response.json({id:randomUUID(),expiresAt:new Date().toISOString(),fingerprint:'0000-0000-0000-0000'}))).rejects.toThrow('fingerprint mismatch');
});

it('adds agents to an existing connection after approval and keeps its other agents',async()=>{
  const dir=join(root,'conn');await mkdir(dir,{mode:0o700});const old=randomUUID();
  await writeFile(join(dir,'credential'),'e'.repeat(64)+'\n',{mode:0o600});
  await writeFile(join(dir,'connection.json'),JSON.stringify({server:'https://example.invalid',credentialFile:'credential',stateDirectory:'state',instances:[{id:old}]}),{mode:0o600});
  await writeFile(join(dir,'acp.json'),JSON.stringify({connectionFile:'connection.json',approvals:'synauta',agents:[{instanceId:old,command:process.execPath,args:[],cwd:root}]}),{mode:0o600});
  expect((await existingConnections(root,'https://example.invalid')).map(c=>c.file)).toEqual([join(dir,'acp.json')]);
  // Its agent id is the reconnect hint a new request sends.
  expect((await existingConnections(root,'https://example.invalid'))[0]!.agent).toBe(old);
  expect(await existingConnections(root,'https://other.invalid')).toEqual([]);
  // A candidate with its own home is told about the standard installation's connection.
  expect(await otherInstallation('https://example.invalid',{SYNAUTA_HOME:'/opt/candidate'},root)).toEqual({command:'synauta',agents:1});
  expect(await otherInstallation('https://example.invalid',{},root)).toBeNull();
  expect(await otherInstallation('https://other.invalid',{SYNAUTA_HOME:'/opt/candidate'},root)).toBeNull();
  const added=agents(),id=randomUUID(),registered=randomUUID();let polls=0;const auth:string[]=[];
  const server:typeof fetch=async(input,init)=>{
    auth.push(new Headers(init?.headers).get('authorization') ?? '');
    if(String(input).endsWith('/v1/runners/agent-requests'))return Response.json({id,expiresAt:new Date().toISOString(),fingerprint:'AAAA-BBBB-CCCC-DDDD'});
    return Response.json(++polls<2?{status:'waiting',runnerId:null,registrations:[]}:{status:'approved',runnerId:randomUUID(),registrations:[{localId:added[0]!.config.instanceId,name:added[0]!.name,kind:added[0]!.kind,id:registered}]});
  };
  let shown='';
  expect(await extendConnection(join(dir,'acp.json'),added,claim=>{shown=claim.url;},undefined,server)).toBe(join(dir,'acp.json'));
  expect(shown).toBe(`https://example.invalid/#device=${id}`);expect(auth.every(a=>a==='Bearer '+'e'.repeat(64))).toBe(true);
  const acp=JSON.parse(await readFile(join(dir,'acp.json'),'utf8'));
  expect(acp.approvals).toBe('synauta');expect(acp.agents.map((a:{instanceId:string})=>a.instanceId)).toEqual([old,registered]);
  expect(JSON.parse(await readFile(join(dir,'connection.json'),'utf8')).instances).toEqual([{id:old},{id:registered}]);
  expect((await stat(join(dir,'acp.json'))).mode & 0o077).toBe(0);
});

it.each(['SIGTERM','SIGHUP'] as const)('cleans up detached ACP children on %s during a setup check',async signal=>{
  const events=join(root,'events.jsonl'), config=join(root,'acp.json'), id=randomUUID();
  await writeFile(join(root,'credential'),'a'.repeat(64),{mode:0o600});
  await writeFile(join(root,'connection.json'),JSON.stringify({server:'http://127.0.0.1',credentialFile:'credential',stateDirectory:'state',instances:[{id}]}),{mode:0o600});
  await writeFile(config,JSON.stringify({connectionFile:'connection.json',agents:[{instanceId:id,command:process.execPath,args:[fileURLToPath(new URL('./fixture.mjs',import.meta.url)),events,'--delay-initialize'],cwd:root}]}),{mode:0o600});
  const moduleUrl=new URL('../dist/setup.js',import.meta.url).href;
  const child=spawn(process.execPath,['--input-type=module','-e',`import {checkSetup} from ${JSON.stringify(moduleUrl)}; try {await checkSetup(${JSON.stringify(config)});} catch {process.exitCode=1;}`],{stdio:'ignore'});
  let pid=0;
  try {
    await expect.poll(async()=>{try{const first=JSON.parse((await readFile(events,'utf8')).trim().split('\n')[0]!);pid=Number(first.pid);return first.type;}catch{return '';}}).toBe('initialize');
    const exit=new Promise<void>(resolve=>child.once('exit',()=>resolve()));child.kill(signal);await exit;
    await expect.poll(()=>{try{process.kill(pid,0);return true;}catch{return false;}}).toBe(false);
  } finally {child.kill('SIGKILL');if(pid)try{process.kill(-pid,'SIGKILL');}catch{/* Already stopped. */}}
});
it('says on Windows what to do instead, also in a terminal that is not interactive',async()=>{
  const {setupAcp}=await import('../dist/setup.js');
  const real=Object.getOwnPropertyDescriptor(process,'platform')!;
  Object.defineProperty(process,'platform',{...real,value:'win32'});
  try {await expect(setupAcp({server:'https://example.invalid'})).rejects.toThrow(/not directly on Windows.*WSL2.*agent-setup\.md#windows/);}
  finally {Object.defineProperty(process,'platform',real);}
});
it.each(['SIGINT','SIGTERM','SIGHUP'] as const)('exits the interactive wizard on %s while waiting for input',async signal=>{
  const moduleUrl=new URL('../dist/setup.js',import.meta.url).href;
  const child=spawn(process.execPath,['--input-type=module','-e',`import {setupAcp} from ${JSON.stringify(moduleUrl)}; process.stdin.isTTY=true;process.stdout.isTTY=true;try{await setupAcp({server:'https://example.invalid',code:'ABCD-1234-EF56'});}catch{process.exitCode=1;}`],{stdio:['pipe','pipe','pipe']});
  let output='';child.stdout.on('data',chunk=>{output+=String(chunk);});child.stderr.resume();
  try{
    await expect.poll(()=>output.includes('Working folder')).toBe(true);
    const exited=new Promise<void>(resolve=>child.once('exit',()=>resolve()));child.kill(signal);await exited;
    expect(child.exitCode).toBe(1);
  }finally{child.kill('SIGKILL');}
});
it('resumes a reconnect interrupted during the agent check, from the printed directory, without a new approval (4e)',async()=>{
  const old=randomUUID(),dir=await earlier(old);
  const events=join(root,'events.jsonl');
  const checking=agents().map(agent=>({...agent,config:{...agent.config,
    args:[fileURLToPath(new URL('./fixture.mjs',import.meta.url)),events,'--delay-initialize']}}));
  const directory=await startSetup('https://example.invalid','Synthetic reconnect',checking,root,'synauta',{agent:old,directory:dir});
  const {pending,token}=await loadSetup(directory);
  const fingerprint=pending.claim.credentialHash.slice(0,16).toUpperCase().match(/.{4}/g)!.join('-');
  const registrations=pending.claim.agents.map(a=>({...a,id:old}));
  const moduleUrl=new URL('../dist/setup.js',import.meta.url).href;
  // The agent never answers, so the post-approval check is still starting it when the terminal is interrupted.
  const script=`import {setupAcp} from ${JSON.stringify(moduleUrl)};process.stdin.isTTY=true;process.stdout.isTTY=true;globalThis.fetch=async(input)=>String(input).endsWith('/v1/device-requests')?Response.json({id:${JSON.stringify(randomUUID())},expiresAt:new Date().toISOString(),fingerprint:${JSON.stringify(fingerprint)}}):Response.json({status:'approved',runnerId:${JSON.stringify(randomUUID())},registrations:${JSON.stringify(registrations)}});try{await setupAcp({resume:${JSON.stringify(directory)}});console.log('Synthetic setup finished');}catch{console.log('Synthetic setup interrupted');process.exitCode=1;}`;
  const child=spawn(process.execPath,['--input-type=module','-e',script],{stdio:['pipe','pipe','pipe']});
  let output='';child.stdout.on('data',chunk=>{output+=String(chunk);});child.stderr.resume();
  try{
    // The credential is saved before checkSetup installs its signal handlers.
    // Interrupt only once the agent has actually received initialize.
    await expect.poll(()=>readFile(events,'utf8').catch(()=>'')).toContain('"type":"initialize"');
    expect((await readFile(join(dir,'credential'),'utf8')).trim()).toBe(token);
    const exited=new Promise<void>(resolve=>child.once('exit',()=>resolve()));
    child.kill('SIGINT');
    await expect.poll(()=>output.includes('Synthetic setup interrupted')).toBe(true);
    child.stdin.end();await exited;
  }finally{child.kill('SIGKILL');}
  expect(output).toContain(`--resume '${directory}'`);
  // The printed command still works and needs no new approval; it keeps the original path and one connection.
  const approved:typeof fetch=async()=>Response.json({status:'approved',runnerId:randomUUID(),registrations});
  expect(await pollSetup(directory,approved)).toEqual({status:'approved',file:join(dir,'acp.json')});
  expect((await existingConnections(root,'https://example.invalid')).map(c=>c.file)).toEqual([join(dir,'acp.json')]);
  expect(loadAcpConfig(join(dir,'acp.json')).connection.instances).toEqual([{id:old}]);
});
it.each(['interrupt','end input'] as const)('cancels an in-flight approval poll on terminal %s',async action=>{
  const directory=await startSetup('https://example.invalid','Synthetic polling test',agents(),root);
  const {pending}=await loadSetup(directory);
  const fingerprint=pending.claim.credentialHash.slice(0,16).toUpperCase().match(/.{4}/g)!.join('-');
  const moduleUrl=new URL('../dist/setup.js',import.meta.url).href;
  const script=`import {setupAcp} from ${JSON.stringify(moduleUrl)};process.stdin.isTTY=true;process.stdout.isTTY=true;globalThis.fetch=async(input,init)=>{if(String(input).endsWith('/v1/device-requests'))return Response.json({id:${JSON.stringify(randomUUID())},expiresAt:new Date().toISOString(),fingerprint:${JSON.stringify(fingerprint)}});console.log('Synthetic poll pending');return new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>reject(new Error('cancelled')),{once:true}));};try{await setupAcp({resume:${JSON.stringify(directory)}});}catch{console.log('Synthetic wizard cancelled');process.exitCode=1;}`;
  const child=spawn(process.execPath,['--input-type=module','-e',script],{stdio:['pipe','pipe','pipe']});
  let output='';child.stdout.on('data',chunk=>{output+=String(chunk);});child.stderr.resume();
  try{
    await expect.poll(()=>output.includes('Synthetic poll pending')).toBe(true);
    const exited=new Promise<void>(resolve=>child.once('exit',()=>resolve()));
    if(action==='interrupt')child.stdin.write('\u0003');else child.stdin.end();
    await expect.poll(()=>output.includes('Synthetic wizard cancelled')).toBe(true);
    // The test emulates a TTY over a pipe; close that pipe after cancellation.
    child.stdin.end();await exited;expect(child.exitCode).toBe(1);
  }finally{child.kill('SIGKILL');}
});

it('keeps the local environment through pairing and approval changes and rejects remote overrides',async()=>{
  const env={CODEX_HOME:join(root,randomUUID()),LOCAL_MARKER:randomUUID()};
  const [local]=agents();
  const directory=await startSetup('https://example.invalid','Computer',[{...local!,config:{...local!.config,env}}],root);
  const {pending}=await loadSetup(directory);
  const fingerprint=pending.claim.credentialHash.slice(0,16).toUpperCase().match(/.{4}/g)!.join('-');
  await claimSetup(directory,async(_,init)=>{
    expect(JSON.parse(String(init?.body)).agents).toEqual([{name:local!.name,kind:local!.kind,localId:local!.config.instanceId}]);
    return Response.json({id:randomUUID(),expiresAt:new Date().toISOString(),fingerprint});
  });
  const registration={...pending.claim.agents[0],id:randomUUID()};
  const response={status:'approved',runnerId:randomUUID(),registrations:[registration]};
  await expect(pollSetup(directory,async()=>Response.json({...response,registrations:[{...registration,env}]}))).rejects.toThrow();
  await expect(readFile(join(directory,'acp.json'))).rejects.toMatchObject({code:'ENOENT'});
  const {file}=await pollSetup(directory,async()=>Response.json(response));
  await setApprovals(file!,'terminal');
  expect(loadAcpConfig(file!).agents[0]!.env).toEqual(env);
  const connection=await readFile(join(directory,'connection.json'),'utf8');
  for(const value of Object.values(env))expect(connection.includes(value)).toBe(false);
});

it('names Hermes agents after their profiles and starts each with its selected local profile',async()=>{
  const command=join(root,'hermes'), events=join(root,'events'), fixture=fileURLToPath(new URL('./fixture.mjs',import.meta.url));
  await writeFile(command,`#!/bin/sh
test "$1" = --profile && test "$3" = acp || exit 1
cat "$HERMES_HOME/profiles/$2/config.yaml" >> ${quoteArgument(events)}
export LOCAL_MARKER="$2"
exec ${quoteArgument(process.execPath)} ${quoteArgument(fixture)} "" echo-local
`,{mode:0o700});
  for(const profile of ['local-alpha','local-beta','removed','bad name','empty']){
    const dir=join(root,'profiles',profile);
    await mkdir(dir,{recursive:true});
    if(profile!=='empty')await writeFile(join(dir,'config.yaml'),profile+'\n');
  }
  await mkdir(join(root,'profiles','.deleted'));
  await writeFile(join(root,'profiles','.deleted','removed'),'');
  const found=await detectAgents(root,async name=>name==='hermes'?command:null,root);
  expect(found.map(a=>a.label)).toEqual(['Hermes (profile default)','Hermes (profile local-alpha)','Hermes (profile local-beta)']);
  const selected=await chooseAgents(answers({'Connect which':'3,2'}),'studio',root,found);
  const directory=await startSetup('https://example.invalid','Studio',selected,root);
  const {pending}=await loadSetup(directory);
  expect(pending.claim.agents.map(a=>a.name)).toEqual(['studio-hermes-local-beta','studio-hermes-local-alpha']);
  expect(JSON.stringify(pending.claim)).not.toContain(root);
  const {file}=await pollSetup(directory,await approvedAs(directory,()=>randomUUID()));
  const config=loadAcpConfig(file!);
  expect(config.agents.map(a=>a.args)).toEqual([['--profile','local-beta','acp'],['--profile','local-alpha','acp']]);
  const executor=new AcpExecutor(config,async()=>({outcome:{outcome:'cancelled'}}));
  try {
    await executor.start();
    expect(executor.reports().map(r=>r.instanceId)).toEqual(config.agents.map(a=>a.instanceId));
    expect(JSON.stringify(executor.reports())).not.toContain('local-');
    expect(await readFile(events,'utf8')).toBe('local-beta\nlocal-alpha\n');
  } finally {await executor.close();}
});

it('keeps shared duplicates and separate folders through approval, restart, extension and reconnect',async()=>{
  vi.stubEnv('SYNAUTA_HOME',root);
  const info=vi.spyOn(console,'info').mockImplementation(()=>{});
  try {
    const found=await detectAgents(root,async name=>name==='hermes'||name==='grok'?null:process.execPath,root);
    const ask=answers({'Connect which':'2,2,2,1,3','studio-codex-3:':'own','studio-claude:':'own','studio-custom:':'own','ACP program':process.execPath,'Name':'studio-custom','State folder':'PROGRAM_STATE'});
    const selected=await chooseAgents(ask,'studio',root,found);
    expect(selected.slice(0,2).map(a=>a.config.env)).toEqual([undefined,undefined]);
    const paths:string[]=[];
    for(const [index,key] of ['CODEX_HOME','CLAUDE_CONFIG_DIR','PROGRAM_STATE'].entries()){
      const config=selected[index+2]!.config;
      expect(config.setup?.stateVariable).toBe(key);
      const path=config.env![key]!;
      expect((await stat(path)).mode & 0o777).toBe(0o700);
      paths.push(path);
      expect(info.mock.calls.flat().join('\n')).toContain(key+'='+quoteArgument(path));
    }
    expect(new Set(paths).size).toBe(3);
    expect(info.mock.calls.filter(([line])=>String(line).includes('Sign in once'))).toHaveLength(3);
    const dir=await startSetup('https://example.invalid','Studio',selected.slice(0,4),root);
    const {file}=await pollSetup(dir,await approvedAs(dir,()=>randomUUID()));
    const extra=selected[4]!,id=randomUUID();
    await extendConnection(file!,[extra],()=>{},undefined,async(input,init)=>{
      expect(String(init?.body)).not.toContain(root);
      if(String(input).endsWith('/poll'))return Response.json({status:'approved',runnerId:randomUUID(),registrations:[{localId:extra.config.instanceId,id,name:extra.name,kind:extra.kind}]});
      return Response.json({id:randomUUID(),expiresAt:new Date().toISOString(),fingerprint:'AAAA-BBBB-CCCC-DDDD'});
    });
    const prior=loadAcpConfig(file!);
    const output:string[]=[];
    await checkReplies(prior,{saveAdviceCheck:async()=>{},probe:async()=>{throw new Error('Authentication required');}},new AbortController().signal,{timeoutMs:1000,print:line=>output.push(line)});
    expect(output.join(' ')).toContain('studio-codex-3 with CODEX_HOME');
    expect(output.join(' ')).not.toContain(root);
    const saved=savedAgents(prior,'studio');
    expect(saved.map(a=>a.config.setup?.memory)).toEqual(['shared','shared','own','own','own']);
    expect(saved.map(a=>a.config.env)).toEqual(selected.map(a=>a.config.env));
    expect(saved.map(a=>a.name)).toEqual(selected.map(a=>a.name));
    const next=await startSetup('https://example.invalid','Studio',saved,root,'synauta',{agent:id,directory:dir});
    expect(JSON.stringify((await loadSetup(next)).pending.claim)).not.toContain(root);
    expect((await pollSetup(next,await approvedAs(next,localId=>localId))).file).toBe(file);
    expect(loadAcpConfig(file!).agents).toEqual(prior.agents);
  } finally {info.mockRestore();vi.unstubAllEnvs();}
});

it('rejects invalid memory choices and invalid custom state variables before pairing',async()=>{
  for(const [choice,error] of [['typo','Choose shared or own'],['own','Invalid local agent environment']] as const){
    const ask=answers({'ACP program':process.execPath,'m-node:':choice,'State folder':'BAD=VALUE'});
    await expect(chooseAgents(ask,'m',root,[])).rejects.toThrow(error);
  }
});
