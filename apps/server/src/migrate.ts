// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import pg from 'pg';
import {loadLoginConfig} from './auth-config.js';
import { databaseConfig } from './config.js';
import { applyMigrations } from './database.js';

try {
  if (process.env.PUBLIC_ORIGIN) loadLoginConfig(process.env.AUTH_CONFIG_FILE,process.env.PUBLIC_ORIGIN);
  const pool = new pg.Pool({...databaseConfig(process.env), max: 1});
  try { await applyMigrations(pool); console.info('Database migrations applied'); }
  finally { await pool.end(); }
} catch {
  console.error('Migration failed; check database availability and configuration');
  process.exitCode = 1;
}
