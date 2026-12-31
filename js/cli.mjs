#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { existsSync } from 'node:fs';
import { version } from './index.mjs';
import { supportsNodeVersion, supportedNodeDescription } from './node-support.mjs';

const help = `Synauta — shared rooms for people and their independent agents

Usage:
  synauta connect URL   (connect or reconnect this computer)
  synauta login URL | logout
  synauta room list | create | show | set | options   (your rooms, and what a new one can have)
  synauta participant list --room ID | add --room ROOM --agent NAME
  synauta template list
  synauta contitext project list | save   (projects for a room, and saving a message to its project)
  synauta inbox   (what needs you, with the command for each way out)
  synauta file   (list the files of a room, or save one)
  synauta work plan | show | start | list | note | accept | send-back | answer | stop [options]
  synauta plan start | pause | resume | stop | accept | answer | item | add | edit | remove | rerun [options]
  synauta watch --plan ID | --item ID | --room ROOM [--minutes N]
  synauta assistant setup [URL] | guide | remove   (let your own assistant use Synauta)
  synauta acp check | connect --config FILE   (acp check --reply also tests a reply)
  synauta upgrade [--yes]
  synauta runner list | create | rotate | revoke | upgrade [options]
  synauta rooms --help   (every room, plan and work command with its options and exit codes)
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
else if (command === 'runner' || command === 'rooms' || command === 'acp' || command === 'connect' || command === 'login' || command === 'logout' || command === 'work' || command === 'plan' || command === 'inbox' || command === 'file' || command === 'watch' || command === 'assistant' || command === 'room' || command === 'participant' || command === 'template' || command === 'contitext' || command === 'version' || command === 'upgrade') {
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
