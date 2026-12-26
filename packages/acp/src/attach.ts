// SPDX-License-Identifier: AGPL-3.0-only
// Files an agent shares with the room by path (P4), such as a screenshot its browser tool saved. Only from
// the agent's working folder and the folders the local operator allowed, never from the connection's state
// or a browser profile, and within the room's attachment limits.
import { open, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, isAbsolute, resolve, sep } from 'node:path';

export type AttachScope = {
  /** Relative paths resolve here. */
  cwd: string;
  /** Files must lie inside one of these folders. */
  roots: string[];
  /** Never read from inside these folders, even within a root. */
  denied: string[];
};
export class AttachError extends Error {}

async function real(path: string) { try { return await realpath(path); } catch { return null; } }
const inside = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/** Where a path the agent named really leads, when the agent may share from there. */
export async function sharedPath(path: string, scope: AttachScope): Promise<string> {
  if (!path || path.includes('\0')) throw new AttachError('give the path of a file');
  const target = await real(isAbsolute(path) ? path : resolve(scope.cwd, path));
  if (!target) throw new AttachError('no file at that path');
  const roots = (await Promise.all(scope.roots.map(real))).filter((r): r is string => Boolean(r));
  const denied = (await Promise.all(scope.denied.map(real))).filter((r): r is string => Boolean(r));
  if (!roots.some(root => inside(target, root))) throw new AttachError('the file is outside the folders this agent may share from: its working folder and the folders its owner allowed');
  if (denied.some(dir => inside(target, dir))) throw new AttachError('files in the connection\'s private state or a browser profile are never shared');
  return target;
}
/** Reads a file the agent named, or explains in one line why it cannot be shared. */
export async function readAttachable(path: string, scope: AttachScope, maxBytes: number): Promise<{name: string; bytes: Buffer}> {
  const target = await sharedPath(path, scope);
  // The resolved file is opened without following links, so a swapped-in link cannot redirect the read.
  let handle;
  try { handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0)); }
  catch { throw new AttachError('the file cannot be opened'); }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new AttachError('only regular files can be shared');
    if (info.size > maxBytes) throw new AttachError(`the file is larger than ${Math.floor(maxBytes / 1024 / 1024)} MB`);
    const bytes = await handle.readFile();
    if (bytes.length > maxBytes) throw new AttachError(`the file is larger than ${Math.floor(maxBytes / 1024 / 1024)} MB`);
    return {name: basename(target), bytes};
  } finally { await handle.close(); }
}

/**
 * Where an agent may share files from, for one working folder (P4): that folder and the folders its local operator
 * listed. Browser settings never add a folder; every browser profile they configure is excluded.
 */
export function attachScope(agent: {cwd: string; attachDirectories?: string[] | undefined}, connection: {stateDirectory: string; credentialFile: string}, profiles: string[]): AttachScope {
  return {cwd: agent.cwd, roots: [agent.cwd, ...agent.attachDirectories ?? []], denied: [connection.stateDirectory, connection.credentialFile, ...profiles]};
}
