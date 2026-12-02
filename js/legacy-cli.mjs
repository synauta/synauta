#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve, join } from 'node:path';
import { parseArgs } from 'node:util';
import { createConfig, validateConfig, version } from './index.mjs';

const help = `Synauta — initialize and validate AI agent collaboration projects

Usage:
  synauta init [directory] [--name project-id] [--goal "Shared goal"]
  synauta validate [synauta.json] [--json]
  synauta --version

init never replaces an existing synauta.json file.
validate returns 0 for valid files, 1 for invalid configurations, 2 for input errors.
These configuration commands do not launch agents or execute configured commands.`;

let jsonOutput = false;
try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { help: { type: 'boolean', short: 'h' }, version: { type: 'boolean' }, name: { type: 'string' }, goal: { type: 'string' }, json: { type: 'boolean' } },
  });
  const [command, target] = positionals;
  jsonOutput = command === 'validate' && values.json === true;
  if (values.help) console.log(help);
  else if (values.version) console.log(version);
  else if (positionals.length > 2 || !['init', 'validate'].includes(command)) throw new Error(help);
  else if (command === 'init') {
    if (values.json) throw new Error('--json is only supported by validate');
    const directory = resolve(target ?? '.');
    const slug = basename(directory).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 64) || 'synauta-project';
    const config = createConfig(values.name ?? slug, values.goal ?? '');
    mkdirSync(directory, { recursive: true });
    const path = join(directory, 'synauta.json');
    writeFileSync(path, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', encoding: 'utf8' });
    console.log(`Created ${path}`);
  } else {
    if (values.name !== undefined || values.goal !== undefined) throw new Error('--name and --goal are only supported by init');
    const path = target ?? 'synauta.json';
    const config = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path)));
    const errors = validateConfig(config);
    if (jsonOutput) console.log(JSON.stringify({ valid: errors.length === 0, errors }));
    else if (errors.length) console.error(errors.map(error => `- ${error}`).join('\n'));
    else console.log(`Valid: ${path}`);
    process.exitCode = errors.length ? 1 : 0;
  }
} catch (error) {
  if (jsonOutput) console.log(JSON.stringify({ valid: false, errors: [error.message] }));
  else console.error(`synauta: ${error.message}`);
  process.exitCode = 2;
}
