import { serve } from '@hono/node-server';
import pg from 'pg';
import { createApp } from './app.js';
import { databaseConfig, serverConfig } from './config.js';
import { databaseReady } from './database.js';

try {
  const config = serverConfig(process.env);
  const pool = new pg.Pool({...databaseConfig(process.env), max: 10});
  pool.on('error', () => console.error('Database connection unavailable'));
  const app = createApp({ownerToken: config.ownerToken, ready: () => databaseReady(pool)});
  const server = serve({fetch: app.fetch, port: config.port, hostname: config.host}, () => console.info('Synauta Foundation listening'));
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    const timeout = setTimeout(() => process.exit(1), 10000).unref();
    server.close(() => { void pool.end().finally(() => { clearTimeout(timeout); process.exit(0); }); });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  server.on('error', () => { console.error('Server failed'); shutdown(); });
} catch {
  // Never print exception objects: configuration and driver errors may contain secrets.
  console.error('Startup failed; check local configuration and secret files');
  process.exitCode = 1;
}
