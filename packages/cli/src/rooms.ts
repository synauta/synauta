// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.5: setting up a room from the command line: its template, Contitext project, repository and agents, the
// choices for each, and saving an entry to its project. The same answers, errors and exit codes as loop.ts.
import { EntityId, type Message, type Room, type RoomParticipant } from '@synauta/contracts';
import { CliError, EXIT, short, usage } from './answer.js';
import { Loop, type Answer } from './loop.js';

type Choice = {id: string; name: string};
type Options = {agents: Choice[]; repositories: Choice[]; templates: (Choice & {scope: string; version: number})[]};
type Project = {fullName: string; displayName: string; role: string};
type Kind = 'agent' | 'repository' | 'template' | 'project';

const ROOM = ['create', 'show', 'set', 'options'];
/** Whether these words are a command of this file. The other room and participant commands answer as before 0.4.4. */
export const isRoomCommand = (words: readonly string[], byAgentName: boolean) =>
  ['template', 'contitext'].includes(words[0] ?? '') || (words[0] === 'room' && ROOM.includes(words[1] ?? '')) || (words[0] === 'participant' && words[1] === 'add' && byAgentName);

/** The CLI's words for a room mode, as the web shows them. */
export function roomMode(value: string): 'collaborative' | 'human_only' {
  if (value === 'collaborative') return 'collaborative';
  if (['human-led', 'human_only', 'human-only'].includes(value)) return 'human_only';
  throw usage('--mode must be collaborative or human-led');
}

export class Rooms extends Loop {
  override async main(command: string, action: string): Promise<Answer> {
    switch (`${command} ${action}`) {
      case 'room create': return {answer: await this.create()};
      case 'room show': { this.allowed('room show', 'room'); return {answer: await this.shown(await this.current())}; }
      case 'room set': return {answer: await this.set()};
      case 'room options': return {answer: await this.choices()};
      case 'participant add': return {answer: await this.add()};
      case 'template list': return {answer: await this.templates()};
      case 'contitext project list': return {answer: await this.projects()};
      case 'contitext save': return {answer: await this.save()};
    }
    if (command === 'template') throw usage('Use template list');
    if (command === 'contitext') throw usage('Use contitext project list, or contitext save --room ROOM --message N --kind decision|question');
    return super.main(command, action);
  }

  /** The owner gives an assistant Create rooms, and its agents and projects, under Account → Access. */
  private async granted<T>(path: string) {
    try { return await this.get<T>(path); }
    catch (e) { throw e instanceof CliError && e.details.permission === 'create_rooms' ? new CliError(`${e.message} It is under Access in the account menu.`, e.exit, e.code, {...e.details, link: this.page.access}) : e; }
  }
  private options() { return this.granted<Options>('/v1/room-options'); }
  private projectList() { return this.granted<Project[]>('/v1/integrations/contitext/projects'); }

