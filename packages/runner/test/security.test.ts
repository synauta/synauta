import { OutputRedactor } from '../src/privacy.js';
import { nativeContext } from '../src/native-context.js';
import type { RemoteWork } from '@synauta/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { repositoryTools } from '../src/repository-tools.js';
import { readSnapshotFile } from '../src/repository.js';
import { sandboxProfile, verifySandbox } from '../src/sandbox.js';
const exec = promisify(execFile);
const dirs: string[] = [];
async function temp() {
  const path = await mkdtemp(join(tmpdir(), 'synauta-security-'));
  dirs.push(path);
  return path;
}
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
describe('repository access is a fixed read-only capability', () => {
  it('allows only snapshot entries and rejects traversal, secrets, absolute paths and prototype keys', () => {
    const snapshot = {
      revision: 'a'.repeat(40),
      files: { 'README.md': 'alpha\nbeta', '.env': 'synthetic-secret' },
    };
    expect(readSnapshotFile(snapshot, 'README.md', 1, 1)).toBe('2: beta');
    for (const name of ['../secret', '/etc/passwd', '.env', '__proto__'])
      expect(() => readSnapshotFile(snapshot, name)).toThrow();
  });
  it('exposes no write, shell, commit, push or external tools over the real MCP protocol', async () => {
    const root = await temp();
    const output = join(root, 'output');
    await writeFile(output, '');
    const server = repositoryTools({
      snapshot: {
        revision: 'b'.repeat(40),
        files: { 'README.md': 'Synthetic repository' },
      },
      participants: ['alpha'],
      collaborative: true,
      output,
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'security-check', version: '1' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      expect(
        (await client.listTools()).tools.map((t) => t.name).sort(),
      ).toEqual(['list_files', 'publish_file', 'read_file', 'request_reply']);
      for (const name of [
        'write_file',
        'Bash',
        'exec',
        'apply_patch',
        'git_commit',
        'git_push',
        'external_mcp',
      ]) {
        const result = await client.callTool({
          name,
          arguments: { path: 'README.md', content: 'mutated' },
        });
        expect(result.isError).toBe(true);
      }
      const denied = await client.callTool({
        name: 'read_file',
        arguments: { path: '../private' },
      });
      expect(denied.isError).toBe(true);
      await client.callTool({
        name: 'publish_file',
        arguments: { filename: 'report.md', content: 'Synthetic report' },
      });
      expect(await readFile(output, 'utf8')).toContain('Synthetic report');
    } finally {
      await client.close();
      await server.close();
    }
  });
});
describe.skipIf(process.platform !== 'darwin')(
  'macOS kernel repository boundary',
  () => {
    it('denies direct writes, sibling reads and symlink escapes while permitting isolated session writes', async () => {
      const root = await temp();
      const session = join(root, 'session');
      const protectedDir = join(root, 'snapshot');
      await mkdir(session);
      await mkdir(protectedDir);
      const outside = await temp();
      const secret = join(outside, 'unrelated');
      await writeFile(secret, 'synthetic-private');
      const protectedFile = join(protectedDir, 'README.md');
      await writeFile(protectedFile, 'unchanged');
      const profile = await sandboxProfile(
        root,
        [root, dirname(process.execPath)],
        [session],
      );
      await verifySandbox(root, profile);
      const script = `const fs=require('fs');let denied=0;for(const fn of [()=>fs.writeFileSync(process.argv[1],'bad'),()=>fs.readFileSync(process.argv[2]),()=>{const p=process.argv[3]+'/escape';fs.symlinkSync(process.argv[1],p);fs.writeFileSync(p,'bad');}])try{fn()}catch{denied++}fs.writeFileSync(process.argv[3]+'/allowed','ok');process.stdout.write(String(denied));`;
      const result = await exec(
        '/usr/bin/sandbox-exec',
        [
          '-f',
          profile,
          process.execPath,
          '-e',
          script,
          protectedFile,
          secret,
          session,
        ],
        { cwd: session, env: { PATH: dirname(process.execPath) } },
      );
      expect(result.stdout).toBe('3');
      expect(await readFile(protectedFile, 'utf8')).toBe('unchanged');
      expect(await readFile(join(session, 'allowed'), 'utf8')).toBe('ok');
    });
  },
);

it('redacts sensitive output across every chunk boundary', () => {
  const key = 'synthetic-private-key-123456789';
  const path = '/synthetic/private/state';
  const source = `Before ${key} and ${path} after`;
  for (let split = 1; split < source.length; split++) {
    const redactor = new OutputRedactor([key, path]);
    expect(
      redactor.push(source.slice(0, split)) +
        redactor.push(source.slice(split)) +
        redactor.push('', true),
    ).toBe('Before [redacted] and [redacted] after');
  }
});
it('preserves omission metadata when resuming a bounded native context', () => {
  const work = {
    nativeSession: { ref: { id: 'native' }, deliveredUptoSeq: 1 },
    context: {
      summary: { omittedMessages: 128 },
      messages: [
        { seq: 1, body: 'already delivered' },
        { seq: 130, body: 'recent unseen' },
      ],
    },
  } as RemoteWork;
  const context = nativeContext(work, true);
  expect(context.summary).toEqual({ omittedMessages: 128 });
  expect(context.messages.map((m) => m.seq)).toEqual([130]);
});
