#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { existsSync } from 'node:fs';
import { version } from './index.mjs';
import { supportsNodeVersion, supportedNodeDescription } from './node-support.mjs';

const help = `Synauta — shared rooms for people and their independent agents

Usage:
  synauta connect URL
  synauta login URL | logout
  synauta work start | list | show | note | accept | send-back | answer | stop [options]
  synauta acp setup --server URL --code CODE
  synauta acp check | connect --config FILE   (acp check --reply also tests a reply)
  synauta upgrade [--yes]
  synauta runner list | create | rotate | revoke | upgrade [options]
  synauta rooms --help
  synauta init [directory] [--name project-id] [--goal "Shared goal"]
  synauta validate [synauta.json] [--json]
  synauta --version
  synauta version

Runner and room commands require ${supportedNodeDescription}.
ACP connections use your selected agent commands and their existing configuration.
Synauta does not configure their models or credentials.
Existing init/validate commands remain available.`;
const args = process.argv.slice(2);
const command = args[0];
if (args.length === 0 || command === '--help' || command === '-h')
  console.log(help);
else if (command === '--version' && args.length === 1) console.log(version);
else if (command === 'init' || command === 'validate')
  await import('./legacy-cli.mjs');
else if (command === 'runner' || command === 'rooms' || command === 'acp' || command === 'connect' || command === 'login' || command === 'logout' || command === 'work' || command === 'version' || command === 'upgrade') {
  if (!supportsNodeVersion(process.versions.node)) {
    console.error(
      `synauta: runner and room commands require ${supportedNodeDescription}. Detected ${process.version}.`,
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