  /**
   * What --agents, --project and the like name: an id, or a name, also in other capitals. Several matches are listed, never guessed.
   * OWNER/NAME is only ever that project: another one may have it as its display name, with other people who read it.
   */
  private pick<T extends Choice>(kind: Kind, value: string, list: readonly T[]): T {
    const same = (test: (c: T) => boolean) => list.filter(test), lower = value.toLowerCase();
    const found = kind === 'project'
      ? same(value.includes('/') ? c => c.id === value : c => c.name.toLowerCase() === lower || c.id.split('/')[1]?.toLowerCase() === lower)
      : [same(c => c.id === value), same(c => c.name === value), same(c => c.name.toLowerCase() === lower)].find(l => l.length) ?? [];
    if (found.length === 1) return found[0]!;
    const choices = (found.length ? found : list).map(({id, name}) => ({id, name}));
    if (found.length) throw new CliError(`Several choices are named "${short(value, 100)}". Use the id of the one you mean.`, EXIT.usage, 'ambiguous_name', {choices});
    // An assistant learns only what it may use, not whether something else exists.
    if (this.assistant && (kind === 'agent' || kind === 'project')) throw new CliError(`This assistant may not use the ${kind} "${short(value, 100)}", or there is none. Use one of its choices, or ask the owner to allow it under Access in the account menu.`, EXIT.notAllowed, 'room_choice_unavailable', {choices, link: this.page.access});
    throw new CliError(`There is no ${kind} "${short(value, 100)}" to choose.`, EXIT.notFound, `${kind}_not_found`, {choices});
  }
  private agentsOf(options: Options) {
    if (this.text('agents') === 'none') return [];
    const chosen = this.text('agents').split(',').map(n => n.trim()).filter(Boolean).map(n => this.pick('agent', n, options.agents));
    const agents = [...new Map(chosen.map(a => [a.id, a])).values()];
    if (!agents.length || agents.length > 16) throw usage('--agents takes 1 to 16 agents, separated by commas, or none');
    return agents;
  }
  /** The template, repository and project that the options name; `none` is null and what is not given is left out. */
  private async settings(options: Options | null) {
    const one = (key: 'template' | 'repository', list: readonly Choice[]) => this.values[key] === 'none' ? null : this.pick(key, this.text(key), list).id;
    return {
      ...this.has('template') ? {rulesTemplate: one('template', options!.templates)} : {},
      ...this.has('repository') ? {repositoryBindingId: one('repository', options!.repositories)} : {},
      ...this.has('project') ? {contitextProject: this.values.project === 'none' ? null : this.pick('project', this.text('project'), (await this.projectList()).map(p => ({id: p.fullName, name: p.displayName}))).id} : {},
    };
  }

  private async current() { const id = await this.room(); this.link = this.page.room(id); return this.get<Room>(`/v1/rooms/${id}`); }
  private async shown(room: Room) {
    this.link = this.page.room(room.id);
    // Names of a template or repository need the choices, which an assistant without Create rooms does not get.
    const [options, seats] = await Promise.all([this.options().catch((e: unknown) => { if (e instanceof CliError && (e.exit === EXIT.notAllowed || e.code === 'server_too_old')) return null; throw e; }), this.get<RoomParticipant[]>(`/v1/rooms/${room.id}/participants`)]);
    const named = (list: readonly Choice[] | undefined, id: string) => { const name = list?.find(c => c.id === id)?.name; return {id, ...name ? {name} : {}}; };
    const working = seats.some(s => s.enabled), collaborative = room.mode === 'collaborative';
    return {
      ...room.code ? {code: room.code} : {}, id: room.id, title: room.title, status: room.status, mode: collaborative ? 'collaborative' : 'human-led',
      template: room.rulesTemplate ? {...named(options?.templates, room.rulesTemplate), ...room.rulesTemplateVersion ? {version: room.rulesTemplateVersion} : {}} : null,
      project: room.contitextProject, ...room.contitextProject ? {recording: room.recordMilestones ? 'on' : room.recordMilestones === false ? 'off' : 'not decided by the owner yet'} : {},
      repository: room.repositoryBindingId ? named(options?.repositories, room.repositoryBindingId) : null,
      agents: seats.map(s => ({handle: `@${s.handle}`, name: options?.agents.find(a => a.id === s.modelId)?.name ?? s.displayName, id: s.modelId, enabled: s.enabled, available: s.available})),
      link: this.link,
      next: [...working && collaborative ? [this.run('work', 'plan', '--room', room.id, '--planner', 'HANDLE', '--goal', 'FILE')] : [],
        ...this.assistant ? [] : [...working ? [] : [this.run('participant', 'add', '--room', room.id, '--agent', 'NAME')], ...collaborative ? [] : [this.run('room', 'mode', '--room', room.id, '--mode', 'collaborative')]]],
    };
  }

