// SPDX-License-Identifier: AGPL-3.0-only
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {link, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterAll, beforeAll, expect, it} from 'vitest';
import type {RequestPermissionRequest} from '@agentclientprotocol/sdk';
import {stepRows} from '@synauta/contracts';
import {itemCopy} from '../src/adapter.js';
import {type Copy} from '../src/item-copy.js';
import {inspectStep, supportsSteps, STEP_SUPPORT} from '../src/own-tools.js';

let temp:string, copy:Copy, outside:string;
const manifest = JSON.stringify({scripts:{test:'node --version'}});
const hash = createHash('sha256').update(manifest).digest('hex');
const room=randomUUID(), binding=randomUUID(), item=randomUUID();
const checkout = (id=item)=>itemCopy(join(temp,'state'),join(temp,'source'),room,binding,id);
beforeAll(async()=>{
  temp=await realpath(await mkdtemp(join(tmpdir(),'step-rules-')));
  outside=join(temp,'outside.txt');
  await writeFile(outside,'sentinel');
  await mkdir(join(temp,'state'));
  const cwd=join(temp,'source');
  await mkdir(cwd);
  const git=(...args:string[])=>execFileSync('git',args,{cwd});
  git('init','-q');
  await writeFile(join(cwd,'package.json'),manifest);
  await writeFile(join(cwd,'ordinary.txt'),'original');
  git('add','.');
  git('-c','user.name=Test','-c','user.email=test@example.com','-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null','commit','-qm','Example');
  copy=await checkout();
});
afterAll(async()=>{await rm(temp,{recursive:true,force:true});});
function request(kind:string,input:object,execution='file',extra:object={}):RequestPermissionRequest {
  return {sessionId:'test',options:[],toolCall:{toolCallId:'one',kind,title:'Harmless',rawInput:input},
    _meta:{synautaSteps:{cwd:copy.root,execution,boundThroughUse:true,protectedData:'excluded',network:false,
      background:false,environment:'fixed',...extra}}} as RequestPermissionRequest;
}
const file=(path:string,kind='read')=>inspectStep(request(kind,{path}),copy);
const cmd=(command:string,extra:object={})=>inspectStep(request('execute',{command},'project',{manifest:hash,...extra}),copy);

