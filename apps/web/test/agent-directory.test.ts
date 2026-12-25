// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { ModelView, RunnerView } from '@synauta/contracts';
import { connectorNotice, agentConnection, agentStatus, connectionAgents, historicalAgent } from '../src/agent-directory-state.js';

const id = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const connection = RunnerView.parse({id,name:'Studio',status:'active',online:true,lastHeartbeat:null,rotatedAt:new Date().toISOString()});
const agent = ModelView.parse({id:other,name:'Codex',kind:'agent',adapter:'external-agent',executionTarget:'runner:'+id,providerRef:'external',model:'external',enabled:true,available:true});
describe('agent and connection directory state', () => {
  it('joins agents by exact connection ID, not display name or transport label', () => {
    const second = {...connection,id:other};
    expect(agentConnection(agent,[second,connection])).toEqual(connection);
    expect(connectionAgents(connection,[agent,{...agent,id,executionTarget:'runner:'+other}])).toEqual([agent]);
    expect(connectionAgents(connection,[{...agent,adapter:'claude-agent'}])).toEqual([]);
  });
  it('keeps offline agents visible and separates transport heartbeat from readiness', () => {
    expect(historicalAgent(agent,[{...connection,online:false}])).toBe(false);
    expect(agentStatus(agent,[{...connection,online:false}])).toBe('Offline');
    expect(agentStatus({...agent,available:false},[connection])).toBe('Waiting for agent');
    expect(agentStatus(agent,[connection])).toBe('Connected');
    const failed = {...agent,replyCheck:{result:'failed' as const,checkedAt:new Date().toISOString()}};
    expect(agentStatus(failed,[connection])).toBe('Did not reply');
    expect(agentStatus(failed,[{...connection,online:false}])).toBe('Offline');
  });
  it('never labels revoked or missing connections as connected using a stale agent flag', () => {
    const revoked = {...connection,status:'revoked' as const};
    expect(agentStatus(agent,[revoked])).toBe('Disconnected');
    expect(historicalAgent(agent,[revoked])).toBe(true);
    expect(agentStatus(agent,[])).toBe('Connection unavailable');
    expect(historicalAgent({...agent,enabled:false},[connection])).toBe(true);
    expect(historicalAgent({...agent,adapter:'claude-agent'},[connection])).toBe(true);
  });
});

it('shows safe upgrade steps only for the affected room agent until reconnect',()=>{
  const refused={...connection,online:false,versionStatus:{status:'unsupported' as const,message:'secret /workspace/private'}};
  const notice=connectorNotice(agent,[refused]);
  expect(notice).toContain('npm install -g synauta@0.4');
  expect(notice).toContain('restart the connector to reconnect');
  expect(notice).not.toContain('secret');
  expect(connectorNotice(agent,[{...refused,id:other}])).toBeNull();
  expect(connectorNotice(agent,[connection])).toBeNull();
});
