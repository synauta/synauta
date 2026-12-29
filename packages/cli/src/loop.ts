// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.4: `synauta inbox`, `plan`, `watch`, `work` and `file`: the whole loop of a plan from the command line.

import { answerByNumber, CODE_RULE, readyQuestion, EntityId, named, parseCode, type CodeTarget, FINISH_BRANCHES, WORK_LIMIT_MAXIMUMS, type Approval, type Attachment, type Message, type StepApproval, type WaitingRequestItem, type WorkItem, type WorkItemInput, type WorkPlan } from '@synauta/contracts';
import { CliError, commands, EXIT, fitting, pages, short, usage, waitPages, type ExitCode } from './answer.js';
import { planRequest, planSummary, seatId } from './plan.js';
import { turnSeconds, withTimeLeft } from './turns.js';
import { blockingNames, itemKey, nextFor, planKey, step, type Look, type Wait } from './waits.js';
import { read, readInbox, readItem, readPlan, watch, watchMinutes, type Get, type Reading, type Target } from './watch.js';

export type Values = Record<string, string | boolean | undefined>;
export type Request = (path: string, body?: object, options?: {method?: 'PATCH' | 'DELETE'; timeout?: number; bytes?: boolean}) => Promise<unknown>;
type Seat = {id: string; handle: string; enabled: boolean};
type PlanItem = WorkPlan['items'][number];
/** `full` answers are printed as they are. */
export interface Answer {answer: unknown; exit?: ExitCode; full?: boolean}
/** Of what waits: so many fit in an answer with their commands whole. */
export const PER_PAGE = 6;
/** Beside a plan's items. */
export const WITH_ITEMS = 2;
const LIST_PER_PAGE = 20;
/** `file list` looks through so many messages at once, in pages of the most the server gives. */
const FILE_PAGES = 10, MESSAGES_PER_PAGE = 200;
/** Characters for an item's outputs: their addresses are never cut, so those that do not fit are left out whole. */
const OUTPUTS_MAX = 8000;

/** Only the local CLI may interpret an argument as a path or wait between reads. */
export interface LocalFiles {
  read(path: string): Promise<string>;
  save(path: string, data: Buffer): Promise<unknown>;
  command: string;
}

