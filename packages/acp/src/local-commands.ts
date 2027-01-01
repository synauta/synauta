// SPDX-License-Identifier: AGPL-3.0-only
// The short fixed list of reading and local git commands that are ordinary work in an item's copy. Anything else asks.
import {lstat, readdir, readFile, realpath} from 'node:fs/promises';
import {join, relative, resolve, sep} from 'node:path';
import {ordinaryPath, sensitive, type Copy} from './item-copy.js';

/** Where git looks for the hooks of a folder's repository. */
export type HookFolder = (root: string) => Promise<string>;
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

/** Whether a search through this folder can only meet ordinary files: links inside it are not followed. */
async function searchable(folder: string, hidden: boolean): Promise<boolean> {
  for (const entry of await readdir(folder, {withFileTypes: true})) {
    if (entry.name === 'node_modules' || !hidden && entry.name.startsWith('.')) continue;
    // Git's own folder holds nothing private, unless an address in its settings has a password in it.
    if (entry.name === '.git') { if (!entry.isDirectory() || /https?:\/\/[^/\s]*@/.test(await readFile(join(folder, '.git/config'), 'utf8'))) return false; }
    else if (entry.isDirectory() ? !await searchable(join(folder, entry.name), hidden) : sensitive(entry.name) && !/\.(tsx?|jsx?|py|rs|go|md|sql|css|html|example|license)$/i.test(entry.name)) return false;
  }
  return true;
}
async function inside(copy: Copy, name: string, missing: boolean, search: boolean, hidden: boolean) {
  const path = resolve(copy.root, name), parts = path === copy.root ? [] : relative(copy.root, path).split(sep);
  if (name.split('/').includes('..')) return false;
  if (!(await lstat(path).catch(() => null))?.isDirectory()) return ordinaryPath(copy, path, missing);
  return await realpath(path) === path && !parts.some(part => part.startsWith('.') || sensitive(part)) && (!search || searchable(path, hidden));
}

/** Whether every part of a command is on the list and every path in it stays inside the copy. */
export async function localCommand(copy: Copy, line: string, hookFolder?: HookFolder): Promise<boolean> {
  const parts = parse(line);
  if (!parts) return false;
  const hooks = hookFolder && await readdir(await hookFolder(copy.root)).catch((error: NodeJS.ErrnoException) => error.code === 'ENOENT' ? [] : null);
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
    for (const [path, missing] of paths) if (!await inside(copy, path, missing, !!command.search, name === 'grep')) return false;
  }
  return true;
}
