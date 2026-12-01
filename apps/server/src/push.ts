import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { sendNotification } from 'web-push';
import type { WebPushRegistration, WebPushSubscription } from '@synauta/contracts';
import { DomainError } from './errors.js';
import { validPushSubscription } from './push-config.js';
import type { PushConfig } from './push-config.js';

const kinds = ['succeeded', 'chain_paused', 'failed', 'interrupted'] as const;
type Kind = typeof kinds[number];
export interface PushPayload { version: 1; eventId: string; roomId: string; kind: Kind }
export type PushSender = (subscription: WebPushSubscription, payload: PushPayload, config: PushConfig) => Promise<void>;
export const webPushSender: PushSender = async (subscription, payload, config) => {
  if (!validPushSubscription(subscription)) throw new DomainError('invalid_push_subscription');
  await sendNotification({endpoint: subscription.endpoint, keys: subscription.keys}, JSON.stringify(payload), {
    vapidDetails: config, contentEncoding: 'aes128gcm', TTL: 3600, urgency: 'normal', timeout: 5000,
    topic: createHash('sha256').update(payload.eventId).digest('base64url').slice(0, 32)
  });
};

// Called in the same transaction as the durable run event. Subscribing never replays history.
export async function enqueuePush(client: PoolClient, eventId: string, runId: string, type: string) {
  if (!(kinds as readonly string[]).includes(type)) return;
  await client.query(`INSERT INTO push_deliveries(subscription_id,event_id,room_id,kind)
    SELECT s.id,$1,r.room_id,$3 FROM runs r JOIN rooms room ON room.id=r.room_id
    JOIN push_subscriptions s ON s.owner_id=room.owner_id AND s.expires_at>now()
    WHERE r.id=$2 ON CONFLICT(subscription_id,event_id) DO NOTHING`, [eventId, runId, type]);
}

