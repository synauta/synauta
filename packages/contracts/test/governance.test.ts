// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { GOVERNANCE_TEMPLATE, validateGovernanceDocument } from '../src/governance.js';
describe('governance document validation', () => {
  it('accepts the template offered to new owners', () => {
    expect(validateGovernanceDocument(GOVERNANCE_TEMPLATE)).toMatchObject({ok:true, snapshot:{goals:[{id:'next-release'}], roles:{agents:[{id:'proposer'},{id:'reviewer'}]}}});
  });
  it('accepts versioned goal IDs without accepting paths',()=>{
    expect(validateGovernanceDocument(GOVERNANCE_TEMPLATE.replaceAll('next-release','example-0.11'))).toMatchObject({ok:true,snapshot:{goals:[{id:'example-0.11'}]}});
    expect(validateGovernanceDocument(GOVERNANCE_TEMPLATE.replaceAll('next-release','../secret')).ok).toBe(false);
  });
  it.each([
    ['unknown goal in a role', 'goals: [next-release]', 'goals: [missing-goal]'],
    ['unknown level', 'level: L3', 'level: L8'],
    ['session budget above the monthly budget', 'max_session_cost_usd: 2', 'max_session_cost_usd: 21'],
    ['unsupported schedule', '0 9 * * *', '*/5 * * * *'],
    ['invalid timezone', 'America/Toronto', 'Example/Nowhere'],
    ['merge authority', 'roles: [participate, propose]', 'roles: [participate, merge]'],
    ['missing goals', /\ngoals:[\s\S]*$/, '\n'],
    ['duplicate goal', '    owner: me\n', '    owner: me\n  - id: next-release\n    title: Again\n    outcome: Again\n    measure: Again\n    priority: low\n    owner: me\n'],
  ] as const)('rejects %s', (_label, from, to) => {
    expect(validateGovernanceDocument(GOVERNANCE_TEMPLATE.replace(from, to)).ok).toBe(false);
  });
  it.each(['mission: second', 'extra: &a [*a]', 'extra: !unknown sensitive', '---\nsecret: sensitive', 'extra: sensitive'])('rejects unsafe or unknown YAML without echoing content (%s)', addition => {
    const output = validateGovernanceDocument(`${GOVERNANCE_TEMPLATE}\n${addition}\n`);
    expect(output.ok).toBe(false); expect(JSON.stringify(output)).not.toContain('sensitive');
  });
  it('rejects documents above the size limit', () => {
    expect(validateGovernanceDocument(GOVERNANCE_TEMPLATE + '#'.repeat(60_001)).ok).toBe(false);
  });
  it('does not allow an early catch-all policy to hide later rules', () => {
    expect(validateGovernanceDocument(GOVERNANCE_TEMPLATE.replace('    - when: {category: [deletion_of_user_data, production_deploy]}\n      level: L3\n', '    - default: L3\n')).ok).toBe(false);
  });
});
