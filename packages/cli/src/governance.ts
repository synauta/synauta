// SPDX-License-Identifier: AGPL-3.0-only
import { constants } from 'node:fs';
import { open, lstat, readdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { GOVERNANCE_LIMITS, validateGovernanceFiles, type GovernanceValidation } from '@synauta/contracts';

/** Local inspection, not a sandbox against a hostile process rewriting the checkout. */
export async function validateGovernanceDirectory(directory: string): Promise<GovernanceValidation> {
  const root = resolve(directory);
  try {
    const rootStat = await lstat(root), goalsStat = await lstat(join(root, 'goals'));
    const canonicalRoot = await realpath(root), canonicalGoals = await realpath(join(root,'goals'));
    if (!rootStat.isDirectory() || !goalsStat.isDirectory() || canonicalGoals !== join(canonicalRoot,'goals')) throw new Error();
    const stable = async () => {
      const currentRoot = await lstat(root), currentGoals = await lstat(join(root,'goals'));
      if (!currentRoot.isDirectory() || !currentGoals.isDirectory() || currentRoot.dev !== rootStat.dev || currentRoot.ino !== rootStat.ino || currentGoals.dev !== goalsStat.dev || currentGoals.ino !== goalsStat.ino || await realpath(root) !== canonicalRoot || await realpath(join(root,'goals')) !== canonicalGoals) throw new Error();
    };
    const entries = await readdir(join(root, 'goals'), { withFileTypes: true });
    if (entries.length > 100 || entries.some(entry => !entry.isFile() || !/^[a-z][a-z0-9_.-]{0,79}\.yaml$/.test(entry.name))) throw new Error();
    const names = ['charter.yaml', 'policies.yaml', 'roles.yaml', ...entries.map(entry => `goals/${entry.name}`)];
    const files: Record<string, string> = Object.create(null) as Record<string, string>;
    let bytes = 0;
    for (const name of names) {
      await stable();
      const file = await open(join(root, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > GOVERNANCE_LIMITS.fileBytes) throw new Error();
        // Read at most the bound even if a file grows after stat.
        const buffer = Buffer.alloc(GOVERNANCE_LIMITS.fileBytes + 1);
        const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
        bytes += bytesRead;
        if (bytesRead > GOVERNANCE_LIMITS.fileBytes || bytes > GOVERNANCE_LIMITS.bundleBytes) throw new Error();
        files[name] = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead));
      } finally { await file.close(); }
      await stable();
    }
    return validateGovernanceFiles(files);
  } catch {
    return { ok: false, issues: [{ file: 'governance', path: '', message: 'Cannot read governance: require regular UTF-8 files, charter.yaml, policies.yaml, roles.yaml and a goals directory within size limits; symlinks are not allowed' }] };
  }
}
