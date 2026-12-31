// SPDX-License-Identifier: AGPL-3.0-only
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import {ContitextProjectRef} from '@synauta/contracts';
import type {Delivery} from './contitext-outbox.js';
import type { Pool } from 'pg';
import { z } from '@hono/zod-openapi';
import { DomainError } from './errors.js';

/**
 * Optional link from a Synauta workspace to its owner's Contitext account.
 * Synauta signs in as the person (OAuth 2.1 with PKCE, `context` scope) to show
 * a room's project and latest handoff. Agents keep their own Contitext
 * connections; this token is never sent to them.
 */
export const CONTITEXT_DEFAULT_API = 'https://api.contitext.com';
const FLOW_MS = 10 * 60 * 1000;
const HANDOFF_MS = 60 * 1000;

const ProtectedResource = z.object({resource: z.string().url(), authorization_servers: z.array(z.string().url()).min(1)});
const AuthorizationServer = z.object({issuer: z.string().url(), authorization_endpoint: z.string().url(), token_endpoint: z.string().url(), registration_endpoint: z.string().url().optional()});
const Me = z.object({user: z.string().min(1).max(200), name: z.string().nullable().optional()});
const ExactProject = ContitextProjectRef.refine(value=>value.includes('/'));
const Project = z.object({project: z.string(), full_name: ExactProject, display_name: z.string().nullable().optional(), role: z.string(), state: z.string()});
const Members = z.array(z.object({user: z.string(), name: z.string().nullable().optional(), role: z.string()}));
const Status = z.object({full_name: z.string(), display_name: z.string().nullable().optional(), latest_handoff: z.object({payload: z.record(z.string(), z.unknown()), author: z.string().nullable().optional(), created_at: z.string()}).nullable()});

export type ContitextProject = {ref: string; fullName: string; displayName: string; role: string};
export type ContitextHandoff = {project: string; displayName: string; summary: string | null; nextAction: string | null; author: string | null; at: string | null};
type Flow = {ownerId: string; binding: string; verifier: string; tokenEndpoint: string; clientId: string; redirectUri: string; expires: number};
/** Shared across workspaces so room admission can read it without network access. */
const handoffCache = new Map<string, {value: ContitextHandoff; at: number}>();
export function cachedHandoff(ownerId: string, project: string): ContitextHandoff | null {
  const cached = handoffCache.get(`${ownerId}:${project}`);
  return cached && Date.now() - cached.at < 60 * 60 * 1000 ? cached.value : null;
}
type Metadata = {resource: string; issuer: string; authorizationEndpoint: string; tokenEndpoint: string; registrationEndpoint?: string};

export class ContitextIntegration {
  readonly apiUrl: string;
  private readonly key: Buffer;
  private readonly flows = new Map<string, Flow>();
  private readonly handoffs = handoffCache;
  private readonly linkVersions = new Map<string, number>();
  private invalidate(ownerId: string) {
    this.linkVersions.set(ownerId, (this.linkVersions.get(ownerId) ?? 0) + 1);
    for (const key of this.handoffs.keys()) if (key.startsWith(ownerId + ':')) this.handoffs.delete(key);
  }
  private metadata: {value: Metadata; at: number} | undefined;

  constructor(private readonly pool: Pool, private readonly origin: string, secret: string, apiUrl = CONTITEXT_DEFAULT_API, private readonly fetcher: typeof fetch = fetch) {
    const url = new URL(apiUrl);
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Contitext must be reached over HTTPS');
    this.apiUrl = url.origin;
    this.key = Buffer.from(hkdfSync('sha256', secret, 'synauta', 'contitext-token-v1', 32));
  }
  get redirectUri() { return `${this.origin}/integrations/contitext/callback`; }

  async status(ownerId: string) {
    const link = await this.link(ownerId, false);
    if (link) return {linked: true as const, account: link.account, defaultProject: link.defaultProject, apiUrl: this.apiUrl};
    // A saved link this server can no longer read (the owner key changed) needs connecting again.
    const stale = (await this.pool.query<{account: string}>('SELECT account FROM contitext_links WHERE owner_id=$1 AND api_url=$2', [ownerId, this.apiUrl])).rows[0];
    return stale ? {linked: false as const, relinkRequired: true as const, account: stale.account, apiUrl: this.apiUrl} : {linked: false as const, apiUrl: this.apiUrl};
  }

