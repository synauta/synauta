import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
export interface RepositorySnapshot {
  revision: string;
  files: Record<string, string>;
}
const excluded =
  /(^|\/)(?:\.git|\.env(?:\..*)?|\.local|secrets|node_modules|\.claude|\.codex)(\/|$)|\.(?:pem|key|p12)$/i;
export async function snapshotRepository(
  path: string,
): Promise<RepositorySnapshot> {
  const options = {
    cwd: path,
    env: {
      PATH: '/usr/bin:/bin',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_NO_LAZY_FETCH: '1',
    },
    maxBuffer: 8 * 1024 * 1024,
  };
  const git = (args: string[]) =>
    exec(
      '/usr/bin/git',
      [
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'protocol.allow=never',
        ...args,
      ],
      options,
    );
  const revision = (
    await git(['rev-parse', '--verify', 'HEAD^{commit}'])
  ).stdout.trim();
  if (!/^[a-f0-9]{40,64}$/.test(revision))
    throw new Error('Invalid repository revision');
  const entries = (await git(['ls-tree', '-rz', revision])).stdout
    .split('\0')
    .filter(Boolean);
  const files: Record<string, string> = {};
  let bytes = 0;
  for (const entry of entries) {
    const match = /^(\d+) blob ([a-f0-9]+)\t(.+)$/.exec(entry);
    if (!match || !['100644', '100755'].includes(match[1]!)) continue;
    const name = match[3]!;
    if (
      excluded.test(name) ||
      name.startsWith('/') ||
      name.split('/').some((s) => s === '..') ||
      Object.keys(files).length >= 2000
    )
      continue;
    const content = (await git(['cat-file', 'blob', match[2]!])).stdout;
    if (content.includes('\0') || Buffer.byteLength(content) > 512 * 1024)
      continue;
    bytes += Buffer.byteLength(content);
    if (bytes > 16 * 1024 * 1024)
      throw new Error('Repository snapshot exceeds limit');
    files[name] = content;
  }
  return { revision, files };
}
export function readSnapshotFile(
  snapshot: RepositorySnapshot,
  path: string,
  offset = 0,
  limit = 200,
) {
  if (
    !Object.hasOwn(snapshot.files, path) ||
    path.startsWith('/') ||
    path.split('/').some((s) => s === '..') ||
    excluded.test(path)
  )
    throw new Error('File is outside the readable snapshot');
  if (
    !Number.isInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 400
  )
    throw new Error('Invalid line range');
  return snapshot.files[path]!.split('\n')
    .slice(offset, offset + limit)
    .map((line, i) => `${offset + i + 1}: ${line}`)
    .join('\n')
    .slice(0, 32000);
}
