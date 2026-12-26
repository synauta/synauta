// SPDX-License-Identifier: Apache-2.0
// Q2: external checks of a result's outputs, and results as connectors without them read them.
import { expect, it } from 'vitest';
import { ExternalCheck, TurnResult, WorkItemView, checkNameKey, credentialInUrl, externalChecksProblem, fullCommitId, outputIdentity, publicWorkSummary, publicText, checkCommit, withoutApplicability, withoutExternalChecks, withoutOutcomes } from '@synauta/contracts';

const at = '2026-12-19T10:00:00Z';
const pr = {kind: 'pull_request' as const, url: 'https://example.com/fair/pull/7'};
const commit = {kind: 'commit' as const, repository: 'example/fair', branch: 'flyers', commit: 'abcdef1234567890'};
const check = (over: object = {}) => ExternalCheck.parse({output: 1, name: 'CI / test', status: 'passing', observedAt: at, ...over});

it('takes the known statuses and nothing else as a status', () => {
  for (const status of ['pending', 'passing', 'failing', 'cancelled', 'unavailable', 'not_applicable']) expect(check({status}).status).toBe(status);
  // Prose is not a status, and a status cannot hide in another field.
  expect(() => check({status: 'looks good'})).toThrow();
  expect(() => check({status: 'success'})).toThrow();
  expect(() => check({state: 'passing'})).toThrow();
  expect(() => ExternalCheck.parse({output: 1, name: 'CI', observedAt: at})).toThrow();
});

it('needs provenance: an output, a name, an observation time, and only web links and commit ids', () => {
  expect(check({system: 'GitHub Actions', url: 'https://example.com/runs/1', revision: 'abcdef1', summary: 'Fine.'})).toMatchObject({system: 'GitHub Actions', revision: 'abcdef1'});
  expect(check({observedAt: '2026-12-19T18:00:00+08:00'}).observedAt).toBe('2026-12-19T18:00:00+08:00');
  expect(() => check({observedAt: 'yesterday'})).toThrow();
  expect(() => check({output: 0})).toThrow();
  expect(() => check({output: 9})).toThrow();
  expect(() => check({name: ' '})).toThrow();
  expect(() => check({url: 'javascript:alert(1)'})).toThrow();
  expect(() => check({url: 'file:///workspace/log.txt'})).toThrow();
  expect(() => check({revision: 'main'})).toThrow();
  expect(() => check({summary: 'x'.repeat(501)})).toThrow();
});

