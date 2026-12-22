// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';

function sources(dir) {
  return readdirSync(dir, {withFileTypes: true}).flatMap(entry => entry.isDirectory() ? sources(join(dir, entry.name)) : entry.name.endsWith('.ts') ? [join(dir, entry.name)] : []);
}
let failed = false;
// Q2: the server and the contracts run no Git and talk to no repository host: agents integrate with their own tools.
const GIT = /^(?:simple-git|isomorphic-git|nodegit|@octokit\/.*|octokit|es-git)$/;
for (const root of ['apps/server/src','packages/contracts/src','packages/runner/src','packages/acp/src']) for (const file of sources(root)) {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  function visit(node) {
    const specifier = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier :
      ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(source) === 'require') ? node.arguments[0] : undefined;
    if (specifier && ts.isStringLiteral(specifier)) {
      const value = specifier.text;
      const resolved = resolve(file, '..', value);
      const invalid = value.startsWith('.') ? !resolved.startsWith(resolve(root) + '/') :
        (root==='apps/server/src' ? /(?:runner|@synauta\/acp|agentclientprotocol|sdk-spike|claude-agent|codex-sdk)/ : root==='packages/runner/src' ? /(?:@synauta\/(?:server|acp)|agentclientprotocol|apps\/server)/ : /(?:@synauta\/server|apps\/server)/).test(value);
      const processImport = /^(?:node:)?child_process$/.test(value);
      if (GIT.test(value) && (root === 'apps/server/src' || root === 'packages/contracts/src')) { console.error(`Git client in the server or contracts: ${file}`); failed = true; }
      if (invalid || /(?:claude-agent|codex-sdk|@openai\/codex|@anthropic-ai|^openai$)/.test(value) || (processImport && !(root === 'packages/acp/src' && file.endsWith('/adapter.ts')))) { console.error(`Implementation boundary violated: ${file}`); failed = true; }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}
if (failed) process.exitCode = 1;
else console.info('Server and runner implementation boundaries passed.');
