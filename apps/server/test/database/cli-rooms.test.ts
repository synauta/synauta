// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.5: setting up a room with only the command line. Runs the built CLI against a server on a loopback port, with a
// home folder of its own; the agents, the Contitext server and every sign-in are synthetic.
import { chatClient } from './chat-client.js';
import { testSoftware } from './software.js';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve, type ServerType } from '@hono/node-server';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, WorkItemCreate, type TurnResultInput } from '@synauta/contracts';
import { LocalAttachmentStorage } from '../../src/attachment-storage.js';
import { applyMigrations } from '../../src/database.js';
import { RunnerStore } from '../../src/runner-store.js';
import { createWorkspaces } from '../../src/workspaces.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 12}), cli = fileURLToPath(new URL('../../../../js/cli.mjs', import.meta.url)), ORIGIN = 'https://rooms.example.invalid';
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Ran = {code: number | null; json: Json; error: Json; text: string};
let dir: string, home: string, owner: string, key: string, base: string, server: ServerType, workspaces: ReturnType<typeof createWorkspaces>, store: ProtocolRoomStore, contitext: Server, api: string;
/** The answer to the next request that matches is lost after the server handled it, or `before` it did. */
let lose: {match: string; before?: boolean} | null = null;
/** What the synthetic Contitext server was sent. */
let written: Json[] = [];
/** Display names of synthetic projects that differ from the name in OWNER/NAME. */
let titles: Record<string, string>;

