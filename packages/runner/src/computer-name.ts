// SPDX-License-Identifier: AGPL-3.0-only
import {execFileSync} from 'node:child_process';
import {hostname} from 'node:os';

let cached: string | undefined;
/** The name people know this computer by: the macOS computer name, else the host name. */
export function computerName(): string {
  if (cached !== undefined) return cached;
  let name = '';
  if (process.platform === 'darwin') {
    try { name = execFileSync('/usr/sbin/scutil', ['--get', 'ComputerName'], {encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore']}).trim(); }
    catch { /* Fall back to the host name. */ }
  }
  cached = [...(name || hostname())].filter(c => c >= ' ' && c !== '\u007f').join('').trim().slice(0, 120) || 'This computer';
  return cached;
}
