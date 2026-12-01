import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { realpath, writeFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
const exec = promisify(execFile);
const quoted = (text: string) => JSON.stringify(text);
export async function sandboxProfile(
  directory: string,
  readPaths: string[],
  writePaths: string[],
) {
  if (process.platform !== 'darwin')
    throw new Error('Repository agents require the verified macOS sandbox');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const canonical = async (paths: string[]) =>
    Promise.all(paths.map((p) => realpath(p)));
  const reads = await canonical(readPaths);
  const writes = await canonical(writePaths);
  const profile = `(version 1)\n(deny default)\n(import "dyld-support.sb")\n(allow syscall* mach-bootstrap)\n(allow process-fork process-exec process-info*)\n(allow signal (target same-sandbox))\n(allow sysctl-read mach-lookup file-read-metadata)\n(allow ipc-posix-shm-read* (ipc-posix-name-prefix "apple.cfprefs."))\n(allow file-map-executable)\n(allow network-outbound)\n(allow file-read* (literal "/") ${['/System', '/usr', '/bin', '/sbin', '/Library', '/private/etc', '/private/var/db', '/dev', ...reads, ...writes].map((p) => `(subpath ${quoted(p)})`).join(' ')})\n(allow file-write* (literal "/dev/null") ${writes.map((p) => `(subpath ${quoted(p)})`).join(' ')})\n`;
  const path = join(directory, 'sandbox.sb');
  await writeFile(path, profile, { mode: 0o600 });
  return path;
}
export async function verifySandbox(directory: string, profile: string) {
  const protectedPath = join(directory, 'protected-check');
  await writeFile(protectedPath, 'unchanged', { mode: 0o600 });
  const script =
    'try { require("fs").writeFileSync(process.argv[1], "changed"); process.exit(42); } catch { process.exit(0); }';
  await exec(
    '/usr/bin/sandbox-exec',
    ['-f', profile, process.execPath, '-e', script, protectedPath],
    {
      cwd: directory,
      env: { PATH: dirname(process.execPath) },
      timeout: 10000,
    },
  );
  if ((await readFile(protectedPath, 'utf8')) !== 'unchanged')
    throw new Error('Read-only sandbox verification failed');
}
export function shellQuote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}
