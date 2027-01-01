// SPDX-License-Identifier: AGPL-3.0-only
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {link, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {afterAll, beforeAll, expect, it} from 'vitest';
import type {RequestPermissionRequest} from '@agentclientprotocol/sdk';
import {stepRows} from '@synauta/contracts';
import {runGit, itemCopy} from '../src/adapter.js';
import {type Copy} from '../src/item-copy.js';
import {inspectStep, codexStart, STEP_SUPPORT} from '../src/own-tools.js';

let temp:string, copy:Copy, outside:string;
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
  await writeFile(join(cwd,'ordinary.txt'),'original');
  git('add','.');
  git('-c','user.name=Test','-c','user.email=test@example.com','-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null','commit','-qm','Example');
  copy=await checkout();
});
afterAll(async()=>{await rm(temp,{recursive:true,force:true});});
function request(kind:string,input:object,name?:string):RequestPermissionRequest {
  return {sessionId:'test',options:[],toolCall:{toolCallId:'one',kind,name,title:'Harmless',rawInput:input}} as RequestPermissionRequest;
}
const file=(path:string,kind='read')=>inspectStep(request(kind,{file_path:path.startsWith('/')?path:copy.root+'/'+path},kind==='read'?'Read':'Write'),copy,'claude');
const cmd=(command:string,extra:object={})=>inspectStep(request('execute',{command,cwd:copy.root,...extra}),copy,'codex');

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
    'secrets.json','credentials.json','private.pem','api.key','auth.json','.claude/settings.json','.codex/config.toml',
    '.hermes/config.yaml','session.json','passwords.txt','cookies.json','.npmrc']){
    expect((await file(path,'edit')).proof,path).toBeUndefined();
  }
  const path=join(copy.root,'ordinary.txt');
  for(const input of [{destination:outside},{files:[path,outside]},{cwd:copy.root},{command:'pwd'}])
    expect((await inspectStep(request('edit',{file_path:path,...input},'Write'),copy,'claude')).proof).toBeUndefined();
  const q=request('edit',{file_path:path},'Write');
  q.toolCall.locations=[{path:outside}];
  expect((await inspectStep(q,copy,'claude')).proof).toBeUndefined();
});
it('checks existing links and their resolved targets',async()=>{
  await symlink('ordinary.txt',join(copy.root,'inside'));
  expect((await file('inside')).proof?.rule).toBe('file');
  await symlink(outside,join(copy.root,'outside'));
  await symlink('outside',join(copy.root,'chain'));
  await symlink('missing',join(copy.root,'dangling'));
  await symlink(temp,join(copy.root,'parent'));
  await symlink('.env',join(copy.root,'alias'));
  await link(outside,join(copy.root,'hard'));
  for(const path of ['outside','chain','dangling','alias','parent/new.txt','hard'])
    expect((await file(path,'edit')).proof,path).toBeUndefined();
});
it('accepts ordinary source names and the single-file shapes sent by each adapter',async()=>{
  for(const path of ['session.ts','key.ts','auth.ts','login.tsx','config.ts','settings.tsx'])
    expect((await file(path,'edit')).proof?.rule,path).toBe('file');
  const path=join(copy.root,'ordinary.txt');
  const claude=request('edit',{file_path:path,old_string:'a',new_string:'b'},'Edit');
  claude.toolCall.locations=[{path}];
  claude.toolCall.content=[{type:'diff',path,oldText:'a',newText:'b'}];
  expect((await inspectStep(claude,copy,'claude')).proof?.rule).toBe('file');
  const hermes=request('edit',{tool:'write_file',arguments:{path,content:'b'}});
  hermes.toolCall.content=[{type:'diff',path,newText:'b'}];
  expect((await inspectStep(hermes,copy,'hermes')).proof?.rule).toBe('file');
  for(const q of [request('edit',{tool:'patch',arguments:{path,patch:'patch body'}}),request('edit',{tool:'write_file',arguments:{path:'relative'}})])
    expect((await inspectStep(q,copy,'hermes')).proof).toBeUndefined();
  const codex=request('edit',{});
  delete codex.toolCall.rawInput;
  codex.toolCall.locations=[{path}];
  expect((await inspectStep(codex,copy,'codex',path)).proof?.rule).toBe('file');
  expect((await inspectStep(codex,copy,'codex','delete')).kind).toBe('delete');
  expect((await inspectStep(codex,copy,'codex')).proof).toBeUndefined();
  codex.toolCall.locations.push({path:outside});
  expect((await inspectStep(codex,copy,'codex',path)).proof).toBeUndefined();
  for(const [source,q] of [['claude',claude],['hermes',hermes]] as const){
    q.toolCall.content=[{type:'diff',path:outside,newText:'b'}];
    expect((await inspectStep(q,copy,source)).proof).toBeUndefined();
  }
});
it('requires the exact Codex folder and no network or additional permissions',async()=>{
  const expected={binding,item,rule:'command'};
  for(const extra of [{cwd:outside},{cwd:copy.root+'/sub'},{cwd:undefined},{url:'https://example.com'},
    {network:true},{additionalPermissions:{network:{enabled:true}}},{additionalPermissions:{fileSystem:{}}},{env:{}},{background:true}])
    expect((await cmd('pnpm test',extra)).proof).toBeUndefined();
  const q=request('execute',{cwd:copy.root,command:'pnpm test'});
  for(const input of [{command:'sh -c "pnpm test"',cwd:copy.root},{command:'pnpm test',cwd:outside}]){
    const start=codexStart(request('execute',input).toolCall,copy.root);
    expect((await inspectStep(q,copy,'codex',start)).proof).toBeUndefined();
  }
  q.toolCall.title='Delete everything';
  for(const description of ['Test the sign-in page','Check the token count','https://example.com','two\nlines','x'.repeat(501)]){
    q._meta={permission_prompt:{version:1,description}};
    expect(await inspectStep(q,copy,'codex')).toMatchObject({agentReason:'[Reason withheld]',proof:expected});
  }
  q.toolCall.content=[{type:'content',content:{type:'text',text:'network access'}}];
  expect((await inspectStep(q,copy,'codex')).proof).toBeUndefined();
});
it('rejects hidden actions, paths and interpreters',async()=>{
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
  }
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
  for(const source of Object.keys(STEP_SUPPORT) as (keyof typeof STEP_SUPPORT)[]){
    expect(STEP_SUPPORT[source]).toMatch(/ask/i);
    const q=request('execute',source==='grok'?{variant:'MCPTool',tool_name:'other__test'}:{command:'pnpm test'});
    expect((await inspectStep(q,copy,source)).proof).toBeUndefined();
    expect((await inspectStep(request('execute',{cwd:copy.root,command:'pnpm test'}),undefined,source)).proof).toBeUndefined();
  }
});
// The request shapes of Claude Code's adapter (claude-agent-acp 0.117) and of Hermes for a shell command.
const claudeBash=(command:string,input:object={})=>({sessionId:'test',options:[],toolCall:{toolCallId:'toolu_1',name:'Bash',status:'pending',
  rawInput:{command,description:'Run the tests',...input},title:command,kind:'execute',content:[{type:'content',content:{type:'text',text:'Run the tests'}}]}}) as RequestPermissionRequest;
