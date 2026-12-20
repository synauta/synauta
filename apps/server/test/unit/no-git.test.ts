// SPDX-License-Identifier: AGPL-3.0-only
// Q2: Synauta coordinates and records a finish; it never runs Git or holds repository credentials. The agent
// integrates with its own tools. This guards the server and the shared contracts against starting processes,
// using a Git client or storing credentials with a finish.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { FinishIntegration, FinishTarget } from '@synauta/contracts';

const sources = (dir: string): string[] => readdirSync(dir, {withFileTypes: true}).flatMap(e => e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []);

it('starts no processes and uses no Git client in the server or the contracts', () => {
  const files = [...sources('apps/server/src'), ...sources('packages/contracts/src')];
  expect(files.length).toBeGreaterThan(10);
  const offending = files.filter(f => /from\s+['"](?:node:)?(?:child_process|simple-git|isomorphic-git|nodegit|@octokit\/[^'"]*|octokit)['"]|require\(\s*['"](?:node:)?child_process['"]/.test(readFileSync(f, 'utf8')));
  expect(offending).toEqual([]);
});

it('keeps finish targets and integrations to names and ids, with no place for credentials', () => {
  expect(Object.keys(FinishTarget.parse({kind: 'repository', repository: 'example/fair', branch: 'next'})).sort()).toEqual(['branch', 'kind', 'repository']);
  expect(FinishTarget.safeParse({kind: 'repository', repository: 'example/fair', branch: 'next', token: 'secret'}).success).toBe(false);
  expect(FinishTarget.safeParse({kind: 'repository', repository: 'https://user:secret@example.com/fair.git', branch: 'next'}).success).toBe(false);
  const integration = {target: {kind: 'repository', repository: 'example/fair', branch: 'next'}, sourceBranch: 'work/fair', sourceRevision: 'a'.repeat(40), integratedRevision: 'c'.repeat(40), method: 'merge'};
  expect(FinishIntegration.safeParse(integration).success).toBe(true);
  expect(FinishIntegration.safeParse({...integration, credentials: 'secret'}).success).toBe(false);
});
