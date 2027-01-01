// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile, access } from 'node:fs/promises';

await mkdir('.local/secrets', {recursive: true, mode: 0o700});
await mkdir('.local/attachments', {recursive: true, mode: 0o700});
await mkdir('.local/updates', {recursive: true, mode: 0o700});
await mkdir('.local/auth', {recursive: true, mode: 0o700});
for (const name of ['database', 'owner-token']) {
  try {
    await writeFile(`.local/secrets/${name}`, `${randomBytes(32).toString('hex')}\n`, {flag: 'wx', mode: 0o600});
  } catch (error) { if (error.code !== 'EEXIST') throw error; }
}
try {
  await writeFile('.env', `SYNAUTA_UID=${process.getuid?.() ?? 1000}\nSYNAUTA_PORT=18790\n`, {flag: 'wx', mode: 0o600});
} catch (error) { if (error.code !== 'EEXIST') throw error; }
await access('.local/secrets/owner-token');
console.info('Local secret files ready. Existing credentials were preserved.');
