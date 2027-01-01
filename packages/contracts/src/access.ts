// SPDX-License-Identifier: Apache-2.0
// v0.4: CLI sign-in by browser approval, and access tokens.
import { z } from '@hono/zod-openapi';
import { ContitextProjectRef, EntityId } from './rooms.js';

const hex64 = z.string().regex(/^[a-f0-9]{64}$/);
/** The code a person checks in the browser: the first eight hex digits of the secret's hash. */
export const loginCode = (secretHash: string) => secretHash.slice(0, 8).toUpperCase().replace(/^(.{4})/, '$1-');
export const ACCESS_TOKEN_PATTERN = /^syn_(a_)?[A-Za-z0-9_-]{43}$/;
/**
 * What a token may do. `manage`: everything the owner can do outside token management. `assistant` (v0.4.4): only the
 * rooms the owner chose, and to start plans or accept work only with that permission.
 */
export const TokenScope = z.enum(['manage', 'assistant']);
/** The permissions of an assistant, off unless the owner turns them on. */
export const AssistantPermission = z.enum(['start_plans', 'accept_work', 'create_rooms']);
// Missing or null means off. An empty list grants no choices of that kind.
export const RoomCreation = z.strictObject({
  agentIds: z.array(EntityId).max(500),
  projects: z.array(ContitextProjectRef.refine(ref => ref.includes('/'))).max(500),
});
const roomIds = z.array(EntityId).max(100).refine(v => new Set(v).size === v.length, 'Duplicate room');

/** The computer an assistant runs on, shown beside its name; its name alone signs what it does. */
const computer = z.string().trim().min(1).max(120);

export const LoginRequestCreate = z.strictObject({name: z.string().trim().min(1).max(80), secretHash: hex64, scope: TokenScope.default('manage'), computer: computer.optional()});
export const LoginRequestCreated = z.strictObject({id: EntityId, code: z.string(), expiresAt: z.iso.datetime()}).openapi('LoginRequestCreated');
export const LoginPoll = z.strictObject({id: EntityId});
export const LoginPolled = z.strictObject({status: z.enum(['waiting', 'approved', 'rejected', 'expired', 'delivered']), token: z.string().regex(ACCESS_TOKEN_PATTERN).optional()}).openapi('LoginPolled');
export const LoginRequestView = z.strictObject({id: EntityId, name: z.string(), code: z.string(), status: z.enum(['waiting', 'approved', 'delivered', 'rejected', 'expired']), scope: z.literal('assistant').optional(), computer: z.string().optional(), expiresAt: z.iso.datetime(), createdAt: z.iso.datetime()}).openapi('LoginRequest');
/** `rooms` and the permissions are for a request with scope `assistant`, which needs a room or permission to create one. */
export const LoginApprove = z.strictObject({code: z.string().trim().min(1).max(20), rooms: roomIds.optional(), startPlans: z.boolean().optional(), acceptWork: z.boolean().optional(), createRooms: RoomCreation.nullable().optional()});
export const AccessTokenView = z.strictObject({id: EntityId, name: z.string(), scope: TokenScope, computer: z.string().optional(), rooms: z.array(EntityId).optional(), startPlans: z.boolean().optional(), acceptWork: z.boolean().optional(), createRooms: RoomCreation.nullable().optional(), createdAt: z.iso.datetime(), lastUsedAt: z.iso.datetime().nullable(), expiresAt: z.iso.datetime().nullable(), current: z.boolean()}).openapi('AccessToken');
/** Changes what an assistant may do, from its next request on. */
export const AccessTokenUpdate = z.strictObject({rooms: roomIds.optional(), startPlans: z.boolean().optional(), acceptWork: z.boolean().optional(), createRooms: RoomCreation.nullable().optional()})
  .refine(v => Object.values(v).some(x => x !== undefined), 'Change the assistant');
export const AccessTokenCreate = z.strictObject({name: z.string().trim().min(1).max(80), expiresInDays: z.number().int().min(1).max(3650).nullable().default(null)});
export const AccessTokenCreated = z.strictObject({token: AccessTokenView, secret: z.string().regex(ACCESS_TOKEN_PATTERN)}).openapi('AccessTokenCreated');
