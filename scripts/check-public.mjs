// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

// Inspect tracked and new non-ignored files. Report only paths/rules, never matched secrets.
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {encoding: 'utf8'}).split('\0').filter(Boolean);
const pathRules = [
  /(^|\/)(\.local|secrets|backups|exports|transcripts|\.claude|\.codex|node_modules)(\/|$)/,
  /(^|\/)\.env(?!\.example$)($|\.)/, /\.(pem|key|p12|dump|sqlite3?|db|log)$/i,
  /(^|\/)(\.npmrc|codex-clipboard-[^/]+|.*Specification\.md)$/
];
const contentRules = [
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['provider token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|npm_[A-Za-z0-9]{30,}|sk-(?:ant-)?[A-Za-z0-9_-]{30,})\b/],
  ['personal home path', /(?:\/Users\/|\/home\/)[a-zA-Z][\w.-]+\//]
];
let failed = false;
for (const file of new Set(files)) {
  try { if (!statSync(file).isFile()) continue; } catch { continue; }
  if (pathRules.some(rule => rule.test(file))) { console.error(`Public boundary: disallowed path: ${file}`); failed = true; continue; }
  const body = readFileSync(file, 'utf8');
  for (const [name, rule] of contentRules) if (rule.test(body)) { console.error(`Public boundary: ${name}: ${file}`); failed = true; }
}
if (failed) process.exitCode = 1;
else console.info('Public content checks passed (manual review is also required).');
