// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
const localInstance = z.strictObject({id: z.uuid(), maximum: z.number().int().min(1).max(5).optional()});
export const RunnerConfig = z.strictObject({
  server: z.url(),
  maximum: z.number().int().min(1).max(32).optional(),
  credentialFile: z.string(),
  stateDirectory: z.string(),
  accessClientIdFile: z.string().optional(),
  accessClientSecretFile: z.string().optional(),
  instances: z.array(localInstance).min(1).max(32),
});
export type Config = z.infer<typeof RunnerConfig>;
export type LocalInstance = z.infer<typeof localInstance>;
export function readSecret(path: string) {
  const stat = statSync(path);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0)
    throw new Error('Secret file must be private');
  const value = readFileSync(path, 'utf8').trim();
  if (!value) throw new Error('Secret file is empty');
  return value;
}
export function loadConfig(path: string, server?: string): Config {
  try {
  const input = RunnerConfig.parse({...JSON.parse(readSecret(path)),...(server?{server}:{})});
  if (new Set(input.instances.map(i => i.id)).size !== input.instances.length) throw new Error('Duplicate instance');
  const origin = new URL(input.server);
  if (
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash ||
    origin.pathname !== '/'
  )
    throw new Error('Server must be an origin');
  if (
    origin.protocol !== 'https:' &&
    !(
      origin.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)
    )
  )
    throw new Error('Remote runners require HTTPS');
  const local = (p: string) => resolve(dirname(path), p);
  return {
    ...input,
    server: origin.origin,
    credentialFile: local(input.credentialFile),
    stateDirectory: local(input.stateDirectory),
    ...(input.accessClientIdFile
      ? { accessClientIdFile: local(input.accessClientIdFile) }
      : {}),
    ...(input.accessClientSecretFile
      ? { accessClientSecretFile: local(input.accessClientSecretFile) }
      : {}),
    instances: input.instances,
  };
  } catch { throw new Error('Invalid Synauta connection configuration'); }
}
