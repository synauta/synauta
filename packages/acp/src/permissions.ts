// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { approvalDisplay } from '@synauta/contracts';
import { createInterface } from 'node:readline/promises';
import { stripVTControlCharacters } from 'node:util';
import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk';

export type PermissionHandler = (request: RequestPermissionRequest, signal: AbortSignal, context?:{agent:string;room:string;runId:string}) => Promise<RequestPermissionResponse>;
const cancelled: RequestPermissionResponse = {outcome: {outcome: 'cancelled'}};
/** Synauta's owner approval view takes this many characters of a step's serialized input. */
export const APPROVAL_DETAIL_LIMIT = 4000;
export const printable = (value: string) => [...stripVTControlCharacters(value)].filter(char => char === '\n' || char === '\t' || (char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127)).join('').slice(0, 12000);
const lines = (text: string, mark: string) => text.split('\n').map(line => mark + line).join('\n');
/** The step's input and its changes. Codex sends a file change's diff only with the tool call before the request: `earlier`. */
export function permissionDisplay(call: RequestPermissionRequest['toolCall'], earlier?: RequestPermissionRequest['toolCall']['content']) {
  const diffs = (call.content?.length ? call.content : earlier ?? []).flatMap(c => c.type === 'diff'
    ? [[...c.oldText != null ? [`--- ${c.path}`, lines(c.oldText, '-')] : [], `+++ ${c.path}`, lines(c.newText, '+')].join('\n')] : []);
  const {title, detail} = approvalDisplay(call.title ?? '', [...call.rawInput === undefined ? [] : [JSON.stringify(call.rawInput)], ...diffs].join('\n'));
  return {title:printable(title).trim(), detail:printable(detail)};
}
export function serializePermissions(handler: PermissionHandler): PermissionHandler {
  let queue = Promise.resolve();
  return (request, signal, context) => {
    const response = queue.then(() => signal.aborted ? cancelled : handler(request, signal, context));
    queue = response.then(() => {}, () => {});
    return response;
  };
}
export const terminalPermission: PermissionHandler = serializePermissions(async (request, signal, context) => {
  if (signal.aborted) return cancelled;
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    console.error('Agent permission requires an interactive terminal. Request cancelled.');
    return cancelled;
  }
  const terminal = createInterface({input: process.stdin, output: process.stderr});
  try {
    if(context)console.error(`\nAgent: ${printable(context.agent)} · Room: ${printable(context.room)} · Run: ${context.runId}`);
    const {title, detail} = permissionDisplay(request.toolCall);
    console.error('\nAgent permission request: ' + (title || 'Tool operation'));
    if (detail) console.error(detail);
    request.options.forEach((option, index) => console.error(`${index + 1}. ${printable(option.name)} (${option.kind})`));
    const choice = await terminal.question('Choose an option number, or Enter to cancel: ', {signal});
    if (!/^[1-9][0-9]*$/.test(choice.trim())) return cancelled;
    const option = request.options[Number(choice.trim()) - 1];
    return option ? {outcome: {outcome: 'selected', optionId: option.optionId}} : cancelled;
  } catch { return cancelled; }
  finally { terminal.close(); }
});
