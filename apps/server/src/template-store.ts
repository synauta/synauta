// SPDX-License-Identifier: AGPL-3.0-only
import {randomUUID} from 'node:crypto';
import type {Pool, PoolClient} from 'pg';
import type {z} from '@hono/zod-openapi';
import type {TemplateContent, TemplateScope, TemplateView} from '@synauta/contracts';
import {DomainError} from './errors.js';
import type {RoomStore} from './store.js';

type Content = z.infer<typeof TemplateContent>;
type Scope = z.infer<typeof TemplateScope>;
type Template = z.infer<typeof TemplateView>;
const visible = "(t.scope='site' OR (t.scope='mine' AND t.owner_id=$1))";
const select = `SELECT t.id,t.scope,t.archived,v.version,v.name,v.description,v.rules,v.suggested_authorization AS "suggestedAuthorization",v.created_at AS "createdAt"
  FROM room_templates t JOIN room_template_versions v ON v.template_id=t.id`;
const view = (row: Omit<Template,'createdAt'> & {createdAt:Date}): Template => ({...row,suggestedAuthorization:row.suggestedAuthorization ?? undefined,createdAt:row.createdAt.toISOString()});
const stale = () => new DomainError('template_changed',409);

// One replacement hunk. Compare against the actual room text, including local edits.
function difference(before: string, after: string) {
  const a = before.split('\n'), b = after.split('\n');
  let start = 0, end = 0;
  while (start < a.length && a[start] === b[start]) start++;
  while (end < Math.min(a.length,b.length)-start && a.at(-1-end) === b.at(-1-end)) end++;
  return {line:start+1,removed:a.slice(start,a.length-end),added:b.slice(start,b.length-end)};
}

export class TemplateStore {
  constructor(private readonly store: RoomStore) {}

  async list(archived: boolean) {
    return (await this.store.pool.query(`${select} WHERE ${visible} AND t.archived=$2 AND v.version=t.version
      ORDER BY t.scope DESC,v.name,t.id`,[this.store.ownerId,archived])).rows.map(view);
  }

  async history(id: string) {
    const rows = (await this.store.pool.query(`${select} WHERE ${visible} AND t.id=$2 ORDER BY v.version DESC`,[this.store.ownerId,id])).rows;
    if (!rows.length) throw new DomainError('template_not_found',404);
    return rows.map(view);
  }

  async get(id: string, db: Pool | PoolClient = this.store.pool, lock: ''|'SHARE'|'UPDATE' = '') {
    const row = (await db.query(`${select} WHERE ${visible} AND t.id=$2 AND v.version=t.version
      ${lock ? 'FOR '+lock+' OF t' : ''}`,[this.store.ownerId,id])).rows[0];
    if (!row) throw new DomainError('template_not_found',404);
    return view(row);
  }

  async choose(client: PoolClient, id: string | null | undefined, version?: number) {
    if (!id) {
      if (version !== undefined) throw new DomainError('template_required');
      return null;
    }
    const current = await this.get(id,client,'SHARE');
    if (current.archived) throw new DomainError('template_archived',409);
    if (version !== undefined && version !== current.version) throw stale();
    return current;
  }

  private async append(client: PoolClient, id: string, version: number, content: Content) {
    await client.query('INSERT INTO room_template_versions(template_id,version,name,description,rules,suggested_authorization) VALUES ($1,$2,$3,$4,$5,$6)',
      [id,version,content.name,content.description,content.rules,content.suggestedAuthorization]);
    return this.get(id,client);
  }

  async create(scope: Scope, content: Content, operator: boolean) {
    if (scope === 'site' && !operator) throw new DomainError('operator_required',403);
    return this.store.transaction(async client => {
      const id = randomUUID();
      await client.query('INSERT INTO room_templates(id,scope,owner_id) VALUES ($1,$2,$3)',[id,scope,scope === 'mine' ? this.store.ownerId : null]);
      return this.append(client,id,1,content);
    });
  }

  async change(id: string, version: number, content: Content | null, operator: boolean) {
    return this.store.transaction(async client => {
      const current = await this.get(id,client,'UPDATE');
      if (current.scope === 'site' && !operator) throw new DomainError('operator_required',403);
      if (current.archived || current.version !== version) throw stale();
      if (!content) {
        await client.query('UPDATE room_templates SET archived=true WHERE id=$1',[id]);
        return this.get(id,client);
      }
      await client.query('UPDATE room_templates SET version=version+1 WHERE id=$1',[id]);
      return this.append(client,id,version+1,content);
    });
  }

  async preview(roomId: string) {
    const room = await this.store.getRoom(roomId);
    if (!room.rulesTemplate || !room.rulesTemplateVersion) return null;
    const latest = await this.get(room.rulesTemplate);
    if (latest.archived || latest.version <= room.rulesTemplateVersion) return null;
    return {latest,fromVersion:room.rulesTemplateVersion,rules:room.rules,difference:difference(room.rules,latest.rules)};
  }

  async take(roomId: string, expected: {id:string;version:number;fromVersion:number;rules:string}) {
    await this.store.transaction(async client => {
      const room = await this.store.room(client,roomId,true);
      if (room.rules_template !== expected.id || room.rules_template_version !== expected.fromVersion ||
          room.rules !== expected.rules || expected.version <= expected.fromVersion) throw stale();
      const latest = await this.choose(client,expected.id,expected.version);
      await client.query('UPDATE rooms SET rules=$2,rules_template_version=$3 WHERE id=$1',[roomId,latest!.rules,expected.version]);
    });
    return this.store.getRoom(roomId);
  }
}