  private async create() {
    this.allowed('room create', 'title', 'mode', 'template', 'project', 'repository', 'agents');
    const title = this.text('title').trim(), mode = this.has('mode') ? {mode: roomMode(this.text('mode'))} : {};
    // For an assistant always, so that a missing permission is named before anything else.
    const options = this.assistant || ['template', 'repository', 'agents'].some(k => this.has(k)) ? await this.options() : null;
    if (this.assistant && (!this.has('template') || this.values.template === 'none')) throw new CliError('An assistant needs a template for a new room. Choose one with --template.', EXIT.usage, 'usage', {choices: options!.templates.map(({id, name}) => ({id, name}))});
    const agents = this.has('agents') ? {agentIds: this.agentsOf(options!).map(a => a.id)} : {}, body = {title, ...mode, ...await this.settings(options), ...agents};
    const titled = async () => (await this.get<Room[]>('/v1/rooms')).filter(r => r.title === title), before = new Set((await titled()).map(r => r.id));
    let room: Room;
    // The server makes the room with all of this in one step, or makes none.
    try { room = await this.request('/v1/rooms', body) as Room; }
    catch (e) {
      if (!(e instanceof CliError) || e.exit !== EXIT.unreachable) throw e;
      const made = await titled().then(all => all.filter(r => !before.has(r.id)), () => null), list = this.run('room', 'list');
      if (made?.length) throw new CliError(`The answer was lost, but the room exists: ${made.map(r => r.code || r.id).join(', ')}. Do not create it again.`, e.exit, 'answer_lost', {next: made.map(r => this.run('room', 'show', '--room', r.id))});
      throw new CliError(made ? 'The answer was lost, and there is no such room so far. Look once more before you create it again.' : 'The answer was lost, so the room may exist. Look for it before you create it again.', e.exit, 'answer_lost', {next: [list]});
    }
    try { return await this.shown(room); }
    catch (e) { throw e instanceof CliError ? new CliError(`The room ${room.code || room.id} was created with everything you chose, but it could not be shown: ${e.message}`, e.exit, 'created_not_shown', {link: this.page.room(room.id), next: [this.run('room', 'show', '--room', room.id)]}) : e; }
  }

  /** The room, for a change that only the owner makes. An assistant chooses these when it creates a room. */
  private async changeable() {
    const room = await this.current();
    if (this.assistant) throw new CliError('An assistant may not change the template, project, repository or agents of a room. Only the owner can, in Synauta.', EXIT.notAllowed, 'assistant_not_allowed', {link: this.page.settings(room.id)});
    return room;
  }
  /** Has an agent in the room once, also when the command is repeated. */
  private async seated(roomId: string, agent: Choice, seats: RoomParticipant[]) {
    const own = seats.filter(s => s.modelId === agent.id);
    if (own.some(s => s.enabled)) return;
    await (own[0] ? this.request(`/v1/rooms/${roomId}/participants/${own[0].id}`, {enabled: true}, {method: 'PATCH'}) : this.request(`/v1/rooms/${roomId}/participants`, {agentId: agent.id}));
  }
  private async set() {
    const keys = ['template', 'project', 'repository', 'agents'];
    this.allowed('room set', 'room', ...keys);
    if (!keys.some(k => this.has(k))) throw usage('Say what to change: --template, --project, --repository or --agents');
    const room = await this.changeable(), options = keys.some(k => k !== 'project' && this.has(k)) ? await this.options() : null;
    // Everything is looked up before anything is changed.
    const patch = await this.settings(options), agents = this.has('agents') ? this.agentsOf(options!) : null, seats = agents ? await this.get<RoomParticipant[]>(`/v1/rooms/${room.id}/participants`) : [];
    const steps: [string, () => Promise<unknown>][] = [
      ...Object.keys(patch).length ? [[keys.filter(k => k !== 'agents' && this.has(k)).join(', '), () => this.request(`/v1/rooms/${room.id}`, patch, {method: 'PATCH'})] as [string, () => Promise<unknown>]] : [],
      ...(agents ?? []).map((a): [string, () => Promise<unknown>] => [`add ${a.name}`, () => this.seated(room.id, a, seats)]),
      ...agents ? seats.filter(s => s.enabled && !agents.some(a => a.id === s.modelId)).map((s): [string, () => Promise<unknown>] => [`turn off @${s.handle}`, () => this.request(`/v1/rooms/${room.id}/participants/${s.id}`, {enabled: false}, {method: 'PATCH'})]) : [],
    ];
    const done: string[] = [];
    for (const [name, change] of steps) {
      try { await change(); done.push(name); }
      catch (e) { throw e instanceof CliError ? new CliError(`${done.length ? `Changed: ${done.join('; ')}. ` : ''}${e.exit === EXIT.unreachable ? 'Not known' : 'Not changed'}: ${name}. ${e.message}`, e.exit, e.code, {...e.details, next: [this.run('room', 'show', '--room', room.id)]}) : e; }
    }
    return this.shown(await this.get<Room>(`/v1/rooms/${room.id}`));
  }
  private async add() {
    this.allowed('participant add --agent', 'room', 'agent');
    const name = this.text('agent'), room = await this.changeable(), agent = this.pick('agent', name, (await this.options()).agents);
    await this.seated(room.id, agent, await this.get<RoomParticipant[]>(`/v1/rooms/${room.id}/participants`));
    return this.shown(room);
  }

