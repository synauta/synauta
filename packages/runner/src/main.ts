// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
// Transport only. The user's existing agent/harness supplies the executor.
export { RunnerClient, RunnerClient as ConnectorClient, ProtocolError } from './client.js';
export type { Executor, AdapterResult } from './client.js';
export { loadConfig, RunnerConfig, readSecret } from './config.js';
export type { Config } from './config.js';
