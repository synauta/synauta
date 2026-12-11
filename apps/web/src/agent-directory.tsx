// SPDX-License-Identifier: AGPL-3.0-only
import { RunnerSettings } from './runners.js';

/** Agents & connections: one list of computers, each with the agents it runs. */
export function AgentDirectory({connect, changed, openRun}: {connect: (replaces?: {id: string; name: string}) => void; changed: () => Promise<void>; openRun?: (id: string) => void}) {
  return <RunnerSettings changed={changed} connect={connect} {...openRun ? {openRun} : {}}/>;
}
