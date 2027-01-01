// SPDX-License-Identifier: AGPL-3.0-only
// The short fixed list of reading and local git commands that are ordinary work in an item's copy. Anything else asks.
import {lstat, readdir, readFile, realpath} from 'node:fs/promises';
import {join, relative, resolve, sep} from 'node:path';
import {ordinaryPath, sensitive, type Copy} from './item-copy.js';

/** Runs git in a folder and returns what it prints. */
export type Git = (root: string, ...args: string[]) => Promise<string>;
type Word = {text: string; quoted: boolean};
/** `value`: options that take the next word as a number, a name or a message. `words`: how many first words are no path. */
type Command = {flags: RegExp; value?: RegExp; words?: number; paths?: false; search?: true};
const count = /^-(?:\d+|[nc]\d+)$/, lines = {flags: count, value: /^-[nc]$/};
const COMMANDS: Record<string, Command> = {
  pwd: {flags: /^$/, paths: false},
  ls: {flags: /^-[1AaFhlrSt]+$/},
  cat: {flags: /^-n$/}, head: lines, tail: lines, wc: {flags: /^-[clw]+$/},
  grep: {flags: /^(?:-[EFHcihlnorsvwx]+|-[ABCm]\d+|--(?:include|exclude|exclude-dir)=.+)$/, value: /^-[ABCm]$/, words: 1, search: true},
  rg: {flags: /^(?:-[FHINScilnosvwx]+|-[ABCm]\d+)$/, value: /^-[ABCmgt]$/, words: 1, search: true},
  'git status': {flags: /^(?:-s|-b|-sb|--short|--branch|--porcelain)$/, paths: false},
  'git diff': {flags: /^--(?:stat|cached|staged|check|name-only|name-status)$/},
  'git log': {flags: /^(?:-\d+|--oneline|--stat|--name-only|--(?:format|pretty)=.+)$/, value: /^-n$/, paths: false},
  'git add': {flags: /^(?:-A|-u|--all|--update)$/},
  'git commit': {flags: /^(?:-a|-q|--amend|--no-edit)$/, value: /^(?:-m|-am)$/, paths: false},
};

/** The words of each command that `&&`, `||`, `;` or `|` joins, or null when a shell could read anything else in them. */
function parse(command: string): Word[][] | null {
  const parts: Word[][] = [[]];
  // Spaces, a joint, the message form that Claude Code is taught (a quoted here-document without anything a shell expands), or a word.
  const token = /( +)|(&&|;|\|\|?)|("\$\(cat <<'EOF'\n(?:(?!EOF\n)[^$`\\"\n]*\n)*EOF\n[ \n]*\)")(?=[ ;&|]|$)|((?:'[^'\0\r]*'|"[^"$`\\!\0\r]*"|[\w@%+:,./-][\w@%+:,./=-]*)+)/y;
  for (let at = 0; at < command.length; at = token.lastIndex) {
    token.lastIndex = at;
    const [, , joint, message, word] = token.exec(command) ?? [];
    if (!token.lastIndex) return null;
    if (joint) parts.push([]);
    else if (message) parts.at(-1)!.push({text: 'message', quoted: true});
    else if (word) parts.at(-1)!.push({text: word.replace(/'([^']*)'|"([^"]*)"/g, (_, a?: string, b?: string) => a ?? b ?? ''), quoted: /['"]/.test(word)});
  }
  return parts.every(words => words.length) ? parts : null;
}

/** Whether a file met on the way, not named in the command, may hold sign-in data. Only program text and the usual .env.example may have such names. */
const hidesData = (path: string) => !/\.([cm]?[jt]sx?|py|rs|go|sql|css)(\.license)?$|(^|\/)\.env\.example$/i.test(path)
  && (path.split('/').some(part => sensitive(part.replace(/^\./, ''))) || /(login|auth(?!or)|session|key)[\w-]*(\.(json|ya?ml|toml|txt|ini))?$/i.test(path));
