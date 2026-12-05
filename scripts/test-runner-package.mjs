// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
// Clean-prefix distribution test. Uses synthetic Synauta credentials and an external transport stub.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { packageRunner } from './package-runner.mjs';
import { version } from '../js/index.mjs';
import { BUILD_INFO, RUNNER_POLICY } from '../packages/contracts/dist/index.js';
import {testUpgradeLifecycle} from './test-upgrade-lifecycle.mjs';
import { supportedNodeRange } from '../js/node-support.mjs';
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
        /^(?:js\/[^/]+\.mjs|runtime\/(?:cli|runner|contracts|acp)\/(?:[^/]+\.(?:js|d\.ts)|LICENSE|NOTICE)|LICENSES\/(?:AGPL-3\.0-only|Apache-2\.0)\.txt|package\.json|npm-shrinkwrap\.json|LICENSE|NOTICE|SOURCE\.md|README\.md|CHANGELOG\.md)$/.test(
          file.path,
        ),
      ),
    );
    const manifest = JSON.parse(
      await readFile(join(directory, 'package.json'), 'utf8'),
    );
    assert.equal(manifest.private, true);
    assert.equal(manifest.engines.node, supportedNodeRange);
    assert.equal(manifest.license, 'AGPL-3.0-only');
    assert.equal(manifest.publishConfig.tag, 'latest');
    assert.equal(await readFile(join(directory, 'LICENSE'), 'utf8'), await readFile(join(directory, 'LICENSES/AGPL-3.0-only.txt'), 'utf8'));
    for (const unit of ['cli', 'runner', 'contracts', 'acp']) {
      const license = unit === 'contracts' ? 'Apache-2.0' : 'AGPL-3.0-only';
      for (const file of ['LICENSE', 'NOTICE']) assert.ok(packed.files.some(entry => entry.path === `runtime/${unit}/${file}`));
      assert.equal(await readFile(join(directory, 'runtime', unit, 'LICENSE'), 'utf8'), await readFile(join(directory, 'LICENSES', license + '.txt'), 'utf8'));
    }
    assert.match(await readFile(join(directory, 'SOURCE.md'), 'utf8'), /Source revision: [a-f0-9]{40}/);
    assert.equal(JSON.parse(await readFile(join(directory, 'npm-shrinkwrap.json'), 'utf8')).packages[''].license, manifest.license);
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
    '--global',
    '--prefix',
    prefix,
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--registry=https://registry.npmjs.org',
    artifacts[0].path,
  ]);
  const installed = join(prefix, 'lib', 'node_modules', 'synauta');
  for (const file of ['README.md', 'CHANGELOG.md']) {
    const body = await readFile(join(installed, file), 'utf8');
    assert.match(body, /synauta@0\.1\.0-rc\.1/);
    assert.match(body, /AGPL-3\.0-only/);
  }
  const notice = await readFile(join(installed, 'NOTICE'), 'utf8');
  for (const component of ['@synauta/contracts', 'js/index.mjs', 'js/legacy-cli.mjs']) assert.ok(notice.includes(component));
  assert.equal(JSON.parse(await readFile(join(installed, 'package.json'), 'utf8')).license, 'AGPL-3.0-only');
  for (const unit of ['cli', 'runner', 'contracts', 'acp']) {
    const license = unit === 'contracts' ? 'Apache-2.0' : 'AGPL-3.0-only';
    assert.equal(await readFile(join(installed, 'runtime', unit, 'LICENSE'), 'utf8'), await readFile(join(installed, 'LICENSES', license + '.txt'), 'utf8'));
    assert.ok((await readFile(join(installed, 'runtime', unit, 'NOTICE'), 'utf8')).includes('Apache-2.0'));
  }
  assert.match(await readFile(join(installed, 'SOURCE.md'), 'utf8'), /Source revision: [a-f0-9]{40}/);
  const cli = join(prefix, 'bin', 'synauta');
  const governance = JSON.parse(await run(cli, ['governance','validate',resolve('examples/governance')], {cwd:root,env:{...process.env,SYNAUTA_OWNER_TOKEN_FILE:join(root,'missing-token')}}));
  assert.deepEqual(governance,{valid:true,workspace:'example-project',goals:1});
  await assert.rejects(run(cli,['governance','validate',join(root,'missing-governance')],{cwd:root}));
  assert.equal(
    await run(cli, ['--version'], { cwd: root }),
    version + '\n',
  );
  assert.equal(await run(cli, ['runner', '--version'], {cwd:root}), version+'\n');
  const details=await run(cli,['version'],{cwd:root});
  assert.ok(details.includes(`Commit: ${BUILD_INFO.commit}`));
  assert.ok(details.includes(`Built: ${BUILD_INFO.buildTime}`));
  assert.ok(details.includes(`Runner protocol: v${RUNNER_POLICY.protocol.min}–v${RUNNER_POLICY.protocol.max}`));
  assert.match(
    await run(cli, ['runner', '--help'], { cwd: root }),
    /runner list/,
  );
  assert.match(
    await run(cli, ['rooms', '--help'], { cwd: root }),
    /room create/,
  );
  assert.match(await run(cli, ['acp', '--help'], {cwd: root}), /acp check/);
  assert.match(await run(cli, ['acp', 'setup', '--help'], {cwd: root}), /acp setup --server/);
  await assert.rejects(run(cli, ['acp', 'setup', '--server', 'https://example.invalid', '--code', 'ABCD-1234-EF56'], {cwd: root}), /interactive terminal/);
  const acpFixture = join(root, 'acp-fixture.mjs');
  await writeFile(acpFixture, `import {createInterface} from 'node:readline';
for await (const line of createInterface({input:process.stdin})) {
 const request=JSON.parse(line);
 if(request.method!=='initialize') throw new Error('Check must not create sessions or call a model');
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result:{protocolVersion:1,agentCapabilities:{},agentInfo:{name:'Installed ACP fixture',version:'1.0.0'}}})+'\\n');
}
`);
  const instanceId = '11111111-1111-4111-8111-111111111111';
  await writeFile(join(root, 'connection.json'), JSON.stringify({server:'http://127.0.0.1:1',credentialFile:'unused-token',stateDirectory:'acp-state',instances:[{id:instanceId}]}), {mode:0o600});
  const acpConfig = join(root, 'acp.json');
  await writeFile(acpConfig, JSON.stringify({connectionFile:'connection.json',agents:[{instanceId,command:process.execPath,args:[acpFixture],cwd:root}]}), {mode:0o600});
  const report=JSON.parse(await run(cli,['acp','check','--config',acpConfig],{cwd:root}));
  assert.equal(report[0].agent.name,'Installed ACP fixture');
  await testUpgradeLifecycle(cli,root);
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
const {RunnerClient}=await load('runner/client.js');const {loadConfig}=await load('runner/main.js');
const {ModelView,RoomLimits,CompletePost}=await load('contracts/index.js');
const ids=Object.fromEntries(['runner','instance','room','participant','run','message'].map(key=>[key,randomUUID()]));
const credential='a'.repeat(64);const file=join(root,'credential');await writeFile(file,credential,{mode:0o600});
const instance=ModelView.parse({id:ids.instance,name:'Installed model',providerRef:'local',model:'synthetic',kind:'agent',adapter:'external-agent',executionTarget:'runner:'+ids.runner,enabled:true});
let claimed=false;let completed=null;let deltas=0;let providerCalls=0;let advertised;
const control={cancellations:[],leases:[]};
const server=createServer(async(req,res)=>{try{
 let raw='';for await(const chunk of req)raw+=chunk;const body=raw?JSON.parse(raw):{};let value;
 {assert.equal(req.headers.authorization,'Bearer '+credential);
 if(req.url==='/v1/runners/register'){advertised=body.instances[0].capabilities;value={runner:{id:ids.runner,name:'Installed runner',status:'active',online:true,lastHeartbeat:new Date().toISOString(),rotatedAt:new Date().toISOString(),repositoryBindings:[]},instances:[instance]};}
 else if(req.url==='/v1/runs/claim'){const work=claimed?null:{lease:{runId:ids.run,fencingToken:1,expiresAt:new Date(Date.now()+45000).toISOString()},instance,capabilities:advertised,roomId:ids.room,participantId:ids.participant,handle:'model',collaborative:false,deadlineAt:new Date(Date.now()+60000).toISOString(),limits:RoomLimits.parse({maxRunSeconds:60}),context:{fromSeq:1,uptoSeq:1,triggerMessageId:ids.message,roomTitle:'Package acceptance',participants:['model'],messages:[{id:ids.message,seq:1,author:'Owner',body:'Reply once',late:false,attachments:[]}],summary:null},nativeSession:null,repositoryBindingId:null};claimed=true;value={work,cancellations:[]};}
 else if(req.url.endsWith('/events')){deltas++;value=control;}
 else if(req.url.endsWith('/heartbeat'))value=control;
 else if(req.url.endsWith('/complete')){completed=CompletePost.parse(body);value={ok:true};}
 else throw new Error('Unexpected route');}
 res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(value));
 }catch{res.writeHead(500);res.end('{}');}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();
const config={server:'http://127.0.0.1:'+address.port,credentialFile:file,stateDirectory:join(root,'state'),instances:[{id:ids.instance}]};
const path=join(root,'config.json');await writeFile(path,JSON.stringify(config),{mode:0o600});assert.equal(loadConfig(path).instances[0].id,ids.instance);
assert.throws(()=>loadConfig(path,'http://remote.invalid'),/Invalid Synauta connection/);
const external={capabilities:()=>({imageInput:false,fileInput:false,fileOutput:false,tools:false,nativeSessions:false,streaming:true,cancellation:true,usage:false,readOnlyEnforced:false}),execute:async(work,signal,emit)=>{await emit('External reply');return{text:'External reply',nativeSession:null,resumed:false,usage:{},replyRequests:[],files:[]};}};
try{const client=new RunnerClient(config,external);await client.register();assert.equal(await client.once(),true);assert.equal(providerCalls,0);assert.equal(completed.status,'succeeded');assert.equal(completed.text,'External reply');assert.ok(deltas>0);assert.equal(await client.once(),false);}finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
console.log('Installed external transport passed without repository access or model calls.');
`,
  );
  console.log(
    (
      await run(process.execPath, [child, installed, root], { cwd: prefix })
    ).trim(),
  );
  console.log(
    'Identical package digests, clean-prefix install, ACP handshake, legacy CLI and private publication gate passed.',
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