  /**
   * Begin linking: returns the Contitext sign-in URL and a browser binding.
   * The binding goes in a cookie of the browser that started, and the callback
   * must present it, so a sign-in URL sent to someone else cannot link their
   * Contitext account to this workspace.
   */
  async start(ownerId: string): Promise<{url: string; binding: string}> {
    const meta = await this.discover();
    const clientId = await this.client(meta);
    for (const [state, flow] of this.flows) if (flow.expires <= Date.now()) this.flows.delete(state);
    if (this.flows.size > 1000) throw new DomainError('rate_limited', 429);
    const state = randomBytes(32).toString('base64url'), verifier = randomBytes(32).toString('base64url'), binding = randomBytes(32).toString('base64url');
    this.flows.set(state, {ownerId, binding: createHash('sha256').update(binding).digest('hex'), verifier, tokenEndpoint: meta.tokenEndpoint, clientId, redirectUri: this.redirectUri, expires: Date.now() + FLOW_MS});
    const url = new URL(meta.authorizationEndpoint);
    url.search = new URLSearchParams({response_type: 'code', client_id: clientId, redirect_uri: this.redirectUri, scope: 'context', state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: meta.resource}).toString();
    return {url: url.href, binding};
  }

  /** Complete linking from the authorization server's redirect. The server-held state identifies the workspace. */
  async finish(callback: URL, binding: string | undefined): Promise<string> {
    const state = callback.searchParams.get('state') ?? '', code = callback.searchParams.get('code');
    const flow = this.flows.get(state);
    this.flows.delete(state);
    if (!flow || flow.expires <= Date.now() || !code || code.length > 2048 || !binding ||
      !timingSafeEqual(Buffer.from(createHash('sha256').update(binding).digest('hex')), Buffer.from(flow.binding))) throw new DomainError('contitext_link_failed', 400);
    const response = await this.fetcher(flow.tokenEndpoint, {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded', accept: 'application/json'},
      body: new URLSearchParams({grant_type: 'authorization_code', code, redirect_uri: flow.redirectUri, client_id: flow.clientId, code_verifier: flow.verifier}), signal: AbortSignal.timeout(15000)});
    if (!response.ok) throw new DomainError('contitext_link_failed', 503);
    const token = z.object({access_token: z.string().min(1).max(4096)}).parse(await response.json()).access_token;
    const me = Me.parse(await this.api(token, '/v1/me'));
    // Same identity as migration 0070, even after unlink has deleted the token and row.
    await this.pool.query(`INSERT INTO contitext_links(owner_id,api_url,account,token,connection_id)
      VALUES ($1,$2,$3,$4,left(encode(sha256(convert_to(jsonb_build_array($1::uuid,$2::text,$3::text)::text,'UTF8')),'hex'),32)::uuid)
      ON CONFLICT (owner_id) DO UPDATE SET
      connection_id=EXCLUDED.connection_id,
      default_project=CASE WHEN (contitext_links.account,contitext_links.api_url)=(EXCLUDED.account,EXCLUDED.api_url)
        THEN contitext_links.default_project END,api_url=EXCLUDED.api_url,account=EXCLUDED.account,token=EXCLUDED.token`, [flow.ownerId, this.apiUrl, me.user, this.seal(token)]);
    this.invalidate(flow.ownerId);
    void this.resolveLegacy(flow.ownerId);
    return flow.ownerId;
  }

  async unlink(ownerId: string) {
    await this.pool.query('DELETE FROM contitext_links WHERE owner_id=$1', [ownerId]);
    this.invalidate(ownerId);
  }

  /** Start on workspace activation, outside room transactions. A failed lookup
   * leaves the short name inert until the next explicit read or reconnect. */
  async resolveLegacy(ownerId: string) {
    try {
      const legacy = await this.pool.query(`SELECT 1 FROM contitext_links l
        WHERE owner_id=$1 AND api_url=$2 AND (position('/' in default_project)=0 OR EXISTS
          (SELECT 1 FROM rooms WHERE contitext_connection=l.connection_id AND position('/' in contitext_project)=0))`,
        [ownerId,this.apiUrl]);
      if (legacy.rowCount) await this.projects(ownerId);
    } catch { /* No fallback to a guessed owner. */ }
  }

