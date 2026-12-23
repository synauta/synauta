// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const CLA_CONTEXT = 'CLA / contributor gate';
export function validatePolicy(policy) {
  if (policy?.schemaVersion !== 1 || policy.repository !== 'synauta/synauta' ||
      policy.mode !== 'external-contributions-blocked' || policy.agreementReview !== 'pending' ||
      !Number.isSafeInteger(policy.owner?.id) || policy.owner.id <= 0 ||
      !/^[a-zA-Z0-9-]+$/.test(policy.owner?.login ?? ''))
    throw new Error('Unsupported CLA policy; external signatures are not enabled');
}
export function evaluateCla(policy, pull, commits) {
  validatePolicy(policy);
  const blocked = description => ({state: 'failure', description});
  const isOwner = account => account?.id === policy.owner.id && account?.login === policy.owner.login;
  if (pull?.base?.repo?.full_name !== policy.repository || !['main', 'next'].includes(pull.base.ref))
    return blocked('CLA gate: repository or base branch mismatch');
  if (!isOwner(pull.user)) return blocked('External contributions blocked: CLA agreement review is pending');
  if (!Number.isSafeInteger(pull.commits) || pull.commits < 1 || pull.commits > 250 ||
      !Array.isArray(commits) || commits.length !== pull.commits ||
      new Set(commits.map(commit => commit.sha)).size !== commits.length ||
      commits.at(-1)?.sha !== pull.head?.sha)
    return blocked('CLA gate: complete commit attribution could not be verified');
  for (const commit of commits) {
    if (!/^[a-f0-9]{40}$/.test(commit.sha) || !isOwner(commit.author))
      return blocked('External or unattributed commit author requires a reviewed CLA');
    // GitHub's verified web editor/merge committer is not a contribution author.
    const webCommitter = commit.committer?.id === 19864447 && commit.committer?.login === 'web-flow' && commit.commit?.verification?.verified === true;
    if (!isOwner(commit.committer) && !webCommitter)
      return blocked('External or unattributed committer requires review');
    if (typeof commit.commit?.message !== 'string' || /^\s*co-authored-by\s*:/im.test(commit.commit.message))
      return blocked('Co-authored or missing attribution requires a reviewed CLA');
  }
  return {state: 'success', description: 'Owner-only contribution verified; no external CLA signature claimed'};
}

export async function auditPullRequest(api, policy, number, expectedHead, report = false, targetUrl) {
  validatePolicy(policy);
  if (!Number.isSafeInteger(number) || number < 1 || !/^[a-f0-9]{40}$/.test(expectedHead ?? ''))
    throw new Error('Invalid pull request or expected revision');
  const endpoint = `repos/${policy.repository}/pulls/${number}`;
  const head = expectedHead;
  const statusPath = `repos/${policy.repository}/statuses/${head}`;
  const status = async result => {
    if (report) await api(statusPath, 'POST', {context: CLA_CONTEXT, ...result, ...(targetUrl ? {target_url: targetUrl} : {})});
  };
  await status({state: 'pending', description: 'Checking PR and complete commit attribution against CLA policy'});
  try {
    const pull = await api(endpoint);
    if (pull.head?.sha !== head) throw new Error('Pull request head changed; rerun the CLA gate');
    const commits = [];
    if (Number.isSafeInteger(pull.commits) && pull.commits >= 1 && pull.commits <= 250) {
      for (let page = 1; page <= Math.ceil(pull.commits / 100); page++) {
        const batch = await api(`${endpoint}/commits?per_page=100&page=${page}`);
        if (!Array.isArray(batch)) throw new Error('Commit attribution lookup failed');
        commits.push(...batch);
      }
    }
    const result = evaluateCla(policy, pull, commits);
    const current = await api(endpoint);
    if (current.head?.sha !== head || current.commits !== pull.commits || current.user?.id !== pull.user?.id)
      throw new Error('Pull request changed during CLA evaluation');
    await status(result);
    return {...result, head, commits: commits.length};
  } catch {
    await status({state: 'failure', description: 'CLA evaluation incomplete; retry after resolving the error'});
    throw new Error('CLA evaluation incomplete; no contribution accepted');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    const flags = {};
    while (args.length) {
      const arg = args.shift();
      if (!['--pr', '--expected-head', '--report'].includes(arg) || arg in flags) throw new Error('Invalid CLA check arguments');
      flags[arg] = arg === '--report' ? true : args.shift();
    }
    if (!/^[1-9][0-9]*$/.test(flags['--pr'] ?? '')) throw new Error('A pull request number is required');
    if (!/^[a-f0-9]{40}$/.test(flags['--expected-head'] ?? '')) throw new Error('An exact expected head revision is required');
    const policy = JSON.parse(readFileSync(new URL('../.github/cla-policy.json', import.meta.url), 'utf8'));
    if (process.env.GITHUB_REPOSITORY && process.env.GITHUB_REPOSITORY !== policy.repository) throw new Error('Unexpected repository');
    // gh consumes ambient CLI/Actions credentials; no credential is read or printed here.
    const api = async (path, method = 'GET', body) => JSON.parse(execFileSync('gh', [
      'api', '--method', method, path, ...(body ? ['--input', '-'] : []),
    ], {input: body ? JSON.stringify(body) : undefined, encoding: 'utf8', timeout: 30000, stdio: ['pipe', 'pipe', 'pipe']}));
    const target = process.env.GITHUB_RUN_ID ? `https://github.com/${policy.repository}/actions/runs/${process.env.GITHUB_RUN_ID}` : undefined;
    const result = await auditPullRequest(api, policy, Number(flags['--pr']), flags['--expected-head'], flags['--report'] === true, target);
    console.log(JSON.stringify(result));
    if (result.state !== 'success') process.exitCode = 1;
  } catch (error) {
    console.error(error.message.startsWith('Command failed') ? 'CLA API request failed; no contribution accepted' : error.message);
    process.exitCode = 1;
  }
}
