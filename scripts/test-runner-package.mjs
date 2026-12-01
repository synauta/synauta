// Clean-prefix distribution test. Uses synthetic credentials and a loopback model.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packageRunner } from './package-runner.mjs';
const exec = promisify(execFile);
const root = await mkdtemp(join(tmpdir(), 'synauta-package-'));
const run = async (file, args, options = {}) =>
  (
    await exec(file, args, {
      maxBuffer: 1024 * 1024,
      timeout: 180000,
      ...options,
    })
  ).stdout;
try {
  const artifacts = [];
  for (const name of ['first', 'second']) {
    const directory = await packageRunner(join(root, name));
    const packed = JSON.parse(
      await run('npm', ['pack', '--ignore-scripts', '--json'], {
        cwd: directory,
      }),
    )[0];
    assert.ok(
      packed.files.every((file) =>
        /^(?:js\/[^/]+\.mjs|runtime\/(?:cli|runner|contracts)\/[^/]+\.(?:js|d\.ts)|package\.json|npm-shrinkwrap\.json|LICENSE|README\.md)$/.test(
          file.path,
        ),
      ),
    );
    const manifest = JSON.parse(
      await readFile(join(directory, 'package.json'), 'utf8'),
    );
    assert.equal(manifest.private, true);
    assert.equal(manifest.scripts, undefined);
    assert.ok(!JSON.stringify(manifest).includes('workspace:'));
    artifacts.push({
      path: join(directory, packed.filename),
      integrity: packed.integrity,
    });
  }
  assert.equal(
    artifacts[0].integrity,
    artifacts[1].integrity,
    'Same inputs must produce identical npm artifacts',
  );
  const prefix = join(root, 'install');
  await mkdir(prefix);
  await run('npm', [
    'install',
    '--prefix',
    prefix,
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--registry=https://registry.npmjs.org',
    artifacts[0].path,
  ]);
  const installed = join(prefix, 'node_modules', 'synauta');
  const cli = join(prefix, 'node_modules', '.bin', 'synauta');
  assert.equal(
    (await run(cli, ['--version'], { cwd: root })).trim(),
    '0.1.0-rc.1',
  );
  assert.match(
    await run(cli, ['runner', '--help'], { cwd: root }),
    /runner --config/,
  );
  assert.match(
    await run(cli, ['rooms', '--help'], { cwd: root }),
    /room create/,
  );
  const project = join(root, 'legacy');
  await run(cli, ['init', project, '--name', 'package-test']);
  assert.match(
    await run(cli, ['validate', join(project, 'synauta.json')]),
    /Valid/,
  );
  const child = join(prefix, 'acceptance.mjs');
  await writeFile(
    child,
    `import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {writeFile,mkdir,readFile} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
const installed=process.argv[2];const root=process.argv[3];const load=path=>import(pathToFileURL(join(installed,'runtime',path)).href);
const {RunnerClient}=await load('runner/client.js');const {executor}=await load('runner/executor.js');const {checkRunner}=await load('runner/main.js');
const {ModelView,RoomLimits,CompletePost}=await load('contracts/index.js');
const ids=Object.fromEntries(['runner','instance','room','participant','run','message'].map(key=>[key,randomUUID()]));
const credential='a'.repeat(64);const file=join(root,'credential');await writeFile(file,credential,{mode:0o600});
const instance=ModelView.parse({id:ids.instance,name:'Installed model',providerRef:'local',model:'synthetic',kind:'model',adapter:'openai-compatible',executionTarget:'runner:'+ids.runner,enabled:true});
let claimed=false;let completed=null;let deltas=0;let providerCalls=0;let advertised;
const control={cancellations:[],leases:[]};
const server=createServer(async(req,res)=>{try{
 let raw='';for await(const chunk of req)raw+=chunk;const body=raw?JSON.parse(raw):{};let value;
 if(req.url==='/provider/chat/completions'){providerCalls++;value={choices:[{message:{content:'Packaged model replied'}}],usage:{prompt_tokens:10,completion_tokens:4}};}
 else {assert.equal(req.headers.authorization,'Bearer '+credential);
 if(req.url==='/v1/runners/register'){advertised=body.instances[0].capabilities;value={runner:{id:ids.runner,name:'Installed runner',status:'active',online:true,lastHeartbeat:new Date().toISOString(),rotatedAt:new Date().toISOString(),repositoryBindings:[]},instances:[instance]};}
 else if(req.url==='/v1/runs/claim'){const work=claimed?null:{lease:{runId:ids.run,fencingToken:1,expiresAt:new Date(Date.now()+45000).toISOString()},instance,capabilities:advertised,roomId:ids.room,participantId:ids.participant,handle:'model',collaborative:false,deadlineAt:new Date(Date.now()+60000).toISOString(),limits:RoomLimits.parse({maxRunSeconds:60}),context:{fromSeq:1,uptoSeq:1,triggerMessageId:ids.message,roomTitle:'Package acceptance',participants:['model'],messages:[{id:ids.message,seq:1,author:'Owner',body:'Reply once',late:false,attachments:[]}],summary:null},nativeSession:null,repositoryBindingId:null};claimed=true;value={work,cancellations:[]};}
 else if(req.url.endsWith('/events')){deltas++;value=control;}
 else if(req.url.endsWith('/heartbeat'))value=control;
 else if(req.url.endsWith('/complete')){completed=CompletePost.parse(body);value={ok:true};}
 else throw new Error('Unexpected route');}
 res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(value));
 }catch{res.writeHead(500);res.end('{}');}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();
const config={server:'http://127.0.0.1:'+address.port,credentialFile:file,stateDirectory:join(root,'state'),instances:[{id:ids.instance,adapter:'openai-compatible',model:'synthetic',baseUrl:'http://127.0.0.1:'+address.port+'/provider'}],repositories:{}};
const path=join(root,'config.json');await writeFile(path,JSON.stringify(config),{mode:0o600});assert.equal(checkRunner(path).valid,true);
assert.throws(()=>checkRunner(path,'http://remote.invalid'),/Runner setup is invalid/);
try{const client=new RunnerClient(config,executor(config));await client.register();assert.equal(await client.once(),true);assert.equal(providerCalls,1);assert.equal(completed.status,'succeeded');assert.equal(completed.text,'Packaged model replied');assert.ok(deltas>0);assert.equal(await client.once(),false);}finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
const require=createRequire(join(installed,'package.json'));const {Client}=await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/index.js')).href);const {StdioClientTransport}=await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/stdio.js')).href);
const actions=join(root,'actions');await writeFile(actions,'');const toolsConfig=join(root,'tools.json');await writeFile(toolsConfig,JSON.stringify({snapshot:{revision:'a'.repeat(40),files:{'README.md':'Installed repository tool'}},collaborative:false,participants:[],output:actions}));
const transport=new StdioClientTransport({command:process.execPath,args:[join(installed,'runtime/runner/repository-tools.js'),toolsConfig],stderr:'pipe'});transport.stderr?.on('data',chunk=>process.stderr.write(chunk));const client=new Client({name:'installed-check',version:'1'});await client.connect(transport);
try{assert.equal((await client.listTools()).tools.length,4);const result=await client.callTool({name:'read_file',arguments:{path:'README.md'}});assert.ok(JSON.stringify(result).includes('Installed repository tool'));assert.equal((await client.callTool({name:'write_file',arguments:{path:'README.md',content:'bad'}})).isError,true);}finally{await client.close();}
const output=await promisify(execFile)(process.execPath,[require.resolve('@openai/codex/bin/codex.js'),'--version']);assert.match(output.stdout,/codex/);
if(process.platform==='darwin'){const {sandboxProfile,verifySandbox}=await load('runner/sandbox.js');const directory=join(root,'sandbox');await mkdir(directory);const profile=await sandboxProfile(directory,[directory,dirname(process.execPath)],[]);await verifySandbox(directory,profile);}
assert.equal((await readFile(actions,'utf8')),'');console.log('Installed runner HTTP, native imports, MCP tools and platform controls passed.');
`,
  );
  console.log(
    (
      await run(process.execPath, [child, installed, root], { cwd: prefix })
    ).trim(),
  );
  console.log(
    'Identical package digests, clean-prefix install, legacy CLI and private publication gate passed.',
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
