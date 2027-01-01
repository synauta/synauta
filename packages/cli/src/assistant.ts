// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.4: `synauta assistant setup|update|remove`: installs the skill of skill.ts where the agent programs on this
// computer read skills. A record of what was written, with its hash, keeps every other file untouched: one that
// Synauta did not write, and one that was changed since.
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { detectAgents, findExecutable } from '@synauta/acp';
import { commandName, userPaths } from '@synauta/runner';
import { login, savedLogin, serverUrl, type SavedLogin } from './login.js';
import { SKILL_NAME, skillText } from './skill.js';

type Print = (line: string) => void;
type Program = {label: string; skills: string};
type State = 'new' | 'update' | 'current' | 'changed' | 'foreign';
type Target = {file: string; labels: string[]; state: State};
const LABELS: Record<State, string> = {
  new: 'will be written', update: 'will be updated', current: 'up to date',
  changed: 'you changed it, so it stays as it is', foreign: 'not written by Synauta, so it stays as it is',
};

/**
 * The agent programs on this computer and the folder where each reads the user's skills, from their documentation
 * and checked with the programs (December 2026):
 * Claude Code https://code.claude.com/docs/en/skills, Codex https://learn.chatgpt.com/docs/build-skills,
 * Hermes https://hermesagent.com/docs/user-guide/features/skills (each profile has its own),
 * OpenCode https://opencode.ai/docs/skills, OpenClaw https://docs.openclaw.ai/tools/skills and Grok Build
 * https://docs.x.ai/build/overview (its guide 08-skills.md; the shared folder also with a GROK_HOME of its own).
 */
export async function findPrograms(): Promise<Program[]> {
  const shared = join(homedir(), '.agents', 'skills');
  const found: Program[] = (await detectAgents(process.cwd())).map(({kind, label, config}) => {
    if (kind === 'claude') return {label, skills: join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'skills')};
    if (kind === 'codex' || kind === 'grok') return {label, skills: shared};
    const root = config!.env!.HERMES_HOME!, profile = config!.args[0] === '--profile' ? config!.args[1]! : 'default';
    return {label, skills: profile === 'default' ? join(root, 'skills') : join(root, 'profiles', profile, 'skills')};
  });
  for (const [name, label] of [['opencode', 'OpenCode'], ['openclaw', 'OpenClaw']] as const) if (await findExecutable(name)) found.push({label, skills: shared});
  return found;
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const recordFile = () => join(userPaths().data, 'cli', 'skills.json');
const missing = (error: unknown) => error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
/** What Synauta wrote, by the path of the file: its hash, and whether setup also made its folder. */
type Written = Record<string, {hash: string; folder: boolean}>;
const isWritten = (value: unknown) => Boolean(value && typeof value === 'object' && 'hash' in value && typeof value.hash === 'string' && 'folder' in value && typeof value.folder === 'boolean');
async function readRecord(): Promise<Written> {
  let text: string;
  try { text = await readFile(recordFile(), 'utf8'); } catch (error) { if (missing(error)) return {}; throw error; }
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every(isWritten)) return value as Written;
  } catch { /* Reported below. */ }
  throw new Error('The record of installed skills cannot be read, so nothing was changed. It is skills.json in the cli folder of Synauta\'s data.');
}
/** Replaces the file in one step, if `still` holds right before that. */
async function replaceFile(file: string, text: string, mode: number, still = async () => true) {
  const temporary = `${file}.${randomUUID()}`;
  try { await writeFile(temporary, text, {flag: 'wx', mode}); if (await still()) await rename(temporary, file); else await rm(temporary); }
  catch (error) { await rm(temporary, {force: true}); throw error; }
}
async function saveRecord(record: Written) {
  await mkdir(dirname(recordFile()), {recursive: true, mode: 0o700});
  await replaceFile(recordFile(), JSON.stringify(record, null, 2) + '\n', 0o600);
}
async function stateOf(file: string, recorded: string | undefined): Promise<State> {
  let content: string;
  try {
    if (!(await lstat(file)).isFile()) return 'foreign';
    content = await readFile(file, 'utf8');
  } catch (error) { if (missing(error)) return 'new'; throw error; }
  if (content === skillText()) return 'current';
  return recorded === undefined ? 'foreign' : hash(content) === recorded ? 'update' : 'changed';
}
/** The path without links, also when its last parts do not exist yet: the same before and after they are made. */
async function real(path: string): Promise<string> {
  try { return await realpath(path); } catch { return dirname(path) === path ? path : join(await real(dirname(path)), basename(path)); }
}
/** One file for each folder: programs can share one, also through a link. */
async function targets(programs: Program[], record: Written): Promise<Target[]> {
  const found = new Map<string, Target>();
  for (const {label, skills} of programs) {
    const file = join(await real(join(resolve(skills), SKILL_NAME)), 'SKILL.md');
    const known = found.get(file);
    if (known) known.labels.push(label);
    else found.set(file, {file, labels: [label], state: await stateOf(file, record[file]?.hash)});
  }
  return [...found.values()];
}
/**
 * Writes the skill if the file is still missing or as Synauta wrote it, whatever it was when the user was asked, and
 * returns the state it found. It is recorded at once, so that a later failure does not make the file a stranger.
 */
