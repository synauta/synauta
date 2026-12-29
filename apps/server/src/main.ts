// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { loadNotificationFactory } from './notification-adapters.js';
import { serve } from '@hono/node-server';
import pg from 'pg';
import { configuredStorage } from './attachment-storage.js';
import { loadLoginConfig } from './auth-config.js';
import { databaseConfig, serverConfig } from './config.js';
import { applyMigrations, databaseReady } from './database.js';
import { ensureOwner } from './store.js';
import { startNotificationWorker } from './notification-worker.js';
import { startTaskScheduler } from './task-scheduler.js';
import { createWorkspaces } from './workspaces.js';

let pool: pg.Pool | undefined;
try {
  const config = serverConfig(process.env);
  const loginConfig = loadLoginConfig(process.env.AUTH_CONFIG_FILE, config.publicOrigin);
  pool = new pg.Pool({...databaseConfig(process.env), max: 10});
  const database = pool;
  pool.on('error', () => console.error('Database connection unavailable'));
  await applyMigrations(database);
  await databaseReady(database);
  const contitextSetting = process.env.CONTITEXT_API_URL?.trim();
  // WORKSPACE_STORAGE_LIMIT_MB caps each workspace's stored files (default 2048).
  const storageLimit = Number(process.env.WORKSPACE_STORAGE_LIMIT_MB ?? 2048);
  if (!Number.isInteger(storageLimit) || storageLimit < 1 || storageLimit > 10_000_000) throw new Error('WORKSPACE_STORAGE_LIMIT_MB must be a whole number of megabytes');
  const workspaces = createWorkspaces({mcpEnabled: process.env.SYNAUTA_MCP_ENABLED !== 'false', storageLimitBytes: storageLimit * 1024 * 1024, pool, contitextApiUrl: contitextSetting === 'off' ? null : contitextSetting || undefined, notificationFactory:loadNotificationFactory(process.env.NOTIFICATION_CONFIG_FILE,config.publicOrigin), bootstrapOwner: await ensureOwner(pool), storage: await configuredStorage(process.env),
    ownerToken: config.ownerToken, loginConfig, ready: async () => { if (!maintenance.ready()) throw new Error('maintenance_unavailable'); await databaseReady(database); }, publicOrigin: config.publicOrigin, webRoot: config.webRoot});
  await workspaces.restoreSessions();
  await workspaces.recover();
  const maintenance = startTaskScheduler(() => workspaces.maintain());
  const projectWorker=startNotificationWorker(()=>workspaces.deliverProjectEntry(),'Contitext');
  const notificationWorker=startNotificationWorker(()=>workspaces.deliverNotifications());
  const app = workspaces.app;
  const server = serve({fetch: app.fetch, port: config.port, hostname: config.host}, () => { console.info('Synauta listening');  });
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    const timeout = setTimeout(() => process.exit(1), 10000).unref();
    void Promise.all([maintenance.stop(),notificationWorker.stop(),projectWorker.stop()]).finally(() => { if ('closeAllConnections' in server) server.closeAllConnections(); server.close(() => { void database.end().finally(() => { clearTimeout(timeout); process.exit(0); }); }); });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  server.on('error', () => { console.error('Server failed'); shutdown(); });
} catch {
  await pool?.end();
  // Never print exception objects: configuration and driver errors may contain secrets.
  console.error('Startup failed; check local configuration and secret files');
  process.exitCode = 1;
}