  private async choices() {
    this.allowed('room options');
    const {agents, repositories} = await this.options();
    this.link = this.page.rooms;
    return {agents, repositories, link: this.link, next: [this.run('template', 'list'), this.run('contitext', 'project', 'list')]};
  }
  private async templates() {
    this.allowed('template list');
    const {templates} = await this.options();
    this.link = this.page.rooms;
    return {templates: templates.map(t => ({id: t.id, name: t.name, version: t.version, from: t.scope === 'mine' ? 'the owner' : 'this Synauta'})), link: this.link, next: [this.run('room', 'create', '--title', 'TITLE', '--template', 'TEMPLATE', '--mode', 'collaborative')]};
  }
  private async projects() {
    this.allowed('contitext project list');
    const projects = await this.projectList();
    this.link = this.page.rooms;
    return {projects: projects.map(p => ({id: p.fullName, name: p.displayName, role: p.role})), link: this.link, next: []};
  }

  /** Like Save to project on a message. The server keeps one entry for a message, so repeating this writes nothing more. */
  private async save() {
    this.allowed('contitext save', 'room', 'message', 'kind');
    const kind = this.text('kind'), wanted = this.text('message').replace(/^#/, '');
    if (!['decision', 'question'].includes(kind)) throw usage('--kind must be decision or question');
    const seq = /^[1-9]\d{0,9}$/.test(wanted) ? Number(wanted) : null;
    if (!seq && !EntityId.safeParse(wanted).success) throw usage('--message must be the number of a message, or its id');
    const room = await this.current();
    if (!room.contitextProject || !room.recordMilestones) throw new CliError(room.contitextProject ? 'Recording to the project is off in this room, so nothing was saved. The owner can turn it on in the room\'s settings.' : 'The room has no Contitext project, so nothing was saved. The owner can choose one in the room\'s settings.', EXIT.conflict, 'recording_disabled', {link: this.page.settings(room.id)});
    let messageId = wanted;
    if (seq) {
      const found = (await this.get<{messages: Message[]}>(`/v1/rooms/${room.id}/messages?after=${seq - 1}&limit=1`)).messages.find(m => m.seq === seq);
      if (!found) throw new CliError(`The room has no message ${seq}.`, EXIT.notFound, 'message_not_found');
      messageId = found.id; this.link = this.page.message(room.id, seq);
    }
    let queued: boolean;
    try { ({queued} = await this.request(`/v1/rooms/${room.id}/contitext/save`, {messageId, kind, project: room.contitextProject}) as {queued: boolean}); }
    catch (e) { throw e instanceof CliError && e.exit === EXIT.unreachable ? new CliError('The answer was lost, so the entry may be saved. Run the same command again: a message is never saved twice.', e.exit, 'answer_lost') : e; }
    return {result: queued ? 'saved' : 'already_saved', summary: queued ? `Saved as a ${kind}. Synauta sends it to ${room.contitextProject} in the background.` : 'This message was saved before, so nothing was written again.', project: room.contitextProject, message: seq ?? messageId, link: this.link, next: [this.run('room', 'show', '--room', room.id)]};
  }
}
