// SPDX-License-Identifier: AGPL-3.0-only
// P4: whether an agent's own harness has a browser tool, and which files it may share by path.
import {afterEach, beforeEach, expect, it} from 'vitest';
import {mkdtemp, mkdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {browserCapability, codexServers, configuredBrowsers, describeBrowser, detectBrowser, detectBrowsers, profileExclusions} from '../dist/browser.js';
import {parseToml} from '../dist/toml.js';
import {AttachError, attachScope, readAttachable} from '../dist/attach.js';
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
  expect(codexServers(toml).map(s => s.name)).toEqual(['docs', 'playwright']);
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

it('ignores disabled Codex servers and nested tables, and finds an enabled one after a disabled one', async () => {
  await mkdir(join(root, 'codex'));
  const write = (toml: string) => writeFile(join(root, 'codex', 'config.toml'), toml);
  const env = {CODEX_HOME: join(root, 'codex')};
  await write('[mcp_servers.playwright]\ncommand = "npx"\nargs = ["@playwright/mcp@latest"]\nenabled = false\n\n[mcp_servers.playwright.env]\nPLAYWRIGHT = "1"\n');
  expect(await detectBrowser('codex', cwd, env, home)).toBeNull();
  // A nested table named like a browser is not a server.
  await write('[mcp_servers.notes]\ncommand = "notes"\n\n[mcp_servers.notes.playwright]\ncommand = "npx"\nargs = ["@playwright/mcp"]\n');
  expect(await detectBrowser('codex', cwd, env, home)).toBeNull();
  await write('[mcp_servers.playwright]\ncommand = "npx"\nargs = ["@playwright/mcp@latest"]\nenabled = false\n\n[mcp_servers."chrome-devtools"]\ncommand = "npx"\nargs = ["chrome-devtools-mcp@latest", "--headless"]\n');
  expect(await detectBrowser('codex', cwd, env, home)).toMatchObject({tool: 'chrome-devtools', visible: false});
  // Claude Code: a server turned off for this folder is not shown.
  await writeFile(join(home, '.claude.json'), JSON.stringify({mcpServers: {playwright: {command: 'npx', args: ['@playwright/mcp']}}, projects: {[cwd]: {disabledMcpServers: ['playwright']}}}));
  expect(await detectBrowser('claude', cwd, {}, home)).toBeNull();
});

it('protects every configured browser profile, and browser settings never widen what may be shared', async () => {
  const outside = join(root, 'outside'), profile = join(cwd, 'pw-profile');
  await mkdir(outside); await mkdir(profile);
  await writeFile(join(outside, 'shot.png'), 'png'); await writeFile(join(profile, 'Cookies'), 'secret');
  // Chrome DevTools first, then Playwright with its own profile and an output folder outside the working folder (project settings).
  await writeFile(join(cwd, '.mcp.json'), JSON.stringify({mcpServers: {devtools: {command: 'npx', args: ['chrome-devtools-mcp']}, playwright: {command: 'npx', args: ['@playwright/mcp', '--user-data-dir', 'pw-profile', '--output-dir', outside]}}}));
  const browsers = await detectBrowsers('claude', cwd, {}, home);
  expect(browsers.map(b => b.tool)).toEqual(['chrome-devtools', 'playwright']);
  const profiles = profileExclusions(browsers, home);
  expect(profiles).toContain(profile);
  expect(profiles).toContain(join(home, '.cache', 'chrome-devtools-mcp'));
  const scope = attachScope({cwd}, {stateDirectory: join(root, 'state'), credentialFile: join(root, 'credential')}, profiles);
  expect(scope.roots).toEqual([cwd]);
  await expect(readAttachable(join(outside, 'shot.png'), scope, 1024)).rejects.toThrow('outside the folders');
  await expect(readAttachable('pw-profile/Cookies', scope, 1024)).rejects.toThrow('never shared');
  // The local operator's grant is what allows another folder.
  expect((await readAttachable(join(outside, 'shot.png'), attachScope({cwd, attachDirectories: [outside]}, {stateDirectory: join(root, 'state'), credentialFile: join(root, 'credential')}, profiles), 1024)).name).toBe('shot.png');
  // Another working folder (another repository binding) gets its own scope and its own profiles.
  const other = join(root, 'other'); await mkdir(other);
  expect(attachScope({cwd: other}, {stateDirectory: join(root, 'state'), credentialFile: join(root, 'credential')}, profileExclusions(await detectBrowsers('claude', other, {}, home), home)).roots).toEqual([other]);
});

it('reads Codex settings as TOML: comments after headers, quoted names, inline tables, dotted keys, disabled and nested entries', async () => {
  const toml = [
    'model = "x" # default model',
    '[mcp_servers.playwright] # the browser',
    'command = "npx"',
    "args = [ # with a profile",
    '  "@playwright/mcp@latest", \'--user-data-dir\', "/workspace/profile-a", # kept',
    ']',
    '[mcp_servers.playwright.env]',
    'TOKEN = "never-read"',
    '[ mcp_servers . "chrome devtools" ]',
    'command = "npx"',
    'args = ["chrome-devtools-mcp", "--userDataDir=/workspace/profile-b"]',
    'enabled = false',
    '[mcp_servers]',
    'puppet = { command = "npx", args = ["@modelcontextprotocol/server-puppeteer"] }',
    '[other]',
    'mcp_servers.notes.command = "notes"',
  ].join('\n');
  expect(parseToml(toml)).toMatchObject({model: 'x', mcp_servers: {playwright: {command: 'npx', args: ['@playwright/mcp@latest', '--user-data-dir', '/workspace/profile-a'], env: {TOKEN: 'never-read'}}, 'chrome devtools': {enabled: false}, puppet: {command: 'npx'}}});
  expect(codexServers(toml).map(s => [s.name, s.disabled])).toEqual([['playwright', false], ['chrome devtools', true], ['puppet', false]]);
  await mkdir(join(root, 'codex')); await writeFile(join(root, 'codex', 'config.toml'), toml);
  const env = {CODEX_HOME: join(root, 'codex')};
  expect((await detectBrowsers('codex', cwd, env, home)).map(b => b.tool)).toEqual(['playwright', 'puppeteer']);
  // The disabled tool is not shown, but its profile stays protected.
  expect(profileExclusions(await configuredBrowsers('codex', cwd, env, home), home)).toEqual(expect.arrayContaining(['/workspace/profile-a', '/workspace/profile-b']));
  // Unreadable TOML shows nothing rather than guessing.
  expect(codexServers('[mcp_servers.playwright\ncommand = "npx"')).toEqual([]);
});

it('keeps a disabled browser tool\'s profile unshareable while setup no longer shows the tool', async () => {
  const profile = join(cwd, 'profile'); await mkdir(profile); await writeFile(join(profile, 'Cookies'), 'secret');
  const scope = async (kind: 'claude' | 'codex', env: NodeJS.ProcessEnv) => attachScope({cwd}, {stateDirectory: join(root, 'state'), credentialFile: join(root, 'credential')}, profileExclusions(await configuredBrowsers(kind, cwd, env, home), home));
  // Claude Code: the server is turned off for this folder.
  await writeFile(join(home, '.claude.json'), JSON.stringify({mcpServers: {pw: {command: 'npx', args: ['@playwright/mcp', '--user-data-dir', 'profile']}}, projects: {[cwd]: {disabledMcpServers: ['pw']}}}));
  expect(await detectBrowser('claude', cwd, {}, home)).toBeNull();
  await expect(readAttachable('profile/Cookies', await scope('claude', {}), 1024)).rejects.toThrow('never shared');
  // Codex: enabled = false.
  await mkdir(join(root, 'codex'));
  await writeFile(join(root, 'codex', 'config.toml'), `[mcp_servers.pw]\ncommand = "npx"\nargs = ["@playwright/mcp", "--user-data-dir", "${profile}"]\nenabled = false\n`);
  const env = {CODEX_HOME: join(root, 'codex')};
  expect(await detectBrowser('codex', cwd, env, home)).toBeNull();
  await expect(readAttachable('profile/Cookies', await scope('codex', env), 1024)).rejects.toThrow('never shared');
});

it('reads tables named like built-in object keys as ordinary names, so a browser and its profile are never lost', async () => {
  const profile = join(cwd, 'profile'); await mkdir(profile); await writeFile(join(profile, 'Cookies'), 'secret');
  const toml = [
    `[mcp_servers.playwright] # browser`,
    `command = "npx"`,
    `args = ["@playwright/mcp", "--user-data-dir", "${profile}"]`,
    `[mcp_servers.constructor]`, `command = "reports"`,
    `[mcp_servers.__proto__]`, `command = "notes"`,
    `[mcp_servers.toString.env]`, `X = "1"`,
  ].join('\n');
  expect(Object.getPrototypeOf(parseToml(toml))).toBeNull();
  expect(codexServers(toml).map(s => s.name)).toEqual(['playwright', 'constructor', '__proto__', 'toString']);
  await mkdir(join(root, 'codex')); await writeFile(join(root, 'codex', 'config.toml'), toml);
  const env = {CODEX_HOME: join(root, 'codex')};
  expect(await detectBrowser('codex', cwd, env, home)).toMatchObject({tool: 'playwright', visible: true});
  const scope = attachScope({cwd}, {stateDirectory: join(root, 'state'), credentialFile: join(root, 'credential')}, profileExclusions(await configuredBrowsers('codex', cwd, env, home), home));
  await expect(readAttachable('profile/Cookies', scope, 1024)).rejects.toThrow('never shared');
  // Nothing leaks onto shared prototypes.
  expect(({} as Record<string, unknown>).command).toBeUndefined();
});
