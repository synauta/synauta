// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { readFileSync } from 'node:fs';

function secretFile(path: string | undefined): string {
  if (!path) throw new Error('Missing secret file configuration');
  try {
    const value = readFileSync(path, 'utf8').trim();
    if (!/^[a-f0-9]{64}$/.test(value)) throw new Error('Invalid');
    return value;
  } catch { throw new Error('Secret file unavailable or invalid'); }
}
/** The MCP server is on unless the operator turns it off. Any other value than "true" turns it off, so "0" or "off" is never taken for on. */
export const mcpEnabled = (env: NodeJS.ProcessEnv) => (env.SYNAUTA_MCP_ENABLED?.trim() || 'true') === 'true';
export function databaseConfig(env: NodeJS.ProcessEnv) {
  if (env.DATABASE_URL) return {connectionString: env.DATABASE_URL, connectionTimeoutMillis: 5000, query_timeout: 5000};
  return {
    host: env.DB_HOST ?? 'localhost', port: 5432, database: env.DB_NAME ?? 'synauta', user: env.DB_USER ?? 'synauta',
    password: secretFile(env.DB_PASSWORD_FILE), connectionTimeoutMillis: 5000, query_timeout: 5000
  };
}
export function serverConfig(env: NodeJS.ProcessEnv) {
  const port = Number(env.PORT ?? 18790);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
  return {port, host: env.HOST ?? '127.0.0.1', ownerToken: secretFile(env.OWNER_TOKEN_FILE), publicOrigin: env.PUBLIC_ORIGIN ?? `http://127.0.0.1:${port}`, webRoot: env.WEB_ROOT ?? 'web'};
}
