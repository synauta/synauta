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
  return agent.available ? 'Connected' : 'Waiting for agent';
}
export function connectionAgents(connection: RunnerInfo, agents: Model[]) {
  return agents.filter(agent => agent.adapter === 'external-agent' && agent.executionTarget === 'runner:' + connection.id);
}

export function connectorNotice(agent:Model|undefined, connections:RunnerInfo[]) {
  const connection=agent?.enabled && agentConnection(agent,connections);
  return connection && connection.status==='active' && connection.versionStatus?.status==='unsupported' ? RUNNER_UPGRADE : null;
}
