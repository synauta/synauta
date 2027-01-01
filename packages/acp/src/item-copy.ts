// SPDX-License-Identifier: AGPL-3.0-only
import {lstat, realpath} from 'node:fs/promises';
import {basename, dirname, join, sep} from 'node:path';

export type Copy = {root: string; identity: string; binding: string; item: string};
export async function directory(path: string) {
  const stat = await lstat(path, {bigint: true});
  if (!stat.isDirectory() || await realpath(path) !== path) throw new Error('Item directory changed');
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}
export async function current(copy: Copy) {
  return await directory(copy.root) === copy.identity;
}

/** A name that says it holds sign-in data or a key. */
export const sensitive = (part:string) => /(secret|token|passwd|password|credential|private|id_rsa|id_ed|id_ecdsa|id_dsa|sign[-_]?in|service[-_]account|netrc|cookie|npmrc|^(mcp|opencode|claude)\.jsonc?$|\.(pem|p12|pfx|env|key)$|^env(\.|$))/i.test(part);
function ordinary(root:string,path:string) {
  return path.startsWith(root+sep) && path.slice(root.length+1).split(sep).every(part=>
    /^[a-z0-9_][a-z0-9_.-]*$/i.test(part) && !part.endsWith('.') &&
    !sensitive(part) &&
    (!/(login|auth|session|key|settings|config|profile)/i.test(part) || /\.(tsx?|jsx?|py|rs|go)$/i.test(part)));
}

// Check both names, including a new file's existing parent. A dangling link is not a new file.
export async function ordinaryPath(copy: Copy, path: string, create: boolean) {
  if (!ordinary(copy.root,path)) return false;
  const entry = await lstat(path).catch(error=>{if(error.code!=='ENOENT') throw error;});
  if (!entry) return create && ordinary(copy.root,join(await realpath(dirname(path)),basename(path)));
  const resolved = await realpath(path);
  const info = await lstat(resolved);
  return ordinary(copy.root,resolved) && info.isFile() && info.nlink===1;
}
