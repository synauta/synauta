// SPDX-License-Identifier: AGPL-3.0-only
// Whether an agent has a browser tool (P4). Agents use a browser through their own harness, on their own
// computer; Synauta runs none. This reads only the agent's own settings files to find a browser MCP server,
// starts nothing, and keeps only the tool's kind and two flags. No server definitions or secrets leave here.
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { z } from 'zod';
import type { BrowserTool as BrowserToolSchema } from '@synauta/contracts';

export type BrowserTool = z.infer<typeof BrowserToolSchema>;
/** What detection found, with the local folders the tool uses; the folders never leave this computer. */
export type FoundBrowser = BrowserTool & {server: string; profileDir: string | null; outputDir: string | null};
type Server = {name: string; command: string; args: string[]; url: string; disabled?: boolean};

const KNOWN: {tool: BrowserTool['tool']; match: RegExp}[] = [
  {tool: 'playwright', match: /@playwright\/mcp|\bplaywright-mcp\b/},
  {tool: 'chrome-devtools', match: /\bchrome-devtools-mcp\b/},
  {tool: 'browsermcp', match: /@browsermcp\/mcp/},
  {tool: 'puppeteer', match: /server-puppeteer|\bpuppeteer-mcp\b|mcp-server-puppeteer/},
];
const NAMES: {tool: BrowserTool['tool']; match: RegExp}[] = [
  {tool: 'playwright', match: /playwright/i}, {tool: 'chrome-devtools', match: /chrome[-_ ]?devtools/i},
  {tool: 'browsermcp', match: /^browser[-_ ]?mcp$/i}, {tool: 'puppeteer', match: /puppeteer/i},
];
/** Display names, for setup and check output. */
export const BROWSER_LABEL: Record<BrowserTool['tool'], string> = {'playwright': 'Playwright', 'chrome-devtools': 'Chrome DevTools', 'browsermcp': 'Browser MCP', 'puppeteer': 'Puppeteer'};

/** The value of a command-line option given as `--name value` or `--name=value`. */
function option(args: string[], ...names: string[]): string | null {
  for (let i = 0; i < args.length; i++) for (const name of names) {
    if (args[i] === name && i + 1 < args.length && !args[i + 1]!.startsWith('--')) return args[i + 1]!;
    if (args[i]!.startsWith(name + '=')) return args[i]!.slice(name.length + 1);
  }
  return null;
}
const flag = (args: string[], ...names: string[]) => args.some(arg => names.some(name => arg === name || arg === `${name}=true`));

/** Classifies one MCP server definition as a browser tool, or null. */
export function browserServer(server: Server, cwd: string, home = homedir()): FoundBrowser | null {
  const line = [server.command, ...server.args, server.url].join(' ');
  const tool = KNOWN.find(k => k.match.test(line))?.tool ?? NAMES.find(k => k.match.test(server.name))?.tool;
  if (!tool) return null;
  const args = server.args;
  const local = (path: string | null) => path ? resolve(cwd, path.replace(/^~(?=$|\/)/, home)) : null;
  if (tool === 'playwright') return {tool, server: server.name, visible: !flag(args, '--headless'), persistentProfile: !flag(args, '--isolated'),
    profileDir: local(option(args, '--user-data-dir')), outputDir: local(option(args, '--output-dir'))};
  if (tool === 'chrome-devtools') return {tool, server: server.name, visible: !flag(args, '--headless'), persistentProfile: !flag(args, '--isolated'),
    profileDir: local(option(args, '--userDataDir', '--user-data-dir')), outputDir: null};
  // Browser MCP drives the owner's own Chrome through an extension: its window and sign-ins.
  if (tool === 'browsermcp') return {tool, server: server.name, visible: true, persistentProfile: true, profileDir: null, outputDir: null};
  return {tool, server: server.name, visible: null, persistentProfile: null, profileDir: null, outputDir: null};
}

