import { serve } from '@hono/node-server';
import pg from 'pg';
import { AttachmentService } from './attachments.js';
import { LocalAttachmentStorage } from './attachment-storage.js';
import { loadLoginConfig } from './auth-config.js';
import { OwnerCredentials } from './owner-credentials.js';
import { createApp } from './app.js';
import { databaseConfig, serverConfig } from './config.js';
import { databaseReady } from './database.js';
import { ensureOwner, RoomStore } from './store.js';
import { loadProviders } from './providers.js';
import { ModelWorker, modelFactory } from './worker.js';
import { PushService } from './push.js';
import { loadPushConfig } from './push-config.js';

let pool: pg.Pool | undefined;
try {
  const config = serverConfig(process.env);
  pool = new pg.Pool({...databaseConfig(process.env), max: 10});
  const database = pool;
  pool.on('error', () => console.error('Database connection unavailable'));
  const providers = loadProviders(process.env.MODEL_PROVIDERS_FILE);
  const store = new RoomStore(pool, await ensureOwner(pool));
  const push = new PushService(pool, store.ownerId, loadPushConfig(process.env.PUSH_CONFIG_FILE));
  const attachments = new AttachmentService(pool, store.ownerId, new LocalAttachmentStorage(process.env.ATTACHMENTS_DIR ?? '.local/attachments'));
  await attachments.recover();
  const worker = new ModelWorker(store, modelFactory(providers, attachments));
  const app = createApp({push, attachments, ownerToken: config.ownerToken, loginConfig: loadLoginConfig(process.env.AUTH_CONFIG_FILE, config.publicOrigin), credentials: new OwnerCredentials(pool, store.ownerId), ready: () => databaseReady(database), store, providers, publicOrigin: config.publicOrigin, webRoot: config.webRoot, streams: worker.streams});
  const server = serve({fetch: app.fetch, port: config.port, hostname: config.host}, () => { console.info('Synauta listening'); worker.start(); push.start(); });
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    const timeout = setTimeout(() => process.exit(1), 10000).unref();
    void worker.stop().finally(() => push.stop()).finally(() => { if ('closeAllConnections' in server) server.closeAllConnections(); server.close(() => { void database.end().finally(() => { clearTimeout(timeout); process.exit(0); }); }); });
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
