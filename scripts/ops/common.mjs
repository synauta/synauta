// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, realpathSync } from 'node:fs';
import { access, readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function isMainModule(url) {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(url)); }
  catch { return false; }
}

export async function digest(path) {
  const hash = createHash('sha256'); for await (const bytes of createReadStream(path)) hash.update(bytes); return hash.digest('hex');
}
export function command(binary, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const env = {...process.env, ...options.env}; for (const key of ['COMPOSE_FILE','COMPOSE_PROJECT_NAME','SYNAUTA_IMAGE','SYNAUTA_PORT','SYNAUTA_UID','PUBLIC_ORIGIN']) delete env[key];
    const child = spawn(binary, args, {cwd: options.cwd, env, stdio: [options.inputFd ?? 'ignore', options.outputFd ?? 'pipe', 'pipe']});
    let output = ''; let errorBytes = 0;
    const timer = setTimeout(() => { child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'),5000).unref(); },options.timeoutMs ?? 600000).unref();
    child.stdout?.on('data', bytes => { output += bytes; if (output.length > 1024 * 1024) child.kill(); });
    // Never echo child stderr: configuration/driver diagnostics can contain secrets.
    child.stderr?.on('data', bytes => { errorBytes += bytes.length; });
    child.on('error', () => { clearTimeout(timer); reject(new Error(`${binary} could not start`)); });
    child.on('close', code => { clearTimeout(timer); if (code===0) resolvePromise(output.trim()); else reject(new Error(`${binary} failed (${code}; ${errorBytes} diagnostic bytes suppressed)`)); });
  });
}
export async function deployment(path) {
  const root = resolve(path); await access(resolve(root, 'compose.yaml'));
  const config = {};
  for (const line of (await readFile(resolve(root, '.env'), 'utf8')).split('\n')) {
    const match = /^([A-Z_]+)=([^\r\n]*)$/.exec(line); if (match) config[match[1]] = match[2];
  }
  if (!/^[a-z][a-z0-9_-]{2,62}$/.test(config.COMPOSE_PROJECT_NAME ?? '')) throw new Error('Invalid dedicated project name');
  if (!/^(?:sha256:[a-f0-9]{64}|[a-z0-9./_-]+@sha256:[a-f0-9]{64})$/.test(config.SYNAUTA_IMAGE ?? '')) throw new Error('An immutable image digest is required');
  if (!/^\d{2,5}$/.test(config.SYNAUTA_PORT ?? '') || Number(config.SYNAUTA_PORT) > 65535) throw new Error('Invalid port');
  const origin = new URL(config.PUBLIC_ORIGIN);
  if (origin.origin !== config.PUBLIC_ORIGIN || (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && ['localhost','127.0.0.1'].includes(origin.hostname)))) throw new Error('Invalid origin');
  return {root, config, compose: (...args) => command('docker', ['compose', '--env-file', resolve(root,'.env'), '-p', config.COMPOSE_PROJECT_NAME, '-f', resolve(root,'compose.yaml'), ...args], {cwd: root})};
}
export async function privateDirectory(path) {
  const value = await stat(path); if (!value.isDirectory() || (value.mode & 0o077)) throw new Error('Backup directory must be private (mode 0700)');
}
