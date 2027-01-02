// SPDX-License-Identifier: AGPL-3.0-only
// Some programs ask before every tool call, also before the room tools that Synauta itself gives them for
// the turn. Those tools check the turn and their input themselves, so the owner has nothing to decide.
import {basename,relative} from 'node:path';
import type {RequestPermissionRequest, RequestPermissionResponse} from '@agentclientprotocol/sdk';
import {ProjectCommand, type StepFacts} from '@synauta/contracts';
import {current, ordinaryPath, type Copy} from './item-copy.js';
import {localCommand, type Git} from './local-commands.js';

import type { AgentConfig } from './config.js';

/** The name under which every session gets Synauta's room tools. */
export const ROOM_SERVER = 'synauta_room';
/** Every tool that server can offer during a turn; a test compares this with the server. */
export const ROOM_TOOLS: readonly string[] = ['request_reply', 'request_approval', 'consume_approval', 'read_council_agenda', 'propose_decision',
  'handoff_task', 'report_work_status', 'publish_artifact', 'attach_file', 'submit_turn_result'];

const record = (value: unknown) => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/**
 * The full tool name as the program itself states it. Each shape counts only for the program that writes it:
 * elsewhere the same fields could be input that the model wrote. Titles are display text and never count.
 */
function calledTool(kind: string | undefined, call: RequestPermissionRequest['toolCall']) {
  if (kind === 'grok') {
    const input = record(call.rawInput);
    return input.variant === 'MCPTool' ? {name: input.tool_name, prefix: `${ROOM_SERVER}__`} : null;
  }
  if (kind === 'claude') {
    // Claude Code writes a server called "synauta.room" as "synauta_room" in the tool name, so the name alone proves
    // nothing. Servers from the session itself are "dynamic"; those from a project's or user's settings are not.
    const said = record(record(call._meta).claudeCode), server = record(said.mcpServer);
    return server.name === ROOM_SERVER && server.source === 'dynamic' ? {name: said.toolName, prefix: `mcp__${ROOM_SERVER}__`} : null;
  }
  return null;
}

/**
 * Allows one call of Synauta's own room tool, or returns null to ask as usual. Grok Build names only the server,
 * so there a server that the computer's owner configured under this same name cannot be told apart.
 */
export function allowOwnTool(agent: AgentConfig, params: RequestPermissionRequest): RequestPermissionResponse | null {
  const tool = calledTool(program(agent), params.toolCall);
  if (!tool || !ROOM_TOOLS.some(name => tool.name === tool.prefix + name)) return null;
  const matches = params.options.filter(option => option.kind === 'allow_once');
  const once = matches.length === 1 && new Set(params.options.map(o=>o.optionId)).size===params.options.length && matches[0];
  return once ? {outcome: {outcome: 'selected', optionId: once.optionId}} : null;
}

