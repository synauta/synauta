// SPDX-License-Identifier: AGPL-3.0-only
import {RUNNER_UPGRADE} from '@synauta/contracts';
import type { Model, RunnerInfo } from '@synauta/contracts';

export function agentConnection(agent: Model, connections: RunnerInfo[]) {
  return connections.find(connection => agent.executionTarget === 'runner:' + connection.id);
}
export function historicalAgent(agent: Model, connections: RunnerInfo[]) {
  return !agent.enabled || agent.adapter !== 'external-agent' || agentConnection(agent, connections)?.status === 'revoked';
}
export function agentStatus(agent: Model, connections: RunnerInfo[]) {
  if (!agent.enabled || agent.adapter !== 'external-agent') return 'Retired integration';
  const connection = agentConnection(agent, connections);
  if (!connection) return 'Connection unavailable';
  if (connection.status === 'revoked') return 'Disconnected';
  if (!connection.online) return 'Offline';
  if (!agent.available) return 'Waiting for agent';
  return replyProblem(agent) ? 'Did not reply' : 'Connected';
}
const REPLY_FIX = {
  sign_in: 'It is not signed in. On its computer, start the program in a terminal and sign in.',
  model: 'Its model is not available to its account. On its computer, update the program or choose another model.',
  outdated: 'Its program is too old. Update it on its computer.',
  timeout: 'It did not answer in time. On its computer, start the program in a terminal and check that it works.',
  failed: 'It returned an error. The terminal that ran the check shows it. On its computer, check the program and its ACP adapter.',
} as const;
/** Why the agent could not reply when its computer last checked it, and what to do; null when nothing is known to be wrong. */
export function replyProblem(agent: Pick<Model, 'replyCheck'> | undefined) {
  const result = agent?.replyCheck?.result;
  return !result || result === 'replied' ? null : REPLY_FIX[result];
}
export function connectionAgents(connection: RunnerInfo, agents: Model[]) {
  return agents.filter(agent => agent.adapter === 'external-agent' && agent.executionTarget === 'runner:' + connection.id);
}

export function connectorNotice(agent:Model|undefined, connections:RunnerInfo[]) {
  const connection=agent?.enabled && agentConnection(agent,connections);
  return connection && connection.status==='active' && connection.versionStatus?.status==='unsupported' ? RUNNER_UPGRADE : null;
}
