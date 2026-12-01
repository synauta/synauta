import { resolve } from 'node:path';
import { isDirectEntry } from './entry.js';
import { loadConfig, readSecret } from './config.js';
import { RunnerClient } from './client.js';
import { executor } from './executor.js';
function validatedConfig(path: string, server?: string) {
  try {
    const config = loadConfig(resolve(path), server);
    if (!/^[a-f0-9]{64}$/.test(readSecret(config.credentialFile)))
      throw new Error('Invalid runner credential');
    if (
      new Set(config.instances.map((instance) => instance.id)).size !==
      config.instances.length
    )
      throw new Error('Duplicate local instance');
    if (
      Boolean(config.accessClientIdFile) !==
      Boolean(config.accessClientSecretFile)
    )
      throw new Error('Access requires both credential files');
    if (config.accessClientIdFile) readSecret(config.accessClientIdFile);
    if (config.accessClientSecretFile)
      readSecret(config.accessClientSecretFile);
    for (const instance of config.instances) {
      if (instance.adapter === 'openai-compatible' && !instance.baseUrl)
        throw new Error('Model endpoint required');
      if (instance.adapter === 'claude-agent' && !instance.apiKeyFile)
        throw new Error('Claude API credential required');
      if (
        instance.adapter === 'codex' &&
        !instance.apiKeyFile &&
        !instance.authFile
      )
        throw new Error('Codex authentication required');
      if (instance.baseUrl) {
        const url = new URL(instance.baseUrl);
        if (
          !['https:', 'http:'].includes(url.protocol) ||
          url.username ||
          url.password ||
          url.search ||
          url.hash
        )
          throw new Error('Invalid provider endpoint');
      }

      if (instance.apiKeyFile) readSecret(instance.apiKeyFile);
      if (instance.authFile) JSON.parse(readSecret(instance.authFile));
      executor(config).capabilities(instance.id);
    }
    return config;
  } catch {
    throw new Error(
      'Runner setup is invalid. Check private configuration, credential files and operating-system support.',
    );
  }
}
export function checkRunner(path: string, server?: string) {
  const config = validatedConfig(path, server);
  return {
    valid: true,
    instances: config.instances.length,
    repositoryBindings: Object.keys(config.repositories).length,
  };
}
export async function startRunner(path: string, server?: string) {
  const config = validatedConfig(path, server);
  const client = new RunnerClient(config, executor(config));
  const stop = () => client.stop();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    await client.run();
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
if (isDirectEntry(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 2 || args[0] !== '--config')
      throw new Error('Usage: synauta runner --config <private-config.json>');
    await startRunner(args[1]!);
  } catch {
    console.error(
      'Runner stopped. Check the private configuration, credential and adapter availability.',
    );
    process.exitCode = 1;
  }
}
