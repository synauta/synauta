#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { existsSync } from 'node:fs';
import { supportsNodeVersion, supportedNodeDescription } from './node-support.mjs';

const help = `Synauta — shared rooms for people and their independent agents

Usage:
  synauta acp setup --server URL --code CODE
  synauta acp check | connect --config FILE
  synauta runner list | create | rotate | revoke | upgrade [options]
  synauta rooms --help
  synauta init [directory] [--name project-id] [--goal "Shared goal"]
  synauta validate [synauta.json] [--json]
  synauta --version

Runner and room commands require ${supportedNodeDescription}.
ACP connections use your selected agent commands and their existing configuration.
Synauta does not configure their models or credentials.
Existing init/validate commands remain available.`;
const args = process.argv.slice(2);
const command = args[0];
if (args.length === 0 || command === '--help' || command === '-h')
  console.log(help);
else if (command === '--version' && args.length === 1) {
  if (!existsSync(new URL('./build-info.mjs', import.meta.url))) {
    console.error('synauta: build metadata is unavailable. Build this checkout with pnpm build.');
    process.exitCode = 2;
  } else {
    const { BUILD_INFO } = await import('./build-info.mjs');
    console.log(`${BUILD_INFO.version} (commit ${BUILD_INFO.commit}${BUILD_INFO.dirty?' + local changes':''}; built ${BUILD_INFO.buildTime}; runner protocol v1–v1)`);
  }
}
else if (command === 'init' || command === 'validate')
  await import('./legacy-cli.mjs');
else if (command === 'runner' || command === 'rooms' || command === 'acp') {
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