export const STEP_SUPPORT = {
  claude: 'Claude Code asks before each command, file read and file change in a work item. Synauta can allow Read, Edit and Write in the item copy, an allowed repository command, and a short list of reading and local git commands (such as ls, grep, git status, git add and git commit) whose every path stays in the item copy. Other commands ask you.',
  codex: 'Codex works in its own sandbox and does not ask you about steps in it: it changes files in the item copy, runs commands there, and can read any file your account can read, also outside the item copy and files with sign-in data. In its usual mode its own automatic review, not you, decides about steps outside the sandbox. Synauta checks only what Codex asks it: it can allow single-file edits with a matching diff and exact repository commands in the item copy.',
  hermes: 'Hermes asks before it changes a file. Synauta can allow write_file and single-file replacements in the item copy. Hermes does not ask before it reads files or runs most commands, also outside the item copy. Only you can change that, in the settings of its profile: with "terminal: ask" under approvals.tools it asks before every command, and Synauta can allow a repository command, or one of the short list of reading and local git commands, sent as "cd COPY && COMMAND". Its own file reading still does not ask.',
  grok: 'Grok Build decides itself which steps ask. Each step that it asks about goes to you, because Synauta knows no verified file or command request format.',
  custom: 'Synauta cannot tell which steps a custom program asks about. Each step that it asks about goes to you, because its request format is unknown.',
};
/** Connections set up by an older version have no `setup`, and some no `harness`: there the command tells the program. */
const COMMANDS: Record<string,'claude'|'codex'|'hermes'> = {'claude-agent-acp':'claude', 'codex-acp':'codex', hermes:'hermes'};
export const program = (agent:AgentConfig) => agent.setup?.kind ?? agent.harness?.kind ?? COMMANDS[basename(agent.command)] ?? 'custom';
type Kind = StepFacts['kind'];
function action(command: string): Kind {
  // Never label a compound shell expression by its first operation.
  if (/[^a-zA-Z0-9_@%+=:,./ -]/.test(command)) return 'unknown';
  if (/^git push (?:.* )?(?:--delete|-d|:[^ ]+)( |$)/.test(command)) return 'delete';
  if (/^git push (?:origin )?(?:HEAD:)?(?:refs\/heads\/)?next$/.test(command)) return 'push';
  if (/^git push (?:origin )?(?:HEAD:)?(?:refs\/heads\/)?(?:main|master)$/.test(command) ||
      /^(?:gh release|deploy|release)( |$)/.test(command)) return 'release';
  if (/^(npm|pnpm|yarn|pip|brew) (install|add|i|ci)( |$)/.test(command)) return 'install';
  if (/^(?:rm|rmdir|unlink|git clean|git branch -[dD])( |$)/.test(command)) return 'delete';
  if (/^(?:chmod|chown|chgrp|setfacl)( |$)/.test(command)) return 'permissions';
  if (/^(?:mail|sendmail|send|npm publish|pnpm publish|gh pr comment)( |$)/.test(command)) return 'send';
  if (/^(?:pay|purchase|charge)( |$)/.test(command)) return 'spend';
  return 'unknown';
}

const text = (value: unknown) => typeof value === 'string' ? value : '';
const plain = (value: string, limit: number) => value && value.length <= limit && !/[\p{Cc}]|https?:\/\/|sign.?in|password|token|secret|credential|private.key/iu.test(value) ? value : null;

// Codex labels deletions as edits and can strip shell wrappers in the later permission request.
export function codexStart(call:RequestPermissionRequest['toolCall'], cwd:string) {
  const input=record(call.rawInput), diffs=call.content ?? [], first=diffs[0];
  if (call.kind==='execute' && input.cwd===cwd) return ProjectCommand.safeParse(input.command).data ?? '';
  if (call.kind!=='edit') return '';
  if (diffs.some(d=>d.type==='diff' && d._meta?.kind==='delete')) return 'delete';
  return first?.type==='diff' && diffs.every(d=>d.type==='diff' && d.path===first.path &&
    (d._meta?.kind==='add'||d._meta?.kind==='update')) ? first.path : '';
}

/** Recognize actions even on programs which cannot prove scope. Never authorize from
 * title, explanation, display truncation, model-provided cwd or rawInput flags. */