it('ties each check to an output of the same result, and asks for what a failure needs', () => {
  const now = Date.parse(at);
  expect(externalChecksProblem([pr], [check()], now)).toBeNull();
  expect(externalChecksProblem([], [], now)).toBeNull();
  expect(externalChecksProblem([pr], [check({output: 2})], now)).toMatch(/^check "CI \/ test" is about output 2, but the result lists 1 output:/);
  expect(externalChecksProblem([pr], [check(), check({name: 'ci / TEST', status: 'failing', summary: 'Two tests failed.'})], now)).toBe('check "ci / TEST" is listed twice for output 1');
  expect(externalChecksProblem([pr, commit], [check(), check({output: 2, revision: 'abcdef1'})], now)).toBeNull();
  expect(externalChecksProblem([pr], [check({observedAt: '2026-12-19T10:30:00Z'})], now)).toMatch(/observed in the future/);
  // A few minutes of clock difference between computers is fine.
  expect(externalChecksProblem([pr], [check({observedAt: '2026-12-19T10:04:00Z'})], now)).toBeNull();
  expect(externalChecksProblem([pr], [check({status: 'failing'})], now)).toMatch(/is failing: add a short "summary" of what failed/);
  expect(externalChecksProblem([pr], [check({status: 'unavailable'})], now)).toMatch(/is unavailable: add a short "summary" of why it could not be read/);
  expect(externalChecksProblem([pr], [check({status: 'pending'}), check({name: 'CLA', status: 'cancelled'})], now)).toBeNull();
  // Full ids are compared exactly, in any case: a 40-character id is not the 64-character one it starts.
  const X = 'abcdef1' + '2'.repeat(33), X64 = X + '4'.repeat(24);
  expect(externalChecksProblem([{...commit, commit: X}], [check({revision: X.toUpperCase()})], now)).toBeNull();
  expect(externalChecksProblem([{...commit, commit: X}], [check({revision: 'abcdef1' + '3'.repeat(33)})], now)).toMatch(/not on the output's commit/);
  expect(externalChecksProblem([{...commit, commit: X64}], [check({revision: X})], now)).toMatch(/not on the output's commit/);
  // A shortened revision is accepted, but never matches: its commit is unknown.
  expect(externalChecksProblem([{...commit, commit: X}], [check({revision: 'abcdef1'})], now)).toBeNull();
});

it('works out the commit a check ran on by full id only', () => {
  const X = 'abcdef1' + '2'.repeat(33), full = {...commit, commit: X};
  expect(checkCommit(full, {})).toEqual({ran: X, unknown: false});
  expect(checkCommit(full, {revision: X.toUpperCase()})).toEqual({ran: X, unknown: false});
  // Every shortened prefix of a full output's id leaves the commit unknown, and so does another full id.
  for (let n = 7; n < 40; n++) expect(checkCommit(full, {revision: X.slice(0, n)})).toEqual({ran: null, unknown: true});
  expect(checkCommit({...commit, commit: X + '4'.repeat(24)}, {revision: X})).toEqual({ran: null, unknown: true});
  expect(checkCommit({...commit, commit: 'abcdef1'}, {revision: X})).toEqual({ran: null, unknown: true});
  expect(checkCommit({...commit, commit: 'abcdef1'}, {})).toEqual({ran: null, unknown: true});
  expect(checkCommit(pr, {})).toEqual({ran: null, unknown: false});
  expect(checkCommit(pr, {revision: X})).toEqual({ran: X, unknown: false});
  expect(checkCommit(pr, {revision: 'abcdef1'})).toEqual({ran: null, unknown: true});
});

it('refuses names that become the same once cleaned for the room', () => {
  const now = Date.parse(at);
  expect(externalChecksProblem([pr], [check({name: 'CI\ntest', status: 'failing', summary: 'Broken.'}), check({name: 'CI test'})], now)).toBe('check "CI test" is listed twice for output 1');
  expect(externalChecksProblem([pr], [check({name: 'CI  test'}), check({name: 'ci test'})], now)).toMatch(/listed twice/);
  expect(checkNameKey('CI\t Test ')).toBe('ci test');
});

it('refuses links with credentials and keeps ordinary run links', () => {
  const now = Date.parse(at);
  for (const url of ['https://example.com/run?token=synthetic', 'https://user:pass@example.com/run', 'https://example.com/run?X-Amz-Signature=abc', 'https://example.com/run?access_token=x',
    'https://example.com/run#access_token=x', 'https://example.com/run?api_key=x', 'https://example.com/run?sig=x', 'https://example.com/run?code=x', 'https://example.com/run?session_id=x'])
    expect([url, externalChecksProblem([pr], [check({url})], now)]).toEqual([url, expect.stringMatching(/links to a URL with credentials/)]);
  for (const url of ['https://example.com/fair/actions/runs/1/job/2', 'https://example.com/run?check_suite_focus=true&pr=7', 'https://example.com/run?author=someone#step:4:12'])
    expect([url, externalChecksProblem([pr], [check({url})], now)]).toEqual([url, null]);
  expect(credentialInUrl('not a url')).toBe(false);
});

it('keeps results without external checks as they were, and strips checks for connectors that do not know them', () => {
  const plain = TurnResult.parse({type: 'ready_for_review', summary: 'Done.', outputs: [pr]});
  expect(plain).not.toHaveProperty('externalChecks');
  expect(withoutExternalChecks(plain)).toBe(plain);
  const ready = TurnResult.parse({type: 'ready_for_review', summary: 'Done.', outputs: [pr], externalChecks: [check({status: 'failing', summary: 'Lint.'})]});
  expect(ready).toMatchObject({externalChecks: [{status: 'failing'}]});
  expect(withoutExternalChecks(ready)).not.toHaveProperty('externalChecks');
  const verdict = TurnResult.parse({type: 'verdict', verdict: 'approve', summary: 'Fine.', outputs: [{kind: 'file', path: '/workspace/a.md'}, pr], externalChecks: [check({output: 2})]});
  // Older output filtering renumbers outputs, so the checks go with it.
  expect(withoutOutcomes(verdict)).not.toHaveProperty('externalChecks');
  // A finish may report up to 120 checks (finish-recovery); the connector and server keep other results at 40.
  expect(() => TurnResult.parse({type: 'ready_for_review', summary: 'Done.', externalChecks: Array.from({length: 121}, (_, i) => check({name: `c${i}`}))})).toThrow();
  expect(() => TurnResult.parse({type: 'blocked', reason: 'x', needed: 'y', externalChecks: []})).toThrow();
});

it('identifies outputs across results, and an item view without checks still parses', () => {
  // Two commits are two outputs, even on one branch, and even when their first 7 characters match.
  expect(outputIdentity(commit)).not.toBe(outputIdentity({...commit, commit: '1234567'}));
  expect(outputIdentity(commit)).toBe(outputIdentity({...commit, repository: 'Example/Fair', commit: 'ABCDEF1234567890'}));
  const two = 'abcdef1' + '2'.repeat(33), three = 'abcdef1' + '3'.repeat(33);
  expect(outputIdentity({...commit, commit: two})).not.toBe(outputIdentity({...commit, commit: three}));
  expect(outputIdentity({kind: 'branch', repository: 'Example/Fair', branch: 'flyers'})).toBe(outputIdentity({kind: 'branch', repository: 'example/fair', branch: 'flyers'}));
  // Commits match by full id only: a shortened id is never the same output as the full one.
  expect(outputIdentity({...commit, commit: 'abcdef1'})).not.toBe(outputIdentity(commit));
  expect(fullCommitId(two)).toBe(two);
  expect(fullCommitId('ABCDEF1' + '2'.repeat(33))).toBe(two);
  expect(fullCommitId('abcdef1')).toBeNull();
  expect(fullCommitId('a'.repeat(64))).toBe('a'.repeat(64));
  expect(fullCommitId('a'.repeat(41))).toBeNull();
  expect(fullCommitId(undefined)).toBeNull();
  const now = new Date().toISOString();
  const view = WorkItemView.parse({id: '00000000-0000-4000-8000-000000000001', roomId: '00000000-0000-4000-8000-000000000002', title: 'T', brief: 'B', acceptance: [], playbook: 'make_and_review', playbookVersion: 1,
    makerId: null, reviewerIds: [], planFirst: false, finishInstruction: null, limits: {}, state: 'working', stage: 'make', round: 1, paused: false, pending: null, used: {turns: 0, seconds: 0, costUsd: 0},
    currentParticipantId: null, lastResult: null, createdAt: now, updatedAt: now});
  expect(view.externalChecks).toEqual([]);
  expect(view.externalChecksHidden).toBe(0);
  expect(view.externalChecksHiddenCurrent).toBe(0);
});

it('cleans agent text for the room', () => {
  expect(publicText('Token: ghp_abcdefghijklmnop failed in /var/tmp/x.log\nline', 500)).toBe('Token: [redacted] failed in [local path] line');
  expect(publicWorkSummary('   ')).toBe('Progress updated.');
  expect(publicText('a'.repeat(600), 500)).toHaveLength(500);
});

it('gives a connector that does not know not_applicable a check that could not be read', () => {
  const result = TurnResult.parse({type: 'ready_for_review', summary: 'Merged.', outputs: [pr], externalChecks: [check(), check({name: 'preflight', status: 'not_applicable',
    applicability: {workflow: '.github/workflows/checks.yml', blob: 'd'.repeat(40), job: 'preflight', runsFor: ['pull_request']}})]});
  const older = withoutApplicability(result);
  expect(older).toMatchObject({externalChecks: [{status: 'passing'}, {name: 'preflight', status: 'unavailable', summary: 'Its system does not run it for this commit.'}]});
  expect(JSON.stringify(older)).not.toContain('applicability');
});