beforeAll(async () => {
  await applyMigrations(pool); dir = await mkdtemp(join(tmpdir(), 'synauta-cli-rooms-'));
  contitext = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += String(chunk);
    const path = req.url!.split('?')[0]!, say = (body: unknown) => res.end(JSON.stringify(body));
    if (path.includes('oauth-protected-resource')) return say({resource: `${api}/mcp`, authorization_servers: [api]});
    if (path.includes('oauth-authorization-server')) return say({issuer: api, authorization_endpoint: `${api}/authorize`, token_endpoint: `${api}/token`, registration_endpoint: `${api}/register`});
    if (path === '/register') return say({client_id: 'synthetic-client'});
    if (path === '/token') return say({access_token: 'ct_synthetic', token_type: 'Bearer'});
    if (path === '/v1/me') return say({user: 'sample'});
    if (path === '/v1/projects') return say(['sample/garden', 'team/garden', 'team/report'].map(full_name => ({full_name, project: full_name, display_name: titles[full_name] ?? full_name.split('/')[1], role: 'writer', state: 'active'})));
    if (req.method === 'POST') { written.push({path, ...JSON.parse(raw) as Json}); return say({id: randomUUID(), created_at: new Date().toISOString(), duplicate: false}); }
    return say({});
  });
  await new Promise<void>(resolve => contitext.listen(0, '127.0.0.1', resolve));
  api = `http://127.0.0.1:${(contitext.address() as AddressInfo).port}`;
});
afterAll(async () => { contitext.close(); await pool.end(); await rm(dir, {recursive: true, force: true}); });
beforeEach(async () => {
  lose = null; written = []; titles = {};
  owner = (await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES('Synthetic owner',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
  key = randomBytes(32).toString('hex'); home = await mkdtemp(join(dir, 'home-')); await writeFile(join(home, 'key'), key, {mode: 0o600});
  workspaces = createWorkspaces({mcpEnabled: true, pool, bootstrapOwner: owner, storage: new LocalAttachmentStorage(dir), ownerToken: key, publicOrigin: ORIGIN, contitextApiUrl: api, ready: async () => {}, loginConfig: {ownerKeyLogin: false}});
  store = new ProtocolRoomStore(pool, owner);
  await new Promise<void>(resolve => {
    server = serve({hostname: '127.0.0.1', port: 0, fetch: async (request, env) => {
      const gone = lose && `${request.method} ${new URL(request.url).pathname}`.includes(lose.match) ? lose : null;
      if (gone) lose = null;
      const response = gone?.before ? new Response() : await workspaces.app.fetch(request, env);
      if (gone) (env as unknown as {outgoing: ServerResponse}).outgoing.destroy();
      return response;
    }}, info => { base = `http://127.0.0.1:${(info as AddressInfo).port}`; resolve(); });
  });
});
afterEach(() => new Promise<void>(resolve => { server.close(() => resolve()); if ('closeAllConnections' in server) server.closeAllConnections(); }));

/** Neither sign-in of the person who runs the tests is used: the home folder is the test's own. */
function run(args: string[], as: 'owner' | 'assistant'): Promise<Ran> {
  const env: NodeJS.ProcessEnv = {PATH: process.env.PATH, HOME: home, SYNAUTA_HOME: home, ...as === 'owner' ? {SYNAUTA_URL: base, SYNAUTA_OWNER_TOKEN_FILE: join(home, 'key')} : {}};
  const child = spawn(process.execPath, [cli, ...args, ...as === 'assistant' ? ['--assistant'] : []], {env}), out: Buffer[] = [], err: Buffer[] = [];
  child.stdout.on('data', d => out.push(d)); child.stderr.on('data', d => err.push(d));
  const json = (text: string) => { try { return JSON.parse(text) as Json; } catch { return {}; } };
  return new Promise(resolve => child.on('close', code => { const text = Buffer.concat(out).toString(), error = Buffer.concat(err).toString(); resolve({code, json: json(text), error: json(error), text: text + error}); }));
}
const mine = (...args: string[]) => run(args, 'owner'), helper = (...args: string[]) => run(args, 'assistant');
async function ok(ran: Promise<Ran>) {
  const r = await ran;
  expect(r.code, r.text).toBe(0); expect(r.text.length).toBeLessThanOrEqual(24000);
  expect(r.json.link).toContain(`${base}/#`); expect(Array.isArray(r.json.next)).toBe(true);
  return r.json;
}
const browser = async (method: string, path: string, body?: object, headers: object = {}) => {
  const {cookie, session} = workspaces.auth.issue(owner);
  return workspaces.app.request(path, {method, headers: {'content-type': 'application/json', cookie, origin: ORIGIN, 'x-synauta-csrf': session.csrf, ...headers}, ...body ? {body: JSON.stringify(body)} : {}});
};
/** The owner signs an assistant in, with a home folder where `synauta login --assistant` would keep it. */
async function assistant(rooms: string[], permissions: object = {}) {
  const secret = randomBytes(32).toString('hex'), json = async (r: Response | Promise<Response>) => await (await r).json() as Json;
  const post = (path: string, body: object, headers: object = {}) => workspaces.app.request(path, {method: 'POST', headers: {'content-type': 'application/json', ...headers}, body: JSON.stringify(body)});
  const made = await json(post('/v1/login-requests', {name: 'Helper', scope: 'assistant', secretHash: createHash('sha256').update(secret).digest('hex')}));
  expect((await browser('POST', `/v1/login-requests/${made.id}/approve`, {code: made.code, rooms, ...permissions})).status).toBe(200);
  const {token} = await json(post('/v1/login-requests/poll', {id: made.id}, {authorization: `Bearer ${secret}`}));
  await mkdir(join(home, 'share', 'cli'), {recursive: true});
  await writeFile(join(home, 'share', 'cli', 'assistant.json'), JSON.stringify({server: base, token, name: 'Helper'}), {mode: 0o600});
}
async function linkContitext() {
  const {url: to} = await (await browser('POST', '/v1/integrations/contitext/link')).json() as {url: string};
  // The flow cookie of the browser that started comes with the redirect back.
  const started = await browser('POST', '/v1/integrations/contitext/link'), {url: at} = await started.json() as {url: string};
  expect(to).toContain('/authorize');
  await workspaces.app.request(`/integrations/contitext/callback?code=good&state=${new URL(at).searchParams.get('state')}`, {headers: {cookie: started.headers.get('set-cookie')!.split(';')[0]!}});
  expect((await pool.query('SELECT 1 FROM contitext_links WHERE owner_id=$1', [owner])).rowCount).toBe(1);
}
const agent = (name: string) => store.createModel({name, providerRef: 'mock', model: name});
const rooms = async () => (await pool.query('SELECT id FROM rooms WHERE owner_id=$1', [owner])).rowCount;

it('lets a permitted assistant set up a room from the command line alone, with or without a project and a repository', {timeout: 90000}, async () => {
  await linkContitext();
  const maker = await agent('Maker'), reviewer = await agent('Reviewer'); await agent('Private agent');
  const repo = await store.admission.createBinding('Garden site'), own = await store.templates.create('mine', {name: 'Garden rules', rules: 'Keep the garden tidy.', description: '', suggestedAuthorization: {level:'hands_off', rows:{spend:'never'}}}, false);
  await assistant([], {createRooms: {agentIds: [maker.id, reviewer.id], projects: ['team/garden']}});
  // The choices are only those the owner allowed.
  expect((await ok(helper('template', 'list'))).templates).toEqual(expect.arrayContaining([expect.objectContaining({id: 'general'}), {id: own.id, name: 'Garden rules', version: 1, from: 'the owner'}]));
  expect(await ok(helper('room', 'options'))).toMatchObject({agents: [{id: maker.id, name: 'Maker'}, {id: reviewer.id, name: 'Reviewer'}], repositories: [{id: repo.id, name: 'Garden site'}]});
  expect((await ok(helper('contitext', 'project', 'list'))).projects).toEqual([{id: 'team/garden', name: expect.any(String), role: 'writer'}]);
  const chat = await chatClient(workspaces,owner,{rooms:[],createRooms:{agentIds:[maker.id,reviewer.id],projects:['team/garden']}});
  expect(await chat.call('room_choices',{action:'projects'})).toMatchObject({projects:[{id:'team/garden'}]});
  const chosen = {action:'create',title:'Park',agents:'Maker,Reviewer',project:'team/garden',template:'general',repository:'Garden site'};
  for (const extra of [{project:'sample/garden'},{agents:'Private agent'}])
    expect(await chat.call('rooms',{...chosen,...extra},true)).toMatchObject({error:'room_choice_unavailable',link:ORIGIN+'/#access'});
  const created = await chat.call('rooms',chosen);
  expect(created).toMatchObject({project:'team/garden',repository:{id:repo.id},agents:[{handle:'@maker'},{handle:'@reviewer'}]});
  expect(await chat.call('rooms',{action:'show',room:created.id})).toEqual(created);
  const send = {action:'send',room:created.id,text:'Plant beans.',key:randomUUID()};
  const message = await chat.call('messages',send);
  expect(await chat.call('messages',send)).toEqual(message);
  expect(await chat.call('messages',{action:'list',room:created.id})).toMatchObject({messages:expect.arrayContaining([expect.objectContaining({body:send.text})])});
  const save = {room:created.id,message:message.seq,kind:'decision'};
  expect(await chat.call('save_to_project',save)).toMatchObject({result:'saved',project:'team/garden'});
  expect(await chat.call('save_to_project',save)).toMatchObject({result:'already_saved'});
  await chat.client.close();
  const made = await ok(helper('room', 'create', '--title', 'Garden', '--template', 'garden rules', '--project', 'team/garden', '--repository', 'Garden site', '--agents', 'Maker, Reviewer', '--mode', 'collaborative'));
  expect(made).toMatchObject({title: 'Garden', mode: 'collaborative', template: {id: own.id, name: 'Garden rules', version: 1}, project: 'team/garden', recording: 'on', repository: {id: repo.id, name: 'Garden site'}, agents: [{handle: '@maker', name: 'Maker', enabled: true}, {handle: '@reviewer', name: 'Reviewer', enabled: true}]});
  expect(await ok(helper('room', 'show', '--room', 'Garden'))).toEqual(made);
  expect(made.next[0]).toMatch(/^synauta work plan --room \S+ --planner HANDLE --goal FILE --assistant$/);
  const fromOwner = await ok(mine('room', 'create', '--title', 'Yard', '--template', own.id));
  for (const id of [made.id, fromOwner.id])
    expect(await store.getRoom(id)).toMatchObject({rules:own.rules, authorization:{level:'balanced',rows:{}}, exceptions:[]});
  // Neither is needed, and the owner's default project is not used unasked.
  expect(await ok(helper('room', 'create', '--title', 'Plain', '--template', 'general', '--agents', 'Maker', '--mode', 'collaborative'))).toMatchObject({project: null, repository: null, template: {id: 'general'}});
  expect(await ok(helper('room', 'create', '--title', 'Bare', '--template', 'general', '--project', 'none', '--repository', 'none', '--agents', 'none'))).toMatchObject({project: null, repository: null, agents: [], mode: 'human-led'});
});

it('names what is missing when an assistant may not do it, and makes nothing', {timeout: 90000}, async () => {
  await linkContitext();
  const maker = await agent('Maker'); await agent('Private agent');
  const room = await store.createRoom({title: 'Garden', contitextProject: 'team/garden', rulesTemplate: 'general'}), access = `${base}/#access`;
  await store.addParticipant(room.id, {agentId: maker.id});
  await assistant([room.id], {startPlans: true, acceptWork: true});
  const create = ['room', 'create', '--title', 'New', '--template', 'general'], denied = {code: 5, error: {error: 'assistant_permission_required', permission: 'create_rooms', message: expect.stringContaining('Create rooms'), link: access}};
  for (const args of [create, ['template', 'list'], ['room', 'options'], ['contitext', 'project', 'list']]) expect(await helper(...args), args.join(' ')).toMatchObject(denied);
  // It reads the room it has, and changes none of this in it.
  expect(await ok(helper('room', 'show', '--room', room.id))).toMatchObject({template: {id: 'general'}, project: 'team/garden', agents: [{name: 'Maker'}]});
  await pool.query("UPDATE access_tokens SET create_rooms=$2 WHERE owner_id=$1 AND scope='assistant'", [owner, {agentIds: [maker.id], projects: ['team/garden']}]);
  for (const args of [['room', 'set', '--room', room.id, '--project', 'none'], ['participant', 'add', '--room', room.id, '--agent', 'Maker']]) expect(await helper(...args)).toMatchObject({code: 5, error: {error: 'assistant_not_allowed', link: `${base}/#room=${room.id}&settings`}});
  // What exists and what does not get the same answer, with what it may use.
  const refused = async (...args: string[]) => { const r = await helper(...create, ...args); expect(r).toMatchObject({code: 5, error: {error: 'room_choice_unavailable', link: access}}); return r.error; };
  expect((await refused('--agents', 'Maker,Private agent')).choices).toEqual([{id: maker.id, name: 'Maker'}]);
  await refused('--agents', 'Nobody');
  expect((await refused('--project', 'team/report')).choices).toMatchObject([{id: 'team/garden'}]);
  await refused('--project', 'team/missing');
  expect(await helper('room', 'create', '--title', 'New')).toMatchObject({code: 2, error: {choices: expect.arrayContaining([{id: 'general', name: 'General'}])}});
  expect(await helper(...create, '--repository', 'Missing')).toMatchObject({code: 6, error: {error: 'repository_not_found'}});
  expect(await helper('room', 'show', '--room', randomUUID())).toMatchObject({code: 6});
  expect(await helper('room', 'create', '--title', 'New', '--template', 'general', '--text', 'x')).toMatchObject({code: 2});
  expect(await rooms()).toBe(1);
});

it('takes OWNER/NAME only as that project, never as the display name of another', {timeout: 90000}, async () => {
  await linkContitext(); titles = {'team/report': 'sample/garden', 'sample/garden': 'Beds'};
  await assistant([], {createRooms: {agentIds: [], projects: ['team/report']}});
  const create = ['room', 'create', '--title', 'Other', '--template', 'general', '--project'];
  expect(await helper(...create, 'sample/garden')).toMatchObject({code: 5, error: {error: 'room_choice_unavailable', choices: [{id: 'team/report', name: 'sample/garden'}], link: `${base}/#access`}});
  expect(await rooms()).toBe(0);
  // The same for the owner, whose choices are all projects: a missing one is not replaced, and an existing one is itself.
  titles = {'team/report': 'sample/missing', 'team/garden': 'Report'};
  expect(await mine(...create, 'sample/missing')).toMatchObject({code: 6, error: {error: 'project_not_found'}});
  expect(await rooms()).toBe(0);
  const {id} = await ok(mine(...create, 'sample/garden')), before = await store.getRoom(id);
  expect(before.contitextProject).toBe('sample/garden');
  expect(await mine('room', 'set', '--room', id, '--template', 'software', '--project', 'sample/missing')).toMatchObject({code: 6, error: {error: 'project_not_found'}});
  // A short name that is the display name of one and the name of another is not guessed either.
  expect(await mine('room', 'set', '--room', id, '--project', 'report')).toMatchObject({code: 2, error: {error: 'ambiguous_name', choices: [{id: 'team/garden'}, {id: 'team/report'}]}});
  expect(await store.getRoom(id)).toEqual(before);
});

it('lets the owner change a room and add agents by name, once, and lists the choices for an ambiguous name', {timeout: 90000}, async () => {
  await linkContitext();
  const maker = await agent('Maker'), twin = await agent('Twin'), other = await agent('Twin'); await agent('Reviewer');
  const room = await ok(mine('room', 'create', '--title', 'Garden', '--project', 'none')), id = room.id as string;
  expect(room).toMatchObject({template: null, mode: 'human-led', project: null, agents: []});
  expect(await ok(mine('participant', 'add', '--room', 'Garden', '--agent', 'Maker'))).toMatchObject({agents: [{handle: '@maker', id: maker.id}]});
  expect((await ok(mine('participant', 'add', '--room', id, '--agent', 'maker'))).agents).toHaveLength(1);
  for (const args of [['participant', 'add', '--room', id, '--agent', 'Twin'], ['room', 'set', '--room', id, '--agents', 'Maker,Twin'], ['room', 'create', '--title', 'Two', '--agents', 'Twin']]) {
    const r = await mine(...args); expect(r).toMatchObject({code: 2, error: {error: 'ambiguous_name'}});
    expect(r.error.choices.map((c: Json) => c.id).sort()).toEqual([twin.id, other.id].sort());
  }
  expect(await mine('room', 'set', '--room', id, '--project', 'garden')).toMatchObject({code: 2, error: {error: 'ambiguous_name', choices: [{id: 'sample/garden'}, {id: 'team/garden'}]}});
  const changed = await ok(mine('room', 'set', '--room', id, '--template', 'General', '--project', 'report', '--agents', `Reviewer,${twin.id}`));
  expect(changed).toMatchObject({template: {id: 'general'}, project: 'team/report', recording: 'on'});
  expect(changed.agents.filter((a: Json) => a.enabled).map((a: Json) => a.name).sort()).toEqual(['Reviewer', 'Twin']);
  expect((await ok(mine('room', 'set', '--room', id, '--agents', 'Maker', '--project', 'none'))).agents.map((a: Json) => [a.handle, a.enabled]).sort()).toEqual([['@maker', true], ['@reviewer', false], ['@twin', false]]);
  // A change that stops part way says what was changed and what was not.
  lose = {match: `POST /v1/rooms/${id}/participants`, before: true};
  const part = await mine('room', 'set', '--room', id, '--template', 'software', '--agents', `Maker,${other.id}`);
  expect(part).toMatchObject({code: 8, error: {message: expect.stringMatching(/^Changed: template; add Maker\. Not known: add Twin\./), next: [expect.stringContaining('room show')]}});
  expect(await mine('room', 'set', '--room', id)).toMatchObject({code: 2}); expect(await mine('room', 'nonsense')).toMatchObject({code: 1});
  // The earlier form still answers as it did.
  expect(await mine('participant', 'add', '--room', id, '--model', maker.id, '--handle', 'second', '--name', 'Second')).toMatchObject({code: 0, json: {handle: 'second', modelId: maker.id}});
});

it('leaves no half-made room, and says when a room exists although the answer was lost', {timeout: 90000}, async () => {
  const maker = await agent('Maker'); await assistant([], {createRooms: {agentIds: [maker.id], projects: []}});
  const create = (title: string) => helper('room', 'create', '--title', title, '--template', 'general', '--agents', 'Maker');
  // The agent goes away between the lookup and the creation: the whole room is refused.
  await pool.query('ALTER TABLE room_participants ADD CONSTRAINT synthetic_refusal CHECK (display_name<>\'Maker\') NOT VALID');
  try { expect((await create('Never')).code).not.toBe(0); expect(await rooms()).toBe(0); } finally { await pool.query('ALTER TABLE room_participants DROP CONSTRAINT synthetic_refusal'); }
  lose = {match: 'POST /v1/rooms'};
  const lost = await create('Garden');
  expect(lost).toMatchObject({code: 8, error: {error: 'answer_lost', message: expect.stringContaining('the room exists'), next: [expect.stringContaining('room show --room')]}});
  expect(await ok(helper(...lost.error.next[0].split(' ').slice(1, -1)))).toMatchObject({title: 'Garden', agents: [{name: 'Maker'}]});
  lose = {match: 'POST /v1/rooms', before: true};
  expect(await create('Second')).toMatchObject({code: 8, error: {error: 'answer_lost', message: expect.stringContaining('no such room so far')}});
  expect(await rooms()).toBe(1);
  // Created, but the look at it afterwards failed.
  lose = {match: '/participants'};
  expect(await create('Third')).toMatchObject({code: 8, error: {error: 'created_not_shown', message: expect.stringContaining('was created with everything you chose')}});
  expect(await rooms()).toBe(2);
});

it('saves a message to the project of the room once, also after a lost answer', {timeout: 90000}, async () => {
  await linkContitext();
  const room = await store.createRoom({title: 'Garden', contitextProject: 'team/garden'}), hidden = await store.createRoom({title: 'Hidden', contitextProject: 'team/report'});
  await assistant([room.id]);
  const first = (await store.postMessage(room.id, 'We plant beans.', randomUUID())).message, second = (await store.postMessage(room.id, 'Which soil?', randomUUID())).message;
  const save = (message: string, kind: string) => helper('contitext', 'save', '--room', 'Garden', '--message', message, '--kind', kind);
  const entries = async () => (await pool.query("SELECT kind FROM contitext_outbox WHERE room_id=$1 ORDER BY created_at", [room.id])).rows.map(r => r.kind as string);
  lose = {match: '/contitext/save'};
  expect(await save(String(first.seq), 'decision')).toMatchObject({code: 8, error: {error: 'answer_lost', message: expect.stringContaining('never saved twice')}});
  expect(await ok(save(String(first.seq), 'decision'))).toMatchObject({result: 'already_saved', project: 'team/garden'});
  expect(await ok(save(first.id, 'question'))).toMatchObject({result: 'already_saved'});
  expect(await ok(save(`#${second.seq}`, 'question'))).toMatchObject({result: 'saved', message: second.seq, link: `${base}/#room=${room.id}&message=${second.seq}`});
  expect((await entries()).sort()).toEqual(['decision', 'question']);
  for (let i = 0; i < 4; i++) await workspaces.deliverProjectEntry();
  expect(written.map(w => w.path)).toEqual(['/v1/projects/team/garden/events', '/v1/projects/team/garden/events']);
  expect(await save('999', 'decision')).toMatchObject({code: 6, error: {error: 'message_not_found'}});
  expect(await save(randomUUID(), 'decision')).toMatchObject({code: 6});
  expect(await save('1', 'handoff')).toMatchObject({code: 2}); expect(await save('one', 'decision')).toMatchObject({code: 2});
  expect(await helper('contitext', 'save', '--room', hidden.id, '--message', '1', '--kind', 'decision')).toMatchObject({code: 6});
  for (const patch of [{recordMilestones: false}, {contitextProject: null}]) {
    await store.updateRoom(room.id, patch);
    expect(await save(String(second.seq), 'question')).toMatchObject({code: 7, error: {error: 'recording_disabled', link: `${base}/#room=${room.id}&settings`}});
  }
});

it('shows an assistant only that a personal-link sign-in waits, also after it was refreshed', {timeout: 90000}, async () => {
  const runners = new RunnerStore(store), a = await agent('Maker'), b = await agent('Reviewer'), room = await store.createRoom({title: 'Garden', mode: 'collaborative'});
  for (const m of [a, b]) await runners.register(m.executionTarget.slice(7), {protocol: 'v1', software: testSoftware, features: ['task-handoff', 'execution-timing', 'dispatch', 'tool-sign-in', 'sign-in-on-open'] as never, instances: [{id: m.id, capabilities: chatCapabilities}], repositoryBindings: []});
  const [maker, reviewer] = [await store.addParticipant(room.id, {agentId: a.id}), await store.addParticipant(room.id, {agentId: b.id})];
  const item = await store.work.create(room.id, WorkItemCreate.parse({title: 'Notes', brief: 'Publish the notes.', acceptance: ['Published'], makerId: maker.id, reviewerIds: [reviewer.id]}));
  await assistant([room.id], {startPlans: true, acceptWork: true});
  const turn = async (result: TurnResultInput) => {
    const w = (await runners.claim(a.executionTarget.slice(7), randomUUID())).work!, lease = {runId: w.lease.runId, fencingToken: w.lease.fencingToken};
    await runners.event(a.executionTarget.slice(7), EventPost.parse({...lease, sequence: 1, event: {type: 'turn_result', result}}));
    await runners.complete(a.executionTarget.slice(7), CompletePost.parse({...lease, status: 'succeeded', text: 'Synthetic turn reply'}));
  };
  const chat = await chatClient(workspaces,owner,{rooms:[room.id],startPlans:true,acceptWork:true});
  const link = {flow: 'link', tool: 'Example', instructions: ''} as const, request = async () => (await store.work.get(item.id)).item.signIn!.requestId;
  const issue = (marker: string) => turn({type: 'sign_in', signIn: {...link, url: `https://login.example.com/${marker}?state=${'a'.repeat(40)}`, expiresAt: new Date(Date.now() + 900000).toISOString(), account: 'Team', remaining: 1, choice: 'Select Work.'}});
  const renew = async () => store.work.decide(item.id, 'answer', '', [], {requestId: await request(), outcome: 'renew'});
  const seen = async () => {
    const all = await Promise.all([helper('inbox'), helper('watch', '--item', item.id, '--minutes', '1'), helper('work', 'show', '--item', item.id), helper('work', 'show', '--item', item.id, '--full'), helper('room', 'show', '--room', room.id), helper('rooms', 'history', '--room', room.id)]);
    for (const r of all) { expect(r.code, r.text).toBe(0); expect(r.text).not.toContain('login.example.com'); expect(r.text).not.toContain('synthetic-marker'); }
    const wait = all[0]!.json.waiting[0];
    expect(wait).toMatchObject({needs: 'sign_in'});
    const inbox = await chat.call('inbox');
    expect(inbox.waiting).toMatchObject([{id:wait.id,needs:'sign_in',question:'Sign-in pending.'}]);
    const views = [inbox,await chat.call('work',{action:'show',item:item.id}),await chat.call('watch',{item:item.id}),
      await chat.call('messages',{action:'list',room:room.id}),await chat.call('files',{action:'list',room:room.id})];
    expect(JSON.stringify(views)).not.toMatch(/login.example.com|synthetic-marker|Select Work|signed-in|renew-sign-in/);
    for (const choice of [{choose:1},{text:'Signed in.'}])
      await chat.call('work',{action:'answer',item:item.id,wait:wait.id,...choice},true);
    // Only the owner acts on it. The assistant gets the page, and can stop the item as at any time.
    expect(wait.exits.length).toBeGreaterThan(0);
    for (const e of wait.exits as Json[]) { if (e.command) expect(e.command).toContain('work stop'); else expect(e).toMatchObject({needs: 'the owner', link: expect.stringContaining(item.id)}); }
    return wait.id as string;
  };
  await turn({type: 'sign_in', signIn: {...link, deferred: true}}); const asked = await seen();
  await renew(); await issue('synthetic-marker-one'); const one = await seen();
  // A watch goes on when its connection was lost meanwhile, and reports the refreshed wait.
  const watching = helper('watch', '--item', item.id, '--minutes', '1', '--seen', one);
  await new Promise(resolve => setTimeout(resolve, 1500)); lose = {match: `GET /v1/work/${item.id}`};
  await expect.poll(() => lose, {timeout: 10000}).toBeNull();
  await renew(); await issue('synthetic-marker-two'); const two = await seen(), watched = await watching;
  expect(watched).toMatchObject({code: 0, json: {result: 'needs_person', waiting: [{id: two, needs: 'sign_in'}]}}); expect(watched.text).not.toContain('synthetic-marker');
  expect(new Set([asked, one, two]).size).toBe(3);
  for (const action of ['signed-in', 'renew-sign-in', 'decline-sign-in']) {
    expect(await helper('work', action, '--item', item.id, '--wait', one)).toMatchObject({code: 7});
    expect(await helper('work', action, '--item', item.id, '--wait', two)).toMatchObject({code: 5, error: {error: 'assistant_not_allowed'}});
  }
  for (const args of [['--text', 'Signed in.'], ['--choose', '1']]) expect((await helper('work', 'answer', '--item', item.id, '--wait', two, ...args)).code).not.toBe(0);
  expect(await seen()).toBe(two);
  await chat.client.close();
  expect((await mine('work', 'show', '--item', item.id, '--full')).text).not.toContain('synthetic-marker');
});
