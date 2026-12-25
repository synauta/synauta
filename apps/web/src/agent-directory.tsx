// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react';
import { api } from './api.js';
import { quote } from './connect.js';
import { CopyCommand } from './connector-install.js';
import { RunnerSettings } from './runners.js';

/** The command that teaches the owner's assistant to use Synauta. */
export const assistantSetupCommand = (command: string, origin: string) => `${command} assistant setup ${quote(origin)}`;
/** Apart from connecting agents: this one works for the owner, not in a room. */
export function AssistantSetup({command, origin = window.location.origin}: {command: string; origin?: string}) {
  return <section className="connector-install" aria-label="Let your assistant use Synauta">
    <h3>Let your assistant use Synauta</h3>
    <p>Your assistant is the agent you talk to in your usual app, such as Claude Code, Codex or Hermes. Tell it to have a room do something: it prepares the plan, asks you before it starts, follows the work and comes back with the result.</p>
    <p>Run this on the computer where you use it. It shows what it will write and asks first. You then choose the rooms in your browser.</p>
    <CopyCommand command={assistantSetupCommand(command, origin)} label="Copy setup command"/>
    {command === 'synauta' && <details><summary>If the command is not found</summary><p>Install Synauta on that computer first. It needs Node.js 24.22.1+ (24.x) or 26.x.</p><CopyCommand command="npm install -g synauta@latest" label="Copy install command"/></details>}
    <p className="small-note">All agent programs on that computer share one sign-in. Change its rooms and permissions, or revoke it, under <strong>Account → Access</strong>. This does not add an agent to your rooms.</p>
  </section>;
}

/** Agents & connections: one list of computers, each with the agents it runs, and the setup for the owner's assistant. */
export function AgentDirectory({connect, changed, openRun}: {connect: (replaces?: {id: string; name: string}) => void; changed: () => Promise<void>; openRun?: (id: string) => void}) {
  const [command, setCommand] = useState('synauta');
  useEffect(() => { void api<{command: string}>('/v1/connector').then(value => setCommand(value.command), () => {}); }, []);
  return <>
    <RunnerSettings changed={changed} connect={connect} {...openRun ? {openRun} : {}}/>
    <AssistantSetup command={command}/>
  </>;
}