async function write(file: string, record: Written): Promise<State> {
  const text = skillText(), look = () => stateOf(file, record[file]?.hash);
  let state = await look(), folder = record[file]?.folder ?? false;
  if (state === 'new') {
    folder = await mkdir(dirname(file), {recursive: true}) !== undefined;
    // wx: a file that appeared just now is not overwritten.
    await writeFile(file, text, {flag: 'wx', mode: 0o644});
  } else if (state === 'update') await replaceFile(file, text, 0o644, async () => (state = await look()) === 'update');
  if (state !== 'new' && state !== 'update') return state;
  record[file] = {hash: hash(text), folder};
  await saveRecord(record);
  return state;
}

async function askInTerminal(question: string) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Nothing was changed. If you agree, run the command again with --yes. An assistant shows this to the user first and waits for a yes.');
  const prompt = createInterface({input: process.stdin, output: process.stdout});
  try { return /^y(es)?$/i.test((await prompt.question(`${question} [y/N] `)).trim()); } finally { prompt.close(); }
}
/** Whether the server still accepts the sign-in. One that cannot be reached now counts as kept. */
async function accepted(saved: SavedLogin) {
  try { return (await fetch(`${saved.server}/v1/me`, {redirect: 'error', signal: AbortSignal.timeout(10000), headers: {authorization: `Bearer ${saved.token}`}})).status !== 401; }
  catch { return true; }
}

export interface SetupOptions {
  server?: string; name: string; print?: Print;
  confirm?: (question: string) => Promise<boolean>;
  signIn?: typeof login;
}
export async function setupAssistant({server, name, print = console.info, confirm = askInTerminal, signIn = login}: SetupOptions) {
  const programs = await findPrograms();
  if (!programs.length) throw new Error(`No supported agent program was found on this computer. For another program, give it the text of: ${commandName()} assistant guide`);
  const saved = await savedLogin('assistant'), signedIn = saved && await accepted(saved) ? saved : null;
  const address = server ? serverUrl(server) : (saved ?? await savedLogin())?.server;
  if (!address) throw new Error(`Add the address of your Synauta server: ${commandName()} assistant setup URL`);
  if (signedIn && signedIn.server !== address) throw new Error(`The assistant "${signedIn.name}" is signed in to ${signedIn.server} on this computer. To use another server, run: ${commandName()} login ${address} --assistant`);
  const record = await readRecord(), files = await targets(programs, record), open = files.filter(f => f.state === 'new' || f.state === 'update');
  print(`Agent programs on this computer, and the skill that teaches them to use Synauta for you:\n${files.map(f => `  ${f.labels.join(', ')}\n    ${f.file}: ${LABELS[f.state]}`).join('\n')}`);
  print(signedIn ? `Sign-in: the assistant "${signedIn.name}" is signed in to ${address}.`
    : `Sign-in: an assistant named "${name}" will be signed in to ${address}. You approve it in your browser and choose its rooms and permissions.`);
  print('All agent programs on this computer share this one sign-in, with its name, rooms and permissions.');
  if (!open.length && signedIn) { print('Nothing to change.'); return; }
  if (!await confirm('Continue?')) { print('Nothing was changed.'); return; }
  // The question may have been open for long: what is there now decides, not what was listed.
  const now = await readRecord();
  for (const {file} of open) {
    const state = await write(file, now);
    print(state === 'new' ? `Installed: ${file}` : state === 'update' ? `Updated: ${file}` : `Skipped: ${file}: ${LABELS[state]}`);
  }
  // The question above covered the replacement of a sign-in that has ended.
  if (!signedIn) await signIn(address, {assistant: {name}, print, confirm: async () => true});
  print('Done. In a new conversation, ask your assistant to have a room do something.');
}

/** Brings installed skills to this version. Silent when none is installed. */
export async function updateSkills(print: Print = console.info) {
  const record = await readRecord();
  for (const file of Object.keys(record)) {
    let state = await stateOf(file, record[file]?.hash);
    if (state === 'update') state = await write(file, record);
    if (state === 'update') print(`Updated the skill for your assistant: ${file}`);
    else if (state === 'current') print(`The skill for your assistant is up to date: ${file}`);
    // Removed by the user: it does not come back by itself.
    else if (state === 'new') { delete record[file]; await saveRecord(record); }
    else print(`You changed this skill, so it was not updated: ${file}\n  The current text: ${commandName()} assistant guide`);
  }
}

/** Removes the skills that setup wrote, except one that was changed since. */
export async function removeSkills(print: Print = console.info) {
  const record = await readRecord(), files = Object.keys(record);
  if (!files.length) print('No skill that Synauta installed is on this computer.');
  for (const file of files) {
    const content = await lstat(file).then(s => s.isFile() ? readFile(file, 'utf8') : '', error => { if (missing(error)) return null; throw error; });
    if (content !== null && hash(content) !== record[file]!.hash) { print(`You changed this skill, so it was kept: ${file}`); continue; }
    if (content !== null) {
      await rm(file);
      // Only a folder that setup made goes, and only when it is empty: other files in it are the user's.
      if (record[file]!.folder) await rmdir(dirname(file)).catch(() => {});
      print(`Removed: ${file}`);
    }
    delete record[file]; await saveRecord(record);
  }
  const saved = await savedLogin('assistant');
  if (saved) print(`The assistant "${saved.name}" is still signed in. To end that: ${commandName()} logout --assistant`);
}
