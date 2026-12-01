import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { RunnerClient } from './client.js';
import { executor } from './executor.js';
export async function startRunner(path: string) {
  const config = loadConfig(resolve(path));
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
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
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
