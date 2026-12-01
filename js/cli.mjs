#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { version } from './index.mjs';

const help = `Synauta — shared rooms for people, models and agents

Usage:
  synauta runner --config FILE [--server HTTPS_URL] [--check]
  synauta runner list | create | rotate | revoke [options]
  synauta rooms --help
  synauta init [directory] [--name project-id] [--goal "Shared goal"]
  synauta validate [synauta.json] [--json]
  synauta --version

Runner and room commands require Node.js 24.22.1 or later in the 24.x line.
Run 'synauta runner --check --config FILE' to validate local setup without
connecting to a server or starting a model. Existing init/validate commands remain available.`;
const args = process.argv.slice(2);
const command = args[0];
if (args.length === 0 || command === '--help' || command === '-h')
  console.log(help);
else if (command === '--version' && args.length === 1) console.log(version);
else if (command === 'init' || command === 'validate')
  await import('./legacy-cli.mjs');
else if (command === 'runner' || command === 'rooms') {
  const [major, minor, patch] = process.versions.node.split('.').map(Number);
  if (major !== 24 || minor < 22 || (minor === 22 && patch < 1)) {
    console.error(
      'synauta: runner and room commands require Node.js 24.22.1 or later in the 24.x line.',
    );
    process.exitCode = 2;
  } else {
    const installed = new URL('../runtime/cli/main.js', import.meta.url);
    const development = new URL(
      '../packages/cli/dist/main.js',
      import.meta.url,
    );
    const entry = existsSync(installed) ? installed : development;
    if (!existsSync(entry)) {
      console.error(
        'synauta: room runtime is unavailable. Build this checkout with pnpm build.',
      );
      process.exitCode = 2;
    } else {
      if (command === 'rooms') process.argv.splice(2, 1);
      await import(entry.href);
    }
  }
} else {
  console.error(help);
  process.exitCode = 2;
}
