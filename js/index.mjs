// SPDX-License-Identifier: Apache-2.0
/** Shared project configuration, with no network or process side effects. */
export const version = '0.2.0-alpha.1';
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const identifier = v => typeof v === 'string' && v.length >= 1 && v.length <= 64 && /^[a-z0-9]/.test(v) && !/[^a-z0-9_-]/.test(v);

export function createConfig(name, goal = '') {
  const config = { schemaVersion: 1, name, goal, agents: [] };
  const errors = validateConfig(config);
  if (errors.length) throw new Error(errors.join('; '));
  return config;
}

export function validateConfig(config) {
  const errors = [];
  if (!isObject(config)) return ['config must be an object'];
  for (const key of Object.keys(config).sort()) {
    if (!['schemaVersion', 'name', 'goal', 'agents'].includes(key)) errors.push(`unknown field: ${key}`);
  }
  if (config.schemaVersion !== 1) errors.push('schemaVersion must be 1');
  if (!identifier(config.name)) errors.push('name must be 1-64 lowercase letters, digits, underscores or hyphens, starting with a letter or digit');
  if (typeof config.goal !== 'string') errors.push('goal must be a string');
  if (!Array.isArray(config.agents)) {
    errors.push('agents must be an array');
    return errors;
  }
  const seen = new Set();
  config.agents.forEach((agent, index) => {
    const prefix = `agents[${index}]`;
    if (!isObject(agent)) { errors.push(`${prefix} must be an object`); return; }
    for (const key of Object.keys(agent).sort()) {
      if (!['id', 'command', 'role'].includes(key)) errors.push(`${prefix}: unknown field: ${key}`);
    }
    if (!identifier(agent.id)) errors.push(`${prefix}.id must follow the same identifier rules as name`);
    else if (seen.has(agent.id)) errors.push(`${prefix}.id is duplicated: ${agent.id}`);
    else seen.add(agent.id);
    if (!Array.isArray(agent.command) || !agent.command.length || !agent.command.every(arg => typeof arg === 'string') || !agent.command[0].trim()) {
      errors.push(`${prefix}.command must be a nonempty string array with a nonblank executable`);
    }
    if ('role' in agent && (typeof agent.role !== 'string' || !agent.role.trim())) errors.push(`${prefix}.role must be a nonblank string`);
  });
  return errors;
}
