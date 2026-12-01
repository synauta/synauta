import { z } from 'zod';

export const PushEndpoint = z.string().url().max(2048);
export const PushSubscriptionInput = z.strictObject({
  endpoint: PushEndpoint,
  expirationTime: z.number().nonnegative().nullable().optional(),
  keys: z.strictObject({p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}$/), auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/)})
});
export const PushRegistration = z.strictObject({publicKey: z.string().regex(/^[A-Za-z0-9_-]{87}$/), subscription: PushSubscriptionInput});
export const PushSettings = z.strictObject({enabled: z.boolean(), publicKey: z.string().nullable()});
export type WebPushSubscription = z.infer<typeof PushSubscriptionInput>;
export type WebPushRegistration = z.infer<typeof PushRegistration>;
export type WebPushSettings = z.infer<typeof PushSettings>;
