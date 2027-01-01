// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, resolve, sep } from 'node:path';
import { backup } from './backup.mjs';
import { deployment, privateDirectory, isMainModule } from './common.mjs';

const STATUS = 'scheduled-status.json';
const within = (parent, child) => child === parent || child.startsWith(parent + sep);
export async function scheduleConfig(file) {
  const path = resolve(file);
  const metadata = await lstat(path);
  if (!metadata.isFile() || (metadata.mode & 0o077)) throw new Error('Private configuration required');
  const config = JSON.parse(await readFile(path, 'utf8'));
  if (config.version !== 1 || Object.keys(config).some(key => !['version','deploymentDirectory','backupDirectory'].includes(key)) ||
      typeof config.deploymentDirectory !== 'string' || typeof config.backupDirectory !== 'string' ||
      !isAbsolute(config.deploymentDirectory) || !isAbsolute(config.backupDirectory)) throw new Error('Invalid backup schedule configuration');
  if (!(await lstat(config.backupDirectory)).isDirectory()) throw new Error('Real backup directory required');
  await privateDirectory(config.backupDirectory);
  const deploymentDirectory = await realpath(config.deploymentDirectory); const backupDirectory = await realpath(config.backupDirectory);
  if (within(deploymentDirectory, backupDirectory) || within(backupDirectory, deploymentDirectory)) throw new Error('Backup storage must be separate from deployment storage');
  // Canonical paths enforce separation, but Compose must retain the operator's mount spelling
  // (for example /var versus /private/var on macOS) when matching the running container.
  const app = await deployment(config.deploymentDirectory);
  return {file: path, deploymentDirectory: app.root, backupDirectory, project: app.config.COMPOSE_PROJECT_NAME};
}
async function previousStatus(root) {
  const path = resolve(root, STATUS);
  try {
    if (!(await lstat(path)).isFile()) throw new Error('Regular status file required');
    const value = JSON.parse(await readFile(path, 'utf8'));
    return typeof value.lastSuccessAt === 'string' && Number.isFinite(Date.parse(value.lastSuccessAt)) ? {lastSuccessAt: value.lastSuccessAt, lastBackup: value.lastBackup} : {};
  } catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
}
async function writeStatus(root, value) {
  const temporary = resolve(root, `.scheduled-status-${randomUUID()}`);
  try { await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', {flag: 'wx', mode: 0o600}); await rename(temporary, resolve(root, STATUS)); }
  finally { await rm(temporary, {force: true}); }
}
export async function scheduledBackup(file, takeBackup = backup) {
  const config = await scheduleConfig(file);
  const lock = resolve(config.backupDirectory, '.scheduled-backup.lock');
  await mkdir(lock, {mode: 0o700}); // Never steal another job's lock, even after a crash.
  const startedAt = new Date().toISOString();
  const name = `nightly-${startedAt.replace(/[-:.]/g, '')}-${randomUUID()}`;
  let previous = {};
  try {
    previous = await previousStatus(config.backupDirectory);
    await writeStatus(config.backupDirectory, {version: 1, state: 'running', startedAt, ...previous});
    await takeBackup(config.deploymentDirectory, resolve(config.backupDirectory, name));
    const status = {version: 1, state: 'succeeded', startedAt, lastSuccessAt: new Date().toISOString(), lastBackup: name};
    await writeStatus(config.backupDirectory, status);
    return {directory: resolve(config.backupDirectory, name), status};
  } catch {
    await writeStatus(config.backupDirectory, {version: 1, state: 'failed', startedAt, finishedAt: new Date().toISOString(), ...previous});
    throw new Error('Scheduled backup failed; inspect service readiness and private backup state');
  } finally { await rm(lock, {recursive: true}); }
}
export async function backupStatus(file, now = Date.now()) {
  const config = await scheduleConfig(file);
  const path = resolve(config.backupDirectory, STATUS);
  if (!(await lstat(path)).isFile()) throw new Error('Regular status file required');
  const state = JSON.parse(await readFile(path, 'utf8'));
  const age = now - Date.parse(state.lastSuccessAt);
  return {healthy: state.version === 1 && state.state === 'succeeded' && Number.isFinite(age) && age >= 0 && age <= 36 * 3600000,
    state: ['running','succeeded','failed'].includes(state.state) ? state.state : 'unknown',
    lastSuccessAt: Number.isFinite(age) ? state.lastSuccessAt : null};
}
if (isMainModule(import.meta.url)) {
  const [action, file, ...extra] = process.argv.slice(2);
  try {
    if (!file || extra.length || !['run','check','status'].includes(action)) throw new Error('Invalid command');
    if (action === 'run') { await scheduledBackup(file); console.info('Scheduled backup completed; service restarted.'); }
    else if (action === 'check') { await scheduleConfig(file); console.info('Backup schedule configuration is valid. No service or data was changed.'); }
    else { const result = await backupStatus(file); console.info(JSON.stringify(result)); if (!result.healthy) process.exitCode = 1; }
  } catch { console.error('Scheduled backup unavailable. Check private configuration, storage, locks and service readiness. Usage: node scheduled-backup.mjs run|check|status CONFIG_FILE'); process.exitCode = 1; }
}
