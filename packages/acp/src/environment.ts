// SPDX-License-Identifier: AGPL-3.0-only
import {resolve} from 'node:path';
import {z} from 'zod';
import type {AgentConfig} from './config.js';

// Validate the original map, without coercion or dropping unknown keys. Keep
// input (including malformed names) out of validation messages.
export const agentEnvironment = z.custom<Record<string, string>>(value => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const entries = Object.entries(value);
  if (entries.length > 32) return false;
  let bytes = 0;
  for (const [name, item] of entries) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name) || typeof item !== 'string' || /\p{Cc}/u.test(item)) return false;
    const size = Buffer.byteLength(item);
    bytes += name.length + size;
    if (size > 4096 || bytes > 16384) return false;
  }
  return true;
}, 'Invalid local agent environment');

export function launchEnvironment(agent: AgentConfig): NodeJS.ProcessEnv {
  const env = {...process.env, ...agentEnvironment.optional().parse(agent.env)};
  if (agent.harness) env[agent.harness.kind === 'codex' ? 'CODEX_PATH' : 'CLAUDE_CODE_EXECUTABLE'] = agent.harness.executable;
  return env;
}

// Browser discovery reads only the state settings, relative to the child's cwd.
export function stateEnvironment(agent: AgentConfig): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR']) {
    const dir = agent.env?.[name] ?? process.env[name];
    if (dir) env[name] = resolve(agent.cwd, dir);
  }
  return env;
}

export function privateValues(agent: AgentConfig) {
  return Object.values(agent.env ?? {}).filter(Boolean).sort((a, b) => b.length - a.length);
}

// Check serialized fields too (for example paths with a backslash in JSON).
export function containsPrivate(values: string[], data: unknown) {
  if (!values.length) return false;
  const json = JSON.stringify(data);
  // A short flag such as "1" must not match every request ID.
  return values.some(value => {
    const literal = JSON.stringify(value);
    return json.includes(value.length < 4 ? literal : literal.slice(1, -1));
  });
}

export function redactPrivate(values: string[], text: string) {
  for (const value of values) text = text.replaceAll(value, '[private]');
  return text;
}
