// SPDX-License-Identifier: AGPL-3.0-only
// Installed CLI lifecycle tests. Package/service commands are recorded fakes;
// no real service, user installation, agent or model is changed.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,writeFile,readFile,rm,readdir} from 'node:fs/promises';
import {dirname,join,basename} from 'node:path';
import {createHash} from 'node:crypto';
const exec=promisify(execFile);
export async function testUpgradeLifecycle(cli,root) {
  const home=join(root,'upgrade-home'),bin=join(home,'bin'),state=join(home,'state'),log=join(home,'commands.jsonl');
  await mkdir(bin,{recursive:true});await mkdir(state,{mode:0o700});
  const fake=`#!${process.execPath}
import {appendFileSync,existsSync,writeFileSync} from 'node:fs';
import {basename} from 'node:path';
const name=basename(process.argv[1]),args=process.argv.slice(2);
appendFileSync(process.env.FIXTURE_LOG,JSON.stringify({name,args})+'\\n');
if(name==='npm'){if(args.includes('prefix')){process.stdout.write(process.env.FIXTURE_PREFIX+'\\n');process.exit(0);}if(process.env.FIXTURE_PACKAGE_FAIL)process.exit(7);process.exit(0);}
if(args.includes('print') || args.includes('is-active')){
 if(!process.env.FIXTURE_RUNNING)process.exit(3);
 process.stdout.write('fixture = {\\n  pid = '+process.env.FIXTURE_PID+'\\n}\\n');process.exit(0);
}
if((args.includes('bootstrap') || args.includes('enable')) && process.env.FIXTURE_START_FAIL && !existsSync(process.env.FIXTURE_START_FAIL)){
 writeFileSync(process.env.FIXTURE_START_FAIL,'failed once');process.exit(8);
}
`;
  for(const name of ['npm','launchctl','systemctl'])await writeFile(join(bin,name),fake,{mode:0o700});
  const env={...process.env,HOME:home,PATH:bin+':'+process.env.PATH,SYNAUTA_UPDATE_CHECK:'0',SYNAUTA_URL:'https://unused.invalid',SYNAUTA_OWNER_TOKEN_FILE:join(home,'absent-owner-token'),FIXTURE_LOG:log,FIXTURE_PID:String(process.pid),FIXTURE_PREFIX:dirname(dirname(cli))};
  const run=(args,extra={})=>exec(cli,args,{env:{...env,...extra},timeout:45000});
  const config=join(home,'acp.json'),connection=join(home,'connection.json'),id='11111111-1111-4111-8111-111111111111';
  await writeFile(connection,JSON.stringify({server:'http://127.0.0.1:1',credentialFile:'unused',stateDirectory:state,instances:[{id}]}),{mode:0o600});
  await writeFile(config,JSON.stringify({connectionFile:connection,agents:[{instanceId:id,command:process.execPath,args:[],cwd:home}]}),{mode:0o600});
  const legacyPreview=await run(['runner','upgrade']),preview=await run(['upgrade']);assert.equal(preview.stdout,legacyPreview.stdout);assert.equal(await readFile(log,'utf8').catch(()=>''),'');
  const startFail=join(home,'start-failed');
  await assert.rejects(run(['runner','service','install','--config',config,'--yes'],{FIXTURE_START_FAIL:startFail}));
  // Retry must reuse verified owned files, rather than fail with EEXIST.
  await run(['runner','service','install','--config',config,'--yes'],{FIXTURE_START_FAIL:startFail});
  const record=JSON.parse(await readFile(join(home,'.local/state/synauta/services',(await readdir(join(home,'.local/state/synauta/services')))[0]),'utf8'));
  assert.equal(record.cli,cli);assert.equal(record.method,'npm');
  if(process.platform==='darwin')await exec('/usr/bin/plutil',['-lint',record.unit]);
  // A crashed connector restarts after a pause; a requested stop stays stopped.
  const restartPolicy=process.platform==='darwin'?'<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict><key>ThrottleInterval</key><integer>30</integer>':'Restart=on-failure\nRestartSec=30';
  const legacyPolicy=process.platform==='darwin'?'<key>KeepAlive</key><false/>':'Restart=no';
  assert.ok((await readFile(record.unit,'utf8')).includes(restartPolicy));
  const recordFile=join(home,'.local/state/synauta/services',basename(record.unit).replace(/\.(plist|service)$/,'')+'.json');
  const makeLegacy=async()=>{const legacy=(await readFile(record.unit,'utf8')).replace(restartPolicy,legacyPolicy);await writeFile(record.unit,legacy,{mode:0o600});await writeFile(recordFile,JSON.stringify({...record,unitHash:createHash('sha256').update(legacy).digest('hex')}),{mode:0o600});};
  const assertUpdated=async()=>{const unit=await readFile(record.unit,'utf8');assert.ok(unit.includes(restartPolicy));assert.equal(JSON.parse(await readFile(recordFile,'utf8')).unitHash,createHash('sha256').update(unit).digest('hex'));};
  await makeLegacy();await writeFile(log,'');
  assert.match((await run(['runner','service','install','--config',config,'--yes'])).stdout,/updated and started/);await assertUpdated();
  const before=await readFile(config,'utf8');
  let busy=false;
  const acknowledger=setInterval(async()=>{
    if(busy)return;busy=true;
    try{const request=JSON.parse(await readFile(join(state,'upgrade-request'),'utf8'));await writeFile(join(state,'activity.json'),JSON.stringify({pid:process.pid,at:new Date().toISOString(),status:'paused',request:request.token}),{mode:0o600});}catch{}finally{busy=false;}
  },25);
  // Two skills that an older version installed for the owner's assistant; the user changed one of them.
  const skills=[join(home,'.claude/skills/synauta/SKILL.md'),join(home,'.agents/skills/synauta/SKILL.md')],older='Text of an older version.\n',data=join(home,'.local/share/synauta/cli');
  for(const [index,file] of skills.entries()){await mkdir(dirname(file),{recursive:true});await writeFile(file,index?older+'My own line.\n':older);}
  await mkdir(data,{recursive:true});await writeFile(join(data,'skills.json'),JSON.stringify(Object.fromEntries(skills.map(file=>[file,{hash:createHash('sha256').update(older).digest('hex'),folder:true}]))));
  try {
    await writeFile(log,'');
    await assert.rejects(run(['runner','upgrade','--yes'],{FIXTURE_RUNNING:'1',FIXTURE_PREFIX:home}),/different installation/);
    const mismatch=(await readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(mismatch.length,1);assert.deepEqual(mismatch[0].args,['prefix','--global']);
    await writeFile(log,'');
    await assert.rejects(run(['runner','upgrade','--yes'],{FIXTURE_RUNNING:'1',FIXTURE_PACKAGE_FAIL:'1'}));
    assert.equal(await readFile(join(state,'upgrade-request'),'utf8').catch(()=>null),null);
    const failed=(await readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(failed.some(c=>c.args.includes('bootout') || c.args.includes('stop')),false);
    await writeFile(log,'');
    const result=await run(['upgrade','--yes'],{FIXTURE_RUNNING:'1'});
    assert.match(result.stdout,/1 running owned services were restarted/);
    assert.equal(await readFile(skills[0],'utf8'),(await run(['assistant','guide'])).stdout);assert.match(result.stdout,/Updated the skill for your assistant: .*\.claude/);
    assert.equal(await readFile(skills[1],'utf8'),older+'My own line.\n');assert.match(result.stdout,/You changed this skill, so it was not updated: .*\.agents/);
    assert.equal(await readFile(config,'utf8'),before);
    const calls=(await readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
    const packageIndex=calls.findIndex(c=>c.name==='npm' && c.args.includes('install'));assert.deepEqual(calls[packageIndex].args,['install','-g','synauta@latest']);
    assert.ok(calls.findIndex(c=>c.args.includes('bootout') || c.args.includes('stop'))>packageIndex);
    const stopped=await run(['runner','upgrade','--yes']);assert.match(stopped.stdout,/0 running owned services/);
    // Updating a running legacy service waits for idle before stopping it.
    await makeLegacy();await writeFile(log,'');
    assert.match((await run(['runner','service','install','--config',config,'--yes'],{FIXTURE_RUNNING:'1'})).stdout,/updated and started/);await assertUpdated();
    const updateCalls=(await readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
    assert.ok(updateCalls.some(c=>c.args.includes('bootout') || c.args.includes('stop')));
    assert.equal(await readFile(join(state,'upgrade-request'),'utf8').catch(()=>null),null);
    // A candidate with SYNAUTA_HOME keeps its own records, label and upgrade path.
    const nextHome=join(home,'.synauta-next'),nextState=join(nextHome,'conn-state'),nextConfig=join(home,'next-acp.json'),nextConnection=join(home,'next-connection.json');
    const candidate={SYNAUTA_HOME:nextHome,SYNAUTA_CANDIDATE:'0123456789ab'};
    await writeFile(nextConnection,JSON.stringify({server:'http://127.0.0.1:1',credentialFile:'unused',stateDirectory:nextState,instances:[{id}]}),{mode:0o600});
    await writeFile(nextConfig,JSON.stringify({connectionFile:nextConnection,agents:[{instanceId:id,command:process.execPath,args:[],cwd:home}]}),{mode:0o600});
    const defaultRecords=await readdir(join(home,'.local/state/synauta/services'));
    await writeFile(log,'');
    await run(['runner','service','install','--config',nextConfig,'--yes'],candidate);
    assert.deepEqual(await readdir(join(home,'.local/state/synauta/services')),defaultRecords);
    const nextRecords=await readdir(join(nextHome,'state','services'));assert.equal(nextRecords.length,1);
    const nextRecord=JSON.parse(await readFile(join(nextHome,'state','services',nextRecords[0]),'utf8'));
    assert.match(nextRecord.id,/^ai\.synauta\.connector\.synautanext[0-9a-f]{6}\.[0-9a-f]{16}$/);assert.notEqual(nextRecord.unit,record.unit);
    const nextUnit=await readFile(nextRecord.unit,'utf8');assert.ok(nextUnit.includes(nextHome) && nextUnit.includes('0123456789ab'));
    assert.equal(await readFile(record.unit,'utf8').then(text=>text.includes('SYNAUTA_HOME')),false);
    await writeFile(log,'');
    await assert.rejects(run(['upgrade','--yes'],candidate),/candidate build 0123456789ab/);
    assert.equal((await readFile(log,'utf8')).includes('"install"'),false);
    assert.match((await run(['version'],candidate)).stdout,/candidate 0123456789ab\)\nHome: /);
    await assert.rejects(run(['runner','service','install','--config',nextConfig],{SYNAUTA_HOME:'relative/home'}),/absolute path/);
  } finally {clearInterval(acknowledger);while(busy)await new Promise(resolve=>setTimeout(resolve,20));await rm(home,{recursive:true,force:true});}
  console.info(`Installed CLI upgrade lifecycle passed (${basename(dirname(cli))}; simulated ${process.platform} service manager).`);
}
