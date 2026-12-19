// SPDX-License-Identifier: AGPL-3.0-only
// P4: whether an agent's own harness has a browser tool, and which files it may share by path.
import {afterEach, beforeEach, expect, it} from 'vitest';
import {mkdtemp, mkdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {browserCapability, codexServers, describeBrowser, detectBrowser} from '../dist/browser.js';
import {AttachError, readAttachable} from '../dist/attach.js';
import {browserHint} from '../dist/setup.js';

let root: string, home: string, cwd: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'synauta-browser-'));
  home = join(root, 'home'); cwd = join(root, 'work'); await mkdir(home); await mkdir(cwd);
});
afterEach(async () => { await rm(root, {recursive: true, force: true}); });

it('finds a Playwright server in Claude Code\'s settings, with a visible window and a kept profile by default', async () => {
  await writeFile(join(home, '.claude.json'), JSON.stringify({oauthAccount: {emailAddress: 'secret@example.com'}, mcpServers: {playwright: {command: 'npx', args: ['@playwright/mcp@latest', '--user-data-dir', '~/browser-profile', '--output-dir', 'shots']}}}));
  const found = await detectBrowser('claude', cwd, {}, home);
  expect(found).toEqual({tool: 'playwright', server: 'playwright', visible: true, persistentProfile: true, profileDir: join(home, 'browser-profile'), outputDir: join(cwd, 'shots')});
  // Only the kind and two flags leave the computer.
  expect(browserCapability(found!)).toEqual({tool: 'playwright', visible: true, persistentProfile: true});
  expect(describeBrowser(found)).toBe('browser: Playwright (visible window, sign-ins kept)');
  expect(browserHint(found)).toBe('');
});

it('reads the project and local scopes, and says when the window is headless or the profile isolated', async () => {
  await writeFile(join(cwd, '.mcp.json'), JSON.stringify({mcpServers: {web: {command: 'npx', args: ['-y', 'chrome-devtools-mcp@latest', '--headless=true', '--isolated']}}}));
  const project = await detectBrowser('claude', cwd, {}, home);
  expect(project).toMatchObject({tool: 'chrome-devtools', visible: false, persistentProfile: false});
  expect(describeBrowser(project)).toBe('browser: Chrome DevTools (headless: no window to watch, isolated profile: sign-ins are not kept)');
  expect(browserHint(project)).toContain('docs/browser-use.md');
  await rm(join(cwd, '.mcp.json'));
  await writeFile(join(home, '.claude.json'), JSON.stringify({projects: {[cwd]: {mcpServers: {browser: {command: 'npx', args: ['@playwright/mcp', '--headless']}}}}}));
  expect(await detectBrowser('claude', cwd, {}, home)).toMatchObject({tool: 'playwright', visible: false, persistentProfile: true});
});

it('reads Codex\'s config.toml, honouring CODEX_HOME', async () => {
  const toml = `model = "x"\n\n[mcp_servers.docs]\ncommand = "docs-server"\n\n[mcp_servers.playwright]\ncommand = "npx"\nargs = [\n  "@playwright/mcp@latest",\n  "--isolated",\n]\n\n[mcp_servers.playwright.env]\nTOKEN = "never-read"\n`;
  expect(codexServers(toml).map(s => s.name)).toEqual(['docs', 'playwright', 'playwright.env']);
  await mkdir(join(root, 'codex'));
  await writeFile(join(root, 'codex', 'config.toml'), toml);
  const found = await detectBrowser('codex', cwd, {CODEX_HOME: join(root, 'codex')}, home);
  expect(found).toMatchObject({tool: 'playwright', visible: true, persistentProfile: false});
  expect(JSON.stringify(browserCapability(found!))).not.toContain('never-read');
});

it('reports no browser tool, and does not check a custom agent', async () => {
  await writeFile(join(home, '.claude.json'), JSON.stringify({mcpServers: {notes: {command: 'notes-mcp'}}}));
  expect(await detectBrowser('claude', cwd, {}, home)).toBeNull();
  expect(await detectBrowser('codex', cwd, {}, home)).toBeNull();
  expect(await detectBrowser(undefined, cwd, {}, home)).toBeUndefined();
  expect(describeBrowser(null)).toBe('no browser tool found');
  expect(browserHint(null)).toContain('add a browser tool');
  expect(describeBrowser(undefined)).toBe('browser tool: not checked (custom agent)');
});

it('shares files only from the working folder and allowed folders, never from private state or a browser profile', async () => {
  const shots = join(root, 'shots'), state = join(cwd, 'state'), profile = join(cwd, 'profile'), outside = join(root, 'outside');
  for (const dir of [shots, state, profile, outside]) await mkdir(dir);
  await writeFile(join(cwd, 'page.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await writeFile(join(shots, 'shot.png'), 'png');
  await writeFile(join(state, 'credential'), 'secret'); await writeFile(join(profile, 'Cookies'), 'secret');
  await writeFile(join(outside, 'private.txt'), 'secret');
  await symlink(join(outside, 'private.txt'), join(cwd, 'link.txt'));
  await writeFile(join(cwd, 'big.bin'), Buffer.alloc(2048));
  const scope = {cwd, roots: [cwd, shots], denied: [state, profile]};
  expect(await readAttachable('page.png', scope, 1024)).toEqual({name: 'page.png', bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47])});
  expect((await readAttachable(join(shots, 'shot.png'), scope, 1024)).name).toBe('shot.png');
  const refused = async (path: string, reason: string) => { await expect(readAttachable(path, scope, 1024)).rejects.toThrow(AttachError); await expect(readAttachable(path, scope, 1024)).rejects.toThrow(reason); };
  await refused(join(outside, 'private.txt'), 'outside the folders');
  await refused('link.txt', 'outside the folders');
  await refused('../outside/private.txt', 'outside the folders');
  await refused('state/credential', 'never shared');
  await refused('profile/Cookies', 'never shared');
  await refused('big.bin', 'larger than');
  await refused('.', 'only regular files');
  await refused('missing.png', 'no file');
});
