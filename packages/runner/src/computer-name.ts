// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync} from 'node:fs';
import {hostname} from 'node:os';

const entities: Record<string, string> = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"};
/** The macOS computer name from System Settings, read from its XML preferences without starting a process. */
function macComputerName(): string {
  try {
    const xml = readFileSync('/Library/Preferences/SystemConfiguration/preferences.plist', 'utf8');
    const value = /<key>ComputerName<\/key>\s*<string>([^<]{1,500})<\/string>/.exec(xml)?.[1] ?? '';
    return value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (match, code: string) =>
      code[0] === '#' ? String.fromCodePoint(Number.parseInt(code.slice(code[1] === 'x' || code[1] === 'X' ? 2 : 1), code[1] === 'x' || code[1] === 'X' ? 16 : 10)) : entities[code.toLowerCase()] ?? match);
  } catch { return ''; }
}

let cached: string | undefined;
/** The name people know this computer by: the macOS computer name, else the host name. */
export function computerName(): string {
  if (cached !== undefined) return cached;
  const name = process.platform === 'darwin' ? macComputerName() : '';
  cached = [...(name || hostname())].filter(c => c >= ' ' && c !== '\u007f').join('').trim().slice(0, 120) || 'This computer';
  return cached;
}
