// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { checkReplies, reportReplies, terminalWaits } from './setup.js';
import { commandName, RunnerClient } from '@synauta/runner';
import { describeUnavailable, loadAcpConfig, type AcpConfig } from './config.js';
import { AcpExecutor } from './adapter.js';
import { terminalPermission } from './permissions.js';
import {mkdir, lstat, writeFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
export { AcpExecutor } from './adapter.js';
export { describeUnavailable, loadAcpConfig, type UnavailableAgent } from './config.js';
export { detectAgents, findExecutable, setupAcp, setApprovals, retireSetups } from './setup.js';

export async function runAcp(file: string, check = false, reply = false) {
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
    await executor.start(!check, check ? await terminalWaits(config) : undefined);
    if (stopped) return;
    if (check) {
      // Keep stdout machine readable and include the latest probe result.
      if (reply) { console.error('Checking work and read-only advice replies. This can use up to two replies per agent.'); if (await checkReplies(config, executor, AbortSignal.timeout(600000), {print: console.error, report: reportReplies(config)})) process.exitCode = 1; }
      console.info(JSON.stringify(executor.reports(), null, 2));
      return;
    }
    console.info(readyMessage(config.approvals, process.stdin.isTTY && process.stderr.isTTY));
    await client.run();
  } finally {
    client.stop(); await executor.close();
    if (lock) await rm(lock, {recursive: true});
    process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); process.removeListener('SIGHUP', stop);
  }
}

/** Say where approvals go: a background service has no terminal to keep open. */
export function readyMessage(approvals: AcpConfig['approvals'], terminal: boolean) {
  const ready = 'ACP programs ready. Connecting to Synauta.';
  if (approvals === 'synauta') return `${ready} Steps an agent asks to approve are answered in Synauta.${terminal ? ' Press Ctrl+C to disconnect.' : ''}`;
  if (terminal) return `${ready} Keep this terminal open for agent permission requests. Press Ctrl+C to disconnect.`;
  return `${ready} No terminal is attached, so steps an agent asks to approve are declined. To answer them in Synauta instead: ${commandName()} acp approvals synauta --config <this acp.json>.`;
}
