import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { databaseConfig, serverConfig } from '../../src/config.js';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, {recursive: true, force: true}))); });
it('fails closed for absent, unreadable and malformed credentials without revealing their values', async () => {
  expect(() => serverConfig({})).toThrow('Missing secret file configuration');
  expect(() => databaseConfig({DB_PASSWORD_FILE: 'missing-example-file'})).toThrow('Secret file unavailable or invalid');
  const dir = await mkdtemp(join(tmpdir(), 'synauta-config-')); dirs.push(dir);
  const file = join(dir, 'token');
  await writeFile(file, 'synthetic-confidential-value');
  expect(() => serverConfig({OWNER_TOKEN_FILE: file})).toThrow('Secret file unavailable or invalid');
  await writeFile(file, 'b'.repeat(64));
  expect(serverConfig({OWNER_TOKEN_FILE: file}).host).toBe('127.0.0.1');
  expect(() => serverConfig({OWNER_TOKEN_FILE: file, PORT: '0'})).toThrow('Invalid port');
});
