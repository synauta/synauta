import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
const localInstance = z.strictObject({
  id: z.uuid(),
  adapter: z.enum(['openai-compatible', 'claude-agent', 'codex']),
  model: z.string().min(1),
  baseUrl: z.url().optional(),
  apiKeyFile: z.string().optional(),
  authFile: z.string().optional(),
});
export const RunnerConfig = z.strictObject({
  server: z.url(),
  credentialFile: z.string(),
  stateDirectory: z.string(),
  accessClientIdFile: z.string().optional(),
  accessClientSecretFile: z.string().optional(),
  instances: z.array(localInstance).min(1).max(32),
  repositories: z.record(z.uuid(), z.string()).default({}),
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
  const input = RunnerConfig.parse({...JSON.parse(readSecret(path)),...(server?{server}:{})});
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
    instances: input.instances.map((i) => ({
      ...i,
      ...(i.apiKeyFile ? { apiKeyFile: local(i.apiKeyFile) } : {}),
      ...(i.authFile ? { authFile: local(i.authFile) } : {}),
    })),
    repositories: Object.fromEntries(
      Object.entries(input.repositories).map(([id, p]) => [id, local(p)]),
    ),
  };
}
