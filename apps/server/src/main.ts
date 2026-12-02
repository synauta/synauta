// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { serve } from '@hono/node-server';
import pg from 'pg';
import { AttachmentService } from './attachments.js';
import { LocalAttachmentStorage } from './attachment-storage.js';
import { loadLoginConfig } from './auth-config.js';
import { RunStreams } from './live.js';
import { createApp } from './app.js';
import { databaseConfig, serverConfig } from './config.js';
import { databaseReady } from './database.js';
import { ensureOwner, RoomStore } from './store.js';

let pool: pg.Pool | undefined;
try {
  const config = serverConfig(process.env);
  const loginConfig = loadLoginConfig(process.env.AUTH_CONFIG_FILE, config.publicOrigin);
  pool = new pg.Pool({...databaseConfig(process.env), max: 10});
  const database = pool;
  pool.on('error', () => console.error('Database connection unavailable'));
  const store = new RoomStore(pool, await ensureOwner(pool));
  const attachments = new AttachmentService(pool, store.ownerId, new LocalAttachmentStorage(process.env.ATTACHMENTS_DIR ?? '.local/attachments'));
  await attachments.recover();
  const streams = new RunStreams();
  const app = createApp({attachments, ownerToken: config.ownerToken, loginConfig, ready: () => databaseReady(database), store, publicOrigin: config.publicOrigin, webRoot: config.webRoot, streams});
  let recovering = false;
  const maintenance = setInterval(() => { if (recovering) return; recovering = true; void store.recoverExpired().catch(() => {}).finally(() => { recovering = false; }); }, 1000);
  const server = serve({fetch: app.fetch, port: config.port, hostname: config.host}, () => { console.info('Synauta listening');  });
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    const timeout = setTimeout(() => process.exit(1), 10000).unref();
    clearInterval(maintenance); void Promise.resolve().finally(() => { if ('closeAllConnections' in server) server.closeAllConnections(); server.close(() => { void database.end().finally(() => { clearTimeout(timeout); process.exit(0); }); }); });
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
