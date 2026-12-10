// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { readFileSync } from 'node:fs';
import { governanceWebhook } from './governance-webhook.js';
import { loadNotificationFactory } from './notification-adapters.js';
import { loadDecisionWriterFactory } from './decision-writer.js';
import { loadGovernanceSourceFactory } from './governance-source.js';
import { startGovernanceWorker } from './governance-worker.js';
import { serve } from '@hono/node-server';
import pg from 'pg';
import { LocalAttachmentStorage } from './attachment-storage.js';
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
  const governanceSourceFactory = loadGovernanceSourceFactory(process.env.GOVERNANCE_APP_CONFIG_FILE);
  const loginConfig = loadLoginConfig(process.env.AUTH_CONFIG_FILE, config.publicOrigin);
  pool = new pg.Pool({...databaseConfig(process.env), max: 10});
  const database = pool;
  pool.on('error', () => console.error('Database connection unavailable'));
  await applyMigrations(database);
  await databaseReady(database);
  const contitextSetting = process.env.CONTITEXT_API_URL?.trim();
  const workspaces = createWorkspaces({pool, contitextApiUrl: contitextSetting === 'off' ? null : contitextSetting || undefined, notificationFactory:loadNotificationFactory(process.env.NOTIFICATION_CONFIG_FILE,config.publicOrigin), decisionWriterFactory:loadDecisionWriterFactory(process.env.GOVERNANCE_WRITER_CONFIG_FILE),governanceSourceFactory,...(process.env.GOVERNANCE_WEBHOOK_SECRET_FILE ? {governanceWebhook:governanceWebhook(pool,readFileSync(process.env.GOVERNANCE_WEBHOOK_SECRET_FILE,'utf8').trim())} : {}), bootstrapOwner: await ensureOwner(pool), storage: new LocalAttachmentStorage(process.env.ATTACHMENTS_DIR ?? '.local/attachments'),
    ownerToken: config.ownerToken, loginConfig, ready: async () => { if (!maintenance.ready()) throw new Error('maintenance_unavailable'); await databaseReady(database); }, publicOrigin: config.publicOrigin, webRoot: config.webRoot});
  await workspaces.restoreSessions();
  await workspaces.recover();
  const maintenance = startTaskScheduler(() => workspaces.maintain());
  const notificationWorker=startNotificationWorker(()=>workspaces.deliverNotifications());
  const governanceWorker = startGovernanceWorker(pool, governanceSourceFactory);
  const app = workspaces.app;
  const server = serve({fetch: app.fetch, port: config.port, hostname: config.host}, () => { console.info('Synauta listening');  });
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    const timeout = setTimeout(() => process.exit(1), 10000).unref();
    void Promise.all([maintenance.stop(),governanceWorker.stop(),notificationWorker.stop()]).finally(() => { if ('closeAllConnections' in server) server.closeAllConnections(); server.close(() => { void database.end().finally(() => { clearTimeout(timeout); process.exit(0); }); }); });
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