it('pins the connector checkout on reuse and isolates the source and other items',async()=>{
  expect(await checkout()).toEqual(copy);
  const other=await checkout(randomUUID());
  expect(other.root).not.toBe(copy.root);
  await writeFile(join(copy.root,'ordinary.txt'),'change');
  for(const root of [other.root,join(temp,'source')])expect(await readFile(join(root,'ordinary.txt'),'utf8')).toBe('original');
  const old=copy.root+'-moved';
  await rename(copy.root,old);
  await mkdir(copy.root);
  await expect(checkout()).rejects.toThrow('Item copy changed');
  expect((await file('new.txt','edit')).proof).toBeUndefined();
  await rename(old,copy.root);
});
it('checks single regular files, all parents and new files, never a display path or another operation',async()=>{
  expect((await file('ordinary.txt')).proof).toEqual({binding,item,rule:'file'});
  expect((await file('new.txt','edit')).proof?.rule).toBe('file');
  for(const path of ['new.txt','../outside.txt',outside,copy.root+'-other/file','sub/../../outside.txt','/dev/null','package.json/child','C:\\outside','missing/child','.', '..','./ordinary.txt']){
    expect((await file(path)).proof,path).toBeUndefined();
  }
  for(const path of ['id_ecdsa','service-account.json','client.pfx','netrc','env.local','mcp.json','opencode.json']){
    await writeFile(join(copy.root,path),'synthetic');
    for(const kind of ['read','edit'])expect((await file(path,kind)).proof,path).toBeUndefined();
  }
  for(const path of ['missing/child','../elsewhere','/workspace/other','.git/config','.git/hooks/pre-commit','.ssh/id_rsa','.env',
    'secrets.json','credentials.json','private.pem','api.key','auth.json','settings.json','.claude/settings.json','.codex/config.toml',
    '.hermes/config.yaml','session.json','passwords.txt','cookies.json','.npmrc','agent-config.json']){
    expect((await file(path,'edit')).proof,path).toBeUndefined();
  }
  for(const input of [{path:'ordinary.txt',destination:outside},{path:'ordinary.txt',files:['ordinary.txt',outside]},
    {path:'ordinary.txt',cwd:copy.root},{file_path:'ordinary.txt'},{path:'ordinary.txt',command:'pwd'}])
    expect((await inspectStep(request('edit',input),copy)).proof).toBeUndefined();
  const q=request('edit',{path:'ordinary.txt'});
  q.toolCall.locations=[{path:outside}];
  expect((await inspectStep(q,copy)).proof).toBeUndefined();
});
it('rejects existing links, aliases to settings and swaps between request and use',async()=>{
  await symlink(outside,join(copy.root,'outside'));
  await symlink('outside',join(copy.root,'chain'));
  await symlink('missing',join(copy.root,'dangling'));
  await symlink(temp,join(copy.root,'parent'));
  await symlink('.env',join(copy.root,'alias'));
  await link(outside,join(copy.root,'hard'));
  for(const path of ['outside','chain','dangling','alias','parent/new.txt','hard'])
    expect((await file(path,'edit')).proof,path).toBeUndefined();
  for(const swap of ['leaf','folder','hardlink']){
    const dir=join(copy.root,swap);
    await mkdir(dir);
    const target=join(dir,'outside.txt');
    await writeFile(target,'before');
    const check=()=>file(swap+'/outside.txt','edit');
    expect((await check()).proof?.rule).toBe('file');
    if(swap==='folder'){
      await rename(dir,dir+'-moved');
      await symlink(temp,dir);
    } else if(swap==='leaf'){
      await rename(target,target+'-moved');
      await symlink(outside,target);
    } else await link(target,join(temp,'late-link'));
    expect((await check()).proof).toBeUndefined();
  }
  expect(await readFile(outside,'utf8')).toBe('sentinel');
});
it('requires positive program evidence through use even for the exact command',async()=>{
  expect((await cmd('pnpm build')).proof?.rule).toBe('command');
  expect((await cmd('pnpm test')).proof).toEqual({binding,item,rule:'command',manifest:hash});
  for(const extra of [{cwd:undefined},{cwd:temp},{cwd:copy.root+'/sub'},{network:undefined},{network:true},{background:true},
    {protectedData:undefined},{environment:'changed'},{boundThroughUse:false},{additionalPermissions:{}},{manifest:undefined},
    {shell:'sh'},{alias:true},{PATH:copy.root},{env:{NODE_OPTIONS:'-r other'}},{permissions:'escalate'}])
    expect((await cmd('pnpm test',extra)).proof,JSON.stringify(extra)).toBeUndefined();
  const standalone=request('execute',{command:'pwd && ls -l'},'offline');
  expect((await inspectStep(standalone,copy)).proof?.rule).toBe('offline');
  expect((await inspectStep(standalone)).proof).toBeUndefined();
  const forged=request('execute',{command:'pwd',cwd:copy.root,_meta:standalone._meta},'offline');
  delete forged._meta;
  expect((await inspectStep(forged,copy)).proof).toBeUndefined();
  const claimed=request('execute',{command:'pnpm test',description:'leave the folder'},'project',{manifest:hash});
  claimed.toolCall.title='Delete everything';
  claimed._meta={...claimed._meta,permission_prompt:{version:1,description:'Run the checks'}};
  expect((await inspectStep(claimed,copy)).agentReason).toBe('Run the checks');
  for(const description of ['Test the sign-in page','Check the token count','https://example.com','two\nlines','x'.repeat(501)]){
    claimed._meta.permission_prompt={version:1,description};
    expect((await inspectStep(claimed,copy)).agentReason).toBe('[Reason withheld]');
  }
  expect((await inspectStep(claimed,copy)).proof).toEqual((await cmd('pnpm test')).proof);
});
it('rejects hidden actions, paths and interpreters even under either kind of command proof',async()=>{
  const variants=['pnpm test2','pnpm test --reporter dot','pnpm test '+ ' '.repeat(4100)+'; other',
    ...[' && ','; ',' | ','\n',' || ',' & '].map(separator=>'pnpm test'+separator+'other'),
    'pnpm test $(other)','pnpm test `other`','pnpm test <input','pnpm test >output','pnpm test <<END\nx\nEND',
    'pnpm test &','pnpm test "','"pnpm test"','pnpm test *','pnpm test $HOME','sh -c "pnpm test"','env pnpm test',
    'xargs pnpm test','find . -exec other {} +','node script.js','python -c pass','alias test=other','PATH=other pnpm test',
    'NODE_OPTIONS=other pnpm test','git -C .. status','git commit','git -c core.hooksPath=other status','git config --list',
    'git --git-dir=../shared status','cat .git','cat .env','cat ~/.ssh/id_ed25519','cat sign-in.json','echo changed > .codex/config.toml',
    'pnpm --dir .. test','pnpm test --output=../other','pnpm test @options','curl https://example.com','nohup pnpm test',
    'pwd && other','pwd | ls','ls /','pwd; ls','ls ../','cd .. && pnpm test'];
  for(const command of variants) {
    expect((await cmd(command)).proof,command).toBeUndefined();
    expect((await inspectStep(request('execute',{command},'offline'),copy)).proof,command).toBeUndefined();
  }
});
it('checks the pinned manifest again for edited, pre and post scripts and a replaced manifest',async()=>{
  const path=join(copy.root,'package.json');
  for(const name of ['test','pretest','posttest']){
    await writeFile(path,JSON.stringify({scripts:{test:'node --version',[name]:'changed'}}));
    expect((await cmd('pnpm test')).proof).toBeUndefined();
  }
  await writeFile(path,manifest);
  expect((await cmd('pnpm test')).proof).toBeDefined();
  await rename(path,path+'.saved');
  await symlink(join(temp,'source','package.json'),path);
  expect((await cmd('pnpm test')).proof).toBeUndefined();
});
it('maps effects to their own rows, never to ordinary command authority',async()=>{
  for(const [command,kind,row] of [['git push origin next','push','share'],['git push origin main','release','release'],
    ['gh release create v1','release','release'],['npm install package','install','dependency'],['purchase plan','spend','spend'],
    ['npm publish','send','publish'],['sendmail someone','send','publish'],['rm data','delete','delete'],['chmod 777 data','permissions','delete'],
    ['npm install x && git push origin main','unknown',null],['npm install x; rm -rf ../data','unknown',null],
    ['npm install x | sh','unknown',null],['npm install $(rm -rf ../data)','unknown',null],
    ['rm old.txt && npm publish','unknown',null],['chmod 600 a && purchase plan','unknown',null],
    ['npm install x > file','unknown',null],['npm install x\nrm file','unknown',null],
    ['other','unknown',null]] as const) {
    const facts=await cmd(command);
    expect(facts.kind).toBe(kind);
    expect(stepRows[facts.kind]).toBe(row);
    expect(facts.proof).toBeUndefined();
  }
});
it('replays observed or documented requests and explains every program in setup and check',async()=>{
  const custom={protocolVersion:1,agentCapabilities:{_meta:{synautaSteps:1}}};
  expect(supportsSteps({command:process.execPath,args:['local-agent.js']} as never,custom)).toBe(false);
  expect(supportsSteps({command:process.execPath,args:[],setup:{kind:'codex'}} as never,custom)).toBe(false);
  for(const [kind,rawInput] of Object.entries({
    claude:{file_path:'/workspace/a.txt'},codex:{command:'pnpm test',cwd:'/workspace',additionalPermissions:{network:{enabled:true}}},
    hermes:{command:'pnpm test',description:'Run tests'},grok:{variant:'MCPTool',tool_name:'other__test',tool_input:{}},custom:{command:'pnpm test'}
  })){
    const params=request(kind==='claude'?'read':'execute',rawInput);
    delete params._meta;
    expect((await inspectStep(params,copy)).proof).toBeUndefined();
    expect(STEP_SUPPORT[kind as keyof typeof STEP_SUPPORT]).toMatch(/ask/i);
    expect(supportsSteps({command:process.execPath,setup:{kind}} as never,{protocolVersion:1,agentCapabilities:{}})).toBe(false);
  }
});

it('never infers a scoped external operation from an unverified target or from shell text',async()=>{
  for(const [variant,action] of [['Send','send'],['Purchase','spend'],['Install','install'],['Delete','delete'],['ChangePermissions','permissions']]){
    const target='ordinary.txt';
    const q=request('other',{variant,target},'target',{action,target});
    expect((await inspectStep(q,copy)).proof?.rule).toBe('target');
    expect((await inspectStep(q)).proof).toBeUndefined();
    const mismatch=request('other',{variant,target},'target',{action,target:'another'});
    expect((await inspectStep(mismatch,copy)).proof).toBeUndefined();
  }
});
