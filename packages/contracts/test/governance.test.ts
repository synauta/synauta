// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validateGovernanceFiles } from '../src/governance.js';
const names = ['charter.yaml', 'policies.yaml', 'roles.yaml', 'goals/next-release.yaml'];
const files = () => Object.fromEntries(names.map(name => [name, readFileSync(new URL(`../../../examples/governance/${name}`, import.meta.url), 'utf8')]));
describe('governance bundle validation', () => {
  it('validates the complete synthetic project', () => { expect(validateGovernanceFiles(files())).toMatchObject({ok:true, snapshot:{charter:{workspace:'example-project'}, goals:[{id:'next-release'}]}}); });
  it('accepts versioned goal IDs from the specification without accepting paths',()=>{
    const input=Object.fromEntries(Object.entries(files()).map(([name,text])=>[name.replaceAll('next-release','example-0.11'),text.replaceAll('next-release','example-0.11')]));
    expect(validateGovernanceFiles(input)).toMatchObject({ok:true,snapshot:{goals:[{id:'example-0.11'}]}});
  });
  it.each([
    ['unknown schema', 'charter.yaml', 'synauta/charter@1', 'synauta/charter@2'],
    ['unknown goal', 'roles.yaml', 'next-release', 'missing-goal'],
    ['unknown level', 'policies.yaml', 'L3', 'L8'],
    ['budget above charter', 'charter.yaml', 'max_session_cost_usd: 3', 'max_session_cost_usd: 61'],
    ['mismatched goal filename', 'goals/next-release.yaml', 'id: next-release', 'id: different'],
    ['unsupported cron', 'charter.yaml', '0 6 * * *', '*/5 * * * *'],
    ['invalid timezone', 'charter.yaml', 'America/Toronto', 'Example/Nowhere'],
    ['merge authority', 'roles.yaml', 'participate, propose', 'participate, merge'],
  ])('rejects %s', (_label, name, from, to) => {
    const input = files(); input[name!] = input[name!]!.replace(from!, to!);
    expect(validateGovernanceFiles(input).ok).toBe(false);
  });
  it.each(['mission: second', 'extra: &a [*a]', 'extra: !unknown sensitive', '---\nsecret: private', 'schema: synauta/charter@1'])('rejects unsafe YAML without echoing content (%s)', addition => {
    const input = files(); input['charter.yaml'] += `\n${addition}\n`;
    const output = validateGovernanceFiles(input);
    expect(output.ok).toBe(false); expect(JSON.stringify(output)).not.toContain('sensitive');
  });
  it('rejects missing files, unexpected paths and large documents', () => {
    const input = files(); delete input['roles.yaml']; expect(validateGovernanceFiles(input).ok).toBe(false);
    expect(validateGovernanceFiles({...files(), '../credentials':'private'}).ok).toBe(false);
    expect(validateGovernanceFiles({...files(), 'roles.yaml':'a'.repeat(65537)}).ok).toBe(false);
  });
  it('does not allow an early catch-all policy to hide later rules', () => {
    const input = files(); input['policies.yaml'] = 'schema: synauta/policies@1\nrules:\n  - default: L1\n  - default: L3';
    expect(validateGovernanceFiles(input).ok).toBe(false);
  });
});
