// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { backupStatus, scheduleConfig, scheduledBackup } from '../scripts/ops/scheduled-backup.mjs';
import { backupJob } from '../scripts/ops/create-backup-job.mjs';

async function fixture(fn) {
  const root = await realpath(await mkdtemp(join(tmpdir(),'synauta-schedule-')));
  const app = join(root,'app'); const backups = join(root,'backups'); const file = join(root,'schedule.json');
  const config = {version:1,deploymentDirectory:app,backupDirectory:backups};
  try {
    await mkdir(app);await mkdir(backups,{mode:0o700});
    await writeFile(join(app,'compose.yaml'),'services: {}\n');
    await writeFile(join(app,'.env'),`COMPOSE_PROJECT_NAME=synauta-test\nSYNAUTA_IMAGE=sha256:${'a'.repeat(64)}\nSYNAUTA_PORT=18790\nPUBLIC_ORIGIN=http://127.0.0.1:18790\n`,{mode:0o600});
    await writeFile(file,JSON.stringify(config),{mode:0o600});
    await fn({root,app,backups,file,config});
  } finally { await rm(root,{recursive:true,force:true}); }
}
test('rejects overlapping storage, symbolic links and unknown configuration before running a backup',()=>fixture(async({root,app,backups,file,config})=>{
  assert.equal((await scheduleConfig(file)).project,'synauta-test');
  for(const directory of [app,root]) {
    await writeFile(file,JSON.stringify({...config,backupDirectory:directory}));
    await assert.rejects(scheduleConfig(file));
  }
  const nested=join(app,'backups');await mkdir(nested,{mode:0o700});
  await writeFile(file,JSON.stringify({...config,backupDirectory:nested}));await assert.rejects(scheduleConfig(file),/separate/);
  const link=join(root,'linked');await symlink(backups,link);
  await writeFile(file,JSON.stringify({...config,backupDirectory:link}));await assert.rejects(scheduleConfig(file),/Real backup/);
  await writeFile(file,JSON.stringify({...config,retentionDays:1}));await assert.rejects(scheduleConfig(file),/Invalid/);
  const alias=join(root,'deployment-alias');await symlink(app,alias);
  await writeFile(file,JSON.stringify({...config,deploymentDirectory:alias}));assert.equal((await scheduleConfig(file)).deploymentDirectory,alias);
  await writeFile(file,JSON.stringify({...config,deploymentDirectory:alias,backupDirectory:nested}));await assert.rejects(scheduleConfig(file),/separate/);
  await writeFile(file,JSON.stringify(config));const configLink=join(root,'config-link');await symlink(file,configLink);await assert.rejects(scheduleConfig(configLink),/Private configuration/);
}));
test('records successful immutable backups, preserves earlier backups and detects stale success',()=>fixture(async({app,backups,file})=>{
  const take=async(source,destination)=>{assert.equal(source,app);await mkdir(destination,{mode:0o700});await writeFile(join(destination,'synthetic'),'test');};
  const first=await scheduledBackup(file,take);const second=await scheduledBackup(file,take);
  assert.notEqual(first.directory,second.directory);
  assert.equal(await readFile(join(first.directory,'synthetic'),'utf8'),'test');
  assert.equal((await backupStatus(file)).healthy,true);
  assert.equal((await backupStatus(file,Date.now()+37*3600000)).healthy,false);
  assert.equal((await readdir(backups)).filter(name=>name.startsWith('nightly-')).length,2);
  assert.equal((await readdir(backups)).includes('.scheduled-backup.lock'),false);
}));
test('rejects concurrent jobs without disturbing their lock or running status',()=>fixture(async({backups,file})=>{
  let release;let entered;const started=new Promise(resolve=>{entered=resolve;});
  const first=scheduledBackup(file,async(_source,destination)=>{entered();await new Promise(resolve=>{release=resolve;});await mkdir(destination);});
  await started;
  try { await assert.rejects(scheduledBackup(file,async()=>assert.fail('Concurrent backup ran')));assert.equal(JSON.parse(await readFile(join(backups,'scheduled-status.json'),'utf8')).state,'running'); }
  finally { release();await first; }
  assert.equal((await backupStatus(file)).healthy,true);
}));
test('retains the last good backup after a failure and never exposes the thrown diagnostics',()=>fixture(async({backups,file})=>{
  const first=await scheduledBackup(file,async(_source,destination)=>{await mkdir(destination);});
  await assert.rejects(scheduledBackup(file,async()=>{throw new Error('synthetic-private-path-and-credential');}),/Scheduled backup failed/);
  const saved=await readFile(join(backups,'scheduled-status.json'),'utf8');
  assert.equal(saved.includes('synthetic-private'),false);
  const status=JSON.parse(saved);assert.equal(status.lastBackup,first.status.lastBackup);assert.equal(status.state,'failed');
  assert.equal((await backupStatus(file)).healthy,false);
  await mkdir(join(backups,'.scheduled-backup.lock'));
  await assert.rejects(scheduledBackup(file)); // A crash lock is never automatically stolen.
}));
test('renders shell-free LaunchAgent arguments and refuses invalid schedules',()=>{
  const input={label:'org.synauta.backup.example',node:'/opt/bin/node',script:'/srv/synauta & tools/job.mjs',config:'/srv/private/job.json',root:'/srv/example',logs:'/srv/backups',hour:3,minute:15};
  const plist=backupJob(input);
  assert.match(plist,/<string>\/srv\/synauta &amp; tools\/job.mjs<\/string>/);
  assert.match(plist,/<key>RunAtLoad<\/key><false\/>/);assert.match(plist,/<key>KeepAlive<\/key><false\/>/);
  assert.match(plist,/<integer>3<\/integer>/);assert.equal(plist.includes('/bin/sh'),false);
  assert.notEqual(backupJob({...input,label:'org.synauta.backup.synauta_prod'}),backupJob({...input,label:'org.synauta.backup.synauta-prod'}));
  for(const patch of [{hour:24},{minute:-1},{node:'node'},{config:'/srv/bad\npath'},{label:'<bad>'}])assert.throws(()=>backupJob({...input,...patch}));
});
test('checks config without creating artifacts and generates a non-overwriting valid plist',()=>fixture(async({root,app,backups,file})=>{
  const before=await readdir(backups);
  const checked=spawnSync(process.execPath,['scripts/ops/scheduled-backup.mjs','check',file],{encoding:'utf8'});
  assert.equal(checked.status,0);assert.deepEqual(await readdir(backups),before);
  const commandAlias=join(root,'scheduled.mjs');await symlink(fileURLToPath(new URL('../scripts/ops/scheduled-backup.mjs',import.meta.url)),commandAlias);
  const aliased=spawnSync(process.execPath,[commandAlias,'check',file],{encoding:'utf8'});assert.equal(aliased.status,0);assert.match(aliased.stdout,/configuration is valid/);
  const output=join(root,'job.plist');const args=['scripts/ops/create-backup-job.mjs','--config',file,'--output',output,'--node',process.execPath];
  assert.equal(spawnSync(process.execPath,args).status,0);
  const xml=await readFile(output,'utf8');assert.equal(spawnSync(process.execPath,args).status,1);assert.equal(await readFile(output,'utf8'),xml);
  const parsed=spawnSync('python3',['-c','import plistlib,sys; p=plistlib.load(open(sys.argv[1],"rb")); assert p["ProgramArguments"][2]=="run"; assert p["StartCalendarInterval"]["Hour"]==3',output]);
  assert.equal(parsed.status,0);
  const env=join(app,'.env');await writeFile(env,(await readFile(env,'utf8')).replace('COMPOSE_PROJECT_NAME=synauta-test','COMPOSE_PROJECT_NAME=synauta_test'));
  const alternate=join(root,'underscore.plist');const secondArgs=args.map(value=>value===output?alternate:value);
  assert.equal(spawnSync(process.execPath,secondArgs).status,0);
  assert.match(await readFile(alternate,'utf8'),/<string>org.synauta.backup.synauta_test<\/string>/);
  assert.match(xml,/<string>org.synauta.backup.synauta-test<\/string>/);
}));
