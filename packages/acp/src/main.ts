// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { RunnerClient } from '@synauta/runner';
import { describeUnavailable, loadAcpConfig } from './config.js';
import { AcpExecutor } from './adapter.js';
import { terminalPermission } from './permissions.js';
import {mkdir, lstat, writeFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
export { AcpExecutor } from './adapter.js';
export { describeUnavailable, loadAcpConfig, type UnavailableAgent } from './config.js';
export { setupAcp, setApprovals } from './setup.js';

export async function runAcp(file: string, check = false) {
  const config = loadAcpConfig(file);
  if (config.unavailable?.length) console.error(describeUnavailable(config.unavailable));
  const root = config.connection.stateDirectory;
  let lock: string | undefined;
  if (!check) {
    await mkdir(root, {recursive: true, mode: 0o700});
    const stat = await lstat(root);
    if (!stat.isDirectory() || stat.mode & 0o077) throw new Error('ACP state directory must be private');
    const path = join(root, 'acp.lock');
    try {await mkdir(path, {mode: 0o700});} catch {throw new Error('ACP state is locked. Check for an active connection before removing a stale acp.lock directory.');}
    lock = path;
  }
  const executor = new AcpExecutor(config, terminalPermission);
  const client = new RunnerClient(config.connection, executor);
  let stopped = false;
  const stop = () => {stopped = true; client.stop(); void executor.close();};
  process.once('SIGINT', stop); process.once('SIGTERM', stop); process.once('SIGHUP', stop);
  try {
    if (lock) await writeFile(join(lock, 'process.json'), JSON.stringify({pid: process.pid, startedAt: new Date().toISOString()}), {flag: 'wx', mode: 0o600});
    await executor.start(!check);
    if (stopped) return;
    if (check) {console.info(JSON.stringify(executor.reports(), null, 2)); return;}
    console.info('ACP programs ready. Connecting to Synauta. Keep this terminal open for agent permission requests. Press Ctrl+C to disconnect.');
    await client.run();
  } finally {
    client.stop(); await executor.close();
    if (lock) await rm(lock, {recursive: true});
    process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); process.removeListener('SIGHUP', stop);
  }
}
