// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { attachmentPath, verifyRunningAttachments } from './restore-plan.mjs';
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { command, deployment, digest, privateDirectory } from './common.mjs';

export async function backup(deploymentPath, destination) {
  const app = await deployment(deploymentPath); const output = resolve(destination);
  if (output === app.root || app.root.startsWith(output + '/')) throw new Error('Backup destination must not contain the deployment');
  const lock = resolve(app.root, '.local/backup.lock'); await mkdir(lock, {mode: 0o700});
  const partial = `${output}.partial`; let stopped = false;
  try {
    // Exclusive directory creation prevents overwriting an earlier backup.
    await mkdir(partial, {mode:0o700}); await privateDirectory(partial);
    const running = await app.compose('ps','--status','running','--services');
    if (!running.split('\n').includes('server')) throw new Error('Back up a running server; offline backups require a separate recovery procedure');
    const attachments = attachmentPath(JSON.parse(await app.compose('config','--format','json')),app.root);
    const serverId = await app.compose('ps','--quiet','server');
    const container = JSON.parse(await command('docker',['inspect',serverId]))[0];
    verifyRunningAttachments(container,attachments);
    const actualImage = container.Image;
    const configuredImage = await command('docker',['image','inspect','--format','{{.Id}}',app.config.SYNAUTA_IMAGE]);
    if (actualImage !== configuredImage) throw new Error('Running image differs from deployment configuration');
    stopped = true; await app.compose('stop','--timeout','30','server');
    const dump = resolve(partial,'database.dump'); const fd = await open(dump,'wx',0o600);
    try { await command('docker',['compose','--env-file',resolve(app.root,'.env'),'-p',app.config.COMPOSE_PROJECT_NAME,'-f',resolve(app.root,'compose.yaml'),'exec','-T','database','pg_dump','-U','synauta','-d','synauta','-Fc'],{cwd:app.root,outputFd:fd.fd}); }
    finally { await fd.close(); }
    await command('tar',['-czf',resolve(partial,'attachments.tar.gz'),'-C',attachments,'.'],{env:{COPYFILE_DISABLE:'1'}});
    const manifest = {format:1, createdAt:new Date().toISOString(), image:app.config.SYNAUTA_IMAGE, files:{'database.dump':await digest(dump),'attachments.tar.gz':await digest(resolve(partial,'attachments.tar.gz'))}};
    await writeFile(resolve(partial,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});
    // Reserve the final name; rename over an existing empty directory only.
    await mkdir(output,{mode:0o700}); await rename(partial,output);
    return manifest;
  } finally {
    // Deployments may remove the one-shot migration container after an upgrade.
    // Resume only the already-verified server image, without requiring that job.
    try { if (stopped) await app.compose('up','-d','--no-deps','--wait','--wait-timeout','120','server'); }
    finally { await rm(lock,{recursive:true,force:true}); }
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 4) { console.error('Usage: node scripts/ops/backup.mjs DEPLOYMENT_DIRECTORY NEW_BACKUP_DIRECTORY'); process.exitCode=1; }
  else await backup(process.argv[2],process.argv[3]).then(()=>console.log('Consistent database/attachment backup complete; server restarted.')).catch(error=>{console.error(error.message);process.exitCode=1;});
}
