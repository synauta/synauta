import { z } from '@hono/zod-openapi';
import type { Pool } from 'pg';

export const Passkey = z.strictObject({
  id: z.string().min(1).max(2048), publicKey: z.string().min(1).max(8192), counter: z.number().int().nonnegative(),
  name: z.string().min(1).max(100), createdAt: z.string().datetime()
});
export type Passkey = z.infer<typeof Passkey>;
const Keys = z.array(Passkey).max(16);
export interface CredentialStore {
  ownerId: string;
  list(): Promise<Passkey[]>;
  mutate<T>(change: (keys: Passkey[]) => Promise<{keys: Passkey[]; result: T}>): Promise<T>;
}
export class OwnerCredentials implements CredentialStore {
  constructor(private readonly pool: Pool, readonly ownerId: string) {}
  async list() {
    const result = await this.pool.query('SELECT passkeys FROM owners WHERE id=$1', [this.ownerId]);
    return Keys.parse(result.rows[0]?.passkeys);
  }
  async mutate<T>(change: (keys: Passkey[]) => Promise<{keys: Passkey[]; result: T}>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const row = await client.query('SELECT passkeys FROM owners WHERE id=$1 FOR UPDATE', [this.ownerId]);
      const value = await change(Keys.parse(row.rows[0]?.passkeys));
      await client.query('UPDATE owners SET passkeys=$2::jsonb WHERE id=$1', [this.ownerId, JSON.stringify(Keys.parse(value.keys))]);
      await client.query('COMMIT');
      return value.result;
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
}
