// SPDX-License-Identifier: AGPL-3.0-only
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';
import {lstat, open, realpath} from 'node:fs/promises';
import {join} from 'node:path';

export type Copy = {root: string; identity: string; binding: string; item: string};
export async function directory(path: string) {
  const stat = await lstat(path, {bigint: true});
  if (!stat.isDirectory() || await realpath(path) !== path) throw new Error('Item directory changed');
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}
export async function current(copy: Copy) {
  return await directory(copy.root) === copy.identity;
}

/** Conservative subset. The program must independently bind the operation through use.
 * We never open file contents, follow symlinks or treat non-regular files as ordinary. */
export async function ordinaryPath(copy: Copy, path: string, create: boolean) {
  const parts = path.split('/');
  if (!parts.every(p => /^[a-z0-9_][a-z0-9_.-]*$/i.test(p) &&
    !/(secret|token|passwd|password|credential|login|auth|session|private|key|id_rsa|id_ed|id_ecdsa|service[-_]account|netrc|^(mcp|opencode)\.json$|settings|config|profile|cookie|\.(pem|p12|pfx|env)$|^env(\.|$))/i.test(p))) return false;
  let file = copy.root;
  for (const [index,part] of parts.entries()) {
    file = join(file,part);
    const last = index === parts.length-1;
    try {
      const info = await lstat(file);
      if (last ? !info.isFile() || info.nlink !== 1 : !info.isDirectory()) return false;
    } catch (error) { return create && last && (error as NodeJS.ErrnoException).code === 'ENOENT'; }
  }
  return true;
}

/** Match the whole manifest, including pre/post scripts, to the one pinned by the program. */
export async function sameManifest(copy:Copy, digest:string) {
  if (!await ordinaryPath(copy,'package.json',false)) return false;
  const file = await open(join(copy.root,'package.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const before = await file.stat();
    if (!before.isFile() || before.nlink!==1 || before.size>1024*1024 || !await current(copy)) return false;
    const hash = createHash('sha256').update(await file.readFile()).digest('hex');
    const after = await lstat(join(copy.root,'package.json'));
    return hash===digest && after.dev===before.dev && after.ino===before.ino && after.nlink===1;
  } finally {await file.close();}
}
