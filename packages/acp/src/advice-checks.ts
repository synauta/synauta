// SPDX-License-Identifier: AGPL-3.0-only
import {createHash, randomUUID} from 'node:crypto';
import {lstat, mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {AgentConfig} from './config.js';

// Store no paths, arguments, replies or profile contents. Changing the launch
// configuration or the program version invalidates a positive probe.
function identity(agent: AgentConfig, version: string | undefined) {
  return createHash('sha256').update(JSON.stringify(['stream-v2', agent.command, agent.args, agent.cwd, agent.harness, agent.env, version])).digest('hex');
}
const recordPath = (root: string, agent: AgentConfig) => join(root, 'advice-' + agent.instanceId + '.json');

export async function recordAdvice(root: string, agent: AgentConfig, version: string | undefined, supported: boolean) {
  await mkdir(root, {recursive:true, mode:0o700});
  const dir = await lstat(root);
  if (!dir.isDirectory() || dir.mode & 0o077) throw new Error('ACP state directory must be private');
  const path = recordPath(root, agent), temp = path + '.' + randomUUID();
  await writeFile(temp, JSON.stringify({identity: identity(agent, version), supported}), {flag:'wx', mode:0o600});
  await rename(temp, path);
}

export async function parallelAdvice(root: string, agent: AgentConfig, version: string | undefined) {
  try {
    const path = recordPath(root, agent);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.mode & 0o077) return false;
    const saved = JSON.parse(await readFile(path, 'utf8')) as {identity?:unknown; supported?:unknown};
    return saved.supported === true && saved.identity === identity(agent, version);
  } catch { return false; }
}
