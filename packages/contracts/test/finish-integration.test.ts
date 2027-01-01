// SPDX-License-Identifier: Apache-2.0
// Q2: a finish target names where accepted work is integrated: for this release a repository's `next`, never
// `main`. A finish reports what it integrated; the result is checked against the target and the reviewed commit.
import { expect, it } from 'vitest';
import { FinishIntegration, FinishTarget, ProposedItem, outputsCredentialProblem, TurnResult, WorkItemCreate, finishResultProblem, proposalProblem } from '../src/index.js';

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40), E = 'e'.repeat(40);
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

it('checks a finish result against the target, the reviewed pairs, its outputs and the required checks of the integrated commit', () => {
  const spec = {target: TARGET, sources: [{branch: 'work/fair', revision: A, passing: ['CI / test', 'CI / lint']}, {branch: 'work/other', revision: B, passing: ['CI / test']}], requiredChecks: ['CI / test', 'CI / lint']};
  const out = {kind: 'commit' as const, repository: 'example/fair', branch: 'next', commit: C};
  const checks = (...names: string[]) => names.map(name => ({output: 1, name, revision: C}));
  const ok = {outputs: [out], integration: parsed(), externalChecks: checks('CI / test', 'CI / lint')};
  expect(finishResultProblem(spec, ok)).toBeNull();
  expect(finishResultProblem(spec, {...ok, integration: undefined})).toMatch(/^report what you integrated in "integration"/);
  expect(finishResultProblem(spec, {...ok, integration: parsed({target: {...TARGET, repository: 'example/other'}})})).toMatch(/^the plan's target is example\/fair next/);
  expect(finishResultProblem(spec, {...ok, integration: parsed({sourceRevision: B})})).toBe(`integrate the reviewed work: work/fair at ${A} or work/other at ${B}, not work/fair at ${B}`);
  expect(finishResultProblem(spec, {...ok, integration: parsed({sourceBranch: 'work/other'})})).toMatch(/not work\/other/);
  // A same tree carries over only the checks that passed on that very source commit.
  expect(finishResultProblem(spec, {...ok, integration: parsed({sourceBranch: 'work/other', sourceRevision: B, sameTreeAsSource: true}), externalChecks: []})).toMatch(new RegExp(`did not pass on the source commit ${B}.*missing: "CI / lint"`));
  expect(finishResultProblem(spec, {...ok, integration: parsed({sourceBranch: 'work/other', sourceRevision: B, sameTreeAsSource: true}), externalChecks: checks('CI / lint')})).toBeNull();
  expect(finishResultProblem({...spec, sources: []}, ok)).toMatch(/no reviewed branch and commit is known/);
  // The integrated commit is an output on the target.
  expect(finishResultProblem(spec, {...ok, outputs: []})).toMatch(/list the integrated commit in "outputs"/);
  expect(finishResultProblem(spec, {...ok, outputs: [{...out, repository: 'example/other', branch: 'main'}]})).toMatch(/list the integrated commit/);
  // Every required check, on that output.
  expect(finishResultProblem(spec, {...ok, externalChecks: checks('CI / test', 'smoke')})).toMatch(/missing: "CI \/ lint"/);
  expect(finishResultProblem(spec, {...ok, externalChecks: checks('CI / test', 'CI / lint').map(c => ({...c, revision: A}))})).toMatch(/run the required checks on it/);
  expect(finishResultProblem(spec, {...ok, externalChecks: checks('CI / test', 'CI / lint').map(c => ({...c, output: 2}))})).toMatch(/run the required checks on it/);
  // The same tree, or a fast-forward to the reviewed commit, keeps the reviewed commit's checks.
  expect(finishResultProblem(spec, {...ok, integration: parsed({sameTreeAsSource: true}), externalChecks: []})).toBeNull();
  expect(finishResultProblem(spec, {outputs: [{...out, commit: A}], integration: parsed({method: 'fast_forward', integratedRevision: A})})).toBeNull();
  expect(finishResultProblem(spec, {...ok, integration: parsed({method: 'fast_forward'})})).toMatch(/a fast-forward integrates the source commit itself/);
});

it('finds credentials in result outputs', () => {
  expect(outputsCredentialProblem([{kind: 'pull_request', url: 'https://example.com/fair/pull/7'}, {kind: 'commit', repository: 'example/fair', commit: C}])).toBeNull();
  expect(outputsCredentialProblem([{kind: 'link', url: 'https://example.com/a'}, {kind: 'pull_request', url: 'https://example.com/fair/pull/7?token=x'}])).toMatch(/^output 2 carries a credential/);
  expect(outputsCredentialProblem([{kind: 'link', url: 'https://user:pw@example.com/a'}])).toMatch(/^output 1/);
  expect(outputsCredentialProblem([{kind: 'branch', repository: 'https://user:pw@example.com/fair.git', branch: 'work/fair'}])).toMatch(/^output 1/);
});

it('refuses credentials in the repository and the pull request URL', () => {
  for (const repository of ['https://user:secret@example.com/fair.git', 'https://example.com/fair.git?access_token=x', 'https://example.com/fair.git#token=x', 'example/fair?token=x'])
    expect(FinishTarget.safeParse({...TARGET, repository}).success, repository).toBe(false);
  for (const pullRequest of ['https://user:secret@example.com/fair/pull/7', 'https://example.com/fair/pull/7?token=x', 'https://example.com/fair/pull/7#access_token=x'])
    expect(FinishIntegration.safeParse({...integration(), pullRequest}).success, pullRequest).toBe(false);
  expect(FinishIntegration.safeParse({...integration(), pullRequest: 'https://example.com/fair/pull/7'}).success).toBe(true);
});

it('takes full commit ids only in an integration, and no integration into main', () => {
  const result = (over: object) => TurnResult.safeParse({type: 'ready_for_review', summary: 'Merged.', integration: integration(over)});
  expect(result({}).success).toBe(true);
  expect(result({integratedRevision: 'c'.repeat(12)}).success).toBe(false);
  expect(result({sourceRevision: 'A'.repeat(40)}).data).toMatchObject({integration: {sourceRevision: A}});
  expect(result({target: {...TARGET, branch: 'main'}}).success).toBe(false);
  expect(result({pullRequest: 'ftp://example.com/x'}).success).toBe(false);
});

// finish-recovery
it('refuses a second merge of a reviewed commit an earlier attempt integrated, and bounds a finish problem', async () => {
  const {FinishProblem, withoutFinishRecovery} = await import('../src/index.js');
  const spec = {target: TARGET, sources: [{branch: 'work/fair', revision: A, passing: ['CI / test']}], requiredChecks: ['CI / test'], integrated: [{sourceBranch: 'work/fair', sourceRevision: A, integratedRevision: C}]};
  const outputs = (commit: string) => [{kind: 'commit' as const, repository: 'example/fair', branch: 'next', commit}];
  const checks = (revision: string) => [{output: 1, name: 'CI / test', revision}];
  expect(finishResultProblem(spec, {integration: parsed({integratedRevision: B}), outputs: outputs(B), externalChecks: checks(B)})).toContain(`already integrated ${A} (work/fair) into next as ${C}: do not merge it again`);
  expect(finishResultProblem(spec, {integration: parsed({reconciled: true}), outputs: outputs(C), externalChecks: checks(C)})).toBeNull();
  // Another reviewed source is not blocked by it.
  expect(finishResultProblem({...spec, sources: [...spec.sources, {branch: 'work/other', revision: B, passing: []}]}, {integration: parsed({sourceBranch: 'work/other', sourceRevision: B, integratedRevision: B, method: 'fast_forward'}), outputs: outputs(B), externalChecks: checks(B)})).toBeNull();
  expect(FinishProblem.safeParse({kind: 'conflict', detail: 'x', conflicts: Array.from({length: 21}, (_, i) => `f${i}`)}).success).toBe(false);
  expect(FinishProblem.safeParse({kind: 'conflict', detail: 'x'.repeat(1001)}).success).toBe(false);
  expect(FinishProblem.safeParse({kind: 'resolved_it', detail: 'x'}).success).toBe(false);
  expect(FinishProblem.safeParse({kind: 'stale_target', detail: 'x', targetRevision: 'abc123'}).success).toBe(false);
  const blocked = TurnResult.parse({type: 'blocked', reason: 'r', needed: 'n', finishProblem: {kind: 'partial', detail: 'Merged but not pushed.', pushed: false}});
  expect(withoutFinishRecovery(blocked)).toEqual({type: 'blocked', reason: 'r', needed: 'n'});
  const ready = TurnResult.parse({type: 'ready_for_review', summary: 's', integration: integration({reconciled: true})});
  expect(withoutFinishRecovery(ready)).toMatchObject({integration: {integratedRevision: C}});
  expect((withoutFinishRecovery(ready) as {integration: object}).integration).not.toHaveProperty('reconciled');
});

it('matches an earlier integration by reviewed commit, whatever branch names it, and binds pushed partial commits', async () => {
  const {finishProblemIssue, partialSource} = await import('../src/index.js');
  const sources = [{branch: 'work/fair', revision: A, passing: ['CI / test']}, {branch: 'work/alias', revision: A, passing: ['CI / test']}];
  const spec = {target: TARGET, sources, requiredChecks: ['CI / test'], integrated: [{sourceBranch: 'work/fair', sourceRevision: A, integratedRevision: C}]};
  const outputs = (commit: string) => [{kind: 'commit' as const, repository: 'example/fair', branch: 'next', commit}];
  expect(finishResultProblem(spec, {integration: parsed({sourceBranch: 'work/alias', integratedRevision: B}), outputs: outputs(B), externalChecks: [{output: 1, name: 'CI / test', revision: B}]})).toContain(`already integrated ${A} (work/fair) into next as ${C}`);
  // Fresh checks: after a reported failure nothing carries over from the source.
  const failedChecks = [{name: 'CI / test', at: '2026-12-19T12:00:00Z', revision: C}];
  expect(finishResultProblem({...spec, failedChecks}, {integration: parsed({reconciled: true, sameTreeAsSource: true}), outputs: outputs(C), externalChecks: []})).toContain('read every required check again');
  expect(finishResultProblem({...spec, failedChecks}, {integration: parsed({reconciled: true, sameTreeAsSource: true}), outputs: outputs(C), externalChecks: [{output: 1, name: 'CI / test', revision: C, observedAt: '2026-12-19T12:05:00Z'}]})).toBeNull();
  // A reading taken before the failure was reported, or without a time, is no evidence.
  expect(finishResultProblem({...spec, failedChecks}, {integration: parsed({reconciled: true}), outputs: outputs(C), externalChecks: [{output: 1, name: 'CI / test', revision: C, observedAt: '2026-12-18T12:00:00Z'}]})).toContain('read these checks again on');
  expect(finishResultProblem({...spec, failedChecks}, {integration: parsed({reconciled: true}), outputs: outputs(C), externalChecks: [{output: 1, name: 'CI / test', revision: C}]})).toContain('after their failure was reported');
  // A failure of a check no result reported before is required too, and an empty report never clears it.
  const targetOnly = {...spec, requiredChecks: [], failedChecks: [{name: 'CI / deploy', at: '2026-12-19T12:00:00Z', revision: C}]};
  expect(finishResultProblem(targetOnly, {integration: parsed({reconciled: true, sameTreeAsSource: true}), outputs: outputs(C), externalChecks: []})).toContain('read every required check again');
  expect(finishResultProblem(targetOnly, {integration: parsed({reconciled: true}), outputs: outputs(C), externalChecks: [{output: 1, name: 'CI / test', revision: C, observedAt: '2026-12-19T12:05:00Z'}]})).toContain('missing: "CI / deploy"');
  expect(finishResultProblem(targetOnly, {integration: parsed({reconciled: true}), outputs: outputs(C), externalChecks: [{output: 1, name: 'CI / deploy', revision: C, observedAt: '2026-12-19T12:05:00Z'}]})).toBeNull();
  // A pushed stop names its commit; a partial stop says whether it pushed; a checks_failed stop names the checks.
  const {FinishProblem} = await import('../src/index.js');
  expect(FinishProblem.safeParse({kind: 'partial', detail: 'Pushed.', pushed: true, targetRevision: C}).success).toBe(false);
  expect(FinishProblem.safeParse({kind: 'partial', detail: 'Something happened.'}).success).toBe(false);
  expect(FinishProblem.safeParse({kind: 'partial', detail: 'Merged locally.', pushed: false}).success).toBe(true);
  expect(FinishProblem.safeParse({kind: 'checks_failed', detail: 'Failed.', integratedRevision: C, pushed: true}).success).toBe(false);
  expect(FinishProblem.safeParse({kind: 'checks_failed', detail: 'Failed.', failedChecks: ['CI / test']}).success).toBe(false);
  expect(FinishProblem.safeParse({kind: 'checks_failed', detail: 'Failed.', failedChecks: ['CI / test'], integratedRevision: C, pushed: true}).success).toBe(false);
  expect(FinishProblem.safeParse({kind: 'checks_failed', detail: 'Failed.', failedChecks: ['CI / test'], integratedRevision: C, pushed: true, observedAt: '2026-12-19T12:00:00Z'}).success).toBe(true);
  // A pushed partial commit names its source when one commit was reviewed under several branches, and cannot replace an earlier one.
  const problem = (over: object) => ({kind: 'partial' as const, detail: 'Pushed.', integratedRevision: B, pushed: true, ...over});
  expect(partialSource(spec, problem({}))).toEqual({branch: 'work/fair', revision: A});
  expect(finishProblemIssue(spec, problem({}))).toContain(`${A} was already integrated as ${C}`);
  expect(finishProblemIssue({...spec, integrated: []}, problem({}))).toBeNull();
  expect(finishProblemIssue({...spec, integrated: []}, problem({pushed: false}))).toBeNull();
  expect(finishProblemIssue({...spec, integrated: [], sources: [...sources, {branch: 'work/b', revision: B, passing: []}]}, problem({}))).toContain('name the reviewed commit');
  expect(finishProblemIssue(spec, problem({kind: 'stale_target'}))).toContain('a stale target reports no new integrated commit');
});

it('limits a finish problem to checks_failed for failing checks, and shows older connectors at most 40 checks, failing first', async () => {
  const {FinishProblem, withoutFinishRecovery, readingOnIntegration} = await import('../src/index.js');
  expect(FinishProblem.safeParse({kind: 'partial', detail: 'x', pushed: true, integratedRevision: C, failedChecks: ['CI / test'], observedAt: '2026-12-19T12:00:00Z'}).success).toBe(false);
  expect(FinishProblem.safeParse({kind: 'conflict', detail: 'x', observedAt: '2026-12-19T12:00:00Z'}).success).toBe(false);
  const checks = Array.from({length: 45}, (_, i) => ({output: 1, name: `Check ${i}`, status: i === 44 ? 'failing' : 'passing', observedAt: '2026-12-19T12:00:00Z', revision: C, ...i === 44 ? {summary: 'Failed.'} : {}}));
  const ready = TurnResult.parse({type: 'ready_for_review', summary: 's', outputs: [{kind: 'commit', repository: 'example/fair', branch: 'next', commit: C}], externalChecks: checks, integration: integration({})});
  const older = withoutFinishRecovery(ready) as {externalChecks: {name: string}[]};
  expect(older.externalChecks).toHaveLength(40);
  expect(older.externalChecks[0]!.name).toBe('Check 44');
  // A reading counts for the integration only on the integrated commit's own output.
  const result = {outputs: [{kind: 'commit' as const, repository: 'example/fair', branch: 'next', commit: C}, {kind: 'commit' as const, repository: 'example/fair', branch: 'work/fair', commit: A}]};
  expect(readingOnIntegration(result, TARGET, C, {output: 1})).toBe(true);
  expect(readingOnIntegration(result, TARGET, C, {output: 2})).toBe(false);
  expect(readingOnIntegration(result, TARGET, C, {output: 1, revision: A})).toBe(false);
});

it('resolves a failure on a pushed commit only on that commit, and limits failing readings like a stop', async () => {
  const D = 'd'.repeat(40);
  const sources = [{branch: 'work/a', revision: A, passing: []}, {branch: 'work/b', revision: B, passing: []}];
  const at = '2026-12-19T12:00:00Z', later = '2026-12-19T12:05:00Z';
  const spec = {target: TARGET, sources, requiredChecks: ['CI / test'], integrated: [{sourceBranch: 'work/b', sourceRevision: B, integratedRevision: D}],
    failedChecks: [{name: 'CI / deploy', at, revision: D}]};
  const outputs = (commit: string) => [{kind: 'commit' as const, repository: 'example/fair', branch: 'next', commit}];
  const read = (commit: string, ...names: string[]) => names.map(name => ({output: 1, name, status: 'passing', revision: commit, observedAt: later}));
  // Integrating the other source does not resolve the failure on D, whatever it reads.
  expect(finishResultProblem(spec, {integration: parsed({sourceBranch: 'work/a', sourceRevision: A, integratedRevision: C}), outputs: outputs(C), externalChecks: read(C, 'CI / test', 'CI / deploy')})).toContain(`"CI / deploy" on ${D}`);
  // Unless the result lists D too and reads the check on it again, after the failure.
  const both = [...outputs(C), ...outputs(D)], onTwo = [...read(C, 'CI / test'), {output: 2, name: 'CI / deploy', status: 'passing', revision: D, observedAt: later}];
  expect(finishResultProblem(spec, {integration: parsed({sourceBranch: 'work/a', sourceRevision: A, integratedRevision: C}), outputs: both, externalChecks: onTwo})).toBeNull();
  expect(finishResultProblem(spec, {integration: parsed({sourceBranch: 'work/a', sourceRevision: A, integratedRevision: C}), outputs: both, externalChecks: [...read(C, 'CI / test'), {output: 2, name: 'CI / deploy', status: 'passing', revision: D, observedAt: at}]})).toContain(`"CI / deploy" on ${D}`);
  // Reconciling D needs the deploy reading on D.
  const onD = (...names: string[]) => finishResultProblem(spec, {integration: parsed({sourceBranch: 'work/b', sourceRevision: B, integratedRevision: D, reconciled: true}), outputs: outputs(D), externalChecks: read(D, ...names)});
  expect(onD('CI / test')).toContain('missing: "CI / deploy"');
  expect(onD('CI / test', 'CI / deploy')).toBeNull();
  // A failure on a commit nobody pushed is read again on whatever commit is integrated.
  expect(finishResultProblem({...spec, failedChecks: [{name: 'CI / deploy', at, revision: C}]}, {integration: parsed({sourceBranch: 'work/a', sourceRevision: A, integratedRevision: E}), outputs: outputs(E), externalChecks: read(E, 'CI / test')})).toContain('missing: "CI / deploy"');
  // Too many failures to read again in one result: the server marks the finish incomplete and every result is refused.
  expect(finishResultProblem({...spec, incomplete: '41 check failures are not resolved'}, {integration: parsed({sourceBranch: 'work/b', sourceRevision: B, integratedRevision: D, reconciled: true}), outputs: outputs(D), externalChecks: read(D, 'CI / test', 'CI / deploy')}))
    .toContain('41 check failures are not resolved. No finish can complete as it stands');
});

it('counts the readings a retry needs by commit and check, at the best commit to integrate', async () => {
  const {failureOverflow, retryReadings, FinishProblem} = await import('../src/index.js');
  const D = 'd'.repeat(40), at = '2026-12-19T12:00:00Z';
  const names = (n: number, prefix = 'Extra') => Array.from({length: n}, (_, i) => `${prefix} ${i}`);
  const on = (revision: string, list: string[]) => list.map(name => ({name, at, revision}));
  const integrated = [{sourceBranch: 'work/a', sourceRevision: A, integratedRevision: C}, {sourceBranch: 'work/b', sourceRevision: B, integratedRevision: D}];
  // The same 40 names on two pushed commits: integrating either still needs the 40 on the other.
  expect(failureOverflow({requiredChecks: ['CI / test'], integrated, failedChecks: [...on(C, names(40)), ...on(D, names(40))]})).toBe(80);
  expect(failureOverflow({requiredChecks: ['CI / test'], integrated, failedChecks: [...on(C, names(20)), ...on(D, names(20))]})).toBe(40);
  // A failing required check on the commit integrated is read with the required checks; on another bound commit it is one more.
  expect(failureOverflow({requiredChecks: ['CI / test'], integrated, failedChecks: on(C, ['CI / test'])})).toBe(0);
  expect(failureOverflow({requiredChecks: ['CI / test'], integrated, failedChecks: [...on(C, ['CI / test']), ...on(D, ['CI / test'])]})).toBe(1);
  // Failures on commits nobody pushed are read once each, on whatever commit is integrated.
  expect(failureOverflow({requiredChecks: [], integrated: [], failedChecks: [...on(C, names(30)), ...on(D, names(30))]})).toBe(30);
  // A retry reads every required check too: 2 required and 41 failures beyond them is 43 readings.
  expect(retryReadings({requiredChecks: ['CI / test', 'ci / TEST', 'CI / build'], integrated, failedChecks: on(C, names(41))})).toBe(43);
  // A checks_failed stop can say how many more failing checks it could not name; no other stop can.
  expect(FinishProblem.safeParse({kind: 'checks_failed', detail: 'x', failedChecks: ['a'], integratedRevision: C, pushed: true, observedAt: at, unlisted: 21}).success).toBe(true);
  expect(FinishProblem.safeParse({kind: 'partial', detail: 'x', pushed: false, unlisted: 3}).success).toBe(false);
});
