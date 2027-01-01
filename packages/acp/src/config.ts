// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { agentEnvironment } from './environment.js';
import { z } from 'zod';
import { PairingAgent } from '@synauta/contracts';
import { loadConfig, readSecret, type Config } from '@synauta/runner';

export const agentConfigSchema = z.strictObject({
  instanceId: z.uuid(), command: z.string().min(1).max(4096),
  env: agentEnvironment.optional(),
  // Local wizard choices. Keep the original public label across reconnects.
  setup: PairingAgent.omit({localId:true}).extend({
    memory: z.enum(['shared','own','profile']),
    stateVariable: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/).optional(),
  }).optional(),
  args: z.array(z.string().max(4096)).max(64).default([]),
  cwd: z.string().min(1).max(4096),
  // Parsed for compatibility only. Only the isolated broker can authorize access.
  liveBrowser: z.boolean().optional(),
  verifiedParallelRuns:z.number().int().min(1).max(5).optional(),
  verifiedAgent:z.strictObject({name:z.string().min(1).max(200),version:z.string().min(1).max(200)}).optional(),
  /** Folders, besides the working folder, the agent may share files from with attach_file (P4). Chosen by the local operator. */
  attachDirectories:z.array(z.string().min(1).max(4096)).max(16).optional(),
  repositoryBindings:z.array(z.strictObject({id:z.uuid(),name:z.string().trim().min(1).max(100),cwd:z.string().min(1).max(4096)})).max(32).optional(),
  harness: z.strictObject({kind: z.enum(['codex', 'claude']), executable: z.string().min(1).max(4096)}).optional(),
});
// Where agents' approval requests go. "synauta": the owner answers in Synauta (web or phone).
// "terminal": only in a terminal running this connection; in the background they are declined.
// Only the person who runs setup on this computer chooses; the server cannot change it.
export const ApprovalMode = z.enum(['synauta', 'terminal']);
export const acpFileSchema = z.strictObject({connectionFile: z.string().min(1), approvals: ApprovalMode.optional(), agents: z.array(agentConfigSchema).min(1).max(32)});
export type AgentConfig = z.infer<typeof agentConfigSchema>;
/** A configured agent left offline because a local folder it needs is missing. */
export type UnavailableAgent = {instanceId: string; path: string; reason: 'working_directory_missing' | 'repository_checkout_missing'};
export type AcpConfig = {connection: Config; agents: AgentConfig[]; unavailable?: UnavailableAgent[]; approvals?: 'synauta' | 'terminal'};
const isDirectory = (path: string) => {try {return lstatSync(path).isDirectory();} catch {return false;}};
export function loadAcpConfig(file: string): AcpConfig {
  let result: AcpConfig;
  try {
    const config = acpFileSchema.parse(JSON.parse(readSecret(file)));
    const connection = loadConfig(resolve(dirname(file), config.connectionFile));
    const ids = config.agents.map(item => item.instanceId);
    if (new Set(ids).size !== ids.length || ids.length !== connection.instances.length || connection.instances.some(i => !ids.includes(i.id))) throw new Error();
    for (const item of config.agents) {
      if ([item.command, item.cwd, ...item.args].some(value => value.includes('\0')) || !isAbsolute(item.cwd) ||
          (item.repositoryBindings ?? []).some(binding => !isAbsolute(binding.cwd) || binding.cwd.includes('\0')) ||
          (item.attachDirectories ?? []).some(dir => !isAbsolute(dir) || dir.includes('\0')) ||
          item.harness && (!isAbsolute(item.harness.executable) || item.harness.executable.includes('\0'))) throw new Error();
      // Only the local operator chooses executable, arguments and working directory.
      // Room messages and server responses cannot change these or inject environment.
    }
    // A moved or deleted folder takes only its own agent offline. The agent is
    // neither started nor advertised, so it cannot receive work or run elsewhere.
    const unavailable: UnavailableAgent[] = [];
    const agents = config.agents.filter(agent => {
      if (!isDirectory(agent.cwd)) {unavailable.push({instanceId: agent.instanceId, path: agent.cwd, reason: 'working_directory_missing'}); return false;}
      const missing = (agent.repositoryBindings ?? []).find(binding => !isDirectory(binding.cwd));
      if (missing) {unavailable.push({instanceId: agent.instanceId, path: missing.cwd, reason: 'repository_checkout_missing'}); return false;}
      return true;
    });
    const paths=new Map<string,string>();
    for(const agent of agents)for(const binding of agent.repositoryBindings??[]){
      const path=realpathSync(binding.cwd), prior=paths.get(path);
      if(prior&&prior!==binding.id)throw new Error();
      paths.set(path,binding.id);
    }
    const available = new Set(agents.map(agent => agent.instanceId));
    result = {connection: {...connection, instances: connection.instances.filter(i => available.has(i.id))}, agents, ...unavailable.length ? {unavailable} : {}, ...config.approvals ? {approvals: config.approvals} : {}};
  } catch { throw new Error('Invalid ACP connection configuration'); }
  if (!result.agents.length) throw new Error(`No configured agent can start. ${describeUnavailable(result.unavailable ?? [])}`);
  return result;
}
export function describeUnavailable(items: UnavailableAgent[]) {
  return items.map(item => `Agent ${item.instanceId} is offline: ${item.reason === 'working_directory_missing' ? 'its working directory' : 'its repository checkout'} ${item.path} no longer exists. Move it back, or update the path in this connection's acp.json and restart.`).join(' ');
}
