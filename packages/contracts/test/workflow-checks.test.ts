// SPDX-License-Identifier: Apache-2.0
// check-applicability: whether the workflows of a commit show that a check runs only for pull requests.
import { expect, it } from 'vitest';
import { pullRequestJob } from '@synauta/contracts';

const file = (text: string, path = '.github/workflows/ci.yml') => ({path, blob: 'd'.repeat(40), text});
const flow = (on: string, job: string, name = 'CI') => `name: ${name}\non: ${on}\njobs:\n  ${job}\n`;
const read = (text: string, name = 'preflight') => pullRequestJob([file(text)], name);
const ALL = '{push: {branches: [main]}, pull_request: , workflow_dispatch: }';

it('shows a job whose workflow, or whose own condition, is only for pull requests', () => {
  const shown = {workflow: '.github/workflows/ci.yml', blob: 'd'.repeat(40), job: 'preflight', runsFor: ['pull_request']};
  for (const text of [
    flow('pull_request', 'preflight: {}'), flow('[pull_request]', 'preflight: {}'), flow('{pull_request: {branches: [next]}}', 'preflight: {}'),
    flow(ALL, "preflight: {if: github.event_name == 'pull_request'}"),
    flow(ALL, "preflight: {if: \"${{ github.event_name == 'pull_request' && github.actor != 'bot' }}\"}"),
  ]) expect(read(text)).toEqual({applicability: shown});
  expect(read(flow('[pull_request, pull_request_target]', 'preflight: {}'), 'CI / Preflight')).toMatchObject({applicability: {runsFor: ['pull_request', 'pull_request_target']}});
  expect(read(flow('pull_request', 'test: {name: "Test (${{ matrix.os }})", strategy: {matrix: {os: [a]}}}'), 'CI / test (a)')).toMatchObject({applicability: {job: 'Test (${{ matrix.os }})'}});
  expect(read(flow('pull_request', 'test: {strategy: {matrix: {os: [a]}}}'), 'test (a)')).toHaveProperty('applicability');
});

it('leaves open whatever does not show it for certain', () => {
  for (const [text, reason] of [
    [flow('[push, pull_request]', 'preflight: {}'), 'runs for push, pull_request'],
    [flow('push', 'preflight: {}'), 'runs for push'],
    [flow('merge_group', 'preflight: {}'), 'runs for merge_group'],
    // A filter on branches is not worked out.
    [flow(ALL, 'preflight: {}'), 'not limited'],
    [flow('push', "preflight: {if: github.event_name == 'pull_request'}"), 'no known event'],
    [flow(ALL, "preflight: {if: github.event_name != 'pull_request'}"), 'not limited'],
    [flow(ALL, "preflight: {if: github.event_name == 'pull_request' || github.event_name == 'push'}"), 'not limited'],
    [flow(ALL, "preflight: {if: github.event_name == 'pull_request' || always()}"), 'not limited'],
    [flow(ALL, "preflight: {if: \"!(github.ref == 'x' && github.event_name == 'pull_request' && true)\"}"), 'not limited'],
    [flow('pull_request', 'other: {}'), 'no workflow'],
    [flow('pull_request', 'preflight-2: {}'), 'no workflow'],
    [flow('pull_request', 'preflight: {uses: ./.github/workflows/called.yml}'), 'calls another workflow'],
    ['on: [pull_request\njobs: {', 'could not be read'],
  ] as const) expect(read(text), text).toEqual({problem: expect.stringContaining(reason)});
  expect(read(flow('pull_request', 'preflight: {uses: ./.github/workflows/called.yml}'), 'preflight / inner')).toEqual({problem: expect.stringContaining('calls another workflow')});
  // Another workflow with a job of that name may be the check.
  const two = [file(flow('pull_request', 'preflight: {}')), file(flow('push', 'preflight: {}', 'Other'), '.github/workflows/other.yml')];
  expect(pullRequestJob(two, 'preflight')).toEqual({problem: expect.stringContaining('several jobs')});
  expect(pullRequestJob(two, 'CI / preflight')).toHaveProperty('applicability');
});

it('requires an unambiguous manual event for a release job on a PR', () => {
  const job = "release:\n    if: github.event_name == 'workflow_dispatch' && inputs.publish && github.ref == 'refs/heads/main'";
  const excluded = (text:string) => pullRequestJob([file(text)], 'release', 'pull_request');
  expect(excluded(flow(ALL,job))).toMatchObject({applicability:{excludedEvent:'pull_request',runsFor:['workflow_dispatch']}});
  expect(excluded(flow(ALL,job + " || github.event_name == 'pull_request'"))).toHaveProperty('problem');
  expect(excluded(flow(ALL,'release: {}'))).toHaveProperty('problem');
  expect(excluded(flow('workflow_dispatch','release: {}'))).toHaveProperty('applicability');
});

it('distinguishes an explicit status on the PR head from an opaque script or a different target', () => {
  const post = "await github.rest.repos.createCommitStatus({owner: context.repo.owner, repo: context.repo.repo, sha: context.payload.pull_request.head.sha, context: 'Contributor status', state: 'success'});";
  const job = (script:string) => 'policy:\n    steps:\n      - uses: actions/github-script@v7\n        with:\n          script: |\n            ' + script;
  const result = (body:string, on='pull_request') => read(flow(on,body),'Contributor status');
  expect(result(job(post))).toMatchObject({applicability:{job:'policy',statusContext:'Contributor status',runsFor:['pull_request']}});
  expect(result('policy:\n    steps:\n      - run: node scripts/report.mjs --report')).toHaveProperty('problem');
  expect(result(job(post.replace('context.payload.pull_request.head.sha','context.sha')))).toHaveProperty('problem');
  expect(result(job(post),'[pull_request, push]')).toHaveProperty('problem');
  expect(result(job('// ' + post))).toHaveProperty('problem');
});
