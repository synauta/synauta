// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
// Disposable acceptance drill: never reads the operator's .env, secrets or volumes.
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { createServer } from 'node:net';
import { scheduledBackup, backupStatus } from './ops/scheduled-backup.mjs';
import { restore } from './ops/restore.mjs';
import { command, deployment } from './ops/common.mjs';
const root=await mkdtemp(resolve(tmpdir(),'synauta-recovery-'));const deployments=[];
const image=await command('docker',['image','inspect','--format','{{.Id}}',process.env.SYNAUTA_TEST_IMAGE ?? 'synauta-rooms:local']);
const port=()=>new Promise((accept,reject)=>{const server=createServer();server.on('error',reject);server.listen(0,'127.0.0.1',()=>{const value=server.address().port;server.close(()=>accept(value));});});
try {
  for(const name of ['source','target']) {
    const path=resolve(root,name);const number=await port();const project=`synauta-recovery-${randomBytes(5).toString('hex')}`;
    for(const dir of ['secrets','auth','attachments'])await mkdir(resolve(path,'.local',dir),{recursive:true,mode:0o700});
    await copyFile('deploy/compose.yaml',resolve(path,'compose.yaml'));
    const key=randomBytes(32).toString('hex');
    for(const [name,value] of [['owner-token',key],['database',randomBytes(32).toString('hex')]])await writeFile(resolve(path,'.local/secrets',name),value,{mode:0o600});
    await writeFile(resolve(path,'.local/auth/auth.json'),'{"ownerKeyLogin":true}',{mode:0o600});
    await writeFile(resolve(path,'.env'),`COMPOSE_PROJECT_NAME=${project}\nSYNAUTA_IMAGE=${image}\nSYNAUTA_UID=${process.getuid?.() ?? 1000}\nSYNAUTA_PORT=${number}\nPUBLIC_ORIGIN=http://127.0.0.1:${number}\n`,{mode:0o600});
    deployments.push({...await deployment(path),key,number});
  }
  const [source,target]=deployments;
  await source.compose('up','--no-build','--wait','--wait-timeout','120');
  const call=async(app,path,options={})=>{const response=await fetch(`http://127.0.0.1:${app.number}${path}`,{...options,headers:{authorization:`Bearer ${app.key}`,...options.headers},signal:AbortSignal.timeout(15000)});assert.equal(response.status,200);return response;};
  const room=await (await call(source,'/v1/rooms',{method:'POST',headers:{'content-type':'application/json'},body:'{"title":"Recovery acceptance"}'})).json();
  const bytes=Buffer.from('Synthetic immutable recovery file');
  const file=await (await call(source,`/v1/rooms/${room.id}/attachments`,{method:'POST',headers:{'x-synauta-filename':'test.txt','x-synauta-file-size':String(bytes.length)},body:bytes})).json();
  await call(source,`/v1/rooms/${room.id}/messages`,{method:'POST',headers:{'content-type':'application/json','idempotency-key':'recovery-message'},body:JSON.stringify({body:'Durable synthetic note',attachmentIds:[file.id]})});
  const backupRoot=resolve(root,'backups');await mkdir(backupRoot,{mode:0o700});
  // Match upgraded deployments: the one-shot migration container was removed.
  await source.compose('rm','--force','migrate');
  assert.equal(await source.compose('ps','--all','--quiet','migrate'),'');
  const schedule=resolve(root,'backup-job.json');await writeFile(schedule,JSON.stringify({version:1,deploymentDirectory:source.root,backupDirectory:backupRoot}),{mode:0o600});
  const {directory:destination}=await scheduledBackup(schedule);assert.equal((await backupStatus(schedule)).healthy,true);console.log('Scheduled consistent backup and source readiness passed.');
  assert.equal((await call(source,'/health/ready')).status,200);
  assert.equal(await source.compose('ps','--all','--quiet','migrate'),'');
  // The source is disposable. Remove it after verifying restart readiness to simulate
  // losing the original instance and keep the drill within one database's disk budget.
  await source.compose('down','--volumes','--remove-orphans');
  // Checksum failure must happen before creating any target containers/volume.
  const manifestPath=resolve(destination,'manifest.json');const original=await readFile(manifestPath,'utf8');const altered=JSON.parse(original);altered.files['database.dump']='0'.repeat(64);await writeFile(manifestPath,JSON.stringify(altered));
  await assert.rejects(restore(destination,target.root),/checksum mismatch/);assert.equal(await target.compose('ps','--all','--quiet'),'');await writeFile(manifestPath,original);
  await restore(destination,target.root);console.log('Restore completed into a new empty volume.');
  await target.compose('up','--no-build','--wait','--wait-timeout','120');
  const history=await (await call(target,`/v1/rooms/${room.id}/messages`)).json();assert.equal(history.messages.length,1);assert.equal(history.messages[0].body,'Durable synthetic note');assert.equal(history.messages[0].attachments[0].id,file.id);
  const restored=Buffer.from(await (await call(target,`/v1/attachments/${file.id}`)).arrayBuffer());assert.deepEqual(restored,bytes);assert.equal(createHash('sha256').update(restored).digest('hex'),file.sha256);
  await assert.rejects(restore(destination,target.root),/existing containers/);
  console.log('Restored message and attachment match.');
  await target.compose('restart','server');
  // Startup is asynchronous; Compose's readiness wait avoids arbitrary sleeps.
  await target.compose('up','--no-build','--wait','--wait-timeout','120','server');
  assert.equal((await (await call(target,`/v1/rooms/${room.id}/messages`)).json()).messages.length,1);
  console.log('Backup/restore, checksum rejection, overwrite refusal and restart persistence passed.');
} finally {
  for(const app of deployments)await app.compose('down','--volumes','--remove-orphans');
  await rm(root,{recursive:true,force:true});
}