interface Delivery {
  id: string; subscription_id: string; event_id: string; room_id: string; kind: Kind; attempts: number;
  endpoint: string; p256dh: string; auth: string; generation: string;
}
export class PushService {
  private timer: ReturnType<typeof setInterval> | undefined;
  private active: Promise<void> | undefined;
  private stopped = false;
  private nextCleanup = 0;
  constructor(readonly pool: Pool, readonly ownerId: string, readonly config?: PushConfig, private readonly send: PushSender = webPushSender) {}
  settings() { return {enabled: !!this.config, publicKey: this.config?.publicKey ?? null}; }
  async subscribe(input: WebPushRegistration) {
    if (!this.config) throw new DomainError('push_not_configured', 409);
    if (input.publicKey !== this.config.publicKey) throw new DomainError('push_key_changed', 409);
    const {subscription} = input;
    if (!validPushSubscription(subscription)) throw new DomainError('invalid_push_subscription');
    const expiresAt = Math.min(subscription.expirationTime ?? Infinity, Date.now() + 30 * 86400000);
    if (expiresAt <= Date.now()) throw new DomainError('push_subscription_expired');
    const hash = createHash('sha256').update(subscription.endpoint).digest('hex');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT id FROM owners WHERE id=$1 FOR UPDATE', [this.ownerId]);
      await client.query('DELETE FROM push_subscriptions WHERE owner_id=$1 AND expires_at<=now()', [this.ownerId]);
      const existing = await client.query<{owner_id: string}>('SELECT owner_id FROM push_subscriptions WHERE endpoint_hash=$1', [hash]);
      if (existing.rows[0] && existing.rows[0].owner_id !== this.ownerId) throw new DomainError('push_subscription_conflict', 409);
      if (!existing.rowCount && Number((await client.query<{count: string}>('SELECT count(*) FROM push_subscriptions WHERE owner_id=$1', [this.ownerId])).rows[0]!.count) >= 16) throw new DomainError('push_subscription_limit', 409);
      const saved = await client.query(`INSERT INTO push_subscriptions(owner_id,endpoint_hash,endpoint,p256dh,auth,public_key,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(endpoint_hash) DO UPDATE SET
        p256dh=EXCLUDED.p256dh,auth=EXCLUDED.auth,public_key=EXCLUDED.public_key,expires_at=EXCLUDED.expires_at,generation=gen_random_uuid()
        WHERE push_subscriptions.owner_id=EXCLUDED.owner_id`, [this.ownerId, hash, subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth, input.publicKey, new Date(expiresAt)]);
      if (!saved.rowCount) throw new DomainError('push_subscription_conflict', 409);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  }
  async unsubscribe(endpoint: string) {
    await this.pool.query('DELETE FROM push_subscriptions WHERE owner_id=$1 AND endpoint_hash=$2', [this.ownerId, createHash('sha256').update(endpoint).digest('hex')]);
  }
  private async claim(): Promise<Delivery | undefined> {
    const result = await this.pool.query<Delivery>(`WITH candidate AS (
      SELECT d.id FROM push_deliveries d JOIN push_subscriptions s ON s.id=d.subscription_id
      WHERE s.owner_id=$1 AND s.expires_at>now() AND s.public_key=$2 AND d.created_at>now()-interval '24 hours'
        AND d.attempts<6 AND ((d.state='pending' AND d.available_at<=now()) OR (d.state='sending' AND d.lease_until<=now()))
      ORDER BY d.created_at,d.id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
    ), claimed AS (
      UPDATE push_deliveries d SET state='sending',attempts=attempts+1,lease_until=now()+interval '30 seconds'
      FROM candidate c WHERE d.id=c.id RETURNING d.*
    ) SELECT c.*,s.endpoint,s.p256dh,s.auth,s.generation FROM claimed c JOIN push_subscriptions s ON s.id=c.subscription_id`, [this.ownerId, this.config!.publicKey]);
    return result.rows[0];
  }
  async dispatchOnce(): Promise<boolean> {
    if (!this.config) return false;
    const delivery = await this.claim();
    if (!delivery) return false;
    let state = 'sent'; let delay = 0;
    try {
      await this.send({endpoint: delivery.endpoint, keys: {p256dh: delivery.p256dh, auth: delivery.auth}}, {version: 1, eventId: delivery.event_id, roomId: delivery.room_id, kind: delivery.kind}, this.config);
    } catch (error) {
      const status = error && typeof error === 'object' && 'statusCode' in error ? Number(error.statusCode) : 0;
      if (status === 404 || status === 410) await this.pool.query('DELETE FROM push_subscriptions WHERE id=$1 AND owner_id=$2 AND generation=$3', [delivery.subscription_id, this.ownerId, delivery.generation]);
      const retry = (status === 0 || status === 429 || status >= 500) && delivery.attempts < 6;
      state = retry ? 'pending' : 'failed'; delay = Math.min(300, 15 * 2 ** (delivery.attempts - 1));
      // Never log error objects: they can contain endpoint capability URLs, keys and provider bodies.
    }
    await this.pool.query(`UPDATE push_deliveries SET state=$3,lease_until=NULL,available_at=now()+$4*interval '1 second'
      WHERE id=$1 AND attempts=$2 AND state='sending'`, [delivery.id, delivery.attempts, state, delay]);
    return true;
  }
  private async cleanup() {
    await this.pool.query('DELETE FROM push_subscriptions WHERE owner_id=$1 AND expires_at<=now()', [this.ownerId]);
    await this.pool.query(`DELETE FROM push_deliveries d USING push_subscriptions s
      WHERE d.subscription_id=s.id AND s.owner_id=$1 AND d.created_at<=now()-interval '24 hours'`, [this.ownerId]);
  }
  start() {
    if (this.timer || this.stopped) return;
    const tick = () => {
      if (this.active || this.stopped) return;
      this.active = (async () => {
        try {
          if (Date.now() >= this.nextCleanup) { await this.cleanup(); this.nextCleanup = Date.now() + 60000; }
          for (let n = 0; n < 8 && !this.stopped; n++) if (!await this.dispatchOnce()) break;
        } catch { /* A database outage leaves leased work available for a later bounded retry. */ }
      })().finally(() => { this.active = undefined; });
    };
    this.timer = setInterval(tick, 1000); tick();
  }
  async stop() { this.stopped = true; if (this.timer) clearInterval(this.timer); await this.active; }
}
