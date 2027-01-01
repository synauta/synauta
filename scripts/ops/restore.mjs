// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { randomUUID } from 'node:crypto';
import { attachmentPath, restoreVolume } from './restore-plan.mjs';
import { mkdir, open, readFile, readdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { command, deployment, digest, privateDirectory } from './common.mjs';

export async function restore(backupPath, deploymentPath) {
  const backup = resolve(backupPath); await privateDirectory(backup);
  const app = await deployment(deploymentPath);
  const manifest = JSON.parse(await readFile(resolve(backup,'manifest.json'),'utf8'));
  if (manifest.format !== 1 || manifest.image !== app.config.SYNAUTA_IMAGE) throw new Error('Restore must use the exact backed-up image');
  for (const name of ['database.dump','attachments.tar.gz']) {
    if (!/^[a-f0-9]{64}$/.test(manifest.files?.[name] ?? '') || await digest(resolve(backup,name)) !== manifest.files[name]) throw new Error('Backup checksum mismatch');
  }
  const extractor = resolve(dirname(fileURLToPath(import.meta.url)),'restore-files.py');
  await command('python3',[extractor,resolve(backup,'attachments.tar.gz')]);
  if (await app.compose('ps','--all','--quiet')) throw new Error('Restore requires a new dedicated deployment without existing containers');
  const resolved = JSON.parse(await app.compose('config','--format','json'));
  const attachmentRoot = attachmentPath(resolved,app.root);
  const volume = restoreVolume(resolved,app.config.COMPOSE_PROJECT_NAME);
  const volumes = (await command('docker',['volume','ls','--format','{{.Name}}'])).split('\n');
  if (volumes.includes(volume)) throw new Error('Restore refuses an existing database volume');
  await privateDirectory(attachmentRoot);
  if ((await readdir(attachmentRoot)).length) throw new Error('Restore refuses existing attachments');
  await mkdir(resolve(app.root,'.local/restore.lock'),{mode:0o700});
  const restoreId = randomUUID();
  await command('docker',['volume','create','--label',`synauta.restore.id=${restoreId}`,'--label',`com.docker.compose.project=${app.config.COMPOSE_PROJECT_NAME}`,'--label','com.docker.compose.volume=postgres-data',volume]);
  const created = JSON.parse(await command('docker',['volume','inspect',volume]))[0];
  if (created.Labels?.['synauta.restore.id'] !== restoreId) throw new Error('Restore volume was created by another operation');
  // No automatic destructive cleanup on failure; retain partial state for diagnosis.
  await app.compose('up','--no-build','--wait','--wait-timeout','120','database');
  const count = await app.compose('exec','-T','database','psql','-U','synauta','-d','synauta','-Atc',"SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'");
  if (count !== '0') throw new Error('Restore refuses a non-empty database');
  const fd = await open(resolve(backup,'database.dump'),'r');
  try { await command('docker',['compose','--env-file',resolve(app.root,'.env'),'-p',app.config.COMPOSE_PROJECT_NAME,'-f',resolve(app.root,'compose.yaml'),'exec','-T','database','pg_restore','-U','synauta','-d','synauta','--exit-on-error','--single-transaction','--no-owner','--no-acl'],{cwd:app.root,inputFd:fd.fd}); }
  finally { await fd.close(); }
  await command('python3',[extractor,resolve(backup,'attachments.tar.gz'),attachmentRoot]);
  return manifest;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 4) { console.error('Usage: node scripts/ops/restore.mjs BACKUP_DIRECTORY NEW_DEPLOYMENT_DIRECTORY'); process.exitCode=1; }
  else await restore(process.argv[2],process.argv[3]).then(()=>console.log('Restore complete. Database is running; server remains stopped. Review credentials and queued work before starting it.')).catch(error=>{console.error(error.message);process.exitCode=1;});
}
