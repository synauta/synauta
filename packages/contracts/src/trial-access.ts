// SPDX-License-Identifier: Apache-2.0
import {z} from '@hono/zod-openapi';

export const TrialUser = z.strictObject({
  id:z.string().uuid(), username:z.string(), email:z.string().nullable(), name:z.string(),
  emailVerified:z.boolean(), enabled:z.boolean(), providers:z.array(z.string()),
  access:z.enum(['pending','approved','inherited','protected']), revision:z.string().regex(/^[a-f0-9]{64}$/),
});
export const TrialUsers = z.strictObject({users:z.array(TrialUser),nextOffset:z.number().int().nonnegative().nullable()});
export const TrialChange = z.strictObject({action:z.enum(['approve','revoke']),revision:z.string().regex(/^[a-f0-9]{64}$/)});
export type TrialUserView = z.infer<typeof TrialUser>;
