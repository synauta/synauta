// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { z } from '@hono/zod-openapi';
import { ReplyRequest, RoomLimits, RoomMode } from '@synauta/contracts';

// One authoritative state document lives on the first run of each chain. All
// changes share the room row lock; no second queue or chain table is needed.
export const ChainState = z.object({
  /** Names the current pause at a limit, so an answer to an earlier one cannot reach it. */
  pauseId: z.uuid().optional(),
  status: z.enum(['active', 'paused', 'stopped', 'completed']), reason: z.string().nullable(),
  mode: RoomMode, limits: RoomLimits, startedAt: z.iso.datetime(),
  followups: z.number().int().nonnegative(), invocations: z.number().int().nonnegative(),
  costBase: z.number().nonnegative(), executionBase: z.number().nonnegative().default(0),
  pending: z.array(z.object({request: ReplyRequest, parentId: z.uuid(), triggerId: z.uuid()})).max(32)
});
export type ChainStateData = z.infer<typeof ChainState>;

/** Only complete, top-level JSON fences are actions. Quoted/indented fences and
 * ordinary prose remain inert. Human-only adapters never call this parser. */
export function parseReplyRequests(text: string): z.infer<typeof ReplyRequest>[] {
  const result: z.infer<typeof ReplyRequest>[] = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let fence: {marker: string; json: boolean; body: string[]} | undefined;
  for (const line of lines) {
    if (!fence) {
      const match = /^(`{3,}|~{3,})([^`~]*)$/.exec(line);
      if (match) fence = {marker: match[1]!, json: match[2]!.trim() === 'json', body: []};
    } else if (line.trimEnd() === fence.marker) {
      if (fence.json && result.length < 16) {
        try { const parsed = ReplyRequest.safeParse(JSON.parse(fence.body.join('\n'))); if (parsed.success) result.push(parsed.data); } catch { /* Invalid action blocks are inert. */ }
      }
      fence = undefined;
    } else { fence.body.push(line); }
  }
  return result;
}
