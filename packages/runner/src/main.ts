// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
// Transport only. The user's existing agent/harness supplies the executor.
export { RunnerClient, RunnerClient as ConnectorClient, ProtocolError, connectionProblem, failureText } from './client.js';
export type { Executor, SubmitResult, AdapterResult, StepQuestion, StepAnswer, TurnChannel } from './client.js';
export { ReportedFailure, agentExited, classifyFailure } from './failures.js';
export { loadConfig, RunnerConfig, readSecret } from './config.js';
export type { Config } from './config.js';
export {currentInstallMethod, currentInstallPrefix, installMethod} from './installation.js';
export {userPaths, commandName} from './home.js';
export {computerName} from './computer-name.js';
export type {UserPaths} from './home.js';
export {activeUpgrade,requestUpgrade,clearUpgrade} from './upgrade-state.js';
export type {UpgradeRequest} from './upgrade-state.js';