  async projects(ownerId: string): Promise<ContitextProject[]> {
    const link = (await this.link(ownerId))!;
    // Count archived names too. An active namesake cannot take over a legacy room.
    const projects = z.array(Project).parse(await this.api(link.token, '/v1/projects?archived=true'));
    // A short name alone is never sent to an agent or used for writing.
    const active = projects.filter(p=>p.state==='active');
    const names = projects.map(p=>p.full_name);
    await this.pool.query(`WITH matches AS (
      SELECT split_part(ref,'/',2) AS short,min(ref) AS full_name FROM unnest($2::text[]) ref
      GROUP BY 1 HAVING count(*)=1 AND min(ref)=ANY($3::text[])
    ), defaults AS (UPDATE contitext_links l SET default_project=m.full_name FROM matches m
        WHERE l.connection_id=$1 AND l.default_project=m.short)
      UPDATE rooms r SET contitext_project=m.full_name FROM matches m
      WHERE r.contitext_connection=$1 AND r.contitext_project=m.short`, [link.connectionId,names,active.map(p=>p.full_name)]);
    return active.map(p => ({ref: p.full_name, fullName: p.full_name, displayName: p.display_name ?? p.project, role: p.role}));
  }

  /** Who can read what a room sends to this project: the linked account's role and everybody else on it. */
  async readers(ownerId: string, project: string) {
    const link = (await this.link(ownerId))!;
    const [owner, name] = project.split('/') as [string, string];
    const members = Members.parse(await this.api(link.token, `/v1/projects/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/members`));
    return {mine: owner === link.account, role: members.find(m => m.user === link.account)?.role ?? null,
      others: members.filter(m => m.user !== link.account).map(m => ({user: m.user, name: m.name ?? null}))};
  }

  async setDefault(ownerId: string, project: string | null) {
    const link = (await this.link(ownerId))!;
    if (project && !project.includes('/')) throw new DomainError('contitext_choice_required',409);
    await this.pool.query('UPDATE contitext_links SET default_project=$2 WHERE connection_id=$1', [link.connectionId, project]);
  }

  async defaultProject(ownerId: string): Promise<string | null> {
    return (await this.pool.query<{default_project: string | null}>('SELECT default_project FROM contitext_links WHERE owner_id=$1', [ownerId])).rows[0]?.default_project ?? null;
  }

  // All claims share one deadline measured from the start of the read.
  // A late response can still refresh the cache for subsequent turns.
  private readonly refreshing = new Map<string, Promise<void>>();
  prefetch(ownerId: string, project: string, fresh = false) {
    const key = ownerId + ':' + project;
    const pending = this.refreshing.get(key);
    if (pending) return pending;
    const cached = this.handoffs.get(key);
    if (!fresh && cached && Date.now() - cached.at < HANDOFF_MS) return;
    const ready = new Promise<void>(resolve => {
      const timer = setTimeout(resolve, 1000);
      void this.handoff(ownerId, project, fresh).catch(() => null).finally(() => {
        clearTimeout(timer);
        this.refreshing.delete(key);
        resolve();
      });
    });
    this.refreshing.set(key, ready);
    return ready;
  }

  /** The project's latest handoff, cached briefly. Null when the workspace is not linked. */
  async handoff(ownerId: string, project: string, fresh = false): Promise<ContitextHandoff | null> {
    const version = this.linkVersions.get(ownerId);
    const cacheKey = `${ownerId}:${project}`, cached = this.handoffs.get(cacheKey);
    if (!fresh && cached && Date.now() - cached.at < HANDOFF_MS) return cached.value;
    const link = await this.link(ownerId, false);
    if (!link) return null;
    if (!ExactProject.safeParse(project).success) throw new DomainError('contitext_choice_required',409);
    const [owner, name] = project.split('/');
    const status = Status.parse(await this.api(link.token, `/v1/projects/${encodeURIComponent(owner!)}/${encodeURIComponent(name!)}`));
    if (status.full_name !== project) throw new DomainError('contitext_project_unavailable',404);
    const payload = status.latest_handoff?.payload ?? {};
    const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim().slice(0, 2000) : null;
    const value: ContitextHandoff = {project, displayName: status.display_name ?? project, summary: text(payload.summary), nextAction: text(payload.next_action),
      author: status.latest_handoff?.author ?? null, at: status.latest_handoff?.created_at ?? null};
    // A slow background read must not repopulate the cache after disconnect.
    if (this.linkVersions.get(ownerId) !== version) return null;
    this.handoffs.set(cacheKey, {value, at: Date.now()});
    return value;
  }

