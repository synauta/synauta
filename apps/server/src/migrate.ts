import pg from 'pg';
import { databaseConfig } from './config.js';
import { applyMigrations } from './database.js';

try {
  const pool = new pg.Pool({...databaseConfig(process.env), max: 1});
  try { await applyMigrations(pool); console.info('Database migrations applied'); }
  finally { await pool.end(); }
} catch {
  console.error('Migration failed; check database availability and configuration');
  process.exitCode = 1;
}
