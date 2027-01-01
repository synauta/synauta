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

const sensitive = (part:string) => /(secret|token|passwd|password|credential|private|id_rsa|id_ed|id_ecdsa|id_dsa|sign[-_]?in|service[-_]account|netrc|cookie|npmrc|^(mcp|opencode|claude)\.jsonc?$|\.(pem|p12|pfx|env|key)$|^env(\.|$))/i.test(part);
/** Whether a path in the copy says that it holds sign-in data, or lies in a hidden folder. The one name rule, for direct reads and changes, searches and git. Only `.github` at the root of the copy is an ordinary folder. */
export const protectedName = (path:string) => path.split('/').some(part=>sensitive(part.replace(/^\./,''))) ||
  /(^(?!\.github\/)|\/)\.[^/]+\//.test(path) || /(login|auth(?!or)|session|key)[\w-]*(\.(json|ya?ml|toml|txt|ini))?$/i.test(path);
function ordinary(root:string,path:string) {
  const parts = path.slice(root.length+1).split(sep);
  return path.startsWith(root+sep) && !protectedName(parts.join('/')) &&
    parts.every((part,n)=>(!n && part==='.github') || /^[a-z0-9_][a-z0-9_.-]*$/i.test(part) && !part.endsWith('.'));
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
