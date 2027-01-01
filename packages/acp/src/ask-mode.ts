// SPDX-License-Identifier: AGPL-3.0-only
// Puts a work item's session in the mode in which its program asks before it acts, so that Synauta can check each step.
// It changes this session only, never the program's own settings, and only from a mode known to ask less.
import type {ClientConnection, SessionConfigOption} from '@agentclientprotocol/sdk';

const MODES: Record<string, {option: string; asks: string; looser: string[]}> = {
  claude: {option: 'mode', asks: 'default', looser: ['auto', 'acceptEdits', 'bypassPermissions']},
  codex: {option: 'mode', asks: 'read-only', looser: ['workspace-write', 'agent', 'agent-full-access']},
  hermes: {option: 'edit_approval_policy', asks: 'ask', looser: ['workspace_session', 'session']},
};
export type Options = SessionConfigOption[] | null | undefined;

/** Claude Code reads files inside its folder without asking, also in its asking mode. These session rules make it ask.
 * An "ask" rule wins over an "allow" rule of the user and never over a "deny" rule. */
export const askRules = (source: string) => source === 'claude'
  ? {_meta: {claudeCode: {options: {settings: {permissions: {ask: ['Bash', 'Read', 'Edit']}}}}}} : {};

/** Whether the program itself reports the asking mode, after choosing it where the session had a looser one. Null: Synauta knows no such mode for it. */
export async function askFirst(connection: ClientConnection, source: string, sessionId: string, options: Options, signal: AbortSignal): Promise<boolean | null> {
  const mode = MODES[source];
  if (!mode) return null;
  const reported = (from: Options) => from?.find(option => option.id === mode.option)?.currentValue;
  let current = reported(options);
  if (typeof current === 'string' && mode.looser.includes(current)) current = reported((await connection.agent.request('session/set_config_option',
    {sessionId, configId: mode.option, value: mode.asks}, {cancellationSignal: signal, stopWaitingOnCancel: true}).catch(() => null))?.configOptions);
  return current === mode.asks;
}
