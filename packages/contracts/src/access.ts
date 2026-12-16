// SPDX-License-Identifier: Apache-2.0
// v0.4: CLI sign-in by browser approval, and access tokens.
import { z } from '@hono/zod-openapi';
import { EntityId } from './rooms.js';

const hex64 = z.string().regex(/^[a-f0-9]{64}$/);
/** The code a person checks in the browser: the first eight hex digits of the secret's hash. */
export const loginCode = (secretHash: string) => secretHash.slice(0, 8).toUpperCase().replace(/^(.{4})/, '$1-');
export const ACCESS_TOKEN_PATTERN = /^syn_[A-Za-z0-9_-]{43}$/;

export const LoginRequestCreate = z.strictObject({name: z.string().trim().min(1).max(80), secretHash: hex64});
export const LoginRequestCreated = z.strictObject({id: EntityId, code: z.string(), expiresAt: z.iso.datetime()}).openapi('LoginRequestCreated');
export const LoginPoll = z.strictObject({id: EntityId});
export const LoginPolled = z.strictObject({status: z.enum(['waiting', 'approved', 'rejected', 'expired', 'delivered']), token: z.string().regex(ACCESS_TOKEN_PATTERN).optional()}).openapi('LoginPolled');
export const LoginRequestView = z.strictObject({id: EntityId, name: z.string(), code: z.string(), status: z.enum(['waiting', 'approved', 'delivered', 'rejected', 'expired']), expiresAt: z.iso.datetime(), createdAt: z.iso.datetime()}).openapi('LoginRequest');
export const LoginApprove = z.strictObject({code: z.string().trim().min(1).max(20)});
export const AccessTokenView = z.strictObject({id: EntityId, name: z.string(), scope: z.literal('manage'), createdAt: z.iso.datetime(), lastUsedAt: z.iso.datetime().nullable(), expiresAt: z.iso.datetime().nullable(), current: z.boolean()}).openapi('AccessToken');
export const AccessTokenCreate = z.strictObject({name: z.string().trim().min(1).max(80), expiresInDays: z.number().int().min(1).max(3650).nullable().default(null)});
export const AccessTokenCreated = z.strictObject({token: AccessTokenView, secret: z.string().regex(ACCESS_TOKEN_PATTERN)}).openapi('AccessTokenCreated');
