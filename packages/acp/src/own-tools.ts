// SPDX-License-Identifier: AGPL-3.0-only
// Some programs ask before every tool call, also before the room tools that Synauta itself gives them for
// the turn. Those tools check the turn and their input themselves, so the owner has nothing to decide.
import {isAbsolute} from 'node:path';
import {z} from 'zod';
import type {InitializeResponse, RequestPermissionRequest, RequestPermissionResponse} from '@agentclientprotocol/sdk';
import {ProjectCommand, type StepFacts} from '@synauta/contracts';
import {current, sameManifest, ordinaryPath, type Copy} from './item-copy.js';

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
  const tool = calledTool(agent.setup?.kind, params.toolCall);
  if (!tool || !ROOM_TOOLS.some(name => tool.name === tool.prefix + name)) return null;
  const matches = params.options.filter(option => option.kind === 'allow_once');
  const once = matches.length === 1 && new Set(params.options.map(o=>o.optionId)).size===params.options.length && matches[0];
  return once ? {outcome: {outcome: 'selected', optionId: once.optionId}} : null;
}

export const STEP_SUPPORT = {
  claude: 'Claude Code asks. A file path or Bash input does not bind the operation through use.',
  codex: 'Codex asks. A command can omit its shell wrapper. Approval can expand access.',
  hermes: 'Hermes asks. Command text does not establish the working folder.',
  grok: 'Grok Build asks. Tool names do not prove file or command isolation.',
  custom: 'Custom programs ask unless they enforce and report the item boundary through use (synautaSteps v1).',
};

/** Only a locally selected program can negotiate this before any session or prompt.
 * Neither tool input nor a per-request assertion can opt a program in. */
export function supportsSteps(agent: AgentConfig, info?: InitializeResponse) {
  // A relative startup script could become project code after switching directories.
  return (!agent.setup || agent.setup.kind === 'custom') && isAbsolute(agent.command) &&
    info?.agentCapabilities?._meta?.synautaSteps === 1 &&
    agent.args.every(arg=>isAbsolute(arg) || /^--[a-z][a-z0-9-]*$/i.test(arg));
}

const guard = z.strictObject({
  cwd:z.string(), boundThroughUse:z.literal(true), protectedData:z.literal('excluded'),
  network:z.literal(false), background:z.literal(false), environment:z.literal('fixed'),
  execution:z.enum(['file','offline','project','target']), action:z.string().optional(), target:z.string().optional(), manifest:z.string().regex(/^[a-f0-9]{64}$/).optional(),
});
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

/** Recognize actions even on programs which cannot prove scope. Never authorize from
 * title, explanation, display truncation, model-provided cwd or rawInput flags. */
export async function inspectStep(params: RequestPermissionRequest, copy?: Copy): Promise<StepFacts> {
  const call = params.toolCall, input = record(call.rawInput);
  const command = text(input.command), path = text(input.path) || text(input.file_path);
  const prompt = record(params._meta?.permission_prompt);
  const reason = (text(prompt.description) || text(input.description) || text(input.reason)).trim();
  const agentReason = reason ? plain(reason, 500) ?? '[Reason withheld]' : null;
  const named = text(input.variant);
  let kind: Kind = command ? action(command) : call.kind === 'delete' ? 'delete' :
    call.kind === 'read' || call.kind === 'edit' ? call.kind :
    ({Install:'install', Send:'send', Publish:'send', Purchase:'spend', Deploy:'release', ChangePermissions:'permissions', Delete:'delete'} as Record<string,Kind>)[named] ?? 'unknown';
  if (typeof kind !== 'string') kind = 'unknown';
  const target = command ? (kind === 'push' ? 'next' : kind === 'unknown' ? null : plain(command.split(' ').slice(1).join(' '),300)) : plain(path || text(input.target),300);
  const facts: StepFacts = {kind,target,agentReason,reversible:kind === 'read' ? true : ['send','spend','delete'].includes(kind) ? false : null};

  const checked = guard.safeParse(params._meta?.synautaSteps);
  if (!copy || !checked.success || checked.data.cwd !== copy.root || !await current(copy).catch(()=>false)) return facts;
  const proof = {binding:copy.binding,item:copy.item}, g = checked.data;
  const keys = Object.keys(input).filter(k=>!(['description','reason'].includes(k) && typeof input[k]==='string'));
  if (call.locations?.length || call.content?.length || call.rawOutput!=null || call._meta ||
      Object.keys(params._meta ?? {}).some(key=>key!=='synautaSteps' && key!=='permission_prompt') || (g.execution!=='target' && (g.action || g.target)) ||
      (g.execution!=='project' && g.manifest)) return facts;
  if (kind!=='read' && kind!=='edit' && kind!=='unknown') {
    if (g.execution==='target' && !command && target && /^[a-z0-9][a-z0-9 _./-]*$/i.test(target) && !target.includes('..') && keys.every(k=>['variant','target'].includes(k)) &&
        g.target===target && g.action===kind && !['release','push'].includes(kind) &&
        (kind!=='delete' && kind!=='permissions' || await ordinaryPath(copy,target,false).catch(()=>false)))
      return {...facts,proof:{...proof,rule:'target'}};
    return facts;
  }
  if ((kind === 'read' || kind === 'edit') && g.execution === 'file' && target &&
      keys.every(k=>k==='path'||(k==='content' && kind==='edit' && typeof input.content==='string')) &&
      await ordinaryPath(copy,path,kind==='edit').catch(()=>false))
    return {...facts,proof:{...proof,rule:'file'}};
  if (call.kind !== 'execute' || !plain(command,300) || !keys.every(k=>k==='command')) return facts;
  // Only this grammar has no implicit path arguments, expansions, redirects or child shells.
  if (g.execution === 'offline' && command.split(' && ').every(part=>['pwd','ls','ls -l'].includes(part)))
    return {...facts,kind:'command',target:command,proof:{...proof,rule:'offline'}};
  if (g.execution === 'project' && g.manifest && ProjectCommand.safeParse(command).success &&
      await sameManifest(copy,g.manifest).catch(()=>false))
    return {...facts,kind:'command',target:command,proof:{...proof,rule:'command',manifest:g.manifest}};
  return facts;
}
