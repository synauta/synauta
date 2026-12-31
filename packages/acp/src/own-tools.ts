// SPDX-License-Identifier: AGPL-3.0-only
// Some programs ask before every tool call, also before the room tools that Synauta itself gives them for
// the turn. Those tools check the turn and their input themselves, so the owner has nothing to decide.
import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk';
import type { AgentConfig } from './config.js';

/** The name under which every session gets Synauta's room tools. */
export const ROOM_SERVER = 'synauta_room';
/** Every tool that server can offer during a turn; a test compares this with the server. */
export const ROOM_TOOLS: readonly string[] = ['request_reply', 'request_approval', 'consume_approval', 'read_council_agenda', 'propose_decision',
  'handoff_task', 'report_work_status', 'publish_artifact', 'attach_file', 'use_standing_approval', 'submit_turn_result'];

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
  const once = params.options.find(option => option.kind === 'allow_once');
  return once ? {outcome: {outcome: 'selected', optionId: once.optionId}} : null;
}