  /** The room pins a connection, never a copy of its bearer token. */
  async write(row: Delivery) {
    if (!ExactProject.safeParse(row.project).success) return {failure:'project_unavailable'};
    const link = (await this.pool.query<{token:string}>(`SELECT l.token FROM rooms r
      JOIN contitext_links l ON l.connection_id=r.contitext_connection
      JOIN contitext_outbox o ON o.room_id=r.id AND o.binding=r.contitext_binding
      WHERE o.id=$1 AND l.connection_id=$2 AND l.api_url=$3 AND r.contitext_project=$4 AND r.record_milestones`,
      [row.id,row.connection,this.apiUrl,row.project])).rows[0];
    if (!link) return {failure:'sign_in_again'};
    let token: string;
    try { token=this.open(link.token); } catch { return {failure:'sign_in_again'}; }
    const {target,text,next_action} = row.payload;
    const url = `${this.origin}/#room=${row.room_id}&${target.kind}=${target.kind === 'message' ? target.seq : target.id}`;
    const summary = `${text}\nSynauta · ${row.actor.kind} ${row.actor.name} · ${url}`;
    const handoff = row.kind === 'handoff';
    const body = handoff ? {summary,next_action:next_action || 'No further action.'} : {kind:row.kind,text:summary};
    // https://github.com/contitext/contitext/blob/main/docs/api.md#http
    const path = '/v1/projects/'+row.project.split('/').map(encodeURIComponent).join('/')+(handoff?'/handoffs':'/events');
    try {
      const response = await this.fetcher(this.apiUrl+path, {method:'POST', redirect:'error',
        headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},
        body:JSON.stringify({...body,agent:'Synauta',idempotency_key:row.id}), signal:AbortSignal.timeout(8000)});
      if (response.status===401) return {failure:'sign_in_again'};
      if (response.status===403) return {failure:'no_write_permission'};
      if (response.status===404) return {failure:'project_unavailable'};
      if (!response.ok) return {failure:'unavailable'};
      const receipt = z.object({id:z.uuid(),created_at:z.iso.datetime({offset:true})}).parse(await response.json());
      return {failure:null,receipt};
    } catch { return {failure:'unavailable'}; }
  }

  async recording(ownerId:string, roomId:string) {
    const row = (await this.pool.query(`SELECT r.contitext_project AS project,r.record_milestones AS enabled,l.token,
      last.entry_id,last.kind,last.payload->>'text' AS text,last.written_at,pending.failure,pending.id AS pending
      FROM rooms r LEFT JOIN contitext_links l ON l.connection_id=r.contitext_connection AND l.api_url=$3
      LEFT JOIN LATERAL (SELECT * FROM contitext_outbox WHERE room_id=r.id AND binding=r.contitext_binding
        AND written_at IS NOT NULL ORDER BY written_at DESC LIMIT 1) last ON true
      LEFT JOIN LATERAL (SELECT id,failure FROM contitext_outbox WHERE room_id=r.id AND binding=r.contitext_binding
        AND written_at IS NULL ORDER BY attempts DESC,created_at LIMIT 1) pending ON true
      WHERE r.owner_id=$1 AND r.id=$2`,[ownerId,roomId,this.apiUrl])).rows[0];
    if (!row) throw new DomainError('room_not_found',404);
    if (!row.project) return null;
    let linked = false;
    try { linked = Boolean(row.token && this.open(row.token)); } catch { /* require a new sign-in */ }
    const reason = !row.project.includes('/') ? 'choice_required' : !linked ? 'sign_in_again'
      : row.enabled === null ? 'undecided' : !row.enabled ? 'off' : row.failure ?? (row.pending ? 'pending' : row.entry_id ? null : 'empty');
    return {reason,last:row.entry_id ? {id:row.entry_id,kind:row.kind,text:row.text,at:row.written_at.toISOString()} : null};
  }

  private async link(ownerId: string, required = true): Promise<{connectionId:string; account: string; token: string; defaultProject: string | null} | null> {
    const row = (await this.pool.query<{connection_id:string; account: string; token: string; default_project: string | null; api_url: string}>('SELECT * FROM contitext_links WHERE owner_id=$1', [ownerId])).rows[0];
    if (!row || row.api_url !== this.apiUrl) { if (required) throw new DomainError('contitext_not_linked', 409); return null; }
    let token: string;
    try { token = this.open(row.token); }
    catch { if (required) throw new DomainError('contitext_relink_required', 409); return null; }
    return {connectionId:row.connection_id, account: row.account, token, defaultProject: row.default_project};
  }

  private async api(token: string, path: string): Promise<unknown> {
    const response = await this.fetcher(this.apiUrl + path, {headers: {authorization: `Bearer ${token}`, accept: 'application/json'}, signal: AbortSignal.timeout(10000)});
    if (response.status === 401) throw new DomainError('contitext_relink_required', 409);
    if (response.status === 404 || response.status === 403) throw new DomainError('contitext_project_unavailable', 404);
    if (!response.ok) throw new DomainError('contitext_unavailable', 503);
    return response.json();
  }

  private async discover(): Promise<Metadata> {
    if (this.metadata && Date.now() - this.metadata.at < 60 * 60 * 1000) return this.metadata.value;
    const get = async (url: string) => {
      const response = await this.fetcher(url, {headers: {accept: 'application/json'}, signal: AbortSignal.timeout(10000)});
      if (!response.ok) throw new DomainError('contitext_unavailable', 503);
      return response.json();
    };
    const resource = ProtectedResource.parse(await get(`${this.apiUrl}/.well-known/oauth-protected-resource/mcp`));
    const issuer = resource.authorization_servers[0]!.replace(/\/$/, '');
    const server = AuthorizationServer.parse(await get(`${issuer}/.well-known/oauth-authorization-server`));
    if (server.issuer.replace(/\/$/, '') !== issuer) throw new DomainError('contitext_unavailable', 503);
    const value: Metadata = {resource: resource.resource, issuer, authorizationEndpoint: server.authorization_endpoint, tokenEndpoint: server.token_endpoint,
      ...(server.registration_endpoint ? {registrationEndpoint: server.registration_endpoint} : {})};
    this.metadata = {value, at: Date.now()};
    return value;
  }

  /** One public client per authorization server and redirect address, registered once (RFC 7591). */
  private async client(meta: Metadata): Promise<string> {
    const existing = (await this.pool.query<{client_id: string}>('SELECT client_id FROM oauth_clients WHERE issuer=$1 AND redirect_uri=$2', [meta.issuer, this.redirectUri])).rows[0];
    if (existing) return existing.client_id;
    if (!meta.registrationEndpoint) throw new DomainError('contitext_unavailable', 503);
    const response = await this.fetcher(meta.registrationEndpoint, {method: 'POST', headers: {'content-type': 'application/json', accept: 'application/json'}, signal: AbortSignal.timeout(10000),
      body: JSON.stringify({client_name: 'Synauta', client_uri: this.origin, redirect_uris: [this.redirectUri], grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'none', scope: 'context'})});
    if (!response.ok) throw new DomainError('contitext_unavailable', 503);
    const clientId = z.object({client_id: z.string().min(1).max(500)}).parse(await response.json()).client_id;
    await this.pool.query('INSERT INTO oauth_clients(issuer,redirect_uri,client_id) VALUES ($1,$2,$3) ON CONFLICT (issuer,redirect_uri) DO NOTHING', [meta.issuer, this.redirectUri, clientId]);
    return (await this.pool.query<{client_id: string}>('SELECT client_id FROM oauth_clients WHERE issuer=$1 AND redirect_uri=$2', [meta.issuer, this.redirectUri])).rows[0]!.client_id;
  }

  private seal(token: string) {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    return 'v1:' + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
  }
  private open(sealed: string) {
    if (!sealed.startsWith('v1:')) throw new Error('Unknown token format');
    const raw = Buffer.from(sealed.slice(3), 'base64');
    const decipher = createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  }
}
