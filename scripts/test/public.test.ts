// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('blocks force-added environment files and secret patterns without logging their contents', () => {
  const dir = mkdtempSync(join(tmpdir(), 'synauta-public-'));
  const checker = fileURLToPath(new URL('../check-public.mjs', import.meta.url));
  const run = () => spawnSync(process.execPath, [checker], {cwd: dir, encoding: 'utf8'});
  try {
    execFileSync('git', ['init', '--quiet'], {cwd: dir});
    writeFileSync(join(dir, '.env.example'), 'PORT=18790\n');
    expect(run().status).toBe(0);
    writeFileSync(join(dir, '.gitignore'), '.env\n');
    writeFileSync(join(dir, '.env'), 'SYNTHETIC_VALUE=private-local-example\n');
    expect(run().status).toBe(0);
    execFileSync('git', ['add', '--force', '.env'], {cwd: dir});
    const blocked = run();
    expect(blocked.status).toBe(1);
    expect(blocked.stderr).toContain('disallowed path');
    expect(blocked.stderr).not.toContain('private-local-example');
    execFileSync('git', ['rm', '--cached', '.env'], {cwd: dir});
    const fake = ['ghp', '_', 'x'.repeat(36)].join('');
    writeFileSync(join(dir, 'example.txt'), fake);
    const token = run();
    expect(token.status).toBe(1);
    expect(token.stderr).toContain('provider token');
    expect(token.stderr).not.toContain(fake);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
