// SPDX-License-Identifier: Apache-2.0
// One code for each piece of work: "WEB" is a room, "WEB-23" a work item, "WEB-P2" a plan, "WEB-23 Q2" the second
// time that item waits for the owner. Codes are names: they never change with a title, an order or a language.
import { z } from '@hono/zod-openapi';

// rooms.ts uses this file, so the id is declared here too.
const EntityId = z.uuid();

export const RoomCode = z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9]{1,4}$/);
const CODE = /^([A-Z][A-Z0-9]{1,4})(?:-(P?[1-9][0-9]{0,8})(?:\s*Q[1-9][0-9]{0,8})?)?$/;
/** The parts of a code as a person types it, in any case; null when it is not one. */
export function parseCode(text: string): {room: string; ref: string | null} | null {
  const found = CODE.exec(text.trim().toUpperCase());
  return found ? {room: found[1]!, ref: found[2] ?? null} : null;
}
/** A code and a title for a sentence: `WEB-23 "Choose a venue"`. Without a code, only the title. */
export const named = (code: string | null | undefined, title: string) => `${code ? code + ' ' : ''}"${title}"`;
/** What a code stands for now. */
export const CodeView = z.strictObject({
  kind: z.enum(['room', 'plan', 'item']), code: z.string(), title: z.string(), roomId: EntityId,
  planId: EntityId.nullable(), /** The item in its plan. */ planItemId: EntityId.nullable(), /** Null until the item starts. */ itemId: EntityId.nullable(),
}).openapi('Code');
export type CodeTarget = z.infer<typeof CodeView>;
/** Said to everybody who works with a room: its agents, its advisor and the owner's assistants. */
export const CODE_RULE = 'Work here has fixed codes: "WEB-23" would be a work item, "WEB-P2" a plan and "WEB-23 Q2" the second question of that item to the owner. When you mention a work item or a plan, write its code before its title, in every language. Never make up, translate or renumber codes, and do not use a position such as "item 3" or "step 2" in place of one.';