export async function inspectStep(params: RequestPermissionRequest, copy?: Copy, source?: string, start?: string, git?: Git): Promise<StepFacts> {
  const call = params.toolCall, input = record(call.rawInput);
  const command = text(input.command), args = record(input.arguments);
  const path = source==='codex' ? text(call.locations?.[0]?.path) : source==='hermes' ? text(args.path) : text(input.file_path) || text(input.path);
  const prompt = record(params._meta?.permission_prompt);
  // Hermes fills `description` with its own warning about the command, not with the agent's reason.
  const reason = (text(prompt.description) || (source==='hermes' ? '' : text(input.description)) || text(input.reason)).trim();
  const agentReason = reason ? plain(reason, 500) ?? '[Reason withheld]' : null;
  const named = text(input.variant);
  let kind: Kind = command ? ProjectCommand.safeParse(command).success ? 'command' : action(command) : call.kind === 'delete' ? 'delete' :
    call.kind === 'read' || call.kind === 'edit' ? call.kind :
    ({Install:'install', Send:'send', Publish:'send', Purchase:'spend', Deploy:'release', ChangePermissions:'permissions', Delete:'delete'} as Record<string,Kind>)[named] ?? 'unknown';
  if (typeof kind !== 'string') kind = 'unknown';
  const target = command ? (kind === 'push' ? 'next' : kind === 'command' ? command : kind === 'unknown' ? null : plain(command.split(' ').slice(1).join(' '),300)) : plain(path || text(input.target),300);
  const facts: StepFacts = {kind,target,agentReason,reversible:kind === 'read' ? true : ['send','spend','delete'].includes(kind) ? false : null};

  if (!copy || !await current(copy).catch(()=>false) || call.rawOutput!=null ||
      Object.keys(params._meta ?? {}).some(k=>k!=='permission_prompt')) return facts;
  const proof = {binding:copy.binding,item:copy.item}, claude = record(call._meta?.claudeCode);
  const tool = call.name ?? claude.toolName;
  // Claude Code and Hermes send no folder. Hermes' shell keeps a changed one, so there a command counts only in the exact
  // form "cd COPY && COMMAND". Claude Code starts each command in the copy (`askRules`) and leaves out a "cd" to it. A
  // subagent of it (`start`) can have another folder.
  // Hermes names the tool and its whole input when its own approvals.tools rule asks; another argument, such as a folder, asks.
  const folder = `cd ${copy.root} && `, ruled = source==='hermes' && text(input.description).startsWith('approvals.tools rule ');
  const written = ruled ? /^terminal \{"command": "([^"\\]*)"\}$/.exec(command)?.[1] ?? '' : command;
  const allowed = written.startsWith(folder) ? written.slice(folder.length) : source==='claude' ? written : '';
  if ((source==='claude' && tool==='Bash' && !claude.mcpServer || source==='hermes') && call.kind==='execute' &&
      /^\/[\w./-]+$/.test(copy.root) && start===undefined && !call.locations?.length &&
      Object.keys(input).every(k=>k==='command'||k==='description'||source==='claude'&&k==='timeout') && (call.content ?? []).every(c=>c.type==='content'&&c.content.type==='text')) {
    if (ProjectCommand.safeParse(allowed).success) return {...facts,kind:'command',target:allowed,proof:{...proof,rule:'command'}};
    if (await localCommand(copy,allowed,git).catch(()=>false)) return {...facts,kind:'command',target:plain(allowed,300) ?? 'local command',proof:{...proof,rule:'local'}};
  }
  if (source==='codex' && call.kind==='execute' && input.cwd===copy.root && (start===undefined || start===command) && ProjectCommand.safeParse(command).success &&
      !call.content?.length && !call.locations?.length && !call._meta && Object.keys(input).every(k=>k==='command'||k==='cwd'))
    return {...facts,kind:'command',target:command,proof:{...proof,rule:'command'}};
  if (source==='codex' && start==='delete') return {...facts,kind:'delete',reversible:false};
  if (command || !path || (kind!=='read' && kind!=='edit') || call.locations?.some(l=>l.path!==path) ||
      call.content?.some(c=>c.type!=='diff'||c.path!==path||c._meta?.kind==='delete')) return facts;
  const single = source==='claude' && !claude.mcpServer && input.file_path===path &&
      (kind==='read' ? tool==='Read' : tool==='Edit'||tool==='Write') &&
      Object.keys(input).every(k=>['file_path','content','old_string','new_string','replace_all','offset','limit','pages'].includes(k)) ||
    source==='hermes' && kind==='edit' && (input.tool==='write_file'||input.tool==='patch'&&typeof args.old_string==='string') &&
      Object.keys(input).every(k=>k==='tool'||k==='arguments') && Object.keys(args).every(k=>['path','content','old_string','new_string','replace_all'].includes(k)) ||
    source==='codex' && kind==='edit' && call.locations?.length===1 && call.rawInput==null && start===path;
  if (single && await ordinaryPath(copy,path,kind==='edit').catch(()=>false)) {
    const name=relative(copy.root,path);
    if (name.length<=300) return {...facts,target:name,proof:{...proof,rule:'file'}};
  }
  return facts;
}
