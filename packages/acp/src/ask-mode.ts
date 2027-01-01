// SPDX-License-Identifier: AGPL-3.0-only
// Puts a work item's session in the mode in which its program asks before it acts, so that Synauta can check each step.
// It changes this session only, never the program's own settings, and only from a mode known to ask less.
import type {ClientConnection, SessionConfigOption} from '@agentclientprotocol/sdk';

const MODES: Record<string, {option: string; asks: string; looser: string[]}> = {
  claude: {option: 'mode', asks: 'default', looser: ['auto', 'acceptEdits', 'bypassPermissions']},
  hermes: {option: 'edit_approval_policy', asks: 'ask', looser: ['workspace_session', 'session']},
};
export type Options = SessionConfigOption[] | null | undefined;

/** Claude Code reads files inside its folder without asking, also in its asking mode. These session rules make it ask.
 * An "ask" rule wins over an "allow" rule of the user and never over a "deny" rule. Each command starts in the session's
 * folder again, and no worktree replaces that folder, so Synauta knows where a command runs. */
export const askRules = (source: string) => source === 'claude'
  ? {_meta: {claudeCode: {options: {settings: {env: {CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: '1'}, permissions: {ask: ['Bash', 'Read', 'Edit'], deny: ['EnterWorktree']}}}}}} : {};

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
