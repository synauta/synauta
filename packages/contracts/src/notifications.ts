// SPDX-License-Identifier: Apache-2.0
import { z } from '@hono/zod-openapi';
import { EntityId } from './rooms.js';
import { CouncilBudget } from './governance-api.js';
const count=z.number().int().nonnegative();
export const DailyDigest=z.strictObject({
 id:EntityId,date:z.iso.date(),timezone:z.string(),windowStart:z.iso.datetime(),cutoff:z.iso.datetime(),quiet:z.boolean(),catchUp:z.boolean(),
 schedule:z.enum(['disabled','paused','not_due','missing','running','completed','attention']),
 pending:count,overdue:count,pendingApprovals:count,
 needsYou:z.array(z.strictObject({id:EntityId,statement:z.string(),createdAt:z.iso.datetime()})).max(5),
 decisions:z.strictObject({recorded:count,pending:count,rejected:count}),
 decided:z.array(z.strictObject({id:EntityId,level:z.string(),statement:z.string()})).max(20),
 goalChanges:count,goals:z.array(z.strictObject({goal:z.string(),status:z.string(),note:z.string()})).max(50),
 governance:z.strictObject({revisions:count,proposals:count}),
 sessions:z.strictObject({created:count,active:count,attention:count,skipped:count,missed:count}),budget:CouncilBudget,
});
export const DigestPage=z.strictObject({items:z.array(DailyDigest).max(20),nextCursor:EntityId.nullable()});
export const NotificationChannel=z.enum(['email','webhook']);
export const NotificationPreferences=z.strictObject({email:z.boolean(),webhook:z.boolean()});
const notificationTarget=z.strictObject({key:z.string().min(1).max(100),label:z.string().max(400)}).nullable();
export const NotificationSettings=z.strictObject({preferences:NotificationPreferences,available:NotificationPreferences,needsConfirmation:NotificationPreferences,targets:z.strictObject({email:notificationTarget,webhook:notificationTarget})});
export const NotificationPreferenceUpdate=z.strictObject({preferences:NotificationPreferences,expectedTargets:z.strictObject({email:z.string().max(100).nullable(),webhook:z.string().max(100).nullable()})});
export type NotificationSettingsView=z.infer<typeof NotificationSettings>;
export const NotificationDelivery=z.strictObject({id:EntityId,channel:NotificationChannel,kind:z.enum(['digest','decision_waiting','approval_requested','approval_decided']),status:z.enum(['pending','sending','sent','failed','cancelled']),attempts:count,lastError:z.string().nullable(),createdAt:z.iso.datetime(),sentAt:z.iso.datetime().nullable()});
export const DeliveryPage=z.strictObject({items:z.array(NotificationDelivery).max(50),nextCursor:EntityId.nullable()});
export type Digest=z.infer<typeof DailyDigest>;
export type NotificationPrefs=z.infer<typeof NotificationPreferences>;
export type NotificationDeliveryView=z.infer<typeof NotificationDelivery>;
