// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { validateGovernanceFiles } from '@synauta/contracts';
import { classifyDecision, governanceTightens } from '../../src/governance-policy.js';
const validation=validateGovernanceFiles(Object.fromEntries(['charter.yaml','roles.yaml','policies.yaml','goals/next-release.yaml'].map(name=>[name,readFileSync(`examples/governance/${name}`,'utf8')])));
if(!validation.ok)throw new Error('Invalid fixture');const snapshot=validation.snapshot;
const decision={statement:'Review the candidate',rationale:'Independent review reduces release risk.',goal:'next-release',category:'review',estimatedCostUsd:0,changesGovernance:false,dissent:[]};
it('applies code policy before model suggestions, including governance and unknown categories',()=>{
  expect(classifyDecision(snapshot,{...decision,category:'production_deploy',proposedLevel:'L0'})).toMatchObject({level:'L3'});
  expect(classifyDecision(snapshot,{...decision,changesGovernance:true,proposedLevel:'L0'})).toMatchObject({level:'L2'});
  expect(classifyDecision(snapshot,{...decision,proposedLevel:'L3'})).toMatchObject({level:'L3'});
  expect(classifyDecision(snapshot,{...decision,category:'new_unknown_category'})).toMatchObject({level:'L2',rule:'charter.default_level; invalid_decision',malformed:true});
  expect(classifyDecision(snapshot,decision)).toMatchObject({level:'L1',malformed:false});
});
it('holds malformed output, invalid goal references and unreported costs without lowering a prohibition',()=>{
  expect(classifyDecision(snapshot,{...decision,statement:undefined})).toMatchObject({level:'L2',malformed:true});
  expect(classifyDecision(snapshot,{...decision,statement:undefined,category:'production_deploy'})).toMatchObject({level:'L3',malformed:true});
  expect(classifyDecision(snapshot,{...decision,goal:'unknown'})).toMatchObject({level:'L2',malformed:true});
  expect(classifyDecision(snapshot,{...decision,estimatedCostUsd:null})).toMatchObject({level:'L2'});
});
it('distinguishes explicit budget loosening from tighter bounds and removed authority',()=>{
  const changed=structuredClone(snapshot);changed.charter.council.max_session_minutes+=10;expect(governanceTightens(snapshot,changed)).toBe(false);
  changed.charter.council.max_session_minutes=1;expect(governanceTightens(snapshot,changed)).toBe(true);
  const removed=structuredClone(snapshot);removed.roles.agents.pop();expect(governanceTightens(snapshot,removed)).toBe(true);
});