const hermesShell=(command:string)=>({sessionId:'test',options:[],toolCall:{toolCallId:'perm-check-1',title:command,kind:'execute',status:'pending',
  content:[{type:'content',content:{type:'text',text:'$ '+command}}],rawInput:{command,description:''}}}) as RequestPermissionRequest;
it('accepts an allowed command as "cd COPY && COMMAND" from Claude Code and Hermes, and nothing near it',async()=>{
  const exact=`cd ${copy.root} && pnpm test`;
  for(const [source,q] of [['claude',claudeBash(exact)],['hermes',hermesShell(exact)]] as const)
    expect(await inspectStep(q,copy,source),source).toMatchObject({kind:'command',target:'pnpm test',proof:{binding,item,rule:'command'}});
  expect((await inspectStep(claudeBash(exact),copy,'claude')).agentReason).toBe('Run the tests');
  const near=[`cd ${copy.root}-other && pnpm test`,`cd ${temp} && pnpm test`,'cd /workspace && pnpm test',`cd ${copy.root}/sub && pnpm test`,
    `cd ${copy.root} && pnpm lint`,`cd ${copy.root} && pnpm test --watch`,`cd ${copy.root} && pnpm test && rm -rf data`,`cd ${copy.root} && cd .. && pnpm test`,
    `cd ${copy.root} && pnpm test; other`,`cd ${copy.root} && pnpm test | sh`,`cd ${copy.root} && pnpm test\nother`,
    `cd  ${copy.root} && pnpm test`,`cd ${copy.root}/ && pnpm test`,`cd '${copy.root}' && pnpm test`,`cd "${copy.root}" && pnpm test`,
    `cd ${copy.root} &&  pnpm test`,`cd ${copy.root} && pnpm  test`,`cd ${copy.root}; pnpm test`,`cd ${copy.root} &&pnpm test`,
    `cd ${copy.root} || pnpm test`,`cd ${copy.root} && pnpm test `,` cd ${copy.root} && pnpm test`,`pushd ${copy.root} && pnpm test`];
  for(const command of near) for(const [source,q] of [['claude',claudeBash(command)],['hermes',hermesShell(command)]] as const)
    expect((await inspectStep(q,copy,source)).proof,source+' '+command).toBeUndefined();
  // Another shape, tool or program.
  const shapes:[string,RequestPermissionRequest,string?][]=[['claude',claudeBash(exact,{run_in_background:true})],['hermes',{...hermesShell(exact),toolCall:{...hermesShell(exact).toolCall,rawInput:{command:exact,timeout:600000}}}],
    ['claude',{...claudeBash(exact),toolCall:{...claudeBash(exact).toolCall,name:'mcp__other__Bash'}}],
    ['claude',{...claudeBash(exact),toolCall:{...claudeBash(exact).toolCall,locations:[{path:outside}]}}],
    ['claude',{...claudeBash(exact),toolCall:{...claudeBash(exact).toolCall,content:[{type:'diff',path:outside,newText:'x'}]}}],
    ['hermes',{...hermesShell(exact),toolCall:{...hermesShell(exact).toolCall,kind:'edit'}}],
    ['codex',hermesShell(exact)],['grok',claudeBash(exact)],['custom',claudeBash(exact)],['hermes',hermesShell(exact),'pnpm test']];
  for(const [source,q,start] of shapes) expect((await inspectStep(q,copy,source,start)).proof,source).toBeUndefined();
  expect((await inspectStep(claudeBash(exact),undefined,'claude')).proof).toBeUndefined();
});
it('keeps Hermes’s own warning out of the agent’s words, and names an unplaced test command without allowing it',async()=>{
  const warned={...hermesShell('pnpm test'),toolCall:{...hermesShell('pnpm test').toolCall,rawInput:{command:'pnpm test',description:'flagged as dangerous'}}} as RequestPermissionRequest;
  for(const at of [copy,undefined]) expect(await inspectStep(warned,at,'hermes')).toMatchObject({kind:'command',target:'pnpm test',agentReason:null});
  expect((await inspectStep(warned,copy,'hermes')).proof).toBeUndefined();
});
it('accepts the plain command of Claude Code, which starts in the copy, and the one that Hermes’s own rule asks about',async()=>{
  const exact=`cd ${copy.root} && pnpm test`, proof={binding,item,rule:'command'};
  // Claude Code starts each command in the copy, and leaves out a "cd" to it. A subagent's folder is not known.
  expect((await inspectStep(claudeBash('pnpm test',{timeout:600000}),copy,'claude')).proof).toEqual(proof);
  for(const command of ['pnpm test',exact]){
    expect(await inspectStep(claudeBash(command),copy,'claude')).toMatchObject({target:'pnpm test',proof});
    expect((await inspectStep(claudeBash(command),copy,'claude','subagent')).proof).toBeUndefined();
  }
  const ruled=(input:object,description='approvals.tools rule "terminal" asks before this call')=>{
    const q=hermesShell('terminal '+JSON.stringify(input).replace(/":"/g,'": "').replace(/","/g,'", "'));
    return {...q,toolCall:{...q.toolCall,rawInput:{...q.toolCall.rawInput as object,description}}} as RequestPermissionRequest;
  };
  expect(await inspectStep(ruled({command:exact}),copy,'hermes')).toMatchObject({target:'pnpm test',proof});
  for(const q of [ruled({command:'pnpm test'}),ruled({command:exact+' && cat extra.txt'}),ruled({command:exact,workdir:outside}),ruled({command:exact},'flagged as dangerous')])
    expect((await inspectStep(q,copy,'hermes')).proof).toBeUndefined();
});
it('allows the short list of reading and local git commands in the copy, and nothing that could leave it',async()=>{
  const at=(path:string)=>join(copy.root,path);
  await mkdir(at('src'));await writeFile(at('src/note.txt'),'old');await writeFile(at('src/sign-in.tsx'),'');
  await mkdir(at('data'));await writeFile(at('data/sign-in.txt'),'synthetic');
  await symlink(outside,at('src/link.txt'));await symlink(temp,at('src/up'));
  const rule=async(command:string,source='claude')=>(await inspectStep(claudeBash(command),copy,source,undefined,runGit)).proof?.rule;
  const message=(body:string)=>`git commit -m "$(cat <<'EOF'\n${body}\nEOF\n)"`;
  for(const command of ['git status','git status --short','git diff','git diff HEAD -- src/note.txt','git diff --stat','git log --oneline -5','git log -1 --stat --format=%H%n%B','ls','ls -la src','pwd','cat src/note.txt',
    'grep old src/note.txt','grep -rn "old|new" src','rg -n old src',"rg -g '*.txt' old src | head -20",'git add src/note.txt','git add -- src/gone.txt','git commit -m Update',
    'git add src/note.txt && git commit -m "Update: a (small) note; done"',message("Update the note\n\nIt's (now) new."),'git status; git diff','ls -la; rg -n "old" src || grep -rn "old" --exclude-dir=.git src',`cd ${copy.root} && git status && git diff | head -n 50`])
    expect(await rule(command),command).toBe('local');
  for(const command of ['cat ../outside.txt','cat src/link.txt','cat src/up/outside.txt','cat data/sign-in.txt','pnpm test && cat src/note.txt','pnpm test; git status',
    'ls ..','ls src/up','ls /','ls ~','cat '+outside,'cat src/../src/note.txt','cat .env','cat $HOME/x','cat src/*','cat "$(id)"','cat `id`','cat src/note.txt > src/new.txt','cat < src/note.txt','cat src/note.txt &','git status || other','git status\nother',
    'grep -r old data','grep -rn synthetic .','rg synthetic','rg synthetic data','grep -R old src','grep -f ../outside.txt src/note.txt','grep old src/link.txt','rg --pre sh old src','rg -uu old src','rg -L old src','rg old src/up',
    'git diff HEAD~1','git diff main','git diff --no-index src/note.txt ../outside.txt','git diff --output=src/new.txt','git diff --ext-diff','git log -p','git show HEAD:data/sign-in.txt','git -C .. status','git -c core.fsmonitor=x status','git add ../outside.txt','git add src/link.txt',
    'git add data/sign-in.txt','git commit -F ../outside.txt','git commit -m x ../outside.txt','git commit -m "$(id)"','git push','git checkout .','git config core.hooksPath src','GIT_DIR=../x git status','env git status','sh -c "git status"','find . -name x','sed -n 1p src/note.txt',
    message('a\nEOF\nid\ncat <<X'),message('a $(id)'),message('a " b'),'cd src && git status',`cd ${temp} && git status`,'git status &&','git status ||','git status ||| ls','git status |& ls',' && git status','"git status"',"=ls"])
    expect(await rule(command),command).toBeUndefined();
  for(const source of ['hermes','codex','grok','custom'])expect(await rule('git status',source),source).toBeUndefined();
  expect((await inspectStep(claudeBash('git status'),copy,'claude','subagent')).proof).toBeUndefined();
  // A commit would run a hook, which can be the agent's own code.
  const git=(...args:string[])=>execFileSync('git',args,{cwd:copy.root});
  await writeFile(at('src/pre-commit'),'');git('config','core.hooksPath','src');
  expect([await rule('git commit -m Update'),await rule('git status')]).toEqual([undefined,'local']);
  git('config','--unset','core.hooksPath');
});
it('asks when a git command or a search would take up sign-in data that the command does not name',async()=>{
  const copy=await checkout(randomUUID()),at=(path:string)=>join(copy.root,path),git=(...args:string[])=>execFileSync('git',args,{cwd:copy.root});
  const put=async(path:string,text='synthetic')=>{await mkdir(dirname(at(path)),{recursive:true});await writeFile(at(path),text);};
  const expectRule=async(rule:string|undefined,...commands:string[])=>{for(const command of commands)
    expect((await inspectStep(claudeBash(command),copy,'claude',undefined,runGit)).proof?.rule,command).toBe(rule);};
  await put('src/note.txt');await put('data/sign-in.txt');
  await expectRule(undefined,'git add data','git add .','git add -A','git add data && git diff --cached');
  await expectRule('local','git add src','git add src/note.txt && git diff --cached && git commit -m Update','git diff');
  git('add','data');
  await expectRule(undefined,'git diff --cached','git diff HEAD','git diff data','git commit -m Update','git commit -am Update');
  await expectRule('local','git status','git diff src/note.txt','git diff --cached -- src');
  git('rm','-rfq','--cached','data');await rm(at('data'),{recursive:true});
  await expectRule('local','git add -A && git commit -m Update');
  await put('src/node_modules/passwords.md');
  await expectRule(undefined,'grep -rn synthetic src','rg synthetic src',"rg -g '*.md' synthetic src");
  await expectRule('local','grep -rn --exclude-dir=node_modules synthetic src','grep synthetic src/note.txt');
  await put('.gitignore','node_modules/\n');
  await expectRule('local','rg synthetic','rg synthetic src');
  await expectRule(undefined,'grep -rn synthetic src',"rg -g '*.txt' synthetic src",'rg synthetic src/node_modules');
  await rm(at('src/node_modules'),{recursive:true});
  await put('src/password-field.tsx');
  await expectRule('local','rg synthetic','grep -r synthetic src','git add src');
  await put('.env.local');
  await expectRule('local','rg synthetic');await expectRule(undefined,'grep -r synthetic .',"rg -g '.env*' synthetic");
  await put('.gitignore','!.env.local\n');await expectRule(undefined,'rg synthetic');
});
it('gives the same file the same answer for a direct read, a folder search and git',async()=>{
  const copy=await checkout(randomUUID()),git=(...args:string[])=>execFileSync('git',args,{cwd:copy.root});
  const names={
    asks:['sign-in.txt','passwords.md','secrets/live.txt','.env.example','auth.json','login.yaml','session.txt','key.toml','mcp.json','src/claude.json','opencode.json','.claude/settings.json','.codex/config.toml'],
    file:['config.json','src/settings.json','tsconfig.json','profile.yaml','agent-config.json','guide.md','auth/note.txt','session.ts'],
  };
  for(const [answer,paths] of Object.entries(names))for(const path of paths){
    const at=join(copy.root,path),rule=async(command:string)=>(await inspectStep(claudeBash(command),copy,'claude',undefined,runGit)).proof?.rule??'asks';
    const expected=answer==='asks'?'asks':'local';
    await mkdir(dirname(at),{recursive:true});await writeFile(at,'synthetic');
    for(const [kind,tool] of [['read','Read'],['edit','Write']] as const)
      expect((await inspectStep(request(kind,{file_path:at},tool),copy,'claude')).proof?.rule??'asks',`${tool} ${path}`).toBe(answer);
    for(const command of ['cat '+path,'grep -r synthetic .',"rg -g '*' synthetic",'git add '+path,'git add -A'])expect(await rule(command),`${command}: ${path}`).toBe(expected);
    git('add','-f',path);
    for(const command of ['git diff --cached','git diff HEAD','git commit -m Update'])expect(await rule(command),`${command}: ${path}`).toBe(expected);
    git('rm','-fq','--cached',path);await rm(at);
  }
});
it('treats only .github at the root of the copy as an ordinary folder',async()=>{
  const copy=await checkout(randomUUID()),at=(path:string)=>join(copy.root,path);
  const put=async(path:string)=>{await mkdir(dirname(at(path)),{recursive:true});await writeFile(at(path),'synthetic');};
  const expectRule=async(rule:string|undefined,...commands:string[])=>{for(const command of commands)
    expect((await inspectStep(claudeBash(command),copy,'claude',undefined,runGit)).proof?.rule,command).toBe(rule);};
  await put('.github/workflows/ci.yml');await writeFile(at('ordinary.txt'),'changed');
  await expectRule('local','git diff','git add -A','git add .github','git diff -- .github/workflows/ci.yml','git commit -am Update','grep -rn synthetic .','cat .github/workflows/ci.yml');
  await symlink(outside,at('.github/out.txt'));
  await expectRule(undefined,'cat .github/out.txt','git add .github/out.txt');
  await rm(at('.github/out.txt'));
  for(const path of ['.github/secrets.yml','.github/workflows/token.txt','.config/ci.yml','src/.github/ci.yml']){
    await put(path);
    await expectRule(undefined,'grep -rn synthetic .','cat '+path,'git add -A');
    await rm(at(path));
  }
});
