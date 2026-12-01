import { createECDH } from 'node:crypto';
import { mkdir, writeFile, lstat, rmdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';

try {
  const {values} = parseArgs({options: {subject: {type: 'string'}, directory: {type: 'string', default: '.local/push'}}});
  if (!values.subject) throw new Error('Subject required');
  const subject = new URL(values.subject);
  if (!['mailto:', 'https:'].includes(subject.protocol) || subject.username || subject.password || subject.search || subject.hash || !subject.pathname || /\s/.test(values.subject)) throw new Error('Invalid subject');
  const directory = resolve(values.directory);
  await mkdir(dirname(directory), {recursive: true, mode: 0o700});
  // Compose may have created an empty mount directory, possibly owned by root.
  // Removing only an empty real directory preserves every existing key/config and rejects symlinks.
  try {
    if (!(await lstat(directory)).isDirectory()) throw new Error('Directory required');
    await rmdir(directory);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  await mkdir(directory, {mode: 0o700});
  const key = createECDH('prime256v1'); key.generateKeys();
  await writeFile(resolve(directory, 'private-key'), key.getPrivateKey().toString('base64url') + '\n', {flag: 'wx', mode: 0o600});
  await writeFile(resolve(directory, 'push.json'), JSON.stringify({subject: values.subject, publicKey: key.getPublicKey().toString('base64url'), privateKeyFile: 'private-key'}, null, 2) + '\n', {flag: 'wx', mode: 0o600});
  console.info('Push configuration created. Preserve these private files across deployments.');
} catch {
  console.error('Push setup failed. Supply --subject with a public HTTPS contact URL or mailto address and --directory with a new or empty private directory. Existing files were not overwritten.');
  process.exitCode = 1;
}
