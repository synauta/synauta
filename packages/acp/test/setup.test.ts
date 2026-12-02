import {afterEach,beforeEach,expect,it} from 'vitest';
import {mkdtemp,rm,symlink,chmod,readFile,writeFile,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {startSetup,loadSetup,claimSetup,pollSetup,setupOrigin,quoteArgument} from '../dist/setup.js';
let root:string;
beforeEach(async()=>{root=await mkdtemp(join(tmpdir(),'synauta-setup-'));});
afterEach(async()=>{await rm(root,{recursive:true,force:true});});
const agents=()=>[{name:'Existing Codex',kind:'codex' as const,config:{instanceId:randomUUID(),command:process.execPath,args:[],cwd:root,harness:{kind:'codex' as const,executable:process.execPath}}}];
it('restricts pairing origins and quotes local paths without shell interpolation',()=>{
  expect(setupOrigin('https://example.invalid/')).toBe('https://example.invalid');
  expect(setupOrigin('http://127.0.0.1:1234')).toBe('http://127.0.0.1:1234');
  for(const input of ['http://example.invalid','https://user:secret@example.invalid','https://example.invalid/path','https://example.invalid/?token=x','file:///tmp/setup'])expect(()=>setupOrigin(input)).toThrow();
  expect(quoteArgument("path'$(cmd)" )).toBe("'path'\\''$(cmd)'");
});
it('keeps the local credential and harness configuration out of the claim',async()=>{
  await chmod(root,0o755);
  const directory=await startSetup('https://example.invalid','ABCD-1234-EF56','My computer',agents(),root);
  expect((await stat(directory)).mode & 0o077).toBe(0);
  const {pending,token}=await loadSetup(directory);expect(JSON.stringify(pending.claim)).not.toContain(token);expect(JSON.stringify(pending.claim)).not.toContain(root);expect(JSON.stringify(pending.claim)).not.toContain(process.execPath);
  expect(pending.agents[0]!.harness?.executable).toBe(process.execPath);
  await chmod(join(directory,'credential'),0o644);await expect(loadSetup(directory)).rejects.toThrow('private');
});
it('refuses symlinked private roots and recovery files',async()=>{
  const link=join(root,'link');await symlink(root,link);
  await expect(startSetup('https://example.invalid','ABCD-1234-EF56','My computer',agents(),link)).rejects.toThrow('symbolic');
  const directory=await startSetup('https://example.invalid','ABCD-1234-EF56','My computer',agents(),root);
  await rm(join(directory,'setup.json'));await symlink(join(directory,'credential'),join(directory,'setup.json'));
  await expect(loadSetup(directory)).rejects.toThrow('regular');
});
it('rejects server-supplied command fields and mismatched registrations before writing executable config',async()=>{
  const directory=await startSetup('https://example.invalid','ABCD-1234-EF56','My computer',agents(),root);
  const {pending}=await loadSetup(directory);const id=randomUUID();
  await claimSetup(directory,async()=>Response.json({id,expiresAt:new Date().toISOString(),fingerprint:pending.claim.credentialHash.slice(0,16).toUpperCase().match(/.{4}/g)!.join('-')}));
  const malicious:typeof fetch=async()=>Response.json({status:'approved',runnerId:randomUUID(),registrations:[{...pending.claim.agents[0],id:randomUUID(),command:'untrusted'}]});
  await expect(pollSetup(directory,malicious)).rejects.toThrow();
  await expect(readFile(join(directory,'acp.json'))).rejects.toMatchObject({code:'ENOENT'});
  const mismatch:typeof fetch=async()=>Response.json({status:'approved',runnerId:randomUUID(),registrations:[{...pending.claim.agents[0],id:randomUUID(),localId:randomUUID()}]});
  await expect(pollSetup(directory,mismatch)).rejects.toThrow('Unexpected');
});

it.each(['SIGTERM','SIGHUP'] as const)('cleans up detached ACP children on %s during a setup check',async signal=>{
  const events=join(root,'events.jsonl'), config=join(root,'acp.json'), id=randomUUID();
  await writeFile(join(root,'credential'),'a'.repeat(64),{mode:0o600});
  await writeFile(join(root,'connection.json'),JSON.stringify({server:'http://127.0.0.1',credentialFile:'credential',stateDirectory:'state',instances:[{id}]}),{mode:0o600});
  await writeFile(config,JSON.stringify({connectionFile:'connection.json',agents:[{instanceId:id,command:process.execPath,args:[fileURLToPath(new URL('./fixture.mjs',import.meta.url)),events,'--delay-initialize'],cwd:root}]}),{mode:0o600});
  const moduleUrl=new URL('../dist/setup.js',import.meta.url).href;
  const child=spawn(process.execPath,['--input-type=module','-e',`import {checkSetup} from ${JSON.stringify(moduleUrl)}; try {await checkSetup(${JSON.stringify(config)},false);} catch {process.exitCode=1;}`],{stdio:'ignore'});
  let pid=0;
  try {
    await expect.poll(async()=>{try{const first=JSON.parse((await readFile(events,'utf8')).trim().split('\n')[0]!);pid=Number(first.pid);return first.type;}catch{return '';}}).toBe('initialize');
    const exit=new Promise<void>(resolve=>child.once('exit',()=>resolve()));child.kill(signal);await exit;
    await expect.poll(()=>{try{process.kill(pid,0);return true;}catch{return false;}}).toBe(false);
  } finally {child.kill('SIGKILL');if(pid)try{process.kill(-pid,'SIGKILL');}catch{/* Already stopped. */}}
});