/** Whether the changed files that a git command takes up are all ordinary. Git says which they are, also for a folder or no path. */
const ordinaryChanges = async (copy: Copy, git: Git, paths: string[], untracked: boolean) =>
  (await git(copy.root, '--no-optional-locks', 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=' + (untracked ? 'all' : 'no'), '--', ...paths))
    .split('\0').every(entry => !hidesData(entry.slice(3)));

type Visits = (folder: string, name: string) => Promise<boolean>;
/** What a search enters. Without -g, rg leaves out hidden names and what git ignores, unless an ignore rule with "!" shows it. */
async function visited(copy: Copy, git: Git, name: string, words: Word[]): Promise<Visits> {
  const has = (text: string) => words.some(word => word.text === text);
  if (name === 'grep') return async (_, entry) => entry !== 'node_modules' || !has('--exclude-dir=node_modules');
  if (has('-g')) return async () => true;
  if (await git(copy.root, 'ls-files', '--', '*.ignore', '*.rgignore')) throw new Error('rg has ignore rules of its own here');
  const rule = (path: string) => git(copy.root, 'check-ignore', '-v', '--no-index', '--', path).then(out => /^.*?:\d+:!/.test(out) ? 'shown' : 'ignored', () => '');
  return async (folder, entry) => entry.startsWith('.') ? await rule(join(folder, entry)) === 'shown'
    : entry !== 'node_modules' || await rule(join(folder, entry)) !== 'ignored' || await rule(folder) === 'ignored';
}
/** Whether a search through this folder can only meet ordinary files: links inside it are not followed. */
async function searchable(copy: Copy, folder: string, visits: Visits): Promise<boolean> {
  for (const entry of await readdir(folder, {withFileTypes: true})) {
    const path = join(folder, entry.name);
    if (!await visits(folder, entry.name)) continue;
    // Git's own folder holds nothing private, unless an address in its settings has a password in it.
    if (entry.name === '.git') { if (!entry.isDirectory() || /https?:\/\/[^/\s]*@/.test(await readFile(join(path, 'config'), 'utf8'))) return false; }
    else if (entry.isDirectory() ? !await searchable(copy, path, visits) : hidesData(relative(copy.root, path))) return false;
  }
  return true;
}
async function inside(copy: Copy, name: string, missing: boolean, visits?: Visits) {
  const path = resolve(copy.root, name), parts = path === copy.root ? [] : relative(copy.root, path).split(sep);
  if (name.split('/').includes('..')) return false;
  if (!(await lstat(path).catch(() => null))?.isDirectory()) return ordinaryPath(copy, path, missing);
  return await realpath(path) === path && !parts.some(part => part.startsWith('.') || sensitive(part)) && (!visits || searchable(copy, path, visits));
}

/** Whether every part of a command is on the list and every path in it stays inside the copy. */
export async function localCommand(copy: Copy, line: string, runGit?: Git): Promise<boolean> {
  const parts = parse(line);
  if (!parts || !runGit) return false;
  const hooks = await readdir(resolve(copy.root, (await runGit(copy.root, 'rev-parse', '--git-path', 'hooks')).trim())).catch((error: NodeJS.ErrnoException) => error.code === 'ENOENT' ? [] : null);
  for (const words of parts) {
    const git = words[0]!.text === 'git', name = words.splice(0, git ? 2 : 1).map(w => w.quoted ? '' : w.text).join(' ');
    const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name]! : null;
    if (!command) return false;
    // Git can run the repository's hooks, which the agent can change.
    if (git && (!hooks || hooks.some(hook => name === 'git commit' ? !hook.endsWith('.sample') : hook === 'post-index-change'))) return false;
    let left = command.words ?? 0;
    const paths: [name: string, missing: boolean][] = [];
    for (let i = 0, options = true; i < words.length; i++) {
      const word = words[i]!.text;
      if (options && word === '--') options = false;
      else if (options && word.startsWith('-')) {
        if (command.value?.test(word) ? ++i >= words.length : !command.flags.test(word)) return false;
      } else if (left) left--;
      else if (command.paths === false) return false;
      // Before "--" git can take a missing path for a commit, and show any file in it.
      else if (name !== 'git diff' || word !== 'HEAD' || !options) paths.push([word, git && (!options || name === 'git add')]);
    }
    if (left) return false;
    if (command.search && !paths.length) paths.push(['.', false]);
    const visits = command.search && await visited(copy, runGit, name, words);
    for (const [path, missing] of paths) if (!await inside(copy, path, missing, visits)) return false;
    if (/^git (diff|add|commit)$/.test(name) && !await ordinaryChanges(copy, runGit, paths.map(([path]) => path), name === 'git add')) return false;
  }
  return true;
}
