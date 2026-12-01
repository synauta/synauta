import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, writeFile, rm, symlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { checkRunner } from '../src/main.js';
import { isDirectEntry } from '../src/entry.js';
const dirs: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'synauta-config-'));
  dirs.push(root);
  await writeFile(join(root, 'credential'), 'a'.repeat(64), { mode: 0o600 });
  const config = {
    server: 'https://example.invalid',
    credentialFile: './credential',
    stateDirectory: './state',
    instances: [
      { id: randomUUID(), adapter: 'openai-compatible', model: 'synthetic', baseUrl:'https://example.invalid/v1' },
    ],
    repositories: {},
  };
  const path = join(root, 'config.json');
  await writeFile(path, JSON.stringify(config), { mode: 0o600 });
  return { root, path, config };
}
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    dirs.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
it('checks private configuration offline, resolves relative credentials, and enforces server overrides', async () => {
  const { root, path } = await fixture();
  const network = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('No network permitted'));
  expect(checkRunner(path)).toEqual({
    valid: true,
    instances: 1,
    repositoryBindings: 0,
  });
  expect(checkRunner(path, 'http://127.0.0.1:9000').valid).toBe(true);
  for (const endpoint of [
    'http://remote.invalid',
    'https://user:password@example.invalid',
    'https://example.invalid/extra',
  ])
    expect(() => checkRunner(path, endpoint)).toThrow(
      'Runner setup is invalid',
    );
  expect(network).not.toHaveBeenCalled();
  expect(existsSync(join(root, 'state'))).toBe(false);
});
it('does not print malformed private configuration and rejects duplicate instance IDs', async () => {
  const { path, config } = await fixture();
  await writeFile(path, 'private-synthetic-content');
  try {
    checkRunner(path);
    throw new Error('Expected rejection');
  } catch (error) {
    expect(String(error)).not.toContain('private-synthetic-content');
    expect(String(error)).toContain('Runner setup is invalid');
  }
  await writeFile(
    path,
    JSON.stringify({
      ...config,
      instances: [config.instances[0], config.instances[0]],
    }),
  );
  expect(() => checkRunner(path)).toThrow('Runner setup is invalid');
});
it('recognizes direct execution through bin symlinks without executing imported modules', async () => {
  const { root } = await fixture();
  const target = join(root, 'entry.js');
  const link = join(root, 'bin');
  await writeFile(target, '');
  await symlink(target, link);
  expect(isDirectEntry(pathToFileURL(target).href, link)).toBe(true);
  expect(isDirectEntry(pathToFileURL(target).href, join(root, 'missing'))).toBe(
    false,
  );
  expect(isDirectEntry(import.meta.url, target)).toBe(false);
});

it('rejects missing model endpoints and incomplete or unreadable Access credentials', async () => {
  const { root, path, config } = await fixture();
  const bad = [
    {
      ...config,
      instances: config.instances.map(({id,adapter,model})=>({id,adapter,model})),
    },
    { ...config, accessClientIdFile: './missing' },
    {
      ...config,
      accessClientIdFile: './missing',
      accessClientSecretFile: './missing',
    },
  ];
  for (const value of bad) {
    await writeFile(path, JSON.stringify(value));
    expect(() => checkRunner(path)).toThrow('Runner setup is invalid');
  }
  await writeFile(join(root, 'access-id'), 'synthetic-client', { mode: 0o600 });
  await writeFile(join(root, 'access-secret'), 'synthetic-secret', {
    mode: 0o600,
  });
  await writeFile(
    path,
    JSON.stringify({
      ...config,
      accessClientIdFile: './access-id',
      accessClientSecretFile: './access-secret',
    }),
  );
  expect(checkRunner(path).valid).toBe(true);
});
