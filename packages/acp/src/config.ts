// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { z } from 'zod';
import { loadConfig, readSecret, type Config } from '@synauta/runner';

export const agentConfigSchema = z.strictObject({
  instanceId: z.uuid(), command: z.string().min(1).max(4096),
  args: z.array(z.string().max(4096)).max(64).default([]),
  cwd: z.string().min(1).max(4096),
  verifiedParallelRuns:z.number().int().min(1).max(5).optional(),
  verifiedAgent:z.strictObject({name:z.string().min(1).max(200),version:z.string().min(1).max(200)}).optional(),
  repositoryBindings:z.array(z.strictObject({id:z.uuid(),name:z.string().trim().min(1).max(100),cwd:z.string().min(1).max(4096)})).max(32).optional(),
  harness: z.strictObject({kind: z.enum(['codex', 'claude']), executable: z.string().min(1).max(4096)}).optional(),
});
const schema = z.strictObject({connectionFile: z.string().min(1), agents: z.array(agentConfigSchema).min(1).max(32)});
export type AgentConfig = z.infer<typeof agentConfigSchema>;
export type AcpConfig = {connection: Config; agents: AgentConfig[]};
export function loadAcpConfig(file: string): AcpConfig {
  try {
    const config = schema.parse(JSON.parse(readSecret(file)));
    const connection = loadConfig(resolve(dirname(file), config.connectionFile));
    const ids = config.agents.map(item => item.instanceId);
    if (new Set(ids).size !== ids.length || ids.length !== connection.instances.length || connection.instances.some(i => !ids.includes(i.id))) throw new Error();
    for (const item of config.agents) {
      if ([item.command, item.cwd, ...item.args].some(value => value.includes('\0')) ||
          !isAbsolute(item.cwd) || !lstatSync(item.cwd).isDirectory() ||
          item.harness && (!isAbsolute(item.harness.executable) || item.harness.executable.includes('\0'))) throw new Error();
      // Only the local operator chooses executable, arguments and working directory.
      // Room messages and server responses cannot change these or inject environment.
    }
    const paths=new Map<string,string>();
    for(const agent of config.agents)for(const binding of agent.repositoryBindings??[]){
      if(!isAbsolute(binding.cwd)||!lstatSync(binding.cwd).isDirectory())throw new Error();
      const path=realpathSync(binding.cwd), prior=paths.get(path);
      if(prior&&prior!==binding.id)throw new Error();
      paths.set(path,binding.id);
    }
    return {connection, agents: config.agents};
  } catch { throw new Error('Invalid ACP connection configuration'); }
}