export class Loop {
  protected readonly run; protected readonly page;
  /** The page of what the command is about, for errors. */
  link: string;
  /** `assistantFlag`: --assistant was given, so the commands to run next need it too. */
  constructor(protected readonly request: Request, origin: string, protected readonly values: Values, protected readonly assistant: boolean, assistantFlag: boolean, private readonly local?: LocalFiles) {
    this.run = commands(assistantFlag, local?.command); this.page = pages(origin); this.link = this.page.inbox;
  }
  protected readonly get: Get = <T>(path: string, timeout?: number) => this.request(path, undefined, timeout ? {timeout} : {}) as Promise<T>;
  protected text(key: string) { const v = this.values[key]; if (typeof v !== 'string' || !v.trim()) throw usage(`Missing --${key}`); return v; }
  protected has(key: string) { return this.values[key] !== undefined; }
  protected allowed(command: string, ...keys: string[]) { const extra = Object.keys(this.values).find(k => !keys.includes(k)); if (extra) throw usage(`${command} does not take --${extra}. See --help.`); }
  private id(key: string) { const v = this.text(key); if (!EntityId.safeParse(v).success) throw usage(`--${key} must be an id`); return v; }
  /** An id, or a code such as WEB-23 or WEB-P2. */
  private async named(key: 'plan' | 'item') {
    const value = this.text(key);
    if (EntityId.safeParse(value).success) return value;
    if (!parseCode(value)?.ref) throw usage(`--${key} must be an id or a code such as ${key === 'plan' ? 'WEB-P2' : 'WEB-23'}`);
    const found = await this.get<CodeTarget>(`/v1/codes/${encodeURIComponent(value.trim())}`), id = found.kind !== key ? null : key === 'plan' ? found.planId : found.itemId;
    if (!id) throw found.kind === key ? new CliError(`${found.code} has not started yet. Look at it in its plan.`, EXIT.conflict, 'item_not_started', {next: [this.run('plan', 'item', '--plan', found.planId!, '--item', found.code)]})
      : usage(`${found.code} is a ${found.kind === 'item' ? 'work item' : found.kind}, not ${key === 'plan' ? 'a plan' : 'a work item'}`);
    return id;
  }
  private async file(key: string) {
    const path = this.text(key);
    let text: string;
    // The message names the option, never the path.
    try { text = (this.local ? await this.local.read(path) : path).trim(); } catch { throw usage(`The file of --${key} could not be read`); }
    if (!text) throw usage(`The file of --${key} is empty`);
    return text;
  }
  private yes(key: string) { const v = this.text(key); if (!['yes', 'no'].includes(v)) throw usage(`--${key} must be yes or no`); return v === 'yes'; }
  private number(key: string, min: number, max: number, whole = true) { const n = Number(this.text(key)); if (!Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n))) throw usage(`--${key} must be a ${whole ? 'whole ' : ''}number from ${min} to ${max}`); return n; }

  private async look(rooms = false, get = this.get): Promise<Look> {
    const [me, list] = await Promise.all([this.assistant ? get<{assistant?: {startPlans: boolean; acceptWork: boolean}}>('/v1/me') : null, rooms ? get<{id: string; title: string; code?: string}[]>('/v1/rooms') : null]);
    return {run: this.run, page: this.page, access: me ? me.assistant ?? {startPlans: false, acceptWork: false} : null, ...list ? {rooms: new Map(list.map(r => [r.id, [r.code, r.title].filter(Boolean).join(' ')]))} : {}};
  }
  /** ROOM is an id, a code or an exact title. */
  protected async room() {
    const value = this.text('room');
    let id = value;
    if (!EntityId.safeParse(value).success) {
      const matches = (await this.get<{id: string; title: string; status: string; code?: string}[]>('/v1/rooms')).filter(r => (r.title === value || r.code === value.toUpperCase()) && r.status !== 'archived');
      if (matches.length !== 1) throw new CliError(matches.length ? 'Several rooms have that title; use its id. List them with: synauta room list' : 'This sign-in can use no room with that title. List the rooms with: synauta room list', matches.length ? EXIT.usage : EXIT.notFound, matches.length ? 'usage' : 'room_not_found');
      id = matches[0]!.id;
    }
    this.link = this.page.roomWork(id);
    return id;
  }
  private seats(roomId: string) { return this.get<Seat[]>(`/v1/rooms/${roomId}/participants`); }
  private seat(seats: Seat[], handle: string) {
    try { return seatId(seats, handle); } catch (e) { throw usage(`${(e as Error).message}. It has: ${seats.filter(s => s.enabled).map(s => '@' + s.handle).join(', ') || 'none'}`); }
  }
  private async plan(known?: string) { const id = known ?? await this.named('plan'); this.link = this.page.inbox; const plan = await this.get<WorkPlan>(`/v1/plans/${id}`); this.link = this.page.plan(plan.roomId, plan.id); return plan; }
  private async item(known?: string) { const id = known ?? await this.named('item'); this.link = this.page.item(id); return (await this.get<{item: WorkItem} & Record<string, unknown>>(`/v1/work/${id}`)); }
  /** With --wait, the choice counts only for the wait the caller saw. */
  private same(now: string) { if (this.has('wait') && this.values.wait !== now) throw new CliError('This changed since you looked. Nothing was done; look at it again before you decide.', EXIT.conflict, 'decision_closed_or_changed'); }

  private next(waits: Wait[], watching: (string | number)[], more: string[] = []) {
    return [...nextFor(waits[0]), ...more, ...watching.length ? [this.run('watch', ...watching, ...waits.length ? ['--seen', waits.map(w => w.id).join(',')] : [])] : []];
  }
  private async planAnswer(plan: WorkPlan) {
    const [look, seats] = await Promise.all([this.look(), this.seats(plan.roomId)]), reading = await readPlan(this.get, look, plan), waiting = waitPages(reading.waits, WITH_ITEMS)[0] ?? [];
    const unstarted = plan.items.find(i => !i.workItemId);
    return {...plan.code ? {naming: CODE_RULE} : {}, ...planSummary(plan, seats), asks: plan.autonomy === 'milestones' ? 'milestones: a reviewer\'s approval accepts an item' : 'every-step: you accept every item',
      waiting, ...reading.waits.length > waiting.length ? {moreWaiting: reading.waits.length - waiting.length} : {}, link: this.link,
      next: this.next(reading.waits, reading.ended ? [] : ['--plan', plan.id], [...reading.waits.length > waiting.length ? [this.run('inbox', '--room', plan.roomId)] : [], ...unstarted ? [this.run('plan', 'item', '--plan', plan.id, '--item', unstarted.position)] : [], ...plan.state === 'running' ? [this.run('plan', 'pause', '--plan', plan.id)] : []])};
  }
  private async itemAnswer(item: WorkItem) {
    this.link = this.page.item(item.id, item.roomId);
    const reading = await readItem(this.get, await this.look(), item), time = withTimeLeft({item}).timeLeft;
    const outputs = fitting(item.outputs, OUTPUTS_MAX), moreOutputs = item.outputs.length - outputs.length;
    return {...item.code ? {code: item.code, naming: CODE_RULE} : {}, id: item.id, title: item.title, state: item.state, outcome: item.outcome, ...step(item) ? {step: step(item)} : {}, ...item.planId ? {plan: {id: item.planId, ...item.planTitle ? {title: item.planTitle} : {}}} : {},
      ...time ? {timeLeft: time} : {}, ...item.waitReason ? {waitReason: item.waitReason} : {},
      criteria: item.criteria, outputs, ...moreOutputs ? {moreOutputs} : {}, ...item.blockingChecks.length ? {blockingChecks: blockingNames(item, 20)} : {},
      ...item.lastResult ? {lastResult: short(item.lastResult, 1500)} : {}, waiting: reading.waits, link: this.link,
      next: this.next(reading.waits, reading.ended ? [] : ['--item', item.id], [...moreOutputs || item.blockingChecks.length > 20 ? [this.run('work', 'show', '--item', item.id, '--full')] : [], ...item.turn?.controls ? [this.run('work', 'guide', '--item', item.id, '--text', 'TEXT')] : [], ...item.outputs.some(o => o.kind === 'attachment' || o.kind === 'file') ? [this.run('file', 'list', '--room', item.roomId)] : [], ...item.planId ? [this.run('work', 'show', '--plan', item.planId)] : []])};
  }

  async main(command: string, action: string): Promise<Answer> {
    if (command === 'inbox') return action ? this.request_(action) : {answer: await this.inbox()};
    if (command === 'watch') { if (action) throw usage('Use watch --plan ID, --item ID or --room ROOM'); return this.watch(); }
    if (command === 'plan') return this.plans(action);
    if (command === 'file') return {answer: await this.files(action)};
    return this.work(action);
  }

  /** The files in a room's messages, newest first, and one of them saved to a new file. */
  private async files(action: string) {
    if (action === 'get') {
      this.allowed('file get', 'id', 'out');
      if (!this.local) throw usage('Local files are unavailable');
      const id = this.id('id'), out = this.text('out'), data = await this.request(`/v1/attachments/${id}`, undefined, {bytes: true, timeout: 120000}) as Buffer;
      // wx: never replaces a file. The caller names the file, not the room: a name from a room could be one that a program here obeys.
      try { await this.local.save(out, data); } catch (e) { throw (e as NodeJS.ErrnoException).code === 'EEXIST' ? new CliError('The file of --out exists already. Nothing was written; choose another name.', EXIT.conflict, 'file_exists') : usage('The file of --out could not be written'); }
      return {id, saved: out, size: data.length, link: this.link, next: []};
    }
    if (action !== 'list') throw usage('Use file list --room ROOM, or file get --id ID --out FILE');
    this.allowed('file list', 'room', 'before');
    const room = await this.room(), files: object[] = [];
    let before = this.has('before') ? this.number('before', 1, 2147483647) : 2147483647, more = true;
    this.link = this.page.room(room);
    for (let page = 0; more && page < FILE_PAGES && files.length < LIST_PER_PAGE; page++) {
      const {messages, hasMore} = await this.get<{messages: Message[]; hasMore: boolean}>(`/v1/rooms/${room}/messages?before=${before}&limit=${MESSAGES_PER_PAGE}`);
      more = hasMore;
      // A message is listed with all its files (at most eight), so that --before leaves none out.
      for (const m of messages.reverse()) {
        if (files.length >= LIST_PER_PAGE) { more = true; break; }
        before = m.seq;
        files.push(...m.attachments.map((a: Attachment) => ({id: a.id, name: a.filename, size: a.size, from: m.author, message: m.seq, at: a.createdAt, command: this.run('file', 'get', '--id', a.id, '--out', 'FILE')})));
      }
    }
    return {summary: files.length ? `${files.length} file${files.length === 1 ? '' : 's'}, newest first.` : more ? 'No file in the messages looked at so far.' : 'No files.', files, link: this.link,
      next: more ? [this.run('file', 'list', '--room', room, '--before', before)] : []};
  }

  private paged<T>(list: T[], size: number) {
    const count = Math.max(1, Math.ceil(list.length / size)), page = this.has('page') ? this.number('page', 1, 10000) : 1;
    if (page > count) throw usage(`There ${count === 1 ? 'is 1 page' : `are ${count} pages`}`);
    return {rows: list.slice((page - 1) * size, page * size), total: list.length, page, pages: count};
  }
  private async inbox() {
    this.allowed('inbox', 'room', 'page');
    const room = this.has('room') ? await this.room() : undefined, {waits} = await readInbox(this.get, await this.look(true), room);
    const {rows: [rows = []], page, pages: count} = this.paged(waitPages(waits, PER_PAGE), 1), total = waits.length, at = room ? ['--room', room] : [];
    this.link = this.page.inbox;
    return {summary: total ? `${total} thing${total === 1 ? ' needs' : 's need'} the owner.` : 'Nothing needs the owner.', ...total ? {naming: CODE_RULE} : {}, total, page, pages: count, waiting: rows, link: this.link,
      next: [...page < count ? [this.run('inbox', ...at, '--page', page + 1)] : [], ...nextFor(rows[0]).slice(0, 4)]};
  }
  /** A step, an action or a Council decision: read all of it, or decide it with the owner's own sign-in. */
  private async request_(action: string): Promise<Answer> {
    if (!['show', 'decide'].includes(action)) throw usage('Use inbox, inbox show or inbox decide');
    this.allowed(`inbox ${action}`, 'id', ...action === 'decide' ? ['choose', 'text'] : []);
    const id = this.id('id'), step = (await this.get<StepApproval[]>('/v1/step-approvals')).find(s => s.id === id);
    const asked = step ? undefined : (await this.get<{items: WaitingRequestItem[]}>('/v1/governance/waiting')).items.find(r => r.id === id);
    if (!step && !asked) throw new CliError('No step, action or decision with this id waits. It may have been decided or expired.', EXIT.notFound, 'not_waiting');
    this.link = step ? this.page.step(step.id) : asked!.kind === 'action' ? this.page.action(id) : this.page.decision(id);
    if (this.assistant) throw new CliError('An assistant may not read or decide this. Only the owner can, in Synauta.', EXIT.notAllowed, 'assistant_not_allowed');
    const act = (choose: string, ...more: string[]) => this.run('inbox', 'decide', '--id', id, '--choose', choose, ...more);
    if (action === 'show') {
      const shown = step ?? (asked!.kind === 'action' ? await this.get<Approval>(`/v1/governance/approvals/${id}`) : (await this.get<{decision: object}>(`/v1/governance/decisions/${id}`)).decision);
      return {answer: {kind: step ? 'step' : asked!.kind, ...shown, link: this.link, next: step ? step.options.map((_, i) => act(String(i + 1))) : [act('approve'), act('reject'), ...asked!.kind === 'decision' ? [act('ask', '--text', 'QUESTION')] : []]}, full: true};
    }
    const choose = this.text('choose'), reason = typeof this.values.text === 'string' ? this.values.text : '';
    if (step) {
      const option = step.options[Number(choose) - 1];
      if (!option || !/^\d+$/.test(choose)) throw usage(`--choose must be a number from 1 to ${step.options.length}: ${step.options.map((o, i) => `${i + 1} ${o.name}`).join(', ')}`);
      if (reason) throw usage('A step takes no --text');
      await this.request(`/v1/step-approvals/${id}/decide`, {optionId: option.optionId});
      return {answer: {id, decided: option.name, link: this.link, next: [this.run('inbox')]}};
    }
    const choices = asked!.kind === 'action' ? ['approve', 'reject'] : ['approve', 'reject', 'ask'];
    if (!choices.includes(choose)) throw usage(`--choose must be ${choices.join(', ')}`);
    if (choose === 'ask') this.text('text');
    await this.request(`/v1/governance/${asked!.kind === 'action' ? 'approvals' : 'decisions'}/${id}/actions`, {action: choose, reason});
    return {answer: {id, decided: choose, link: this.link, next: [this.run('inbox')]}};
  }

  private async watch(): Promise<Answer> {
    this.allowed('watch', 'plan', 'item', 'room', 'minutes', 'seen');
    if (['plan', 'item', 'room'].filter(k => this.has(k)).length !== 1) throw usage('Use watch with one of --plan ID, --item ID or --room ROOM');
    const minutes = !this.local ? 0 : watchMinutes(this.values.minutes as string | undefined), seen = typeof this.values.seen === 'string' ? this.values.seen.split(',').map(s => s.trim()).filter(Boolean) : [];
    const target: Target = this.has('room') ? {kind: 'room', id: await this.room()} : this.has('plan') ? {kind: 'plan', id: await this.named('plan')} : {kind: 'item', id: await this.named('item')};
    const once = async (before: Reading | undefined, timeout: number) => {
      const get: Get = path => this.get(path, timeout);
      const reading = await read(get, await this.look(target.kind === 'room', get), target, before);
      this.link = reading.link; return reading;
    };
    const {result, reading, fresh, connectionLost} = await watch(once, {minutes, seen});
    const shown = waitPages(fresh, PER_PAGE)[0] ?? [], known = reading.waits.map(w => w.id), what = named(reading.code, reading.title);
    const summary = result === 'needs_person' ? `${what} needs a person: ${fresh[0]!.question}${fresh.length > 1 ? ` And ${fresh.length - 1} more.` : ''}`
      : result === 'ended' ? target.kind === 'room' ? `${what}: ${reading.ended}.` : `${what} ended: ${reading.ended!.replaceAll('_', ' ')}.` : !this.local ? `${what} has no new decision now.` : `${what} did not need anything new within ${minutes} minute${minutes === 1 ? '' : 's'}.`;
    const again = [`--${target.kind}`, target.id, ...known.length ? ['--seen', known.join(',')] : []];
    return {exit: result === 'time_limit' ? EXIT.timeLimit : EXIT.ok, answer: {result, summary: short(summary, 600), ...reading.code ? {code: reading.code} : {}, [target.kind]: target.id, progress: reading.progress, waiting: shown, ...fresh.length > shown.length ? {more: fresh.length - shown.length} : {},
      ...known.length > fresh.length ? {stillWaiting: known.length - fresh.length} : {}, ...connectionLost ? {connectionLost} : {}, link: reading.link,
      next: result === 'ended' ? target.kind === 'room' ? [this.run('work', 'list', '--room', target.id)] : [this.run('work', 'show', `--${target.kind}`, target.id)]
        : [...nextFor(fresh[0]), this.run('watch', ...again), ...result === 'time_limit' && target.kind !== 'room' ? [this.run('work', 'show', `--${target.kind}`, target.id)] : []]}};
  }

  /** An item of the plan by its code, its number in the order or its id. */
  private planItem(plan: WorkPlan, value = this.text('item')): PlanItem {
    const code = value.trim().toUpperCase();
    const found = plan.items.find(i => i.id === value || i.code === code || String(i.position) === value.replace(/^#/, ''));
    if (!found) throw new CliError(`The plan has no item ${short(value, 40)}. It has: ${plan.items.map(i => i.code ?? i.position).join(', ') || 'none'}`, EXIT.notFound, 'work_plan_item_not_found');
    return found;
  }
  /** What --title, --brief and the like change in an item. */
  private async spec(seats: Seat[], before?: WorkItemInput): Promise<Partial<WorkItemInput>> {
    const v = this.values, change: Record<string, unknown> = {};
    if (this.has('title')) change.title = this.text('title');
    if (this.has('brief')) change.brief = await this.file('brief');
    if (this.has('acceptance')) change.acceptance = (await this.file('acceptance')).split('\n').map(l => l.replace(/^\s*(?:[-*]|\d+[.)])\s+/, '').trim()).filter(Boolean);
    if (this.has('maker')) change.makerId = this.seat(seats, this.text('maker'));
    if (this.has('reviewer')) change.reviewerIds = this.text('reviewer').split(',').map(h => this.seat(seats, h.trim()));
    if (this.has('finish')) { const none = v.finish === 'none'; change.finishInstruction = none ? null : this.text('finish'); if (none) change.finishTarget = null; }
    if (this.has('finish-repository')) change.finishTarget = v['finish-repository'] === 'none' ? null : {kind: 'repository', repository: this.text('finish-repository'), branch: FINISH_BRANCHES[0]};
    if (this.has('plan-first')) change.planFirst = true;
    if (this.has('turn-hours')) change.limits = {...before?.limits, turnSeconds: turnHours(this.text('turn-hours'))};
    return change;
  }
  private static readonly SPEC = ['title', 'brief', 'acceptance', 'maker', 'reviewer', 'finish', 'finish-repository', 'plan-first', 'turn-hours'];
  private static readonly PLACE = ['after', 'independent', 'milestone', 'selected'];
  private placing(plan: WorkPlan) {
    return {...this.has('after') ? {dependsOn: this.values.after === 'none' ? [] : [...new Set(this.text('after').split(',').map(p => this.planItem(plan, p.trim()).id))]} : {},
      ...this.has('independent') ? {independent: this.yes('independent')} : {}, ...this.has('selected') ? {selected: this.yes('selected')} : {}, ...this.has('milestone') ? {milestone: this.values.milestone === 'none' ? null : this.text('milestone')} : {}};
  }
  private async itemShown(plan: WorkPlan, i: PlanItem) {
    const seats = await this.seats(plan.roomId), {brief, acceptance, planFirst, finishInstruction, finishTarget, limits} = i.spec;
    const at = ['--plan', plan.id, '--item', i.code ?? i.position], following = plan.items.find(x => x.position > i.position);
    return {...planSummary({...plan, items: [i]}, seats).items[0]!, dependsOn: i.dependsOn.map(d => { const on = plan.items.find(x => x.id === d); return on?.code ?? on?.position ?? null; }), selected: i.selected, milestone: i.milestone, brief, acceptance, planFirst, finishInstruction, finishTarget, limits, link: this.link,
      next: [...!i.workItemId ? [this.run('plan', 'edit', ...at, '--brief', 'FILE'), this.run('plan', 'remove', ...at)] : [this.run('work', 'show', '--item', i.workItemId)], ...['stopped', 'failed'].includes(i.status) ? [this.run('plan', 'rerun', ...at)] : [],
        ...following ? [this.run('plan', 'item', '--plan', plan.id, '--item', following.code ?? following.position)] : [], this.run('work', 'show', '--plan', plan.id)]};
  }
  private async plans(action: string): Promise<Answer> {
    const name = `plan ${action}`, control = async (what: string) => {
      this.allowed(name, 'plan', 'wait');
      const plan = await this.plan(); this.same(planKey(plan));
      return {answer: await this.planAnswer(await this.request(`/v1/plans/${plan.id}/control`, {action: what, ...this.has('wait') && plan.decision?.decisionId ? {decisionId: plan.decision.decisionId} : {}}) as WorkPlan)};
    };
    switch (action) {
      case 'pause': case 'resume': case 'stop': case 'accept': return control(action);
      case 'start': {
        this.allowed(name, 'plan', 'items', 'wait');
        const plan = await this.plan();
        const chosen = this.has('items') ? this.text('items').split(',').map(p => this.planItem(plan, p.trim())) : plan.items.filter(i => !i.workItemId && !i.replacedBy.length);
        if (!chosen.length) throw new CliError(plan.items.length ? 'Every item of the plan has started already.' : 'The plan has no items yet. Wait for the planner, or add one with plan add.', EXIT.conflict, 'nothing_to_start', {next: [this.run('watch', '--plan', plan.id)]});
        let decisionId: string | undefined;
        if (this.has('wait')) { const now = plan.planningWait ? (await this.get<{item: WorkItem}>(`/v1/work/${plan.planningWait}`)).item : null; this.same(now ? itemKey(now) : ''); decisionId = now?.decision?.decisionId; }
        return {answer: await this.planAnswer(await this.request(`/v1/plans/${plan.id}/start`, {itemIds: [...new Set(chosen.map(i => i.id))], ...decisionId ? {decisionId} : {}}) as WorkPlan)};
      }
      case 'answer': {
        this.allowed(name, 'plan', 'text', 'choose', 'wait');
        const number = this.chosenAnswer(), plan = await this.plan(), note = number ? '' : this.text('text');
        if (plan.leadQuestionId) {
          if (number) throw usage('The plan\'s own question has no numbered answers. Answer it with --text');
          this.same(planKey(plan));
          return {answer: await this.planAnswer(await this.request(`/v1/plans/${plan.id}/answer`, {note, questionId: plan.leadQuestionId, ...this.has('wait') && plan.decision?.decisionId ? {decisionId: plan.decision.decisionId} : {}}) as WorkPlan)};
        }
        // The planner's question, the lead's own work or an item's question: whatever asks inside the plan.
        const ids = [...plan.planningWait ? [plan.planningWait] : [], ...plan.leadItems.filter(l => l.state === 'waiting_for_you').map(l => l.id), ...plan.items.filter(i => i.status === 'waiting_for_you' && i.workItemId).map(i => i.workItemId!)];
        const asking = (await Promise.all(ids.map(async id => (await this.get<{item: WorkItem}>(`/v1/work/${id}`)).item))).filter(i => i.decision?.options.some(o => o.action === 'answer'));
        const one = asking.length === 1 ? asking[0]! : asking.find(i => itemKey(i) === this.values.wait);
        if (!one) throw new CliError(asking.length ? 'Several items of the plan have a question. Answer each one.' : 'Nothing in the plan asks a question now.', EXIT.conflict, asking.length ? 'several_questions' : 'work_plan_no_question', {next: asking.length ? asking.map(i => this.run('work', 'answer', '--item', i.id, '--wait', itemKey(i), '--text', 'TEXT')) : [this.run('work', 'show', '--plan', plan.id)]});
        this.same(itemKey(one));
        await (number ? this.answer(one, number) : this.decide(one, 'answer', note));
        return {answer: await this.planAnswer(await this.plan(plan.id))};
      }
      case 'extend': {
        this.allowed(name, 'plan', 'hours', 'cost', 'wait');
        const plan = await this.plan(); this.same(planKey(plan));
        const more = this.has('hours') ? this.number('hours', 0.1, 336, false) : 1, seconds = Math.min(336 * 3600, Math.round(Math.max(plan.limits.seconds, plan.totals.seconds) + more * 3600));
        return {answer: await this.planAnswer(await this.request(`/v1/plans/${plan.id}/extend`, {...this.has('hours') || !this.has('cost') ? {seconds} : {}, ...this.has('cost') ? {costUsd: this.number('cost', 0, 100000, false)} : {}, ...plan.decision?.decisionId ? {decisionId: plan.decision.decisionId} : {}}) as WorkPlan)};
      }
      case 'item': { this.allowed(name, 'plan', 'item', 'full'); const plan = await this.plan(); return {answer: await this.itemShown(plan, this.planItem(plan)), full: this.values.full === true}; }
      case 'add': {
        this.allowed(name, 'plan', ...Loop.SPEC, ...Loop.PLACE);
        const plan = await this.plan(), spec = await this.spec(await this.seats(plan.roomId));
        for (const key of ['title', 'brief', 'reviewer']) this.text(key);
        const place = this.placing(plan);
        let after = await this.request(`/v1/plans/${plan.id}/items`, {...spec, playbook: spec.makerId ? 'make_and_review' : 'review'}) as WorkPlan;
        const added = after.items.find(i => !plan.items.some(x => x.id === i.id)) ?? after.items.at(-1)!;
        if (Object.keys(place).length) {
          try { after = await this.request(`/v1/plans/${plan.id}/items/${added.id}`, place, {method: 'PATCH'}) as WorkPlan; }
          catch (e) { if (e instanceof CliError) throw new CliError(`Item ${added.code ?? added.position} was added, but without ${Object.keys(place).join(', ')}: ${e.message}`, e.exit, e.code, {...e.details, next: [this.run('plan', 'item', '--plan', plan.id, '--item', added.position)]}); throw e; }
        }
        return {answer: await this.itemShown(after, after.items.find(i => i.id === added.id)!)};
      }
      case 'edit': {
        this.allowed(name, 'plan', 'item', 'asks', ...Loop.SPEC, ...Loop.PLACE);
        const plan = await this.plan();
        if (!this.has('item')) {
          if (Object.keys(this.values).some(k => !['plan', 'asks'].includes(k)) || !this.has('asks')) throw usage('Use plan edit --plan ID --item N with what to change, or plan edit --plan ID --asks milestones|every-step');
          return {answer: await this.planAnswer(await this.request(`/v1/plans/${plan.id}`, {autonomy: this.asks()}, {method: 'PATCH'}) as WorkPlan)};
        }
        if (this.has('asks')) throw usage('--asks is for the whole plan: leave out --item');
        const item = this.planItem(plan), spec = await this.spec(await this.seats(plan.roomId), item.spec), change = {...Object.keys(spec).length ? {spec: {...item.spec, ...spec}} : {}, ...this.placing(plan)};
        if (!Object.keys(change).length) throw usage('Say what to change, for example --title, --brief FILE, --maker or --after');
        const after = await this.request(`/v1/plans/${plan.id}/items/${item.id}`, change, {method: 'PATCH'}) as WorkPlan;
        return {answer: await this.itemShown(after, after.items.find(i => i.id === item.id)!)};
      }
      case 'remove': { this.allowed(name, 'plan', 'item'); const plan = await this.plan(); return {answer: await this.planAnswer(await this.request(`/v1/plans/${plan.id}/items/${this.planItem(plan).id}`, undefined, {method: 'DELETE'}) as WorkPlan)}; }
      case 'rerun': {
        this.allowed(name, 'plan', 'item', 'maker', 'reviewer');
        const plan = await this.plan(), item = this.planItem(plan), {makerId, reviewerIds} = await this.spec(await this.seats(plan.roomId));
        return {answer: await this.planAnswer(await this.request(`/v1/plans/${plan.id}/items/${item.id}/rerun`, {...makerId ? {makerId} : {}, ...reviewerIds ? {reviewerIds} : {}}) as WorkPlan)};
      }
      default: throw usage('Unknown plan command. Use plan start, pause, resume, stop, accept, answer, extend, item, add, edit, remove or rerun. Create one with work plan, and list its items with work show --plan ID.');
    }
  }
  private asks() { const v = this.text('asks'); if (!['milestones', 'every-step'].includes(v)) throw usage('--asks must be milestones or every-step'); return v.replace('-', '_'); }

  private async decide(item: WorkItem, decision: string, note: string, extra: object = {}) {
    return this.request(`/v1/work/${item.id}/decision`, {decision, note, ...item.decision?.decisionId ? {decisionId: item.decision.decisionId} : {}, ...extra}) as Promise<WorkItem>;
  }
  /** `--choose N` of an answer. A number means something only for the question the caller saw, so it needs --wait. */
  private chosenAnswer() {
    if (!this.has('choose')) return null;
    if (this.has('text')) throw usage('Give either --choose N or --text TEXT');
    this.text('wait');
    return this.number('choose', 1, 3);
  }
  private async answer(item: WorkItem, number: number) {
    const body = answerByNumber(readyQuestion(item), number);
    if (!body) throw new CliError('The question has no answer with this number. Nothing was sent; look at it again.', EXIT.conflict, 'ready_answer_not_found', {next: [this.run('work', 'show', '--item', item.id)]});
    return this.request(`/v1/work/${item.id}/decision`, body) as Promise<WorkItem>;
  }
  private async work(action: string): Promise<Answer> {
    const name = `work ${action}`;
    switch (action) {
      case 'start': {
        this.allowed(name, 'room', 'playbook', ...Loop.SPEC);
        const playbook = (typeof this.values.playbook === 'string' ? this.values.playbook : 'make-and-review').replaceAll('-', '_');
        if (!['make_and_review', 'review'].includes(playbook)) throw usage('--playbook must be make-and-review or review');
        this.text('brief'); this.text('reviewer'); if (playbook === 'make_and_review') this.text('maker');
        const roomId = await this.room(), {title, makerId, planFirst, finishInstruction, finishTarget, ...spec} = await this.spec(await this.seats(roomId));
        return {answer: await this.itemAnswer(await this.request(`/v1/rooms/${roomId}/work`, {...spec, playbook, title: title ?? spec.brief!.split('\n')[0]!.replace(/^#+\s*/, '').slice(0, 200),
          ...playbook === 'make_and_review' ? {makerId, planFirst: planFirst ?? false, finishInstruction: finishInstruction ?? null, finishTarget: finishTarget ?? null} : {}}) as WorkItem)};
      }
      case 'list': {
        this.allowed(name, 'room', 'page', 'full');
        const room = this.has('room') ? await this.room() : undefined, list = await this.get<WorkItem[]>(room ? `/v1/rooms/${room}/work` : '/v1/work');
        if (this.values.full) return {answer: list, full: true};
        const {rows, total, page, pages: count} = this.paged(list, LIST_PER_PAGE);
        this.link = room ? this.page.roomWork(room) : `${this.page.inbox.replace('#inbox', '#work')}`;
        return {answer: {total, page, pages: count, items: rows.map(i => ({id: i.id, title: i.title, state: i.state, outcome: i.outcome, ...step(i) ? {step: step(i)} : {}, ...i.planId ? {planId: i.planId} : {}, roomId: i.roomId, updatedAt: i.updatedAt})), link: this.link,
          next: [...page < count ? [this.run('work', 'list', ...room ? ['--room', room] : [], '--page', page + 1)] : [], ...rows[0] ? [this.run('work', 'show', '--item', rows[0].id)] : [], this.run('inbox')]}};
      }
      case 'show': {
        this.allowed(name, 'item', 'plan', 'full');
        if (this.has('plan') && this.has('item')) throw usage('Use --item or --plan, not both');
        if (this.has('plan')) { const plan = await this.plan(); return this.values.full ? {answer: plan, full: true} : {answer: await this.planAnswer(plan)}; }
        const detail = await this.item();
        return this.values.full ? {answer: withTimeLeft(detail), full: true} : {answer: await this.itemAnswer(detail.item)};
      }
      case 'plan': {
        if (this.has('plan')) {
          this.allowed(name, 'plan', 'text', 'wait');
          const plan = await this.plan(), note = this.text('text'); this.same(planKey(plan));
          return {answer: await this.planAnswer(await this.request(`/v1/plans/${plan.id}/revise`, {note, ...this.has('wait') && plan.decision?.decisionId ? {decisionId: plan.decision.decisionId} : {}}) as WorkPlan)};
        }
        this.allowed(name, 'room', 'planner', 'goal', 'title', 'asks');
        const planner = this.text('planner'), goal = await this.file('goal'), asks = this.has('asks') ? {autonomy: this.asks()} : {}, roomId = await this.room();
        if (goal.length > 20000) throw usage('The goal file is longer than 20,000 characters');
        const plan = await this.request(`/v1/rooms/${roomId}/plans`, {...planRequest(goal, this.seat(await this.seats(roomId), planner), this.values.title as string | undefined), ...asks}) as WorkPlan;
        this.link = this.page.plan(plan.roomId, plan.id);
        return {answer: await this.planAnswer(plan)};
      }
      case 'note': { this.allowed(name, 'item', 'text'); this.link = this.page.item(await this.named('item')); return {answer: await this.itemAnswer(await this.request(`/v1/work/${await this.named('item')}/notes`, {note: this.text('text')}) as WorkItem)}; }
      case 'stop': { this.allowed(name, 'item'); this.link = this.page.item(await this.named('item')); return {answer: await this.itemAnswer(await this.request(`/v1/work/${await this.named('item')}/stop`, {}) as WorkItem)}; }
      case 'extend-turn': {
        this.allowed(name, 'item', 'minutes'); this.link = this.page.item(await this.named('item'));
        return {answer: await this.itemAnswer(await this.request(`/v1/work/${await this.named('item')}/extend-turn`, {minutes: this.number('minutes', 5, 240)}) as WorkItem)};
      }
      case 'guide': {
        this.allowed(name, 'item', 'text'); const id = await this.named('item'); this.link = this.page.item(id);
        const sent = await this.request(`/v1/work/${id}/guidance`, {text: this.text('text')}) as object;
        return {answer: {guidance: sent, link: this.link, next: [this.run('watch', '--item', id)]}};
      }
      case 'extend': {
        this.allowed(name, 'item', 'rounds', 'turns', 'hours', 'cost', 'wait');
        const {item} = await this.item(); this.same(itemKey(item));
        const some = ['rounds', 'turns', 'hours', 'cost'].some(k => this.has(k)), max = WORK_LIMIT_MAXIMUMS;
        const more = (key: 'rounds' | 'turns' | 'hours', usual: number) => this.has(key) ? this.number(key, key === 'hours' ? 0.1 : 1, key === 'hours' ? 24 : max[key], key !== 'hours') : some ? 0 : usual;
        const rounds = more('rounds', 2), turns = more('turns', 6), hours = more('hours', 1);
        return {answer: await this.itemAnswer(await this.request(`/v1/work/${item.id}/extend`, {...rounds ? {rounds: Math.min(max.rounds, item.limits.rounds + rounds)} : {}, ...turns ? {turns: Math.min(max.turns, item.limits.turns + turns)} : {},
          ...hours ? {seconds: Math.min(max.seconds, Math.round(item.limits.seconds + hours * 3600))} : {}, ...this.has('cost') ? {costUsd: this.number('cost', 0, 10000, false)} : {}, ...item.decision?.decisionId ? {decisionId: item.decision.decisionId} : {}}) as WorkItem)};
      }
      case 'signed-in': case 'decline-sign-in': case 'renew-sign-in': {
        this.allowed(name, 'item', 'wait');
        const {item} = await this.item(); this.same(itemKey(item));
        if (this.assistant) throw new CliError('An assistant may not answer a sign-in. Only the owner can, in Synauta.', EXIT.notAllowed, 'assistant_not_allowed');
        if (!item.signIn) throw new CliError('The item does not wait for a sign-in.', EXIT.conflict, 'sign_in_ended');
        return {answer: await this.itemAnswer(await this.decide(item, 'answer', '', {signIn: {requestId: item.signIn.requestId, outcome: {'signed-in': 'completed', 'decline-sign-in': 'declined', 'renew-sign-in': 'renew'}[action]}}))};
      }
      case 'ask-again': case 'refuse-step': {
        this.allowed(name, 'item', 'text', 'wait');
        if (this.assistant && action === 'refuse-step') throw new CliError('An assistant may not answer for a step. Only the owner can, in Synauta.', EXIT.notAllowed, 'assistant_not_allowed');
        const {item} = await this.item(); this.same(itemKey(item));
        return {answer: await this.itemAnswer(await this.decide(item, action.replace('-', '_'), typeof this.values.text === 'string' ? this.values.text : ''))};
      }
      case 'accept': case 'send-back': case 'answer': {
        this.allowed(name, 'item', 'text', 'wait', 'choose', ...action === 'accept' ? ['waive-checks'] : []);
        const number = this.chosenAnswer();
        if (number && action === 'accept' && !this.values['waive-checks']) throw usage('Choosing a waiver reason needs --waive-checks');
        if (!number && (action === 'send-back' || this.values['waive-checks'])) this.text('text');
        // Checks are waived only as the owner saw them.
        if (this.values['waive-checks']) this.text('wait');
        const {item} = await this.item(); this.same(itemKey(item));
        if (number && action === 'answer') return {answer: await this.itemAnswer(await this.answer(item, number))};
        const decision = action.replace('-', '_');
        const reason = number && item.decision?.options.find(o => o.action === decision)?.reasons?.find(r => r.number === number);
        if (number && !reason) throw usage('Choose a reason listed for this action');
        const waive = this.values['waive-checks'] ? {waiveChecks: item.blockingChecks.map(c => ({outputKey: c.outputKey, name: c.name, status: c.status, observedAt: c.observedAt, revision: c.revision}))} : {};
        return {answer: await this.itemAnswer(await this.decide(item, decision, reason ? reason.text : typeof this.values.text === 'string' ? this.values.text : '', waive))};
      }
      default: throw usage('Unknown work command. See --help.');
    }
  }
}
/** `--turn-hours`, as a usage error when it is wrong. */
function turnHours(value: string) { try { return turnSeconds(value); } catch (e) { throw usage((e as Error).message); } }