async function json(path: string): Promise<unknown> {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch { return null; }
}
function servers(value: unknown): Server[] {
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([name, entry]) => {
    if (!entry || typeof entry !== 'object') return [];
    const e = entry as {command?: unknown; args?: unknown; url?: unknown};
    return [{name, command: typeof e.command === 'string' ? e.command : '', args: Array.isArray(e.args) ? e.args.filter((a): a is string => typeof a === 'string') : [], url: typeof e.url === 'string' ? e.url : ''}];
  });
}
/** Claude Code: the project's .mcp.json, local scope for the folder, and user scope in ~/.claude.json. */
async function claudeServers(cwd: string, env: NodeJS.ProcessEnv, home: string): Promise<Server[]> {
  const user = await json(join(env.CLAUDE_CONFIG_DIR || home, '.claude.json')) as {mcpServers?: unknown; projects?: Record<string, {mcpServers?: unknown; disabledMcpServers?: unknown; disabledMcpjsonServers?: unknown}>} | null;
  const project = await json(join(cwd, '.mcp.json')) as {mcpServers?: unknown} | null;
  const local = user?.projects?.[cwd];
  const names = (value: unknown) => new Set(Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
  // Servers the owner turned off for this folder are not the agent's tools.
  const off = names(local?.disabledMcpServers), offJson = names(local?.disabledMcpjsonServers);
  return [...servers(project?.mcpServers).filter(s => !offJson.has(s.name)), ...servers(local?.mcpServers), ...servers(user?.mcpServers)].filter(s => !off.has(s.name));
}
/** The [mcp_servers.NAME] tables of a Codex config.toml: command and args only. */
export function codexServers(toml: string): Server[] {
  const list: Server[] = [];
  const sections = toml.split(/^\s*\[/m);
  for (const section of sections) {
    // Only a server's own table, [mcp_servers.NAME]: nested tables such as [mcp_servers.NAME.env] are not servers.
    const header = /^mcp_servers\.(?:"([^"\]]+)"|([A-Za-z0-9_-]+))\]\s*$/.exec((section.split('\n')[0] ?? '').trim());
    if (!header) continue;
    const body = section.slice(section.indexOf('\n') + 1);
    const command = /^\s*command\s*=\s*"((?:[^"\\]|\\.)*)"/m.exec(body)?.[1] ?? /^\s*command\s*=\s*'([^']*)'/m.exec(body)?.[1] ?? '';
    const array = /^\s*args\s*=\s*\[([\s\S]*?)\]/m.exec(body)?.[1] ?? '';
    const args = [...array.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map(m => (m[1] ?? m[2] ?? '').replace(/\\(.)/g, '$1'));
    const url = /^\s*url\s*=\s*"([^"]*)"/m.exec(body)?.[1] ?? '';
    const disabled = /^\s*enabled\s*=\s*false\b/m.test(body);
    list.push({name: (header[1] ?? header[2])!, command, args, url, disabled});
  }
  return list;
}
async function codexConfig(env: NodeJS.ProcessEnv, home: string): Promise<Server[]> {
  try { return codexServers(await readFile(join(env.CODEX_HOME || join(home, '.codex'), 'config.toml'), 'utf8')); } catch { return []; }
}

/**
 * The browser tool an agent's harness has, or null when none was found. `undefined` for an agent this
 * cannot check (a custom ACP program): its settings are not known.
 */
export async function detectBrowser(kind: 'claude' | 'codex' | undefined, cwd: string, env: NodeJS.ProcessEnv = process.env, home = homedir()): Promise<FoundBrowser | null | undefined> {
  if (!kind) return undefined;
  return (await detectBrowsers(kind, cwd, env, home))[0] ?? null;
}
/** Every enabled browser tool the agent's settings configure, for this working folder. */
export async function detectBrowsers(kind: 'claude' | 'codex' | undefined, cwd: string, env: NodeJS.ProcessEnv = process.env, home = homedir()): Promise<FoundBrowser[]> {
  if (!kind) return [];
  const list = kind === 'claude' ? await claudeServers(cwd, env, home) : await codexConfig(env, home);
  return list.filter(server => !server.disabled).flatMap(server => { const found = browserServer(server, cwd, home); return found ? [found] : []; });
}
/**
 * Browser profile folders that attach_file never reads from: every configured profile and the tools' default
 * profile locations, whichever tool is shown. Only ever narrows what may be shared.
 */
export function profileExclusions(found: FoundBrowser[], home = homedir()): string[] {
  const defaults = [join(home, 'Library', 'Caches', 'ms-playwright'), join(home, '.cache', 'ms-playwright'), join(home, 'AppData', 'Local', 'ms-playwright'),
    join(home, '.cache', 'chrome-devtools-mcp')];
  return [...new Set([...found.flatMap(f => f.profileDir ? [f.profileDir] : []), ...defaults])];
}
/** The capability Synauta stores and shows: no names, folders or definitions. */
export const browserCapability = (found: FoundBrowser | null): BrowserTool | null => found ? {tool: found.tool, visible: found.visible, persistentProfile: found.persistentProfile} : null;

/** One line for setup and check output. */
export function describeBrowser(found: FoundBrowser | null | undefined): string {
  if (found === undefined) return 'browser tool: not checked (custom agent)';
  if (!found) return 'no browser tool found';
  const notes = [found.visible === false ? 'headless: no window to watch' : found.visible ? 'visible window' : null,
    found.persistentProfile === false ? 'isolated profile: sign-ins are not kept' : found.persistentProfile ? 'sign-ins kept' : null].filter(Boolean);
  return `browser: ${BROWSER_LABEL[found.tool]}${notes.length ? ` (${notes.join(', ')})` : ''}`;
}
