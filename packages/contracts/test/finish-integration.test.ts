// SPDX-License-Identifier: Apache-2.0
// Q2: a finish target names where accepted work is integrated: for this release a repository's `next`, never
// `main`. A finish reports what it integrated; the result is checked against the target and the reviewed commit.
import { expect, it } from 'vitest';
import { FinishIntegration, FinishTarget, ProposedItem, TurnResult, WorkItemCreate, finishResultProblem, proposalProblem } from '../src/index.js';

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
const TARGET = {kind: 'repository', repository: 'example/fair', branch: 'next'} as const;
const ids = {makerId: '00000000-0000-4000-8000-000000000001', reviewerIds: ['00000000-0000-4000-8000-000000000002']};
const integration = (over: object = {}) => ({target: TARGET, sourceBranch: 'work/fair', sourceRevision: A, integratedRevision: C, method: 'merge', ...over});
const parsed = (over: object = {}) => FinishIntegration.parse(integration(over));

it('accepts next as a finish target and refuses main, other branches and credentials in the repository', () => {
  expect(FinishTarget.parse(TARGET)).toEqual(TARGET);
  expect(FinishTarget.safeParse({...TARGET, branch: 'main'}).error?.issues[0]?.message).toBe('A finish never integrates directly into main: name the integration branch (next)');
  expect(FinishTarget.safeParse({...TARGET, branch: 'master'}).success).toBe(false);
  expect(FinishTarget.safeParse({...TARGET, branch: 'release'}).error?.issues[0]?.message).toBe('A finish integrates into next');
  expect(FinishTarget.safeParse({...TARGET, repository: 'https://user:secret@example.com/fair.git'}).success).toBe(false);
  expect(FinishTarget.safeParse({...TARGET, token: 'x'}).success).toBe(false);
});

it('lets an item and a proposed item carry a target only with a finish instruction and a maker', () => {
  const base = {title: 'Publish', brief: 'A page.', ...ids};
  expect(WorkItemCreate.parse({...base, finishInstruction: 'Merge into next.', finishTarget: TARGET}).finishTarget).toEqual(TARGET);
  expect(WorkItemCreate.parse(base).finishTarget).toBeNull();
  expect(WorkItemCreate.safeParse({...base, finishTarget: TARGET}).success).toBe(false);
  expect(WorkItemCreate.safeParse({...base, finishInstruction: 'Merge.', finishTarget: {...TARGET, branch: 'main'}}).success).toBe(false);
  const participants = [{handle: 'builder', name: 'Builder', agent: true, canWork: true}, {handle: 'checker', name: 'Checker', agent: true, canWork: true}];
  const item = (extra: object) => ProposedItem.parse({key: 'a', title: 'Publish', brief: 'A page.', maker: 'builder', reviewers: ['checker'], ...extra});
  expect(proposalProblem([item({finishInstruction: 'Merge.', finishTarget: TARGET})], {participants})).toBeNull();
  expect(proposalProblem([item({finishTarget: TARGET})], {participants})).toBe('item "a": a finish target needs a finish instruction');
  expect(proposalProblem([item({maker: null, finishTarget: TARGET, finishInstruction: 'Merge.'})], {participants})).toMatch(/takes no plan gate or finish instruction/);
});

it('checks a finish result against the target, the reviewed commit and the checks of the integrated commit', () => {
  const checksOn = (revision: string) => [{revision}];
  expect(finishResultProblem(TARGET, A, {integration: parsed({}), externalChecks: checksOn(C)})).toBeNull();
  expect(finishResultProblem(TARGET, A, {})).toMatch(/^report what you integrated in "integration"/);
  expect(finishResultProblem(TARGET, A, {integration: parsed({target: {...TARGET, repository: 'example/other'}}), externalChecks: checksOn(C)})).toMatch(/^the plan's target is example\/fair next/);
  expect(finishResultProblem(TARGET, A, {integration: parsed({sourceRevision: B}), externalChecks: checksOn(C)})).toBe(`the accepted commit is ${A}; integrate that commit, not ${B}`);
  expect(finishResultProblem(TARGET, A, {integration: parsed({}), externalChecks: checksOn(A)})).toMatch(/run the required checks on it/);
  // The same tree, or a fast-forward to the reviewed commit, keeps the reviewed commit's checks.
  expect(finishResultProblem(TARGET, A, {integration: parsed({sameTreeAsSource: true})})).toBeNull();
  expect(finishResultProblem(TARGET, A, {integration: parsed({method: 'fast_forward', integratedRevision: A})})).toBeNull();
  expect(finishResultProblem(TARGET, A, {integration: parsed({method: 'fast_forward'})})).toMatch(/a fast-forward integrates the source commit itself/);
  // Without a pinned commit, any source commit is taken.
  expect(finishResultProblem(TARGET, null, {integration: parsed({sourceRevision: B}), externalChecks: checksOn(C)})).toBeNull();
});

it('takes full commit ids only in an integration, and no integration into main', () => {
  const result = (over: object) => TurnResult.safeParse({type: 'ready_for_review', summary: 'Merged.', integration: integration(over)});
  expect(result({}).success).toBe(true);
  expect(result({integratedRevision: 'c'.repeat(12)}).success).toBe(false);
  expect(result({sourceRevision: 'A'.repeat(40)}).data).toMatchObject({integration: {sourceRevision: A}});
  expect(result({target: {...TARGET, branch: 'main'}}).success).toBe(false);
  expect(result({pullRequest: 'ftp://example.com/x'}).success).toBe(false);
});
