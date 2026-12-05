// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react';
import type { Model, RunnerInfo } from '@synauta/contracts';
import { api, errorText } from './api.js';
import { ConnectorInstall } from './connector-install.js';
import { RunnerSettings } from './runners.js';
import { agentConnection, agentStatus, historicalAgent } from './agent-directory-state.js';

export function AgentDirectory({connect, changed,openRun}: {connect: () => void; changed: () => Promise<void>;openRun?:(id:string)=>void}) {
  const [view, setView] = useState<'agents'|'connections'>('agents');
  const [models, setModels] = useState<Model[]>([]);
  const [connections, setConnections] = useState<RunnerInfo[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    let inFlight = false;
    async function refresh() {
      if (inFlight) return;
      inFlight = true;
      try {
        const [agents, runners] = await Promise.all([api<Model[]>('/v1/models'), api<RunnerInfo[]>('/v1/runners')]);
        if (active) {setModels(agents);setConnections(runners);setLoaded(true);setError('');}
      } catch (e) {if (active) setError(errorText(e));}
      finally {inFlight = false;}
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => {active = false;clearInterval(timer);};
  }, []);
  const current = models.filter(agent => !historicalAgent(agent, connections));
  const historical = models.filter(agent => historicalAgent(agent, connections));
  const row = (agent: Model) => <li className="agent-row" key={agent.id}>
    <div><strong>{agent.name}</strong><span>{agentConnection(agent,connections)?.name ?? 'No active connection'}</span></div>
    <span className={`agent-state ${agentStatus(agent,connections)==='Connected'?'ready':''}`}>{agentStatus(agent,connections)}</span>
  </li>;
  return <>
    <nav className="directory-nav" aria-label="Agent management">
      <button aria-pressed={view==='agents'} onClick={()=>setView('agents')}>Agents</button>
      <button aria-pressed={view==='connections'} onClick={()=>setView('connections')}>Connections</button>
    </nav>
    {view === 'agents' ? <div className="settings-form agent-directory">
      <p>Agents are the participants you can add to a room. A connection links one computer or integration to Synauta and can carry several agents.</p>
      <button className="primary" onClick={connect}>Connect existing agents</button>
      <ConnectorInstall compact/>
      {!loaded && !error && <p role="status">Loading agents…</p>}
      {loaded && <><h3>Available to add to rooms <span className="directory-count">{current.length}</span></h3>
        <p className="small-note">Choose a registered agent with <strong>Add agent</strong> inside a room. Offline agents need their connection running before they can reply.</p>
        {current.length ? <ul className="agent-directory-list">{current.map(row)}</ul> : <p>No active agents registered yet. Connect your existing agents to make them available here.</p>}
        {!!historical.length && <details className="historical-connections"><summary>Inactive and retired agents ({historical.length})</summary><p>Kept for past conversations. These agents cannot reply through an inactive connection.</p><ul className="agent-directory-list">{historical.map(row)}</ul></details>}
      </>}
      {error && <p className="error" role="alert">{error}</p>}
    </div> : <RunnerSettings changed={changed} connect={connect} {...openRun?{openRun}:{}}/>}
  </>;
}
